/**
 * The three-part answer: explanation, written steps from the current page, and an action
 * (Guide me for processes; Open checklist / Show me for document-sourced content). No AI.
 */
import type { Answer, KnowledgePack, Navigate } from "@adap/shared";
import { matchDocs, type DocHit } from "./docs.js";
import { matchIntent } from "./intent.js";
import { findFieldNavigation, isHomeQuestion, pageIsTheWholeQuestion, resolvePageNavigation } from "./fieldnav.js";
import { planWorkflow, templateOf } from "./plan.js";
import { stem, tokens } from "./text.js";
/** "a receipt" / "an opportunity". */
const an = (w: string) => `${/^[aeiou]/i.test(w) ? "an" : "a"} ${w}`;

export function writtenSteps(pack: KnowledgePack, processId: string, pageUrl?: string): string[] {
  const wf = planWorkflow(pack, processId, pageUrl);
  return wf.steps.map((s) => `${s.instruction}${s.required || s.kind !== "action" ? "" : " (optional)"}`);
}

/** Where a field lives, when the user isn't on one of its pages (for "Take me there"). */
function targetFor(pack: KnowledgePack, pages: string[] | undefined, here: string | null): { targetPage?: string; targetTitle?: string } {
  if (!pages?.length || (here && pages.includes(here))) return {};
  const t = pages.find((p) => !p.includes("{") || pack.nav.some((e) => e.to === p)) ?? pages[0]!;
  const title = pack.pages.find((p) => p.template === t)?.title;
  return { targetPage: t, ...(title ? { targetTitle: title } : {}) };
}

const docItem = (pack: KnowledgePack, here: string | null) => (h: DocHit): Answer["docItems"][number] =>
  h.kind === "field" ? { kind: "field", id: h.label, title: `Where is ${h.label}?`, anchorLabel: h.label, ...targetFor(pack, h.anchor.pageTemplates, here) }
  : h.kind === "checklist" ? { kind: "checklist", id: h.item.id, title: h.item.title }
  : h.kind === "tip" ? { kind: "tip", id: h.item.id, title: h.item.title, anchorLabel: h.item.anchor.label, ...targetFor(pack, h.item.anchor.pageTemplates, here) }
  : { kind: "rule", id: h.item.id, title: h.item.title, anchorLabel: h.item.anchor.label, ...targetFor(pack, h.item.anchor.pageTemplates, here) };

