-- Everything the system knows. Collected business data lives only here, so one purge removes it all.

CREATE TABLE settings (
  key   text PRIMARY KEY,
  value jsonb NOT NULL
);

CREATE TABLE login_attempts (
  id  serial PRIMARY KEY,
  who text NOT NULL,
  at  timestamptz NOT NULL DEFAULT now()
);

-- One goal typed by a manager
CREATE TABLE runs (
  id          serial PRIMARY KEY,
  goal        text NOT NULL,
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed', 'refused')),
  stage       text NOT NULL DEFAULT 'plan' CHECK (stage IN ('plan', 'scout', 'analyse', 'campaign', 'done')),
  plan        jsonb,
  options     jsonb NOT NULL DEFAULT '{}',
  error       text,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  lease_until timestamptz
);

-- The log: what each agent did, what it found, what it cost
CREATE TABLE steps (
  id         serial PRIMARY KEY,
  run_id     int REFERENCES runs ON DELETE CASCADE,
  agent      text NOT NULL,
  action     text NOT NULL,
  status     text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'warn', 'error')),
  summary    text NOT NULL,
  detail     jsonb,
  url        text,
  model      text,
  tokens_in  int NOT NULL DEFAULT 0,
  tokens_out int NOT NULL DEFAULT 0,
  cost_usd   numeric(12, 6) NOT NULL DEFAULT 0,
  ms         int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX steps_run ON steps (run_id, id);

-- What a source looked like when we read it. Used as proof, and as a stand-in when the site is down.
CREATE TABLE snapshots (
  id         serial PRIMARY KEY,
  source_key text NOT NULL,
  url        text NOT NULL,
  content    text NOT NULL,
  hash       text NOT NULL,
  method     text NOT NULL CHECK (method IN ('auto', 'hand', 'archive')),
  label      text, -- hand lookups only: state|district
  added_by   text,
  fetched_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX snapshots_source ON snapshots (source_key, url, fetched_at DESC);

-- Records the AI read from a snapshot, so an unchanged page is never paid for twice
CREATE TABLE extracts (
  hash    text NOT NULL,
  version text NOT NULL,
  records jsonb NOT NULL,
  PRIMARY KEY (hash, version)
);

-- Which district a pin code belongs to, so the pin service is asked once
CREATE TABLE pins (
  pin      text PRIMARY KEY,
  district text NOT NULL,
  state    text NOT NULL
);

CREATE TABLE businesses (
  id         serial PRIMARY KEY,
  name       text NOT NULL,
  name_key   text NOT NULL,
  state      text NOT NULL,
  district   text,
  address    text,
  pin        text,
  phones     jsonb NOT NULL DEFAULT '[]',
  emails     jsonb NOT NULL DEFAULT '[]',
  website    text,
  shares_contact_with jsonb NOT NULL DEFAULT '[]',
  looks_like jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX businesses_key ON businesses (state, name_key);

CREATE TABLE evidence (
  id          serial PRIMARY KEY,
  business_id int NOT NULL REFERENCES businesses ON DELETE CASCADE,
  snapshot_id int REFERENCES snapshots ON DELETE SET NULL,
  source_key  text NOT NULL,
  source_name text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('portal', 'state_list', 'older_list', 'business_register', 'website', 'deactivated')),
  url         text NOT NULL,
  method      text NOT NULL CHECK (method IN ('auto', 'hand', 'archive')),
  matched_by  text NOT NULL,
  data        jsonb NOT NULL,
  fingerprint text NOT NULL,
  seen_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, source_key, fingerprint)
);

-- A business inside one goal: what the analyst found and the score
CREATE TABLE leads (
  run_id      int NOT NULL REFERENCES runs ON DELETE CASCADE,
  business_id int NOT NULL REFERENCES businesses ON DELETE CASCADE,
  in_depth    boolean NOT NULL DEFAULT false,
  chosen      boolean NOT NULL DEFAULT false,
  findings    jsonb,
  score       int NOT NULL DEFAULT 0 CHECK (score BETWEEN 0 AND 100),
  verdict     text NOT NULL DEFAULT 'not_enough_evidence' CHECK (verdict IN ('verified', 'needs_review', 'not_enough_evidence')),
  result      jsonb,
  review      text CHECK (review IN ('accepted', 'rejected')),
  review_note text,
  reviewed_by text,
  PRIMARY KEY (run_id, business_id)
);

CREATE TABLE segments (
  id       serial PRIMARY KEY,
  run_id   int NOT NULL REFERENCES runs ON DELETE CASCADE,
  name     text NOT NULL,
  rule     jsonb NOT NULL,
  reason   text NOT NULL,
  position int NOT NULL
);

