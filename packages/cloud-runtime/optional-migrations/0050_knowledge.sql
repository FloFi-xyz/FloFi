-- SPDX-License-Identifier: AGPL-3.0-only
-- BUILD-FLOFI-AGENTIC-RAG-001: published documentation FloFi reads for its
-- assistant. Four new tables, no change to any other. Public text only: no
-- tenant, account, wallet, conversation or customer data belongs here.
SET LOCAL lock_timeout = '5s';

-- One row for each source of the registry, whatever version it has now.
CREATE TABLE knowledge_documents (
  document_id text PRIMARY KEY CHECK (document_id ~ '^[a-z0-9][a-z0-9/_.-]{2,199}$'),
  kind text NOT NULL CHECK (kind IN ('OFFICIAL', 'FLOFI')),
  publisher text NOT NULL CHECK (length(publisher) BETWEEN 1 AND 100),
  license text NOT NULL CHECK (length(license) BETWEEN 1 AND 60),
  language text NOT NULL CHECK (language IN ('EN', 'PT')),
  url text CHECK (url ~ '^https://[^[:space:]]+$' AND length(url) <= 400),
  protocol text CHECK (protocol ~ '^[a-z0-9-]{2,30}$'),
  network text CHECK (network ~ '^[a-z0-9-]{2,30}$'),
  topic text NOT NULL CHECK (topic ~ '^[A-Z]{2,30}$'),
  refresh text NOT NULL CHECK (refresh ~ '^[A-Z]{2,30}$'),
  current_version integer,
  etag text CHECK (length(etag) <= 200),
  -- When the publisher was last asked and answered, and when to ask again.
  checked_at timestamptz,
  next_check_at timestamptz,
  failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  last_error text CHECK (last_error ~ '^[A-Z][A-Z0-9_]{2,80}$'),
  -- No longer in the registry: kept, and never searched.
  retired_at timestamptz
);

-- Every text a document has had. The text of a version never changes.
CREATE TABLE knowledge_versions (
  document_id text NOT NULL REFERENCES knowledge_documents (document_id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version >= 1),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  content text NOT NULL,
  source_sha256 bytea NOT NULL CHECK (length(source_sha256) = 32),
  content_sha256 bytea NOT NULL CHECK (length(content_sha256) = 32),
  reader integer NOT NULL CHECK (reader >= 1),
  revision text CHECK (length(revision) <= 80),
  retrieved_at timestamptz NOT NULL,
  -- When the publisher last changed it, when it says so.
  published_at timestamptz,
  superseded_at timestamptz,
  PRIMARY KEY (document_id, version)
);
ALTER TABLE knowledge_documents ADD CONSTRAINT knowledge_documents_current_fkey
  FOREIGN KEY (document_id, current_version) REFERENCES knowledge_versions (document_id, version) DEFERRABLE INITIALLY DEFERRED;

-- A passage is the slice [starts_at, ends_at) of its version's text.
CREATE TABLE knowledge_passages (
  passage_id text PRIMARY KEY CHECK (passage_id ~ '^d[0-9a-f]{10}$'),
  document_id text NOT NULL,
  version integer NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  section text NOT NULL CHECK (length(section) <= 600),
  starts_at integer NOT NULL CHECK (starts_at >= 0),
  ends_at integer NOT NULL CHECK (ends_at > starts_at),
  body text NOT NULL,
  body_sha256 bytea NOT NULL CHECK (length(body_sha256) = 32),
  words integer NOT NULL CHECK (words >= 1),
  search tsvector NOT NULL,
  UNIQUE (document_id, version, ordinal),
  FOREIGN KEY (document_id, version) REFERENCES knowledge_versions (document_id, version) ON DELETE CASCADE
);
CREATE INDEX knowledge_passages_search ON knowledge_passages USING gin (search);

-- Which worker is reading now. One row; a claim ends by itself.
CREATE TABLE knowledge_passes (
  name text PRIMARY KEY CHECK (name = 'ingest'),
  held_until timestamptz NOT NULL
);
