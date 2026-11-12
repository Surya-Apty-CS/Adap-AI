/**
 * Labels a reviewer assigned (database table element_labels) applied to a run's elements, so knowledge,
 * digests and stories use them. Keyed by the stable element ID.
 */
import type { UIElement } from "@adap/shared";

export function applyLabels(elements: Iterable<UIElement>, labels: Map<string, string>): number {
  let n = 0;
  for (const e of elements) {
    const l = labels.get(e.id);
    if (!l) continue;
    e.visualLabel = l;
    e.labelSource = "review";
    n++;
  }
  return n;
}

/** Labels from the database, or none when there is no database (demo). */
export async function loadLabels(tenant: string, appId: string): Promise<Map<string, string>> {
  if (!process.env.DATABASE_URL) return new Map();
  const { connect, Store } = await import("@adap/persistence");
  const db = await connect(process.env.DATABASE_URL);
  try { return new Map((await new Store(db).elementLabels.list(tenant, appId)).map((r) => [r.elementId, r.label])); } finally { await db.close(); }
}
