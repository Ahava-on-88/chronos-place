/**
 * Member message filters (TASKS M5.6): words a member chooses, kept encrypted on this device only.
 * A received message containing one is hidden until the member chooses to show it.
 */
export const MAX_HIDDEN_WORDS = 50;
export const MAX_HIDDEN_WORD_LENGTH = 40;

/** Trimmed, lower-cased, without duplicates or blanks, within the limits. */
export function normalizeWords(words: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const raw of words) {
    const word = raw.trim().toLocaleLowerCase().slice(0, MAX_HIDDEN_WORD_LENGTH);
    if (word.length > 0) seen.add(word);
    if (seen.size === MAX_HIDDEN_WORDS) break;
  }
  return [...seen];
}

/** Splits what the member typed: commas or new lines separate words or phrases. */
export const parseWords = (text: string): string[] => normalizeWords(text.split(/[,\n]/u));

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** True when the text contains one of the words or phrases as a whole word, any case. */
export function hides(text: string, words: readonly string[]): boolean {
  if (words.length === 0) return false;
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${words.map(escape).join('|')})(?![\\p{L}\\p{N}])`,
    'iu',
  );
  return pattern.test(text);
}
