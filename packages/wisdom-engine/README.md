# Wisdom engine (AURA-WISDOM-04) — development only

Shared selection engine for Wisdom for Life across **Daily Briefing**, **Ask Aura** and **Explore**.
**No app consumer.** Not activated anywhere. Research content is DRAFT.

- `src/researchLibrary.ts` — the 30 WISDOM-03 R1 research records (14 Gita, 16 Thirukkural) + study-only passages. DRAFT; public-domain status is preliminary, not legal clearance; Sanskrit/Tamil await human checking.
- `src/safety.ts` — safety assessment run before selection (provisional indicator lists; clinical review OPEN) and crisis resources (verified 2026-12-08; re-verify before use).
- `src/approvals.ts` — approved-publication register (**empty**) and fail-closed gate (Sanskrit/Tamil scholar, clinical safety, rights counsel, human transcription check, product owner; bound to a content digest).
- `src/engine.ts` — `selectWisdom(request)`.

Modes: `research-preview` works only when `NODE_ENV` is `development` or `test`; `approved-publication` reads only the approval register and never falls back to research records.

Test: `npx ts-node test/wisdom04Engine.test.ts`
