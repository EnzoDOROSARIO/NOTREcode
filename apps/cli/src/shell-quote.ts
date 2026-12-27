/** `a b 'c d'`: arguments as a person would retype them in a POSIX shell. */
export const shellQuote = (args: ReadonlyArray<string>, style: 'argv' | 'prompt' = 'argv') =>
  args
    .map(arg => {
      if (style === 'prompt' && /^[a-zA-Z0-9 ]+$/.test(arg)) return `"${arg}"`
      if (style === 'argv' && /^[\w@%+=:,./-]+$/.test(arg)) return arg
      return `'${arg.replaceAll("'", `'\\''`)}'`
    })
    .join(' ')
