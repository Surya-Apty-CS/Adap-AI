// @vitest-environment jsdom
/** StepTracker: what a guided step reports, and the verdict on a healed element. */
import { beforeEach, describe, expect, it } from "vitest";
import type { HealDecision, WorkflowStep } from "@adap/shared";

const sent: { type: string; event?: { kind: string; key?: string }; outcome?: { outcome: string; key: string } }[] = [];
(globalThis as unknown as { chrome: unknown }).chrome = { runtime: { sendMessage: async (m: (typeof sent)[number]) => { sent.push(m); } } };
const { StepTracker } = await import("../src/heal.js");

const step = (required: boolean): WorkflowStep => ({
  id: "s1", kind: "action", source: "process", action: "click", instruction: "Click **Save**", pageTemplate: "/x", required, skipIfFilled: false, completion: { kind: "click" },
});
const decision: HealDecision = { pick: "c1", confidence: 0.8, decidedBy: "ai", reason: "", healId: "heal_1", scores: [] };
const press = (el: Element) => el.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
const kinds = () => sent.filter((m) => m.type === "step:event").map((m) => m.event!.kind);
const verdicts = () => sent.filter((m) => m.type === "heal:outcome").map((m) => m.outcome!.outcome);

beforeEach(() => {
  sent.length = 0;
  document.body.innerHTML = `<button id="save">Save</button><button id="post">Post</button>
    <table><tr><td><a href="#" id="row">Acme Corp, 42 000</a></td></tr></table>
    <label for="f">Notes</label><input id="f" value="secret value">`;
});

describe("StepTracker", () => {
  it("done with the healed element: completed and confirmed, once", async () => {
    const t = new StepTracker(step(true), document.getElementById("save"), decision);
    t.finish("clicked");
    t.finish("clicked");
    await Promise.resolve();
    expect(kinds()).toEqual(["healed", "completed"]);
    expect(verdicts()).toEqual(["confirmed"]);
  });

  it("Done after using another control: that control is the other way, and the healed pick is rejected", async () => {
    const t = new StepTracker(step(true), document.getElementById("save"), decision);
    press(document.getElementById("post")!);
    t.finish("manual");
    await Promise.resolve();
    expect(kinds()).toEqual(["healed", "manual-done", "other-way"]);
    expect(sent.find((m) => m.event?.kind === "other-way")!.event!.key).toBe("button|post");
    expect(verdicts()).toEqual(["rejected"]);
  });

  it("never records a row's text or a field's value as another way; a field is named by its caption", async () => {
    const t = new StepTracker(step(true), document.getElementById("save"), null);
    press(document.getElementById("row")!);
    t.finish("manual");
    expect(kinds()).toEqual(["found", "manual-done"]);
    const t2 = new StepTracker(step(true), document.getElementById("save"), null);
    press(document.getElementById("f")!);
    t2.finish("manual");
    const other = sent.filter((m) => m.event?.kind === "other-way").map((m) => m.event!.key);
    expect(other).toEqual(["textbox|notes"]);
    expect(JSON.stringify(sent)).not.toContain("secret value");
    expect(JSON.stringify(sent)).not.toContain("Acme");
  });

  it("a skip rejects a healed pick only on a required step", async () => {
    new StepTracker(step(false), document.getElementById("save"), decision).finish("skip");
    expect(verdicts()).toEqual([]);
    new StepTracker(step(true), document.getElementById("save"), decision).finish("skip");
    expect(verdicts()).toEqual(["rejected"]);
  });
});
