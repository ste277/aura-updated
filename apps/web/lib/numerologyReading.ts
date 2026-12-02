/**
 * AURA-NUM-03-I2 -- the personal reading model (pure, no React).
 *
 * Turns an I1 NumerologyProfile (NUM-02 engine output, unchanged) plus an
 * interpretation catalog into what the reading shows. It never calculates a
 * number, never combines traditions, never scores, and never writes text of
 * its own about what a number means: every description comes from a catalog
 * entry, or the position is marked unavailable.
 */
import {
  getInterpretation,
  isPublishable,
  meaningFingerprint,
  type InterpretationCatalog,
  type InterpretationEntry,
  type NumerologyProfile,
  type ProfileSection,
  type ReadingMethodId,
} from '../../../packages/numerology/src';

export type ReadingPositionKey = 'BIRTH' | 'DESTINY' | 'NAME' | 'LIFE_PATH' | 'EXPRESSION' | 'VOWEL' | 'CONSONANT';

export const POSITION_LABELS: Record<ReadingPositionKey, string> = {
  BIRTH: 'Birth Number',
  DESTINY: 'Destiny Number',
  NAME: 'Name Number',
  LIFE_PATH: 'Life Path',
  EXPRESSION: 'Expression Number',
  VOWEL: 'Vowel Number (Soul Urge)',
  CONSONANT: 'Consonant Number (Personality)',
};

/** What each number is calculated from. Calculation facts only, no meaning. */
export const POSITION_BASIS: Record<ReadingPositionKey, string> = {
  BIRTH: 'Day of birth',
  DESTINY: 'Full birth date',
  NAME: 'Name, Chaldean letter values',
  LIFE_PATH: 'Full birth date',
  EXPRESSION: 'Full name, Pythagorean letter values',
  VOWEL: 'Vowels of the name',
  CONSONANT: 'Consonants of the name',
};

const POSITION_METHOD: Record<ReadingPositionKey, ReadingMethodId> = {
  BIRTH: 'NUM_INDIAN_PSYCHIC_V1',
  DESTINY: 'NUM_INDIAN_DESTINY_V1',
  NAME: 'NUM_INDIAN_NAME_CHALDEAN_DIRECT_V1',
  LIFE_PATH: 'NUM_PYTHAGOREAN_LIFE_PATH_V1',
  EXPRESSION: 'NUM_PYTHAGOREAN_EXPRESSION_V1',
  VOWEL: 'NUM_PYTHAGOREAN_VOWEL_V1',
  CONSONANT: 'NUM_PYTHAGOREAN_CONSONANT_V1',
};

export interface ReadingPosition {
  key: ReadingPositionKey;
  label: string;
  tradition: 'INDIAN' | 'MODERN_PYTHAGOREAN';
  /** The engine's reduced value, shown exactly as calculated. */
  value: number;
  /** The engine method that produced the value (trace / data attributes). */
  engineMethodId: string;
  entry: InterpretationEntry | null;
  /**
   * False when no description exists or is planned for this value (e.g. a
   * Consonant total of 0 for an all-vowel name). Such positions never count
   * as "still being reviewed".
   */
  describable: boolean;
}

/** Pythagorean positions that share one meaning are shown together, once. */
export interface MeaningGroup {
  value: number;
  positions: ReadingPosition[];
  entry: InterpretationEntry | null;
}

export interface ReflectionPrompt {
  text: string;
  from: ReadingPositionKey;
}

export type ReadingAvailability = 'NONE' | 'PARTIAL' | 'FULL';

export interface ReadingModel {
  contentVersion: string;
  indian: ReadingPosition[];
  pythagorean: ReadingPosition[];
  pythagoreanGroups: MeaningGroup[];
  /** True when the Name Number shows the same traditional description as the Birth Number. */
  nameSharesBirthMeaning: boolean;
  overview: ReadingPosition[];
  reflections: ReflectionPrompt[];
  availability: ReadingAvailability;
  sourceIds: string[];
  nameIndex: number | null;
}

type AnyReduced = { reducedValue: number; methodId: string };

function okValue(s: ProfileSection<AnyReduced>): AnyReduced | null {
  return s.status === 'OK' ? s.result : null;
}

function position(key: ReadingPositionKey, r: AnyReduced | null, catalog: InterpretationCatalog): ReadingPosition | null {
  if (!r) return null;
  // The Chaldean component aggregation always reaches the same final digit as the direct one (G3),
  // and the content is keyed by the default (direct) method.
  const method = POSITION_METHOD[key];
  const describable = (r.reducedValue >= 1 && r.reducedValue <= 9) || (key === 'VOWEL' && r.reducedValue === 0);
  const found = describable ? getInterpretation(catalog, method, r.reducedValue) : null;
  // Defence in depth (53018): outside a PREVIEW catalog, an entry is shown only if it passes every gate here too.
  const entry = found && (catalog.mode === 'PREVIEW' || isPublishable(found)) ? found : null;
  return {
    key,
    label: POSITION_LABELS[key],
    tradition: key === 'BIRTH' || key === 'DESTINY' || key === 'NAME' ? 'INDIAN' : 'MODERN_PYTHAGOREAN',
    value: r.reducedValue,
    engineMethodId: r.methodId,
    entry,
    describable,
  };
}

