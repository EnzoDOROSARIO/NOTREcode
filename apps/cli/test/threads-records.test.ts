import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { messageText } from '@maocode/threads/cli/message-text'
import { Effect, type Scope } from 'effect'
import { type CliResult, recordOutput, runCliIn, scratch, type Scratch } from './harness.ts'

/**
 * The threads recordings no other test rewrites: search (a title hit, a message hit and an archived one only when
 * asked), export then import onto the same installation, and archive → purgeable → purge. Each case drives the real
 * CLI on a scratch home and asserts what it shows; `MAOCODE_SCREENSHOTS=1` writes the transcript under `artifacts/`.
 */

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

const idPattern = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu
const millisPattern = /\b1[6-9]\d{11}\b/gu

/** Ids, epochs and the scratch paths become placeholders, so two runs of a recording diff cleanly. */
const placeholders = (text: string, dirs: Scratch): ReadonlyArray<readonly [string, string]> => [
  [dirs.home, '<home>'],
  [dirs.project, '<project>'],
  ...[...new Set([...text.matchAll(idPattern)].map(match => match[0]))].map((id, index): readonly [string, string] => [id, `<id${index + 1}>`]),
]

const scrub = (text: string) => text.replace(millisPattern, '<ms>')

/** Collects `$ mao …` lines with what each printed, the way a session transcript reads. */
const session = (dirs: Scratch, env: Readonly<Record<string, string>> = {}) => {
  const lines: Array<string> = []
  return {
    lines,
    run: (args: ReadonlyArray<string>, options: { readonly stdin?: string } = {}) =>
      Effect.gen(function* () {
        const result: CliResult = yield* runCliIn({ home: dirs.home, project: dirs.project, args, env, ...options })
        const rendered = result.failure === undefined ? result.stdout : `${result.stdout}error: ${result.failure.message}\nhint: ${result.failure.hint}\n`
        lines.push(`$ mao ${args.map(arg => (arg.includes(' ') ? `'${arg}'` : arg)).join(' ')}\n${rendered.trimEnd()}`)
        return result
      }),
    text: () => scrub(lines.join('\n\n')),
  }
}

const newThread = (run: ReturnType<typeof session>['run'], title: string) =>
  Effect.gen(function* () {
    const created = yield* run(['threads', 'new', title])
    assert.isTrue(created.success, created.output)
    const id = created.stdout.trim().split('\n')[0] ?? ''
    assert.match(id, /^[0-9a-f-]{36}$/u, `threads new printed an id: ${created.output}`)
    return id
  })

const send = (run: ReturnType<typeof session>['run'], thread: string, text: string) =>
  Effect.gen(function* () {
    const sent = yield* run(['threads', 'send', thread, text])
    assert.isTrue(sent.success, sent.output)
  })

/** The message ids in seq order, from an export document. */
const threadMessages = (document: string) =>
  // SAFETY: the document came from `mao threads export`, whose every message carries an id.
  (JSON.parse(document) as { messages: ReadonlyArray<{ id: string }> }).messages.map(message => message.id)

