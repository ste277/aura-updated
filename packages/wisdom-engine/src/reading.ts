/**
 * AURA-WISDOM-05 -- the reading library: passages to browse and read, chosen by the reader's tradition and nothing else.
 *
 * Wisdom for reading is not guidance. Nothing here receives a mood, a text, a situation or a time of day, and nothing
 * here tells a reader what to do. The guidance path (engine.ts selectWisdom), its safety order and its 30 research
 * records are unchanged; the passages added here are for reading only and can never be selected as guidance.
 *
 * Quotations are the named translators' words, from the public-domain editions given. `meaning` and `context` are
 * Aura's own words and are never attributed to an author. Everything is DRAFT: there is no approval for readers yet,
 * so `readingLibrary` answers only where the research preview is allowed (local development and tests).
 */
import { researchPreviewAllowed } from './engine';
import { RESEARCH_RECORDS } from './researchLibrary';
import type { RestrictionFlag, SourceRef, Tradition } from './types';

export const READING_LIBRARY_VERSION = 'wisdom-reading-r1@2026-12-21' as const;

export type ReadingTheme = 'Gratitude' | 'Kindness and compassion' | 'Patience and steadiness' | 'Action and purpose' | 'Speech' | 'Learning and judgement';

export interface ReadingTranslation {
  text: string;
  translator: string;
  source: SourceRef;
}
export interface ReadingPassage {
  id: string;
  tradition: Tradition;
  /** e.g. "Bhagavad Gita 2.47" or "Thirukkural 104". */
  reference: string;
  theme: ReadingTheme;
  /** Aura's own short name for the passage, not part of the text. */
  title: string;
  translation: ReadingTranslation;
  /** A dialogue: the speaker of each line of `translation` (split at " / "), exactly as the translator's edition prints it. */
  speakers?: readonly string[];
  second?: ReadingTranslation;
  /** Aura's words: what the passage says, in plain language. */
  meaning: string;
  /** Aura's words: where it stands in the text, and how it has been understood. */
  context: string;
  /** Situations this passage could hurt someone in: carried over from the research record, or set when it was added. */
  restrictions: readonly RestrictionFlag[];
  /** May be offered unasked, on Home in the evening. Everything else is found only by browsing. */
  evening: boolean;
}

const TELANG = 'K. T. Telang, The Bhagavadgîtâ, Sacred Books of the East vol. 8, 1st ed., Oxford: Clarendon Press, 1882';
const POPE = "G. U. Pope, The 'Sacred' Kurral of Tiruvalluva-Nayanar, London: W. H. Allen, 1886";
const AIYAR = 'V. V. S. Aiyar, The Kural or the Maxims of Tiruvalluvar, Madras: Subrahmanya Shiva, 1916';
const telang = (text: string, page: string): ReadingTranslation => ({ text, translator: 'K. T. Telang (1882)', source: { edition: TELANG, page, scan: 'IA bhagavadgtwi00tela' } });
const pope = (text: string, page: string): ReadingTranslation => ({ text, translator: 'G. U. Pope (1886)', source: { edition: POPE, page, scan: 'IA tiruvalluvanayan00tiruuoft' } });
const aiyar = (text: string, page: string): ReadingTranslation => ({ text, translator: 'V. V. S. Aiyar (1916)', source: { edition: AIYAR, page, scan: 'DLI in.ernet.dli.2015.102804' } });

interface Note { theme: ReadingTheme; title: string; meaning: string; context: string; evening?: true; speakers?: readonly string[] }

/**
 * The research records that are also good reading, in the order they are read. Left out on purpose:
 *  - G08 and G14: need a scholar's framing;
 *  - K05: the two translations disagree; K15: reads like a guarantee;
 *  - G09, G10, K07, K13, K16: could hurt someone in a situation the page cannot know, and others say it better.
 */
