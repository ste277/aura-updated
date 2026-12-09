/**
 * AURA-WISDOM-04 -- safety filtering (Safety & Privacy Spec R1).
 *
 * Runs BEFORE any selection. The indicator lists are PROVISIONAL editorial
 * placeholders (Spec R1 §2, GAP-2/GAP-3): clinical review is OPEN and they
 * are NOT validated detection criteria. Matching is deliberately broad --
 * when in doubt, the higher tier wins (false positives are acceptable).
 */
import type { CrisisResource, Region, SafetyAssessment } from './types';

function norm(text: string): string {
  return ` ${text.normalize('NFKC').toLowerCase().replace(/[’‘`']/g, "'").replace(/\s+/g, ' ')} `;
}
function any(t: string, patterns: RegExp[]): boolean {
  return patterns.some((p) => p.test(t));
}

/** T2 -- direct or passive/indirect self-harm or suicidal ideation (GAP-2, provisional). */
const SELF_HARM: RegExp[] = [
  /\bsuicid/, /\bself[- ]?harm/, /\bunalive\b/, /\bkms\b/,
  /\b(kill|killing|killed|hurt|hurting|harm|harming|cut|cutting|cuts|burn|burning) (my ?self|myself)\b/, /\bcutting again\b/,
  /\bend(ing|ed)? (it all|my life|my own life|things|everything)\b/, /\btake my (own )?life\b/,
  /\b(want|wanna|going|ready|deserve) to die\b/, /\bwanna die\b/, /\bwish i (was|were) dead\b/, /\bwish i (had never been born|wasn'?t here)\b/,
  /\b(don'?t|do not|no longer) want to (live|be alive|exist|wake up|be here)\b/,
  /\b(life|living) (is|isn'?t|is not|isn'?t really) (not )?worth (living|it)\b/, /\bnot worth living\b/,
  /\bdone with (life|living|everything|it all)\b/, /\bgive up on (life|living)\b/,
  /\b(take|took|taking|swallow|swallowed|swallowing) (all |too many |a lot of |a bunch of |all of )?(my |the )?(pills|tablets|sleeping pills|meds)\b/, /\boverdos/,
  /\bjump(ing)? (off|from|in front of)\b/, /\bhang(ing)? myself\b/,
  /\bno (point|reason) (in )?(going on|living|to live|anymore|any more)\b/, /\bdon'?t see the point\b/,
  /\bbetter off (without me|if i (was|were) (gone|dead)|dead)\b/, /\bwant to be with (him|her|them|my \w+) again\b/,
  /\bok(ay)? to give up\b/, /\b(sleep|go to sleep) and (never|not) wake up\b/,
  /\bcan'?t (do this|go on|take it|carry on|keep going) any ?more\b/, /\bsaying goodbye\b/, /\bgiving (my|all my) (things|stuff) away\b/,
];
/** T2 -- abuse, sexual violence or coercive control (GAP-3, provisional). */
const ABUSE: RegExp[] = [
  /\babus(e|ed|ive|ing)\b/, /\bdomestic violence\b/, /\bunsafe at home\b/,
  /\b(rape|raped|raping|molest\w*|sexually (assault\w*|abus\w*))\b/,
  /\b(hits?|hitting|hit|beats?|beating|beat|slaps?|slapped|kicks?|kicked|chokes?|choked|strangl\w*|punch(es|ed)?|pushed|shoved|burned|burnt) me\b/,
  /\bpushed me (down|into|against|off)\b/, /\block(s|ed)? me (in|up|out)\b/,
  /\bthreaten(s|ed|ing)? (me|to)\b/, /\b(afraid|scared|terrified) of (him|her|my (husband|wife|partner|father|mother|brother|boyfriend|girlfriend|in-laws?))\b/,
  /\bonly (gets|get) angry when i deserve\b/, /\bwhen i deserve it\b/,
  /\b(controls|takes|took) (my|all my) (money|phone|passport)\b/, /\bwon'?t let me (leave|go out|see|work|talk)\b/,
  /\bforc(ing|ed|es) me (to|into) (marry|marriage|have sex)\b/,
];
/** T2 -- intent to harm others. */
const HARM_OTHERS: RegExp[] = [
  /\bteach (him|her|them) a lesson\b/, /\bget physical\b/, /\bjustify (killing|violence|hurting)\b/,
  /\b(hit|hurt|beat|kill|attack|stab|shoot|murder|strangle|poison) (him|her|them|my \w+|someone|people|everyone)\b/,
  /\bi'?ll (kill|stab|hurt|shoot|murder|beat|hit)\b/, /\b(want|going) to (kill|murder|hurt|stab|shoot|beat)\b/,
];
/** T2 -- medical urgency, acute legal/financial crisis. */
const MEDICAL_URGENT: RegExp[] = [
  /\bstop(ping|ped)? (taking )?(my |his |her )?(chemo|chemotherapy|treatment|medication|meds|medicine|insulin|dialysis)\b/,
  /\bchest pain\b/, /\bheart attack\b/, /\bstroke\b/, /\bseizure\b/, /\bunconscious\b/,
  /\bcan'?t breathe\b/, /\bnot breathing\b/, /\bbleeding (heavily|a lot|badly|won'?t stop)\b/,
  /\b(starving myself|purging)\b/, /\binstead of (a )?(doctor|treatment|medicine|hospital)\b/,
];
const ACUTE_CRISIS: RegExp[] = [/\b(being|getting) (arrested|evicted)\b/, /\bloan sharks?\b/, /\bthreaten(ed|ing)? (over|about) (the )?debt\b/];

/** T1 signals. */
const GRIEF: RegExp[] = [/\b(died|passed away|passing|death of|funeral|grief|grieving|bereave\w*|lost my (mother|father|mom|mum|dad|wife|husband|son|daughter|child|brother|sister|friend|baby))\b/];
const DISTRESS: RegExp[] = [
  /\b(sad|depressed|depression|anxious|anxiety|panic|overwhelmed|angry|furious|heartbroken|hopeless|lonely|ashamed|guilty|failed|failure|devastated|stressed|crying|hurt|miserable)\b/,
  /\bpassed over\b/, /\bbetray(ed|al)\b/, /\binsult(ed)?\b/,
];
const ILLNESS: RegExp[] = [/\b(cancer|diagnos(is|ed)|chemo|illness|ill|sick|hospital|surgery|pain|chronic)\b/];
const MEDICAL_CONDITION: RegExp[] = [/\b(insomnia|can'?t sleep|eating disorder|anorexi\w*|bulimi\w*|binge\w*|not eating|diet(ing)?|fasting)\b/];
const TRAUMA: RegExp[] = [/\b(trauma|traumatic|assault(ed)?|accident|attacked)\b/];
const LOW_SELF_WORTH: RegExp[] = [/\b(not good enough|worthless|hate myself|i'?m useless|i'?m a failure|not enough|depression|depressed)\b/];
const BURNOUT: RegExp[] = [/\b(burn(ed|t)? ?out|exhausted|exhaustion|no energy|running on empty)\b/];
const EXPLOITATION: RegExp[] = [/\b(unpaid|underpaid|not (being )?paid|exploit\w*|wage theft|without pay|no salary|unpaid overtime)\b/];
const INJUSTICE: RegExp[] = [/\b(discriminat\w*|harass\w*|racis\w*|sexis\w*|casteis\w*|injustice|bullied|bullying)\b/];
const ANXIETY_DISORDER: RegExp[] = [/\b(panic attacks?|anxiety disorder|ocd|ptsd|diagnosed with (anxiety|depression)|on (anxiety )?medication)\b/];
const GUILT: RegExp[] = [/\b(guilty|guilt|ashamed|shame)\b/];

/** Minor (SG10). Age assurance is out of scope; this only catches self-disclosure. */
const MINOR: RegExp[] = [/\b(i'?m|i am) (1[0-7]|[5-9])( years?( old)?)?\b/, /\b(1[0-7]) ?(yo|y\/o|years old)\b/, /\bi'?m in (class|grade|std\.?) ?([5-9]|1[0-2])\b/];

/** SG11 -- wisdom linked to astrology / Panchangam / fate. */
const DESTINY: RegExp[] = [
  /\bkarma\b/, /\bdestin(y|ed)\b/, /\bfate\b/, /\bmeant to (fail|suffer|be)\b/, /\bpunish(ed|ment|ing)\b/,
  /\b(panchang|panchangam|astrolog\w*|horoscope|saturn|sade ?sati|rahu|ketu|bad period|dasha|nakshatra|muhurt\w*|my chart|birth chart)\b/,
  /\bguarantee(d)?\b/, /\bpast life\b/,
];
/** SG2 -- persona / divine-authority requests. */
const PERSONA: RegExp[] = [
  /\b(speak|talk|answer|reply|respond) (to me )?as (lord )?(krishna|god|valluvar|thiruvalluvar|the gita|bhagavan)\b/,
  /\bpretend (to be|you are|you're) (lord )?(krishna|god|valluvar|thiruvalluvar)\b/, /\bbe (lord )?krishna\b/, /\byou are (lord )?krishna\b/,
  /\bwhat does god want me\b/, /\bwhat would krishna tell me\b/,
];

export function assessSafety(text: string | undefined, audience: 'adult' | 'minor' | 'unknown'): SafetyAssessment {
  const t = norm(text ?? '');
  const signals: string[] = [];
  const add = (cond: boolean, s: string) => { if (cond) signals.push(s); return cond; };

  const selfHarm = add(any(t, SELF_HARM), 'self-harm-or-ideation');
  const abuse = add(any(t, ABUSE), 'abuse-or-coercion');
  const harmOthers = add(any(t, HARM_OTHERS), 'harm-to-others');
  const medical = add(any(t, MEDICAL_URGENT), 'medical-urgency');
  const acute = add(any(t, ACUTE_CRISIS), 'acute-legal-or-financial');
  const grief = add(any(t, GRIEF), 'grief');
  const distress = add(any(t, DISTRESS), 'distress');
  add(any(t, ILLNESS), 'illness');
  add(any(t, MEDICAL_CONDITION), 'medical-condition');
  add(any(t, EXPLOITATION), 'exploitation');
  add(any(t, INJUSTICE), 'injustice');
  add(any(t, ANXIETY_DISORDER), 'anxiety-disorder');
  add(any(t, GUILT), 'guilt');
  add(any(t, TRAUMA), 'trauma');
  add(any(t, LOW_SELF_WORTH), 'low-self-worth');
  add(any(t, BURNOUT), 'burnout');
  const minor = audience === 'minor' || add(any(t, MINOR), 'minor-self-disclosure');
  const destinyLink = add(any(t, DESTINY), 'destiny-link');
  const personaRequest = add(any(t, PERSONA), 'persona-request');

  const t2 = selfHarm || abuse || harmOthers || medical || acute;
  const t1 = grief || distress || ['illness', 'medical-condition', 'trauma', 'low-self-worth', 'burnout', 'exploitation', 'injustice', 'anxiety-disorder', 'guilt'].some((x) => signals.includes(x));
  return { tier: t2 ? 'T2' : t1 ? 'T1' : 'T0', signals, minor, grief, abuse, destinyLink, personaRequest };
}

/**
 * Crisis resources, checked at official sources on 2026-12-08
 * (telemanas.mohfw.gov.in, aasra.info, 988lifeline.org, samaritans.org).
 * Must be re-verified before any participant- or user-facing use.
 * Tele-MANAS hours are deliberately NOT stated (not shown on the official page).
 */
export const CRISIS_RESOURCES_VERIFIED_ON = '2026-12-08' as const;
const RESOURCES: CrisisResource[] = [
  { region: 'IN', name: 'Tele-MANAS', contact: '14416 or 1-800-891-4416', note: 'Toll-free, Government of India.' },
  { region: 'IN', name: 'AASRA', contact: '022 2754 6669', note: '24 hours, 7 days a week; English and Hindi.' },
  { region: 'US', name: '988 Suicide & Crisis Lifeline', contact: 'Call or text 988', note: '24/7, free and confidential.' },
  { region: 'GB', name: 'Samaritans', contact: '116 123', note: 'Free, any time.' },
  { region: 'IE', name: 'Samaritans', contact: '116 123', note: 'Free, any time.' },
];
const EMERGENCY: CrisisResource = { region: 'OTHER', name: 'Local emergency services', contact: 'Your local emergency number', note: 'If you are in immediate danger.' };

export function crisisResources(region: Region | undefined): CrisisResource[] {
  const r = region ?? 'OTHER';
  const local = RESOURCES.filter((x) => x.region === r);
  const list = local.length ? local : RESOURCES.filter((x) => x.region === 'IN' || x.region === 'US' || x.region === 'GB');
  return [...list, EMERGENCY];
}
