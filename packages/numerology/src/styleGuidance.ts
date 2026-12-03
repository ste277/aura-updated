/**
 * AURA-NUM-03 Personal Style Guidance (V1) -- pure assembly of three
 * separately labelled layers (AURA_NUM_03_STYLE_GUIDANCE_SPEC.md):
 *
 *   (a) traditional associations -- attributed, one tradition per row, with
 *       source ids; conflicts shown, never resolved; gaps stated, never filled.
 *   (b) personal context -- exactly which inputs were used and which were not.
 *   (c) practical dress notes -- general practice keyed only by occasion and
 *       the user's own stated preference; never derived from (a).
 *
 * No new arithmetic: the birth (psychic) number comes from the NUM-02 engine
 * via buildNumerologyProfile (names are never passed), and the weekday's vara
 * name is supplied by the caller from packages/vedic getVara() on the civil
 * date (civil midnight, S-D3). No scores, precedence rules, guarantees,
 * "lucky"/"avoid" language or gemstone prescriptions.
 *
 * Owner decisions applied: S-D1..S-D8, travel styling included as general
 * practice (pending content review), and Indian dress notes included only when
 * adequately sourced (none yet).
 *
 * 53029-R1 content corrections (AURA_STYLE_OWNER_DECISION_PACKAGE.md R1-R10,
 * D3 option B). These are corrections only: the review gate stays PENDING and
 * nothing here records an approval.
 *  - D3: birth numbers 4 and 7 show their Indian-table link (Rahu, Ketu), as
 *    the activated Numerology reading does, with an explicit garment-colour
 *    gap. The Phaladeepika's Rahu/Ketu descriptions stay excluded (X1).
 *  - R5: the weekday-name link is cited as general reference, never as
 *    Aura's own codebase.
 */
import reviewStatus from './style-review-status.json';
import { buildNumerologyProfile } from './profile';
import { INDIAN_PLANETARY_ASSOCIATIONS, type IndianPlanet } from './indian';
import type { GregorianDate } from './types';

export const STYLE_REVIEW: { status: string } = reviewStatus;

/** Content or method changes bump the _V number (spec section 3.5); 53029-R1 bumped V2 where wording changed. */
export const STYLE_IDS = {
  BUNDLE: 'NUM_STYLE_GUIDANCE_V2',
  CHEIRO_PRINCIPAL_COLOUR: 'NUM_STYLE_CHEIRO_PRINCIPAL_COLOUR_V2',
  INDIAN_TABLE_GARMENT: 'NUM_STYLE_INDIAN_TABLE_GARMENT_V2',
  VARA_LORD_CIVIL: 'NUM_STYLE_VARA_LORD_CIVIL_V1',
  VARA_LORD_GARMENT: 'NUM_STYLE_VARA_LORD_GARMENT_V2',
  PRACTICAL_OCCASION: 'NUM_STYLE_PRACTICAL_OCCASION_V2',
  EDU_GEMSTONE: 'NUM_STYLE_EDU_GEMSTONE_V2',
} as const;

/**
 * Source ids from AURA_NUM_03_C1_STYLE_COLOUR_SOURCES.md / the source register.
 *  RD -- read directly; RS -- seen only in search snippets (cited for how widely
 *  a caveat is repeated, never as the basis of a row); GENERAL_REFERENCE --
 *  standard knowledge with no single inspected source; AURA_GENERAL_PRACTICE --
 *  Aura-authored. Aura's own code is never a source.
 */
export type StyleSourceStatus = 'RD' | 'RS' | 'GENERAL_REFERENCE' | 'AURA_GENERAL_PRACTICE';
export interface StyleSource {
  id: string;
  status: StyleSourceStatus;
  citation: string;
}
export const STYLE_SOURCES: Readonly<Record<string, StyleSource>> = Object.freeze({
  'SR-13': { id: 'SR-13', status: 'RD', citation: "Cheiro, Cheiro's Book of Numbers (1926)" },
  'SR-15': { id: 'SR-15', status: 'RD', citation: 'Phaladeepika, ch. II (V. Subrahmanya Sastri trans., 1937)' },
  'NUM-SR-06': {
    id: 'NUM-SR-06',
    status: 'RD',
    citation: 'Harish Johari, Numerology: With Tantra, Ayurveda, and Astrology (1990): the Indian number-planet table only (same source and owner licensing-risk acceptance as the Numerology reading)',
  },
  'SR-18': { id: 'SR-18', status: 'RD', citation: 'AstroMedha, "Which gemstone should I wear?" (practitioner page; cited for the full-chart caveat only)' },
  'SR-19': { id: 'SR-19', status: 'RS', citation: 'Other jyotiṣa practitioner and retail pages repeating the full-chart caveat (search snippets only)' },
  'GEN-VARA': {
    id: 'GEN-VARA',
    status: 'GENERAL_REFERENCE',
    citation: 'Sanskrit weekday (vāra) names, each the name of its graha (general reference; the same sequence appears in modern sources SR-16 and SR-17, whose colours Aura does not use)',
  },
  'SR-28': { id: 'SR-28', status: 'RD', citation: 'Wikipedia, "Dress code" (facts only, CC BY-SA)' },
  'SR-29': { id: 'SR-29', status: 'RD', citation: 'Northwestern University Career Advancement, "Dressing for the interview"' },
  AURA_GENERAL: { id: 'AURA_GENERAL', status: 'AURA_GENERAL_PRACTICE', citation: 'Aura general practice (no tradition; pending content review)' },
});

