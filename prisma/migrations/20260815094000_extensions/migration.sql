-- Extensions must exist before any migration creates an index that uses them.
-- Kept separate from init so Prisma owns the whole of init.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