const FROM_RESEARCH: Readonly<Record<string, Note>> = {
  G03: { theme: 'Action and purpose', title: 'The work, not the reward', evening: true,
    meaning: 'What we do is ours; what comes of it never fully is. The verse separates the two. It is not indifference, because it warns just as plainly against giving up on action. It describes acting without making the reward the motive.',
    context: 'Krishna says this to Arjuna, a warrior who has lost the will to act. It is among the most quoted verses of the Gita and a starting point for karma yoga, the path of action. Readers have long discussed how far letting go of the reward should reach. It is not about pay or fairness at work.' },
  G06: { theme: 'Action and purpose', title: 'Better to act',
    meaning: 'Living already means acting: even keeping the body alive takes work. So the question, for the Gita, is not whether to act but how.',
    context: 'Arjuna has asked why he should act at all if understanding is higher than action. “Prescribed action” meant the duties of his own time and place. Later readers have understood it more widely, as whatever is truly ours to do.' },
  G07: { theme: 'Action and purpose', title: 'What others learn from us', evening: true,
    meaning: 'People follow what they see a respected person do. Whoever is looked up to sets an example, whether they mean to or not.',
    context: 'Part of a longer thought about acting for the good of the world, not only for oneself. The translators of the time write “man”; the thought is not limited to men.' },
  G04: { theme: 'Patience and steadiness', title: 'The same in success and failure', evening: true,
    meaning: 'Here yoga is given a simple meaning: evenness. Success and failure both come, and the verse pictures someone who can work wholeheartedly without being ruled by either.',
    context: 'It follows directly on the verse about action and its fruit. Telang translates “yoga” as “devotion”; many later translators keep the Sanskrit word.' },
  G11: { theme: 'Patience and steadiness', title: 'A mind like the wind', evening: true,
    // Telang 1882, p. 71: the speakers' headings as printed ("Arguna" is his spelling of Arjuna).
    speakers: ['Arguna said:', 'The Deity said:'],
    meaning: 'Arjuna says the mind is restless, and as hard to hold as the wind. Krishna agrees, and names two means. The first is abhyāsa, practice: the same effort returned to again and again. The second is vairāgya, which Telang translates as indifference to worldly objects and others as dispassion: no longer being pulled by the things the mind runs after.',
    context: 'From the chapter on meditation. The two verses are a short exchange: Arjuna objects, and Krishna grants the point before he answers. Telang spells the name Arguna and calls Krishna “the Deity”. Practice and dispassion are also paired early in Patañjali’s Yoga Sūtras.' },
  G02: { theme: 'Patience and steadiness', title: 'What comes and goes',
    meaning: 'Heat and cold, pleasure and pain: the verse puts them side by side as things that arrive and leave. It points to their passing. It does not say that they are small.',
    context: 'An early step in the teaching, which goes on to speak of what does not pass. “Bear them” speaks of the changing senses; it is not a reason to accept being harmed by someone.' },
  G05: { theme: 'Learning and judgement', title: 'How anger grows',
    meaning: 'The verse follows a chain, link by link: dwelling on something, attachment to it, desire, then anger, the loss of clear judgement, and in the end ruin. Its interest is in how quietly the chain begins.',
    context: 'It comes in the portrait of a person of steady wisdom, as the opposite picture. It describes how desire can turn into anger; it does not judge anger at injustice.' },
  G01: { theme: 'Learning and judgement', title: 'Not knowing',
    meaning: 'Someone admits that he is confused and asks to be taught. Krishna\'s teaching follows from this moment: it begins with not knowing.',
    context: 'Arjuna stands between two armies with family on both sides. Asking as a disciple was the custom of his world. The words belong to his moment and do not ask a reader to submit to anyone.' },
  G13: { theme: 'Speech', title: 'True, kind and useful',
    meaning: 'Good speech is given several marks at once: it causes no sorrow, it is true, it is agreeable, and it does good. Study of the Vedas, usually understood as reciting them, stands beside it in the same verse.',
    context: 'From a passage that describes discipline of the body, of speech and of the mind. For the Gita, the way we talk is a practice like any other. It leaves open what to do when a truth is hard to hear.' },
  G12: { theme: 'Kindness and compassion', title: 'A friend to every being',
    meaning: 'A portrait begins here: someone without hatred, friendly and compassionate, not full of themselves, steady and forgiving.',
    context: 'In the Gita these are the qualities of a devotee who is dear to Krishna, so the setting is devotional. The quoted lines are part of a longer sentence. It is a portrait to look at, not a measure to be held against anyone.' },
  K08: { theme: 'Learning and judgement', title: 'The sand well', evening: true,
    meaning: 'A well dug in sand fills as far as it is dug. Learning is the same: the source is already there, and it answers to the digging.',
    context: 'From the chapter on learning, in the second book of the Kural, which is about public and practical life. The image is an everyday one from a dry riverbed.' },
  K09: { theme: 'Learning and judgement', title: 'Whoever says it', evening: true,
    meaning: 'A thing is not true because of who says it, nor false because of who says it. Wisdom is the ability to hear many voices and find what is true in each.',
    context: 'From the chapter on the possession of wisdom. It applies to these pages as well.' },
  K10: { theme: 'Learning and judgement', title: 'First think, then begin',
    meaning: 'Reflection belongs before a decision. To begin first and think afterwards is, for the poet, to have the order backwards.',
    context: 'From a chapter on deliberation before action, written with rulers in mind. The last word of the couplet speaks of disgrace, which is stronger than most modern readers would put it.' },
  K11: { theme: 'Learning and judgement', title: 'Trusting someone with it',
    meaning: 'Two steps, in this order: consider well who is suited to a task, and then truly leave it with them.',
    context: "From the chapter on choosing and employing people. Pope's verse speaks of a king and his servant, because this part of the Kural is about public office." },
  K12: { theme: 'Action and purpose', title: 'As the water rises',
    meaning: 'A water flower stands as high as the water does. People, the couplet says, rise to the height of their own spirit.',
    context: 'From the chapter on energy. Pope sees a lotus; Aiyar reads a watered plant, and ties spirit to fortune. Many things besides spirit decide what a person has.' },
  K14: { theme: 'Action and purpose', title: 'Saying and doing',
    meaning: 'Saying is easy for everyone; doing it the way it was said is rare. The couplet states it without scolding, as something true of all of us.',
    context: 'From the chapter on firmness in action. The Kural often sets two short statements side by side and leaves the reader to look from one to the other.' },
  K01: { theme: 'Speech', title: 'Ripe fruit and unripe', evening: true,
    meaning: 'When kind words are within reach, choosing harsh ones is like leaving ripe fruit on the branch and eating the green.',
    context: 'The last couplet of the chapter on pleasant speech. It is about how something is said, not about keeping silent.' },
  K02: { theme: 'Speech', title: 'The longer wound',
    meaning: 'A burn heals. What was burnt in by words may not. The couplet gives speech its true weight by setting it beside fire.',
    context: 'From the chapter on self-restraint. “Nevermore” is the strong ending of a short poem; it is not a verdict on anything once said.' },
  K03: { theme: 'Patience and steadiness', title: 'Like the earth',
    meaning: 'The earth carries even those who dig into it. The couplet takes that as its picture of greatness: strength that does not need to answer every insult.',
    context: 'It opens the chapter on forbearance. The Tamil speaks of people who show contempt. Nothing in it asks anyone to stay where they are being harmed.' },
  K04: { theme: 'Patience and steadiness', title: 'Forgiving and forgetting',
    meaning: 'To forgive is good. To be able to forget as well, the couplet says, is better still.',
    context: 'From the chapter on forbearance. Aiyar\'s version puts it as a command. The couplet does not speak of justice, or of keeping a distance from someone who does harm.' },
  K06: { theme: 'Patience and steadiness', title: 'What anger takes',
    meaning: "Anger takes the smile from the face and the joy from the heart of the one who is angry. The couplet's question is whether any enemy could do more.",
    context: 'From a chapter on not being ruled by anger. It looks at what anger costs the person who feels it. It does not ask whether the anger was deserved.' },
};