-- Money already promised. The CHECK is the last guard: no code path can go over it.
CREATE TABLE budgets (
  scope     text PRIMARY KEY,
  committed int NOT NULL DEFAULT 0 CHECK (committed BETWEEN 0 AND 50000)
);

CREATE TABLE campaigns (
  id                serial PRIMARY KEY,
  run_id            int NOT NULL REFERENCES runs ON DELETE CASCADE,
  segment_id        int NOT NULL REFERENCES segments ON DELETE CASCADE,
  parent_id         int REFERENCES campaigns ON DELETE SET NULL,
  status            text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'rejected')),
  angle             text NOT NULL,
  why_it_fits       text NOT NULL,
  offer             jsonb NOT NULL,
  places            int NOT NULL CHECK (places >= 1),
  joined            int NOT NULL DEFAULT 0 CHECK (joined BETWEEN 0 AND places),
  cost_per_engineer int NOT NULL CHECK (cost_per_engineer BETWEEN 1 AND 1000),
  max_spend         int NOT NULL CHECK (max_spend BETWEEN 1 AND 50000),
  language          text NOT NULL,
  texts             jsonb NOT NULL,
  back_translation  jsonb,
  decided_by        text,
  decided_at        timestamptz,
  reject_reason     text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (max_spend = cost_per_engineer * places)
);

-- Who changed or decided what
CREATE TABLE campaign_log (
  id          serial PRIMARY KEY,
  campaign_id int NOT NULL REFERENCES campaigns ON DELETE CASCADE,
  who         text NOT NULL,
  action      text NOT NULL,
  detail      jsonb,
  at          timestamptz NOT NULL DEFAULT now()
);

-- Sending is locked to people who agreed to test
CREATE TABLE testers (
  id             serial PRIMARY KEY,
  campaign_id    int NOT NULL REFERENCES campaigns ON DELETE CASCADE,
  label          text NOT NULL,
  agreed         boolean NOT NULL CHECK (agreed),
  token          text NOT NULL UNIQUE,
  added_by       text NOT NULL,
  sent_at        timestamptz,
  opened_at      timestamptz,
  joined_at      timestamptz,
  declined_at    timestamptz,
  decline_reason text,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE members (
  id            serial PRIMARY KEY,
  campaign_id   int NOT NULL REFERENCES campaigns ON DELETE CASCADE,
  tester_id     int NOT NULL UNIQUE REFERENCES testers ON DELETE CASCADE,
  name          text NOT NULL,
  phone         text NOT NULL UNIQUE,
  state         text NOT NULL,
  district      text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('freelancer', 'contractor', 'agency')),
  years         int CHECK (years BETWEEN 0 AND 60),
  skills        jsonb NOT NULL DEFAULT '[]',
  show_on_board boolean NOT NULL DEFAULT false,
  consent_text  text NOT NULL,
  consent_at    timestamptz NOT NULL DEFAULT now(),
  code          text NOT NULL UNIQUE,
  referred_by   int REFERENCES members ON DELETE SET NULL,
  reserved      int NOT NULL CHECK (reserved BETWEEN 0 AND 1000),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE points (
  id        serial PRIMARY KEY,
  member_id int NOT NULL REFERENCES members ON DELETE CASCADE,
  reason    text NOT NULL,
  points    int NOT NULL,
  at        timestamptz NOT NULL DEFAULT now()
);
-- Everything except bringing friends counts once, also when somebody clicks twice
CREATE UNIQUE INDEX points_once ON points (member_id, reason) WHERE reason <> 'referral';

-- What the AI learned from the results, and what a person decided about it
CREATE TABLE insights (
  id          serial PRIMARY KEY,
  campaign_id int NOT NULL REFERENCES campaigns ON DELETE CASCADE,
  results     jsonb NOT NULL,
  suggestions jsonb NOT NULL,
  picked      jsonb, -- the suggestions a person accepted, also used for the next goal
  used_in     int REFERENCES campaigns ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Small AI jobs a person starts with a button, for example "what should we change?"
CREATE TABLE jobs (
  id         serial PRIMARY KEY,
  run_id     int NOT NULL REFERENCES runs ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('learn', 'next_version')),
  input      jsonb NOT NULL,
  status     text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  error      text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- AI outputs a person compares with the source
CREATE TABLE hand_checks (
  id         serial PRIMARY KEY,
  run_id     int NOT NULL REFERENCES runs ON DELETE CASCADE,
  kind       text NOT NULL,
  subject    text NOT NULL,
  claim      text NOT NULL,
  quote      text,
  url        text,
  verdict    text CHECK (verdict IN ('right', 'wrong', 'unclear')),
  note       text,
  checked_by text,
  checked_at timestamptz,
  UNIQUE (run_id, kind, subject, claim)
);
