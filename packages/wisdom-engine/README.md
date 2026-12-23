# Wisdom engine (AURA-WISDOM-04) — development only

Shared selection engine for Wisdom for Life across **Daily Briefing**, **Ask Aura** and **Explore**.
No app uses the guidance path. The reading library below has one development-only consumer. Nothing is activated in any deployed build. Research content is DRAFT.

- `src/researchLibrary.ts` — the 30 WISDOM-03 R1 research records (14 Gita, 16 Thirukkural) + study-only passages. DRAFT; public-domain status is preliminary, not legal clearance; Sanskrit/Tamil await human checking.
- `src/safety.ts` — safety assessment run before selection (provisional indicator lists; clinical review OPEN) and crisis resources (verified 2026-12-08; re-verify before use).
- `src/approvals.ts` — approved-publication register (**empty**) and fail-closed gate (Sanskrit/Tamil scholar, clinical safety, rights counsel, human transcription check, product owner; bound to a content digest).
- `src/engine.ts` — `selectWisdom(request)`.

Modes: `research-preview` works only when `NODE_ENV` is `development` or `test`; `approved-publication` reads only the approval register and never falls back to research records.

Test: `npx ts-node test/wisdom04Engine.test.ts`

## Reading (AURA-WISDOM-05) — development only

`src/reading.ts` is a separate library for reading: passages chosen by the reader's tradition and nothing else. It is not guidance, and the guidance path above is unchanged.

- Consumer: `apps/web/lib/wisdomReading.ts` (server), the route `/api/wisdom/passages` and `components/WisdomView.tsx`.
- Every production build swaps the screen and the server module for empty stand-ins (`apps/web/wisdom-build-exclusion.js`). CI, the Docker image and every Vercel build then scan the result. There is no switch that lets the content in.
- Passages added here can never be selected as guidance. The approval register stays empty.

Tests: `test/wisdom05Reading.test.ts`, `test/wisdom05ReadingJsdom.test.ts`
