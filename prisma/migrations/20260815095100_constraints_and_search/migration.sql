-- Constraints, indexes and functions that Prisma cannot express.
--
-- These are not decoration. Each one enforces a business rule from BRS.md §6 in
-- the database, where it holds under concurrency and cannot be forgotten by a
-- future code path. See HLD.md §6.2 for the rule-to-constraint mapping.
--
-- Everything Prisma CAN represent lives in schema.prisma instead, because
-- anything representable-but-unknown is reported as drift on every `migrate dev`.

-- ── Search ───────────────────────────────────────────────────────────────────
-- title A, model B, preview C, promptText D.
--
-- An EXPRESSION index rather than a stored generated column. Both give the same
-- query plan, but a generated column is a column Prisma can neither represent
-- nor ignore, so every later `prisma migrate dev` would offer to drop the
-- generation expression. An expression index leaves the table shape untouched.
--
-- prompt_text is indexed so a buyer can find a prompt by what it actually says
-- (SRS FR-1.11), while FR-1.12 forbids ever returning a snippet of it. The index
-- reveals THAT a match exists, never WHAT matched.
--
-- The repository must build its tsvector with EXACTLY this expression or the
-- planner will not use this index. It is kept in one constant — see
-- SEARCH_VECTOR_SQL in modules/catalogue/prompt.repository.ts.
CREATE INDEX prompts_search_idx ON prompts USING GIN ((
     setweight(to_tsvector('english', coalesce(title, '')),        'A')
  || setweight(to_tsvector('english', coalesce(model, '')),        'B')
  || setweight(to_tsvector('english', coalesce(preview_text, '')), 'C')
  || setweight(to_tsvector('english', coalesce(prompt_text, '')),  'D')
));

-- ── Money is an integer and never negative (BRL-3) ───────────────────────────
ALTER TABLE prompts     ADD CONSTRAINT prompts_price_nonneg     CHECK (price_minor >= 0);
ALTER TABLE orders      ADD CONSTRAINT orders_total_nonneg      CHECK (total_minor >= 0 AND subtotal_minor >= 0 AND tax_minor >= 0);
ALTER TABLE payments    ADD CONSTRAINT payments_amount_positive CHECK (amount_minor > 0);
ALTER TABLE order_lines ADD CONSTRAINT lines_price_nonneg       CHECK (unit_price_minor >= 0);
ALTER TABLE refunds     ADD CONSTRAINT refunds_amount_positive  CHECK (amount_minor > 0);
ALTER TABLE cart_items  ADD CONSTRAINT cart_items_price_nonneg  CHECK (unit_price_minor >= 0);

-- ── A cart belongs to a user or to a guest, never both, never neither ────────
ALTER TABLE carts ADD CONSTRAINT carts_owner_exclusive
  CHECK ((user_id IS NOT NULL AND guest_token IS NULL)
      OR (user_id IS NULL AND guest_token IS NOT NULL));

-- ── At most one live payment attempt per order (SRS FR-5.23) ────────────────
-- A partial unique index: terminal attempts are unconstrained, so a buyer whose
-- card was declined can try again, but two simultaneous attempts cannot exist.
CREATE UNIQUE INDEX payments_one_live_per_order
  ON payments (order_id)
  WHERE status IN ('CREATED', 'REQUIRES_ACTION', 'PROCESSING');

-- ── Receipt numbering (SRS FR-7.3, FR-7.4) ──────────────────────────────────
-- A sequence, not SELECT count(*). Gaps are acceptable; collisions and reuse are
-- not. Counting rows would take a lock and would still race under concurrency.
CREATE SEQUENCE IF NOT EXISTS receipt_number_seq_2026 START 1;

CREATE OR REPLACE FUNCTION next_receipt_number() RETURNS text AS $$
DECLARE
  y   text := to_char(now(), 'YYYY');
  seq text := 'receipt_number_seq_' || y;
  n   bigint;
BEGIN
  EXECUTE format('CREATE SEQUENCE IF NOT EXISTS %I START 1', seq);
  EXECUTE format('SELECT nextval(%L)', seq) INTO n;
  RETURN 'AIP-' || y || '-' || lpad(n::text, 4, '0');
END;
$$ LANGUAGE plpgsql;

-- Order numbers follow the same discipline for the same reason.
CREATE SEQUENCE IF NOT EXISTS order_number_seq_2026 START 1;

CREATE OR REPLACE FUNCTION next_order_number() RETURNS text AS $$
DECLARE
  y   text := to_char(now(), 'YYYY');
  seq text := 'order_number_seq_' || y;
  n   bigint;
BEGIN
  EXECUTE format('CREATE SEQUENCE IF NOT EXISTS %I START 1', seq);
  EXECUTE format('SELECT nextval(%L)', seq) INTO n;
  RETURN 'ORD-' || y || '-' || lpad(n::text, 6, '0');
END;
$$ LANGUAGE plpgsql;

-- ── Financial history is append-only (BRL-14) ───────────────────────────────
-- A correction is a new document, never an edit.
CREATE RULE payment_events_no_update AS ON UPDATE TO payment_events DO INSTEAD NOTHING;
CREATE RULE payment_events_no_delete AS ON DELETE TO payment_events DO INSTEAD NOTHING;
CREATE RULE receipts_no_delete       AS ON DELETE TO receipts       DO INSTEAD NOTHING;
