/** The words of a model id: `claude-opus-5-5` holds `opus`; a provider prefix (`claude/opus`) is not one of them. */
const modelWords = (model: string) => (model.split('/').at(-1) ?? model).split(/[-_.\s]+/u)

/**
 * Whether two model names are one model: equal, or one is the alias a CLI resolves into the other (`opus` and
 * `claude-opus-5-5`), so a turn that named the alias before the CLI reported the full id records no change.
 */
export const sameModel = (left: string, right: string) => {
  if (left === right) return true
  const [shorter, longer] = modelWords(left).length <= modelWords(right).length ? [left, right] : [right, left]
  const alias = modelWords(shorter)
  return alias.length === 1 && modelWords(longer).includes(alias[0] ?? '')
}
