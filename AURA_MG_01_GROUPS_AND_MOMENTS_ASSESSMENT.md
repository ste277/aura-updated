# AURA-MG-01 — My Groups & Moments: Product and Architecture Assessment (63001)

| | |
|---|---|
| Status | **CLOSED 2026-11-29 (63001).** Architecture and MVP accepted. MG-D1–MG-D9 approved as recommended, with the snapshot privacy and removal safeguards. Implementation: MG-1 = AURA-MG-01-I1 (63002). Migration number assigned at implementation against main: **0059_people_groups** (not 0060 as provisionally written in §9.2/§14; ACCOUNT-01 takes the next free number). |
| Worktree | `.claude/worktrees/aura-mg-01`, branch `docs/aura-mg-01-groups-moments-assessment`, base `origin/main` **3a5a5712** (#413) |
| Date | 2026-11-29 |
| Depends on | My People MP-1…MP-4 (on main, **not in Production**), ACCOUNT-01 (design closed, I1 not started), AUTH #407 (0057) |
| Android | **Not a blocker.** Every MG change ships behind a server switch that stays off in Production until after Android release acceptance (§9.4). |

All paths are relative to `apps/web/` unless they start with `packages/`.

---

## 0. Executive summary

1. **Most of the building blocks already exist.** My People gives each person a private record with optional chart details (`SavedPerson`, 0056). Plans have Move lineage, reminders and ICS. Find a Time ranks with Panchangam and respects availability, plans and Daily Rhythm. Weekly Life Rhythms can already be tied to a person (MP-4, 0058). What's missing is a group, and a way to link more than one person to an activity.
2. **There is a naming collision to settle first.** "Moments" is already a live feature in Production: **Aura Moments**, a share link with "I'm in / Another time" (`AuraMoment`, `/moment/[token]`, "Your Moments" in You). The new feature can't reuse that word without a decision. My recommendation (MG-D1): the new feature becomes **Moments**, and the existing link becomes the "Share / invite" action on a Moment. Behind the switch, the share link is relabelled "Invites".
3. **Recommended data model: three new tables and one new column. No new planning or recurrence engine.**
   - `PeopleGroup` and `PeopleGroupMember` hold the groups.
   - `PlannedMoment` is the "who + what" record: title, activity, group, participants. A Moment has no time of its own.
   - `PlannedMomentPerson` holds participants, with a name snapshot for history.
   - `PlannedActivity.plannedMomentId` is the new column. Scheduling stays on `PlannedActivity`, and recurrence stays on the existing `GoalActivity` weekly rhythm.
4. **Time intelligence: reuse Find a Time unchanged.** The Moment's people are attached to the search but rank nothing in the MVP, the same as MP-3 with My People on. Panchangam stays the dominant factor: muhurta weighs 0.45, solar windows 0.20, and Rahu/Yama/Gulika can block. Only the owner's availability, plans and Daily Rhythm apply, and the screen says so ("Based on your calendar"). Other people's availability is never assumed.
5. **MVP:** private groups plus one-time Moments with a group or chosen people, shown on My Day and Home, with history kept when a person or group is deleted. Weekly recurring Moments follow in a separate ticket. Shared participation (RSVP per participant, cross-account) is assessed here but deferred.
6. **Recommended first ticket: MG-1, Groups data + API foundation**, with migration **0060 (provisional)** and switch `AURA_MY_GROUPS_ENABLED`. Details in §10.

---

## 1. Existing architecture findings

### 1.1 Reusable as-is

| Capability | Where | Reuse for MG |
|---|---|---|
| Person record (name-only allowed, chart all-or-none) | `SavedPerson` `prisma/schema.prisma:149`; `/api/people*`; `components/PeopleView.tsx` | Group members are `SavedPerson` rows, so members never need an Aura account |
| Same-account guarantee in SQL | `UNIQUE (id, ownerUserId)` on SavedPerson; composite FKs in 0056/0058 | Same pattern for group membership and moment participants |
| Person delete (one READ COMMITTED tx, person→occasions→rhythms→plans lock order) | `lib/db.ts:489-543` `deleteSavedPerson` | Extend with: remove memberships, unlink participants (keep snapshot) |
| Feature switch (server authoritative + client presentation + header) | `lib/myPeopleGate.ts:38-63` | Copy the pattern as `lib/myGroupsGate.ts`; it requires My People to be effective too |
| Plans with lifecycle, Move lineage, idempotency, reminders, ICS | `app/api/plans/route.ts:128`; `lib/planMove.ts:90,337`; `lib/auraReminders.ts:118`; `app/api/calendar/feed/route.ts` | Every Moment occurrence is an ordinary Plan, with no second lifecycle |
| Move carries person link | `applyMoveWrites` (`lib/planMove.ts:337`) copies `savedPersonId` | Add `plannedMomentId` to the same copy list |
| Weekly recurrence with preferences, pause, person link | `GoalActivity.rhythm*` (0043/0053), `savedPersonId` (0058); `lib/myPeopleRhythms.ts`; `createPersonRhythm` `db.ts:3779`; `carryGoalActivityPersonToPlan` `db.ts:3869` | Recurring Moments = a weekly rhythm plus a Moment link carried to each plan |
| Find a Time ranking + constraints | `runFind` `packages/recommendation/src/timingSearch.ts:472`; `lib/findATimeConstraints.ts:113-166`; `lib/timingSearchDailyRhythm.ts:232` | Unchanged; pre-filled from the Moment |
| Social activity catalog with sensible defaults | `personalizedTasks.ts:152-239` (family-dinner, family-movie-night, family-outing, birthday-party, celebration-dinner, day-trip, road-trip, picnic…); `activityDefinitions.ts:546-560` `socialMode` FAMILY/GROUP, EVENING defaults | A Moment's "what" is a catalog activity or free text |
| Special days | `PersonOccasion` + `lib/personOccasions.ts` (derived, never stored) | Later ticket: "Ravi's birthday → plan a celebration with Friends" |
| Single-recipient RSVP over a public link | `AuraMoment` + `/api/aura-moments/[token]/response` (ACCEPTED / ANOTHER_TIME + preference) | The future invite and RSVP layer (§8) |
| Export | `app/api/users/export/route.ts`; `toPeopleExportPayload` `db.ts:839-857` | Add `groups` and `moments` sections |
| Allow-listed product events | `lib/productEvents.ts:19,283,421` | New events carry counts and enums only, never names |

### 1.2 Gaps and constraints this design must respect

| # | Finding | Evidence | Consequence |
|---|---|---|---|
| G1 | **One person per thing.** Plan, AuraMoment and GoalActivity each hold a single `savedPersonId`; no join table exists | schema `:583`, `:226`, `GoalActivity.savedPersonId` | A participant table is needed |
| G2 | **"Moment" is taken** in user copy and code | `AuraMoment`; "Make this a Moment", "Your Moments", "Next Best Moment" (`PlanWithAuraView.tsx:3095`, `SharedMomentsView.tsx:275`, `HomeDashboard.tsx:340`) | Naming decision MG-D1; code name `PlannedMoment`, never `Moment` |
| G3 | **Recurrence is weekly frequency only** (`NONE | N_PER_WEEK`); monthly, RRULE and fixed weekly times are explicitly out of scope | `lib/goalActivityRhythm.ts:22-29` | "Every Friday evening" = 1/week + preferred weekday Fri + EVENING (soft). Monthly is deferred. Yearly stays `PersonOccasion`. |
| G4 | **Shared ranking is two people only** (`blendSharedDelta(user, person)`); with My People on, ranking is owner-only | `muhurthamFinder.ts:1611-1623`; `PlanWithAuraView.tsx:538-542,1376` | MVP ranks for the owner (Panchangam-led). Multi-chart blending is a later decision (MG-D5) |
| G5 | **Single-day durations only** (≤ 360 min, must fit inside one local day) | `timingSearch.ts:474,516` | Trips are planned by departure time. Multi-day spans are deferred (MG-D6) |
| G6 | **Shared and Muhurtham routes ignore availability, plans and Daily Rhythm** | `/api/timing-search/shared`, `/api/muhurtham-search` | Moments must use the main `/api/timing-search` (FIND) route |
| G7 | **History keeps copied names** (plan titles, `sharedPersonDisplayName`) by owner decision MP D6 | MP-01 §9 D6 | Participants get a `displayNameSnapshot`, consistent with D6 |
| G8 | **Composite SET NULL is PG15-only**, so MP-4 used NO ACTION and unlinks in the app | 0058; MP-4 notes | Participant and group links follow 0058 (NO ACTION + transactional unlink) |
| G9 | **Export omits AuraMoment and Goals** | `users/export/route.ts` | Not made worse by MG; recorded as an existing gap (§7) |
| G10 | **Source-text guard tests** pin call strings and migration lists (11o, S9, G12; hpgFix01; Rhythm function allow-list) | MP-3/MP-4 lessons | Each MG migration must update these guards; whichever PR merges second reconciles |
| G11 | **Dock is full** (6 slots at 375px) | `app/page.tsx:2189-2211`; MP-01 D10 | No new nav slot; Groups and Moments live inside My People |
| G12 | **The Android app is a remote-URL Capacitor shell** | `capacitor.config.ts` (`CAP_SERVER_URL`) | Turning a web switch on in Production also changes the Android app. That is why the switch stays off until after Android acceptance |

---

## 2. Proposed user journeys

Principle: **the user says who and what, and Aura finds when.** Every journey ends in an ordinary Plan in at most four taps after the "who".

**J1 — Create a group (first time).**
You or Home → My People → Groups → "+ New group". Pick a suggestion chip (Family, Friends, Colleagues) or type a name. Tick people from My People, or "+ Add someone" by name only. Save. Result: "Family · 4 people".

**J2 — One person in several groups.**
From a person's detail screen, "Groups" shows chips (Family, Cricket friends). Tapping "+" adds them to another group. Membership is a tick and never copies the person.

**J3 — Plan a one-time Moment with a group.**
Group detail → "Plan a moment". The suggestion row comes from the catalog's FAMILY/GROUP activities (Family dinner, Movie night, Outing, Celebration). The user picks one and, optionally, "This weekend / Next 2 weeks / Pick dates" and a time of day. Find a Time returns three times with the Panchangam reasons ("Abhijit Muhurtham · Shubha tithi · avoids Rahu Kalam") and a line saying "Based on your calendar. Check with everyone before you confirm." Tapping a time saves it. The Moment appears on My Day as "Family dinner · with Family".

**J4 — Plan with selected people (no group).**
Plan tab → "Who's this with?" now allows several people and groups. Selecting two or more people, or any group, creates a Moment. Selecting exactly one person keeps today's MP-3 behaviour, a plain plan with `savedPersonId`, so nothing existing changes.

**J5 — Make it a regular thing (recurring, after MVP).**
Moment detail → "Make it regular" → reuses `RhythmPicker`: "Once a week", preferred day Friday, Evening. Aura proposes each week's time through the existing weekly-rhythm surfaces (Home rhythm suggestions, Plan My Day, Weekly proposal). Each accepted time becomes a Plan linked to the same Moment. Pause or stop uses the existing rhythm controls.

**J6 — Life happens.**
Move, Skip and Done on a Moment's plan are the existing plan actions. Move keeps the Moment link. Done logs it. The Moment detail shows "Last time: Fri 20 Nov · Done".

**J7 — Remove someone or a group, without losing history.**
- Removing Ravi from Friends: past Moments still show "with Ravi".
- Deleting Ravi entirely (existing My People delete): past Moments keep "Ravi" as a name snapshot, the same as plan titles today (D6). Notes, special days and chart details are deleted.
- Deleting the Friends group: memberships are removed and people are untouched. Past and upcoming Moments keep "with Friends" as a snapshot, and upcoming plans are not cancelled.

**J8 — Birthday prompt (later).**
The existing at-most-one Home occasion card gains a group-aware option: "Ravi's birthday in 9 days → Plan a celebration with Friends".

---

## 3. Mobile-first screen structure

Design rules (inherited from MP-01 §5):
- One screen, one job, at most one primary button.
- No neglect counters, streaks or red badges.
- Initial-letter avatars only.
- Built from existing `components/ui.tsx` primitives and the `--as-relationship` tone.

### 3.1 Navigation (no new dock slot)
- **My People** gets a two-segment control: **People | Groups**. Moments are reached from a group, a person, Plan or Home, never from their own tab.
- **Plan tab**: "Who's this with?" becomes multi-select, with groups listed first.
- **Home / My Day**: Moments render as Plans with a "with Family" subtitle. There is no new Home card in the MVP.
- Deep link `?tab=people&view=groups`; `peopleReturnTo` keeps the highlighted dock button correct.

### 3.2 Screens

```
S1 My People › Groups                 S2 Group detail
┌───────────────────────────────┐     ┌───────────────────────────────┐
│ ← My People             + New │     │ ← Family                 Edit │
│ [ People ] [■Groups ]         │     │ (A)(A)(P)(R)  4 people        │
├───────────────────────────────┤     ├───────────────────────────────┤
│ 🏠 Family        4 people   › │     │ COMING UP                     │
│    Next: Family dinner, Fri   │     │ 🍽 Family dinner  Fri 7:00 pm │
│ 🎉 Friends       6 people   › │     ├───────────────────────────────┤
│ 💼 Colleagues    3 people   › │     │ [   Plan a moment   ]         │
└───────────────────────────────┘     ├───────────────────────────────┤
Empty: "Group the people you          │ PAST                          │
spend time with, so planning          │ 🎬 Movie night   Sat 21 Nov ✓ │
together takes one tap."              │ MEMBERS                       │
[+ New group]                         │ Amma · Appa · Priya · Ravi  › │
                                      └───────────────────────────────┘

S3 New / edit group                   S4 Plan a moment (reuses Find a Time)
┌───────────────────────────────┐     ┌───────────────────────────────┐
│ × New group             [Save]│     │ ← Plan with Family            │
│ Name                          │     │ What?                         │
│ [ Family                    ] │     │ (Family dinner)(Movie night)  │
│ (Family)(Friends)(Colleagues) │     │ (Outing)(Celebration)(+ Other)│
│ Who's in it?                  │     │ When? (This weekend)(2 weeks) │
│ ☑ Amma   ☑ Appa   ☐ Meera     │     │       (Pick dates)  Evening ▾ │
│ ☑ Priya  ☑ Ravi               │     │ ── Good times ──              │
│ + Add someone (name only)     │     │ Fri 4 Dec · 7:00–9:00 pm  8.4 │
│                               │     │  Shubha tithi · avoids Rahu   │
│ Delete group (edit only)      │     │ Sat 5 Dec · 6:30–8:30 pm  7.9 │
└───────────────────────────────┘     │ Based on your calendar. Check │
                                      │ with everyone before you      │
                                      │ confirm.                      │
                                      └───────────────────────────────┘

S5 Moment detail                      S6 Make it regular (post-MVP; reuses RhythmPicker)
┌───────────────────────────────┐     ┌───────────────────────────────┐
│ ← Family dinner               │     │ × Make it regular      [Save] │
│ Fri 4 Dec · 7:00–9:00 pm      │     │ How often? (Once a week)(2×)  │
│ with Family (4)               │     │ Which day? Mo Tu We Th [Fr]   │
│ Why this time: Abhijit…       │     │ Time of day: Evening ▾        │
│ [Done] [Move] [Skip]  Share ↗ │     │ Aura will suggest a good time │
│ HISTORY                       │     │ each week. Nothing is booked  │
│ Sat 21 Nov  Done              │     │ until you choose.             │
│ Make it regular ›             │     └───────────────────────────────┘
└───────────────────────────────┘
```

"Share ↗" on S5 is the existing Aura Moment link, unchanged and single-recipient (§8).

---

## 4. Recommended data model (proposed, not migrated)

All new tables cascade from `User`, so ACCOUNT-01 Test 1 (built from `information_schema` FKs to User and SavedPerson) covers them automatically. All timestamps are `TIMESTAMPTZ(3)`. Constraints use CHECKs, not enums (0056 convention).

### 4.1 Groups (MG-1, migration 0060 provisional)

```prisma
model PeopleGroup {
  id          String   @id @default(uuid())
  ownerUserId String
  owner       User     @relation(fields: [ownerUserId], references: [id], onDelete: Cascade)
  name        String   // 1..60 chars, trimmed; unique per owner, case-insensitive (raw-SQL partial/functional index)
  kind        String   @default("OTHER") // FAMILY | FRIENDS | COLLEAGUES | OTHER (CHECK). Presentation + activity suggestions only
  createdAt   DateTime @default(now()) @db.Timestamptz(3)
  updatedAt   DateTime @updatedAt @db.Timestamptz(3)
  members     PeopleGroupMember[]
  @@unique([id, ownerUserId])
  @@index([ownerUserId])
}

model PeopleGroupMember {
  ownerUserId   String
  groupId       String   // composite FK (groupId, ownerUserId) -> PeopleGroup(id, ownerUserId) ON DELETE CASCADE
  savedPersonId String   // composite FK (savedPersonId, ownerUserId) -> SavedPerson(id, ownerUserId) ON DELETE CASCADE
  createdAt     DateTime @default(now()) @db.Timestamptz(3)
  @@id([groupId, savedPersonId])
  @@index([ownerUserId])
  @@index([savedPersonId])
}
```

- Both FKs are composite, so a member can never be another account's person.
- CASCADE is correct here because a membership has no history value. History lives on Moments (§4.2).
- Limits: 50 groups per owner and 50 members per group, enforced atomically like `createSavedPersonWithinLimit`.
- No group-level notes, photos or colours in the MVP. Hard delete; no archive state.

### 4.2 Moments (MG-3, migration 0061 provisional)

```prisma
model PlannedMoment {          // the "who + what"; never a time, never a status
  id                String   @id @default(uuid())
  ownerUserId       String
  owner             User     @relation(fields: [ownerUserId], references: [id], onDelete: Cascade)
  title             String              // "Family dinner"
  activityId        String?             // catalog id, same convention as PlannedActivity.activityId
  peopleGroupId     String?             // composite FK (peopleGroupId, ownerUserId) -> PeopleGroup, NO ACTION (0058 pattern)
  groupNameSnapshot String?             // set whenever peopleGroupId is set; kept after group deletion
  goalActivityId    String?  @unique    // MG-5 only: the weekly rhythm that recurs this Moment (composite FK, NO ACTION)
  archivedAt        DateTime? @db.Timestamptz(3) // "Stop this Moment"; history stays readable
  createdAt         DateTime @default(now()) @db.Timestamptz(3)
  updatedAt         DateTime @updatedAt @db.Timestamptz(3)
  people            PlannedMomentPerson[]
  plans             PlannedActivity[]
  @@unique([id, ownerUserId])
  @@index([ownerUserId])
}

model PlannedMomentPerson {    // participants frozen for this Moment
  id                  String  @id @default(uuid())
  ownerUserId         String
  plannedMomentId     String  // composite FK -> PlannedMoment(id, ownerUserId) ON DELETE CASCADE
  savedPersonId       String? // composite FK -> SavedPerson(id, ownerUserId) NO ACTION; unlinked by deleteSavedPerson
  displayNameSnapshot String  // name at the time of adding; never rewritten (MP D6)
  // partial UNIQUE (plannedMomentId, savedPersonId) WHERE savedPersonId IS NOT NULL
}

// PlannedActivity gains ONE column:
//   plannedMomentId String?  -- composite FK (plannedMomentId, userId) -> PlannedMoment(id, ownerUserId), NO ACTION
//   partial index (userId, plannedMomentId) WHERE plannedMomentId IS NOT NULL
```

Why this shape:
- **No parallel engine.** Time, status, Move, Skip, Done, reminders and ICS all stay on `PlannedActivity`. Recurrence stays on `GoalActivity`. A Moment owns only who and what.
- **One column follows the plan through Move.** `applyMoveWrites` copies `plannedMomentId` next to `savedPersonId`. Recurring plans get it from `carryGoalActivityMomentToPlan`, modelled on `carryGoalActivityPersonToPlan`.
- **History comes from the snapshots.** A Moment's history is its plans (`WHERE plannedMomentId = …`), so a deleted person or group still renders as a name.
- **Participants are frozen at planning time.** Group membership changes later do not rewrite past Moments. An upcoming Moment offers "Update from group" explicitly; nothing happens silently.
- **The one-person path is unchanged.** One person and no group stays a plain plan with `savedPersonId` (MP-3). That avoids churn in seven existing consumers and their guard tests.
- `PlannedActivity.savedPersonId` is left NULL on Moment plans. Moment plans resolve people through the Moment, so there is a single source of truth.

### 4.3 Derived, never stored
- Next and last occurrence of a Moment (from its plans).
- "Upcoming with this group or person".
- Member count.
- Recurring weekly progress (existing rhythm capacity code).

### 4.4 Deletion semantics (one READ COMMITTED transaction each, explicit isolation level)

| Action | Effect |
|---|---|
| Delete group | Lock group FOR UPDATE → set `PlannedMoment.peopleGroupId = NULL` (snapshot kept) → delete group (memberships cascade). Plans untouched |
| Remove member | Delete membership row only |
| Delete person (`deleteSavedPerson`, extended) | Existing steps, plus: memberships cascade; `PlannedMomentPerson.savedPersonId = NULL` (snapshot kept). Lock order: person → occasions → **moment participants** → rhythms → plans |
| Archive (stop) Moment | Set `archivedAt`. In MG-5 also pauses its rhythm via the existing pause path. Upcoming plans stay (the user cancels them individually) |
| Delete Moment | Not offered in the MVP. History is the point. Revisit if users ask |
| Delete account (ACCOUNT-01) | Everything cascades from User in the same statement. NO ACTION composites are safe, per the ACCOUNT-01 analysis of 0058 |

---

## 5. API contracts (sketch)

All routes return **404** when the switch is off, and also for another owner's ids, matching My People.

| Route | Purpose |
|---|---|
| `GET/POST /api/groups` | List (with member count and next Moment) / create `{name, kind?, memberIds?[]}` |
| `GET/PATCH/DELETE /api/groups/:id` | Detail / partial update / delete (§4.4) |
| `PUT /api/groups/:id/members` | Replace member set `{memberIds[]}` (idempotent; simpler than add/remove pairs for a tick list) |
| `GET /api/people/:id` | Gains `groups: [{id,name}]` when switched on |
| `POST /api/plans` | Gains an optional `moment: {title, activityId?, groupId?, personIds?[]}` **or** `plannedMomentId`. Creates the Moment and the plan atomically under the existing advisory lock and idempotency claim |
| `GET /api/moments/:id` | Moment detail, participants (snapshots), plans history |
| `POST /api/moments/:id/archive` | Stop |
| `POST /api/moments/:id/refresh-people` | Explicit "Update from group" |
| `POST /api/moments/:id/rhythm` (MG-5) | Make it regular. Reuses `createPersonRhythm`'s transaction shape against a Goal, either "Time together" or one the user picks |

Ranking needs no new route: `/api/timing-search` FIND, pre-filled by the client.

---

## 6. Time intelligence

1. **Engine: reuse `POST /api/timing-search` (FIND) unchanged in MG-3.** Not the shared route, which lacks availability, plans and Daily Rhythm (G6).
2. **Panchangam stays the most significant factor.** Muhurta modifiers (Nakshatra, Tithi, Yoga, Karana, Abhijit, Rahu/Yama) weigh 0.45, plus 0.20 for solar windows. Friction blocking applies for timing-sensitive activities, and celebrations are CEREMONIAL-capped. MG changes no weights. Each candidate's existing `reasons[]` is shown on S4 and S5 so the user sees *why*.
3. **The owner's availability, plans and Daily Rhythm** apply through the existing `loadFindATimeConstraintInputs` and `runFindWithWorkHoursPreference`. Social activities are PERSONAL, so they already avoid work hours softly.
4. **Explicit constraints in the MVP:** date range or horizon (≤ 90 days), time of day, and duration (≤ 360 min). One additive, low-risk option worth considering in MG-4: `avoidWeekdays[]`, which maps to `excludedIntervals`, the existing engine input.
5. **Other people's availability is never assumed.** The copy says "Based on your calendar". There is no inference from a person's timezone or location, and no "everyone is free" claim. Real multi-person availability only arrives with invitations (§8).
6. **Other people's charts:** not used in ranking in the MVP. This is the same owner decision MP-3 made for one person (G4). Blending N charts is option MG-D5. If adopted later, it should generalise `blendSharedDelta` as "weakest-member floor + mean" over members *with* chart details, be capped at about 8, and say "for 3 of 5 with birth details". It should never be silently partial.

---

## 7. Privacy, isolation, export, ownership

- **Isolation:** every query is owner-scoped; composite FKs make cross-account links impossible in SQL; ids from other accounts get a 404. Tests cover two accounts, as the MP-1 isolation suites did.
- **Privacy:** group names and snapshots are private free text. They are never logged, never in ProductEvents (add `name`, `groupName`, `displayNameSnapshot` to `FORBIDDEN_METADATA_KEYS`), and never in public DTOs. A shared Aura Moment link from a Moment exposes only what `PublicAuraMoment` already allows. It never exposes the group name or other participants.
- **Export:** add `groups: [{name, kind, members:[personName]}]` and `moments: [{title, activityId, groupName, people:[displayName], plans:[{start,end,status}]}]`, with `ownerUserId` stripped at every level (MP-1 F5 convention). Exported whether or not the switch is on. The existing gap where AuraMoment and Goals are not exported is recorded as **MG-N1** for ACCOUNT or PRIV follow-up, not fixed here.
- **Account deletion:** new tables cascade from User, so no ACCOUNT-01 design change is needed. If MG-1 merges before ACCOUNT-01-I1, I1's FK-enumeration test picks the tables up automatically. If after, MG-1 must run that test.
- **Product events** (counts and enums only): `PEOPLE_GROUP_CREATED {kind, memberCount}`, `PLANNED_MOMENT_CREATED {source: GROUP|PEOPLE, participantCount, activityId?}`, `PLANNED_MOMENT_MADE_REGULAR {targetPerWeek}`.

---

## 8. Future shared participation (assessed, deferred)

| Capability | Assessment | Recommendation |
|---|---|---|
| Invitations without accounts | `AuraMoment` already does one recipient, a bearer token, an allow-listed DTO, "I'm in / Another time" with a preference, revoke and expiry | **Phase S1:** one `AuraMoment` per participant, linked to the plan and Moment. Responses show per participant on S5. No schema invention beyond an optional `plannedMomentPersonId` link. This also resolves MG-D1 naturally: an Aura Moment becomes "an invite to a Moment" |
| Group RSVP summary | Derived from S1 responses | "3 in · 1 another time · 1 no reply". No nagging and no automatic reschedule |
| Multi-person availability | Needs each person's input. A no-account "When works for you?" poll (pick 2–3 of Aura's candidate times) is feasible on the same token model | **Phase S2**, after S1 usage is observed. Never infer availability |
| Cross-account shared Moments (both see and edit) | Needs account linking, consent, a shared-ownership model, change conflicts, and deletion when one side leaves. It also interacts with ACCOUNT-01 (what disappears for the other person) | **Defer** until the private experience is validated (PV-style pilot) and ACCOUNT-01 is live. Needs its own MG-S3 design |
| Notifications to others | No outbound email or SMS to non-users today; Production push is not active (INFRA-01) | The user shares the link through their own apps (existing share sheet). No outbound messaging from Aura |

