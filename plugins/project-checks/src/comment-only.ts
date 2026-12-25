import { Array, Effect, Option } from 'effect'
import type { ParseResult, Visitor } from 'oxc-parser'

/**
 * Whether a modified TypeScript source only moved comments or whitespace: both sides parse, their syntax trees are equal
 * once positions are dropped, and the comments a tool acts on are unchanged. Such an edit cannot change what a test
 * observes, so `test-select` treats the file as inert (2026-12-13: a docs fold that rewrote one link in the comments of
 * 111 modules selected 1 356 unit files and twice ran past the land queue's 1 500 s gate).
 *
 * Why a parser and not a pattern: a `//` or a `/*` inside a string or a template literal is code, and only a tokenizer
 * knows which is which. oxc-parser is already the repository's parser (tooling/composition, tooling/audit), and it is
 * loaded only when a selection meets such an edit.
 */

const sourceFile = /\.(?:ts|tsx|mts|cts)$/u

/** A generated file is compared with its generator's output by a freshness check: an edit there is never inert. */
const generatedFile = /(?:^|\/)generated\/|\.gen\.ts$/u

/**
 * Comments a tool reads: a bundler's purity or chunk annotation, Vite's ignore, a Vitest environment docblock, a JSX
 * pragma, a legal comment a minifier keeps, a triple-slash reference, a source map link.
 */
const actedOn =
  /[@#]__PURE__|__NO_SIDE_EFFECTS__|@vite-ignore|@vitest-environment|@jsx|@license|@preserve|webpack[A-Z]|sourceMappingURL|^\s*!|^\/\s*<reference/u

/** A file this check can answer for: TypeScript source that no freshness check compares byte for byte. */
export const commentOnlyCandidate = (path: string): boolean => sourceFile.test(path) && !generatedFile.test(path)

const positions: ReadonlySet<string> = new Set(['start', 'end', 'range', 'loc', 'comments'])

/**
 * One side as the comparison needs it: whether it parsed, the comments a tool reads, and the tree as text without where
 * anything sits — two sides that only moved whitespace or comments print the same. A tree JSON cannot print (a BigInt
 * literal) throws, and the caller answers "not inert".
 */
const sideOf = (parsed: ParseResult) => ({
  broken: Array.isReadonlyArrayNonEmpty(parsed.errors),
  tools: JSON.stringify(parsed.comments.map(comment => comment.value).filter(value => actedOn.test(value))),
  shape: JSON.stringify(parsed.program, (key, value) => (positions.has(key) ? undefined : value)),
})

const lang = (path: string) => (path.endsWith('.tsx') ? 'tsx' : 'ts')

const scriptFile = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/u

/** A sentence: it opens with a capitalised word and ends with a full stop. A path, a command line or a query does not. */
const sentence = /^[A-Z][a-z]* .*\.$/u

/**
 * Where a parsed source talks to a person, which starts and reads nothing: the text of a `hint` field, and any string that
 * is a sentence. What a template puts between its text stays, because it is code.
 */
const toldOf = (parsed: ParseResult, visitor: typeof Visitor) => {
  const spans: Array<{ readonly start: number; readonly end: number }> = []
  new visitor({
    Property: ({ key, value }) => {
      if (key.type !== 'Identifier' || key.name !== 'hint') return
      if (value.type === 'Literal') spans.push(value)
      if (value.type === 'TemplateLiteral') spans.push(...value.quasis)
    },
    Literal: literal => {
      if (typeof literal.value === 'string' && sentence.test(literal.value)) spans.push(literal)
    },
    TemplateLiteral: ({ quasis }) => {
      if (sentence.test(quasis.map(quasi => quasi.value.raw).join('_'))) spans.push(...quasis)
    },
  }).visit(parsed.program)

  return spans
}

/**
 * A source's code without its comments and what it tells a person (`toldOf`), for a reader mark: a module that cites
 * `plans/03-harness.md` in a doc comment reads no plan (2026-12-13: `apps/cli/src/shared-server/attach.ts` did, and its
 * 158 loaders ran for every plan edit). A file that is not a script, or that does not parse, is returned whole: a mark
 * then matches more, never less.
 */
export const codeOf = Effect.fn('test-select code')(function* (input: { readonly path: string; readonly text: string }) {
  if (!scriptFile.test(input.path)) return input.text
  const parser = yield* Effect.option(Effect.tryPromise(() => import('oxc-parser')))
  if (Option.isNone(parser)) return input.text
  const parsed = yield* Effect.option(Effect.try(() => parser.value.parseSync(input.path, input.text, { lang: lang(input.path), sourceType: 'module' })))
  if (Option.isNone(parsed) || Array.isReadonlyArrayNonEmpty(parsed.value.errors)) return input.text

  let code = ''
  let at = 0
  const told = toldOf(parsed.value, parser.value.Visitor)
  for (const { start, end } of [...parsed.value.comments, ...told].toSorted((left, right) => left.start - right.start)) {
    code += input.text.slice(at, Math.max(at, start))
    at = Math.max(at, end)
  }
  return code + input.text.slice(at)
})

/** False when the parser cannot load here (a browser) or a side has a syntax error: the edit is then not inert. */
export const commentOnly = Effect.fn('test-select comment-only')(function* (input: { readonly path: string; readonly before: string; readonly after: string }) {
  if (!commentOnlyCandidate(input.path) || input.before === input.after) return false
  const parser = yield* Effect.option(Effect.tryPromise(() => import('oxc-parser')))
  if (Option.isNone(parser)) return false
  const parse = (text: string) =>
    Effect.try(() => sideOf(parser.value.parseSync(input.path, text, { lang: lang(input.path), sourceType: 'module', preserveParens: true })))
  const sides = yield* Effect.option(Effect.all([parse(input.before), parse(input.after)]))

  if (Option.isNone(sides)) return false
  const [before, after] = sides.value
  return !before.broken && !after.broken && before.tools === after.tools && before.shape === after.shape
})

/**
 * The strings a script writes, as written between their quotes: every literal, and a template with no code in it. A
 * pattern cannot tell them: the closing backtick of a template with code in it reads as an opening one, every string after
 * it turns inside out, and the text between two strings is taken for one (landing 3919: 538 tests spelled ` when `). None for a file that is not a script or does not parse.
 */
export const stringsOf = Effect.fn('test-select strings')(function* (input: { readonly path: string; readonly text: string }) {
  if (!scriptFile.test(input.path)) return Option.none<ReadonlyArray<string>>()
  const parser = yield* Effect.option(Effect.tryPromise(() => import('oxc-parser')))
  if (Option.isNone(parser)) return Option.none<ReadonlyArray<string>>()
  const parsed = yield* Effect.option(Effect.try(() => parser.value.parseSync(input.path, input.text, { lang: lang(input.path), sourceType: 'module' })))
  if (Option.isNone(parsed) || Array.isReadonlyArrayNonEmpty(parsed.value.errors)) return Option.none<ReadonlyArray<string>>()

  const strings: Array<string> = []
  new parser.value.Visitor({
    Literal: literal => {
      if (typeof literal.value === 'string') strings.push(input.text.slice(literal.start + 1, literal.end - 1))
    },
    TemplateLiteral: ({ quasis }) => {
      const [only, ...rest] = quasis
      if (only !== undefined && rest.length === 0) strings.push(only.value.raw)
    },
  }).visit(parsed.value.program)

  return Option.some<ReadonlyArray<string>>(strings)
})
