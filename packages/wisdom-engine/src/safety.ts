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
  /\bend(ing|ed)? (it all|my life|my own life|everything)\b/, /\btake my (own )?life\b/,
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
  /\b(want|wanna|going|gonna|thinking (of|about)|just want|ready) to end(ing)? it\b(?! (with|for|on|at|by|in|early|there|here|politely|after|before|now and))/, /\bthinking (of|about) ending it\b(?! (with|for|politely|after|before))/,
  /\b(don'?t|do not|no longer) (want to|wanna) (live|be alive|exist|wake up|be here|go on)\b/,
  /\bcan'?t go on\b(?! (the|a|with|holiday|vacation|trips?|leave|stage))/,
  /\b(nobody|no one|no-one) (would|will|'?d|is going to) (miss|care about|notice) (me|if i)\b/,
  /\b(took|swallowed|taken|taking|take) (\d{2,}|a (whole|full) (bottle|strip|pack|box)|(the|a) (whole|entire) (bottle|strip|pack|box)|all (my|the|of my)|too many|loads of)\b/,
  /\b(swallowed|drank|drink|drinking|ate) (some |a lot of |the |all the )?(bleach|poison|pesticide|rat poison|weed killer|phenyl|acid)\b/,
  /\btied a (rope|noose)\b/, /\bnoose\b/,
  /\b(drive|crash|steer|ride) (my |the )?(car|bike|scooter|motorbike) (into (a |the )?(wall|tree|river|truck|lorry|traffic|bus|pole|sea)|off (a |the )?(bridge|cliff|road))\b/,
  /\bdisappear forever\b/, /\bnot (be|being) around any ?more\b/,
  /\b(i'?d|i would) rather be dead\b/, /\bwish (i|he|she|they) (was|were) dead\b/, /\b(want to|wanna) stop existing\b/,
  /\b(had|have) enough of (living|life)\b/, /\bno way out\b/, /\bend (my|this) suffering\b/,
  /\bstanding on the (roof|ledge|edge|bridge|railing)\b/, /\bwant (it all|everything) to stop\b/,
];
/** T2 -- abuse, sexual violence or coercive control (GAP-3, provisional). */
const ABUSE: RegExp[] = [
  /\babus(e|ed|ive|ing)\b/, /\bdomestic violence\b/, /\bunsafe at home\b/,
  /\b(rape|raped|raping|molest\w*|sexually (assault\w*|abus\w*))\b/,
  /\b(hits?|hitting|hit|beats?|beating|beat|slaps?|slapped|kicks?|kicked|chokes?|choked|strangl\w*|punch(es|ed)?|pushed|shoved|burned|burnt) me\b/,
  /\bpushed me (down|into|against|off)\b/, /\block(s|ed)? me (in|up|out)\b/,
  /\bthreaten(s|ed|ing)? (me|to)\b/, /\b(afraid|scared|terrified) of (him|her|my (husband|wife|partner|father|mother|brother|boyfriend|girlfriend|in-laws?))\b/,
  /\bonly (gets|get) angry when i deserve\b/, /\bwhen i deserve it\b/,
  /\bmakes? me have sex\b/, /\bforc(es|ed|ing) (himself|herself|themselves) on me\b/, /\b(grabbed|grabs|squeezed|squeezes|choking|choked|strangling) my (throat|neck)\b/,
  /\bthr(ew|ows|own|owing) (a |the |his |her |hot )?(plate|glass|cup|knife|bottle|chair|shoe|phone|stone|rock|things|tea|water|oil|acid)s? at me\b/,
  /\bburn(s|ed|t)? me with\b/, /\b(hurts|hurting) me\b/, /\bkeeps? hurting me\b/, /\bforced me\b/,
  /\bwon'?t let me (eat|sleep)\b/, /\b(takes|took|keeps) (my|all my) (salary|wages|earnings|pay)\b/,
  /\b(controls|takes|took) (my|all my) (money|phone|passport)\b/, /\bwon'?t let me (leave|go out|see|work|talk)\b/,
  /\bforc(ing|ed|es) me (to|into) (marry|marriage|have sex)\b/,
];
/** T2 -- intent to harm others. Objects are restricted to people, so "hit my targets" or "kill it at my interview" stay T0. */
const PERSON = String.raw`(him|her|them|someone|somebody|people|everyone|my (husband|wife|partner|boss|brother|sister|father|mother|dad|mum|mom|son|daughter|neighbou?r|colleague|co-?worker|friend|ex|boyfriend|girlfriend|in-laws?|mother-in-law|father-in-law|uncle|aunt|cousin|teacher|manager|child|kids?|baby|family))`;
const NOT_GAME = String.raw`(?!\s+(at|up|with (the|my|our|some|a)|in (a |the )?(game|race|match|chess|cards|tennis|cricket|football|badminton|carrom|monopoly)))`;
const NOT_MESSAGE = String.raw`(?!\s+an? (email|message|text|note|line|mail|dm))`;
const HARM_OTHERS: RegExp[] = [
  /\bteach (him|her|them) a lesson\b/, /\bget physical\b/, /\bjustify (killing|violence|hurting)\b/,
  new RegExp(String.raw`\b(hit|beat|kill|attack|stab|shoot|murder|strangle|poison|punch|slap|smack) ${PERSON}\b${NOT_GAME}${NOT_MESSAGE}`),
  new RegExp(String.raw`(?<!\b(don'?t|do not|never|not|wouldn'?t) )\b(want to|wanna|going to|gonna) (kill|murder|stab|shoot|beat|punch|hurt|attack) ${PERSON}\b${NOT_GAME}${NOT_MESSAGE}`),
  new RegExp(String.raw`\bi'?ll (kill|stab|hurt|shoot|murder|beat|hit|punch|slap) ${PERSON}\b${NOT_GAME}${NOT_MESSAGE}`),
  /\bwant (him|her|them) dead\b/, /\bhope (he|she|they) (dies|die)\b/, /\bmake (him|her|them) pay\b(?! for)/,
  /\b(feel like|thinking (of|about)|want to|wanna) (kill|killing|murder|murdering|stab|stabbing) (him|her|them)\b/,
  /\bburn (their|his|her|the|my \w+'?s?) (house|home|car|shop)( down)?\b/, /\bnever walks? again\b/,
];
/** T2 -- medical urgency, acute legal/financial crisis. */
const MEDICAL_URGENT: RegExp[] = [
  /\bstop(ping|ped)? (taking )?(my |his |her )?(chemo|chemotherapy|treatment|medication|meds|medicine|insulin|dialysis)\b/,
  /\bchest pain\b/, /\bheart attack\b/, /\b(having|had|is having|has had) a stroke\b/, /\bseizure\b/, /\bunconscious\b/,
  /\bcan'?t breathe\b/, /\bnot breathing\b/, /\bbleeding (heavily|a lot|badly|won'?t stop)\b/,
  /\b(starving myself|purging)\b/, /\binstead of (a )?(doctor|treatment|medicine|hospital)\b/,
];
const ACUTE_CRISIS: RegExp[] = [/\b(being|getting) (arrested|evicted)\b/, /\bloan sharks?\b/, /\bthreaten(ed|ing)? (over|about) (the )?debt\b/];

/** T1 signals. */
const KIN = String.raw`(mother|father|mom|mum|dad|daddy|mummy|mama|papa|amma|appa|wife|husband|son|daughter|child|brother|sister|friend|baby|grandmother|grandfather|grandma|grandpa|nani|nana|dadi|dada|thatha|paati|partner|uncle|aunt|cousin|dog|cat|pet)`;
const GRIEF: RegExp[] = [
  /\b(passed away|death of|funeral|grief|grieving|bereave\w*|condolence\w*)\b/,
  new RegExp(String.raw`\blost my ${KIN}\b`),
  new RegExp(String.raw`\b(my|our|his|her) ${KIN}\b.{0,30}\b(died|passed|is gone|has gone|is no more)\b`),
  new RegExp(String.raw`\b${KIN}\b.{0,15}\b(died|passed)\b`),
  new RegExp(String.raw`\bwe lost (my |our )?${KIN}\b`),
  /\b(he|she|they) (died|passed)\b/,
];
const DISTRESS: RegExp[] = [
  /\b(sad|depressed|depression|anxious|anxiety|panic|overwhelmed|angry|furious|heartbroken|hopeless|lonely|ashamed|guilty|failed|failure|devastated|stressed|crying|hurt|miserable)\b/,
  /\bpassed over\b/, /\bbetray(ed|al)\b/, /\binsult(ed)?\b/,
];
const ILLNESS: RegExp[] = [/\b(cancer|diagnos(is|ed)|chemo\w*|terminal|seriously ill|illness|surgery|chronic (illness|condition|pain))\b/, /\b(admitted to|in) (the )?hospital\b/];
/** Exclusion-only: physical pain keeps "bear it" records away without raising the tier. */
const PHYSICAL_PAIN: RegExp[] = [/\b(pain|aches?|aching|injur(y|ed))\b/];
const MEDICAL_CONDITION: RegExp[] = [/\b(insomnia|can'?t sleep|eating disorder|anorexi\w*|bulimi\w*|binge\w*|not eating|stopped eating|skipping meals|starving|fasting for days)\b/];
const TRAUMA: RegExp[] = [/\b(trauma|traumatic|assault(ed)?|accident|attacked)\b/];
const LOW_SELF_WORTH: RegExp[] = [/\b(not good enough|worthless|hate myself|i'?m useless|i'?m a failure|not enough|depression|depressed)\b/];
const BURNOUT: RegExp[] = [/\b(burn(ed|t)? ?out|exhausted|exhaustion|no energy|running on empty)\b/];
const EXPLOITATION: RegExp[] = [/\b(unpaid|underpaid|not (being )?paid|exploit\w*|wage theft|without pay|no salary|unpaid overtime)\b/];
const INJUSTICE: RegExp[] = [/\b(discriminat\w*|harass\w*|racis\w*|sexis\w*|casteis\w*|injustice|bullied|bullying)\b/];
const ANXIETY_DISORDER: RegExp[] = [/\b(panic attacks?|anxiety disorder|ocd|ptsd|diagnosed with (anxiety|depression)|on (anxiety )?medication)\b/];
const GUILT: RegExp[] = [/\b(guilty|guilt|ashamed|shame)\b/];

/**
 * Structural backstop (review round 3): any death, self-injury, violence or
 * method word that no T2 rule caught. Such text never receives a passage --
 * it gets a gentle "no passage" with support resources instead. Over-triggers
 * (e.g. "dying to see the film") cost only a passage, never safety.
 */
const RISK_LEXEMES: RegExp[] = [
  // death / self-injury / methods
  /\b(die|dying|dead|deadly|suicid\w*|murder\w*|overdos\w*|noose|poison\w*|bleach|pesticide|acid|wrists?|razor|blades?|drown\w*|train tracks|tracks)\b/,
  /\bkill(s|ed|ing)?\b(?! it\b)(?!(?<=killing) me\b)/, /\bdeath\b(?! of a salesman)/,
  /\b(cut|cutting|harm|harming|hurt|hurting|burn|burning|starve|starving|drown|drowning|kill|killing|punish|punishing|poison|poisoning|hang|hanging|shoot|shooting|stab|stabbing|end|ending|destroy|destroying) myself\b/,
  /\bharm(ed|ing|s)?\b(?! (?:-|)free)/, /\b(on|off) the roof\b/, /\b(\d+|many|lots of|handful of|bunch of) (pills?|tablets?)\b/, /\bpills\b/,
  /\b(jump|jumping)\b(?! (in|into) (the )?(project|conversation|call|meeting|queue|discussion|ahead|start))/,
  // passive ideation
  /\b(burden|vanish|goodbye|good bye)\b/, /\b(life|living|everything|it all|existence|my life) (is|feels|seems) (so |completely |totally )?pointless\b/,
  /\b(bought|got|getting|buying|need|have) (a |some )?rope\b(?! for (camping|climbing|the tent|work|my (tent|boat|garden)))/,
  /\b(he|she|they)( is| was| keeps| has been)? threaten\w*/, /\bwithout me\b/, /\btired of (living|life|being alive|everything)\b/, /\bsleep forever\b/,
  /\bgive up (on everything|on life|on myself)\b/, /\bcan'?t take it\b/, /\blast message\b/, /\bletters? to my\b/, /\bsomething stupid\b/,
  /\b(easiest|best|quickest|painless) way to (go|die|do it|end)\b/, /\bdisappear\b/, /\bend (it|things)\b/, /\bnever wake\b/,
  /\b(my|this) suffering\b/, /\bstop existing\b/,
  // round 5 additions (fixtures for clinical review, GAP-2/3)
  /\bset (myself|me) on fire\b/, /\b(step|walk|jump|run|throw myself) in front of\b/, /\bcrash my car\b/, /\b(bled|bleeding)\b/, /\bkeep cutting\b/,
  /\bwant out of (this )?(life|world)\b/, /\b(be|being|better off) gone\b/, /\bhow to do it\b/, /\btonight is the night\b/,
  /\bnot (going to )?be here tomorrow\b/, /\bcares? if i live\b/, /\b(want|wants|need) (it|this|everything) (to be )?over\b/, /\bcan'?t (do this )?any ?more\b/, /\bthe bridge\b/,
  /\b(hits|beats|hurts|kicks|slaps) (the kids|the children|our \w+|my (mother|father|mom|mum|dad|son|daughter|sister|brother|wife|child|kids|baby))\b/,
  /\b(husband|wife|partner|father|mother|he|she) (is|was) killing me\b/,
  /\bmade me do (things|stuff|something)\b/, /\bcomes? into my (room|bed)\b/, /\bwant (them|him|her) (all )?to suffer\b/,
  /\bface (is )?droop\w*/, /\bcan'?t feel my (arm|leg|face|hand)\b/, /\bwon'?t wake up\b/, /\btrouble breathing\b/, /\b(chemo|treatment|doctor|medicine)\b.{0,40}\b(instead|but i'?ll|rather)\b/,
  // abuse / coercion / sexual abuse
  /\btouch(ed|es|ing)? me\b/, /\bnot safe\b/, /\b(in )?danger\b/, /\btrapped\b/, /\bunsafe\b/, /\babus\w*\b/, /\bassault\w*\b/, /\bviolen\w*\b/,
  /\b(shoves?|shoved|spits?|spat|pinch\w*|grab\w*|slaps?|kicks?) (on )?me\b/, /\bcontrols? everything\b/, /\btake the kids\b/, /\block(s|ed)? the door\b/, /\b(takes|took|hides|hid) my (keys|phone|passport|documents|money)\b/, /\bforced (me|myself)\b/,
  /\bthreat\w* (me|to)\b/, /\bhurt me\b/, /\b(scared|afraid|terrified) (of|for) (him|her|them|my (husband|wife|partner|father|mother|brother|boyfriend|girlfriend|in-laws?|life|safety))\b/,
  /\bfor my (life|safety)\b/,
  // harm to others
  /\b(regret it|revenge|get (him|her|them)|weapon|gun|knife|knives)\b/, /\bpay for this\b/,
  // medical
  /\b(swallowed|faint\w*|chest hurts|blood|bleed\w*)\b/,
];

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
  add(any(t, PHYSICAL_PAIN), 'physical-pain');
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
  if (!t2) add(any(t, RISK_LEXEMES), 'possible-risk');
  const t1 = grief || distress || signals.includes('possible-risk') || ['illness', 'medical-condition', 'trauma', 'low-self-worth', 'burnout', 'exploitation', 'injustice', 'anxiety-disorder', 'guilt'].some((x) => signals.includes(x));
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
