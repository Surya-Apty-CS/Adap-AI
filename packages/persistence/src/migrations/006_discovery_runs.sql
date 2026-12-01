-- What a discovery run found, per tenant application: the crawl evidence (pages, elements, selectors,
-- interactions, observations), the story drafted from it, its validation report and the knowledge pack built.
-- Discovery results live here, not in files or the code repository. Runs are immutable; the newest is "latest"
-- (used by --resume, knowledge rebuilds, story linking and the viewer).
CREATE TABLE discovery_runs (
  tenant_id   text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  app_id      text NOT NULL,
  run_id      text NOT NULL,
  run         jsonb NOT NULL,             -- DiscoveryRun
  story       jsonb NOT NULL,             -- ApplicationStory
  report      jsonb NOT NULL,             -- ValidationReport
  knowledge   jsonb,                      -- KnowledgePack built from the run (null when none)
  created_by  text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, app_id, run_id)
);
CREATE INDEX discovery_runs_latest ON discovery_runs (tenant_id, app_id, created_at DESC);
