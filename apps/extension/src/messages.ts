/** Message contracts between side panel, background service worker and content scripts. */
import type { Answer, AppContent, AskTurn, HealCandidate, HealDecision, HealOutcome, StepEvent, Workflow, WorkflowStep } from "@adap/shared";

export type ToBackground =
  /** history: the last few turns in the side panel, so the AI can follow up ("and how do I save it?"). */
  | { type: "ask"; tabId: number; question: string; history?: AskTurn[] }
  | { type: "guide:start"; tabId: number; processId: string; showLabel?: string }
  /** From a page balloon ("Guide me: …"): start a guide in the sender's tab. */
  | { type: "guide:start-here"; processId: string }
  | { type: "guide:stop"; tabId?: number }
  | { type: "guide:state"; tabId: number }
  | { type: "guide:goto"; tabId: number }
  | { type: "guide:skip"; tabId?: number; stepId: string }
  /** From the "where do you want to start?" balloon: the step picked, or null for the beginning. */
  | { type: "guide:start-at"; stepId: string | null }
  | { type: "guide:replan"; tabId: number }
  // from content scripts (tab comes from sender)
  | { type: "guide:step-done"; stepId: string; how: string }
  | { type: "guide:not-found"; stepId: string }
  /** The live page named a field the stored step text couldn't: keep the side panel's list in sync. */
  | { type: "guide:relabel"; stepId: string; instruction: string }
  /** Self-healing: the step's element is gone; these live elements match its labels. Answers HealDecision | null. */
  | { type: "heal:ask"; stepId: string; candidates: HealCandidate[]; pageTitle: string }
  /** Self-healing: the user's verdict on a healed element (completed the step with it, or not). */
  | { type: "heal:outcome"; outcome: Omit<HealOutcome, "pageUrl" | "appId" | "processId"> }
  /** What the user did at a guided step (step scores). */
  | { type: "step:event"; event: Omit<StepEvent, "processId"> }
  // document-sourced content
  | { type: "content:get" } // from content scripts: tips/rules/checklists for this tab's app
  | { type: "content:for-tab"; tabId: number }
  | { type: "docs:show"; tabId: number; anchorLabel: string }
  | { type: "docs:tip"; tabId: number; tipId: string }
  /** question: asked again after the user picks a record, when the field is on a record page. */
  | { type: "nav:go"; tabId: number; navigate: NonNullable<Answer["navigate"]>; question?: string; confirmed?: boolean }
  /** A field on a record: open the list, find `name` there (or let the user pick), then highlight the field. */
  | { type: "nav:record"; tabId: number; navigate: NonNullable<Answer["navigate"]>; question: string; name?: string; confirmed?: boolean }
  /** From the "unsaved changes" balloon: the user chose to leave; repeat the navigation without asking again. */
  | { type: "nav:confirmed"; request: Extract<ToBackground, { type: "nav:go" | "nav:record" }> };

/** What the page shows when a guide starts (see page:ui-state). */
export interface PageUi { windows: string[]; shown: string[] }

export type ToContent =
  /** Look for a record by name/number on this list page (scan, then the list's search box) and open it. */
  | { type: "docs:find-record"; name: string; object: string; label: string }
  /** What the page shows (headings, open windows, visible controls; labels only) for the AI agent. Answers PageSnapshot. */
  | { type: "page:snapshot" }
  /** Is there unsaved input on this page? Answer { dirty, fields }. */
  | { type: "page:dirty?" }
  /** Unsaved input: ask before leaving; "Leave" sends nav:confirmed with this request. */
  | { type: "nav:confirm-leave"; fields: string[]; request: Extract<ToBackground, { type: "nav:go" | "nav:record" }> }
  /** elsewhere: the step belongs to another page than the one open (don't point at a look-alike here). */
  | { type: "guide:show"; step: WorkflowStep; index: number; total: number; title: string; elsewhere?: boolean }
  | { type: "guide:hide" }
  /**
   * Before a guide starts: close open modals/pop-ups that would hide `step` (the first), except any window holding
   * one of `steps` (the guide's steps on this page: a form the user is filling in stays). Answers ClearResult.
   */
  | { type: "page:clear-popups"; step?: WorkflowStep; steps?: WorkflowStep[] }
  /** What the page shows: open window titles and which of `steps` are inside an open window or menu. Answers PageUi. */
  | { type: "page:ui-state"; steps: WorkflowStep[] }
  /** Ask the user where to start: each choice is a step in an open window that may be theirs. Answers guide:start-at. */
  | { type: "guide:choose-start"; title: string; choices: NonNullable<Workflow["resumeChoices"]> }
  | { type: "docs:show"; anchorLabel: string }
  | { type: "docs:tip"; tipId: string }
  /** Highlight a field (or show a note when it isn't on this page) with a "where you are" balloon. */
  | {
    type: "docs:point"; label: string | null; title: string; lines: string[]; tipId?: string;
    /** Workflows for this field/page: "Guide me" buttons in the same balloon. */
    related?: { processId: string; title: string }[]; element?: { selectors: { strategy: string; value: string; shadowHostPath: string[] }[] };
    /** The field is behind a tab/section that is closed on arrival: click this first if the field isn't there. */
    reveal?: { label: string; role: string; element?: { selectors: { strategy: string; value: string; shadowHostPath: string[] }[] } };
    /** find: look for the field, highlight it if found, answer {found}, stay silent otherwise. missing: no frame found it, show the note (top frame). */
    phase?: "find" | "missing";
  };

export type ContentResult = AppContent | null;

export interface GuideSession {
  tabId: number;
  processId: string;
  title: string;
  workflow: Workflow;
  index: number;
  completed: string[];
  status: "running" | "complete" | "stopped";
  message?: string;
  /** Page template the user was on before the latest navigation. */
  lastTemplate?: string | null;
  /** The last process step and where it should land, to recognise completion after its click. */
  finalStep?: { id: string; pageTemplate: string; urlTemplate?: string };
  /** "Take me there": highlight this field when the destination page is reached. */
  showLabel?: string;
  /** Waiting for the user to pick where to start (an open window may be theirs): what the page showed. */
  choosing?: PageUi;
  /** Steps already reported as shown (step scores count each step once per guide). */
  shownIds?: string[];
  /** "stepId:kind" of found / healed / not-found events already reported (once per step per guide). */
  reported?: string[];
  /** Heal decisions per step, by the candidates they were made for: a re-shown step doesn't ask (or pay) again. */
  healCache?: Record<string, { keys: string; decision: HealDecision }>;
}

export type FromBackground = { type: "guide:update"; session: GuideSession | null; tabId: number };
export type AskResult = { ok: true; answer: Answer } | { ok: false; error: string };
