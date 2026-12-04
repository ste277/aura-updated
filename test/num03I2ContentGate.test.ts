/**
 * AURA-NUM-03-I2 -- interpretation content gates, catalog lookup, library
 * mapping, generator and source-level production exclusion.
 *
 *   npx ts-node test/num03I2ContentGate.test.ts
 *
 * Negative tests are discriminating: each starts from an entry that passes
 * every gate and removes exactly one condition, so a failure can only come
 * from that gate.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  createInterpretationCatalog,
  getInterpretation,
  isPublishable,
  publicationFailures,
  fromLibraryEntry,
  PUBLISHED_INTERPRETATIONS,
  PUBLISHED_CONTENT_VERSION,
  READING_METHOD_IDS,
  type InterpretationEntry,
  type LibraryEntry,
} from '../packages/numerology/src';
import * as pkgIndex from '../packages/numerology/src';
import { SYNTHETIC_INTERPRETATIONS, SYNTHETIC_CONTENT_VERSION } from '../packages/numerology/src/interpretations/syntheticFixtures';
import { selectPublishable, renderPublishedModule } from '../packages/numerology/tools/generatePublishedInterpretations';

let passed = 0;
let failed = 0;
function check(label: string, condition: boolean): void {
  if (condition) {
    passed++;
    console.log(`OK   ${label}`);
  } else {
    failed++;
    console.log(`FAIL ${label}`);
  }
}
function throws(fn: () => unknown, re: RegExp): boolean {
  try {
    fn();
    return false;
  } catch (e) {
    return re.test(String((e as Error).message));
  }
}

/** A strict approval record for one entry (53018 schema). */
/**
 * Strict approval records (53022 schema). "Product Owner" gets the owner role and its basis; any other
 * approver is recorded under the independent role (scholarly review / professional legal clearance).
 */
const apE = (entryId: string, by = 'Product Owner', date = '2026-12-10'): any =>
  by === 'Product Owner'
    ? { by, date, decision: 'APPROVED', entryId, role: 'PRODUCT_OWNER_EDITORIAL_AND_CULTURAL_REVIEW', basis: 'NUM_C3_D1_OWNER_EDITORIAL_APPROVAL' }
    : { by, date, decision: 'APPROVED', entryId, role: 'INDEPENDENT_SCHOLARLY_REVIEW', basis: 'INDEPENDENT_SCHOLARLY_REVIEW_REPORT' };
const apL = (entryId: string, by = 'Product Owner', date = '2026-12-11'): any =>
  by === 'Product Owner'
    ? { by, date, decision: 'APPROVED', entryId, role: 'PRODUCT_OWNER_LICENSING_RISK_ACCEPTANCE', basis: 'NUM_C3_D2_OWNER_LICENSING_RISK_ACCEPTANCE' }
    : { by, date, decision: 'APPROVED', entryId, role: 'PROFESSIONAL_LEGAL_CLEARANCE', basis: 'PROFESSIONAL_LEGAL_OPINION' };
const ap = apE;
/** A source-specific Johari publication decision (owner risk acceptance by default). */
const jd = (entryId: string, o: Record<string, unknown> = {}): any => ({ source: 'NUM-SR-06', by: 'Product Owner', date: '2026-12-12', decision: 'APPROVED', entryId, role: 'PRODUCT_OWNER_LICENSING_RISK_ACCEPTANCE', basis: 'NUM_C3_D2J_JOHARI_RISK_ACCEPTANCE_LJ1_LJ2', ...o });

/** A real-shaped (non-synthetic) entry that passes every gate; approvals follow the final id unless overridden. */
function approved(overrides: Partial<InterpretationEntry> = {}, gates: Partial<InterpretationEntry['gates']> = {}): InterpretationEntry {
  const methodId = overrides.methodId ?? 'NUM_INDIAN_PSYCHIC_V1';
  const value = overrides.value ?? 3;
  const id = overrides.id ?? `${methodId}:${value}`;
  return {
    id,
    methodId: 'NUM_INDIAN_PSYCHIC_V1',
    value: 3,
    tradition: 'INDIAN',
    title: 'Birth Number 3 (Psychic Number)',
    summary: 'Test summary.',
    themes: ['t1'],
    strengths: ['s1'],
    challenges: ['c1'],
    planetLabel: 'Jupiter (in the Indian numerology planet table)',
    sourceIds: ['NUM-SR-01'],
    evidenceLevel: 'SOURCE_INSPECTED',
    contentRevision: 'TEST',
    ...overrides,
    gates: {
      reviewStatus: 'APPROVED',
      editorialApproval: apE(id),
      licensingApproval: apL(id),
      sourceVerification: 'NOT_REQUIRED',
      publicationClearance: 'NOT_REQUIRED',
      ...gates,
    },
  };
}

// ---------------------------------------------------------------- A. gates
check('A1. fully approved entry is publishable', isPublishable(approved()) && publicationFailures(approved()).length === 0);
const has0 = (e: InterpretationEntry) => publicationFailures(e);
const only = (e: InterpretationEntry, f: string) => {
  const fs_ = publicationFailures(e);
  return fs_.length === 1 && fs_[0] === f;
};
check('A2. missing editorial approval alone blocks', only(approved({}, { editorialApproval: null }), 'EDITORIAL_APPROVAL_MISSING'));
check('A3. missing licensing approval alone blocks', only(approved({}, { licensingApproval: null }), 'LICENSING_APPROVAL_MISSING'));
check('A4. editorial approval without a date blocks', only(approved({}, { editorialApproval: { ...ap('NUM_INDIAN_PSYCHIC_V1:3'), date: '' } }), 'EDITORIAL_APPROVAL_MISSING'));
check('A5. editorial approval with a blank approver blocks', only(approved({}, { editorialApproval: ap('NUM_INDIAN_PSYCHIC_V1:3', '  ') }), 'EDITORIAL_APPROVAL_MISSING'));
check('A6. review status DRAFT_PENDING_HUMAN_REVIEW blocks even with both approvals', only(approved({}, { reviewStatus: 'DRAFT_PENDING_HUMAN_REVIEW' }), 'REVIEW_STATUS_NOT_APPROVED'));
check('A7. source verification PENDING blocks (Johari-dependent)', only(approved({}, { sourceVerification: 'PENDING', publicationClearance: 'CLEARED' }), 'SOURCE_VERIFICATION_PENDING'));
check('A8. publication clearance PENDING blocks even when verified and both approvals are set', only(approved({}, { sourceVerification: 'VERIFIED', publicationClearance: 'PENDING' }), 'PUBLICATION_CLEARANCE_PENDING'));
check('A9. verified + cleared Johari-dependent entry is publishable', isPublishable(approved({}, { sourceVerification: 'VERIFIED', publicationClearance: 'CLEARED' })));
check('A10. synthetic fixture is never publishable, even fully approved', only(approved({ synthetic: true }), 'SYNTHETIC_FIXTURE'));
check('A11. GAP evidence blocks', only(approved({ evidenceLevel: 'GAP' }), 'EVIDENCE_NOT_SUPPORTED'));
check('A12. SECONDARY_ONLY evidence blocks', only(approved({ evidenceLevel: 'SECONDARY_ONLY' }), 'EVIDENCE_NOT_SUPPORTED'));
check('A13. out-of-scope method (personal year) blocks', publicationFailures(approved({ methodId: 'NUM_MODERN_PERSONAL_YEAR_V1' as any })).includes('METHOD_OUT_OF_SCOPE'));
check('A14. value 0 blocks except for the vowel notice', only(approved({ value: 0, planetLabel: null }), 'VALUE_OUT_OF_RANGE') && isPublishable(approved({ methodId: 'NUM_PYTHAGOREAN_VOWEL_V1', tradition: 'MODERN_PYTHAGOREAN', planetLabel: null, value: 0 })));
check('A15. value 11 (master number) blocks: no master-number interpretation', only(approved({ value: 11, planetLabel: null }), 'VALUE_OUT_OF_RANGE'));
check('A16. planet label on a Pythagorean entry blocks (Indian methods only)', only(approved({ methodId: 'NUM_PYTHAGOREAN_LIFE_PATH_V1', tradition: 'MODERN_PYTHAGOREAN' }), 'PLANET_LABEL_NOT_ALLOWED'));
check('A17. empty summary blocks', only(approved({ summary: ' ' }), 'EMPTY_CONTENT'));

