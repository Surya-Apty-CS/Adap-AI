/** Voice mode: which utterances are commands, and what an answer sounds like read aloud. */
import { afterEach, describe, expect, it } from "vitest";
import { autoGuide, Speaker, speakable, VoiceInput, voiceCommand } from "../src/voice.js";

describe("voice commands", () => {
  it("recognises short commands, in the ways people say them", () => {
    expect(voiceCommand("Guide me")).toBe("guide");
    expect(voiceCommand("okay, guide me please.")).toBe("guide");
    expect(voiceCommand("walk me through it")).toBe("guide");
    expect(voiceCommand("show me")).toBe("show");
    expect(voiceCommand("take me there")).toBe("go");
    expect(voiceCommand("read that again")).toBe("repeat");
    expect(voiceCommand("skip this step")).toBe("skip");
    expect(voiceCommand("stop the guide")).toBe("stop-guide");
    expect(voiceCommand("stop")).toBe("stop");
    expect(voiceCommand("never mind")).toBe("stop");
  });

  it("questions that merely contain a command word stay questions", () => {
    expect(voiceCommand("how do I stop a recurring invoice")).toBeNull();
    expect(voiceCommand("show me how to create an opportunity")).toBeNull();
    expect(voiceCommand("where is the guide me field")).toBeNull();
    expect(voiceCommand("")).toBeNull();
  });
});

describe("answers read aloud", () => {
  it("plain text, numbered steps, short", () => {
    const t = speakable("An **opportunity** is a potential sale.", ["Click **New**.", "Enter **Name**", "Click **Save**."], "Create an opportunity");
    expect(t).toBe("An opportunity is a potential sale. To create an opportunity: 3 steps. 1. Click New. 2. Enter Name. 3. Click Save.");
  });

  it("long guides: the first six steps, then a pointer to the screen", () => {
    const t = speakable("Here's how.", Array.from({ length: 9 }, (_, i) => `Step ${i + 1}`));
    expect(t).toContain("9 steps.");
    expect(t).toContain("6. Step 6.");
    expect(t).not.toContain("Step 7");
    expect(t).toContain("And 3 more on screen.");
  });

  it("no steps: the explanation only", () => {
    expect(speakable("Stage shows how far along a deal is.", [])).toBe("Stage shows how far along a deal is.");
  });
});

// ------------------------------------------------------------------ listening lifecycle (fake recognizer)
type Avail = "available" | "downloadable" | "unavailable";
interface Fake { started: boolean; stopped: boolean; processLocally?: boolean; onresult: ((e: unknown) => void) | null; onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null }
function install(avail: () => Promise<Avail>, installSpy?: (o: unknown) => void) {
  const made: Fake[] = [];
  class Rec { started = false; stopped = false; processLocally?: boolean; lang = ""; interimResults = false; continuous = false; maxAlternatives = 1;
    onresult: Fake["onresult"] = null; onerror: Fake["onerror"] = null; onend: Fake["onend"] = null; onspeechend = null;
    constructor() { made.push(this as unknown as Fake); }
    start() { this.started = true; } stop() { this.stopped = true; } abort() {}
    static available = avail;
    static install = async (o: unknown) => { installSpy?.(o); return true; };
  }
  (globalThis as Record<string, unknown>).SpeechRecognition = Rec;
  return made;
}
const said = (f: Fake, text: string, isFinal: boolean) => f.onresult?.({ resultIndex: 0, results: [{ isFinal, 0: { transcript: text } }] });
const handlers = () => {
  const log: string[] = [];
  return { log, h: { interim: (t: string) => log.push(`interim ${t}`), final: (t: string) => log.push(`final ${t}`), ended: () => log.push("ended"),
    error: (m: string, p: boolean) => log.push(`error ${p} ${m}`) } };
};
const tick = () => new Promise((r) => setTimeout(r, 0));
afterEach(() => { delete (globalThis as Record<string, unknown>).SpeechRecognition; });

