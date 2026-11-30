/**
 * Voice mode for the side panel: speak a question, hear the answer.
 *
 *  - Listening uses the browser's speech recognition. On-device recognition is used when Chrome offers it
 *    for the user's language (nothing leaves the computer); otherwise Chrome's online speech service, and
 *    the panel says so.
 *  - Interim words appear in the question box while the user speaks; the question is sent when they stop.
 *  - Answers to spoken questions are read aloud (speech synthesis, on the computer), short: the explanation
 *    and the steps. Speaking again, or pressing Stop, silences it.
 *  - After an answer, short commands act on it: "guide me", "show me", "take me there", "read that again",
 *    "skip step", "stop guide", "stop".
 * Side panels can't show the microphone prompt, so the first use opens a small extension tab that asks.
 */

/** Minimal Web Speech API types (not in every TypeScript DOM lib). */
interface RecognitionResult { isFinal: boolean; 0: { transcript: string } }
interface RecognitionEvent { resultIndex: number; results: ArrayLike<RecognitionResult> }
interface Recognition {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number; processLocally?: boolean;
  onresult: ((e: RecognitionEvent) => void) | null; onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null; onspeechend: (() => void) | null;
  start(): void; stop(): void; abort(): void;
}
interface RecognitionCtor {
  new (): Recognition;
  available?(o: { langs: string[]; processLocally: boolean }): Promise<"available" | "downloadable" | "downloading" | "unavailable">;
  install?(o: { langs: string[]; processLocally: boolean }): Promise<boolean>;
}