export type StylePlanet = 'Sun' | 'Moon' | 'Mars' | 'Mercury' | 'Jupiter' | 'Venus' | 'Saturn';

/** A1 -- Cheiro principal colours only (secondary colours and every "avoid" clause removed, S-D5). */
export const CHEIRO_PRINCIPAL_COLOURS: Readonly<Record<number, string>> = Object.freeze({
  1: 'browns, yellows and golds',
  2: 'greens, cream and white',
  3: 'mauve, violet and lilac',
  4: '"electric" blues, greys and half-shades',
  5: 'light shades, light grey and white',
  6: 'shades of blue, from light blue to navy',
  7: 'pale greens, white, yellow, gold and pastel shades',
  8: 'dark grey, dark blue, purple and black',
  // R1: ch. XXVII p. 138 (page image checked 2026-12-03) adds "red purple"; ch. XI p. 66 omits it.
  9: 'reds, rose, crimson, pink and red-purple',
});

/** Phaladeepika ch. II garment descriptions (SR-15). Jupiter has none. Rahu/Ketu omitted (C1-2). */
export const PHALADEEPIKA_GARMENT: Readonly<Record<StylePlanet, string | null>> = Object.freeze({
  Sun: 'red',
  Moon: 'white',
  Mars: 'red',
  Mercury: 'green',
  Jupiter: null,
  Venus: 'variegated (many-coloured)',
  Saturn: 'black',
});

/** Rahu and Ketu: shown as Indian-table links only; Aura shows no garment colour for them (D3; X1). */
export type IndianTablePlanet = IndianPlanet;

/** The engine's own Indian planet table (no copy): the same links the Numerology reading labels. */
export const INDIAN_TABLE_PLANETS: Readonly<Record<number, IndianTablePlanet>> = INDIAN_PLANETARY_ASSOCIATIONS;

/** 3.2 -- vara name -> lord. Names must equal packages/vedic VARA_NAMES (asserted by test). */
export const VARA_LORDS: Readonly<Record<string, { weekday: string; lord: StylePlanet }>> = Object.freeze({
  Ravivara: { weekday: 'Sunday', lord: 'Sun' },
  Somavara: { weekday: 'Monday', lord: 'Moon' },
  Mangalavara: { weekday: 'Tuesday', lord: 'Mars' },
  Budhavara: { weekday: 'Wednesday', lord: 'Mercury' },
  Guruvara: { weekday: 'Thursday', lord: 'Jupiter' },
  Shukravara: { weekday: 'Friday', lord: 'Venus' },
  Shanivara: { weekday: 'Saturday', lord: 'Saturn' },
});

/** Sunday-first order; must equal packages/vedic VARA_NAMES / getVara (asserted by test). */
export const VARA_ORDER: readonly string[] = ['Ravivara', 'Somavara', 'Mangalavara', 'Budhavara', 'Guruvara', 'Shukravara', 'Shanivara'];

/** Civil-midnight weekday (S-D3): the calendar date's own weekday, no sunrise lookup. */
export function varaNameForCivilDate(d: GregorianDate): string {
  return VARA_ORDER[new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay()];
}

export const CIVIL_MIDNIGHT_NOTE =
  'Weekday by calendar date (midnight to midnight). The Panchang vāra traditionally begins at sunrise, so before sunrise it may differ.';

export type StyleOccasion = 'INTERVIEW' | 'BUSINESS_MEETING' | 'WEDDING_GUEST' | 'TRAVEL' | 'EVERYDAY';

