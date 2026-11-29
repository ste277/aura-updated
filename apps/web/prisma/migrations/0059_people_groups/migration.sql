-- AURA-MG-01-I1 (63002) -- My Groups data foundation (design AURA-MG-01,
-- MG-D1..D9 approved 2026-11-29): private groups of the owner's own My
-- People records. Members are SavedPerson rows, so a member never needs an
-- Aura account.
--
-- Additive only: two new tables, no existing table or row is touched.
--
-- Migration number: assigned against main 3a5a5712 at implementation time
-- (0055/0056/0058 on main; 0057 on AUTH-SESSION-01-I2 #407). ACCOUNT-01's
-- 0059 was provisional ("the next free number when implementation starts"),
-- so ACCOUNT-01-I1 takes the next free number when it starts. Neither
-- migration touches the other's tables; `prisma migrate deploy` applies any
-- unapplied migration regardless of which one lands first.
--
-- Same-account at the DATABASE level, the 0056 PersonOccasion pattern: a
-- membership's (groupId, ownerUserId) must match PeopleGroup(id,
-- ownerUserId) AND its (savedPersonId, ownerUserId) must match
-- SavedPerson(id, ownerUserId) (unique since 0056). A membership can
-- therefore never join one account's group to another account's person,
-- whatever the writer.
--
-- Deletion:
--   - group deleted  -> its memberships CASCADE; the people are untouched;
--   - person deleted -> their memberships CASCADE; the groups are untouched;
--   - account deleted (ACCOUNT-01) -> User -> PeopleGroup, User ->
--     PeopleGroupMember and User -> SavedPerson all CASCADE within the one
--     DELETE, so nothing of either table survives. A membership has no
--     history value of its own; Moment history (MG-3) keeps its own
--     snapshots. FUTURE REQUIREMENT for ACCOUNT-01-I1: its foreign-key
--     enumeration test must include both tables (they reference "User" and
--     "SavedPerson" directly, so an information_schema-built list does).

CREATE TABLE "PeopleGroup" (
  id TEXT PRIMARY KEY,
  "ownerUserId" TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'OTHER',
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "PeopleGroup_ownerUserId_fkey"
    FOREIGN KEY ("ownerUserId") REFERENCES "User"(id) ON DELETE CASCADE,
  -- Target of PeopleGroupMember's composite owner FK below. id is already
  -- the primary key, so this adds no new uniqueness, only an FK target.
  CONSTRAINT "PeopleGroup_id_ownerUserId_key" UNIQUE (id, "ownerUserId"),
  CONSTRAINT "PeopleGroup_kind_check" CHECK (kind IN ('FAMILY', 'FRIENDS', 'COLLEAGUES', 'OTHER')),
  -- The API stores the trimmed, whitespace-collapsed name; the database
  -- refuses an untrimmed, empty or over-long one from any writer.
  CONSTRAINT "PeopleGroup_name_check" CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 60)
);

CREATE INDEX "PeopleGroup_ownerUserId_idx" ON "PeopleGroup" ("ownerUserId");
-- Case-insensitive unique group name per owner ("Family" and "family"
-- cannot both exist). Expression index: raw-SQL-only, not represented in
-- schema.prisma (same convention as the 0056 partial index).
CREATE UNIQUE INDEX "PeopleGroup_owner_name_ci_key" ON "PeopleGroup" ("ownerUserId", lower(name));

CREATE TABLE "PeopleGroupMember" (
  "ownerUserId" TEXT NOT NULL,
  "groupId" TEXT NOT NULL,
  "savedPersonId" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "PeopleGroupMember_pkey" PRIMARY KEY ("groupId", "savedPersonId"),
  CONSTRAINT "PeopleGroupMember_ownerUserId_fkey"
    FOREIGN KEY ("ownerUserId") REFERENCES "User"(id) ON DELETE CASCADE,
  CONSTRAINT "PeopleGroupMember_group_owner_fkey"
    FOREIGN KEY ("groupId", "ownerUserId") REFERENCES "PeopleGroup"(id, "ownerUserId") ON DELETE CASCADE,
  CONSTRAINT "PeopleGroupMember_person_owner_fkey"
    FOREIGN KEY ("savedPersonId", "ownerUserId") REFERENCES "SavedPerson"(id, "ownerUserId") ON DELETE CASCADE
);

CREATE INDEX "PeopleGroupMember_ownerUserId_idx" ON "PeopleGroupMember" ("ownerUserId");
-- A person's groups (My People detail) and the person-deletion cascade.
CREATE INDEX "PeopleGroupMember_savedPersonId_idx" ON "PeopleGroupMember" ("savedPersonId");
