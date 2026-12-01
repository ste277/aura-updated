# packages/numerology — deterministic numerology core (AURA-NUM-02)

This is the calculation engine only. It has no UI, API, persistence, AI, network or interpretation, and it has no runtime dependencies. Every function is pure, deterministic and side-effect-free, and every input is validated explicitly.

Each result carries `methodId`, `methodVersion`, `tradition`, the original `input`, `normalizedInput`, `intermediate` values, ordered `steps` (plain arithmetic), and `warnings`. Reduced results also carry `compoundTotal`, `reducedValue` and `reductionChain` (compound → … → root).

Tests: `npx ts-node test/num02NumerologyCore.test.ts` and `npx ts-node test/num05I1SepharialKabala.test.ts`

## Personal profile (NUM-03-I1)

`buildNumerologyProfile({ birthDate, names, today, nameMethod? })` in `src/profile.ts` assembles existing results into one JSON profile. It does no arithmetic of its own and adds no interpretation. The profile is designed so that a later Ask Aura, Life Decisions or MCP consumer can use the same object.

- **Groups.** Results are grouped by tradition: Indian/Chaldean first (G1), then Pythagorean, then personal cycles (including a nine-year view), then Lo Shu.
- **Sections.** Each section is `OK`, `INVALID` (with a typed error) or `NOT_PROVIDED`. An invalid name never hides the date-based numbers.
- **Names.** Up to two names can be compared (G2). The Chaldean name number shows DIRECT by default and keeps COMPONENT for the trace (G3). Pythagorean master numbers are reported, never interpreted (G4).
- **Today.** `calendarDateInTimeZone(now, timeZone)` resolves "today" in the user's time zone for personal cycles.
- **Descriptions.** `METHOD_DESCRIPTIONS` holds neutral "how it is calculated" text for every method id.
- **Launch gate.** `src/review-status.json` (`PENDING`) is read by `apps/web/components/NumerologyView.tsx` (`isNumerologyAvailable`). Production builds hide the Explore card and refuse the tab until it is `APPROVED`.

## Method identifiers (all `1.0.0`)

| Tradition | Method id | Formula |
|---|---|---|
| Chaldean | `NUM_CHALDEAN_NAME_DIRECT_V1` | Σ all letter values → digital root |
| Chaldean | `NUM_CHALDEAN_NAME_COMPONENT_V1` | each component → digital root; Σ reduced → digital root |
| Indian | `NUM_INDIAN_PSYCHIC_V1` | digital root(birth day) |
| Indian | `NUM_INDIAN_DESTINY_V1` | digital root(Σ digits of YYYYMMDD) |
| Indian | `NUM_INDIAN_NAME_CHALDEAN_DIRECT_V1` / `NUM_INDIAN_NAME_CHALDEAN_COMPONENT_V1` | Chaldean, caller must pick `CHALDEAN_DIRECT` or `CHALDEAN_COMPONENT` (no default) |
| Modern Pythagorean | `NUM_PYTHAGOREAN_LIFE_PATH_V1` | digital root(Σ digits of YYYYMMDD) |
| Modern Pythagorean | `NUM_PYTHAGOREAN_EXPRESSION_V1` | digital root(Σ all letters) |
| Modern Pythagorean | `NUM_PYTHAGOREAN_VOWEL_V1` | digital root(Σ A, E, I, O, U) |
| Modern Pythagorean | `NUM_PYTHAGOREAN_CONSONANT_V1` | digital root(Σ all other letters, including Y) |
| Modern personal cycle | `NUM_MODERN_PERSONAL_YEAR_V1` | digital root(birth day + birth month + year) |
| Modern personal cycle | `NUM_MODERN_PERSONAL_MONTH_V1` | digital root(personal year + month) |
| Modern personal cycle | `NUM_MODERN_PERSONAL_DAY_V1` | digital root(personal month + day) |
| Modern Lo Shu grid | `NUM_LOSHU_BIRTH_DATE_GRID_V1` | counts of digits 1–9 in YYYYMMDD on the fixed 4-9-2 / 3-5-7 / 8-1-6 layout |
| Practical | `NUM_PRACTICAL_DIGIT_SUM_V1` | Σ digits → digital root |
| Practical | `NUM_PRACTICAL_ALPHANUMERIC_CHALDEAN_V1` / `_PYTHAGOREAN_V1` | letters by selected alphabet, digits at face value → digital root |
| Sepharial | `NUM_SEPHARIAL_AGE_YEAR_ARITHMETIC_V1` | age = selected − birth; total = selected + age; one digit-sum pass |
| Sepharial (NUM-05-I1) | `NUM_SEPHARIAL_AGE_YEAR_TAROT_RANGE_V1` | same age-year total, then the reconstructed Tarot-range reduction (below) |
| Sepharial (NUM-05-I1) | `NUM_SEPHARIAL_HEBRAIC_NAME_SUM_V1` | p. 30 unit values, letter by letter, summed; Tarot-range reduction |
| Sepharial (NUM-05-I1) | `NUM_SEPHARIAL_HEBRAIC_REVERSE_WEIGHTED_V1` | each letter × its position from the end of its word; each word reduced; words summed and reduced |

