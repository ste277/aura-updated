/**
 * AURA-WISDOM-05 -- what every production build gets instead of ./wisdomReading (wisdom-build-exclusion.js): no
 * passages, and no import that could bring them in. Must export exactly the names the route uses.
 */
export function readableWisdom(): null {
  return null;
}
