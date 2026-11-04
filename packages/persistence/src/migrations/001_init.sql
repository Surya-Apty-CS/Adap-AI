-- 001: tenants, API keys, applications, versioned knowledge and workflows, executions, audit, AI cost log.
-- Every business table carries tenant_id; all queries filter by it (tenant isolation).

CREATE TABLE tenants (
  id          text PRIMARY KEY,
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE api_keys (
  id          text PRIMARY KEY,
  tenant_id   text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  key_hash    text NOT NULL UNIQUE,          -- sha256 of the key; the key itself is shown once and never stored
  label       text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);

CREATE TABLE applications (
  tenant_id   text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  id          text NOT NULL,
  name        text NOT NULL,
  origin      text NOT NULL,                 -- where the app runs, e.g. https://app.example.com
  environment text NOT NULL,                 -- demo | sandbox | production
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX applications_origin ON applications (tenant_id, origin);

-- Each discovery run (or catalog rebuild) becomes a new immutable version. Executions pin a version.
CREATE TABLE knowledge_versions (
  tenant_id   text NOT NULL,
  app_id      text NOT NULL,
  version     integer NOT NULL,
  run_id      text NOT NULL,
  pack        jsonb NOT NULL,
  created_by  text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, app_id, version),
  FOREIGN KEY (tenant_id, app_id) REFERENCES applications (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE workflows (
  tenant_id        text NOT NULL,
  app_id           text NOT NULL,
  id               text NOT NULL,
  title            text NOT NULL,
  current_version  integer NOT NULL,
  PRIMARY KEY (tenant_id, app_id, id),
  FOREIGN KEY (tenant_id, app_id) REFERENCES applications (tenant_id, id) ON DELETE CASCADE
);

-- A workflow gets a new version only when its definition actually changes (content hash).
CREATE TABLE workflow_versions (
  tenant_id          text NOT NULL,
  app_id             text NOT NULL,
  workflow_id        text NOT NULL,
  version            integer NOT NULL,
  knowledge_version  integer NOT NULL,
  definition_hash    text NOT NULL,
  definition         jsonb NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, app_id, workflow_id, version),
  FOREIGN KEY (tenant_id, app_id, workflow_id) REFERENCES workflows (tenant_id, app_id, id) ON DELETE CASCADE
);

CREATE TABLE executions (
  id                 text PRIMARY KEY,
  tenant_id          text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  app_id             text NOT NULL,
  workflow_id        text NOT NULL,
  workflow_version   integer NOT NULL,
  knowledge_version  integer NOT NULL,
  mode               text NOT NULL,          -- guided | autocomplete
  status             text NOT NULL,          -- running | paused | stopped | complete | failed
  progress           jsonb NOT NULL DEFAULT '{}'::jsonb,
  user_ref           text NOT NULL DEFAULT '',
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX executions_tenant ON executions (tenant_id, updated_at DESC);

CREATE TABLE audit_log (
  id          bigserial PRIMARY KEY,
  tenant_id   text NOT NULL,
  actor       text NOT NULL,
  action      text NOT NULL,
  target      text NOT NULL DEFAULT '',
  details     jsonb NOT NULL DEFAULT '{}'::jsonb,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_tenant ON audit_log (tenant_id, at DESC);

CREATE TABLE ai_calls (
  id             bigserial PRIMARY KEY,
  tenant_id      text NOT NULL,
  operation      text NOT NULL,
  provider       text NOT NULL,
  model          text NOT NULL,
  input_tokens   integer NOT NULL DEFAULT 0,
  output_tokens  integer NOT NULL DEFAULT 0,
  cost_usd       numeric(12, 6) NOT NULL DEFAULT 0,
  latency_ms     integer NOT NULL DEFAULT 0,
  ok             boolean NOT NULL,
  error          text,
  at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_calls_tenant ON ai_calls (tenant_id, at DESC);