describe("VoiceInput", () => {
  it("stop while the on-device check is pending: no recognizer starts, ended once, not listening", async () => {
    let release!: (a: Avail) => void;
    const made = install(() => new Promise((r) => { release = r; }));
    const v = new VoiceInput(), { log, h } = handlers();
    const p = v.start(h, "en-US");
    expect(v.listening).toBe(true); // already listening for the UI
    v.stop();
    expect(v.listening).toBe(false);
    release("available"); await p;
    expect(made.length).toBe(0);
    expect(log).toEqual(["ended"]);
  });

  it("two overlapping starts: only one recognizer runs", async () => {
    const made = install(async () => "available");
    const v = new VoiceInput(), a = handlers(), b = handlers();
    await Promise.all([v.start(a.h), v.start(b.h)]);
    expect(made.filter((f) => f.started).length).toBe(1);
  });

  it("stop mid-sentence then restart at once: the old session still sends its words, and doesn't end the new one", async () => {
    const made = install(async () => "unavailable");
    const v = new VoiceInput(), a = handlers(), b = handlers();
    await v.start(a.h);
    said(made[0]!, "how do I", false);
    v.stop();
    await v.start(b.h);
    made[0]!.onend?.(); // the old recognizer ends late
    expect(a.log).toEqual(["interim how do I", "final how do I"]); // its words sent; its "ended" suppressed (a newer session runs)
    expect(v.listening).toBe(true);
    said(made[1]!, "where is stage", true);
    made[1]!.onend?.();
    expect(b.log).toEqual(["interim where is stage", "final where is stage", "ended"]);
  });

  it("a final result then the end: final once, ended once", async () => {
    const made = install(async () => "available");
    const v = new VoiceInput(), { log, h } = handlers();
    await v.start(h);
    said(made[0]!, "guide me", true);
    expect(v.listening).toBe(false); // the question is complete: an answer may be read aloud right away
    expect(made[0]!.stopped).toBe(true);
    made[0]!.onend?.();
    expect(log).toEqual(["interim guide me", "final guide me", "ended"]);
  });

  it("on-device when available; online otherwise, and a downloadable model is installed for next time", async () => {
    let made = install(async () => "available");
    const v = new VoiceInput();
    await v.start(handlers().h, "en-US");
    expect(made[0]!.processLocally).toBe(true); expect(v.mode).toBe("device");
    const spy: unknown[] = [];
    made = install(async () => "downloadable", (o) => spy.push(o));
    await v.start(handlers().h, "en-US");
    expect(made[0]!.processLocally).toBeUndefined(); expect(v.mode).toBe("online");
    expect(spy).toEqual([{ langs: ["en-US"], processLocally: true }]);
    made = install(() => Promise.reject(new Error("old chrome")));
    await v.start(handlers().h, "en-US");
    expect(made[0]!.processLocally).toBeUndefined(); expect(v.mode).toBe("online");
  });

  it("errors: not-allowed asks for permission; service-not-allowed doesn't; no-speech is silent", async () => {
    const made = install(async () => "available");
    const v = new VoiceInput();
    const e = async (code: string) => { const { log, h } = handlers(); await v.start(h); made.at(-1)!.onerror?.({ error: code }); return log; };
    expect((await e("not-allowed"))[0]).toMatch(/^error true /);
    expect((await e("service-not-allowed"))[0]).toMatch(/^error false /);
    expect(await e("no-speech")).toEqual([]);
  });
});

describe("Speaker", () => {
  it("a cancelled utterance's late error doesn't end the new one; the new one's end does", () => {
    const spoken: { onend?: () => void; onerror?: () => void; text: string }[] = [];
    (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = class { onend?: () => void; onerror?: () => void; constructor(public text: string) {} };
    (globalThis as Record<string, unknown>).speechSynthesis = { getVoices: () => [], cancel() {}, speak(u: never) { spoken.push(u); } };
    const s = new Speaker(), ends: string[] = [];
    s.say("answer A", "en-US", () => ends.push("A"));
    s.say("answer B", "en-US", () => ends.push("B"));
    spoken[0]!.onerror?.(); // A was interrupted by B
    expect(ends).toEqual([]);
    expect(s.speaking).toBe(true);
    spoken[1]!.onend?.();
    expect(ends).toEqual(["B"]);
    expect(s.speaking).toBe(false);
    expect(s.lastText).toBe("answer B");
    delete (globalThis as Record<string, unknown>).SpeechSynthesisUtterance;
    delete (globalThis as Record<string, unknown>).speechSynthesis;
  });
});

describe("a voice question that names a workflow starts it", () => {
  const m = { processId: "create-task" };
  it("starts the matched workflow", () => expect(autoGuide({ canGuide: true, matched: m })).toBe("create-task"));
  it("not when nothing can be guided, or nothing matched", () => {
    expect(autoGuide({ canGuide: false, matched: m })).toBeNull();
    expect(autoGuide({ canGuide: true, matched: null })).toBeNull();
  });
  it("an empty list of field choices, or no navigation, still starts it", () => {
    expect(autoGuide({ canGuide: true, matched: m, navigateChoices: [] })).toBe("create-task");
    expect(autoGuide({ canGuide: true, matched: m, navigate: null })).toBe("create-task");
  });
  it("not when the user switched tabs while the answer loaded", () =>
    expect(autoGuide({ canGuide: true, matched: m }, { tabChanged: true })).toBeNull());
  it("not when that same guide is already running (its progress stays); another running guide is replaced", () => {
    expect(autoGuide({ canGuide: true, matched: m }, { running: "create-task" })).toBeNull();
    expect(autoGuide({ canGuide: true, matched: m }, { running: "edit-task" })).toBe("create-task");
  });
  it("not when the answer opens a field or page, or asks which field", () => {
    expect(autoGuide({ canGuide: true, matched: m, navigate: { label: "Status" } })).toBeNull();
    expect(autoGuide({ canGuide: true, matched: m, navigateChoices: [{}, {}] })).toBeNull();
  });
});
