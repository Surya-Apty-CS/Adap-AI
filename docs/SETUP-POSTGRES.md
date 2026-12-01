# Set up a free Postgres database and link it to Adap

Adap runs in two modes:

| Mode | When | What you get |
|---|---|---|
| **File mode** | `DATABASE_URL` is empty (default) | Knowledge from `output/…/knowledge.json`, no login. For local development only |
| **Database mode** | `DATABASE_URL` is set | Versioned knowledge per customer (tenant), API keys for the extension, audit log, AI cost log, and execution history (used by the next phases) |

Pick **one** of the three free options below, then follow **Link it to Adap**.

---

## Option A: Postgres on your Mac with Docker (recommended)

Docker Desktop is already installed on this machine. Start Docker Desktop, then run:

```bash
docker run -d --name adap-postgres \
  -e POSTGRES_USER=adap -e POSTGRES_PASSWORD=change-me -e POSTGRES_DB=adap \
  -p 127.0.0.1:5432:5432 \
  -v adap-pgdata:/var/lib/postgresql/data \
  --restart unless-stopped \
  postgres:17
```

- `-p 127.0.0.1:5432:5432` makes it reachable only from this machine.
- `-v adap-pgdata:…` keeps the data when the container restarts or is recreated.
- Choose your own password instead of `change-me`.

Your connection string:

```
postgres://adap:change-me@localhost:5432/adap
```

Useful commands:

```bash
docker ps --filter name=adap-postgres       # is it running?
docker stop adap-postgres                   # stop
docker start adap-postgres                  # start again (data is kept)
docker exec adap-postgres pg_dump -U adap adap > adap-backup.sql   # backup
```

## Option B: Neon (free cloud Postgres)

Use this to share one database with teammates or host the server later.

1. Sign up at https://neon.tech (the free plan needs no card).
2. Create a project, for example "adap", in a region near you.
3. On the project dashboard, click **Connect** and copy the connection string. It looks like
   `postgresql://USER:PASSWORD@ep-xxxx.region.aws.neon.tech/neondb?sslmode=require`

Customer data (application configs and knowledge packs) will be stored in Neon's cloud. Check that this is allowed under your agreement with the customer before using a cloud database for their sandbox.

## Option C: no install (embedded)

```
DATABASE_URL=pglite:./.data/adap
```

This runs real Postgres inside the Adap process (PGlite), with data in `.data/`. It's fine for trying things alone; use A or B for anything shared or long-lived. Only one process can open it at a time, so stop `pnpm server` before running `pnpm db` commands.

---

## Link it to Adap

```bash
# 1. Create your local settings file (git-ignored) and paste the connection string
cp .env.example .env

#    then edit .env:  DATABASE_URL=postgres://adap:change-me@localhost:5432/adap

# 2. Create the tables
pnpm db migrate

# 3. Create the customer (tenant) and an API key for the extension
pnpm db create-tenant <tenant> "<Customer name>"
pnpm db create-key <tenant> extension      # copy the adap_… key it prints: it's shown only once

# 4. Load knowledge for that tenant: either run discovery …
pnpm discover --tenant <tenant> --app <appId>   # config from the database; the run, story and knowledge are stored there too (no files)
#    … or move runs left in output/<appId>/ by older versions into the database:
pnpm db import-runs <tenant> <appId> [--delete-files]

# 5. Check
pnpm db status

# 6. Start the answer server: http://localhost:4500 should say "Storage: database"
pnpm server

# 7. Rebuild the extension, reload it in chrome://extensions, then:
#    side panel → Settings → API key → paste the adap_… key
pnpm ext:build
```

The extension now sends the key with every request. Without it, the server answers `401: Missing or invalid API key`.

## Keys and secrets

| Secret | Where it lives | Never put it in |
|---|---|---|
| `DATABASE_URL` | `.env` on the server machine | the extension, git, chat, screenshots |
| `ANTHROPIC_API_KEY` | `.env` on the server machine | the extension, git |
| Tenant API key (`adap_…`) | the extension's Settings (identifies the customer to *our* server; revocable) | git, shared documents |

Revoke a leaked tenant key: `pnpm db status` to find the tenant, then `pnpm db revoke-key <tenant> <keyId>`, and create a new key.

## Turn on Claude (D3)

The AI features use the **Anthropic API**, which is separate from a claude.ai chat subscription.

1. Go to https://console.anthropic.com, then **Settings → API keys → Create key**.
2. Add billing (pay as you go). Typical cost per user question with the default model (Claude Haiku 5.5) is about **$0.0005**. Every call is recorded in the `ai_calls` table, and `pnpm db status` shows the total per tenant.
3. Put it in `.env`: `ANTHROPIC_API_KEY=sk-ant-…` and restart `pnpm server`. The status page then shows "AI: on".

## Troubleshooting

| Error | Fix |
|---|---|
| `ECONNREFUSED 127.0.0.1:5432` | Docker Desktop isn't running, or the container is stopped: `docker start adap-postgres` |
| `password authentication failed` | The password in `DATABASE_URL` doesn't match `POSTGRES_PASSWORD` used at `docker run` |
| `port is already allocated` at `docker run` | Another Postgres uses 5432: use `-p 127.0.0.1:5433:5432` and `…@localhost:5433/adap` |
| Neon: `SSL required` / `connection refused` | Keep `?sslmode=require` at the end of the Neon URL |
| `DATABASE_URL is not set` | The `.env` file is missing or has an empty value; run commands from the project folder |
| Extension shows `401` | The API key in the extension Settings is missing, mistyped or revoked |
