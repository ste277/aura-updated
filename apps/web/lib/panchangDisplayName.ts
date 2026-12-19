/**
 * AURA-UX-02-I2 -- one display name per Panchang period on Home (the
 * timeline bands said "YAMA" while copy said "Yama Gandam", and the Right
 * Now label said "Gulika"). Presentation only: window types, calculations
 * and stored labels are unchanged.
 */
const NAMES: Record<string, string> = {
  RAHU: 'Rahu Kalam',
  YAMA: 'Yama Gandam',
  YAMAGANDAM: 'Yama Gandam',
  GULIKA: 'Gulika Kalam',
  ABHIJIT: 'Abhijit Muhurtham',
  BRAHMA: 'Brahma Muhurtham',
  VIJAYA: 'Vijaya Muhurtham',
  NEUTRAL: 'Neutral Flow',
};

/** The leading word of a window name/type, upper-case letters only ("RAHU_KALAM" -> "RAHU"). */
export function panchangKey(name: string | null | undefined): string {
  return (name ?? '').toUpperCase().split(/[^A-Z]+/).filter(Boolean)[0] ?? '';
}

export function panchangDisplayName(name: string | null | undefined): string {
  const key = panchangKey(name);
  if (NAMES[key]) return NAMES[key];
  return (name ?? '').replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}
