/**
 * Database connection. One small interface over two engines:
 *   DATABASE_URL=postgres://user:pass@host:5432/db   → real Postgres (node-postgres pool)
 *   DATABASE_URL=pglite:./.data/adap                  → embedded Postgres (PGlite, WebAssembly; dev/tests)
 *   DATABASE_URL=pglite:memory                        → in-memory PGlite (tests)
 * Both speak the same SQL, so repositories don't know which one they run on.
 */
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";

export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /** Run a multi-statement script (migrations). */
  exec(sql: string): Promise<void>;
  /** Run fn inside one transaction. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  readonly kind: "postgres" | "pglite";
}

export async function connect(url: string): Promise<Db> {
  if (url.startsWith("pglite:")) {
    const where = url.slice("pglite:".length);
    const lite = where === "memory" || where === "" ? new PGlite() : new PGlite(where);
    await lite.waitReady;
    const wrap = (q: Pick<PGlite, "query" | "exec">): Db => ({
      kind: "pglite",
      query: async (sql, params) => ({ rows: (await q.query(sql, params as unknown[])).rows as never[] }),
      exec: async (sql) => { await q.exec(sql); },
      tx: (fn) => lite.transaction((t) => fn(wrap(t))),
      close: () => lite.close(),
    });
    return wrap(lite);
  }
  if (!/^postgres(ql)?:\/\//.test(url)) throw new Error("DATABASE_URL must start with postgres://, postgresql:// or pglite:");
  const pool = new pg.Pool({ connectionString: url, max: 10, idleTimeoutMillis: 30_000 });
  const db: Db = {
    kind: "postgres",
    query: async (sql, params) => ({ rows: (await pool.query(sql, params as unknown[])).rows }),
    exec: async (sql) => { await pool.query(sql); },
    tx: async (fn) => {
      const client = await pool.connect();
      const inner: Db = {
        kind: "postgres",
        query: async (sql, params) => ({ rows: (await client.query(sql, params as unknown[])).rows }),
        exec: async (sql) => { await client.query(sql); },
        tx: (f) => f(inner),
        close: async () => {},
      };
      try {
        await client.query("BEGIN");
        const r = await fn(inner);
        await client.query("COMMIT");
        return r;
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
  await db.query("SELECT 1"); // fail fast with a clear error if the URL is wrong
  return db;
}
