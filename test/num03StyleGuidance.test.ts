/**
 * Personal Style Guidance (V1) -- pure module, parser hints and Ask Aura
 * handler. Expected values are hand-derived from the source tables in
 * AURA_NUM_03_C1_STYLE_COLOUR_SOURCES.md (SR-13 Cheiro principal colours,
 * SR-15 Phaladeepika garments) and the weekday lords.
 * Asha (fictional): born 1988-05-24 -> birth (psychic) number 2+4 = 6 -> Venus.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  buildStyleGuidance,
  buildDailyStyleLine,
  summariseConflicts,
  varaNameForCivilDate,
  VARA_ORDER,
  VARA_LORDS,
  CHEIRO_PRINCIPAL_COLOURS,
  PHALADEEPIKA_GARMENT,
  PRACTICAL_NOTES,
  STYLE_SOURCES,
  STYLE_IDS,
  STYLE_REVIEW,
  GEMSTONE_EDUCATION,
  GEMSTONE_QUESTION_REPLY,
  GEMSTONE_CAVEAT,
  INDIAN_TABLE_PLANETS,
  INDIAN_PLANETARY_ASSOCIATIONS,
  PREFERENCE_FIRST_LINE,
  NO_PREFERENCE_OVERRIDE_LINE,
  CIVIL_MIDNIGHT_NOTE,
  PUBLISHED_INTERPRETATIONS,
  isStyleGuidanceAvailable,
  type StyleGuidance,
} from '../packages/numerology/src';
import { VARA_NAMES, getVara } from '../packages/vedic/src/panchangElements';
import { parseAskAuraRequest, detectStyleDay, detectStyleOccasion, detectStatedPreference } from '../packages/recommendation/src/askAuraIntent';
import { orchestrateAskAura, resolveStyleTargetDate, AskAuraOrchestratorDeps, GEMSTONE_GATE_CLOSED_MESSAGE, NON_TIMING_MESSAGES } from '../apps/web/lib/askAuraOrchestrator';
import { User } from '../apps/web/lib/db';

let allPassed = true;
let count = 0;
function check(label: string, condition: boolean) {
  count++;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) allPassed = false;
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const d = (year: number, month: number, day: number) => ({ year, month, day });
const ASHA = d(1988, 5, 24);
const TODAY = d(2026, 12, 1); // Tuesday

// Banned language (spec section 4), applied to every style copy string and rendered result.
const BANNED = /\b(you (should|must) wear|wear \w+ today|best colou?r|your colou?r|your stone|right colou?r|lucky|unlucky|auspicious|inauspicious|favou?rable|brings|attracts|boosts|success|protects|remed(y|ies)|dosha|guarantee[sd]?|avoid|never wear|bad for you|harmful|heal|calm nerves|wellbeing|buy|shop|price|get yours|most accurate|strongest|true colou?r|wins|overrides|next the skin)\b/i;
function allText(g: StyleGuidance): string {
  return JSON.stringify(g);
}

async function main() {
  // ------------------------------------------------------------
  console.log('\n== Weekday: civil date -> vara (reuses getVara) ==');
  check('VARA_ORDER equals packages/vedic VARA_NAMES', eq(VARA_ORDER, VARA_NAMES));
  {
    let ok = true;
    for (let i = 0; i < 400; i++) {
      const t = new Date(Date.UTC(1990, 0, 1 + i * 37));
      const date = d(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
      if (varaNameForCivilDate(date) !== getVara(t.getUTCDay())) ok = false;
    }
    check('varaNameForCivilDate agrees with getVara(civil weekday) for 400 dates', ok);
  }
  check('2026-12-01 is Mangalavara (Tuesday)', varaNameForCivilDate(TODAY) === 'Mangalavara');
  check('lords: Sun Moon Mars Mercury Jupiter Venus Saturn (Sunday-first)', eq(VARA_ORDER.map((v) => VARA_LORDS[v].lord), ['Sun', 'Moon', 'Mars', 'Mercury', 'Jupiter', 'Venus', 'Saturn']));

  // ------------------------------------------------------------
  console.log('\n== Content tables (source-gated) ==');
  check('Cheiro principal colours for 1-9 (SR-13), no avoid/secondary wording', [1, 2, 3, 4, 5, 6, 7, 8, 9].every((n) => typeof CHEIRO_PRINCIPAL_COLOURS[n] === 'string') && !/avoid|secondary|rose or pink|crimson unless/i.test(JSON.stringify(CHEIRO_PRINCIPAL_COLOURS)));
  check('6 = shades of blue (principal only; rose/pink secondary removed)', CHEIRO_PRINCIPAL_COLOURS[6] === 'shades of blue, from light blue to navy');
  check('Phaladeepika garments: Sun red, Moon white, Mars red, Mercury green, Venus variegated, Saturn black, Jupiter none', eq(PHALADEEPIKA_GARMENT, { Sun: 'red', Moon: 'white', Mars: 'red', Mercury: 'green', Jupiter: null, Venus: 'variegated (many-coloured)', Saturn: 'black' }));
  check('no Rahu/Ketu garment or weekday entries (X1)', !/rahu|ketu/i.test(JSON.stringify({ PHALADEEPIKA_GARMENT, VARA_LORDS })));
  check('D3: Indian-table planets are the engine table itself (Rahu 4, Ketu 7)', INDIAN_TABLE_PLANETS === INDIAN_PLANETARY_ASSOCIATIONS && INDIAN_TABLE_PLANETS[4] === 'Rahu' && INDIAN_TABLE_PLANETS[7] === 'Ketu');
  check('every source id used exists in STYLE_SOURCES', Object.values(PRACTICAL_NOTES).every((e) => !e || e.sourceIds.every((s) => STYLE_SOURCES[s])) && GEMSTONE_EDUCATION.sourceIds.every((s) => STYLE_SOURCES[s]));
  check('practical notes: interview SR-29, meeting/wedding SR-28, travel general practice, everyday none', eq(PRACTICAL_NOTES.INTERVIEW!.sourceIds, ['SR-29']) && eq(PRACTICAL_NOTES.BUSINESS_MEETING!.sourceIds, ['SR-28']) && eq(PRACTICAL_NOTES.WEDDING_GUEST!.sourceIds, ['SR-28', 'AURA_GENERAL']) && eq(PRACTICAL_NOTES.TRAVEL!.sourceIds, ['AURA_GENERAL']) && PRACTICAL_NOTES.EVERYDAY === null);
  check('no India-specific dress claims (none adequately sourced yet)', !/\b(saree|sari|kurta|lehenga|dhoti|indian (wedding|office))\b/i.test(JSON.stringify(PRACTICAL_NOTES)));

  // ------------------------------------------------------------
  console.log('\n== Three layers: Asha examples (spec section 5) ==');
  {
    // Monday 7 Dec 2026: Moon white; Cheiro 6 blues; Indian table 6 Venus variegated.
    const g = buildStyleGuidance({ birthDate: ASHA, today: TODAY, varaName: varaNameForCivilDate(d(2026, 12, 7)), targetLabel: 'Monday 7 December' });
    check('Monday: three tradition rows in order vara, Cheiro, Indian table', eq(g.traditions.map((r) => r.id), [STYLE_IDS.VARA_LORD_GARMENT, STYLE_IDS.CHEIRO_PRINCIPAL_COLOUR, STYLE_IDS.INDIAN_TABLE_GARMENT]));
    check('Monday row text', g.traditions[0].text === "Monday is Somavara, named for the Moon; the Phaladeepika describes the Moon's garment as white.");
    check('Cheiro row text', g.traditions[1].text === "In Cheiro's tradition (Book of Numbers, 1926), birth number 6 is associated with shades of blue, from light blue to navy.");
    check('Indian table row text', g.traditions[2].text === "In the Indian planet table, 6 is linked with Venus; the Phaladeepika describes Venus's garment as variegated (many-coloured).");
    check('conflict summary: different colours (no ranking)', g.conflictSummary === 'These rows name different colours.');
    check('based on / not used', g.basedOn === 'Based on your birth date (birth number 6), Monday 7 December.' && g.notUsed === 'Not used: destiny number, name number, today’s personal number.');
    check('civil-midnight note present with a weekday row', !!g.civilMidnightNote && /midnight to midnight/.test(g.civilMidnightNote));
    check('no occasion -> no practical block', g.practical === null && g.occasionNote === null);
    check('banned language absent', !BANNED.test(allText(g)));
  }
  {
    // Thursday 3 Dec 2026 interview: Jupiter has no garment colour; practical interview notes.
    const g = buildStyleGuidance({ birthDate: ASHA, today: TODAY, varaName: varaNameForCivilDate(d(2026, 12, 3)), targetLabel: 'Thursday 3 December', occasion: 'INTERVIEW' });
    check('Thursday: "gives no garment colour for Jupiter" (gap stated, not filled)', g.traditions[0].text === 'Thursday is Guruvara, named for Jupiter. The Phaladeepika gives no garment colour for Jupiter.');
    check('interview occasion note', g.occasionNote === 'No tradition here links colour to how the interview goes.');
    const p = g.practical as { heading: string; notes: string[]; closingLine: string; preferenceLine: string | null };
    check('practical block: heading, SR-29 notes, closing line, no preference line', p.heading === 'Practical dress notes — general practice, not tradition' && p.notes.length === 3 && /Business professional/.test(p.notes[0]) && /minimal jewellery/.test(p.notes[1]) && p.closingLine === 'Your own comfort, culture and the event’s expectations come first.' && p.preferenceLine === null);
    check('practical notes never mention a planet, number or tradition', !/\b(sun|moon|mars|mercury|jupiter|venus|saturn|number|cheiro|phaladeepika|tradition(?!al)|vara)\b/i.test(p.notes.join(' ')));
    check('banned language absent', !BANNED.test(allText(g)));
  }
  {
    // Friday 11 Dec 2026 business meeting: vara Venus + Indian table Venus -> same planet.
    const g = buildStyleGuidance({ birthDate: ASHA, today: TODAY, varaName: varaNameForCivilDate(d(2026, 12, 11)), occasion: 'BUSINESS_MEETING' });
    check('Friday: "Two rows here come from the same planet, Venus."', g.conflictSummary === 'Two rows here come from the same planet, Venus.');
  }
  {
    // Sunday 24 Jan 2027 wedding guest: Sun red vs blues vs variegated; invitation note only.
    const g = buildStyleGuidance({ birthDate: ASHA, today: TODAY, varaName: varaNameForCivilDate(d(2027, 1, 24)), occasion: 'WEDDING_GUEST', statedPreference: true });
    check('Sunday: Sun red row', /Sunday is Ravivara, named for the Sun; the Phaladeepika describes the Sun's garment as red\./.test(g.traditions[0].text));
    const p = g.practical as { notes: string[]; preferenceLine: string | null };
    check('wedding: invitation dress code only; stated preference acknowledged', eq(p.notes, ['Follow the dress code on the invitation; if none is given, ask the hosts.']) && /don’t replace it/.test(p.preferenceLine ?? ''));
  }
  {
    // Saturday travel: general-practice travel notes (owner decision), Saturn black.
    const g = buildStyleGuidance({ birthDate: ASHA, today: TODAY, varaName: varaNameForCivilDate(d(2027, 1, 23)), occasion: 'TRAVEL' });
    const p = g.practical as { notes: string[]; sourceIds: string[] };
    check('travel: practical notes present, marked general practice', p.notes.length === 2 && eq(p.sourceIds, ['AURA_GENERAL']) && /Saturn's garment as black/.test(g.traditions[0].text));
  }
  {
    const g = buildStyleGuidance({ birthDate: ASHA, today: TODAY, occasion: 'EVERYDAY' });
    check('everyday: practical absent with a plain explanation; no weekday row without a date', 'absent' in (g.practical ?? {}) && g.traditions.every((r) => r.tradition !== 'VARA') && g.civilMidnightNote === null);
  }
  {
    // Birth numbers 4 and 7 (D3 option B): link shown, garment colour gap explicit.
    const g4 = buildStyleGuidance({ birthDate: d(1990, 1, 4), today: TODAY });
    const g7 = buildStyleGuidance({ birthDate: d(1990, 1, 7), today: TODAY });
    check('birth number 4: Cheiro + Rahu link with explicit gap', eq(g4.traditions.map((r) => r.tradition), ['CHEIRO', 'INDIAN_PLANET_TABLE']) && g4.traditions[1].text === 'In the Indian planet table, 4 is linked with Rahu. Aura doesn’t show a garment colour for Rahu.');
    check('birth number 7: Cheiro + Ketu link with explicit gap', eq(g7.traditions.map((r) => r.tradition), ['CHEIRO', 'INDIAN_PLANET_TABLE']) && g7.traditions[1].text === 'In the Indian planet table, 7 is linked with Ketu. Aura doesn’t show a garment colour for Ketu.');
    // Birth number 3 -> Jupiter: Indian-table row states the gap.
    const g3 = buildStyleGuidance({ birthDate: d(1990, 1, 3), today: TODAY });
    check('birth number 3: Jupiter gap stated', /gives no garment colour for Jupiter/.test(g3.traditions[1].text));
    // Birth number 2 on Monday: vara Moon + Indian Moon -> same planet.
    const g2 = buildStyleGuidance({ birthDate: d(1990, 1, 2), today: TODAY, varaName: 'Somavara' });
    check('birth number 2 on Monday: same planet Moon', g2.conflictSummary === 'Two rows here come from the same planet, Moon.');
  }
  {
    const g = buildStyleGuidance({ today: TODAY, varaName: 'Somavara' });
    check('no birth date: weekday row only', g.traditions.length === 1 && g.traditions[0].tradition === 'VARA');
    check('summariseConflicts: single row -> null', summariseConflicts(g.traditions) === null);
  }
  check('deterministic', JSON.stringify(buildStyleGuidance({ birthDate: ASHA, today: TODAY, varaName: 'Somavara', occasion: 'INTERVIEW' })) === JSON.stringify(buildStyleGuidance({ birthDate: ASHA, today: TODAY, varaName: 'Somavara', occasion: 'INTERVIEW' })));
  {
    // Exhaustive banned-language sweep over every number x weekday x occasion.
    let ok = true;
    for (let n = 1; n <= 9; n++) for (const v of VARA_ORDER) for (const o of ['INTERVIEW', 'BUSINESS_MEETING', 'WEDDING_GUEST', 'TRAVEL', 'EVERYDAY'] as const) {
      const g = buildStyleGuidance({ birthDate: d(1990, 1, n), today: TODAY, varaName: v, occasion: o, statedPreference: true });
      // Every source on a tradition row is RD, except the weekday-name general reference GEN-VARA (R5), which never stands alone.
      if (BANNED.test(allText(g)) || g.traditions.some((r) => !r.sourceIds.every((s) => STYLE_SOURCES[s] && (STYLE_SOURCES[s].status === 'RD' || s === 'GEN-VARA')) || !r.sourceIds.some((s) => STYLE_SOURCES[s].status === 'RD'))) ok = false;
    }
    check('9 numbers x 7 weekdays x 5 occasions: no banned language; tradition rows cite RD sources only (plus GEN-VARA beside SR-15)', ok);
    check('verification minor 3: Indian-table rows cite the table source NUM-SR-06; Rahu/Ketu rows cite no Phaladeepika', [1, 2, 3, 5, 6, 8, 9].every((n) => eq(buildStyleGuidance({ birthDate: d(1990, 1, n), today: TODAY }).traditions[1].sourceIds, ['NUM-SR-06', 'SR-15'])) && [4, 7].every((n) => eq(buildStyleGuidance({ birthDate: d(1990, 1, n), today: TODAY }).traditions[1].sourceIds, ['NUM-SR-06'])));
  }

  // ------------------------------------------------------------
  console.log('\n== Not used (S-D8) ==');
  {
    const src = fs.readFileSync(path.join(__dirname, '../packages/numerology/src/styleContent.ts'), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    check('style code reads only indian.psychic from the profile (no destiny, Pythagorean, cycles, Lo Shu, names)', /profile\.indian\.psychic/.test(code) && !/\.destiny\b|\.pythagorean\b|\.cycles\b|\.loShu\b|names\s*:/.test(code));
  }

  // ------------------------------------------------------------
  console.log('\n== Home line (A3 only) ==');
  check('Monday line', buildDailyStyleLine('Somavara')?.text === 'Monday is Somavara, named for the Moon; the Phaladeepika gives the Moon a white garment.');
  check('Friday line (compact, no gloss)', buildDailyStyleLine('Shukravara')?.text === 'Friday is Shukravara, named for Venus; the Phaladeepika gives Venus a variegated garment.');
  check('Thursday -> no line (no sourced garment colour)', buildDailyStyleLine('Guruvara') === null);
  check('unknown vara -> no line', buildDailyStyleLine('Notavara') === null && buildDailyStyleLine(undefined) === null);
  check('every Home line <= 110 characters', VARA_ORDER.every((v) => !buildDailyStyleLine(v) || buildDailyStyleLine(v)!.text.length <= 110));

  // ------------------------------------------------------------
  console.log('\n== Gemstones: education only ==');
  check('education text: no prescription, no "next the skin", no wear instruction', !BANNED.test(GEMSTONE_EDUCATION.paragraphs.join(' ')) && !/\bwear\b/i.test(GEMSTONE_EDUCATION.paragraphs.join(' ')) && GEMSTONE_EDUCATION.paragraphs[1] === GEMSTONE_CAVEAT);
  check('R3: caveat attributed to some practitioners (exact owner wording)', GEMSTONE_CAVEAT === 'Some Jyotiṣa practitioners recommend considering the full birth chart before choosing a gemstone. Aura does not recommend personalised gemstones.');
  check('R3: E1 cites the practitioner sources (SR-18 read, SR-19 snippets)', eq(GEMSTONE_EDUCATION.sourceIds, ['SR-13', 'SR-15', 'SR-18', 'SR-19']) && STYLE_SOURCES['SR-18'].status === 'RD' && STYLE_SOURCES['SR-19'].status === 'RS');
  check('R4: gemstone reply = caveat + Explore pointer that promises no stone list', GEMSTONE_QUESTION_REPLY === `${GEMSTONE_CAVEAT} Explore → Numerology explains how traditions differ on stones.` && !BANNED.test(GEMSTONE_QUESTION_REPLY) && !/what traditions associate with stones/.test(GEMSTONE_QUESTION_REPLY));

  // ------------------------------------------------------------
  console.log('\n== Gate ==');
  const status = JSON.parse(fs.readFileSync(path.join(__dirname, '../packages/numerology/src/style-review-status.json'), 'utf8'));
  // AURA-STYLE-ACTIVATION-01: activated with the Product Owner record (not scholarly review, not legal clearance).
  check('shipped style review status is APPROVED by the Product Owner with explicit non-claims', status.status === 'APPROVED' && isStyleGuidanceAvailable(status.status, 'production') === true && status.approvedBy?.reviewer === 'Product Owner' && status.approvedBy?.role === 'PRODUCT_OWNER_EDITORIAL_AND_CULTURAL_REVIEW' && status.approvedBy?.licensingRole === 'PRODUCT_OWNER_LICENSING_RISK_ACCEPTANCE' && status.approvedBy?.independentScholarlyReview === false && status.approvedBy?.professionalLegalClearance === false && status.approvedBy?.contentVersion === STYLE_IDS.BUNDLE && status.approvedBy?.approvedTextCount === 68);
  check('PENDING + production -> unavailable; development -> available; APPROVED -> available', !isStyleGuidanceAvailable('PENDING', 'production') && isStyleGuidanceAvailable('PENDING', 'development') && isStyleGuidanceAvailable('APPROVED', 'production'));
  check('fail closed at runtime: unrecognised or lower-case status in production -> unavailable', !isStyleGuidanceAvailable('approved', 'production') && !isStyleGuidanceAvailable('', 'production') && !isStyleGuidanceAvailable('LIVE', 'production'));

  // ------------------------------------------------------------
  console.log('\n== Ask Aura parsing hints ==');
  const NOW = new Date('2026-12-01T06:00:00.000Z');
  const parse = (t: string) => parseAskAuraRequest(t, { now: NOW, timezone: 'Asia/Kolkata' });
  check('occasion detection', detectStyleOccasion('what should i wear to my interview') === 'INTERVIEW' && detectStyleOccasion('outfit for a client meeting') === 'BUSINESS_MEETING' && detectStyleOccasion('what to wear for the wedding') === 'WEDDING_GUEST' && detectStyleOccasion('what to wear on my flight') === 'TRAVEL' && detectStyleOccasion('what colour should i wear today') === 'EVERYDAY');
  check('stated preference detection', detectStatedPreference("I'll be wearing a sari, what colour?") && detectStatedPreference('dress code is smart casual') && !detectStatedPreference('what should i wear'));
  check('day detection', eq(detectStyleDay('what should i wear today'), { kind: 'TODAY' }) && eq(detectStyleDay('what to wear tomorrow'), { kind: 'TOMORROW' }) && eq(detectStyleDay('interview on thursday'), { kind: 'WEEKDAY', weekday: 4 }) && eq(detectStyleDay('this weekend outfit'), { kind: 'RANGE' }) && eq(detectStyleDay('what should i wear'), { kind: 'UNSPECIFIED' }) && eq(detectStyleDay('wear on 2026-12-24'), { kind: 'DATE', date: '2026-12-24' }));
  check('"Which gemstone should I wear?" -> STYLE_QUESTION / GEMSTONE', parse('Which gemstone should I wear?').nonTimingTopic === 'GEMSTONE');
  check('"Which gemstone should I buy?" -> OUT_OF_SCOPE (purchase)', parse('Which gemstone should I buy?').intent === 'OUT_OF_SCOPE');
  {
    const p = parse('What should I wear to my interview on Thursday?');
    check('interview Thursday: hints carried as enums only (no prompt text)', p.styleOccasion === 'INTERVIEW' && eq(p.styleDay, { kind: 'WEEKDAY', weekday: 4 }) && !JSON.stringify(p).includes('interview on'));
    check('resolveStyleTargetDate: Thursday after Tue 1 Dec -> 3 Dec 2026', eq(resolveStyleTargetDate(p, TODAY), d(2026, 12, 3)));
    check('resolveStyleTargetDate: same weekday -> today; range -> undefined', eq(resolveStyleTargetDate({ ...p, styleDay: { kind: 'WEEKDAY', weekday: 2 } }, TODAY), TODAY) && resolveStyleTargetDate({ ...p, styleDay: { kind: 'RANGE' } }, TODAY) === undefined);
  }

  // ------------------------------------------------------------
  console.log('\n== Ask Aura handler (gate open in non-production) ==');
  const baseUser = {
    id: 'style-test', email: 'style@example.com', cityName: 'Chennai', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata', createdAt: NOW,
    birthDate: new Date('1988-05-24T00:00:00.000Z'), birthTime: '08:30', birthCityName: 'Chennai', birthLatitude: 13.08, birthLongitude: 80.27, birthTimezone: 'Asia/Kolkata',
    remindersEnabled: true, reminderLeadMinutes: 15, dayBuilderEnabled: true, dayBuilderMutedGroups: [], dayBuilderPriorities: [], dayBuilderPriorityPersonIds: [], dayBuilderPrioritiesPromptDismissed: true,
  };
  const deps = (user: Record<string, unknown>): AskAuraOrchestratorDeps => ({ userId: 'style-test', user: user as unknown as User, context: { now: NOW, latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata', tzOffsetMinutes: 330 }, activeWindow: 'NEUTRAL' });
  {
    const r = await orchestrateAskAura(parse('What should I wear to my interview on Thursday?'), deps(baseUser));
    const g = (r.cards ?? [])[0]?.guidance as StyleGuidance;
    check('interview Thursday: STYLE_GUIDANCE card with Jupiter gap + Cheiro 6 + Venus rows', r.cards?.[0]?.type === 'STYLE_GUIDANCE' && g.traditions.length === 3 && /Guruvara/.test(g.traditions[0].text));
    check('based on Thursday 3 December and "interview"', g.basedOn === 'Based on your birth date (birth number 6), Thursday 3 December, "interview".');
    check('no timing window, Plan action or "You can"', !r.actions && !/you can\b/i.test(r.message));
  }
  {
    const r = await orchestrateAskAura(parse('What colour should I wear today?'), deps({ ...baseUser, birthDate: null }));
    const g = (r.cards ?? [])[0]?.guidance as StyleGuidance;
    check('no stored birth date: weekday row only + prompt to add birth date', g.traditions.length === 1 && g.traditions[0].tradition === 'VARA' && /Add your birth date/.test(r.message));
  }
  {
    const r = await orchestrateAskAura(parse('What colour should I wear today?'), deps({ ...baseUser, timezone: 'Not/AZone' }));
    const g = (r.cards ?? [])[0]?.guidance as StyleGuidance;
    check('invalid time zone: no weekday row, never a UTC fallback', g.traditions.every((x) => x.tradition !== 'VARA') && g.civilMidnightNote === null);
  }
  {
    const r = await orchestrateAskAura(parse('Which gemstone should I wear?'), deps(baseUser));
    check('gemstone question: education reply, no card, no personal row', r.message === GEMSTONE_QUESTION_REPLY && !r.cards);
  }

  // ------------------------------------------------------------
  console.log('\n== Verification 53010 follow-ups ==');
  {
    // Minor 1: tampered echoed context values are ignored, never rendered.
    const g = buildStyleGuidance({ today: TODAY, occasion: 'constructor' as never });
    const g2 = buildStyleGuidance({ today: TODAY, occasion: 'BOGUS' as never });
    check('unknown occasion values ("constructor", "BOGUS") are ignored', g.practical === null && g.occasionNote === null && g2.practical === null && !/undefined|function|native code/.test(JSON.stringify([g, g2])));
    const p = parse('What should I wear on Thursday?');
    check('out-of-range weekday hint is ignored', resolveStyleTargetDate({ ...p, styleDay: { kind: 'WEEKDAY', weekday: 9 } }, TODAY) === undefined && resolveStyleTargetDate({ ...p, styleDay: { kind: 'WEEKDAY', weekday: 1.5 } }, TODAY) === undefined);
    const r = await orchestrateAskAura({ ...p, styleOccasion: 'constructor' as never, styleDay: { kind: 'WEEKDAY', weekday: -3 } }, deps(baseUser));
    check('tampered follow-up context still returns a clean STYLE_GUIDANCE card', r.cards?.[0]?.type === 'STYLE_GUIDANCE' && !/undefined|function|native code/.test(JSON.stringify(r)));
  }
  {
    // Minor 2: a stated preference is acknowledged on an ordinary day too.
    const g = buildStyleGuidance({ today: TODAY, occasion: 'EVERYDAY', statedPreference: true });
    check('ordinary day + stated preference: acknowledged without "these notes" (R2)', 'absent' in (g.practical ?? {}) && (g.practical as { preferenceLine: string | null }).preferenceLine === PREFERENCE_FIRST_LINE && !/these notes/.test(PREFERENCE_FIRST_LINE));
  }
  {
    // Minor 3: gemstone question while the gate is closed gets gemstone wording, not clothing wording.
    const env = process.env as Record<string, string | undefined>;
    const prev = env.NODE_ENV;
    const prevGate = STYLE_REVIEW.status;
    env.NODE_ENV = 'production';
    STYLE_REVIEW.status = 'PENDING'; // simulate a closed gate (the shipped gate is APPROVED since ACTIVATION-01)
    let r: Awaited<ReturnType<typeof orchestrateAskAura>>;
    try { r = await orchestrateAskAura(parse('What is my birthstone?'), deps(baseUser)); } finally { STYLE_REVIEW.status = prevGate; }
    env.NODE_ENV = prev;
    check('gate closed: gemstone question gets gemstone wording (no clothing copy, no style card)', r.message === GEMSTONE_GATE_CLOSED_MESSAGE && !/clothing|what to wear/i.test(r.message) && !(r.cards ?? []).some((c) => c.type === 'STYLE_GUIDANCE'));
  }

  // ------------------------------------------------------------
  console.log('\n== 53029-R1 content corrections ==');
  {
    // All nine birth numbers, hand-checked against Cheiro ch. XXVII pp. 137-138 page images and Phaladeepika ch. II.
    const CHEIRO_EXPECTED: Record<number, string> = {
      1: 'browns, yellows and golds',
      2: 'greens, cream and white',
      3: 'mauve, violet and lilac',
      4: '"electric" blues, greys and half-shades',
      5: 'light shades, light grey and white',
      6: 'shades of blue, from light blue to navy',
      7: 'pale greens, white, yellow, gold and pastel shades',
      8: 'dark grey, dark blue, purple and black',
      9: 'reds, rose, crimson, pink and red-purple',
    };
    const INDIAN_EXPECTED: Record<number, string> = {
      1: "In the Indian planet table, 1 is linked with Sun; the Phaladeepika describes Sun's garment as red.",
      2: "In the Indian planet table, 2 is linked with Moon; the Phaladeepika describes Moon's garment as white.",
      3: 'In the Indian planet table, 3 is linked with Jupiter; the Phaladeepika gives no garment colour for Jupiter.',
      4: 'In the Indian planet table, 4 is linked with Rahu. Aura doesn’t show a garment colour for Rahu.',
      5: "In the Indian planet table, 5 is linked with Mercury; the Phaladeepika describes Mercury's garment as green.",
      6: "In the Indian planet table, 6 is linked with Venus; the Phaladeepika describes Venus's garment as variegated (many-coloured).",
      7: 'In the Indian planet table, 7 is linked with Ketu. Aura doesn’t show a garment colour for Ketu.',
      8: "In the Indian planet table, 8 is linked with Saturn; the Phaladeepika describes Saturn's garment as black.",
      9: "In the Indian planet table, 9 is linked with Mars; the Phaladeepika describes Mars's garment as red.",
    };
    const EXPLORE_SUMMARY: Record<number, string> = {
      1: 'These rows name different colours.', // browns/yellows/golds vs red
      2: 'More than one row here mentions green.', // greens, cream, white vs white? -> see below
      3: 'Only one row here names a colour.',
      4: 'Only one row here names a colour.',
      5: 'These rows name different colours.',
      6: 'These rows name different colours.',
      7: 'Only one row here names a colour.',
      8: 'More than one row here mentions black.',
      9: 'More than one row here mentions red.',
    };
    EXPLORE_SUMMARY[2] = 'More than one row here mentions white.';
    for (let n = 1; n <= 9; n++) {
      const g = buildStyleGuidance({ birthDate: d(1990, 1, n), today: TODAY });
      check(`birth number ${n}: Cheiro row`, g.traditions[0].text === `In Cheiro's tradition (Book of Numbers, 1926), birth number ${n} is associated with ${CHEIRO_EXPECTED[n]}.` && CHEIRO_PRINCIPAL_COLOURS[n] === CHEIRO_EXPECTED[n]);
      check(`birth number ${n}: Indian-table row`, g.traditions[1]?.text === INDIAN_EXPECTED[n] && g.traditions.length === 2);
      check(`birth number ${n}: Explore summary "${EXPLORE_SUMMARY[n]}"`, g.conflictSummary === EXPLORE_SUMMARY[n]);
    }
    check('R1: Cheiro 9 includes red-purple', /red-purple/.test(CHEIRO_PRINCIPAL_COLOURS[9]));
  }
  {
    // All seven weekdays: Ask Aura/Explore row text and the compact Home line.
    const ROW: Record<string, string> = {
      Ravivara: "Sunday is Ravivara, named for the Sun; the Phaladeepika describes the Sun's garment as red.",
      Somavara: "Monday is Somavara, named for the Moon; the Phaladeepika describes the Moon's garment as white.",
      Mangalavara: "Tuesday is Mangalavara, named for Mars; the Phaladeepika describes Mars's garment as red.",
      Budhavara: "Wednesday is Budhavara, named for Mercury; the Phaladeepika describes Mercury's garment as green.",
      Guruvara: 'Thursday is Guruvara, named for Jupiter. The Phaladeepika gives no garment colour for Jupiter.',
      Shukravara: "Friday is Shukravara, named for Venus; the Phaladeepika describes Venus's garment as variegated (many-coloured).",
      Shanivara: "Saturday is Shanivara, named for Saturn; the Phaladeepika describes Saturn's garment as black.",
    };
    const HOME: Record<string, string | null> = {
      Ravivara: 'Sunday is Ravivara, named for the Sun; the Phaladeepika gives the Sun a red garment.',
      Somavara: 'Monday is Somavara, named for the Moon; the Phaladeepika gives the Moon a white garment.',
      Mangalavara: 'Tuesday is Mangalavara, named for Mars; the Phaladeepika gives Mars a red garment.',
      Budhavara: 'Wednesday is Budhavara, named for Mercury; the Phaladeepika gives Mercury a green garment.',
      Guruvara: null,
      Shukravara: 'Friday is Shukravara, named for Venus; the Phaladeepika gives Venus a variegated garment.',
      Shanivara: 'Saturday is Shanivara, named for Saturn; the Phaladeepika gives Saturn a black garment.',
    };
    for (const v of VARA_ORDER) {
      const g = buildStyleGuidance({ today: TODAY, varaName: v });
      check(`${v}: row text, GEN-VARA + SR-15 sources, civil-midnight note`, g.traditions[0].text === ROW[v] && eq(g.traditions[0].sourceIds, ['GEN-VARA', 'SR-15']) && g.civilMidnightNote === CIVIL_MIDNIGHT_NOTE);
      const line = buildDailyStyleLine(v);
      check(`${v}: Home line`, (line?.text ?? null) === HOME[v] && (!line || (line.text.length <= 110 && eq(line.sourceIds, ['GEN-VARA', 'SR-15']))));
    }
  }
  {
    // R5: Aura's own codebase is never a source.
    check('R5: no SR-21 (Aura codebase) in STYLE_SOURCES; no citation names the codebase', !STYLE_SOURCES['SR-21'] && !/codebase|aura code/i.test(JSON.stringify(STYLE_SOURCES)));
    check('R5: weekday names cited as general reference', STYLE_SOURCES['GEN-VARA'].status === 'GENERAL_REFERENCE');
  }
  {
    // R7: different, matching and missing.
    const at = (n: number, v: string) => buildStyleGuidance({ birthDate: d(1990, 1, n), today: TODAY, varaName: v }).conflictSummary;
    check('R7 different: Monday + 6', at(6, 'Somavara') === 'These rows name different colours.');
    check('R7 matching: Sunday + 9 (red in all three rows)', at(9, 'Ravivara') === 'More than one row here mentions red.');
    check('R7 missing: Thursday + 4 (Jupiter gap, Rahu gap)', at(4, 'Guruvara') === 'Only one row here names a colour.');
    check('R7 same planet + missing: Thursday + 3', at(3, 'Guruvara') === 'Two rows here come from the same planet, Jupiter. Two rows give no colour.');
    check('R7 different + missing: Thursday + 6 (verification 53029-R1 #1)', at(6, 'Guruvara') === 'Two rows name different colours; one gives no colour.');
    check('R7 different + missing: Thursday + 1 and Monday + 4', at(1, 'Guruvara') === 'Two rows name different colours; one gives no colour.' && at(4, 'Somavara') === 'Two rows name different colours; one gives no colour.');
    check('R7 same planet: Friday + 6 unchanged', at(6, 'Shukravara') === 'Two rows here come from the same planet, Venus.');
    check('R7 never says "traditions" about rows from one text', !/tradition/i.test(String(at(9, 'Ravivara')) + String(at(6, 'Somavara'))));
    let ok = true;
    for (let n = 1; n <= 9; n++) for (const v of VARA_ORDER) {
      const sum = at(n, v) ?? '';
      const g = buildStyleGuidance({ birthDate: d(1990, 1, n), today: TODAY, varaName: v });
      const coloured = g.traditions.filter((r) => r.colourWords.length > 0).length;
      const none = g.traditions.length - coloured;
      // Truth conditions: "These rows name different colours." only when every row names a colour;
      // a "gives no colour" tail exactly when some row names none (except "Only one row..." which implies it).
      if (sum === 'These rows name different colours.' && none > 0) ok = false;
      if (/no colour/.test(sum) !== (none > 0 && sum !== 'Only one row here names a colour.')) ok = false;
      if (sum === 'Only one row here names a colour.' && coloured !== 1) ok = false;
      if (!/^(Two rows here come from the same planet, \w+\.( (One row gives|Two rows give) no colour\.)?|More than one row here mentions \w+(; one gives no colour)?\.|These rows name different colours\.|Two rows name different colours; one gives no colour\.|Only one row here names a colour\.)$/.test(sum)) ok = false;
    }
    check('R7: every number x weekday summary is a fixed template and true for the rows shown', ok);
  }
  {
    // All supported occasions.
    const occ = (o: 'INTERVIEW' | 'BUSINESS_MEETING' | 'WEDDING_GUEST' | 'TRAVEL' | 'EVERYDAY', pref = false) => buildStyleGuidance({ birthDate: ASHA, today: TODAY, varaName: 'Somavara', occasion: o, statedPreference: pref });
    check('occasion notes: interview / business meeting / wedding / trip; none on everyday', occ('INTERVIEW').occasionNote === 'No tradition here links colour to how the interview goes.' && occ('BUSINESS_MEETING').occasionNote === 'No tradition here links colour to how the business meeting goes.' && occ('WEDDING_GUEST').occasionNote === 'No tradition here links colour to how the wedding goes.' && occ('TRAVEL').occasionNote === 'No tradition here links colour to how the trip goes.' && occ('EVERYDAY').occasionNote === null);
    for (const o of ['INTERVIEW', 'BUSINESS_MEETING', 'WEDDING_GUEST', 'TRAVEL'] as const) {
      const p = occ(o, true).practical as { notes: string[]; preferenceLine: string | null; closingLine: string };
      check(`${o}: notes + closing line + "don't replace it" preference line`, p.notes.length > 0 && p.closingLine === 'Your own comfort, culture and the event’s expectations come first.' && p.preferenceLine === NO_PREFERENCE_OVERRIDE_LINE && (occ(o).practical as { preferenceLine: string | null }).preferenceLine === null);
    }
    const e = occ('EVERYDAY', true).practical as { absent: string; preferenceLine: string | null };
    check('EVERYDAY: absent line + R2 preference line', e.absent === 'No practical notes are needed for an ordinary day. Wear what is comfortable and right for your plans.' && e.preferenceLine === 'You mentioned your own preference or dress code; it comes first.');
  }
  {
    // R9.
    // Verification minor 2: no reason is stated, because an invalid time zone also drops a stored birth date.
    check('R9: fallback wording states no (possibly false) reason', buildStyleGuidance({ today: TODAY }).basedOn === 'Nothing personal was used.');
    check('ids bumped where wording changed', STYLE_IDS.BUNDLE === 'NUM_STYLE_GUIDANCE_V2' && STYLE_IDS.CHEIRO_PRINCIPAL_COLOUR === 'NUM_STYLE_CHEIRO_PRINCIPAL_COLOUR_V2' && STYLE_IDS.INDIAN_TABLE_GARMENT === 'NUM_STYLE_INDIAN_TABLE_GARMENT_V2' && STYLE_IDS.PRACTICAL_OCCASION === 'NUM_STYLE_PRACTICAL_OCCASION_V2' && STYLE_IDS.EDU_GEMSTONE === 'NUM_STYLE_EDU_GEMSTONE_V2' && STYLE_IDS.VARA_LORD_GARMENT === 'NUM_STYLE_VARA_LORD_GARMENT_V2');
  }
  {
    // D3: Rahu/Ketu consistent with the activated Numerology reading.
    const label = (v: number) => PUBLISHED_INTERPRETATIONS.filter((e) => e.value === v && e.planetLabel).map((e) => e.planetLabel);
    check('Numerology labels 4 Rahu and 7 Ketu (Indian table); Style names the same planets', label(4).length > 0 && label(4).every((l) => l === 'Rahu (in the Indian numerology planet table)') && label(7).length > 0 && label(7).every((l) => l === 'Ketu (in the Indian numerology planet table)') && buildStyleGuidance({ birthDate: d(1990, 1, 4), today: TODAY }).traditions[1].planet === 'Rahu' && buildStyleGuidance({ birthDate: d(1990, 1, 7), today: TODAY }).traditions[1].planet === 'Ketu');
    let same = true;
    for (let n = 1; n <= 9; n++) {
      const l = label(n)[0];
      const p = buildStyleGuidance({ birthDate: d(1990, 1, n), today: TODAY }).traditions[1].planet;
      if (!l || !l.startsWith(`${p} (`)) same = false;
    }
    check('all nine birth numbers: Style planet equals the Numerology planet label', same);
    check('no Rahu/Ketu colour words anywhere (X1: no "old garment", "smoky")', !/old garment|smoky/i.test(JSON.stringify([4, 7].map((n) => buildStyleGuidance({ birthDate: d(1990, 1, n), today: TODAY, varaName: 'Shanivara' })))));
  }
  {
    // Before sunrise: the weekday follows the calendar date (civil midnight) and the note says so.
    const early = new Date('2026-12-06T19:30:00.000Z'); // 01:00 IST Monday 7 Dec, before sunrise
    const late = new Date('2026-12-06T18:29:00.000Z'); // 23:59 IST Sunday 6 Dec
    const p = (now: Date) => parseAskAuraRequest('What colour should I wear today?', { now, timezone: 'Asia/Kolkata' });
    const dep = (now: Date): AskAuraOrchestratorDeps => ({ ...deps(baseUser), context: { ...deps(baseUser).context, now } });
    const r1 = await orchestrateAskAura(p(early), dep(early));
    const r2 = await orchestrateAskAura(p(late), dep(late));
    const g1 = r1.cards?.[0]?.guidance as StyleGuidance;
    const g2 = r2.cards?.[0]?.guidance as StyleGuidance;
    check('01:00 IST Monday (before sunrise): Monday row + civil-midnight note', /^Monday is Somavara/.test(g1.traditions[0].text) && g1.civilMidnightNote === CIVIL_MIDNIGHT_NOTE && /before sunrise it may differ/.test(CIVIL_MIDNIGHT_NOTE));
    check('23:59 IST Sunday: Sunday row', /^Sunday is Ravivara/.test(g2.traditions[0].text));
  }
  {
    // Ungated replies and production exclusion (gate PENDING + NODE_ENV=production).
    const env = process.env as Record<string, string | undefined>;
    const prev = env.NODE_ENV;
    const prevGate = STYLE_REVIEW.status;
    env.NODE_ENV = 'production';
    STYLE_REVIEW.status = 'PENDING'; // simulate a closed gate (the shipped gate is APPROVED since ACTIVATION-01)
    type Reply = Awaited<ReturnType<typeof orchestrateAskAura>>;
    let gem: Reply, wear: Reply, car: Reply, lucky: Reply;
    try {
      gem = await orchestrateAskAura(parse('Which gemstone should I wear?'), deps(baseUser));
      wear = await orchestrateAskAura(parse('What colour should I wear today?'), deps(baseUser));
      car = await orchestrateAskAura(parse('What colour car should I buy?'), deps(baseUser));
      lucky = await orchestrateAskAura(parse('Is 7 my lucky number?'), deps(baseUser));
    } finally {
      STYLE_REVIEW.status = prevGate;
    }
    // AURA-STYLE-ACTIVATION-01: with the shipped (APPROVED) gate, production serves the reviewed guidance.
    const wearOpen = await orchestrateAskAura(parse('What colour should I wear today?'), deps(baseUser));
    const gemOpen = await orchestrateAskAura(parse('Which gemstone should I wear?'), deps(baseUser));
    const luckyOpen = await orchestrateAskAura(parse('Is 7 my lucky number?'), deps(baseUser));
    env.NODE_ENV = prev;
    check('production + APPROVED: clothing question gets the reviewed Style card', (wearOpen.cards ?? []).some((c) => c.type === 'STYLE_GUIDANCE' && (c as unknown as { guidance: StyleGuidance }).guidance.id === STYLE_IDS.BUNDLE));
    check('production + APPROVED: gemstone question gets caveat + Explore pointer, no stone, no card', gemOpen.message === GEMSTONE_QUESTION_REPLY && !(gemOpen.cards ?? []).some((c) => c.type === 'STYLE_GUIDANCE') && !/ruby|pearl|sapphire|emerald|diamond/i.test(gemOpen.message));
    check('production + APPROVED: lucky question still gets the out-of-scope reply', luckyOpen.message === NON_TIMING_MESSAGES.OUT_OF_SCOPE_LUCKY);
    check('ungated gemstone reply = R3 caveat, no card, no stone, no Explore pointer', gem.message === GEMSTONE_CAVEAT && GEMSTONE_GATE_CLOSED_MESSAGE === GEMSTONE_CAVEAT && !(gem.cards ?? []).some((c) => c.type === 'STYLE_GUIDANCE') && !/ruby|pearl|sapphire|emerald|diamond|Explore/i.test(gem.message));
    check('production + PENDING: no style card or tradition text', wear.message === NON_TIMING_MESSAGES.STYLE_QUESTION && !(wear.cards ?? []).some((c) => c.type === 'STYLE_GUIDANCE') && !/Phaladeepika|Cheiro/.test(JSON.stringify(wear)));
    check('ungated colour-of-object reply unchanged', car.message === NON_TIMING_MESSAGES.OUT_OF_SCOPE_COLOUR && !(car.cards ?? []).some((c) => c.type === 'STYLE_GUIDANCE'));
    check('R8: lucky reply has no "favourable"', lucky.message === "Aura doesn't label anything as lucky or unlucky. I can help you find a good time for something you're planning, or explain today's Panchang." && !/favou?rable/i.test(lucky.message));
    // "buy" is allowed here: these replies redirect purchases to timing ("When should I buy a car?").
    check('R8: no ungated non-timing reply uses outcome words (favourable, auspicious, brings, success...)', Object.entries(NON_TIMING_MESSAGES).every(([k, m]) => !/\b(favou?rable|auspicious|inauspicious|brings|attracts|boosts|success|protects|remed(y|ies)|guarantee)\b/i.test(m) && (k === 'OUT_OF_SCOPE_LUCKY' || !/\blucky\b/i.test(m))));
  }

  console.log(`\n${count} checks`);
  if (!allPassed) {
    console.log('STYLE GUIDANCE: FAILURES');
    process.exit(1);
  }
  console.log('ALL STYLE GUIDANCE CHECKS PASSED');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
