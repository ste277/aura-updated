/**
 * AURA-NUM-03-I2 -- FIXED PRODUCT COPY for the numerology reading (owner decision 53019).
 *
 * Two kinds of text appear in the reading, and they are kept strictly apart:
 *
 *  1. Gated interpretation content -- what a number traditionally means
 *     (summaries, themes, strengths, reflections, planet labels). It comes
 *     ONLY from the interpretation catalog and is shown only when an entry
 *     passes all five publication checks (packages/numerology/src/
 *     interpretations/gates.ts). It is never written here.
 *
 *  2. Fixed product copy -- this file. Aura-authored, owner-approved text
 *     that explains how the reading works: section framing, calculation
 *     methods, availability states and general limitations. It is always
 *     available, including when no interpretation has been approved.
 *
 * Rules for this file (enforced by test/num03I2ReadingJsdom.test.ts, D-checks):
 *  - Independently authored; never copied or paraphrased from the draft
 *    interpretation library (R5/R8/R9), including its disclosure entries.
 *  - Neutral and non-deterministic: no predictions, guarantees, verdicts,
 *    scores, remedies or luck.
 *  - Never describes what any particular number means. The only digits that
 *    appear are calculation facts (a total of 0; the Indian table's 4 and 7
 *    planet assignments in the methodology note).
 *  - No author names (R4): attribution to authors appears only in the
 *    Sources list, built from the sources of approved entries.
 *  - The component renders no other prose; adding a sentence means adding it
 *    here, where the tests check it.
 */
export const NUMEROLOGY_FIXED_COPY = Object.freeze({
  // Availability states
  unavailable: 'A description for this number isn’t available yet. It will appear here once it has been reviewed.',
  zeroTotal: 'A total of 0 has no interpretation in the numerology methods currently supported by Aura.',
  pendingAll: 'Descriptions of these numbers are still being reviewed, so this isn’t a full reading yet. Your numbers and how each was calculated are shown below.',
  pendingSome: 'Some descriptions are still being reviewed and aren’t shown yet.',

  // Section framing (calculation facts only)
  nameSwitchLabel: 'Name-based numbers use:',
  indianIntro:
    'Three numbers, each read on its own: the Birth Number from the day you were born, the Destiny Number from your full birth date, and the Name Number from a name, using the Chaldean letter values.',
  pythagoreanIntro: 'A separate, modern Western method with its own letter values. When several of your numbers share a meaning, it is shown once.',
  sharedWithBirth: (value: number) => `The tradition gives this the same description as your Birth Number ${value}, shown above, so it isn’t repeated here.`,
  compareCaption: 'Traditions calculate differently and can give different numbers. Aura shows each on its own terms and doesn’t combine them.',
  planetsNote:
    'Indian cards name a planet from the Indian numerology planet table, which links 4 with Rahu and 7 with Ketu. Western numerology links 4 and 7 with Uranus and Neptune instead. Aura keeps the two systems apart and doesn’t treat either as the basis of a description.',

  // Sources and limits (always shown)
  limits:
    'Aura shows how each tradition works out your numbers and, once reviewed, how that tradition has described them. These descriptions are cultural ideas to think about, not scientific findings or forecasts. They shouldn’t guide choices about your health, finances, relationships or legal matters.',
  names: 'Each name you enter is worked out separately. Your birth name, the name you use day to day, or any other spelling can lead to different numbers, and Aura treats none of them as the right one.',
  methodsHeading: 'How these numbers are calculated',
  methods: [
    'Birth, Destiny and Name Numbers follow Indian practice; Name Numbers use the Chaldean letter values.',
    'Life Path, Expression, Vowel and Consonant Numbers follow the modern Pythagorean method and its own letter values.',
    'Each total is added up digit by digit until one digit remains. The two traditions are never combined into one number.',
  ],
  sourcesHeading: 'Sources for these descriptions',
});

export type NumerologyFixedCopy = typeof NUMEROLOGY_FIXED_COPY;

/** Every fixed sentence as plain text (for tests and audits). */
export function fixedCopyStrings(): string[] {
  const c = NUMEROLOGY_FIXED_COPY;
  return [
    c.unavailable,
    c.zeroTotal,
    c.pendingAll,
    c.pendingSome,
    c.nameSwitchLabel,
    c.indianIntro,
    c.pythagoreanIntro,
    c.sharedWithBirth(0),
    c.compareCaption,
    c.planetsNote,
    c.limits,
    c.names,
    c.methodsHeading,
    ...c.methods,
    c.sourcesHeading,
  ];
}
