-- AURA-MG-03-I1 (63014) -- Moments: private, one-time planned Moments with
-- saved people and My Groups (design AURA-MG-01 §4.2, as extended by 63014).
--
-- Additive only: three new tables; no existing table or row is touched.
-- Migration number: next free against main 3b6c5ecb (0055..0059 used or
-- reserved: 0057 = AUTH #407; ACCOUNT-01 takes the next free number when it
-- starts). No open branch carries 0060.
--
-- A Moment is the "who + what": title, optional description, optional
-- activity (catalog id), and a FROZEN participant list. It has no time of its
-- own (time, Plans, My Day, Find a Time = MG-4) and no recurrence (MG-5).
--
-- Frozen participants (MG-D2): PlannedMomentPerson / PlannedMomentGroup rows
-- are written only when the Moment is created or its participants are
-- explicitly updated; later changes to a group's membership never touch them.
-- Each row keeps a name SNAPSHOT taken at that time (MG-D3), so history stays
-- readable after the person or group is deleted:
--   - person deleted -> the participant row's savedPersonId is set NULL by
--     deleteSavedPerson (same transaction), the snapshot name is kept;
--   - group deleted  -> the group row's peopleGroupId is set NULL by
--     deletePeopleGroup (same transaction), the snapshot name is kept;
--   - Moment deleted -> its participant and group rows CASCADE;
--   - account deleted (ACCOUNT-01) -> User -> PlannedMoment / PlannedMomentPerson
--     / PlannedMomentGroup all CASCADE in the one DELETE, snapshots included.
--
-- Same-account at the DATABASE level (0056/0058/0059 pattern): every link is
-- a composite (x, ownerUserId) key, so a Moment can never reference another
-- account's person or group, whatever the writer. The person and group links
-- are ON DELETE NO ACTION (the 0058 choice): only the application's deletion
-- transactions may unlink them, and a stray deletion that would leave a
-- dangling link fails instead of silently orphaning history. A NULL link is
-- not checked (MATCH SIMPLE), which is exactly the "unlinked, snapshot only"
-- state. FUTURE REQUIREMENT for ACCOUNT-01-I1: seed all three tables in its
-- deletion test and verify none remain; include them in its FK enumeration.

CREATE TABLE "PlannedMoment" (
  id TEXT PRIMARY KEY,
  "ownerUserId" TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  "activityId" TEXT,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "PlannedMoment_ownerUserId_fkey"
    FOREIGN KEY ("ownerUserId") REFERENCES "User"(id) ON DELETE CASCADE,
  CONSTRAINT "PlannedMoment_id_ownerUserId_key" UNIQUE (id, "ownerUserId"),
  CONSTRAINT "PlannedMoment_title_check"
    CHECK (title = btrim(title) AND char_length(title) BETWEEN 1 AND 80 AND title IS NFC NORMALIZED),
  CONSTRAINT "PlannedMoment_description_check"
    CHECK (description IS NULL OR (description = btrim(description) AND char_length(description) BETWEEN 1 AND 500 AND description IS NFC NORMALIZED)),
  CONSTRAINT "PlannedMoment_activityId_check"
    CHECK ("activityId" IS NULL OR char_length("activityId") BETWEEN 1 AND 64)
);
CREATE INDEX "PlannedMoment_ownerUserId_idx" ON "PlannedMoment" ("ownerUserId", "createdAt" DESC);

CREATE TABLE "PlannedMomentPerson" (
  id TEXT PRIMARY KEY,
  "ownerUserId" TEXT NOT NULL,
  "plannedMomentId" TEXT NOT NULL,
  "savedPersonId" TEXT,
  "displayNameSnapshot" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "PlannedMomentPerson_ownerUserId_fkey"
    FOREIGN KEY ("ownerUserId") REFERENCES "User"(id) ON DELETE CASCADE,
  CONSTRAINT "PlannedMomentPerson_moment_owner_fkey"
    FOREIGN KEY ("plannedMomentId", "ownerUserId") REFERENCES "PlannedMoment"(id, "ownerUserId") ON DELETE CASCADE,
  CONSTRAINT "PlannedMomentPerson_person_owner_fkey"
    FOREIGN KEY ("savedPersonId", "ownerUserId") REFERENCES "SavedPerson"(id, "ownerUserId"),
  CONSTRAINT "PlannedMomentPerson_snapshot_check"
    CHECK (char_length("displayNameSnapshot") BETWEEN 1 AND 200)
);
CREATE INDEX "PlannedMomentPerson_moment_idx" ON "PlannedMomentPerson" ("plannedMomentId");
CREATE INDEX "PlannedMomentPerson_ownerUserId_idx" ON "PlannedMomentPerson" ("ownerUserId");
-- Person deletion's unlink, and "a person's Moments".
CREATE INDEX "PlannedMomentPerson_savedPersonId_idx" ON "PlannedMomentPerson" ("savedPersonId") WHERE "savedPersonId" IS NOT NULL;
-- Deduplication: a person appears at most once in a Moment.
CREATE UNIQUE INDEX "PlannedMomentPerson_moment_person_key" ON "PlannedMomentPerson" ("plannedMomentId", "savedPersonId") WHERE "savedPersonId" IS NOT NULL;

CREATE TABLE "PlannedMomentGroup" (
  id TEXT PRIMARY KEY,
  "ownerUserId" TEXT NOT NULL,
  "plannedMomentId" TEXT NOT NULL,
  "peopleGroupId" TEXT,
  "groupNameSnapshot" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "PlannedMomentGroup_ownerUserId_fkey"
    FOREIGN KEY ("ownerUserId") REFERENCES "User"(id) ON DELETE CASCADE,
  CONSTRAINT "PlannedMomentGroup_moment_owner_fkey"
    FOREIGN KEY ("plannedMomentId", "ownerUserId") REFERENCES "PlannedMoment"(id, "ownerUserId") ON DELETE CASCADE,
  CONSTRAINT "PlannedMomentGroup_group_owner_fkey"
    FOREIGN KEY ("peopleGroupId", "ownerUserId") REFERENCES "PeopleGroup"(id, "ownerUserId"),
  CONSTRAINT "PlannedMomentGroup_snapshot_check"
    CHECK (char_length("groupNameSnapshot") BETWEEN 1 AND 60)
);
CREATE INDEX "PlannedMomentGroup_moment_idx" ON "PlannedMomentGroup" ("plannedMomentId");
CREATE INDEX "PlannedMomentGroup_ownerUserId_idx" ON "PlannedMomentGroup" ("ownerUserId");
CREATE INDEX "PlannedMomentGroup_peopleGroupId_idx" ON "PlannedMomentGroup" ("peopleGroupId") WHERE "peopleGroupId" IS NOT NULL;
CREATE UNIQUE INDEX "PlannedMomentGroup_moment_group_key" ON "PlannedMomentGroup" ("plannedMomentId", "peopleGroupId") WHERE "peopleGroupId" IS NOT NULL;
