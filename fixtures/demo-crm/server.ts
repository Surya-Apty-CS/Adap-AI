/**
 * Demo CRM: the application our discovery engine learns in Milestone 1.
 * Zero dependencies (node:http). Data is in memory and resettable, which makes it a
 * "controlled test environment": approved mutating actions (Save) are safe here.
 *
 * Deliberately includes hard cases:
 *  - random element IDs on every load (input-4821…) → tests selector stability
 *  - <crm-stage-picker> with an OPEN shadow root containing a form control
 *  - <crm-theme-toggle> with a CLOSED shadow root
 *  - a cross-origin iframe (help widget served on a second port)
 *  - URL variations of one page (/accounts/1, /accounts/2, ?account=1)
 *  - client-side validation with role="alert" messages, a status toast after create
 *  - a destructive "Delete account" button and an "external" Contact support button
 */
import http from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

interface Account { id: number; name: string; industry: string }
interface Opportunity { id: number; name: string; accountId: number; closeDate: string; stage: string; probability: number; description: string }

const ACCOUNTS: Account[] = [
  { id: 1, name: "Acme Corporation", industry: "Manufacturing" },
  { id: 2, name: "Globex", industry: "Energy" },
  { id: 3, name: "Initech", industry: "Software" },
];
let opportunities: Opportunity[] = [];
let accounts: Account[] = [];
function reset() {
  accounts = ACCOUNTS.map((a) => ({ ...a }));
  opportunities = [{ id: 101, name: "Acme renewal", accountId: 1, closeDate: "2026-11-30", stage: "Negotiation", probability: 80, description: "" }];
}
reset();

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const rid = () => `input-${1000 + Math.floor(Math.random() * 9000)}`; // dynamic, changes every load
const appJs = readFileSync(fileURLToPath(new URL("./public/app.js", import.meta.url)), "utf8");
const appCss = readFileSync(fileURLToPath(new URL("./public/app.css", import.meta.url)), "utf8");

function layout(title: string, body: string, widgetOrigin: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)} · Demo CRM</title>
<link rel="stylesheet" href="/app.css"></head><body>
<header><span class="brand">Demo CRM</span><crm-theme-toggle></crm-theme-toggle></header>
<nav aria-label="Main"><a href="/">Home</a><a href="/accounts">Accounts</a><a href="/opportunities">Opportunities</a><a href="/contacts">Contacts</a><a href="/settings">Settings</a></nav>
<main>${body}</main>
<script>window.WIDGET_ORIGIN=${JSON.stringify(widgetOrigin)}</script><script src="/app.js"></script></body></html>`;
}

const pages = {
  home: () => `<h1>Welcome back</h1>
<section aria-label="Quick actions"><h2>Quick actions</h2>
  <a class="btn" href="/opportunities/new">New Opportunity</a> <a class="btn secondary" href="/accounts">View accounts</a></section>