function ctor(): RecognitionCtor | null {
  const w = globalThis as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const voiceSupported = (): boolean => !!ctor();

/** Commands that act on the last answer or the running guide, recognised only when the whole utterance is one. */
export type VoiceCommand = "guide" | "show" | "go" | "repeat" | "skip" | "stop-guide" | "stop";
const COMMANDS: [VoiceCommand, RegExp][] = [
  ["stop-guide", /^(stop|end|cancel|close) (the )?guide$/],
  ["guide", /^(guide me|start( the)? guide|yes guide me|walk me through( it)?)$/],
  ["show", /^show (me|it)$/],
  ["go", /^(take me there|go there|open it)$/],
  ["repeat", /^(repeat( that)?|read (that|it) again|say (that|it) again|again)$/],
  ["skip", /^(skip|skip (this |the )?step|next step)$/],
  ["stop", /^(stop|stop talking|be quiet|quiet|cancel|never ?mind)$/],
];
export function voiceCommand(utterance: string): VoiceCommand | null {
  const u = utterance.toLowerCase().replace(/[.,!?]/g, "").replace(/^(please|ok|okay|hey) /, "").replace(/ please$/, "").replace(/\s+/g, " ").trim();
  return COMMANDS.find(([, re]) => re.test(u))?.[0] ?? null;
}

/**
 * A question asked by voice that names a workflow starts it on the page right away (no "Guide me" click):
 * the process to start, or null. Not when the answer opens a field or page (that happens by itself) or asks
 * which of several fields was meant; not when the user moved to another tab while the answer loaded (the guide
 * would start on a page they didn't ask about); not when that same guide is already running (its progress stays).
 */
export function autoGuide(
  a: { canGuide: boolean; matched?: { processId: string } | null; navigate?: unknown; navigateChoices?: unknown[] },
  ctx: { tabChanged?: boolean; running?: string | null } = {},
): string | null {
  if (!a.canGuide || !a.matched || a.navigate || a.navigateChoices?.length) return null;
  if (ctx.tabChanged || ctx.running === a.matched.processId) return null;
  return a.matched.processId;
}

/** What to read aloud for an answer: plain text, no markdown, the steps numbered, kept short. */
export function speakable(explanation: string, steps: string[], title?: string): string {
  const plain = (s: string) => s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim();
  const parts = [plain(explanation)];
  if (steps.length) {
    const shown = steps.slice(0, 6).map((s, i) => `${i + 1}. ${plain(s).replace(/\.$/, "")}.`);
    parts.push(`${title ? `To ${plain(title).replace(/^./, (c) => c.toLowerCase())}: ` : ""}${steps.length === 1 ? "one step." : `${steps.length} steps.`} ${shown.join(" ")}`);
    if (steps.length > 6) parts.push(`And ${steps.length - 6} more on screen.`);
  }
  return parts.join(" ");
}

export interface ListenHandlers {
  /** Words so far (interim), to show in the question box. */
  interim(text: string): void;
  /** The finished utterance. */
  final(text: string): void;
  /** Listening ended (after a result, silence, or an error). */
  ended(): void;
  /** A problem the user should see; `needsPermission` when the microphone hasn't been allowed yet. */
  error(message: string, needsPermission: boolean): void;
}

/** Whether recognition can run on this computer for the language (Chrome's on-device speech). */
async function onDevice(c: RecognitionCtor, lang: string): Promise<boolean> {
  if (!c.available) return false;
  try {
    const a = await c.available({ langs: [lang], processLocally: true });
    if (a === "available") return true;
    // Downloadable: start the download for next time; this utterance uses the online service.
    if (a === "downloadable" && c.install) void c.install({ langs: [lang], processLocally: true }).catch(() => {});
  } catch { /* older Chrome */ }
  return false;
}

export class VoiceInput {
  private rec: Recognition | null = null;
  /** Waiting for the on-device check before the recognizer starts: already "listening" for the UI. */
  private pending = false;
  /** Bumped by every start and stop: a start that resumes after its await knows whether it was cancelled. */
  private session = 0;
  /** "device" or "online" for the current or last session; shown in the panel. */
  mode: "device" | "online" | null = null;

  get listening(): boolean { return !!this.rec || this.pending; }

  async start(h: ListenHandlers, lang = navigator.language || "en-US"): Promise<void> {
    const C = ctor();
    if (!C) { h.error("Voice input isn't available in this browser.", false); h.ended(); return; }
    this.stop();
    const id = ++this.session;
    this.pending = true;
    const local = await onDevice(C, lang);
    this.pending = false;
    if (id !== this.session) { h.ended(); return; } // stopped (or restarted) while checking
    const rec = new C();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false; // one question per press; it ends on a pause
    rec.maxAlternatives = 1;
    if (local) rec.processLocally = true;
    this.mode = local ? "device" : "online";
    // Per session: a late event from an earlier recognizer never reads or clears this one's words.
    let heard = "", finished = false;
    rec.onresult = (e) => {
      let interim = "", final = "";
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i]!;
        if (r.isFinal) final += r[0].transcript; else interim += r[0].transcript;
      }
      heard = (final + interim).trim();
      h.interim(heard);
      if (final.trim() && !interim.trim()) {
        finished = true;
        // The question is complete: this session no longer listens (a quick answer may be read aloud now).
        if (this.rec === rec) { this.rec = null; try { rec.stop(); } catch { /* ending already */ } }
        h.final(final.trim());
      }
    };
    rec.onerror = (e) => {
      if (e.error === "no-speech" || e.error === "aborted") return;
      const perm = e.error === "not-allowed" || e.error === "service-not-allowed";
      h.error(perm ? "Allow the microphone to ask by voice." : e.error === "network" ? "Voice needs a connection to Chrome's speech service right now. Type your question instead."
        : e.error === "audio-capture" ? "No microphone was found." : "I couldn't hear that. Try again.", perm && e.error === "not-allowed");
    };
    rec.onend = () => {
      // A newer session is running: this recognizer's end must not reset its state or UI.
      const superseded = (this.rec !== null && this.rec !== rec) || this.pending;
      if (this.rec === rec) this.rec = null;
      // Stopped mid-sentence (push-to-talk) or the engine ended with an interim-only result: send what was heard.
      if (!finished && heard) { finished = true; h.final(heard); }
      if (!superseded) h.ended();
    };
    this.rec = rec;
    try { rec.start(); } catch { this.rec = null; h.error("Voice input couldn't start. Try again.", false); h.ended(); }
  }

  stop(): void {
    this.session++;
    this.pending = false;
    const r = this.rec;
    this.rec = null;
    try { r?.stop(); } catch { /* already stopped */ }
  }
}

/** Reads answers aloud, preferring the computer's own voices. */
export class Speaker {
  private current: SpeechSynthesisUtterance | null = null;
  private last = "";
  get speaking(): boolean { return !!this.current; }
  /** The text last read aloud ("read that again"). */
  get lastText(): string { return this.last; }
  say(text: string, lang = navigator.language || "en-US", onEnd?: () => void): void {
    if (typeof speechSynthesis === "undefined" || !text.trim()) { onEnd?.(); return; }
    this.cancel();
    this.last = text;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    u.rate = 1.05;
    const voices = speechSynthesis.getVoices();
    const voice = voices.find((v) => v.lang === lang && v.localService) ?? voices.find((v) => v.lang.startsWith(lang.slice(0, 2)) && v.localService);
    if (voice) u.voice = voice;
    // Only the current utterance's end counts: a cancelled one's late "interrupted" error is ignored.
    const done = () => { if (this.current !== u) return; this.current = null; onEnd?.(); };
    u.onend = done;
    u.onerror = done;
    this.current = u;
    speechSynthesis.speak(u);
  }
  cancel(): void {
    this.current = null;
    if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
  }
}