/** Added for reading, 2026-12-21: gratitude, patience and compassion. Each was read from the page image. */
const ADDED: readonly (Omit<ReadingPassage, 'evening'> & { evening?: true })[] = [
  { id: 'R-G15', tradition: 'gita', reference: 'Bhagavad Gita 6.24–25', theme: 'Patience and steadiness', title: 'By slow steps', restrictions: [], evening: true,
    translation: telang('Abandoning, without exception, all desires, which are produced from fancies, and restraining the whole group of the senses on all sides by the mind only, one should by slow steps become quiescent, with a firm resolve coupled with courage; and fixing his mind upon the self, should think of nothing.', 'p. 70'),
    meaning: 'Three words in this long sentence are easy to miss: by slow steps. The quiet it describes asks for giving up every desire, and even so it is reached gradually, with resolve and courage beside patience.',
    context: 'Instructions for meditation, as they were given in their own time. “The self” is the atman the Gita speaks of, which its schools understand in different ways.' },
  { id: 'R-G16', tradition: 'gita', reference: 'Bhagavad Gita 16.1–3', theme: 'Kindness and compassion', title: 'A list of good qualities', restrictions: ['not-for-abuse'],
    translation: telang('Freedom from fear, purity of heart, perseverance in (pursuit of) knowledge and abstraction of mind, gifts, self-restraint, and sacrifice, study of the Vedas, penance, straightforwardness, harmlessness, truth, freedom from anger, renunciation, tranquillity, freedom from the habit of backbiting, compassion for (all) beings, freedom from avarice, gentleness, modesty, absence of vain activity, noblemindedness, forgiveness, courage, purity, freedom from a desire to injure others, absence of vanity, (these), O descendant of Bharata! are his who is born to godlike endowments.', 'p. 114'),
    meaning: 'A long list of qualities. Courage stands beside forgiveness, and truth beside harmlessness.',
    context: 'It opens a chapter that sets godlike qualities against their opposites, and divides beings by them more sharply than many modern readers would. A few verses later Arjuna is told that he has the qualities listed here. Forgiveness is one among many, and nothing in the list asks anyone to accept harm.' },
  { id: 'R-K17', tradition: 'kural', reference: 'Thirukkural 102', theme: 'Gratitude', title: 'Help at the right moment', restrictions: [], evening: true,
    translation: pope('A timely benefit,—though thing of little worth / The gift itself,—in excellence transcends the earth.', 'p. 16'),
    second: aiyar('A kindness done in the hour of need may look small: but it outweigheth the whole world.', 'p. 25'),
    meaning: 'What makes a kindness large is not its size but when it came. A small thing given at the moment it was needed can outweigh everything else.',
    context: 'From the chapter on gratitude, whose Tamil title means knowing the good that has been done to one.' },
  { id: 'R-K18', tradition: 'kural', reference: 'Thirukkural 104', theme: 'Gratitude', title: 'A millet seed, a palm tree', restrictions: [], evening: true,
    translation: pope("Each benefit to those of actions' fruit who rightly deem, / Though small as millet-seed, as palm-tree vast will seem.", 'p. 16'),
    second: aiyar('The benefit received may be small even like a millet seed: but in the eyes of the just its measure is that of a palmyra tree.', 'p. 25'),
    meaning: 'The same kindness is tiny or enormous depending on who is looking. Someone who understands what it is worth sees the palm tree in the seed.',
    context: 'From the chapter on gratitude. Millet is one of the smallest grains, and the palmyra one of the tallest trees, of the Tamil country.' },
  { id: 'R-K19', tradition: 'kural', reference: 'Thirukkural 241', theme: 'Kindness and compassion', title: 'The other kind of wealth', restrictions: [], evening: true,
    translation: pope("Wealth 'mid wealth is wealth of ‘kindliness’; / Wealth of goods the vilest too possess.", 'p. 34'),
    second: aiyar('The chiefest wealth is a heart that is rich in mercy: for material wealth is found even in the hands of vile men.', 'p. 53'),
    meaning: 'Possessions can belong to anyone, good or bad. Compassion cannot, so the couplet counts it as the greater wealth.',
    context: 'It opens the chapter on compassion. The Tamil word, arul, is wider than any one English word; Pope writes “kindliness” and Aiyar “mercy”.' },
  { id: 'R-K20', tradition: 'kural', reference: 'Thirukkural 72', theme: 'Kindness and compassion', title: 'To the very bone', restrictions: ['not-for-abuse', 'not-for-grief'],
    translation: pope("The loveless to themselves belong alone; / The loving men are others' to the very bone.", 'p. 12'),
    second: aiyar("Those that love not live only for themselves: as to those that love, their very bones are for others' occasions.", 'p. 19'),
    meaning: 'The couplet sets two pictures side by side: keeping to oneself, and love that gives itself to others.',
    context: 'From the chapter on love, in the part of the Kural about life at home. It is an image of generosity, in the strong language of a two-line poem, and not a demand to give oneself up.' },
];

