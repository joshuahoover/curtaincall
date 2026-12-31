-- Passwordless email OTP codes for verified sign-in and sign-up.
-- Only SHA-256 hashes (salted with normalized email) are stored; plaintext codes are never persisted.

CREATE TABLE email_otp_codes (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  display_name TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_email_otp_codes_email_created
  ON email_otp_codes (email, created_at DESC);

CREATE INDEX idx_email_otp_codes_expires_at
  ON email_otp_codes (expires_at);
