-- AURA-UX-02-I3 -- Daily Reflection: mood, optional energy, journal revision.
--
-- Additive and backward compatible. No existing row is changed:
--   mood             new, NULL on every existing check-in (never inferred from energy);
--   "outputLevel"    energy; existing values stay, and it may now be NULL, because a mood
--                    alone is a complete check-in;
--   "notesRevision"  counts changes of the private journal text (notes), so a save made
--                    from an older version of the text is refused instead of replacing it.
-- The previous application version keeps working on this schema: it names its columns on
-- INSERT, and both new columns are nullable or have a default.
--
-- Run BEFORE the application version that reads these columns is released.

ALTER TABLE "DailyReflection" ADD COLUMN "mood" TEXT;
ALTER TABLE "DailyReflection" ADD COLUMN "notesRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "DailyReflection" ALTER COLUMN "outputLevel" DROP NOT NULL;
ALTER TABLE "DailyReflection" ADD CONSTRAINT "DailyReflection_mood_check"
  CHECK ("mood" IN ('HEAVY', 'LOW', 'OKAY', 'GOOD', 'BRIGHT'));
