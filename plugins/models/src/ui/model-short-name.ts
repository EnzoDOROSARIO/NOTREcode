/**
 * The model chip's name in a tight pane (owner round 13): the maker's mark already says the provider, so the name drops
 * the provider path, the maker's own prefix and a release date, and keeps the words that tell two models apart —
 * `anthropic/claude-sonnet-4-5-20250929` reads `sonnet-4-5`, never one letter and an ellipsis.
 */
const noise = /^(?:.*\/)?(?:claude-)?|(?:-\d{8}|-\d{4}-\d{2}-\d{2}|@\d{6,8})$/gu

export const modelShortName = (name: string): string => {
  const short = name.replace(noise, '')
  return short.length < 2 ? name : short
}