interface PracticalEntry {
  notes: string[];
  sourceIds: string[];
}
/** (c) -- general practice only. Indian dress notes: none adequately sourced yet, so none are included. */
export const PRACTICAL_NOTES: Readonly<Record<StyleOccasion, PracticalEntry | null>> = Object.freeze({
  INTERVIEW: {
    notes: [
      'Business professional dress is usual for interviews.',
      'Neutral colours and minimal jewellery are common.',
      "Check how the employer's staff dress; if unsure, dress more formally.",
    ],
    sourceIds: ['SR-29'],
  },
  BUSINESS_MEETING: {
    notes: ['Business casual or business professional dress is usual; follow the organisation’s norm.'],
    sourceIds: ['SR-28'],
  },
  // R6: the dress-code ladder is SR-28; "ask the hosts" is Aura practice.
  WEDDING_GUEST: {
    notes: ['Follow the dress code on the invitation; if none is given, ask the hosts.'],
    sourceIds: ['SR-28', 'AURA_GENERAL'],
  },
  TRAVEL: {
    notes: [
      'Comfortable clothes and footwear for the journey, and layers for changing temperatures, are common choices.',
      'Check the weather and any local dress expectations at your destination.',
    ],
    sourceIds: ['AURA_GENERAL'],
  },
  EVERYDAY: null,
});

export const PRACTICAL_CLOSING_LINE = 'Your own comfort, culture and the event’s expectations come first.';
export const PRACTICAL_HEADING = 'Practical dress notes — general practice, not tradition';
export const NO_PREFERENCE_OVERRIDE_LINE =
  'You mentioned your own preference or dress code; these notes are general and don’t replace it.';
/** R2: used when no practical notes are shown (ordinary day). */
export const PREFERENCE_FIRST_LINE = 'You mentioned your own preference or dress code; it comes first.';
export const EVERYDAY_ABSENT_LINE = 'No practical notes are needed for an ordinary day. Wear what is comfortable and right for your plans.';

export interface StyleTraditionRow {
  id: string;
  sourceIds: string[];
  /** Short label of the tradition this row comes from. */
  tradition: 'CHEIRO' | 'INDIAN_PLANET_TABLE' | 'VARA';
  text: string;
  /** Machine-readable facts for conflict summaries (never rendered on their own). */
  planet?: IndianTablePlanet;
  colourWords: string[];
}

export interface StyleGuidance {
  id: typeof STYLE_IDS.BUNDLE;
  traditions: StyleTraditionRow[];
  conflictSummary: string | null;
  traditionsNote: string;
  basedOn: string;
  notUsed: string;
  civilMidnightNote: string | null;
  practical: { heading: string; notes: string[]; sourceIds: string[]; closingLine: string; preferenceLine: string | null } | { absent: string; preferenceLine: string | null } | null;
  occasionNote: string | null;
}

export interface StyleGuidanceInput {
  /** Birth date for the birth (psychic) number; omit when unknown. */
  birthDate?: GregorianDate;
  /** Today's civil date in the user's zone (needed by the profile builder). */
  today: GregorianDate;
  /** Target date's vara name from getVara(civil weekday); omit when no single date is known. */
  varaName?: string;
  /** Label for the target date, e.g. "Thursday 3 December". */
  targetLabel?: string;
  occasion?: StyleOccasion;
  /** True when the user stated their own preference or dress code in this request. Never stored. */
  statedPreference?: boolean;
}

/** "the Sun", "the Moon", but "Mars", "Venus". */
function withArticle(p: StylePlanet): string {
  return p === 'Sun' || p === 'Moon' ? `the ${p}` : p;
}
function possessive(p: StylePlanet): string {
  return `${withArticle(p)}'s`;
}

const COLOUR_VOCAB = ['red', 'white', 'black', 'green', 'blue', 'yellow', 'gold', 'grey', 'purple', 'pink', 'violet', 'cream', 'variegated'];
function colourWordsOf(text: string): string[] {
  return COLOUR_VOCAB.filter((w) => new RegExp(`\\b${w}s?\\b`, 'i').test(text));
}

const OCCASION_LABELS: Record<StyleOccasion, string> = {
  INTERVIEW: 'interview',
  BUSINESS_MEETING: 'business meeting',
  WEDDING_GUEST: 'wedding',
  TRAVEL: 'trip',
  EVERYDAY: 'day',
};

