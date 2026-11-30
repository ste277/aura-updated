# packages/numerology — deterministic numerology core (AURA-NUM-02)

This is the calculation engine only. It has no UI, API, persistence, AI, network or interpretation, and it has no runtime dependencies. Every function is pure, deterministic and side-effect-free, and every input is validated explicitly.

Each result carries `methodId`, `methodVersion`, `tradition`, the original `input`, `normalizedInput`, `intermediate` values, ordered `steps` (plain arithmetic), and `warnings`. Reduced results also carry `compoundTotal`, `reducedValue` and `reductionChain` (compound → … → root).

Tests: `npx ts-node test/num02NumerologyCore.test.ts`

## Method identifiers (all `1.0.0`)

| Tradition | Method id | Formula |
|---|---|---|
| Chaldean | `NUM_CHALDEAN_NAME_DIRECT_V1` | Σ all letter values → digital root |
| Chaldean | `NUM_CHALDEAN_NAME_COMPONENT_V1` | each component → digital root; Σ reduced → digital root |
| Indian | `NUM_INDIAN_PSYCHIC_V1` | digital root(birth day) |
| Indian | `NUM_INDIAN_DESTINY_V1` | digital root(Σ digits of YYYYMMDD) |
| Indian | `NUM_INDIAN_NAME_V1` | Chaldean, caller must pick `CHALDEAN_DIRECT` or `CHALDEAN_COMPONENT` (no default) |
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

The Indian life-path/destiny arithmetic is the same as the Pythagorean life path, but the two use separate identifiers and are never merged.

## Letter mappings

Chaldean: 1 A I J Q Y · 2 B K R · 3 C G L S · 4 D M T · 5 E H N X · 6 U V W · 7 O Z · 8 F P · 9 (no letters)

Modern Pythagorean: 1 A J S · 2 B K T · 3 C L U · 4 D M V · 5 E N W · 6 F O X · 7 G P Y · 8 H Q Z · 9 I R

Indian planetary metadata (Indian results only): 1 Sun · 2 Moon · 3 Jupiter · 4 Rahu · 5 Mercury · 6 Venus · 7 Ketu · 8 Saturn · 9 Mars

## Conventions chosen for V1

- **Digital root** means repeated digit summation down to 0–9. The compound total is always kept.
- **Master numbers.** The Pythagorean results list 11, 22 and 33 in `masterNumbersEncountered` when they appear in a reduction chain, but they are still reduced fully. No alternative reduction policy and no meaning is attached.
- **Vowels** are A, E, I, O and U. Y is always a consonant. A name with no vowels gives a vowel total of 0 plus a `NO_VOWELS` warning.
- **Direct and component aggregation.** Digital roots are additive mod 9, so both Chaldean conventions always reach the same final root. They differ only in the compound total they keep (JOHN SMITH: 35 direct, 17 component). Neither is presented as the historical authority.
- **Personal cycles.** This is the calendar-year convention: the year changes on 1 January, not on the birthday. Exploration is limited to 200 years per call, and a year before the birth year gives a `YEAR_BEFORE_BIRTH` warning.
- **Lo Shu.** This is the modern birth-date grid, not the historical Lo Shu magic square as a mathematical object. Zeros are excluded and no psychic or destiny numbers are inserted. Absent digits are reported as data and are never treated as deficiencies.
- **Sepharial.** The age-year total gets a single digit-sum pass. No Tarot reduction is assumed.
- **Dates** use the Gregorian calendar with the full leap-year rule. Supported years are 1583–9999, starting at the first full Gregorian year, because a Julian conversion policy is not defined.

## Input normalization

- **Names.** Accepted characters are A–Z (any case), spaces, `-`, `'` and U+2019. Leading and trailing whitespace is trimmed and repeated spaces are collapsed. Spaces split components, while hyphens join sub-parts inside one component. Hyphens and apostrophes carry no value, and warnings record that they were skipped. The original string is kept in `input`.
- **Rejected names.** Empty names, names over 200 characters, components without letters, and leading, trailing or doubled hyphens are rejected. So is any other character, including accented Latin, Malayalam, Tamil, Devanagari, digits, tabs and emoji. Nothing is transliterated or silently dropped.
- **Practical inputs.** Accepted characters are digits, plus letters for alphanumeric input, with spaces and hyphens as separators. Inputs are limited to 10,000 characters. Leading zeros are kept in `normalizedInput`.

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
