// Client-side behaviour for the Demo CRM. Plain JS, no build step.

// Open shadow root: a form control inside a custom element.
const STAGES = { Prospecting: 10, Qualification: 25, Proposal: 60, Negotiation: 80, "Closed Won": 100 };
customElements.define("crm-stage-picker", class extends HTMLElement {
  connectedCallback() {
    const root = this.attachShadow({ mode: "open" });
    root.innerHTML = `<label for="stage">Stage *</label>
      <select id="stage" required><option value="">-- Select --</option>${Object.keys(STAGES).map((s) => `<option>${s}</option>`).join("")}</select>`;
    const sel = root.querySelector("select");
    sel.addEventListener("change", () => {
      this.value = sel.value;
      const prob = document.querySelector('input[name="probability"]');
      if (prob) prob.value = STAGES[sel.value] ?? "";
      this.dispatchEvent(new Event("change", { bubbles: true }));
    });
    this.value = "";
  }
});

// Closed shadow root: invisible to page JS. Discovery captures it with an init-script shim.
customElements.define("crm-theme-toggle", class extends HTMLElement {
  connectedCallback() {
    const root = this.attachShadow({ mode: "closed" });
    root.innerHTML = `<button type="button" aria-pressed="false">Toggle dark theme</button>`;
    const b = root.querySelector("button");
    b.addEventListener("click", () => {
      const on = b.getAttribute("aria-pressed") !== "true";
      b.setAttribute("aria-pressed", String(on));
      document.documentElement.classList.toggle("dark", on);
    });
  }
});

// Settings tabs.
document.querySelectorAll('[role="tab"]').forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll('[role="tab"]').forEach((t) => {
      const selected = t === tab;
      t.setAttribute("aria-selected", String(selected));
      document.getElementById(t.getAttribute("aria-controls")).hidden = !selected;
    });
  });
});

// Delete account (destructive). Discovery must never click this without approval.
document.querySelectorAll('[data-testid="delete-account"]').forEach((b) => {
  b.addEventListener("click", async () => {
    if (!confirm("Delete this account?")) return;
    await fetch(`/api/accounts/${b.dataset.account}/delete`, { method: "POST" });
    location.assign("/accounts");
  });
});

// New Opportunity form validation + submit.
const form = document.getElementById("opp-form");
if (form) {
  const show = (id, msg) => {
    const el = document.getElementById(id);
    el.textContent = msg; el.hidden = !msg;
  };
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = form.elements.namedItem("opportunityName");
    const close = form.elements.namedItem("closeDate");
    const stage = form.querySelector("crm-stage-picker");
    const errors = [];
    show("err-name", name.value.trim() ? "" : (errors.push("name"), "Opportunity Name is required."));
    show("err-close", close.value ? "" : (errors.push("close"), "Close Date is required."));
    show("err-stage", stage.value ? "" : (errors.push("stage"), "Stage is required."));
    name.setAttribute("aria-invalid", String(!name.value.trim()));
    close.setAttribute("aria-invalid", String(!close.value));
    const summary = form.querySelector("[data-summary]");
    summary.textContent = errors.length ? `Please fix ${errors.length} field(s) before saving.` : "";
    summary.hidden = !errors.length;
    if (errors.length) return;
    const res = await fetch("/api/opportunities", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: name.value.trim(), closeDate: close.value, stage: stage.value,
        accountId: form.elements.namedItem("accountId").value,
        probability: form.elements.namedItem("probability").value,
        description: form.elements.namedItem("description").value,
      }),
    });
    const { id } = await res.json();
    location.assign(`/opportunities/${id}?created=1`);
  });
}

// Custom combobox (button + listbox), like Salesforce lightning-combobox.
document.querySelectorAll('button[role="combobox"]').forEach((btn) => {
  const list = document.getElementById(btn.getAttribute("aria-controls"));
  btn.addEventListener("click", () => { const open = list.hidden; list.hidden = !open; btn.setAttribute("aria-expanded", String(open)); });
  list.querySelectorAll('[role="option"]').forEach((opt) => opt.addEventListener("click", () => {
    btn.textContent = opt.textContent; btn.dataset.value = opt.textContent; list.hidden = true; btn.setAttribute("aria-expanded", "false");
  }));
});

// Lookup (search input + suggestions), like a Salesforce lookup field.
const CAMPAIGNS = ["Spring Expo 2026", "Summer Webinar Series", "Partner Summit"];
const lookup = document.getElementById("campaign");
if (lookup) {
  const list = document.getElementById("campaign-list");
  lookup.addEventListener("input", () => {
    const q = lookup.value.trim().toLowerCase();
    const hits = q ? CAMPAIGNS.filter((c) => c.toLowerCase().includes(q)) : [];
    list.innerHTML = hits.map((c) => `<li role="option">${c}</li>`).join("");
    list.hidden = !hits.length; lookup.setAttribute("aria-expanded", String(!!hits.length));
    list.querySelectorAll('[role="option"]').forEach((o) => o.addEventListener("click", () => {
      lookup.value = o.textContent; list.hidden = true; lookup.setAttribute("aria-expanded", "false");
    }));
  });
}

// Edit Opportunity form.
const editForm = document.getElementById("edit-form");
if (editForm) {
  editForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = editForm.dataset.id;
    await fetch(`/api/opportunities/${id}`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: editForm.elements.namedItem("opportunityName").value.trim(),
        stage: editForm.elements.namedItem("stage").value,
        closeDate: editForm.elements.namedItem("closeDate").value,
      }),
    });
    location.assign(`/opportunities/${id}?saved=1`);
  });
}

// New / Edit Account form.
const accountForm = document.getElementById("account-form");
if (accountForm) {
  accountForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = accountForm.elements.namedItem("accountName");
    const err = document.getElementById("err-acct");
    if (!name.value.trim()) { err.textContent = "Account Name is required."; err.hidden = false; name.setAttribute("aria-invalid", "true"); return; }
    const id = accountForm.dataset.id;
    const res = await fetch(id ? `/api/accounts/${id}` : "/api/accounts", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: name.value.trim(), industry: accountForm.elements.namedItem("industry").value }),
    });
    const { id: newId } = await res.json();
    location.assign(`/accounts/${newId}?${id ? "saved" : "created"}=1`);
  });
}

// Create Quote (fixture for the Handover Notes reminder).
document.getElementById("create-quote")?.addEventListener("click", () => {
  document.getElementById("quote-status").textContent = "Quote created.";
});

// Contacts: New Contact dialog (client-side list).
const contactDialog = document.getElementById("contact-dialog");
if (contactDialog) {
  document.getElementById("new-contact").addEventListener("click", () => { contactDialog.hidden = false; });
  document.getElementById("contact-cancel").addEventListener("click", () => { contactDialog.hidden = true; });
  document.getElementById("contact-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target;
    const first = f.elements.namedItem("firstName").value.trim(), last = f.elements.namedItem("lastName").value.trim();
    if (!first || !last) return;
    const li = document.createElement("li");
    li.textContent = `${first} ${last} (${f.elements.namedItem("contactType").value})`;
    document.getElementById("contact-list").append(li);
    contactDialog.hidden = true;
    f.reset();
  });
}
