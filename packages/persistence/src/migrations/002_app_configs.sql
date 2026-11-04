-- Application configuration per tenant: where the app runs, how to log in, crawl scope, approved
-- scenarios, and the customer's document content (checklists, tips, rules). Application information
-- lives here, not in the code repository. One current row per app; every change is audited.
CREATE TABLE app_configs (
  tenant_id   text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  app_id      text NOT NULL,
  config      jsonb NOT NULL,
  updated_by  text NOT NULL DEFAULT '',
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, app_id)
);
