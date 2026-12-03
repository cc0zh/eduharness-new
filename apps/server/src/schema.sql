PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  phase TEXT NOT NULL CHECK (phase IN ('probe', 'plan', 'teach', 'practice')),
  committed_key TEXT,
  arm TEXT NOT NULL DEFAULT 'S' CHECK (arm IN ('S', 'B', 'C')),
  round INTEGER NOT NULL DEFAULT 0,
  pending_tool_call_id TEXT,
  lesson_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK (status IN ('active', 'completed', 'aborted'))
);

CREATE TABLE IF NOT EXISTS messages (
  message_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK (seq > 0),
  role TEXT NOT NULL,
  run_id TEXT,
  native_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (session_id, seq)
);

CREATE TABLE IF NOT EXISTS compactions (
  compaction_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  through_seq INTEGER NOT NULL CHECK (through_seq > 0),
  summary TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS run_telemetry (
  telemetry_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  message_id TEXT REFERENCES messages(message_id) ON DELETE SET NULL,
  run_id TEXT,
  seq INTEGER CHECK (seq > 0),
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS model_requests (
  request_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  round INTEGER NOT NULL CHECK (round > 0),
  seq INTEGER NOT NULL CHECK (seq > 0),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  api TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'error', 'aborted')),
  http_status INTEGER,
  provider_request_id TEXT,
  stop_reason TEXT,
  retry_index INTEGER NOT NULL,
  system_prefix_hash TEXT NOT NULL,
  tools_hash TEXT NOT NULL,
  request_hash TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cache_read_tokens INTEGER,
  cache_write_tokens INTEGER,
  usage_source TEXT NOT NULL CHECK (usage_source IN ('provider', 'estimate', 'missing')),
  UNIQUE (session_id, seq)
);

CREATE TABLE IF NOT EXISTS question_commitments (
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  tool_call_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  awaiting_seq INTEGER NOT NULL,
  committed_key BLOB NOT NULL CHECK (length(committed_key) > 0),
  answer_points_json TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (session_id, tool_call_id)
) STRICT;

CREATE TRIGGER IF NOT EXISTS question_commitments_no_update
BEFORE UPDATE ON question_commitments BEGIN
  SELECT RAISE(ABORT, 'question commitment is immutable');
END;

CREATE TRIGGER IF NOT EXISTS question_commitments_no_delete
BEFORE DELETE ON question_commitments BEGIN
  SELECT RAISE(ABORT, 'question commitment is immutable');
END;

CREATE TRIGGER IF NOT EXISTS question_commitments_no_replace
BEFORE INSERT ON question_commitments WHEN EXISTS (
  SELECT 1 FROM question_commitments
  WHERE session_id = NEW.session_id AND tool_call_id = NEW.tool_call_id
) BEGIN
  SELECT RAISE(ABORT, 'question commitment already exists');
END;

CREATE TABLE IF NOT EXISTS answer_submissions (
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  submission_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  run_id TEXT NOT NULL,
  accepted_seq INTEGER NOT NULL,
  PRIMARY KEY (session_id, submission_id)
) STRICT;

CREATE INDEX IF NOT EXISTS messages_session_seq ON messages(session_id, seq);
CREATE INDEX IF NOT EXISTS telemetry_session_created ON run_telemetry(session_id, created_at);