---

## 9. Dependencies, migrations, switch strategy

### 9.1 Dependencies
- **My People (hard):** groups contain `SavedPerson` rows, and MG UI lives inside My People. The MG switch is effective only when My People is effective. MP-1…MP-4 are on main but not in Production (0056/0058 unapplied there), so MG cannot reach Production before a release that ships My People.
- **ACCOUNT-01 (soft):** no design change needed (§7). Order-independent provided every new table cascades from User. Coordinate migration numbers.
- **AUTH #407 (0057):** must merge before or alongside, because the migration-list guards (11o, S9, G12) must be reconciled by whichever PR merges second.

### 9.2 Migrations (numbers provisional; recheck free numbers before each PR, as MP-1 did)

| # | Owner | Content |
|---|---|---|
| 0057 | AUTH #407 | (existing) |
| 0058 | MP-4 | (on main) |
| 0059 | ACCOUNT-01-I1 | provisional |
| **0060** | **MG-1** | `PeopleGroup`, `PeopleGroupMember`, `UNIQUE(id, ownerUserId)`, composite FKs, case-insensitive unique name index, CHECKs |
| **0061** | **MG-3** | `PlannedMoment`, `PlannedMomentPerson`, `PlannedActivity.plannedMomentId` + composite FK + partial index |
| (0062) | MG-5 | Only if the `goalActivityId` FK is not already included in 0061. Recommendation: include it in 0061 as an unused nullable column to avoid a migration |

