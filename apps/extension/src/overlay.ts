/**
 * The guidance balloon: a highlight ring around the target plus a card with the instruction.
 * Rendered inside its own shadow root so the host app's CSS can't break it (and ours can't break the app).
 * The root is "open" so automated tests can read it; the app's own scripts never look for it.
 */
const CSS = `
:host { all: initial; }
.ring { position: fixed; pointer-events: none; border: 3px solid #2f6fed; border-radius: 8px; box-shadow: 0 0 0 4px rgba(47,111,237,.25), 0 0 0 9999px rgba(15,23,42,.18); transition: all .15s ease; z-index: 2147483646; }
.card { position: fixed; z-index: 2147483647; width: 300px; box-sizing: border-box; background: #fff; color: #1d2433; border-radius: 10px; padding: 12px 14px; font: 14px/1.45 system-ui, -apple-system, Segoe UI, sans-serif; box-shadow: 0 10px 30px rgba(15,23,42,.25); border: 1px solid #dfe3ea; }
.meta { font-size: 12px; color: #5d6678; margin-bottom: 4px; display: flex; justify-content: space-between; gap: 8px; }
.instr { font-size: 15px; font-weight: 500; margin: 2px 0 6px; }
.detail { font-size: 13px; color: #48505f; margin-bottom: 8px; }
.row { display: flex; gap: 6px; justify-content: flex-end; flex-wrap: wrap; }
button { font: 13px system-ui, sans-serif; border-radius: 6px; padding: 5px 10px; cursor: pointer; border: 1px solid #c8cfda; background: #fff; color: #1d2433; }
button.primary { background: #2f6fed; border-color: #2f6fed; color: #fff; }
button.link { border: none; background: none; color: #5d6678; padding: 5px 4px; }
@media (prefers-color-scheme: dark) {
  .card { background: #1d222b; color: #e6e9ef; border-color: #333a46; }
  .meta, .detail { color: #a6aebb; }
  button { background: #262c37; color: #e6e9ef; border-color: #3a4250; }
}`;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const md = (s: string) => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");

export interface BalloonContent {
  stepId: string; title: string; index: number; total: number;
  instruction: string; detail?: string; required: boolean; anchored: boolean;
}

export interface InfoContent {
  title: string;
  /** Lines of guidance; **bold** allowed. */
  lines: string[];
  tone?: "info" | "warn";
  buttons: { label: string; primary?: boolean; onClick(): void }[];
}

export class Balloon {
  private host: HTMLElement;
  private root: ShadowRoot;
  private ring: HTMLDivElement;
  private card: HTMLDivElement;
  private raf = 0;
  private anchor: Element | null = null;

  constructor(private handlers: { done(): void; skip(): void; stop(): void }, id = "adap-guide-root") {
    this.host = document.createElement("adap-guide");
    this.host.id = id;
    this.root = this.host.attachShadow({ mode: "open" });
    this.root.innerHTML = `<style>${CSS}</style><div class="ring" hidden></div><div class="card" data-adap-card></div>`;
    this.ring = this.root.querySelector(".ring")!;
    this.card = this.root.querySelector(".card")!;
    document.documentElement.append(this.host);
  }

  show(anchor: Element | null, c: BalloonContent): void {
    this.anchor = anchor;
    this.host.dataset.stepId = c.stepId;
    this.host.dataset.anchored = String(!!anchor);
    this.card.innerHTML = `
      <div class="meta"><span>${esc(c.title)}</span><span>Step ${c.index + 1} of ${c.total}</span></div>
      <div class="instr" data-adap-instruction>${md(c.instruction)}${c.required ? "" : ' <span style="font-weight:400;color:#5d6678">(optional)</span>'}</div>
      ${c.detail ? `<div class="detail">${md(c.detail)}</div>` : ""}
      ${c.anchored ? "" : `<div class="detail">I can't point at it on this page. Do it yourself, then press Done.</div>`}
      <div class="row">
        <button class="link" data-act="stop">Stop guide</button>
        ${c.required ? "" : `<button data-act="skip">Skip</button>`}
        <button class="primary" data-act="done">Done</button>
      </div>`;
    this.card.querySelectorAll("button").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      const act = (b as HTMLElement).dataset.act as "done" | "skip" | "stop";
      this.handlers[act]();
    }));
    if (anchor) anchor.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    cancelAnimationFrame(this.raf);
    const tick = () => { this.position(); this.raf = requestAnimationFrame(tick); };
    tick();
  }

  /** A general balloon (field tip, rule message, "here it is"), not a workflow step. */
  showInfo(anchor: Element | null, c: InfoContent): void {
    this.anchor = anchor;
    this.host.dataset.kind = "info";
    this.card.style.borderColor = c.tone === "warn" ? "#d97706" : "";
    this.card.innerHTML = `
      <div class="meta"><span>${esc(c.title)}</span></div>
      ${c.lines.map((l, i) => `<div class="${i === 0 ? "instr" : "detail"}" ${i === 0 ? "data-adap-instruction" : ""}>${md(l)}</div>`).join("")}
      <div class="row">${c.buttons.map((b, i) => `<button class="${b.primary ? "primary" : ""}" data-i="${i}">${esc(b.label)}</button>`).join("")}</div>`;
    this.card.querySelectorAll<HTMLButtonElement>("button[data-i]").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      c.buttons[Number(b.dataset.i)]!.onClick();
    }));
    if (anchor) anchor.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    cancelAnimationFrame(this.raf);
    const tick = () => { this.position(); this.raf = requestAnimationFrame(tick); };
    tick();
  }

  private position(): void {
    const r = this.anchor?.isConnected ? this.anchor.getBoundingClientRect() : null;
    const vw = window.innerWidth, vh = window.innerHeight;
    const cw = this.card.offsetWidth || 300, ch = this.card.offsetHeight || 120;
    if (!r || (r.width === 0 && r.height === 0)) {
      this.ring.hidden = true;
      Object.assign(this.card.style, { top: "16px", left: `${Math.max(8, vw - cw - 16)}px` });
      return;
    }
    this.ring.hidden = false;
    Object.assign(this.ring.style, { top: `${r.top - 4}px`, left: `${r.left - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
    const below = r.bottom + 12 + ch < vh;
    const top = below ? r.bottom + 12 : Math.max(8, r.top - ch - 12);
    const left = Math.min(Math.max(8, r.left), vw - cw - 8);
    Object.assign(this.card.style, { top: `${top}px`, left: `${left}px` });
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.host.remove();
  }
}
