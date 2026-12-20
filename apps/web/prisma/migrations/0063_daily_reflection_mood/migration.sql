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

-- The previous application version rewrites the whole row when the energy answer changes and
-- would empty the journal text, e.g. after a rollback or from an instance still serving during
-- the release. It never touches "notesRevision"; every version that can write a journal raises
-- it with each change of the text. So text that disappears without a new revision is kept.
CREATE FUNCTION "DailyReflection_keep_notes"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.notes := OLD.notes;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "DailyReflection_keep_notes"
  BEFORE UPDATE ON "DailyReflection"
  FOR EACH ROW
  WHEN (OLD.notes IS NOT NULL AND NEW.notes IS NULL AND NEW."notesRevision" = OLD."notesRevision")
  EXECUTE FUNCTION "DailyReflection_keep_notes"();
