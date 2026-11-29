-- AURA-MG-01-I1 (63002) -- My Groups data foundation (design AURA-MG-01,
-- MG-D1..D9 approved 2026-11-29): private groups of the owner's own My
-- People records. Members are SavedPerson rows, so a member never needs an
-- Aura account.
--
-- Additive only: two new tables, no existing table or row is touched.
--
-- R1 (63004) amended this migration before it was applied to any persistent
-- environment (verified 2026-11-29: unmerged PR #414; only Production builds
-- run `prisma migrate deploy` (scripts/vercel-build.sh) and #414 never had
-- one; CI databases are ephemeral).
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
--     snapshots. FUTURE REQUIREMENT for ACCOUNT-01-I1 (recorded by 63004):
--     its deletion test must SEED PeopleGroup and PeopleGroupMember rows for
--     the account being deleted and verify that none remain afterwards, and
--     its foreign-key enumeration must include both tables (they reference
--     "User" and "SavedPerson" directly, so an information_schema-built list
--     does).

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
  CONSTRAINT "PeopleGroup_name_check" CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 60),
  -- R1 (63004) F3: one canonical encoding per name. The API stores Unicode
  -- NFC; the database refuses any other form from any writer, so a
  -- decomposed "E + combining acute" can never sit beside a composed "É"
  -- and slip past the uniqueness index below.
  CONSTRAINT "PeopleGroup_name_nfc_check" CHECK (name IS NFC NORMALIZED)
);

CREATE INDEX "PeopleGroup_ownerUserId_idx" ON "PeopleGroup" ("ownerUserId");
-- Case-insensitive unique group name per owner ("Family" / "family",
-- "Équipe" / "équipe", "Семья" / "СЕМЬЯ" cannot both exist).
--
-- R1 (63004) F3: lower() follows the collation of its argument. With the
-- database default it follows the default collation's LC_CTYPE, and under
-- the C locale that lowercases ASCII only, so "Équipe" and "équipe" were
-- both accepted. The expression therefore names the collation explicitly:
-- "und-x-icu" is PostgreSQL's predefined ICU root-locale collation (present
-- whenever PostgreSQL is built with ICU, the default since PostgreSQL 15
-- and the case for the official postgres:16 image; no extension, no
-- database or cluster collation change). ICU's root lowercasing is the
-- Unicode default case mapping, the same for every database default
-- collation. It is case-insensitive ONLY: accents and other marks stay
-- significant ("Equipe" and "Équipe" are different names), and no other
-- equivalence (ß/ss, width, script) is applied.
--
-- Expression index: raw-SQL-only, not represented in schema.prisma (same
-- convention as the 0056 partial index).
CREATE UNIQUE INDEX "PeopleGroup_owner_name_ci_key" ON "PeopleGroup" ("ownerUserId", lower(name COLLATE "und-x-icu"));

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