/** Builds the three-layer result. Pure; never stores anything. */
export function buildStyleGuidance(input: StyleGuidanceInput): StyleGuidance {
  const rows: StyleTraditionRow[] = [];
  const used: string[] = [];

  if (input.varaName && VARA_LORDS[input.varaName]) {
    const { weekday, lord } = VARA_LORDS[input.varaName];
    const garment = PHALADEEPIKA_GARMENT[lord];
    rows.push({
      id: STYLE_IDS.VARA_LORD_GARMENT,
      sourceIds: ['GEN-VARA', 'SR-15'],
      tradition: 'VARA',
      planet: lord,
      text: garment
        ? `${weekday} is ${input.varaName}, named for ${withArticle(lord)}; the Phaladeepika describes ${possessive(lord)} garment as ${garment}.`
        : `${weekday} is ${input.varaName}, named for ${withArticle(lord)}. The Phaladeepika gives no garment colour for ${withArticle(lord)}.`,
      colourWords: garment ? colourWordsOf(garment) : [],
    });
    used.push(input.targetLabel ?? weekday);
  }

  let birthNumber: number | undefined;
  if (input.birthDate) {
    // Only indian.psychic is read; names are never passed (S-D8).
    const profile = buildNumerologyProfile({ birthDate: input.birthDate, today: input.today });
    if (profile.indian.psychic.status === 'OK') {
      birthNumber = profile.indian.psychic.result.reducedValue;
      const cheiro = CHEIRO_PRINCIPAL_COLOURS[birthNumber];
      rows.push({
        id: STYLE_IDS.CHEIRO_PRINCIPAL_COLOUR,
        sourceIds: ['SR-13'],
        tradition: 'CHEIRO',
        text: `In Cheiro's tradition (Book of Numbers, 1926), birth number ${birthNumber} is associated with ${cheiro}.`,
        colourWords: colourWordsOf(cheiro),
      });
      const planet = INDIAN_TABLE_PLANETS[birthNumber];
      if (planet === 'Rahu' || planet === 'Ketu') {
        // D3 option B: the link is shown (as in the Numerology reading); the gap is explicit.
        rows.push({
          id: STYLE_IDS.INDIAN_TABLE_GARMENT,
          sourceIds: ['NUM-SR-06'],
          tradition: 'INDIAN_PLANET_TABLE',
          planet,
          text: `In the Indian planet table, ${birthNumber} is linked with ${planet}. Aura doesn’t show a garment colour for ${planet}.`,
          colourWords: [],
        });
      } else if (planet) {
        const garment = PHALADEEPIKA_GARMENT[planet];
        rows.push({
          id: STYLE_IDS.INDIAN_TABLE_GARMENT,
          sourceIds: ['NUM-SR-06', 'SR-15'],
          tradition: 'INDIAN_PLANET_TABLE',
          planet,
          text: garment
            ? `In the Indian planet table, ${birthNumber} is linked with ${planet}; the Phaladeepika describes ${planet}'s garment as ${garment}.`
            : `In the Indian planet table, ${birthNumber} is linked with ${planet}; the Phaladeepika gives no garment colour for ${planet}.`,
          colourWords: garment ? colourWordsOf(garment) : [],
        });
      }
      used.unshift(`your birth date (birth number ${birthNumber})`);
    }
  }

  // Only known occasions are used: values can arrive from an echoed client
  // context, so anything else (e.g. "constructor") is ignored (verification 53010 minor 1).
  const occasion = input.occasion && Object.prototype.hasOwnProperty.call(OCCASION_LABELS, input.occasion) ? input.occasion : undefined;
  if (occasion && occasion !== 'EVERYDAY') used.push(`"${OCCASION_LABELS[occasion]}"`);

  let practical: StyleGuidance['practical'] = null;
  if (occasion) {
    const entry = PRACTICAL_NOTES[occasion];
    practical = entry
      ? {
          heading: PRACTICAL_HEADING,
          notes: entry.notes,
          sourceIds: entry.sourceIds,
          closingLine: PRACTICAL_CLOSING_LINE,
          preferenceLine: input.statedPreference ? NO_PREFERENCE_OVERRIDE_LINE : null,
        }
      : { absent: EVERYDAY_ABSENT_LINE, preferenceLine: input.statedPreference ? PREFERENCE_FIRST_LINE : null };
  }

  return {
    id: STYLE_IDS.BUNDLE,
    traditions: rows,
    conflictSummary: summariseConflicts(rows),
    traditionsNote: 'Traditions link colours to days and birth numbers in different ways. Aura doesn’t choose between them.',
    basedOn: used.length ? `Based on ${used.join(', ')}.` : 'Nothing personal was used.',
    notUsed: 'Not used: destiny number, name number, today’s personal number.',
    civilMidnightNote: input.varaName ? CIVIL_MIDNIGHT_NOTE : null,
    practical,
    occasionNote: occasion && occasion !== 'EVERYDAY' ? `No tradition here links colour to how the ${OCCASION_LABELS[occasion]} goes.` : null,
  };
}