All additive and nullable; no backfill. Production applies them through `vercel-build.sh` on the next Production release, which is currently paused. That is another reason the switch, not the migration, is the safety boundary.

### 9.3 Switch
- `lib/myGroupsGate.ts`:
  - server `AURA_MY_GROUPS_ENABLED === "1"` (authoritative; runtime);
  - client `NEXT_PUBLIC_AURA_MY_GROUPS === "1"` + header `x-aura-my-groups: enabled` (presentation);
  - **AND** `isMyPeopleServerEnabled()`.
- One switch for Groups and Moments. A second switch adds verification cost without a real rollout benefit.
- Off: all MG routes return 404, and the UI is exactly today's. Export and account or person deletion still handle MG data (MP R2 rule). Plans with `plannedMomentId` still render as ordinary plans (null-safe).
- Verify on → off → on with data present in every MG ticket (MP-1 requirement).

### 9.4 Android
- No native, permission or Capacitor change.
- The Android app is a remote-URL shell, so the **Production switch must stay off until Android release acceptance is complete**. MG tickets add no steps to the Android CI or acceptance plans.
- MG work must not touch files that open Android PRs are changing (#392, #407) without a coordination note.

---

## 10. Minimum viable scope

**In (MVP = MG-1 … MG-4):**
- Private groups: create, rename, change kind, delete; tick members from My People; inline name-only add; a person in many groups; groups shown on the person detail screen.
- One-time Moments with a group, or with two or more chosen people, planned through Find a Time (Panchangam-ranked, owner constraints, "Based on your calendar").
- Moments appear on My Day, Home timeline, reminders and ICS as plans with "with …". Move, Skip and Done reuse plan actions.
- Moment detail with history. History is preserved through member, person and group deletion.
- Export, isolation, deletion, switch off in Production.

**Out of the MVP (sequenced later):**
- Weekly recurring Moments (MG-5).
- Occasion → Moment prompts (MG-6).
- Per-participant invites and RSVP (S1).
- Availability polls (S2).
- Cross-account sharing (S3).
- Multi-chart ranking (MG-D5).
- Multi-day trips (MG-D6).
- Monthly cadence.
- Group photos, colours, notes, nesting, contact import, chat.

---

## 11. Sequential implementation roadmap

Each step is one PR, behind the switch, with the MP-style verification handover. Each needs explicit authorisation; none starts before the owner approves this assessment.

| Step | Ticket | Scope | Notes |
|---|---|---|---|
| 0 | **MG-01** (this) | Assessment + owner decisions §13 | |
| 1 | **MG-1 Groups data + API** | Migration 0060, gate, `/api/groups*`, `GET /api/people/:id` groups, deleteSavedPerson membership cascade check, export, limits, isolation and switch tests, guard reconciliation | No UI. §12 |
| 2 | **MG-2 Groups UI** | People/Groups segment, S1/S2 (members, no Moments yet)/S3, person-detail group chips | jsdom + Chromium witness at 375px |
| 3 | **MG-3 One-time Moments** | Migration 0061; `POST /api/plans` `moment`; Moment detail S5; Move carry; My Day/Home/agenda subtitle; deletion extensions; export | Highest-risk step (plans path, guards). Lock order person → group → moment → plan |
| 4 | **MG-4 Plan a moment** | S4: Group → Plan a moment with FAMILY/GROUP suggestions; Plan tab multi-select "Who's this with?"; "Based on your calendar" copy; optional `avoidWeekdays` | No ranking weight change; regression on Find a Time golden results |
| — | **MVP review** | Pilot with switch on in a non-Production environment; PV-01-style feedback | Decide on MG-5/S1 order |
| 5 | MG-5 Recurring Moments | "Make it regular" via GoalActivity weekly rhythm; `carryGoalActivityMomentToPlan`; Moment archive pauses rhythm | Reuses rhythm proposal and acceptance surfaces |
| 6 | MG-6 Occasions → Moments | Home occasion card offers a group | Still at most one card |
| 7 | MG-S1 Invites | Per-participant Aura Moment links + response summary | Requires naming migration (MG-D1) in copy |
| 8+ | MG-S2/S3, MG-D5, MG-D6 | Separate assessments | |

---

## 12. Acceptance criteria

**MVP (product):**
- A1 Create "Family" with 4 people in under 30 seconds on a 375px screen; a person appears in two groups.
- A2 From a group, plan "Family dinner" and save a recommended time in at most four taps after opening the group.
- A3 Every recommended time shows Panchangam reasons. For timing-sensitive activities no candidate overlaps Rahu Kalam, Yama Gandam or Gulika. Results equal `/api/timing-search` FIND for the same activity, range and owner (no hidden re-ranking).
- A4 Recommendations never fall inside the owner's unavailable periods or active plans, and respect Daily Rhythm work-hour preference; the screen states it is based on the owner's calendar only.
- A5 The Moment shows on My Day and the Home timeline with "with Family", gets the normal reminder, appears in the ICS feed, and survives Move with the link intact.
- A6 Deleting a member, a person or the group leaves past and upcoming Moments readable with the original names; private person data is gone; no plan is cancelled.
- A7 Exactly one person selected behaves exactly as MP-3 today (no Moment created).

**Platform (every MG ticket):**
- P1 Switch off: routes return 404, UI is identical to main, existing suites pass unchanged; on → off → on keeps all data.
- P2 Two-account isolation: no read, write or link across accounts, enforced by SQL constraints and API 404s. Tests prove both.
- P3 Concurrency: group delete vs plan-a-moment, and person delete vs moment create, under READ COMMITTED with the stated lock order; no orphan or cross-owner rows.
- P4 Export contains groups and moments without `ownerUserId`; account deletion (when I1 exists) removes all MG rows.
- P5 ProductEvents contain no names (forbidden keys test).
- P6 Migration additive; applies in both orders relative to the then-unmerged sibling migrations; guards 11o/S9/G12 updated.
- P7 CI 7/7 with all MG suites actually executed; no change to Android CI or acceptance artefacts.

---

## 13. Owner decisions requested

| # | Decision | Options | Recommendation |
|---|---|---|---|
| **MG-D1** | Name of the new feature vs existing "Aura Moments" | (a) new = **Moments**; existing link becomes "Share / Invite" (relabelled behind the switch); (b) new = "Plans together"; Aura Moments unchanged; (c) both called Moments | **(a)**. It matches the brief and the future model (an invite *to* a Moment). Code name `PlannedMoment` either way |
| MG-D2 | Moment participants when a group changes later | (a) frozen at planning, explicit "Update from group"; (b) live from group | **(a)**. History stays true and nothing changes silently |
| MG-D3 | Names in history after person or group deletion | (a) keep snapshots (consistent with MP D6); (b) scrub to "someone" | **(a)** |
| MG-D4 | One selected person | (a) stays a plain MP-3 plan; (b) always a Moment | **(a)**. No churn in the existing consumers |
| MG-D5 | Use participants' charts in ranking | (a) no, owner-led Panchangam (MVP); (b) N-person blend later | **(a) now**; reassess after the pilot |
| MG-D6 | Trips spanning days | (a) plan the departure muhurtham only; (b) multi-day spans | **(a)** for the MVP |
| MG-D7 | Recurrence in the MVP | (a) defer to MG-5 (weekly rhythm); (b) include | **(a)** |
| MG-D8 | Switches | (a) one `AURA_MY_GROUPS_ENABLED` (requires My People); (b) separate for Moments | **(a)** |
| MG-D9 | Limits | 50 groups/owner, 50 members/group | Accept |

---

## 14. Recommended first implementation ticket — MG-1: Groups data and API foundation

**Goal:** private groups of My People persons, fully isolated, exportable and deletable, behind `AURA_MY_GROUPS_ENABLED` (off everywhere by default, unset in Production). No UI.

**Scope:**
1. Migration **0060_people_groups** (recheck the free number first): `PeopleGroup`, `PeopleGroupMember` per §4.1; `UNIQUE(id, ownerUserId)`; composite FKs (both CASCADE); `UNIQUE(ownerUserId, lower(name))`; CHECKs on kind and name length.
2. `lib/myGroupsGate.ts`: server, client and header pattern, requiring My People server-enabled.
3. Routes: `GET/POST /api/groups`, `GET/PATCH/DELETE /api/groups/:id`, `PUT /api/groups/:id/members`; `GET /api/people/:id` adds `groups` when enabled. 404 when off or not owned. Request validation in `lib/peopleGroupRequest.ts`.
4. `lib/db.ts`: `createPeopleGroupWithinLimit`, `updatePeopleGroup` (locked read-merge-validate, partial PATCH), `replacePeopleGroupMembers` (owner-checked person ids, atomic, ≤ 50), `deletePeopleGroup`, `listPeopleGroups` (member count). Explicit `BEGIN ISOLATION LEVEL READ COMMITTED`; lock order person → group.
5. Export: `groups` section; `ownerUserId` stripped.
6. ProductEvent `PEOPLE_GROUP_CREATED {kind, memberCount}`; `name` stays forbidden.
7. Guard reconciliation (11o, S9, G12) for 0060; CI wiring for new suites (jsdom steps after the apps/web install).

**Tests:**
- Two-account isolation: API and SQL.
- Switch off/on/off/on with data.
- Duplicate names, case-insensitive.
- Limits under concurrency.
- Membership replace is idempotent.
- Person delete removes memberships.
- Group delete leaves people intact.
- Export shape.
- Forbidden keys.
- Migration applied in both orders with 0059 (if it exists by then).
- Existing My People suites unchanged.

**Out of scope:** UI, Moments, `PlannedActivity` changes, ranking, Production env vars, Android.

**Done when:** CI 7/7 with all MG-1 suites executed; independent verification GO; merged with the Production switch unset.

---

## Delivery checklist
- [x] Separate worktree from current main (3a5a5712).
- [x] Reviewed My People, Shared Muhurtham, Plans, My Day, Find a Time, Goals, Life Rhythms, Daily Rhythm.
- [x] Journeys, screens, data model, MVP, roadmap, acceptance criteria, first ticket.
- [x] No implementation, migration, Production access, or change to existing PRs.
- [x] Not on the Android release critical path.
