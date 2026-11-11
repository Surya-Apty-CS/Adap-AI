-- Stories: how a person would explain each page and process of an application, in on-screen words.
-- One row per story (kind page | process). Drafts are not served to users until approved.
CREATE TABLE app_stories (
  tenant_id   text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  app_id      text NOT NULL,
  kind        text NOT NULL,              -- page | process
  id          text NOT NULL,              -- page template or process id
  version     integer NOT NULL DEFAULT 1, -- bumped on every change
  status      text NOT NULL DEFAULT 'draft', -- draft | approved
  source      text NOT NULL,              -- claude-session | claude-api | human
  body        jsonb NOT NULL,
  updated_by  text NOT NULL DEFAULT '',
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, app_id, kind, id)
);
CREATE INDEX app_stories_app ON app_stories (tenant_id, app_id, status);
