/** Where the server gets knowledge packs: files (dev) or the database (versioned, per tenant). */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type KnowledgePack, StorySet } from "@adap/shared";
import type { Store } from "@adap/persistence";
import { applyStories } from "@adap/guide-core";
import { DEFAULT_TENANT, siteOf, tenantConfig, urlAllowed } from "@adap/shared/tenants";
import { PackStore } from "./packs.js";

export interface KnowledgeSource {
  readonly kind: "files" | "database";
  all(tenantId: string): Promise<{ pack: KnowledgePack; version: number }[]>;
}

export class FileKnowledgeSource implements KnowledgeSource {
  readonly kind = "files" as const;
  private files: PackStore;
  constructor(dir: string) { this.files = new PackStore(dir); }
  get dir(): string { return this.files.dir; }
  /**
   * Dev mode (no database): only the local development tenant's apps (the demo on localhost). Tenant applications'
   * knowledge is served from the database only, so a stray pack file is never shown on another app.
   * Stories from output/<app>/latest/stories.json (if present) are applied like approved ones.
   */
  async all(): Promise<{ pack: KnowledgePack; version: number }[]> {
    const local = (tenantConfig(DEFAULT_TENANT)?.apps ?? []).flatMap((a) => a.urls).map(siteOf);
    return this.files.all().filter((pack) => urlAllowed(pack.origin, local)).map((pack) => {
      const f = join(this.files.dir, pack.appId, "latest", "stories.json");
      let stories: StorySet | null = null;
      try { if (existsSync(f)) stories = StorySet.parse(JSON.parse(readFileSync(f, "utf8"))); } catch (e) { console.warn(`Ignoring invalid ${f}: ${(e as Error).message.split("\n")[0]}`); }
      return { pack: applyStories(pack, stories), version: 0 };
    });
  }
}

export class DbKnowledgeSource implements KnowledgeSource {
  readonly kind = "database" as const;
  constructor(private store: Store) {}
  /**
   * Latest pack per app, with the tenant's approved stories applied (pages, guides with human targets) and
   * the app's current UI profile and any newer glossary terms from its config (edits apply without rebuilding the pack).
   */
  async all(tenantId: string): Promise<{ pack: KnowledgePack; version: number }[]> {
    return Promise.all((await this.store.knowledge.latestAll(tenantId)).map(async (k) => {
      const pack = applyStories(k.pack, await this.store.stories.get(tenantId, k.appId, true));
      const cfg = await this.store.appConfigs.get(tenantId, k.appId).catch(() => null);
      if (!cfg) return { pack, version: k.version };
      // Glossary terms added to the config since the pack was built (the pack's own entries win).
      const have = new Set(pack.glossary.map((g) => g.term.toLowerCase()));
      const added = cfg.content.glossary.filter((g) => !have.has(g.term.toLowerCase())).map((g) => ({ ...g, source: "catalog" as const }));
      return { pack: { ...pack, ui: { popupSelectors: cfg.ui.popupSelectors }, glossary: [...pack.glossary, ...added] }, version: k.version };
    }));
  }
}

/** Where an app runs: its pack's origin plus the tenant config's URLs for it (scheme + host, as the extension matches). */
export function appSites(tenantId: string, pack: KnowledgePack): string[] {
  const urls = tenantConfig(tenantId)?.apps.find((a) => a.id === pack.appId)?.urls ?? [];
  return [...new Set([pack.origin, ...urls].flatMap((u) => { try { return [siteOf(u)]; } catch { return []; } }))];
}

/**
 * The knowledge for the application the page is on, or null. Strictly by the page's URL: an app's knowledge is used
 * only on that app's own sites (Salesforce's on Salesforce, Aspire's on Aspire), never picked by app ID alone.
 * An app ID sent by the client must agree with the page (a guide doesn't carry over to another app).
 */
export async function packFor(src: KnowledgeSource, tenantId: string, pageUrl?: string, appId?: string) {
  if (!pageUrl) return null;
  const hit = (await src.all(tenantId)).find((x) => urlAllowed(pageUrl, appSites(tenantId, x.pack))) ?? null;
  return hit && (!appId || hit.pack.appId === appId) ? hit : null;
}