The Indian life-path/destiny arithmetic is the same as the Pythagorean life path, but the two use separate identifiers and are never merged.

## Letter mappings

Chaldean: 1 A I J Q Y · 2 B K R · 3 C G L S · 4 D M T · 5 E H N X · 6 U V W · 7 O Z · 8 F P · 9 (no letters)

Modern Pythagorean: 1 A J S · 2 B K T · 3 C L U · 4 D M V · 5 E N W · 6 F O X · 7 G P Y · 8 H Q Z · 9 I R

Indian planetary metadata (Indian results only): 1 Sun · 2 Moon · 3 Jupiter · 4 Rahu · 5 Mercury · 6 Venus · 7 Ketu · 8 Saturn · 9 Mars

## Conventions chosen for V1

- **Digital root** means repeated digit summation down to 0–9. The compound total is always kept.
- **Master numbers.** The Pythagorean results list 11, 22 and 33 in `masterNumbersEncountered` when they appear in a reduction chain, but they are still reduced fully. No alternative reduction policy and no meaning is attached.
- **Vowels** are A, E, I, O and U. Y is always a consonant. A name with no vowels gives a vowel total of 0 plus a `NO_VOWELS` warning.
- **Direct and component aggregation.** Digital roots are additive mod 9, so both Chaldean conventions always reach the same final root. They differ only in the compound total they keep (JOHN SMITH: 35 direct, 17 component). For a one-word name, COMPONENT keeps the already-reduced component as its compound (DILEEP: 8), and the letter total stays in `intermediate.letterTotal` (26). Neither is presented as the historical authority.
- **Personal cycles.** This is the calendar-year convention: the year changes on 1 January, not on the birthday. Exploration is limited to 200 years per call. A reversed range raises `INVALID_RANGE`, and a nine-year cycle must end by 9999, so the latest start year is 9991. A year before the birth year gives a `YEAR_BEFORE_BIRTH` warning, and a personal-day date earlier in the birth year gives `DATE_BEFORE_BIRTH`.
- **Lo Shu.** This is the modern birth-date grid, not the historical Lo Shu magic square as a mathematical object. Zeros are excluded and no psychic or destiny numbers are inserted. Absent digits are reported as data and are never treated as deficiencies.
- **Sepharial.** The age-year total gets a single digit-sum pass. No Tarot reduction is assumed.
- **Dates** use the Gregorian calendar with the full leap-year rule. Supported years are 1583–9999, starting at the first full Gregorian year, because a Julian conversion policy is not defined.

## Input normalization

- **Names.** Accepted characters are A–Z (any case), spaces, `-`, `'` and U+2019. Only ASCII space, tab, CR and LF are trimmed at the edges. Any other whitespace-like code point (BOM, NBSP, U+3000, U+2028) is rejected, even at the edges. Repeated spaces are collapsed. Spaces split components, while hyphens join sub-parts inside one component. A single leading or trailing apostrophe is allowed ("'t Hooft", "Jones'"). Hyphens and apostrophes carry no value, and warnings record that they were skipped. The original string is kept in `input`.
- **Rejected names.** Rejected inputs include non-strings (`INVALID_TYPE`), empty names, and raw input over 200 characters, padding included. Components without letters are rejected, as are leading, trailing or doubled hyphens and repeated apostrophes or apostrophes next to hyphens. Any other character is also rejected, including accented Latin, Malayalam, Tamil, Devanagari, digits, internal tabs and emoji. Nothing is transliterated or silently dropped.
- **Practical inputs.** Accepted characters are digits, plus letters for alphanumeric input, with spaces and hyphens as separators. Inputs are limited to 10,000 raw characters, with the same edge-trimming rule as names. Leading zeros are kept in `normalizedInput`.