/** Index of the first name whose numbers calculated, or null. */
export function firstUsableNameIndex(profile: NumerologyProfile): number | null {
  const i = profile.names.findIndex((n) => n.indianName.status === 'OK' || n.pythagoreanExpression.status === 'OK');
  return i >= 0 ? i : null;
}

export function usableNameIndexes(profile: NumerologyProfile): number[] {
  return profile.names.map((n, i) => (n.indianName.status === 'OK' || n.pythagoreanExpression.status === 'OK' ? i : -1)).filter((i) => i >= 0);
}

export function buildReadingModel(profile: NumerologyProfile, catalog: InterpretationCatalog, requestedNameIndex?: number | null): ReadingModel {
  const usable = usableNameIndexes(profile);
  const nameIndex = requestedNameIndex != null && usable.includes(requestedNameIndex) ? requestedNameIndex : usable[0] ?? null;
  const nm = nameIndex != null ? profile.names[nameIndex] : null;

  const indian = [
    position('BIRTH', okValue(profile.indian.psychic), catalog),
    position('DESTINY', okValue(profile.indian.destiny), catalog),
    position('NAME', nm && nm.indianName.status === 'OK' ? nm.indianName.result.selected : null, catalog),
  ].filter((p): p is ReadingPosition => p !== null);

  const pythagorean = [
    position('LIFE_PATH', okValue(profile.pythagorean.lifePath), catalog),
    position('EXPRESSION', nm ? okValue(nm.pythagoreanExpression) : null, catalog),
    position('VOWEL', nm ? okValue(nm.pythagoreanVowel) : null, catalog),
    position('CONSONANT', nm ? okValue(nm.pythagoreanConsonant) : null, catalog),
  ].filter((p): p is ReadingPosition => p !== null);

  // De-duplicate Pythagorean meanings: positions whose entries share a fingerprint form one group.
  const groups: MeaningGroup[] = [];
  for (const p of pythagorean) {
    const fp = p.entry ? meaningFingerprint(p.entry) : null;
    const g = fp ? groups.find((x) => x.entry && meaningFingerprint(x.entry) === fp) : undefined;
    if (g) g.positions.push(p);
    else groups.push({ value: p.value, positions: [p], entry: p.entry });
  }

  const birth = indian.find((p) => p.key === 'BIRTH');
  const name = indian.find((p) => p.key === 'NAME');
  const nameSharesBirthMeaning = !!(birth?.entry && name?.entry && meaningFingerprint(birth.entry) === meaningFingerprint(name.entry));

  const overviewKeys: ReadingPositionKey[] = ['BIRTH', 'DESTINY', 'NAME', 'LIFE_PATH', 'EXPRESSION'];
  const all = [...indian, ...pythagorean];
  const overview = overviewKeys.map((k) => all.find((p) => p.key === k)).filter((p): p is ReadingPosition => !!p);

  // Up to three reflection prompts, taken verbatim from approved "challenges" of Birth, Destiny and Life Path.
  const reflections: ReflectionPrompt[] = [];
  for (const k of ['BIRTH', 'DESTINY', 'LIFE_PATH'] as ReadingPositionKey[]) {
    const p = all.find((x) => x.key === k);
    const next = p?.entry?.challenges.find((c) => !reflections.some((r) => r.text === c));
    if (p && next) reflections.push({ text: next, from: k });
  }

  const expected = all.filter((p) => p.describable);
  const withEntry = expected.filter((p) => p.entry).length;
  const availability: ReadingAvailability = withEntry === 0 ? 'NONE' : withEntry === expected.length ? 'FULL' : 'PARTIAL';
  const sourceIds = Array.from(new Set(all.flatMap((p) => p.entry?.sourceIds ?? []))).sort();

  return { contentVersion: catalog.version, indian, pythagorean, pythagoreanGroups: groups, nameSharesBirthMeaning, overview, reflections, availability, sourceIds, nameIndex };
}

/** Bibliographic labels for the Sources section. Author names appear only here (R4). */
export const SOURCE_LABELS: Record<string, string> = {
  'NUM-SR-01': 'Cheiro, Cheiro’s Book of Numbers (1926)',
  'NUM-SR-04': 'L. Dow Balliett, The Philosophy of Numbers (1908)',
  'NUM-SR-06': 'Harish Johari, Numerology: With Tantra, Ayurveda, and Astrology (1990)',
  'NUM-SR-12': 'Aura numerology engine documentation (methods and letter tables)',
  'NUM-SR-22': 'Ariel Yvon Taylor, Numerology Made Plain (1926)',
  'NUM-SR-23': 'Gopesh Kumar Ojha, Aṅk-vidyā (c. 1955)',
  'NUM-SR-24': 'Early 20th-century numerology texts (Walton 1914; Cheasley 1916; Householder 1921)',
  SYNTHETIC: 'Synthetic sample content for layout testing',
};
