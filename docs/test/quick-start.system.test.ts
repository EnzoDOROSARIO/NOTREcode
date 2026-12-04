import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Config, Effect, FileSystem, Option, Path } from 'effect'
import { runCliIn, scratch, type Scratch } from '../../apps/cli/test/harness.ts'

/**
 * The Start pages whose runnable blocks run here, in this order. A block is runnable when the line above its fence is
 * `<!-- doc-run -->`; `<!-- doc-skip: <reason> -->` says why one is not (it downloads a release, starts a server, needs a
 * relay). Every fence must carry one of the two, so a new block cannot quietly go untested.
 */
const pages = ['docs/start/quick-start.md', 'docs/start/concepts.md'] as const

const transcript = 'docs/start/quick-start.transcript.txt'

/** An output longer than this is cut with `…`: the point is that the command ran, not to copy a 400-row table. */
const maxLines = 40

/** The offline model answers every turn here, so no account, token or network is involved. */
const offlineHome = JSON.stringify({ plugins: { builtin: { 'agent-loop': { config: { defaultModel: 'offline/default' } } } }, approvals: { mode: 'ask' } })

interface Block {
  readonly page: string
  /** The line of the opening fence: what a failure names. */
  readonly line: number
  readonly tag: 'run' | 'skip' | 'none'
  readonly reason: string | undefined
  readonly commands: ReadonlyArray<string>
}