describe('mao threads: search, export/import, archive and purge', () => {
  live(
    'search finds a title and a message, leaves an archived thread out until asked, and says when nothing matches',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const transcript = session(dirs)
        const cookie = yield* newThread(transcript.run, 'Fix the login redirect')
        yield* send(transcript.run, cookie, 'The redirect loops because the cookie path is wrong.')
        const archived = yield* newThread(transcript.run, 'cookie jar cleanup')
        yield* send(transcript.run, archived, 'Nothing about the login page here.')

        const found = yield* transcript.run(['threads', 'search', 'cookie'])
        assert.isTrue(found.success, found.output)
        assert.include(found.stdout, 'Fix the login redirect')
        assert.include(found.stdout, 'cookie jar cleanup')
        assert.include(found.stdout, 'match(es)')

        const hidden = yield* transcript.run(['threads', 'archive', archived])
        assert.include(hidden.stdout, `archived ${archived} `)

        const afterArchive = yield* transcript.run(['threads', 'search', 'cookie'])
        assert.isTrue(afterArchive.success, afterArchive.output)
        assert.notInclude(afterArchive.stdout, archived, 'an archived thread is left out by default')
        assert.include(afterArchive.stdout, cookie)

        const everyThread = yield* transcript.run(['threads', 'search', 'cookie', '--include-archived'])
        assert.include(everyThread.stdout, archived, '--include-archived reaches the archived thread')

        const none = yield* transcript.run(['threads', 'search', 'zzzzzz'])
        assert.include(none.stdout, 'no thread matched.')

        const text = transcript.text()
        yield* recordOutput({ name: 'threads-search', command: 'mao threads new|send|archive|search (one session)', text, replace: placeholders(text, dirs) })
      }),
    45_000,
  )

  /**
   * Two long non-ASCII threads: the row that has to fit 80 cells is the title row, where the id stays whole and the
   * title, the prose about the row, gives way with `…`. A message is content and is printed whole. The page hint prints
   * the command a reader can paste, filters and all, and that command returns the other page.
   */
  live(
    'two long non-ASCII threads: the title row fits 80 cells and the page-two copy command returns the other page',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const transcript = session(dirs)
        const title = '日本語の長いスレッド名🙂'.repeat(6)
        const thread = yield* newThread(transcript.run, title)
        yield* newThread(transcript.run, 'second thread, short name')
        yield* send(transcript.run, thread, '日本語のとても長いメッセージ🙂'.repeat(9))
        yield* send(transcript.run, thread, 'second message')

        const rows = (text: string) => text.trimEnd().split('\n')

        const page = yield* transcript.run(['threads', 'messages', thread, '--limit', '1'])
        assert.isTrue(page.success, page.output)
        // A message is content, not a column: the row is printed whole and the terminal wraps it.
        const [first] = rows(page.stdout)
        assert.isTrue(first?.startsWith('1\thuman:local\t'), first)
        assert.include(first ?? '', '日本語のとても長いメッセージ🙂'.repeat(9))

        // The hint is a command to paste, carrying the filter the reader chose and the cursor the page answered.
        const copied = /^more messages: (mao .+)$/mu.exec(page.stderr)?.[1] ?? ''
        assert.include(copied, '--limit 1')
        assert.include(copied, '--cursor 1')
        const rest = yield* transcript.run(copied.split(' ').slice(1))
        assert.isTrue(rest.success, rest.output)
        assert.include(rest.stdout, '2\thuman:local\tsecond message')

        const shown = yield* transcript.run(['threads', 'show', thread])
        assert.isTrue(shown.success, shown.output)
        const preview = rows(shown.stdout)
        // The title row is the row that must fit: the id stays whole and the title, which is prose about the row, gives way.
        assert.isAtMost(messageText.cellWidth(preview[0] ?? ''), messageText.narrowColumns, preview[0])
        assert.isTrue(preview[0]?.startsWith(`${thread}\t`), 'the id stays whole')
        assert.isTrue(preview[0]?.endsWith('…'), 'the title is the prose that gives way')
        assert.isTrue(
          preview.some(row => row.startsWith('1\thuman:local\t')),
          'the preview shows the messages',
        )
        assert.notMatch(shown.stdout, /[\uD800-\uDBFF]/u, 'never half of a surrogate pair')

        // A script reads the whole page: the machine answer keeps the full title and the cursor unchanged.
        // SAFETY: `threads messages --json` prints the page the assertions below read, seq and cursor alike.
        const json = JSON.parse((yield* transcript.run(['threads', 'messages', thread, '--limit', '1', '--json'])).stdout) as {
          messages: ReadonlyArray<{ seq: number }>
          next: number | null
        }
        assert.deepStrictEqual(
          json.messages.map(each => each.seq),
          [1],
        )
        assert.strictEqual(json.next, 1)
      }),
    45_000,
  )

  live(
    'export writes a versioned document and import adds it as a new thread with its messages and provenance',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const transcript = session(dirs)
        const thread = yield* newThread(transcript.run, 'zebra migration')
        yield* send(transcript.run, thread, 'The zebra escaped the pen.')
        yield* send(transcript.run, thread, 'Move it to the north field.')

        const exported = yield* transcript.run(['threads', 'export', thread])
        assert.isTrue(exported.success, exported.output)
        // SAFETY: `mao threads export` prints the versioned document the assertions below check field by field.
        const document = JSON.parse(exported.stdout) as { format: string; version: number; messages: ReadonlyArray<unknown> }
        assert.strictEqual(document.format, 'maocode.threads.export')
        assert.strictEqual(document.version, 1)
        assert.lengthOf(document.messages, 2, 'the document holds every message in seq order')

        const imported = yield* transcript.run(['threads', 'import', '-', '--json'], { stdin: exported.stdout })
        assert.isTrue(imported.success, imported.output)
        // SAFETY: `threads import --json` prints the created thread, whose provenance the assertions below check.
        const copy = JSON.parse(imported.stdout) as {
          id: string
          importedFrom: { threadId: string; exportedAt: number; messageIds: ReadonlyArray<string> } | null
        }
        assert.notStrictEqual(copy.id, thread, 'the import gets a new id')
        assert.strictEqual(copy.importedFrom?.threadId, thread, 'and keeps the source id as provenance')
        assert.deepStrictEqual(copy.importedFrom?.messageIds, threadMessages(exported.stdout), 'including the ids each message had')

        const listed = yield* transcript.run(['threads', 'list'])
        assert.include(listed.stdout, 'zebra migration')
        const moved = yield* transcript.run(['threads', 'tree', copy.id])
        assert.isTrue(moved.success, moved.output)
        assert.include(moved.stdout, '2 msg')
        assert.include(moved.stdout, '(import)')

        const text = transcript.text()
        yield* recordOutput({
          name: 'threads-export-import',
          command: 'mao threads new|send|export|import|list|tree (one session)',
          text,
          replace: placeholders(text, dirs),
        })
      }),
    45_000,
  )

  live(
    'archive keeps the thread read-only, purgeable previews it and purge deletes it for good',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const transcript = session(dirs)
        const thread = yield* newThread(transcript.run, 'settled last month')
        yield* send(transcript.run, thread, 'Done and dusted.')

        const archived = yield* transcript.run(['threads', 'archive', thread])
        assert.isTrue(archived.success, archived.output)
        assert.include(archived.stdout, 'archived')
        assert.include(archived.stdout, 'settled last month')

        const hidden = yield* transcript.run(['threads', 'list'])
        assert.include(hidden.stdout, 'no threads yet', 'an archived thread leaves the default list')
        assert.include(hidden.stdout, 'mao threads list --all', 'the empty list names the flag that shows the archived thread')
        const all = yield* transcript.run(['threads', 'list', '--all'])
        assert.include(all.stdout, 'settled last month')

        const preview = yield* transcript.run(['threads', 'purgeable', '--older-than-days', '0'])
        assert.isTrue(preview.success, preview.output)
        assert.include(preview.stdout, thread)
        assert.include(preview.stdout, '1 msg')

        const purged = yield* transcript.run(['threads', 'purge', thread, '--yes'])
        assert.isTrue(purged.success, purged.output)
        assert.include(purged.stdout, 'purged 1')

        const gone = yield* transcript.run(['threads', 'purgeable', '--older-than-days', '0'])
        assert.include(gone.stdout, 'nothing archived long enough')
        const empty = yield* transcript.run(['threads', 'list', '--all'])
        assert.include(empty.stdout, 'no threads yet')

        const text = transcript.text()
        yield* recordOutput({
          name: 'threads-archive-purge',
          command: 'mao threads new|send|archive|list|purgeable|purge (one session)',
          text,
          replace: placeholders(text, dirs),
        })
      }),
    45_000,
  )
})