## Sources and evidence status

| Source | Status in this ticket |
|---|---|
| Sepharial, *The Kabala of Numbers* (1911) | Not inspected. The age-year formula was checked only arithmetically against the ticket's 1769 fixtures. |
| Sepharial, *Cosmic Symbolism* (1912) | Not inspected. |
| Cheiro, *Book of Numbers* | Not inspected. The Chaldean table comes from the ticket, and Cheiro-specific methods are not implemented. |
| Harish Johari, *Numerology: With Tantra, Ayurveda, and Astrology* (1990) | Not inspected. The planetary table comes from the ticket. |

Evidence levels:
- **Independently verified arithmetic:** every formula above and every fixture in the test suite, derived by hand in the test comments.
- **Modern conventions, not historical claims:** the Pythagorean numbers, personal cycles, the Lo Shu birth grid and the vowel/Y rule.
- **Historical evidence:** none of the cited sources has been inspected.

No interpretation tables or book passages are reproduced.

## Known source discrepancy

Sepharial's John Milton example reportedly associates 1712 with 13, but 1 + 7 + 1 + 2 = 11. This is recorded as unresolved. No special-case arithmetic reproduces 13, and the test suite asserts 11.

## Sepharial Kabala methods (NUM-05-I1, calculation only)

These are Sepharial's own early-20th-century English methods, from *The Kabala of Numbers* (Rider, 1911). They do **not** represent Kabbalah traditions in general, or Hebrew gematria as practised elsewhere. Page references are to the 1911 edition. Full research and fixtures are in the NUM-05 research report.

- **Letter table (p. 30, unit values only).** 1 A I J Q Y · 2 B C K R · 3 G L S · 4 D M T · 5 E N · 6 U V W X · 7 O Z · 8 F H P · 9 has no letter. This differs from the Chaldean table.
- **Tarot-range reduction (reconstructed, D1).** The source states only that 23 "will be equal to 1" (p. 133). The rule is reconstructed from its worked examples:
  1. A value of 22 or less is kept.
  2. Otherwise take the digit sum once.
  3. While the result is over 22, subtract 22.

  A raw total of 23 therefore becomes 5, by its digit sum. The source's "23 = 1" is about a *digit sum* of 23 (e.g. 1868 → 23 → 1). Repeated subtraction above 25 is an extrapolation, since no source example exceeds 25. Results are bare numbers from 1 to 22, using Sepharial's numbering where the Fool is 22. No card titles or meanings are produced (D2, D7).
- **Digraphs (D3).** TH, TZ and PH are not merged. Letters are counted one by one, and a `SEPHARIAL_DIGRAPH_NOT_MERGED` warning lists each occurrence.
- **Reverse weighting (D4).** Names only, with no Sun-position key. A hyphenated part is one word, and hyphens and apostrophes take no position.
- **Age (D5).** Age is the selected year minus the birth year.
- **Known source discrepancies, not special-cased:**
  - Hickman (p. 131): the source uses age 30, the rule gives 29, so the result is 15 where the book prints 16.
  - Milton's 1712 = 13 (p. 40): the digit sum is 11.
- **Deferred:**
  - the Square of Three (D6);
  - the name + Sun key;
  - phonetic/digraph merging;
  - all interpretation tables.

## Deferred (NUM-05, needs source-level verification)

These items are deferred:
- Sepharial Hebraic name enumeration.
- Phonetic and digraph processing.
- Reverse positional weighting.
- Astrological personal Kabala keys.
- Natal and annual signatures.
- Tarot archetypes.
- Numerical decomposition interpretations.

These are also out of scope for this ticket:
- Compound-number meanings, including 53–78.
- Master-number interpretation and alternative reduction policies.
- Regional transliteration (Malayalam, Tamil, Hindi) and phonetic processing.
- Cheiro-specific methods.
- Any interpretation, recommendation or ranking.