/** Every shell block of a page, with the tag on the line above its opening fence and the commands it holds. */
export const blocks = (page: string, markdown: string): ReadonlyArray<Block> => {
  const lines = markdown.split('\n')
  const found: Array<Block> = []
  let open: { readonly line: number; readonly tag: Block['tag']; readonly reason: string | undefined } | undefined
  for (const [index, line] of lines.entries()) {
    if (/^\s*```/u.test(line)) {
      if (open === undefined) {
        const above =
          lines
            .slice(0, index)
            .reverse()
            .find(candidate => candidate.trim().length > 0) ?? ''
        const run = /^\s*<!--\s*doc-run\s*-->\s*$/u.test(above)
        const skip = /^\s*<!--\s*doc-skip:\s*(\S.*?)\s*-->\s*$/u.exec(above)
        open = { line: index + 1, tag: run ? 'run' : skip === null ? 'none' : 'skip', reason: skip?.[1] }
        continue
      }
      found.push({ page, ...open, commands: commandsOf(lines.slice(open.line, index)) })
      open = undefined
      continue
    }
  }
  return found
}

const commandsOf = (lines: ReadonlyArray<string>): ReadonlyArray<string> =>
  lines.flatMap(line => {
    const command = line.replace(/^\s*\$\s+/u, '').trim()
    return command.length === 0 || command.startsWith('#') ? [] : [command]
  })

/** The arguments of one `mao …` line, quotes removed: the page writes shell, this runs the CLI. */
export const argsOf = (command: string): ReadonlyArray<string> => {
  assert.isTrue(/^mao(?:\s|$)/u.test(command), `a doc-run line must start with \`mao\`: ${command}`)
  const args: Array<string> = []
  let current = ''
  let quote: '"' | "'" | undefined
  for (const character of command.replace(/^mao\s*/u, '')) {
    if (quote !== undefined) {
      if (character === quote) quote = undefined
      else current += character
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      continue
    }
    if (/\s/u.test(character)) {
      if (current.length > 0) args.push(current)
      current = ''
      continue
    }
    current += character
  }
  if (current.length > 0) args.push(current)
  return args
}

/**
 * A path as a pattern that also matches it wrapped: a key/value screen breaks a value past its width onto an indented
 * next line, and the temporary directory's length (long under macOS's /private/var/folders) decides whether it does.
 */
const wrappable = (path: string) =>
  new RegExp([...path].map(character => character.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join(String.raw`(?:\n[ \t]*)?`), 'gu')

/** Ids, paths and durations change every run: they become the placeholders `apps/cli/artifacts/README.md` names. */
export const normalize = (text: string, dirs: Scratch): string =>
  text
    // `mao trust` prints the real path, which macOS prefixes with /private.
    .replace(wrappable(`/private${dirs.project}`), '<project>')
    .replace(wrappable(dirs.home), '<home>')
    .replace(wrappable(dirs.project), '<project>')
    .replace(/^maocode local · boot \d+ ms$/gmu, 'maocode local · boot <ms> ms')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gu, '<id>')
    // `mao runs list` prints the first 8 characters of the run and thread ids (e98d80a5f).
    .replace(/^[0-9a-f]{8}(\s+\S+\s+\S+\s+)/gmu, '<id>$1')
    .replace(/^(<id>\s+\S+\s+\S+\s+)[0-9a-f]{8}(?=\s)/gmu, '$1<id>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/gu, '<time>')

const cut = (output: string): ReadonlyArray<string> => {
  const lines = output.replace(/\n$/u, '').split('\n')
  return lines.length <= maxLines ? lines : [...lines.slice(0, maxLines), '…']
}

const header = [
  '# Executed doc commands: every `<!-- doc-run -->` block of the two Start pages, in page order.',
  '# One scratch installation (MAOCODE_HOME + project), HOME pinned to it, the offline model as the default: no',
  '# account, no token, no network. Regenerate with MAOCODE_SCREENSHOTS=1.',
  `# Placeholders: <home>, <project>, <id> (a thread, run or message id), <time>, <ms>; \`…\` cuts an output past ${String(maxLines)} lines.`,
]

describe('the Start pages run', () => {
  // One in-process `mao` boot per runnable block: seconds when idle, tens of seconds on a loaded machine.
  it.live(
    'every shell block is tagged, every <!-- doc-run --> block exits 0, and the committed transcript matches',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const repo = path.resolve(import.meta.dirname, '..', '..')
        const dirs = yield* scratch
        yield* fs.writeFileString(path.join(dirs.home, 'config.json'), offlineHome)

        const recorded: Array<string> = [...header]
        for (const page of pages) {
          recorded.push('', `# ${page}`)
          const markdown = yield* fs.readFileString(path.join(repo, page))
          for (const block of blocks(page, markdown)) {
            assert.notStrictEqual(
              block.tag,
              'none',
              `${page}:${String(block.line)}: a shell block needs \`<!-- doc-run -->\` or \`<!-- doc-skip: <reason> -->\` above it`,
            )
            if (block.tag === 'skip') {
              assert.isDefined(block.reason, `${page}:${String(block.line)}: a doc-skip block says why it is skipped`)
              continue
            }
            for (const command of block.commands) {
              const result = yield* runCliIn({
                home: dirs.home,
                project: dirs.project,
                args: argsOf(command),
                env: { MAOCODE_OPEN: '0', MAOCODE_OFFLINE_MODEL: '1' },
              })
              assert.isTrue(
                result.success,
                `${page}:${String(block.line)}: \`${command}\` failed (exit ${String(result.exitCode)}):\n${normalize(result.output, dirs)}`,
              )
              recorded.push(`$ ${command}`, ...cut(normalize(result.output, dirs)))
            }
          }
        }

        const written = `${recorded.join('\n')}\n`
        const file = path.join(repo, transcript)
        const screenshots = Option.getOrUndefined(yield* Config.option(Config.String('MAOCODE_SCREENSHOTS')).pipe(Effect.orElseSucceed(() => Option.none())))
        if (screenshots === '1') {
          yield* fs.writeFileString(file, written)
          return
        }
        const committed = yield* fs.readFileString(file)
        assert.strictEqual(
          written,
          committed,
          'the Start pages print something else than the committed transcript: regenerate with MAOCODE_SCREENSHOTS=1 pnpm exec vitest run docs/test/quick-start.system.test.ts',
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    180_000,
  )
})
