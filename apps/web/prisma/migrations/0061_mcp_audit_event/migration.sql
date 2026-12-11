-- AURA-MCP-REL-01 (D7, D6) -- durable, privacy-preserving MCP audit events,
-- and the per-client daily address-bucket aggregate. Two NEW tables only: no
-- change to any existing table, no backfill, no foreign key (pseudonymous
-- rows; droppable with the feature).
--
-- Rows are the SANITIZED audit event only (packages/mcp-tools/src/security/
-- audit.ts sanitizeAuditEvent; writer apps/web/lib/mcpAuditStore.ts): bounded
-- codes, the keyed 16-hex "userRef" pseudonym and latency. The address tag
-- is NOT stored here (independent review S3): an event row never links a
-- user to an address. The CHECK constraints repeat
-- the sanitizer's shapes, so no free text (token, code, cookie, email, raw
-- id, address, tool argument or result) can be stored even by a faulty
-- writer. Provisional retention 30 days: deleted in bounded batches by the
-- daily cleanup (apps/web/lib/mcpDailyCleanup.ts).
CREATE TABLE "McpAuditEvent" (
    "id"         BIGSERIAL      NOT NULL,
    "ts"         TIMESTAMPTZ(3) NOT NULL,
    "event"      TEXT           NOT NULL,
    "outcome"    TEXT           NOT NULL,
    "status"     INTEGER,
    "clientId"   TEXT,
    "userRef"    TEXT,
    "rpcMethod"  TEXT,
    "tool"       TEXT,
    "errorCode"  TEXT,
    "limitedBy"  TEXT,
    "cause"      TEXT,
    "reason"     TEXT,
    "latencyMs"  INTEGER,

    CONSTRAINT "McpAuditEvent_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "McpAuditEvent_ident_shapes" CHECK (
        "event" ~ '^[a-z_.]{1,40}$'
        AND "outcome" ~ '^[A-Za-z][A-Za-z_.-]{0,63}$'
        AND ("rpcMethod" IS NULL OR "rpcMethod" ~ '^[A-Za-z/]{1,40}$')
        AND ("tool" IS NULL OR "tool" ~ '^[A-Za-z0-9_]{1,64}$')
        AND ("errorCode" IS NULL OR "errorCode" ~ '^[A-Za-z][A-Za-z_.-]{0,63}$')
        AND ("limitedBy" IS NULL OR "limitedBy" ~ '^[A-Za-z][A-Za-z_.-]{0,63}$')
        AND ("cause" IS NULL OR "cause" ~ '^[a-z_]{1,40}$')
        AND ("reason" IS NULL OR "reason" ~ '^[a-z_]{1,40}$')
    ),
    CONSTRAINT "McpAuditEvent_userRef_shape" CHECK ("userRef" IS NULL OR "userRef" ~ '^[0-9a-f]{16}$'),
    CONSTRAINT "McpAuditEvent_clientId_length" CHECK ("clientId" IS NULL OR length("clientId") BETWEEN 1 AND 200),
    CONSTRAINT "McpAuditEvent_numbers" CHECK (("status" IS NULL OR "status" BETWEEN 100 AND 599) AND ("latencyMs" IS NULL OR "latencyMs" >= 0))
);

CREATE INDEX "McpAuditEvent_ts_idx" ON "McpAuditEvent"("ts");
CREATE INDEX "McpAuditEvent_event_outcome_ts_idx" ON "McpAuditEvent"("event", "outcome", "ts");

-- D6: which address buckets each client used per UTC day, as 8-hex
-- daily-rotating keyed tags (packages/mcp-tools/src/security/audit.ts
-- auditAddressTag). Only (day, client, tag): no user reference, no time of
-- day, so it supports count(DISTINCT "addressTag") per client per day and
-- nothing else. Same 30-day retention.
CREATE TABLE "McpAddressBucketDay" (
    "day"        DATE NOT NULL,
    "clientId"   TEXT NOT NULL,
    "addressTag" TEXT NOT NULL,

    CONSTRAINT "McpAddressBucketDay_pkey" PRIMARY KEY ("day", "clientId", "addressTag"),
    CONSTRAINT "McpAddressBucketDay_addressTag_shape" CHECK ("addressTag" ~ '^[0-9a-f]{8}$'),
    CONSTRAINT "McpAddressBucketDay_clientId_length" CHECK (length("clientId") BETWEEN 1 AND 200)
);