<details><summary>What's new</summary><p>Opportunities now support close dates.</p></details>`,

  accounts: () => `<h1>Accounts</h1>
<a class="btn" href="/accounts/new">New Account</a>
<table><thead><tr><th>Name</th><th>Industry</th></tr></thead><tbody>
${accounts.map((a) => `<tr><td><a href="/accounts/${a.id}">${esc(a.name)}</a></td><td>${esc(a.industry)}</td></tr>`).join("")}
</tbody></table>`,

  account: (a: Account, created = false, saved = false) => `${created ? `<div role="status" class="toast">Account "${esc(a.name)}" was created.</div>` : ""}${saved ? `<div role="status" class="toast">Account "${esc(a.name)}" was saved.</div>` : ""}
<h1>${esc(a.name)}</h1><p>Industry: ${esc(a.industry)}</p>
<section aria-label="Account actions"><h2>Actions</h2>
<a class="btn" href="/opportunities/new?account=${a.id}">New Opportunity</a>
<a class="btn secondary" href="/accounts/${a.id}/edit">Edit</a>
<button type="button" class="danger" data-testid="delete-account" data-account="${a.id}">Delete account</button></section>`,

  accountForm: (a: Account | null, n = rid()) => `<h1>${a ? `Edit ${esc(a.name)}` : "New Account"}</h1>
<form id="account-form" aria-labelledby="acct-title" ${a ? `data-id="${a.id}"` : ""} novalidate><h2 id="acct-title">Account details</h2>
 <div class="field"><label for="${n}">Account Name *</label><input id="${n}" name="accountName" value="${a ? esc(a.name) : ""}" required><span id="err-acct" class="err" role="alert" hidden></span></div>
 <div class="field"><label for="industry">Industry</label><select id="industry" name="industry"><option value="">-- None --</option>${["Manufacturing", "Energy", "Software", "Retail", "Healthcare"].map((i) => `<option${a?.industry === i ? " selected" : ""}>${i}</option>`).join("")}</select></div>
 <div class="field"><label for="contact-type">Contact Type</label><select id="contact-type" name="contactType"><option>Customer</option><option>Billing</option><option>Employee</option></select></div>
 <div class="field"><label for="website">Website</label><input id="website" name="website" type="url" placeholder="https://"></div>
 <div class="actions"><button type="submit">Save</button> <a href="${a ? `/accounts/${a.id}` : "/accounts"}">Cancel</a></div>
</form>`,

  opportunities: (widget: string) => `<h1>Opportunities</h1>
<a class="btn" href="/opportunities/new" data-testid="new-opportunity">New Opportunity</a>
<table><thead><tr><th>Name</th><th>Stage</th><th>Close date</th></tr></thead><tbody>
${opportunities.map((o) => `<tr><td><a href="/opportunities/${o.id}">${esc(o.name)}</a></td><td>${esc(o.stage)}</td><td>${o.closeDate}</td></tr>`).join("")}
</tbody></table>
<aside aria-label="Help"><iframe name="help" title="Help center" src="${widget}/widget/help"></iframe></aside>`,

  newOpportunity: (accountId: number | null) => {
    const [n, d, desc] = [rid(), rid(), rid()];
    return `<h1>New Opportunity</h1>
<form id="opp-form" aria-labelledby="form-title" novalidate><h2 id="form-title">Opportunity details</h2>
 <div role="alert" class="summary" data-summary hidden></div>
 <div class="field"><label for="${n}">Opportunity Name *</label><input id="${n}" name="opportunityName" data-field="Name" required aria-describedby="err-name"><span id="err-name" class="err" role="alert" hidden></span></div>
 <div class="field"><label for="acct">Account</label><select id="acct" name="accountId"><option value="">-- None --</option>
 ${accounts.map((a) => `<option value="${a.id}"${a.id === accountId ? " selected" : ""}>${esc(a.name)}</option>`).join("")}</select></div>
 <div class="field"><label for="${d}">Close Date *</label><input id="${d}" type="date" name="closeDate" required><span id="err-close" class="err" role="alert" hidden></span></div>
 <div class="field"><crm-stage-picker name="stage"></crm-stage-picker><span id="err-stage" class="err" role="alert" hidden></span></div>
 <div class="field"><span id="src-label">Lead source</span><div class="combo">
   <button type="button" role="combobox" aria-labelledby="src-label" aria-haspopup="listbox" aria-expanded="false" aria-controls="src-list" data-name="leadSource">-- None --</button>
   <ul role="listbox" id="src-list" hidden><li role="option">Web</li><li role="option">Partner referral</li><li role="option">Trade show</li></ul></div></div>
 <div class="field"><label for="campaign">Campaign</label><div class="combo">
   <input id="campaign" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="campaign-list" placeholder="Search campaigns…" autocomplete="off">
   <ul role="listbox" id="campaign-list" hidden></ul></div></div>
 <div class="field"><label for="prob">Probability (%)</label><input id="prob" type="number" name="probability" readonly></div>
 <div class="field"><label for="${desc}">Description</label><textarea id="${desc}" name="description"></textarea></div>
 <div class="actions"><button type="submit">Save</button> <a href="/opportunities">Cancel</a></div>
</form>`;
  },

  opportunity: (o: Opportunity, created: boolean, saved = false) => `${created ? `<div role="status" class="toast">Opportunity "${esc(o.name)}" was created.</div>` : ""}${saved ? `<div role="status" class="toast">Opportunity "${esc(o.name)}" was saved.</div>` : ""}
<h1>${esc(o.name)}</h1><dl><dt>Account</dt><dd>${esc(accounts.find((a) => a.id === o.accountId)?.name ?? "—")}</dd>
<dt>Stage</dt><dd>${esc(o.stage)}</dd><dt>Close date</dt><dd>${o.closeDate}</dd><dt>Probability</dt><dd>${o.probability}%</dd></dl>
<a class="btn" href="/opportunities/${o.id}/edit">Edit</a> <a href="/opportunities">Back to opportunities</a>`,

  editOpportunity: (o: Opportunity, n = rid()) => `<h1>Edit ${esc(o.name)}</h1>
<form id="edit-form" aria-labelledby="edit-title" data-id="${o.id}" novalidate><h2 id="edit-title">Opportunity details</h2>
 <div class="field"><label for="${n}">Opportunity Name *</label><input id="${n}" name="opportunityName" value="${esc(o.name)}" required></div>
 <div class="field"><label for="e-sales-type">Sales Type</label><select id="e-sales-type" name="salesType"><option>New Sale</option><option>Renewal</option></select></div>
 <div class="field"><label for="e-notes">Handover Notes</label><textarea id="e-notes" name="handoverNotes" rows="5">Customer prefers email contact.</textarea></div>
 <div class="field"><label for="e-stage">Stage</label><select id="e-stage" name="stage">${["Prospecting", "Qualification", "Proposal", "Negotiation", "Quote Ready", "Closed Won"].map((s) => `<option${s === o.stage ? " selected" : ""}>${s}</option>`).join("")}</select></div>
 <div class="field"><label for="e-close">Close Date</label><input id="e-close" type="date" name="closeDate" value="${o.closeDate}"></div>
 <div class="actions"><button type="button" id="create-quote">Create Quote</button> <button type="submit">Save</button> <a href="/opportunities/${o.id}">Cancel</a></div>
 <p id="quote-status" role="status"></p>
</form>`,

  // Contacts: a "New Contact" dialog with no discovery scenario: discovery must find this use case itself.
  contacts: () => `<h1>Contacts</h1>
<button type="button" id="new-contact">New Contact</button>
<ul id="contact-list"><li>Pat Lee (Customer)</li></ul>
<div role="dialog" aria-labelledby="nc-title" id="contact-dialog" hidden>
 <h2 id="nc-title">New Contact</h2>
 <form id="contact-form" novalidate>
  <div class="field"><label for="c-first">First Name *</label><input id="c-first" name="firstName" required></div>
  <div class="field"><label for="c-last">Last Name *</label><input id="c-last" name="lastName" required></div>
  <div class="field"><label for="c-type">Contact Type</label><select id="c-type" name="contactType"><option>Customer</option><option>Billing</option><option>Employee</option></select></div>
  <div class="field"><label for="c-email">Email</label><input id="c-email" name="email" type="email"></div>
  <div class="actions"><button type="submit">Save</button> <button type="button" id="contact-cancel">Cancel</button></div>
 </form>
</div>`,

  settings: () => `<h1>Settings</h1>
<div role="tablist" aria-label="Settings sections">
 <button role="tab" id="tab-profile" aria-controls="panel-profile" aria-selected="true">Profile</button>
 <button role="tab" id="tab-notifications" aria-controls="panel-notifications" aria-selected="false">Notifications</button>
 <button role="tab" id="tab-security" aria-controls="panel-security" aria-selected="false">Security</button></div>
<section role="tabpanel" id="panel-profile" aria-labelledby="tab-profile">
 <label for="display-name">Display name</label><input id="display-name" name="displayName" value="Jordan Demo">
 <label for="email">Email</label><input id="email" type="email" name="email" value="jordan.demo@example.com"></section>
<section role="tabpanel" id="panel-notifications" aria-labelledby="tab-notifications" hidden>
 <label><input type="checkbox" name="notifyNewOpps" checked> Email me about new opportunities</label></section>
<section role="tabpanel" id="panel-security" aria-labelledby="tab-security" hidden>
 <label for="new-password">New password</label><input id="new-password" type="password" name="newPassword" autocomplete="new-password">
 <label for="api-token">API token</label><input id="api-token" name="apiToken" readonly value="sk_demo_9f8e7d6c5b4a39281706f5e4d3c2b1a0">
</section>
<button type="button" data-testid="save-settings">Save settings</button>`,
};

