/** Loads knowledge packs from output/<app>/latest/knowledge.json and reloads them when the file changes. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { KnowledgePack } from "@adap/shared";

export class PackStore {
  private cache = new Map<string, { mtime: number; pack: KnowledgePack }>();
  constructor(private outDir: string) {}
  get dir(): string { return this.outDir; }

  all(): KnowledgePack[] {
    if (!existsSync(this.outDir)) return [];
    const packs: KnowledgePack[] = [];
    for (const app of readdirSync(this.outDir)) {
      const f = join(this.outDir, app, "latest", "knowledge.json");
      if (!existsSync(f)) continue;
      const mtime = statSync(f).mtimeMs;
      let c = this.cache.get(f);
      if (!c || c.mtime !== mtime) {
        try {
          c = { mtime, pack: KnowledgePack.parse(JSON.parse(readFileSync(f, "utf8"))) };
          this.cache.set(f, c);
        } catch (e) {
          console.warn(`Skipping invalid knowledge pack ${f}: ${(e as Error).message.split("\n")[0]}`);
          continue;
        }
      }
      packs.push(c.pack);
    }
    return packs;
  }

  byId(appId: string | undefined): KnowledgePack | null {
    return appId ? this.all().find((p) => p.appId === appId) ?? null : null;
  }

  /** The pack whose app runs on this page's origin. */
  forUrl(pageUrl: string | undefined): KnowledgePack | null {
    if (!pageUrl) return null;
    let origin: string;
    try { origin = new URL(pageUrl).origin; } catch { return null; }
    return this.all().find((p) => p.origin === origin) ?? null;
  }
}
