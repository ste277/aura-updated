/**
 * AURA-PANCHANG-EXPLORE-01 PX-1 -- short "what is this" text for the
 * expandable cards on the Selected Day screen.
 *
 * Content rule (64002): explanations are limited to existing verified
 * content. Each entry is either
 *   - a description of how Aura CALCULATES the item (taken from the
 *     calculation's own code and doc comments: windows.ts,
 *     panchangElements.ts, lunarCalendar.ts, ceremonialPeriods.ts,
 *     natalChart.ts, dailyAstroBriefing.ts), or
 *   - wording that already ships in muhurtaReasonFormat.ts or in a sourced
 *     rule pack note (muhurtaRulePacks.ts).
 * Owner wording review (64004): Muhurtham and caution-period interpretations
 * are phrased as traditional associations, not established effects, and
 * "solar noon" is shown as the daylight midpoint (the calculation is the
 * midpoint between sunrise and sunset).
 * No new interpretation, no festival or observance claims, no unsourced
 * traditional exceptions. The PX-4 Educational Knowledge Library replaces this with reviewed
 * content.
 */

export type PanchangExplanationKey =
  | 'BASIS'
  | 'TITHI'
  | 'NAKSHATRA'
  | 'YOGA'
  | 'KARANA'
  | 'VARA'
  | 'SUN_TIMES'
  | 'SURYA_RASHI'
  | 'CHANDRA_RASHI'
  | 'SANKRANTI'
  | 'BRAHMA'
  | 'ABHIJIT'
  | 'RAHU_KALAM'
  | 'YAMA'
  | 'GULIKA'
  | 'KHARMAS'
  | 'ADHIKA_MASA'
  | 'CHATURMAS'
  | 'TARA_BALA'
  | 'CHANDRA_BALA'
  | 'JANMA_NAKSHATRA';

export const PANCHANG_EXPLANATIONS: Readonly<Record<PanchangExplanationKey, string>> = {
  BASIS:
    'Values on this screen are taken at 12:00 local time, using the Lahiri ayanamsa. Traditional Panchangs name the day by the value at sunrise, and Aura will show that in a later update. For now, only the first change after noon is shown.',
  TITHI:
    'A lunar day. Each Tithi is 12° of the Moon’s lead over the Sun, and 30 Tithis make a lunar month. Shukla Paksha (waxing) runs from new moon to full moon, and Krishna Paksha (waning) runs from full moon to new moon.',
  NAKSHATRA: 'The Moon’s lunar mansion. Aura divides the sidereal zodiac into 27 Nakshatras of 13°20′ each.',
  YOGA: 'Aura adds the Sun’s and the Moon’s sidereal longitudes and divides the total into 27 Yogas of 13°20′ each.',
  KARANA: 'Half a Tithi, or 6° of the Moon’s lead over the Sun. Two Karanas make one Tithi.',
  VARA: 'The weekday of the selected date.',
  SUN_TIMES:
    'Sunrise and sunset at your location, using the upper edge of the Sun. The daylight midpoint is halfway between them. Day length is the time from sunrise to sunset, and the daytime periods below are built from it.',
  SURYA_RASHI: 'The sidereal sign the Sun is in at noon.',
  CHANDRA_RASHI: 'The sidereal sign the Moon is in at noon. The Moon changes sign about every two and a quarter days.',
  SANKRANTI: 'The moment the Sun enters a new sidereal sign.',
  BRAHMA:
    'Brahma Muhurta is traditionally associated with quiet mental work. Aura uses a fixed window from 96 to 48 minutes before this date’s sunrise. Some Panchangs instead use the second-to-last of 15 equal parts of the night, which changes with the season and latitude. Your Daily Rhythm and Find a Time use the same fixed window shown here.',
  ABHIJIT: 'Abhijit Muhurta is traditionally regarded as broadly favorable. It is the 8th of 15 equal parts of daylight, centred on the daylight midpoint.',
  RAHU_KALAM: 'Rahu Kalam is traditionally associated with friction. It is one of eight equal parts of daylight, and the weekday decides which part.',
  YAMA: 'Yama Gandam is traditionally associated with friction. It is one of eight equal parts of daylight, and the weekday decides which part.',
  GULIKA:
    'One of eight equal parts of daylight, and the weekday decides which part. It is traditionally treated with care for significant beginnings, and Aura’s searches do the same.',
  KHARMAS: 'The Sun is in Dhanu or Meena. Aura’s Marriage Muhurtham search avoids this period (Dharma Sindhu).',
  ADHIKA_MASA: 'An extra lunar month that contains no Sankranti. Aura’s Marriage and Griha Pravesh searches avoid it.',
  CHATURMAS:
    'From Devshayani (Ashadha Shukla) Ekadashi to Prabodhini (Kartika Shukla) Ekadashi, using the Smarta end date. Regional practice varies, and this general default does not represent Tamil Aadi or Purattasi practice.',
  TARA_BALA:
    'Aura counts from your Janma Nakshatra to the day’s Nakshatra in cycles of nine. Vipat, Pratyak and Vadha are traditionally less supportive, and the others are supportive.',
  CHANDRA_BALA:
    'The Moon’s house at noon, counted from your natal Moon. Aura uses the Parashari Gochar convention, which treats houses 1, 3, 6, 7, 10 and 11 as favorable for the Moon.',
  JANMA_NAKSHATRA: 'The Nakshatra the Moon was in at your birth, from your Birth Profile.',
};

/** AURA-UX-02 Explore -- one line on what each period traditionally suits. Same content rule: a
 * restatement of the entries above, muhurtaReasonFormat.ts and the engine's commencement caution
 * (isInauspiciousCommencementWindow), nothing new. */
export const PERIOD_SUITABILITY: Readonly<Record<'BRAHMA' | 'ABHIJIT' | 'RAHU_KALAM' | 'YAMA' | 'GULIKA', string>> = {
  BRAHMA: 'Quiet mental work',
  ABHIJIT: 'Broadly favorable',
  RAHU_KALAM: 'Care with significant beginnings',
  YAMA: 'Care with significant beginnings',
  GULIKA: 'Steady follow-through; care with significant beginnings',
};