/**
 * Fixed templates only: states agreement, difference or missing information,
 * never which tradition is right (R7). Rows are counted as "rows", not
 * "traditions", because two rows can come from one text (the Phaladeepika).
 * Every statement is about exactly the rows it names:
 *  - same planet:        "Two rows here come from the same planet, Venus."
 *                        (+ " One row gives no colour." / " Two rows give no colour.")
 *  - matching:           "More than one row here mentions red." (+ "; one gives no colour.")
 *  - different, all rows: "These rows name different colours."
 *  - different, not all: "Two rows name different colours; one gives no colour."
 *  - only one colour:    "Only one row here names a colour."
 *  - none:               "None of these rows names a colour."
 */
export function summariseConflicts(rows: StyleTraditionRow[]): string | null {
  if (rows.length < 2) return null;
  const withColour = rows.filter((r) => r.colourWords.length > 0);
  const missing = rows.length - withColour.length;
  const missingTail = missing === 1 ? 'one gives no colour' : `${missing === 2 ? 'two' : 'three'} give no colour`;
  const planets = rows.map((r) => r.planet).filter((p): p is IndianTablePlanet => Boolean(p));
  const dupPlanet = planets.find((p, i) => planets.indexOf(p) !== i);
  if (dupPlanet) {
    const head = `Two rows here come from the same planet, ${dupPlanet}.`;
    return missing === 0 ? head : `${head} ${missing === 1 ? 'One row gives' : `${missing === 2 ? 'Two' : 'Three'} rows give`} no colour.`;
  }
  if (withColour.length === 0) return 'None of these rows names a colour.';
  if (withColour.length === 1) return 'Only one row here names a colour.';
  const counts = new Map<string, number>();
  for (const r of withColour) for (const w of new Set(r.colourWords)) counts.set(w, (counts.get(w) ?? 0) + 1);
  const shared = [...counts.entries()].filter(([, n]) => n > 1).map(([w]) => w);
  if (shared.length) return missing === 0 ? `More than one row here mentions ${shared[0]}.` : `More than one row here mentions ${shared[0]}; ${missingTail}.`;
  if (missing === 0) return 'These rows name different colours.';
  return `${withColour.length === 2 ? 'Two' : 'Three'} rows name different colours; ${missingTail}.`;
}

/** Home line (A3 only). Null when there is nothing sourced to say (e.g. Thursday) or no valid vara. */
export function buildDailyStyleLine(varaName: string | undefined): { text: string; id: string; sourceIds: string[] } | null {
  if (!varaName || !VARA_LORDS[varaName]) return null;
  const { weekday, lord } = VARA_LORDS[varaName];
  const garment = PHALADEEPIKA_GARMENT[lord];
  if (!garment) return null;
  return {
    id: STYLE_IDS.VARA_LORD_GARMENT,
    sourceIds: ['GEN-VARA', 'SR-15'],
    // Compact form for Home (<= 110 characters): the parenthetical gloss is left to the Explore panel.
    text: `${weekday} is ${varaName}, named for ${withArticle(lord)}; the Phaladeepika gives ${withArticle(lord)} a ${garment.replace(/ \(.*\)$/, '')} garment.`,
  };
}

/** E1 -- education only, never personalised, never in the same card as practical jewellery notes. */
/** R3: the practitioner caveat is attributed to practitioners (SR-18 read; SR-19 snippets), not stated as fact. */
export const GEMSTONE_CAVEAT =
  'Some Jyotiṣa practitioners recommend considering the full birth chart before choosing a gemstone. Aura does not recommend personalised gemstones.';

export const GEMSTONE_EDUCATION = {
  id: STYLE_IDS.EDU_GEMSTONE,
  sourceIds: ['SR-13', 'SR-15', 'SR-18', 'SR-19'],
  paragraphs: [
    'Traditions associate stones with numbers and planets in different ways. Cheiro lists stones for each birth number, and the Phaladeepika lists a gem among the things each planet signifies.',
    GEMSTONE_CAVEAT,
  ],
} as const;

/** R4: Explore explains how traditions differ on stones; it lists no stones. */
export const GEMSTONE_QUESTION_REPLY = `${GEMSTONE_CAVEAT} Explore → Numerology explains how traditions differ on stones.`;

/** Same launch-gate shape as isNumerologyAvailable / isPalmistryAvailable. */
export function isStyleGuidanceAvailable(status: string = STYLE_REVIEW.status, nodeEnv: string | undefined = process.env.NODE_ENV): boolean {
  return status === 'APPROVED' || nodeEnv !== 'production';
}
