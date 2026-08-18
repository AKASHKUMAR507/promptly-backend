-- Free or paid, as one column on the product itself.
--
-- Before this migration every prompt was sold; the paywall was unconditional
-- and `Entitlement` was the only way to read `prompt_text`. A free prompt is
-- not "a prompt priced at zero" — a zero-total order is unpayable, no gateway
-- will take it, and pricing alone would leave the release rule guessing. So the
-- distinction is stated once, explicitly, and every other rule reads it.

CREATE TYPE "AccessType" AS ENUM ('FREE', 'PAID');

-- PAID is the safe default: an existing row keeps its paywall, and a future
-- INSERT that forgets the column gets the guarded behaviour rather than the
-- open one.
ALTER TABLE prompts ADD COLUMN access "AccessType" NOT NULL DEFAULT 'PAID';

-- The two halves must agree. A FREE prompt with a price would show a price the
-- buyer is never charged; a PAID prompt at zero would build an order no gateway
-- can settle. Neither state is reachable while this constraint holds.
ALTER TABLE prompts ADD CONSTRAINT prompts_access_price CHECK (
  (access = 'FREE' AND price_minor = 0) OR (access = 'PAID' AND price_minor > 0)
);

-- The gallery filters on it ("show me the free ones") and the seed rewrites it
-- in bulk; both want an index that does not drag the whole table along.
CREATE INDEX prompts_access_status_idx ON prompts (access, status);
