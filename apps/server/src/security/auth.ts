/**
 * Authentication port. The extension sends `Authorization: Bearer <tenant API key>`.
 *  - ApiKeyAuth: database mode (production). Keys are stored hashed; revocable.
 *  - LocalDevAuth: file mode only (no database configured) → fixed tenant "local", for development.
 * An OIDC/SSO provider will implement the same interface once an identity provider is chosen.
 */
import type http from "node:http";
import type { Store } from "@adap/persistence";

export interface Principal { tenantId: string; actor: string }

export interface AuthProvider {
  readonly kind: string;
  authenticate(req: http.IncomingMessage): Promise<Principal | null>;
}

export class ApiKeyAuth implements AuthProvider {
  readonly kind = "api-key";
  constructor(private store: Store) {}
  async authenticate(req: http.IncomingMessage): Promise<Principal | null> {
    const h = req.headers.authorization ?? "";
    const key = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
    if (!key) return null;
    const t = await this.store.tenants.byApiKey(key);
    return t ? { tenantId: t.id, actor: `key:${t.id}` } : null;
  }
}

export class LocalDevAuth implements AuthProvider {
  readonly kind = "local-dev";
  async authenticate(): Promise<Principal> { return { tenantId: "local", actor: "local-dev" }; }
}

/** Fixed-window rate limit per tenant (in memory; one server instance). */
export class RateLimiter {
  private hits = new Map<string, { windowStart: number; n: number }>();
  constructor(private perMinute: number) {}
  allow(key: string): boolean {
    const now = Date.now();
    const h = this.hits.get(key);
    if (!h || now - h.windowStart >= 60_000) { this.hits.set(key, { windowStart: now, n: 1 }); return true; }
    h.n++;
    return h.n <= this.perMinute;
  }
}
