/**
 * Element ids inside a thread panel. Every thread tab draws the same views, so their ids would collide: the panel the
 * chrome acts on (the focused thread tab) keeps the plain ids (`#message-draft`, what focus moves and links target),
 * every other panel suffixes its own (`message-draft--p2`). Views draw synchronously inside `withIdScope`, so a module
 * value is enough; a panel's views are never kept between draws (`memo: false`), since the scope changes with focus.
 */
let scope = ''

export const scopedId = (id: string): string => (scope === '' ? id : `${id}--${scope}`)

export const withIdScope = <A>(next: string, draw: () => A): A => {
  // oxlint-disable-next-line antislop/no-passthrough-variable -- the scope to restore after a nested draw: a snapshot, not an alias
  const previous = scope
  scope = next
  try {
    return draw()
  } finally {
    scope = previous
  }
}
