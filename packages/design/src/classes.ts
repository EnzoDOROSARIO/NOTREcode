/** Joins class strings; a `false` entry is a style that does not apply. Joined classes must not set the same property. */
export const classes = (...names: ReadonlyArray<string | false>): string => names.filter(name => name !== false).join(' ')
