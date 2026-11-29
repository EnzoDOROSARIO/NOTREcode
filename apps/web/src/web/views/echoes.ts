/**
 * A field an Effect UI island edits while a Foldkit view keeps its text: a keystroke races its own echo, so the field
 * may hold "ab" while the view still draws "a". The texts the island reported and has not seen drawn back are its
 * `echoes`; a drawn text that is one of them is late, not new, and any other drawn text (a command typed it, a send
 * cleared it) replaces the field's.
 */
export const adoptDrawn = (options: { readonly drawn: string; readonly field: string; readonly echoes: ReadonlyArray<string> }) => {
  if (options.drawn === options.field) return { field: options.field, echoes: [] }
  const late = options.echoes.indexOf(options.drawn)
  if (late !== -1) return { field: options.field, echoes: options.echoes.slice(late + 1) }
  return { field: options.drawn, echoes: [] }
}