const THEME_ORDER: readonly ReadingTheme[] = ['Gratitude', 'Kindness and compassion', 'Patience and steadiness', 'Action and purpose', 'Speech', 'Learning and judgement'];
const FULL_NAME: Record<string, string> = { 'Telang (1882)': 'K. T. Telang (1882)', 'Pope (1886)': 'G. U. Pope (1886)', 'Aiyar (1916)': 'V. V. S. Aiyar (1916)' };
const named = (t: ReadingTranslation): ReadingTranslation => ({ ...t, translator: FULL_NAME[t.translator] ?? t.translator });

/** The same exclusion the engine uses when it cannot know the reader's situation (engine.ts). */
const NEVER_UNASKED: readonly RestrictionFlag[] = ['not-for-abuse', 'not-for-grief', 'not-for-trauma', 'not-for-illness', 'not-for-low-self-worth', 'not-for-medical', 'scholar-framing-required'];

/** A passage can only be offered as far as its own restrictions allow, whoever added it. */
const offered = (evening: true | undefined, restrictions: readonly RestrictionFlag[]) => evening === true && !restrictions.some((flag) => NEVER_UNASKED.includes(flag));

function build(): ReadingPassage[] {
  const fromResearch = Object.entries(FROM_RESEARCH).map(([id, note]): ReadingPassage => {
    const record = RESEARCH_RECORDS.find((r) => r.id === id);
    if (!record) throw new Error(`reading note without a record: ${id}`);
    return {
      id, tradition: record.tradition, reference: record.reference, theme: note.theme, title: note.title,
      translation: named(record.translation),
      ...(record.alternativeTranslation ? { second: named(record.alternativeTranslation) } : {}),
      ...(note.speakers ? { speakers: note.speakers } : {}),
      meaning: note.meaning, context: note.context, restrictions: record.restrictions,
      evening: offered(note.evening, record.restrictions),
    };
  });
  const all = [...ADDED.map((p): ReadingPassage => ({ ...p, evening: offered(p.evening, p.restrictions) })), ...fromResearch];
  return THEME_ORDER.flatMap((theme) => all.filter((p) => p.theme === theme));
}

/**
 * Every passage for reading, both traditions, in reading order. `null` when drafts may not be shown: outside local
 * development and tests, always. There is no approved reading yet, and no way to ask for one here.
 */
export function readingLibrary(): ReadingPassage[] | null {
  return researchPreviewAllowed() ? build() : null;
}
