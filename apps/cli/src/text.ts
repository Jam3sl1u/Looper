// Control characters could move the cursor or change the title of a terminal, and direction marks
// could make a text read differently from what it says.
const UNSAFE = /[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu;

/** Text from agents, Git or the repository, safe to print and on one line. */
export const plain = (text: string): string => text.replace(UNSAFE, ' ');

/** The same for text of several lines, with its tabs. */
export const plainLines = (text: string): string =>
  text.replace(UNSAFE, (char) => (char === '\n' || char === '\t' ? char : ' '));

/** One JSON document. Whoever prints it on a terminal is safe too. */
export const toJson = (value: unknown): string =>
  `${JSON.stringify(value).replace(UNSAFE, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n`;
