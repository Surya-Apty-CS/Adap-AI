/**
 * Document-style content for the demo CRM fixture: invented for tests, not from any customer.
 * Exercises every content type: a field tip with a template and two reminders, a validation rule,
 * and a checklist with stop conditions, special-handling pre-checks and a conditional section.
 */
import type { ContentBundle } from "./config.js";

const L = (label: string, extra: Record<string, unknown> = {}) => ({ label, match: "exact" as const, ...extra });

export const demoContent: ContentBundle = {
  sources: [
    { id: "demo-handover-guide", title: "Demo: Renewal handover guide" },
    { id: "demo-data-rules", title: "Demo: CRM data rules" },
    { id: "demo-deal-checklist", title: "Demo: Deal handover checklist", version: "1.0" },
  ],
  tips: [
    {
      id: "handover-notes-renewal",
      title: "Handover Notes for renewals",
      summary: "Enter the five handover items in Handover Notes, numbered 1 to 5.",
      aliases: ["handover notes", "handover note", "renewal notes", "five items", "5 items"],
      sourceId: "demo-handover-guide",
      anchor: L("Handover Notes", { screen: "Opportunity › Edit (Sales Type = Renewal)" }),
      appliesWhen: [{ field: L("Sales Type"), op: "equals", value: "Renewal" }],
      lines: [
        "For **renewal** opportunities, add these five items in Handover Notes, numbered **1 to 5**:",
        "**1. Current scope**: what the customer has today.",
        "**2. Contract term (months)**",
        "**3. Pricing change (Yes/No)**",
        "**4. Decision maker**",
        "**5. Open risks** raised by the customer.",
        "Keep any existing notes: **add** the five items, don't overwrite earlier notes.",
      ],
      template: "1. Current scope: \n2. Contract term (months): \n3. Pricing change (Yes/No): \n4. Decision maker: \n5. Open risks: ",
      reminders: [
        { id: "before-create-quote", kind: "before-click", target: L("Create Quote", { role: "button" }),
          message: "Before creating the quote, complete the five **Handover Notes** items (1–5) for this renewal." },
        { id: "at-quote-ready", kind: "on-value", field: L("Stage"), op: "equals", value: "Quote Ready",
          message: "This renewal reached **Quote Ready** but Handover Notes items 1–5 aren't complete. Go back to Handover Notes and add them." },
      ],
      restrictive: false,
      textSource: "catalog",
    },
  ],
  rules: [
    {
      id: "employee-contact-type",
      title: "Employee Contact Type",
      summary: "\"Employee\" is reserved for your own staff.",
      aliases: ["employee contact type", "contact type", "employee contact", "contact type employee"],
      sourceId: "demo-data-rules",
      when: [{ field: L("Contact Type"), op: "equals", value: "Employee" }],
      block: [L("Save", { role: "button" })],
      anchor: L("Contact Type"),
      message: "\"Employee\" is only for your own company's staff. Choose the contact type that matches this contact. Save is disabled while Employee is selected.",
      textSource: "catalog",
    },
  ],
  checklists: [
    {
      id: "deal-handover",
      title: "Deal Handover Checklist",
      summary: "Checks before handing a won deal to delivery.",
      description: "Demo checklist: what to verify on the account and the opportunity before handover.",
      aliases: ["deal handover", "handover checklist", "deal handover checklist", "hand over a deal", "before handover"],
      sourceId: "demo-deal-checklist",
      stopConditions: ["The signed order form is missing.", "No decision maker is recorded."],
      preChecks: [{ id: "pc-a", label: "Multi-year contract", sectionId: "A" }],
      parts: [
        { title: "Part 1: Account", sections: [
          { id: "1", title: "Account details", screen: "Account › Edit", items: [
            { id: "1.1", text: "Industry is set.", anchor: L("Industry") },
            { id: "1.2", text: "Main contact's Contact Type is correct.", anchor: L("Contact Type") },
          ] },
        ] },
        { title: "Part 2: Opportunity", sections: [
          { id: "2", title: "Opportunity details", screen: "Opportunity › Edit", items: [
            { id: "2.1", text: "Signed order form is attached.", stop: true },
            { id: "2.2", text: "Close Date is the signature date.", anchor: L("Close Date") },
            { id: "2.3", text: "Handover Notes items 1–5 are filled.", onlyIf: "Sales Type is Renewal.", anchor: L("Handover Notes") },
          ] },
          { id: "A", title: "Multi-year contracts", appliesWhen: "Multi-year contract", items: [
            { id: "A.1", text: "Contract term (months) is in Handover Notes.", note: "Item 2 of the template." },
          ] },
        ] },
      ],
      textSource: "catalog",
    },
  ],
};
