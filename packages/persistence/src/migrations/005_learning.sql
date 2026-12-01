-- Self-healing and step learning. Labels, roles and selectors of the application's UI only: never field values.
--
-- step_heals: a step's element re-found on a changed page. Applied to plans (its selectors first) while it
-- keeps working: hits count confirmed uses, misses wrong picks or later failures; retired when misses win.
CREATE TABLE step_heals (
  tenant_id     text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  app_id        text NOT NULL,
  step_id       text NOT NULL,
  step_sig      text NOT NULL DEFAULT '',  -- what the step is (instruction + element name hash): ids shift on re-discovery
  process_id    text NOT NULL DEFAULT '',
  element_key   text NOT NULL,             -- role|name of the element the step now uses
  role          text NOT NULL DEFAULT '',
  name          text NOT NULL DEFAULT '',
  selectors     jsonb NOT NULL DEFAULT '[]',
  decided_by    text NOT NULL DEFAULT '',  -- learned | deterministic | ai
  confidence    real NOT NULL DEFAULT 0,
  hits          integer NOT NULL DEFAULT 0,
  misses        integer NOT NULL DEFAULT 0,
  status        text NOT NULL DEFAULT 'active', -- active | retired
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, app_id, step_id)
);

-- heal_events: every healing attempt and its outcome (the record the healer learns its mistakes from).
CREATE TABLE heal_events (
  id            text PRIMARY KEY,
  tenant_id     text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  app_id        text NOT NULL,
  process_id    text NOT NULL DEFAULT '',
  step_id       text NOT NULL,
  step_sig      text NOT NULL DEFAULT '',
  page_template text NOT NULL DEFAULT '',
  decided_by    text NOT NULL,             -- learned | deterministic | ai | none
  pick_key      text NOT NULL DEFAULT '',
  confidence    real NOT NULL DEFAULT 0,
  candidates    integer NOT NULL DEFAULT 0,
  outcome       text NOT NULL DEFAULT 'proposed', -- proposed | confirmed | rejected
  details       jsonb NOT NULL DEFAULT '{}',
  at            timestamptz NOT NULL DEFAULT now(),
  decided_at    timestamptz
);
CREATE INDEX heal_events_step ON heal_events (tenant_id, app_id, step_id, at DESC);

-- step_element_scores: what people do at each guided step, per element (a separate set from the knowledge).
-- element_key '' is the step itself. Turned into step importance and other ways of doing the step.
CREATE TABLE step_element_scores (
  tenant_id     text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  app_id        text NOT NULL,
  process_id    text NOT NULL,
  step_id       text NOT NULL,
  element_key   text NOT NULL DEFAULT '',
  role          text NOT NULL DEFAULT '',
  name          text NOT NULL DEFAULT '',
  shown         integer NOT NULL DEFAULT 0,
  found         integer NOT NULL DEFAULT 0,
  not_found     integer NOT NULL DEFAULT 0,
  healed        integer NOT NULL DEFAULT 0,
  completed     integer NOT NULL DEFAULT 0,
  skipped       integer NOT NULL DEFAULT 0,
  manual_done   integer NOT NULL DEFAULT 0,
  other_way     integer NOT NULL DEFAULT 0,
  total_ms      bigint NOT NULL DEFAULT 0,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, app_id, process_id, step_id, element_key)
);
