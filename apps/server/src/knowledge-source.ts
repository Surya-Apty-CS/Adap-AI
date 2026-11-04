/** Where the server gets knowledge packs: files (dev) or the database (versioned, per tenant). */
import type { KnowledgePack } from "@adap/shared";
import type { Store } from "@adap/persistence";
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
  async all(): Promise<{ pack: KnowledgePack; version: number }[]> {
    return this.files.all().map((pack) => ({ pack, version: 0 }));
  }
}

export class DbKnowledgeSource implements KnowledgeSource {
  readonly kind = "database" as const;
  constructor(private store: Store) {}
  async all(tenantId: string): Promise<{ pack: KnowledgePack; version: number }[]> {
    return (await this.store.knowledge.latestAll(tenantId)).map((k) => ({ pack: k.pack, version: k.version }));
  }
}

export async function packFor(src: KnowledgeSource, tenantId: string, pageUrl?: string, appId?: string) {
  const all = await src.all(tenantId);
  let origin: string | null = null;
  try { origin = pageUrl ? new URL(pageUrl).origin : null; } catch { /* invalid url */ }
  return all.find((x) => x.pack.origin === origin) ?? (appId ? all.find((x) => x.pack.appId === appId) : undefined) ?? null;
}