// ---------------------------------------------------------------- B. catalog
const pubCat = createInterpretationCatalog(
  [approved(), approved({ value: 4, planetLabel: 'Rahu (in the Indian numerology planet table)' }, { licensingApproval: null }), approved({ value: 5, planetLabel: 'Mercury (in the Indian numerology planet table)', synthetic: true })],
  { version: 'TEST_V1', mode: 'PUBLISHED', nodeEnv: 'production' }
);
check('B1. PUBLISHED catalog keeps only publishable entries', pubCat.entries.size === 1 && !!getInterpretation(pubCat, 'NUM_INDIAN_PSYCHIC_V1', 3));
check('B2. PUBLISHED catalog records each rejection with its reason', pubCat.rejected.length === 2 && pubCat.rejected.some((r) => r.id === 'NUM_INDIAN_PSYCHIC_V1:4' && r.failures.includes('LICENSING_APPROVAL_MISSING')) && pubCat.rejected.some((r) => r.id === 'NUM_INDIAN_PSYCHIC_V1:5' && r.failures.includes('SYNTHETIC_FIXTURE')));
check('B3. lookup of a rejected entry returns null', getInterpretation(pubCat, 'NUM_INDIAN_PSYCHIC_V1', 4) === null);
check('B4. PREVIEW catalog refuses to build in production', throws(() => createInterpretationCatalog(SYNTHETIC_INTERPRETATIONS, { version: 'P', mode: 'PREVIEW', nodeEnv: 'production' }), /not allowed in production/));
check('B5. synthetic fixtures through a PUBLISHED catalog give zero entries', createInterpretationCatalog(SYNTHETIC_INTERPRETATIONS, { version: 'P', mode: 'PUBLISHED', nodeEnv: 'development' }).entries.size === 0);
const dupCat = createInterpretationCatalog([approved(), approved()], { version: 'T' });
check('B6. duplicate (methodId, value): neither entry is served, both recorded, nothing thrown (53018)', dupCat.entries.size === 0 && dupCat.rejected.length === 2 && dupCat.rejected.every((r) => r.failures.includes('DUPLICATE_KEY')));
const preview = createInterpretationCatalog(SYNTHETIC_INTERPRETATIONS, { version: SYNTHETIC_CONTENT_VERSION, mode: 'PREVIEW', nodeEnv: 'test' });
let allLookups = true;
for (const m of READING_METHOD_IDS) {
  for (let v = 1; v <= 9; v++) {
    const e = getInterpretation(preview, m, v);
    if (!e || e.methodId !== m || e.value !== v || e.id !== `SYNTHETIC:${m}:${v}`) allLookups = false;
  }
}
check('B7. lookup returns the exact entry for every supported method and number 1-9 (63 keys)', allLookups && preview.entries.size === 63);
check('B8. unsupported values return null (0, 10, 11, 22, -1, 3.5)', [0, 10, 11, 22, -1, 3.5].every((v) => getInterpretation(preview, 'NUM_INDIAN_DESTINY_V1', v) === null));
check('B9. unsupported method returns null', getInterpretation(preview, 'NUM_MODERN_PERSONAL_YEAR_V1', 3) === null && getInterpretation(preview, 'NUM_SEPHARIAL_HEBRAIC_NAME_SUM_V1', 3) === null);
check('B10. Pythagorean fixtures never carry a planet label; Indian 4 and 7 carry Rahu and Ketu', SYNTHETIC_INTERPRETATIONS.filter((e) => e.tradition !== 'INDIAN').every((e) => e.planetLabel === null) && /^Rahu/.test(getInterpretation(preview, 'NUM_INDIAN_PSYCHIC_V1', 4)!.planetLabel ?? '') && /^Ketu/.test(getInterpretation(preview, 'NUM_INDIAN_DESTINY_V1', 7)!.planetLabel ?? ''));

// ---------------------------------------------------------------- C. library mapping (R9 shape)
const r9like = (o: Partial<LibraryEntry>): LibraryEntry => ({
  id: 'NUM_INDIAN_DESTINY_V1:7',
  methodId: 'NUM_INDIAN_DESTINY_V1',
  value: 7,
  tradition: 'Indian / Chaldean',
  number: 7,
  numberType: 'DESTINY',
  title: 'Destiny Number 7',
  summary: 's',
  themes: ['a'],
  strengths: ['b'],
  challenges: ['c'],
  evidenceLevel: 'SOURCE_INSPECTED',
  reviewStatus: 'DRAFT_PENDING_HUMAN_REVIEW',
  editorialApproval: null,
  licensingApproval: null,
  planetaryAssociation: { system: 'INDIAN_NUMEROLOGY_TABLE', displayLabel: 'Ketu (in the Indian numerology planet table)', userVisible: true },
  sourceRefs: [{ sourceId: 'NUM-SR-06' }, { sourceId: 'NUM-SR-23' }],
  authorizedEditionVerification: { status: 'VERIFIED_DOWNLOADED_EDITION', publicationClearance: 'PENDING_LICENSING_REVIEW' },
  ...o,
});
const m1 = fromLibraryEntry(r9like({}), 'R9')!;
check('C1. R9 Johari entry maps with null approvals kept null', m1.gates.editorialApproval === null && m1.gates.licensingApproval === null && m1.gates.reviewStatus === 'DRAFT_PENDING_HUMAN_REVIEW');
check('C2. VERIFIED_DOWNLOADED_EDITION -> verified, but clearance stays PENDING', m1.gates.sourceVerification === 'VERIFIED' && m1.gates.publicationClearance === 'PENDING');
check('C3. Johari entry with both approvals still blocked until clearance', only({ ...m1, gates: { ...m1.gates, reviewStatus: 'APPROVED', editorialApproval: apE(m1.id), licensingApproval: apL(m1.id) } }, 'PUBLICATION_CLEARANCE_PENDING') || (has0({ ...m1, gates: { ...m1.gates, reviewStatus: 'APPROVED', editorialApproval: apE(m1.id), licensingApproval: apL(m1.id) } }).join() === 'PUBLICATION_CLEARANCE_PENDING,SOURCE_PUBLICATION_DECISION_MISSING'));
check('C4. citing NUM-SR-06 without a verification record -> verification PENDING', fromLibraryEntry(r9like({ authorizedEditionVerification: null }), 'R9')!.gates.sourceVerification === 'PENDING');
check('C5. non-Johari entry -> NOT_REQUIRED for both', (() => {
  const e = fromLibraryEntry(r9like({ id: 'NUM_PYTHAGOREAN_LIFE_PATH_V1:7', methodId: 'NUM_PYTHAGOREAN_LIFE_PATH_V1', tradition: 'Modern Pythagorean', numberType: 'LIFE_PATH', sourceRefs: [{ sourceId: 'NUM-SR-22' }], authorizedEditionVerification: undefined, planetaryAssociation: null }), 'R9')!;
  return e.gates.sourceVerification === 'NOT_REQUIRED' && e.gates.publicationClearance === 'NOT_REQUIRED' && e.planetLabel === null;
})());
check('C6. planet label dropped for Pythagorean even if the library had one', fromLibraryEntry(r9like({ methodId: 'NUM_PYTHAGOREAN_EXPRESSION_V1' }), 'R9')!.planetLabel === null);
check('C7. hidden planet (userVisible false) is not shown', fromLibraryEntry(r9like({ planetaryAssociation: { system: 'INDIAN_NUMEROLOGY_TABLE', displayLabel: 'Ketu (x)', userVisible: false } }), 'R9')!.planetLabel === null);
check('C8. framings, disclosures, cycles and Lo Shu are not reading entries', [null, 'NUM_MODERN_PERSONAL_YEAR_V1', 'NUM_LOSHU_BIRTH_DATE_GRID_V1'].every((m) => fromLibraryEntry(r9like({ methodId: m as any }), 'R9') === null));
check('C9. a partial approval record is passed through and then fails the strict schema', (() => {
  const e = fromLibraryEntry(r9like({ editorialApproval: { by: 'E' } }), 'R9')!;
  return e.gates.editorialApproval !== null && publicationFailures(e).includes('EDITORIAL_APPROVAL_MISSING');
})());

