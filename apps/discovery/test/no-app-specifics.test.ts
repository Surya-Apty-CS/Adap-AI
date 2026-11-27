/**
 * The tool's code stays application-neutral: what one application needs (its component library's class names,
 * its own control names, its paths) lives in that app's config in the database (`ui` profile, scenarios,
 * stories, labels), never in code. Comments may mention examples; code may not use them.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "../../..");
const DIRS = ["apps/discovery/src", "apps/extension/src", "apps/server/src", "packages/dom-engine/src", "packages/guide-core/src", "packages/shared/src", "packages/persistence/src"];
/** Names that only make sense for one application or one component library. Add to this when moving something into a UI profile. */
// (Tenant names and domains are kept out by the pre-commit scan instead: listing them here would put them in the repository.)
const DENY = [/\.p-menuitem/i, /\bpn_id_/i, /dropdown trigger/i, /press delete to remove/i,
  // Component-library popup panels: per app in ui.popupSelectors; code finds popups by ARIA role.
  /\.p-(datepicker|dropdown-panel|autocomplete-panel|multiselect-panel|overlay|connected-overlay)/, /\.slds-/, /\.Mui[A-Z]/, /\.cdk-overlay/, /\.mat-datepicker/,
  /\.select2-/, /\.choices__/, /\.ant-(select|picker)/, /\.flatpickr/, /\.react-datepicker/, /\.ui-(datepicker|autocomplete)/,
  // Business terms: the app's glossary aliases, not built-in synonyms.
  /\["vendor", "supplier"\]/, /\["deal", "opportunity"\]/, /"purchase order"/];

const files = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? files(p) : /\.(ts|js)$/.test(f) ? [p] : []; });
/** Code without comments: block comments, and line comments starting a line or after code. */
const codeOnly = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").map((l) => l.replace(/(^|\s)\/\/.*$/, "")).join("\n");

describe("tool code is application-neutral", () => {
  it("has no application- or library-specific names outside comments", () => {
    const hits: string[] = [];
    for (const d of DIRS) for (const f of files(join(ROOT, d))) {
      const code = codeOnly(readFileSync(f, "utf8"));
      for (const re of DENY) if (re.test(code)) hits.push(`${f.replace(ROOT + "/", "")}: ${re}`);
    }
    expect(hits).toEqual([]);
  });
});
