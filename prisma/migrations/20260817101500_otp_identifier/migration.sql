-- OTP challenges serve two purposes, not one.
--
-- The table was written for phone verification and named its subject `phone`.
-- Password reset needs exactly the same machinery — a hashed single-use secret,
-- an expiry, an attempt counter — for a subject that may be an email address.
-- Renaming the column is cheaper and safer than a second table carrying a
-- second copy of the same three rules.

ALTER TABLE "otp_challenges" RENAME COLUMN "phone" TO "identifier";

DROP INDEX IF EXISTS "otp_challenges_phone_purpose_expires_at_idx";

CREATE INDEX "otp_challenges_identifier_purpose_expires_at_idx"
  ON "otp_challenges" ("identifier", "purpose", "expires_at");

-- A reset token arrives on its own, with no identifier alongside it — the whole
-- point is that the link carries everything. Looking one up therefore has to be
-- a lookup by hash, and the unique index is what makes that lookup an index
-- seek rather than a scan, as well as ruling out a collision between two live
-- challenges.
CREATE UNIQUE INDEX "otp_challenges_code_hash_key" ON "otp_challenges" ("code_hash");
