/** Shell text that goes into the command line as it is: a variable or `"$@"` of the program around it. */
export interface ShellText {
  readonly text: string
}

/** One shell word: bare when it cannot be misread, single-quoted otherwise. */
export const quoteShell = (word: string | ShellText) => {
  if (typeof word !== 'string') return word.text

  return /^[\w@%+=:,./-]+$/u.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`
}
