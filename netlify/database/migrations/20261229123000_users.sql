-- One account per person. The first ones are made from the passwords in the environment, an admin adds the others in the app.
CREATE TABLE users (
  id            serial PRIMARY KEY,
  login         text NOT NULL UNIQUE CHECK (login ~ '^[a-z0-9][a-z0-9._-]{2,39}$'),
  name          text NOT NULL,
  role          text NOT NULL CHECK (role IN ('admin', 'reviewer')),
  -- Salt and scrypt key. The password itself is never saved.
  password_hash text NOT NULL,
  -- Goes up with every new password, so sessions from before end.
  session_no    int NOT NULL DEFAULT 1,
  added_by      text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_login    timestamptz
);