const widgetPage = () => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Help center</title>
<style>body{font:14px system-ui;margin:8px}</style></head><body>
<form role="search" aria-label="Help search" onsubmit="event.preventDefault();document.getElementById('res').textContent='No articles found.'">
<label for="q">Search help</label> <input id="q" name="q" type="search"> <button type="submit">Search</button></form>
<p id="res" role="status"></p>
<button type="button" onclick="alert('Support contacted (demo)')">Contact support</button></body></html>`;

export interface DemoServer { baseUrl: string; widgetUrl: string; close(): Promise<void> }

export async function startDemoServer(port = 4310, widgetPort = port + 1): Promise<DemoServer> {
  const host = "localhost";
  const widgetOrigin = `http://${host}:${widgetPort}`;
  const send = (res: http.ServerResponse, status: number, body: string, type = "text/html; charset=utf-8") => {
    res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
    res.end(body);
  };
  const app = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://${host}:${port}`);
    const p = url.pathname;
    const page = (title: string, body: string) => send(res, 200, layout(title, body, widgetOrigin));
    let m: RegExpMatchArray | null;
    if (req.method === "POST") {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        if (p === "/__reset") { reset(); return send(res, 204, ""); }
        if (p === "/api/opportunities") {
          const b = JSON.parse(raw || "{}") as Partial<Opportunity>;
          if (!b.name || !b.closeDate || !b.stage) return send(res, 422, JSON.stringify({ error: "missing fields" }), "application/json");
          const o: Opportunity = { id: 100 + opportunities.length + 1, name: String(b.name).slice(0, 80), accountId: Number(b.accountId) || 0,
            closeDate: String(b.closeDate), stage: String(b.stage), probability: Number(b.probability) || 0, description: String(b.description ?? "") };
          opportunities.push(o);
          return send(res, 201, JSON.stringify({ id: o.id }), "application/json");
        }
        if (p === "/api/accounts") {
          const b = JSON.parse(raw || "{}") as Partial<Account>;
          if (!b.name) return send(res, 422, JSON.stringify({ error: "missing name" }), "application/json");
          const a: Account = { id: Math.max(0, ...accounts.map((x) => x.id)) + 1, name: String(b.name).slice(0, 80), industry: String(b.industry ?? "") };
          accounts.push(a);
          return send(res, 201, JSON.stringify({ id: a.id }), "application/json");
        }
        if ((m = p.match(/^\/api\/accounts\/(\d+)$/))) {
          const a = accounts.find((x) => x.id === Number(m![1]));
          if (!a) return send(res, 404, "{}", "application/json");
          const b = JSON.parse(raw || "{}") as Partial<Account>;
          if (b.name) a.name = String(b.name).slice(0, 80);
          if (b.industry !== undefined) a.industry = String(b.industry);
          return send(res, 200, JSON.stringify({ id: a.id }), "application/json");
        }
        if ((m = p.match(/^\/api\/opportunities\/(\d+)$/))) {
          const o = opportunities.find((x) => x.id === Number(m![1]));
          if (!o) return send(res, 404, "{}", "application/json");
          const b = JSON.parse(raw || "{}") as Partial<Opportunity>;
          if (b.name) o.name = String(b.name).slice(0, 80);
          if (b.stage) o.stage = String(b.stage);
          if (b.closeDate) o.closeDate = String(b.closeDate);
          return send(res, 200, JSON.stringify({ id: o.id }), "application/json");
        }
        if ((m = p.match(/^\/api\/accounts\/(\d+)\/delete$/))) { accounts = accounts.filter((a) => a.id !== Number(m![1])); return send(res, 204, ""); }
        send(res, 404, "not found");
      });
      return;
    }
    if (p === "/app.js") return send(res, 200, appJs, "text/javascript");
    if (p === "/app.css") return send(res, 200, appCss, "text/css");
    if (p === "/") return page("Home", pages.home());
    if (p === "/accounts") return page("Accounts", pages.accounts());
    if (p === "/accounts/new") return page("New Account", pages.accountForm(null));
    if ((m = p.match(/^\/accounts\/(\d+)\/edit$/))) {
      const a = accounts.find((x) => x.id === Number(m![1]));
      return a ? page(`Edit ${a.name}`, pages.accountForm(a)) : send(res, 404, layout("Not found", "<h1>Account not found</h1>", widgetOrigin));
    }
    if ((m = p.match(/^\/accounts\/(\d+)$/))) {
      const a = accounts.find((x) => x.id === Number(m![1]));
      return a ? page(a.name, pages.account(a, url.searchParams.has("created"), url.searchParams.has("saved"))) : send(res, 404, layout("Not found", "<h1>Account not found</h1>", widgetOrigin));
    }
    if (p === "/opportunities") return page("Opportunities", pages.opportunities(widgetOrigin));
    if (p === "/opportunities/new") return page("New Opportunity", pages.newOpportunity(Number(url.searchParams.get("account")) || null));
    if ((m = p.match(/^\/opportunities\/(\d+)\/edit$/))) {
      const o = opportunities.find((x) => x.id === Number(m![1]));
      return o ? page(`Edit ${o.name}`, pages.editOpportunity(o)) : send(res, 404, layout("Not found", "<h1>Opportunity not found</h1>", widgetOrigin));
    }
    if ((m = p.match(/^\/opportunities\/(\d+)$/))) {
      const o = opportunities.find((x) => x.id === Number(m![1]));
      return o ? page(o.name, pages.opportunity(o, url.searchParams.has("created"), url.searchParams.has("saved"))) : send(res, 404, layout("Not found", "<h1>Opportunity not found</h1>", widgetOrigin));
    }
    if (p === "/settings") return page("Settings", pages.settings());
    if (p === "/contacts") return page("Contacts", pages.contacts());
    send(res, 404, layout("Not found", "<h1>Page not found</h1>", widgetOrigin));
  });
  const widget = http.createServer((req, res) => {
    if ((req.url ?? "").startsWith("/widget/help")) return send(res, 200, widgetPage());
    send(res, 404, "not found", "text/plain");
  });
  await Promise.all([
    new Promise<void>((r, j) => app.once("error", j).listen(port, host, () => r())),
    new Promise<void>((r, j) => widget.once("error", j).listen(widgetPort, host, () => r())),
  ]);
  return {
    baseUrl: `http://${host}:${port}`,
    widgetUrl: widgetOrigin,
    close: () => Promise.all([new Promise<void>((r) => app.close(() => r())), new Promise<void>((r) => widget.close(() => r()))]).then(() => undefined),
  };
}

// Run directly: `pnpm demo`
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.DEMO_PORT ?? 4310);
  startDemoServer(port).then((s) => console.log(`Demo CRM running at ${s.baseUrl} (help widget at ${s.widgetUrl}). Ctrl+C to stop.`));
}
