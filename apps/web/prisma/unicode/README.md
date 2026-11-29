# Pinned Unicode data for My Groups name uniqueness (AURA-MG-01-I1-R2, 63006)

| File | Source | Retrieved | Bytes | SHA-256 |
|---|---|---|---|---|
| `CaseFolding-15.0.0.txt` | https://www.unicode.org/Public/15.0.0/ucd/CaseFolding.txt | 2026-11-29 | 84690 | `cdd49e55eae3bbf1f0a3f6580c974a0263cb86a6a08daa10fbf705b4808a56f7` |
| `LICENSE-UNICODE.txt` | https://www.unicode.org/license.txt (Unicode License V3, which covers the Unicode Character Database) | 2026-11-29 | 1995 | `e7a93b009565cfce55919a381437ac4db883e9da2126fa28b91d12732bc53d96` |

Both files are byte-for-byte as published by Unicode, Inc. and are redistributed under the Unicode License V3 (`LICENSE-UNICODE.txt`).

**Why 15.0.0.** PostgreSQL 16 compiles its own Unicode tables (used by `normalize()` and `IS NFC NORMALIZED`) from Unicode 15.0.0. Folding with the same version keeps the database's folding and normalization on one Unicode version.

**What is used.** Only status **C** (common) and **S** (simple) lines: the *default simple case folding*. **F** (full; multi-character, e.g. `ß` → `ss`) and **T** (Turkic tailoring) lines are excluded.

**How it is used.** `apps/web/scripts/generate-people-group-name-fold.js` turns the C+S lines into the two `translate()` strings inside `public.people_group_name_key(text)` (migration `0059_people_groups`). `test/myGroupsRequest.test.ts` regenerates them from this file and requires the migration to match exactly, and checks this file's SHA-256.
