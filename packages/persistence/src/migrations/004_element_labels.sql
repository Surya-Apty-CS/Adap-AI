-- Labels a reviewer assigned to elements the page itself left unlabeled (a date field whose caption is
-- not linked to it). Keyed by the element's stable ID; applied to a run's elements before its knowledge
-- and digests are built. UI captions only, never field values.
CREATE TABLE element_labels (
  tenant_id     text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  app_id        text NOT NULL,
  element_id    text NOT NULL,
  page_template text NOT NULL DEFAULT '',
  label         text NOT NULL,
  note          text NOT NULL DEFAULT '',  -- why: the evidence the reviewer used
  source        text NOT NULL,             -- claude-session | human
  updated_by    text NOT NULL DEFAULT '',
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, app_id, element_id)
);