function docAnswer(pack: KnowledgePack, question: string, h: DocHit, others: DocHit[], alternatives: Answer["alternatives"], here: string | null): Answer {
  const items = [h, ...others].slice(0, 4).map(docItem(pack, here));
  const base = { question, appId: pack.appId, matched: null, canGuide: false, alternatives, answeredBy: "deterministic" as const, docItems: items };
  const where = items[0]?.targetTitle ? ` It's on **${items[0].targetTitle}**: press Take me there.` : "";
  switch (h.kind) {
    case "checklist": {
      const c = h.item;
      const sections = c.parts.flatMap((p) => p.sections.filter((s) => !s.appliesWhen).map((s) => `${s.title}${s.screen ? ` (${s.screen})` : ""}`));
      return {
        ...base,
        explanation: { text: `${c.summary} ${c.description}`, source: "process" },
        steps: [
          ...(c.stopConditions.length ? [`**Stop and return to the branch** if: ${c.stopConditions.join(" · ")}`] : []),
          ...(c.preChecks.length ? [`First check for special handling: ${c.preChecks.map((p) => p.label).join(" · ")}.`] : []),
          ...sections.map((s, i) => `${i + 1}. ${s}`),
        ],
      };
    }
    case "tip":
      return {
        ...base,
        explanation: { text: h.item.summary + (h.item.appliesWhen.length ? ` Applies when ${h.item.appliesWhen.map((c) => `${c.field.label} = ${c.value}`).join(" and ")}.` : "") + where, source: "process" },
        steps: h.item.lines,
      };
    case "rule":
      return {
        ...base,
        explanation: { text: `${h.item.summary} ${h.item.message}${where}`, source: "process" },
        steps: h.item.block.length ? [`While this applies, **${h.item.block.map((b) => b.label).join(", ")}** is disabled until it's corrected.`] : [],
      };
    case "field":
      return {
        ...base,
        explanation: { text: `**${h.label}** is part of ${h.context}.${where || (h.anchor.screen ? ` You'll find it on: ${h.anchor.screen}.` : "")}`, source: "process" },
        steps: [where ? `Press **Take me there**: I'll guide you to the page and highlight it.` : `Press **Show me** to highlight it.`],
      };
  }
}

export function answerQuestion(pack: KnowledgePack, question: string, pageUrl?: string): Answer {
  const intent = matchIntent(pack, question);
  const docs = matchDocs(pack, question);
  const here = templateOf(pack, pageUrl);
  const herePage = pack.pages.find((p) => p.template === here);
  const alternatives = intent.alternatives.map((a) => ({ processId: a.process.id, title: a.process.title }));

  // Order: a process the user wants to perform (verb + object) → a checklist → a single named field
  // (open its page directly and highlight it) → other document content → definitions.
  // A field named in full by a long label beats a process found only through a verb in the same words.
  const strongField = findFieldNavigation(pack, question, pageUrl).strong;
  // "Take me to Log Event": a request to go somewhere, and a page is named by all its words: go there, even when
  // a word also reads as a verb ("log").
  const goTo = /\b(take me|go to|go back|navigate|bring me|jump to|head to|open the .* page)\b/i.test(question);
  const namedPage = goTo ? resolvePageNavigation(pack, question, pageUrl) : null;
  // Only when the verb that made a process match is part of the page's own name ("log" in "Log Event"):
  // "take me to create a new opportunity" still starts the create guide.
  const qt = new Set(tokens(question));
  const hitVerbs = (intent.best?.process.verbs ?? []).map((v) => stem(v.toLowerCase())).filter((v) => qt.has(v));
  const pageWordsOf = namedPage ? new Set(tokens(`${namedPage.label} ${namedPage.targetTitle}`)) : new Set<string>();
  const goToPage = !!namedPage && !namedPage.message && (isHomeQuestion(question) || pageIsTheWholeQuestion(pack, question, namedPage))
    && hitVerbs.every((v) => pageWordsOf.has(v));
  const processWanted = !goToPage && !strongField && intent.kind === "process" && intent.best?.verbHit && (!docs[0] || docs[0].kind === "field" || intent.best.score >= docs[0].score);
  const checklistWanted = docs[0]?.kind === "checklist";
  // "What is an opportunity?" asks for a meaning, not a place: no jump (unless it also says where/open/take me).
  const definitionOnly = intent.kind === "define" && !/\b(where|open|take|go to|show|find|highlight)\b/i.test(question);
  if (!processWanted && !checklistWanted && !definitionOnly) {
    // "new invoice" with no guide for it: open the page and point at its New button, before
    // trying single fields (a field named "Invoice" is not what a create question wants).
    const pageNav = resolvePageNavigation(pack, question, pageUrl);
    // A page named by all the question's words ("the invoices page", "payments") is the page, not a field.
    const wholePage = !!pageNav && !pageNav.message && (isHomeQuestion(question) || pageIsTheWholeQuestion(pack, question, pageNav));
    const fieldNav = pageNav?.message || wholePage ? null : findFieldNavigation(pack, question, pageUrl);
    const nav = (pageNav?.message ? pageNav : null) ?? fieldNav?.best ?? (fieldNav?.choices.length ? null : pageNav);
    // Several fields fit about equally: offer them (each opens its page), no guessing.
    if (!nav && fieldNav?.choices.length) {
      const where = (n: (typeof fieldNav.choices)[number]) => `**${n.label}** (${n.record ? an(n.record.object) : n.targetTitle})`;
      return {
        question, appId: pack.appId, matched: null, canGuide: false, alternatives, answeredBy: "deterministic", docItems: [],
        navigateChoices: fieldNav.choices,
        explanation: { text: `Which one do you mean: ${fieldNav.choices.map(where).join(", ")}?`, source: "process" },
        steps: [],
      };
    }
    if (nav) return answerForNavigation(pack, question, pageUrl, nav, { alternatives, docItems: docs.filter((d) => d.kind !== "field").slice(0, 2).map(docItem(pack, here)) });
  }

  // Document content wins when it matches at least as strongly as a process.
  const bestDoc = docs[0];
  if (bestDoc && (!intent.best || bestDoc.score >= intent.best.score)) {
    const alts = intent.best ? [{ processId: intent.best.process.id, title: intent.best.process.title }, ...alternatives] : alternatives;
    return docAnswer(pack, question, bestDoc, docs.slice(1), alts, here);
  }
  const extraDocs = docs.slice(0, 3).map(docItem(pack, here));

  if (intent.kind === "process" && intent.best) {
    const p = intent.best.process;
    const term = intent.term ?? pack.glossary.find((g) => g.term === p.terms[0]) ?? null;
    const explanation = [term?.definition, p.description, p.source === "discovered" ? "(Discovered automatically from the application; not yet verified by a test run.)" : ""].filter(Boolean).join(" ");
    const steps = writtenSteps(pack, p.id, pageUrl);
    if (herePage && steps.length) steps.unshift(`You're on **${herePage.title}**.`);
    return {
      question, appId: pack.appId,
      matched: { processId: p.id, title: p.title, confidence: intent.confidence },
      explanation: { text: explanation, source: term ? "glossary" : "process" },
      steps: [...steps, ...p.validationTips.slice(0, 2)],
      canGuide: true, alternatives, answeredBy: "deterministic", docItems: extraDocs,
    };
  }
  if (intent.kind === "define" && intent.term) {
    return {
      question, appId: pack.appId, matched: null,
      explanation: { text: intent.term.definition, source: "glossary" },
      steps: alternatives.length ? [`Related tasks you can get help with: ${alternatives.map((a) => a.title).join(", ")}.`] : [],
      canGuide: false, alternatives, answeredBy: "deterministic", docItems: extraDocs,
    };
  }
  const offer = [...pack.processes.map((p) => p.title), ...pack.checklists.map((c) => c.title), ...pack.tips.map((t) => t.title), ...pack.rules.map((r) => r.title)];
  return {
    question, appId: pack.appId, matched: null,
    explanation: { text: `I couldn't match that to a guide for ${pack.appName} yet.`, source: "none" },
    steps: offer.length ? [`I can help with: ${offer.join(", ")}.`] : [],
    canGuide: false, alternatives: pack.processes.map((p) => ({ processId: p.id, title: p.title })), answeredBy: "deterministic", docItems: [],
  };
}

/** The answer for "open this field/page": what happens now, the path for next time, where else it is. */
export function answerForNavigation(pack: KnowledgePack, question: string, pageUrl: string | undefined, nav: Navigate,
  extra: { alternatives?: Answer["alternatives"]; docItems?: Answer["docItems"] } = {}): Answer {
  const tip = nav.tipId ? pack.tips.find((t) => t.id === nav.tipId) : undefined;
  return {
    question, appId: pack.appId, matched: null, canGuide: false, alternatives: extra.alternatives ?? [], answeredBy: "deterministic", docItems: extra.docItems ?? [], navigate: nav,
    explanation: {
      text: nav.message && nav.url ? `${nav.url === pageUrl ? "" : `Opening **${nav.targetTitle}**. `}${nav.message}`
        : nav.pageOnly && nav.url ? (nav.url === pageUrl ? `You're already on **${nav.targetTitle}**.` : `Opening **${nav.targetTitle}**.`)
        : nav.url
        ? (nav.url === pageUrl ? `**${nav.label}** is on this page: it's highlighted.` : `Opening **${nav.targetTitle}** and highlighting **${nav.label}**.`)
        : nav.record?.name ? `Looking for **${nav.record.name}** in ${nav.record.listTitle}, then highlighting **${nav.label}**.`
        : nav.note!,
      source: "process",
    },
    steps: [
      ...(nav.path.length ? [`Path${nav.fromTitle ? ` from ${nav.fromTitle}` : ""}: ${nav.path.join(" → ")}`] : []),
      ...(nav.alsoOn.length ? [`Also on: ${nav.alsoOn.join(", ")}.`] : []),
      ...(tip ? tip.lines.slice(0, 1) : []),
    ],
  };
}
