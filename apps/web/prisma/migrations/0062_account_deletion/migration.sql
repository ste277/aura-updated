-- AURA-ACCOUNT-01-I1 (D5, R1, R3) -- account deletion.
--
-- 1. HabitLog, VisitLog and Habit were the only tables whose User foreign key
--    is ON DELETE RESTRICT (0001, 0002, 0004), which blocks deleting a User.
--    Each key is re-added as ON DELETE CASCADE (ON UPDATE CASCADE kept). The
--    new key is added NOT VALID and then validated, so the table is not held
--    under an exclusive lock while existing rows are checked.
-- 2. One new table, "AccountDeletion": the deletion receipt (R1) and the MCP
--    OAuth-store purge retry state (R3). It has NO foreign key to User: a
--    receipt must outlive the account it proves was deleted. It stores no
--    email or other personal data; "mcpPurgeUserId" holds the random account
--    UUID only while an OAuth-store purge is still pending, and the CHECKs
--    below force it to NULL in every other state.

ALTER TABLE "HabitLog" DROP CONSTRAINT "HabitLog_userId_fkey";
ALTER TABLE "HabitLog" ADD CONSTRAINT "HabitLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
ALTER TABLE "HabitLog" VALIDATE CONSTRAINT "HabitLog_userId_fkey";

ALTER TABLE "VisitLog" DROP CONSTRAINT "VisitLog_userId_fkey";
ALTER TABLE "VisitLog" ADD CONSTRAINT "VisitLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
ALTER TABLE "VisitLog" VALIDATE CONSTRAINT "VisitLog_userId_fkey";

ALTER TABLE "Habit" DROP CONSTRAINT "Habit_userId_fkey";
ALTER TABLE "Habit" ADD CONSTRAINT "Habit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
ALTER TABLE "Habit" VALIDATE CONSTRAINT "Habit_userId_fkey";

CREATE TABLE "AccountDeletion" (
    -- SHA-256 (hex) of the client's 256-bit requestId; the raw id is never stored.
    "receiptHash"      TEXT           NOT NULL,
    -- 'deletion': written by the deletion transaction; 'probe': written by the
    -- status probe when no deletion had committed (it then blocks that requestId).
    "kind"             TEXT           NOT NULL,
    "createdAt"        TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt"        TIMESTAMPTZ(3) NOT NULL,
    "mcpPurgeState"    TEXT,
    "mcpPurgeUserId"   TEXT,
    "mcpPurgeAttempts" INTEGER        NOT NULL DEFAULT 0,
    "mcpPurgeNextAt"   TIMESTAMPTZ(3),

    CONSTRAINT "AccountDeletion_pkey" PRIMARY KEY ("receiptHash"),
    CONSTRAINT "AccountDeletion_receipt_shape" CHECK ("receiptHash" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "AccountDeletion_kind" CHECK ("kind" IN ('deletion', 'probe')),
    CONSTRAINT "AccountDeletion_purge_state" CHECK (
        ("kind" = 'probe' AND "mcpPurgeState" IS NULL AND "mcpPurgeUserId" IS NULL AND "mcpPurgeAttempts" = 0 AND "mcpPurgeNextAt" IS NULL)
        OR ("kind" = 'deletion' AND "mcpPurgeState" IN ('not_needed', 'pending', 'done', 'abandoned'))
    ),
    -- The account id is held only while a purge is pending, and never otherwise.
    CONSTRAINT "AccountDeletion_purge_user" CHECK (
        ("mcpPurgeState" = 'pending' AND "mcpPurgeUserId" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' AND "mcpPurgeNextAt" IS NOT NULL)
        OR ("mcpPurgeState" IS DISTINCT FROM 'pending' AND "mcpPurgeUserId" IS NULL AND "mcpPurgeNextAt" IS NULL)
    ),
    CONSTRAINT "AccountDeletion_purge_attempts" CHECK ("mcpPurgeAttempts" BETWEEN 0 AND 5)
);

-- The retry worker reads due pending purges; the expiry sweep reads by expiresAt.
CREATE INDEX "AccountDeletion_pending_due_idx" ON "AccountDeletion" ("mcpPurgeNextAt") WHERE "mcpPurgeState" = 'pending';
CREATE INDEX "AccountDeletion_expiresAt_idx" ON "AccountDeletion" ("expiresAt");
