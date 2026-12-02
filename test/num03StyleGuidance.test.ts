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
  GEMSTONE_EDUCATION,
  GEMSTONE_QUESTION_REPLY,
  isStyleGuidanceAvailable,
  type StyleGuidance,
} from '../packages/numerology/src';
import { VARA_NAMES, getVara } from '../packages/vedic/src/panchangElements';
import { parseAskAuraRequest, detectStyleDay, detectStyleOccasion, detectStatedPreference } from '../packages/recommendation/src/askAuraIntent';
import { orchestrateAskAura, resolveStyleTargetDate, AskAuraOrchestratorDeps, GEMSTONE_GATE_CLOSED_MESSAGE } from '../apps/web/lib/askAuraOrchestrator';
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
  check('no Rahu/Ketu anywhere in the style tables (C1-2)', !/rahu|ketu/i.test(JSON.stringify({ PHALADEEPIKA_GARMENT, VARA_LORDS })));
  check('every source id used exists in STYLE_SOURCES', Object.values(PRACTICAL_NOTES).every((e) => !e || e.sourceIds.every((s) => STYLE_SOURCES[s])) && GEMSTONE_EDUCATION.sourceIds.every((s) => STYLE_SOURCES[s]));
  check('practical notes: interview SR-29, meeting/wedding SR-28, travel general practice, everyday none', eq(PRACTICAL_NOTES.INTERVIEW!.sourceIds, ['SR-29']) && eq(PRACTICAL_NOTES.BUSINESS_MEETING!.sourceIds, ['SR-28']) && eq(PRACTICAL_NOTES.WEDDING_GUEST!.sourceIds, ['SR-28']) && eq(PRACTICAL_NOTES.TRAVEL!.sourceIds, ['AURA_GENERAL']) && PRACTICAL_NOTES.EVERYDAY === null);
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
    check('conflict summary: different colours (no ranking)', g.conflictSummary === 'These traditions describe different colours.');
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
    // Birth numbers 4 and 7: Cheiro row shown; Indian-table (Rahu/Ketu) row hidden (C1-2).
    const g4 = buildStyleGuidance({ birthDate: d(1990, 1, 4), today: TODAY });
    const g7 = buildStyleGuidance({ birthDate: d(1990, 1, 7), today: TODAY });
    check('birth number 4: Cheiro only, no Indian-table row', eq(g4.traditions.map((r) => r.tradition), ['CHEIRO']));
    check('birth number 7: Cheiro only, no Indian-table row', eq(g7.traditions.map((r) => r.tradition), ['CHEIRO']));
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
      if (BANNED.test(allText(g)) || g.traditions.some((r) => !r.sourceIds.every((s) => STYLE_SOURCES[s]?.status === 'RD'))) ok = false;
    }
    check('9 numbers x 7 weekdays x 5 occasions: no banned language; tradition rows cite RD sources only', ok);
  }

  // ------------------------------------------------------------
  console.log('\n== Not used (S-D8) ==');
  {
    const src = fs.readFileSync(path.join(__dirname, '../packages/numerology/src/styleGuidance.ts'), 'utf8');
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
  check('education text: no prescription, no "next the skin", no wear instruction', !BANNED.test(GEMSTONE_EDUCATION.paragraphs.join(' ')) && !/\bwear\b/i.test(GEMSTONE_EDUCATION.paragraphs.join(' ')) && /full birth chart by a practitioner/.test(GEMSTONE_EDUCATION.paragraphs.join(' ')));
  check('gemstone question reply declines and explains', /doesn’t recommend gemstones/.test(GEMSTONE_QUESTION_REPLY) && !BANNED.test(GEMSTONE_QUESTION_REPLY));

  // ------------------------------------------------------------
  console.log('\n== Gate ==');
  const status = JSON.parse(fs.readFileSync(path.join(__dirname, '../packages/numerology/src/style-review-status.json'), 'utf8'));
  check('shipped style review status is PENDING', status.status === 'PENDING');
  check('PENDING + production -> unavailable; development -> available; APPROVED -> available', !isStyleGuidanceAvailable('PENDING', 'production') && isStyleGuidanceAvailable('PENDING', 'development') && isStyleGuidanceAvailable('APPROVED', 'production'));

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
    check('ordinary day + stated preference: acknowledged', 'absent' in (g.practical ?? {}) && /don’t replace it/.test((g.practical as { preferenceLine: string | null }).preferenceLine ?? ''));
  }
  {
    // Minor 3: gemstone question while the gate is closed gets gemstone wording, not clothing wording.
    const env = process.env as Record<string, string | undefined>;
    const prev = env.NODE_ENV;
    env.NODE_ENV = 'production';
    const r = await orchestrateAskAura(parse('What is my birthstone?'), deps(baseUser));
    env.NODE_ENV = prev;
    check('gate closed: gemstone question gets gemstone wording (no clothing copy, no style card)', r.message === GEMSTONE_GATE_CLOSED_MESSAGE && !/clothing|what to wear/i.test(r.message) && !(r.cards ?? []).some((c) => c.type === 'STYLE_GUIDANCE'));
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