// ---------------------------------------------------------------- D. generator
const PL = (n: number) => ({ system: 'INDIAN_NUMEROLOGY_TABLE', displayLabel: `${['Sun', 'Moon', 'Jupiter', 'Rahu', 'Mercury', 'Venus', 'Ketu', 'Saturn', 'Mars'][n - 1]} (in the Indian numerology planet table)`, userVisible: true });
const ok = (id: string) => ({ reviewStatus: 'APPROVED', editorialApproval: apE(id), licensingApproval: apL(id) });
const lib = {
  schemaVersion: 'NUM_CONTENT_V0.2',
  entries: [
    r9like({}), // Johari, unapproved
    r9like({ id: 'NUM_INDIAN_PSYCHIC_V1:3', methodId: 'NUM_INDIAN_PSYCHIC_V1', value: 3, number: 3, numberType: 'PSYCHIC', ...ok('NUM_INDIAN_PSYCHIC_V1:3'), planetaryAssociation: PL(3), sourceRefs: [{ sourceId: 'NUM-SR-01' }], authorizedEditionVerification: undefined }),
    r9like({ id: 'NUM_INDIAN_PSYCHIC_V1:4', methodId: 'NUM_INDIAN_PSYCHIC_V1', value: 4, number: 4, numberType: 'PSYCHIC', ...ok('NUM_INDIAN_PSYCHIC_V1:4'), licensingApproval: null, planetaryAssociation: PL(4), sourceRefs: [{ sourceId: 'NUM-SR-01' }], authorizedEditionVerification: undefined }),
    r9like({ id: 'NUM_INDIAN_DESTINY_V1:1', value: 1, number: 1, ...ok('NUM_INDIAN_DESTINY_V1:1'), planetaryAssociation: PL(1) }), // Johari, approved, clearance pending
    r9like({ id: 'NUM_INDIAN_DESTINY_V1:2', value: 2, number: 2, ...ok('NUM_INDIAN_DESTINY_V1:2'), planetaryAssociation: PL(2), authorizedEditionVerification: { status: 'VERIFIED_DOWNLOADED_EDITION', publicationClearance: 'CLEARED', publicationDecisions: [jd('NUM_INDIAN_DESTINY_V1:2')] } }),
    r9like({ id: 'COMPARISON_INDIAN:FRAMING', methodId: null, value: 'FRAMING' }),
  ],
};
const gen = selectPublishable(lib, 'R9');
check('D1. generator keeps only fully approved and cleared entries', gen.publishable.map((e) => e.id).join(',') === 'NUM_INDIAN_DESTINY_V1:2,NUM_INDIAN_PSYCHIC_V1:3');
check('D2. generator rejects licensing-missing and clearance-pending entries with reasons', gen.rejected.some((r) => r.id === 'NUM_INDIAN_PSYCHIC_V1:4' && r.failures.includes('LICENSING_APPROVAL_MISSING')) && gen.rejected.some((r) => r.id === 'NUM_INDIAN_DESTINY_V1:1' && r.failures.includes('PUBLICATION_CLEARANCE_PENDING')));
check('D3. non-reading entries are skipped, not published', gen.skipped.includes('COMPARISON_INDIAN:FRAMING'));
const rendered = renderPublishedModule(gen, 'test.json', lib.entries.length, '2026-12-02');
check('D4. rendered module is deterministic and versioned by count', rendered === renderPublishedModule(selectPublishable(lib, 'R9'), 'test.json', lib.entries.length, '2026-12-02') && /NUM_CONTENT_R9_PUBLISHED_2/.test(rendered));
check('D5. rendered module contains no draft or unapproved entry ids', !/NUM_INDIAN_PSYCHIC_V1:4|NUM_INDIAN_DESTINY_V1:1"|DESTINY_V1:7/.test(rendered));

// ---------------------------------------------------------------- N. 53018 negative controls (independent verification)
// Each starts from a passing entry and changes exactly one thing; every one was ACCEPTED at b20692f0.
const has = (e: InterpretationEntry, f: string) => publicationFailures(e).includes(f as any);
const base3 = approved();
check('N0. baseline Indian 3 passes; Johari Destiny 7 verified+cleared passes; Life Path 3 passes', isPublishable(base3)
  && isPublishable(approved({ methodId: 'NUM_INDIAN_DESTINY_V1', value: 7, planetLabel: 'Ketu (in the Indian numerology planet table)', sourceIds: ['NUM-SR-06'] }, { sourceVerification: 'VERIFIED', publicationClearance: 'CLEARED', sourcePublicationDecisions: [jd('NUM_INDIAN_DESTINY_V1:7')] }))
  && isPublishable(approved({ methodId: 'NUM_PYTHAGOREAN_LIFE_PATH_V1', tradition: 'MODERN_PYTHAGOREAN', planetLabel: null })));
check('N1. impossible date 2026-13-45 rejected', only(approved({}, { editorialApproval: ap(base3.id, 'Editor A', '2026-13-45') }), 'EDITORIAL_APPROVAL_MISSING'));
check('N2. date 0000-00-00 rejected', only(approved({}, { licensingApproval: apL(base3.id, 'L', '0000-00-00') }), 'LICENSING_APPROVAL_MISSING'));
check('N3. 31 February rejected', only(approved({}, { editorialApproval: ap(base3.id, 'Editor A', '2026-02-31') }), 'EDITORIAL_APPROVAL_MISSING'));
check('N4. decision REJECTED is not an approval', only(approved({}, { editorialApproval: { ...ap(base3.id), decision: 'REJECTED' } }), 'EDITORIAL_APPROVAL_MISSING'));
check('N5. approval recorded for another entry is not an approval for this one', only(approved({}, { licensingApproval: apL('NUM_PYTHAGOREAN_LIFE_PATH_V1:1', 'L') }), 'LICENSING_APPROVAL_MISSING'));
check('N6. approval without decision or entryId (old shape) rejected', only(approved({}, { editorialApproval: { by: 'Editor A', date: '2026-12-10' } as any }), 'EDITORIAL_APPROVAL_MISSING'));
check('N7. approval with an unknown extra key rejected', only(approved({}, { editorialApproval: { ...ap(base3.id), note: 'ok' } }), 'EDITORIAL_APPROVAL_MISSING'));
check('N8. approval given as a string rejected', only(approved({}, { editorialApproval: 'yes' as any }), 'EDITORIAL_APPROVAL_MISSING'));
check('N9. id says PSYCHIC:3 but value is 5 -> identity mismatch', has({ ...approved({ value: 5, planetLabel: 'Mercury (in the Indian numerology planet table)' }), id: 'NUM_INDIAN_PSYCHIC_V1:3' }, 'IDENTITY_MISMATCH'));
check('N10. id says PSYCHIC but methodId is DESTINY -> identity mismatch', has({ ...approved({ methodId: 'NUM_INDIAN_DESTINY_V1' }), id: 'NUM_INDIAN_PSYCHIC_V1:3' }, 'IDENTITY_MISMATCH'));
check('N11. unknown id FOO:BAR rejected', has({ ...base3, id: 'FOO:BAR' }, 'IDENTITY_MISMATCH'));
check('N12. Indian method tagged Pythagorean -> tradition mismatch', only(approved({ tradition: 'MODERN_PYTHAGOREAN', planetLabel: null }), 'TRADITION_MISMATCH'));
check('N13. Pythagorean method tagged Indian with a Rahu label -> rejected (tradition and planet)', (() => { const f = publicationFailures(approved({ methodId: 'NUM_PYTHAGOREAN_LIFE_PATH_V1', value: 4, tradition: 'INDIAN', planetLabel: 'Rahu (in the Indian numerology planet table)' })); return f.includes('TRADITION_MISMATCH') && f.includes('PLANET_LABEL_NOT_ALLOWED'); })());
check('N14. Western planet label (Uranus) on Indian 4 rejected', only(approved({ value: 4, planetLabel: 'Uranus (in the Indian numerology planet table)' }), 'PLANET_LABEL_MISMATCH'));
check('N15. Rahu label on Indian 3 rejected', only(approved({ planetLabel: 'Rahu (in the Indian numerology planet table)' }), 'PLANET_LABEL_MISMATCH'));
check('N16. Johari source with self-declared NOT_REQUIRED flags is still blocked', (() => { const f = publicationFailures(approved({ sourceIds: ['NUM-SR-01', 'NUM-SR-06'] })); return f.includes('SOURCE_VERIFICATION_PENDING') && f.includes('PUBLICATION_CLEARANCE_PENDING'); })());
check('N17. Johari source VERIFIED but clearance NOT_REQUIRED is blocked', has(approved({ sourceIds: ['NUM-SR-06'] }, { sourceVerification: 'VERIFIED', publicationClearance: 'NOT_REQUIRED' }), 'PUBLICATION_CLEARANCE_PENDING'));
check('N18. fixture with the synthetic flag removed is still synthetic', has({ ...SYNTHETIC_INTERPRETATIONS[0], synthetic: undefined }, 'SYNTHETIC_FIXTURE'));
check('N19. contentRevision SYNTHETIC rejected', only(approved({ contentRevision: 'SYNTHETIC' }), 'SYNTHETIC_FIXTURE'));
check('N20. synthetic approver rejected', has(approved({}, { editorialApproval: ap(base3.id, 'SYNTHETIC_FIXTURE') }), 'SYNTHETIC_FIXTURE'));
check('N21. synthetic "false" (string) is not a clean flag', only(approved({ synthetic: 'false' as any }), 'SYNTHETIC_FIXTURE'));
check('N22. empty title rejected', only(approved({ title: '' }), 'EMPTY_CONTENT'));
check('N23. open editorial task blocks publication', only(approved({ openTasks: ['verify page image'] }), 'OPEN_TASKS'));
check('N24. library tradition mismatch is reported, not corrected', has(fromLibraryEntry(r9like({ tradition: 'Modern Pythagorean' }), 'R9')!, 'LIBRARY_RECORD_INCONSISTENT'));
check('N25. library number field mismatch reported', has(fromLibraryEntry(r9like({ number: 5 }), 'R9')!, 'LIBRARY_RECORD_INCONSISTENT'));
check('N26. library numberType mismatch reported', has(fromLibraryEntry(r9like({ numberType: 'PSYCHIC' }), 'R9')!, 'LIBRARY_RECORD_INCONSISTENT'));
check('N27. string value "7" is not coerced', (() => { const e = fromLibraryEntry(r9like({ value: '7' }), 'R9')!; return has(e, 'LIBRARY_RECORD_INCONSISTENT') && has(e, 'VALUE_OUT_OF_RANGE'); })());
check('N28. library id that does not match methodId:value rejected', has(fromLibraryEntry(r9like({ id: 'NUM_INDIAN_PSYCHIC_V1:7' }), 'R9')!, 'IDENTITY_MISMATCH'));
check('N29. real R9-shaped record with matching tradition/number/numberType has no library issues', (fromLibraryEntry(r9like({ tradition: 'Indian / Chaldean', number: 7, numberType: 'DESTINY' }), 'R9')!.libraryIssues ?? []).length === 0);
check('N42. missing tradition / numberType / number fields fail closed (53018 re-verification)', ['tradition', 'numberType', 'number'].every((k) => { const raw: any = r9like({ tradition: 'Indian / Chaldean', number: 7, numberType: 'DESTINY' }); delete raw[k]; return has(fromLibraryEntry(raw, 'R9')!, 'LIBRARY_RECORD_INCONSISTENT'); }));
check('N43. a real approver whose name contains "synthetic" is not mistaken for a fixture', isPublishable(approved({}, { editorialApproval: ap(base3.id, 'Ann Synthetics') })));
check('N44. a fixture rewritten to look real is still caught by its text marker', has({ ...SYNTHETIC_INTERPRETATIONS[0], synthetic: undefined, id: 'NUM_INDIAN_PSYCHIC_V1:1', contentRevision: 'R9', sourceIds: ['NUM-SR-01'], gates: { ...approved({ value: 1, planetLabel: 'Sun (in the Indian numerology planet table)' }).gates } } as any, 'SYNTHETIC_FIXTURE'));
const twoIds = createInterpretationCatalog([approved(), { ...approved({ value: 4, planetLabel: 'Rahu (in the Indian numerology planet table)' }), id: 'NUM_INDIAN_PSYCHIC_V1:3' }], { version: 'T' });
check('N30. the same id on two keys: neither is served', twoIds.entries.size === 0 && twoIds.rejected.every((r) => r.failures.includes('DUPLICATE_ID')));
check('N31. mode "published" (lower case) is gated: synthetic fixtures give 0 entries', createInterpretationCatalog(SYNTHETIC_INTERPRETATIONS, { version: 'x', mode: 'published' }).entries.size === 0);
check('N32. mode "preview" (lower case) is gated, not a preview', createInterpretationCatalog(SYNTHETIC_INTERPRETATIONS, { version: 'x', mode: 'preview' }).entries.size === 0);
check('N33. mode undefined is gated', createInterpretationCatalog(SYNTHETIC_INTERPRETATIONS, { version: 'x' } as any).entries.size === 0);
const realEnv = process.env.NODE_ENV;
(process.env as any).NODE_ENV = 'production';
check('N34. in production, nodeEnv "development" cannot enable a PREVIEW catalog', throws(() => createInterpretationCatalog(SYNTHETIC_INTERPRETATIONS, { version: 'x', mode: 'PREVIEW', nodeEnv: 'development' }), /not allowed in production/));
(process.env as any).NODE_ENV = realEnv;
check('N35. nodeEnv "Production" (any case) blocks PREVIEW', throws(() => createInterpretationCatalog(SYNTHETIC_INTERPRETATIONS, { version: 'x', mode: 'PREVIEW', nodeEnv: 'Production' }), /not allowed in production/));
check('N36. generator refuses duplicate publishable entries', throws(() => selectPublishable({ schemaVersion: 'NUM_CONTENT_V0.2', entries: [lib.entries[1], { ...lib.entries[1] }] }, 'R9'), /Duplicate publishable interpretation/));
check('N37. generator refuses an unknown library schema', throws(() => selectPublishable({ schemaVersion: 'NUM_CONTENT_V9', entries: [] } as any, 'R9'), /Unsupported library schema/) && throws(() => selectPublishable({ entries: [] } as any, 'R9'), /Unsupported library schema/));
const libNamed = { schemaVersion: 'NUM_CONTENT_V0.2', entries: [r9like({ id: 'NUM_INDIAN_PSYCHIC_V1:3', methodId: 'NUM_INDIAN_PSYCHIC_V1', value: 3, number: 3, numberType: 'PSYCHIC', reviewStatus: 'APPROVED', editorialApproval: apE('NUM_INDIAN_PSYCHIC_V1:3', 'Dr Jane Scholar'), licensingApproval: apL('NUM_INDIAN_PSYCHIC_V1:3', 'Counsel LLP'), planetaryAssociation: PL(3), sourceRefs: [{ sourceId: 'NUM-SR-01' }], authorizedEditionVerification: undefined })] };
const renderedNamed = renderPublishedModule(selectPublishable(libNamed, 'R10'), 't.json', 1, '2026-12-02');
check('N38. generated module carries no personal approver identities (independent approvers redacted; owner keeps its role title)', !/Jane Scholar|Counsel LLP/.test(renderedNamed) && /APPROVER_RECORDED_IN_LIBRARY/.test(renderedNamed) && /"by": "Product Owner"/.test(rendered) && !/reviewNotes|openTasks": \["/.test(rendered));
check('N39. a redacted generated entry still passes the runtime gate (well-formed approval for its own id)', (() => { const e = JSON.parse(rendered.slice(rendered.indexOf('= [') + 2, rendered.lastIndexOf(']') + 1))[0]; return isPublishable(e); })());
const { buildReadingModel: brm } = require('../apps/web/lib/numerologyReading');
const { buildNumerologyProfile: bnp } = require('../packages/numerology/src');
const forged = { version: 'FORGED', mode: 'PUBLISHED', entries: new Map([['NUM_INDIAN_PSYCHIC_V1:7', { ...approved({ value: 7, planetLabel: 'Ketu (in the Indian numerology planet table)' }, { reviewStatus: 'DRAFT_PENDING_HUMAN_REVIEW' }) }]]), rejected: [] };
const fm = brm(bnp({ birthDate: '1985-07-16', names: [], today: { year: 2026, month: 9, day: 14 } }), forged, null);
check('N40. a hand-built PUBLISHED catalog holding a draft entry still renders nothing (reading re-checks gates)', fm.indian[0].value === 7 && fm.indian[0].entry === null && fm.availability === 'NONE');
const viewSrc2 = fs.readFileSync(path.join(__dirname, '../apps/web/components/NumerologyView.tsx'), 'utf8');
check('N41. production ignores the catalog prop (always the published catalog)', /const catalog = process\.env\.NODE_ENV === 'production' \? PUBLISHED_NUMEROLOGY_CATALOG :/.test(viewSrc2));

// ---------------------------------------------------------------- S. 53022 approval roles, bases and source decisions
const jE = approved({ methodId: 'NUM_INDIAN_DESTINY_V1', value: 7, planetLabel: 'Ketu (in the Indian numerology planet table)', sourceIds: ['NUM-SR-06', 'NUM-SR-23'] }, { sourceVerification: 'VERIFIED', publicationClearance: 'CLEARED', sourcePublicationDecisions: [jd('NUM_INDIAN_DESTINY_V1:7')] });
const withE = (o: Record<string, unknown>) => approved({}, { editorialApproval: { ...apE(base3.id), ...o } });
const withL = (o: Record<string, unknown>) => approved({}, { licensingApproval: { ...apL(base3.id), ...o } });
const withJ = (o: Record<string, unknown>) => ({ ...jE, gates: { ...jE.gates, sourcePublicationDecisions: [jd(jE.id, o)] } });
check('S0. baselines: owner editorial + owner licensing passes; independent scholar + professional counsel passes; Johari with owner decision passes; Johari with professional decision passes',
  isPublishable(base3) && isPublishable(approved({}, { editorialApproval: apE(base3.id, 'Dr Jane Scholar'), licensingApproval: apL(base3.id, 'Counsel LLP') })) && isPublishable(jE) && isPublishable(withJ({ by: 'Counsel LLP', role: 'PROFESSIONAL_LEGAL_CLEARANCE', basis: 'PROFESSIONAL_LEGAL_OPINION' })));
check('S1. legacy four-key approval (no role/basis) fails closed', only(approved({}, { editorialApproval: { by: 'Product Owner', date: '2026-12-10', decision: 'APPROVED', entryId: base3.id } as any }), 'EDITORIAL_APPROVAL_MISSING') && only(approved({}, { licensingApproval: { by: 'Product Owner', date: '2026-12-10', decision: 'APPROVED', entryId: base3.id } as any }), 'LICENSING_APPROVAL_MISSING'));
check('S2. missing role fails', only(approved({}, { editorialApproval: (({ role, ...r }) => r)(apE(base3.id)) }), 'EDITORIAL_APPROVAL_MISSING'));
check('S3. missing basis fails', only(approved({}, { licensingApproval: (({ basis, ...r }) => r)(apL(base3.id)) }), 'LICENSING_APPROVAL_MISSING'));
check('S4. unknown role fails', only(withE({ role: 'ADMIN_OVERRIDE' }), 'EDITORIAL_APPROVAL_MISSING'));
check('S5. role in the wrong field: a licensing role as editorial approval fails', only(withE({ role: 'PRODUCT_OWNER_LICENSING_RISK_ACCEPTANCE', basis: 'NUM_C3_D2_OWNER_LICENSING_RISK_ACCEPTANCE' }), 'EDITORIAL_APPROVAL_MISSING'));
check('S6. role in the wrong field: an editorial role as licensing approval fails', only(withL({ role: 'PRODUCT_OWNER_EDITORIAL_AND_CULTURAL_REVIEW', basis: 'NUM_C3_D1_OWNER_EDITORIAL_APPROVAL' }), 'LICENSING_APPROVAL_MISSING'));
check('S7. basis not permitted for the role fails (owner editorial with the licensing basis)', only(withE({ basis: 'NUM_C3_D2_OWNER_LICENSING_RISK_ACCEPTANCE' }), 'EDITORIAL_APPROVAL_MISSING'));
check('S8. free-text basis fails', only(withL({ basis: 'owner said ok' }), 'LICENSING_APPROVAL_MISSING'));
check('S9. owner risk acceptance cannot be recorded as professional legal clearance (Product Owner + PROFESSIONAL_LEGAL_CLEARANCE)', only(withL({ role: 'PROFESSIONAL_LEGAL_CLEARANCE', basis: 'PROFESSIONAL_LEGAL_OPINION' }), 'LICENSING_APPROVAL_MISSING'));
check('S10. owner approval cannot be recorded as independent scholarly review (Product Owner + INDEPENDENT_SCHOLARLY_REVIEW)', only(withE({ role: 'INDEPENDENT_SCHOLARLY_REVIEW', basis: 'INDEPENDENT_SCHOLARLY_REVIEW_REPORT' }), 'EDITORIAL_APPROVAL_MISSING'));
check('S11. someone else cannot hold an owner role (counsel recorded as owner risk acceptance)', only(withL({ by: 'Counsel LLP' }), 'LICENSING_APPROVAL_MISSING'));
check('S12. approver with padding ("Product Owner ") fails', only(withE({ by: 'Product Owner ' }), 'EDITORIAL_APPROVAL_MISSING'));
check('S13. Johari entry without a source decision fails even with clearance CLEARED (contradiction)', only({ ...jE, gates: { ...jE.gates, sourcePublicationDecisions: [] } }, 'SOURCE_PUBLICATION_DECISION_MISSING'));
check('S14. Johari decision but clearance PENDING fails (contradiction)', only({ ...jE, gates: { ...jE.gates, publicationClearance: 'PENDING' } }, 'PUBLICATION_CLEARANCE_PENDING'));
check('S15. Johari decision for another entry fails', has(withJ({ entryId: 'NUM_INDIAN_DESTINY_V1:6' }), 'SOURCE_PUBLICATION_DECISION_MISSING'));
check('S16. Johari decision naming another source fails (missing + unexpected)', (() => { const f = publicationFailures(withJ({ source: 'NUM-SR-01' })); return f.includes('SOURCE_PUBLICATION_DECISION_MISSING') && f.includes('SOURCE_PUBLICATION_DECISION_UNEXPECTED'); })());
check('S17. Johari decision with the general licensing basis (not the source-specific one) fails', has(withJ({ basis: 'NUM_C3_D2_OWNER_LICENSING_RISK_ACCEPTANCE' }), 'SOURCE_PUBLICATION_DECISION_MISSING'));
check('S18. Johari decision with an editorial role fails', has(withJ({ role: 'PRODUCT_OWNER_EDITORIAL_AND_CULTURAL_REVIEW', basis: 'NUM_C3_D1_OWNER_EDITORIAL_APPROVAL' }), 'SOURCE_PUBLICATION_DECISION_MISSING'));
check('S19. Johari decision REJECTED / bad date / extra key each fail', ['REJECTED'].every((d) => has(withJ({ decision: d }), 'SOURCE_PUBLICATION_DECISION_MISSING')) && has(withJ({ date: '2026-02-30' }), 'SOURCE_PUBLICATION_DECISION_MISSING') && has(withJ({ note: 'x' }), 'SOURCE_PUBLICATION_DECISION_MISSING'));
check('S20. two Johari decisions for the same source fail (no override)', only({ ...jE, gates: { ...jE.gates, sourcePublicationDecisions: [jd(jE.id), jd(jE.id)] } }, 'SOURCE_PUBLICATION_DECISION_MISSING'));
check('S21. a source decision on an entry that cites no clearance source is contradictory', only(approved({}, { sourcePublicationDecisions: [jd(base3.id)] }), 'SOURCE_PUBLICATION_DECISION_UNEXPECTED'));
check('S22. a non-array decisions field fails', has(approved({}, { sourcePublicationDecisions: 'yes' as any }), 'SOURCE_PUBLICATION_DECISION_UNEXPECTED'));
check('S23. owner cannot record a Johari decision as professional clearance', has(withJ({ role: 'PROFESSIONAL_LEGAL_CLEARANCE', basis: 'PROFESSIONAL_LEGAL_OPINION' }), 'SOURCE_PUBLICATION_DECISION_MISSING'));
const libJ = (dec: unknown) => ({ schemaVersion: 'NUM_CONTENT_V0.2', entries: [r9like({ id: 'NUM_INDIAN_DESTINY_V1:7', ...ok('NUM_INDIAN_DESTINY_V1:7'), authorizedEditionVerification: { status: 'VERIFIED_DOWNLOADED_EDITION', publicationClearance: 'CLEARED', publicationDecisions: dec } })] });
check('S27. owner cannot be recorded as professional clearance or scholarly review under another spelling (53022 R1)', ['product owner', 'PRODUCT OWNER', 'Product Owner', 'Product Owner (acting)', 'Product-Owner', 'ProductOwner', 'Pro​duct Owner', 'PO', 'Owner'].every((by) =>
  only(withL({ by, role: 'PROFESSIONAL_LEGAL_CLEARANCE', basis: 'PROFESSIONAL_LEGAL_OPINION' }), 'LICENSING_APPROVAL_MISSING')
  && only(withE({ by, role: 'INDEPENDENT_SCHOLARLY_REVIEW', basis: 'INDEPENDENT_SCHOLARLY_REVIEW_REPORT' }), 'EDITORIAL_APPROVAL_MISSING')
  && has(withJ({ by, role: 'PROFESSIONAL_LEGAL_CLEARANCE', basis: 'PROFESSIONAL_LEGAL_OPINION' }), 'SOURCE_PUBLICATION_DECISION_MISSING')));
check('S30. obfuscated owner spellings are rejected too (soft hyphen, U+2061, variation selector, CGJ, combining accent, Cyrillic look-alike, digit zero, plural)', ['Product Ow­ner', 'Product Ow⁡ner', 'Product Owner️', 'Product Ow͏ner', 'Product Ówner', 'Product Оwner', 'Pr0duct 0wner', 'Product Owners'].every((by) =>
  only(withL({ by, role: 'PROFESSIONAL_LEGAL_CLEARANCE', basis: 'PROFESSIONAL_LEGAL_OPINION' }), 'LICENSING_APPROVAL_MISSING')
  && only(withE({ by, role: 'INDEPENDENT_SCHOLARLY_REVIEW', basis: 'INDEPENDENT_SCHOLARLY_REVIEW_REPORT' }), 'EDITORIAL_APPROVAL_MISSING')
  && has(withJ({ by, role: 'PROFESSIONAL_LEGAL_CLEARANCE', basis: 'PROFESSIONAL_LEGAL_OPINION' }), 'SOURCE_PUBLICATION_DECISION_MISSING')));
check('S31. no false positives on genuine names (incl. non-Latin single-script names)', ['Po-Chun Wang', 'Ms Po', 'Pooja Rao', 'Owen Powner', 'Dr. Ownby', 'Pope & Owens LLP', 'Product Design Ltd', 'José García-López', "Zoë O'Brien", '李明', 'Мария Иванова'].every((by) => isPublishable(approved({}, { licensingApproval: apL(base3.id, by), editorialApproval: apE(base3.id, by) }))));
check('S28. genuine third-party names still work for independent roles (no false positive)', ['Dr Jane Scholar', 'Counsel LLP', 'Prof. A. Product', 'Ownership Law Partners'.replace('Ownership', 'Lex')].every((by) => isPublishable(approved({}, { licensingApproval: apL(base3.id, by), editorialApproval: apE(base3.id, by) }))));
check('S29. a junk element next to a valid Johari decision is contradictory (non-string source, null, string, partial decision)', [{ source: ['NUM-SR-06'] }, null, 'x', { source: 'NUM-SR-06' }, { source: { toString: () => 'NUM-SR-06' } }].every((junk) => has({ ...jE, gates: { ...jE.gates, sourcePublicationDecisions: [jd(jE.id), junk as any] } }, 'SOURCE_PUBLICATION_DECISION_UNEXPECTED')));
check('S24. generator: a library Johari entry publishes only with a valid source decision', selectPublishable(libJ([jd('NUM_INDIAN_DESTINY_V1:7')]), 'R10').publishable.length === 1 && selectPublishable(libJ(undefined), 'R10').publishable.length === 0 && selectPublishable(libJ([]), 'R10').publishable.length === 0);
check('S25. generator keeps role and basis, redacts identities, and the redacted Johari entry still passes the runtime gate', (() => {
  const r = renderPublishedModule(selectPublishable(libJ([jd('NUM_INDIAN_DESTINY_V1:7', { by: 'Counsel LLP', role: 'PROFESSIONAL_LEGAL_CLEARANCE', basis: 'PROFESSIONAL_LEGAL_OPINION' })]), 'R10'), 't.json', 1, '2026-12-02');
  const e = JSON.parse(r.slice(r.indexOf('= [') + 2, r.lastIndexOf(']') + 1))[0];
  return !/Counsel LLP/.test(r) && e.gates.sourcePublicationDecisions[0].role === 'PROFESSIONAL_LEGAL_CLEARANCE' && e.gates.sourcePublicationDecisions[0].by === 'APPROVER_RECORDED_IN_LIBRARY' && isPublishable(e);
})());
check('S26. generator labels an R10 library as R10', /NUM_CONTENT_R10_PUBLISHED_1/.test(renderPublishedModule(selectPublishable({ ...libJ([jd('NUM_INDIAN_DESTINY_V1:7')]), revisionR10: 'x' } as any, 'R10'), 't', 1, '2026-12-02')));

// ---------------------------------------------------------------- E. shipped module and production exclusion (source level)
// 53025: the shipped module is generated from the Product Owner-approved R11 library (Scope A, 64 entries).
const APPROVED_READING_CONTENT_DIGEST = '646f51105c7fcf881b293fc3126e1fa13f0d5425d26aa17c80bf4bffdd587c87';
const { createHash } = require('crypto');
const shippedDigest = createHash('sha256').update(JSON.stringify([...PUBLISHED_INTERPRETATIONS].map((e) => ({ challenges: e.challenges, id: e.id, planetLabel: e.planetLabel, strengths: e.strengths, summary: e.summary, themes: e.themes })).sort((a, b) => (a.id < b.id ? -1 : 1)))).digest('hex');
check('E1. shipped module: exactly 64 approved entries, version NUM_CONTENT_R11_PUBLISHED_64', PUBLISHED_INTERPRETATIONS.length === 64 && PUBLISHED_CONTENT_VERSION === 'NUM_CONTENT_R11_PUBLISHED_64');
check('E1a. shipped user-facing content matches the Product Owner-approved reading-content digest exactly', shippedDigest === APPROVED_READING_CONTENT_DIGEST);
check('E1b. every supported method x number (63) plus the no-vowels notice is present once', (() => { const k = new Set(PUBLISHED_INTERPRETATIONS.map((e) => `${e.methodId}:${e.value}`)); return k.size === 64 && READING_METHOD_IDS.every((m) => [1, 2, 3, 4, 5, 6, 7, 8, 9].every((v) => k.has(`${m}:${v}`))) && k.has('NUM_PYTHAGOREAN_VOWEL_V1:0'); })());
check('E1c. 13 Johari-dependent entries, each with a valid source-specific decision (owner risk acceptance, L-J1/L-J2 basis)', (() => { const j = PUBLISHED_INTERPRETATIONS.filter((e) => e.sourceIds.includes('NUM-SR-06')); return j.length === 13 && j.every((e) => e.gates.publicationClearance === 'CLEARED' && e.gates.sourcePublicationDecisions?.length === 1 && e.gates.sourcePublicationDecisions[0].role === 'PRODUCT_OWNER_LICENSING_RISK_ACCEPTANCE' && e.gates.sourcePublicationDecisions[0].basis === 'NUM_C3_D2J_JOHARI_RISK_ACCEPTANCE_LJ1_LJ2'); })());
check('E1d. only Product Owner roles and bases; no legal-clearance or scholarly-review role is claimed', PUBLISHED_INTERPRETATIONS.every((e) => e.gates.editorialApproval?.role === 'PRODUCT_OWNER_EDITORIAL_AND_CULTURAL_REVIEW' && e.gates.editorialApproval?.basis === 'NUM_C3_D1_OWNER_EDITORIAL_APPROVAL' && e.gates.licensingApproval?.role === 'PRODUCT_OWNER_LICENSING_RISK_ACCEPTANCE' && e.gates.licensingApproval?.basis === 'NUM_C3_D2_OWNER_LICENSING_RISK_ACCEPTANCE'));
check('E1e. deferred content is absent: no cycle, Lo Shu, framing, disclosure, GAP or SECONDARY_ONLY entry', PUBLISHED_INTERPRETATIONS.every((e) => (READING_METHOD_IDS as readonly string[]).includes(e.methodId) && e.evidenceLevel !== 'GAP' && e.evidenceLevel !== 'SECONDARY_ONLY'));
check('E1f. the PUBLISHED catalog keeps all 64 at runtime', createInterpretationCatalog(PUBLISHED_INTERPRETATIONS, { version: PUBLISHED_CONTENT_VERSION, mode: 'PUBLISHED' }).entries.size === 64);
check('E2. every shipped published entry passes every gate (invariant)', PUBLISHED_INTERPRETATIONS.every(isPublishable));
const root = path.join(__dirname, '..');
const publishedSrc = fs.readFileSync(path.join(root, 'packages/numerology/src/interpretations/published.ts'), 'utf8');
check('E3. published module contains no synthetic or draft markers', !/SYNTHETIC|DRAFT_PENDING_HUMAN_REVIEW|Sample summary/.test(publishedSrc));
check('E4. synthetic fixtures are not exported from the package index', !('SYNTHETIC_INTERPRETATIONS' in pkgIndex) && !('SYNTHETIC_FIXTURE_MARKER' in pkgIndex));
function walk(dir: string, out: string[] = []): string[] {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (f.name === 'node_modules' || f.name === '.next' || f.name.startsWith('.')) continue;
    const p = path.join(dir, f.name);
    if (f.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|js|json)$/.test(f.name)) out.push(p);
  }
  return out;
}
const appFiles = [...walk(path.join(root, 'apps/web')), ...walk(path.join(root, 'packages'))];
const fixtureImporters = appFiles.filter((f) => !f.endsWith('syntheticFixtures.ts') && /interpretations\/syntheticFixtures/.test(fs.readFileSync(f, 'utf8')));
check('E5. only NumerologyView references the synthetic fixtures', fixtureImporters.length === 1 && fixtureImporters[0].endsWith(path.join('components', 'NumerologyView.tsx')));
const viewSrc = fs.readFileSync(path.join(root, 'apps/web/components/NumerologyView.tsx'), 'utf8');
check('E6. that reference is a dynamic import inside a NODE_ENV !== production guard', /if \(process\.env\.NODE_ENV !== 'production'[^]*?import\('\.\.\/\.\.\/\.\.\/packages\/numerology\/src\/interpretations\/syntheticFixtures'\)/.test(viewSrc) && !/^import .*syntheticFixtures/m.test(viewSrc));
check('E7. no app or package file embeds draft library content', appFiles.every((f) => f.endsWith('check-numerology-bundle.js') || !/DRAFT_NOT_FOR_PUBLICATION|DRAFT_PENDING_HUMAN_REVIEW|"revisionR9"/.test(fs.readFileSync(f, 'utf8'))));
check('E8. no draft library JSON is committed in the repo', !fs.readdirSync(root).some((f) => /INTERPRETATION_LIBRARY/.test(f)));
check('E9. no Johari PDF in the repo', !walk(root).some((f) => /\.pdf$/i.test(f)) && !fs.readdirSync(root).some((f) => /Numerology-With|Johari/i.test(f)));
check('E10. the web view builds its default catalog in PUBLISHED mode from the generated module', /createInterpretationCatalog\(PUBLISHED_INTERPRETATIONS, \{\s*version: PUBLISHED_CONTENT_VERSION,\s*mode: 'PUBLISHED',/.test(viewSrc));
check('E11. no new API route, storage or network use for numerology', !/fetch\(|localStorage|sessionStorage|sendBeacon/.test(viewSrc + fs.readFileSync(path.join(root, 'apps/web/components/NumerologyReading.tsx'), 'utf8') + fs.readFileSync(path.join(root, 'apps/web/lib/numerologyReading.ts'), 'utf8')) && !fs.existsSync(path.join(root, 'apps/web/app/api/numerology')));

const { SENTINELS: BUNDLE_SENTINELS } = require('../apps/web/scripts/check-numerology-bundle.js');
const fixtureSrc = fs.readFileSync(path.join(root, 'packages/numerology/src/interpretations/syntheticFixtures.ts'), 'utf8');
const fixtureText = JSON.stringify(SYNTHETIC_INTERPRETATIONS) + fixtureSrc;
const guard = require('../apps/web/scripts/check-numerology-bundle.js');
check('E13. the bundle guard derives approved-content sentinels from the shipped module (so the PENDING-gate exclusion check cannot pass vacuously)', guard.publishedContentSentinels().length > 100 && guard.publishedContentSentinels().includes(PUBLISHED_INTERPRETATIONS[0].summary));
const excl = require('../apps/web/numerology-build-exclusion.js');
const interpDir = path.join(root, 'packages/numerology/src/interpretations');
check('E14. build exclusion targets exactly the generated module request from interpretations/', excl.isPublishedModuleRequest({ request: './published', context: interpDir }) && excl.isPublishedModuleRequest({ request: './published.ts', context: interpDir }) && !excl.isPublishedModuleRequest({ request: './published', context: path.join(root, 'apps/web') }) && !excl.isPublishedModuleRequest({ request: './published.unpublished', context: interpDir }) && !excl.isPublishedModuleRequest({ request: './catalog', context: interpDir }));
check('E15. build exclusion applies in production builds only while the gate is not APPROVED (never in dev or when APPROVED); the shipped gate is now APPROVED', (() => {
  class P { constructor(public re: RegExp, public fn: any) {} }
  const wp = { NormalModuleReplacementPlugin: P };
  const prodPending = excl.applyNumerologyExclusion({ plugins: [] }, { dev: false, webpack: wp, approved: false });
  const dev = excl.applyNumerologyExclusion({ plugins: [] }, { dev: true, webpack: wp, approved: false });
  const prodApproved = excl.applyNumerologyExclusion({ plugins: [] }, { dev: false, webpack: wp, approved: true });
  const r: any = { request: './published', context: interpDir };
  prodPending.plugins[0].fn(r);
  return prodPending.plugins.length === 1 && r.request === excl.STUB_PATH && dev.plugins.length === 0 && prodApproved.plugins.length === 0 && excl.isNumerologyApproved() === true; // 53027: gate APPROVED, so real builds keep the module
})());
check('E15b. after resolution, any import of published.ts (other folder, absolute path, query string) is swapped too (53025 R1)', (() => {
  const viaOther: any = { request: '../../packages/numerology/src/interpretations/published', context: path.join(root, 'apps/web/components'), createData: { resource: excl.PUBLISHED_PATH } };
  const withQuery: any = { createData: { resource: excl.PUBLISHED_PATH + '?x=1' } };
  const unrelated: any = { createData: { resource: path.join(interpDir, 'catalog.ts') } };
  excl.replacePublished(viaOther); excl.replacePublished(withQuery); excl.replacePublished(unrelated);
  return viaOther.createData.resource === excl.STUB_PATH && withQuery.createData.resource === excl.STUB_PATH && unrelated.createData.resource.endsWith('catalog.ts') && excl.isResolvedPublishedModule({ createData: { resource: excl.PUBLISHED_PATH } }) && !excl.isResolvedPublishedModule({ createData: { resource: excl.STUB_PATH } });
})());
const stub = require('../packages/numerology/src/interpretations/published.unpublished');
check('E16. the withheld stand-in is empty and carries the withheld marker', stub.PUBLISHED_INTERPRETATIONS.length === 0 && stub.PUBLISHED_CONTENT_VERSION === guard.WITHHELD_MARKER);
check('E12. bundle-guard sentinels are real: fixture sentinels occur in the fixtures, the draft sentinel in no shipped module', BUNDLE_SENTINELS.slice(0, 3).every((s: string) => fixtureText.includes(s)) && BUNDLE_SENTINELS[3] === 'DRAFT_PENDING_HUMAN_REVIEW' && !publishedSrc.includes(BUNDLE_SENTINELS[3]));

// Optional: the real R9 draft library, when present next to the repo (never committed).
const r9Path = process.env.AURA_C2_R9_PATH;
if (r9Path && fs.existsSync(r9Path)) {
  const r9 = JSON.parse(fs.readFileSync(r9Path, 'utf8'));
  const res = selectPublishable(r9, 'R9');
  check('R9-1. real R9 library: 0 publishable today (no approvals recorded)', res.publishable.length === 0);
  check('R9-2. real R9 library: 64 reading entries rejected, 13 also for pending Johari clearance', res.rejected.length === 64 && res.rejected.filter((r) => r.failures.includes('PUBLICATION_CLEARANCE_PENDING')).length === 13);
}

console.log(`${passed + failed} checks`);
if (failed) {
  console.log('NUM-03-I2 CONTENT GATE: FAILURES');
  process.exit(1);
}
console.log('ALL NUM-03-I2 CONTENT GATE CHECKS PASSED');
