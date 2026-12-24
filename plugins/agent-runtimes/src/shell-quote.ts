/** One word of an `sh` line: bare when it cannot be misread, single-quoted otherwise. */
export const shellQuote = (word: string) => (/^[A-Za-z0-9_@%+=:,./-]+$/u.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`)
