import * as NodeServices from '@effect/platform-node/NodeServices'
import { presentation } from '@maocode/cli-plugin/presentation'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { runCliIn, scratch, withScript } from './harness.ts'

/** The `--json` page: the operation's own contract, which is what a script reads instead of the drawn rows. */
const InboxPage = Schema.fromJsonString(
  Schema.Struct({
    items: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        kind: Schema.String,
        needsYou: Schema.Boolean,
        status: Schema.String,
        title: Schema.String,
        updatedAt: Schema.Number,
      }),
    ),
  }),
)

/**
 * The inbox and notification-center reads have both spellings (QA remote #8): `mao inbox` is the bare shortcut with
 * `--all`, and the generated `inbox list` is the same read under its own name, listed in `mao inbox --help`. The
 * notification center's group answers the same rows as `mao notifications list`: the inbox is where a notification lands.
 */
describe('mao inbox list and mao notifications list reach the recorded rows', () => {
  it.live(
    'both names list the caller’s inbox, and the help names them',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const mao = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

        const list = yield* mao('inbox', 'list', '--json')
        assert.isTrue(list.success, list.output)
        assert.deepStrictEqual(JSON.parse(list.stdout), { items: [] }, 'an empty inbox is an empty page')

        const all = yield* mao('inbox', 'list', '--status', 'all', '--json')
        assert.isTrue(all.success, all.output)

        const notifications = yield* mao('notifications', 'list', '--json')
        assert.isTrue(notifications.success, notifications.output)
        assert.deepStrictEqual(JSON.parse(notifications.stdout), { items: [] })

        const help = yield* mao('inbox', '--help')
        assert.isTrue(help.success, help.output)
        // `list` carries its one-letter alias (`list, l`), so the name is followed by the alias before the padding.
        assert.match(help.stdout, /^ {2}list(?:, l)? {3}/mu, 'the generated list verb is listed, not just read')

        // `notifications list` is an alias of inbox.list (the JSON API's invocation cannot list it), so the group's own
        // help does not advertise it; the row the reader wants is in the inbox either way.
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Three in-process commands, each booting the core profile.
    30_000,
  )

  it.live(
    'separates what needs you from what is only for information, in aligned rows a person reads',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const script = yield* withScript(dirs, [{ text: ['Counted.'], usage: { inputTokens: 40, outputTokens: 10 } }])
        // A finished turn is informational: it leaves a row and asks nothing of the reader.
        const turn = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['chat', 'new', 'count the files'], env: script })
        assert.isTrue(turn.success, turn.output)

        const inbox = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['inbox'] })
        assert.isTrue(inbox.success, inbox.output)
        // One line says what is waiting and what is not, so a quiet inbox does not read as work.
        assert.match(inbox.stdout, /^nothing needs you · 1 for information$/mu)
        assert.notInclude(inbox.stdout, '1 needs you')
        assert.match(inbox.stdout, /^FOR INFORMATION$/mu)

        // `--json` is the page contract every row is drawn from: the whole id and the exact instant stay there.
        const json = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['inbox', '--json'] })
        assert.isTrue(json.success, json.output)
        const page = Schema.decodeUnknownSync(InboxPage)(json.stdout)
        assert.deepStrictEqual(
          page.items.map(item => item.needsYou),
          [false],
        )
        const id = page.items[0]?.id ?? ''
        assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u, 'the row names the whole id')
        assert.isNumber(page.items[0]?.updatedAt)

        // One row: the status word and its glyph, the title, how old the item is, and the id `mao inbox read` takes.
        // The title is the one cell that gives way at 80 columns (an id is the value a reader copies), so it may end in `…`.
        assert.match(
          inbox.stdout,
          new RegExp(`^ {2}✓ finished {2,}Run finished: agent\\.tu\\S* {2,}(?:now|\\d+[mhd] ago|[A-Z][a-z]{2} \\d{1,2}) {2,}${id}$`, 'mu'),
          inbox.stdout,
        )
        // The way on: the one command that clears a row, and the one that widens the listing to the rows already read.
        assert.match(inbox.stdout, /^next: `mao inbox read <id>` marks read · `mao inbox --all` shows read ones$/mu)
        // A terminal reads columns, not `string.length`: no drawn line may overflow the 80 the page is drawn at.
        for (const line of inbox.stdout.split('\n')) assert.isAtMost(presentation.cellWidth(line), 80, line)
        // The tab-separated field dump is gone, and so is the exact stamp a person cannot place at a glance.
        assert.notInclude(inbox.stdout, '\t')
        assert.notMatch(inbox.stdout, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/u, 'the age replaces the ISO stamp')

        // The generated `inbox list` reads the same rows: a table on a terminal, never pretty JSON.
        const listed = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['inbox', 'list'] })
        assert.isTrue(listed.success, listed.output)
        assert.include(listed.stdout, id)
        assert.notInclude(listed.stdout, '{\n', 'a terminal gets the rows, a script asks for --json')
        for (const line of listed.stdout.split('\n')) assert.isAtMost(presentation.cellWidth(line), 80, line)

        // `inbox counts` answers the badge numbers as keys and values, not as a JSON document.
        const counts = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['inbox', 'counts'] })
        assert.isTrue(counts.success, counts.output)
        assert.match(counts.stdout, /^unread +1$/mu)
        assert.match(counts.stdout, /^needs you +0$/mu)
        assert.notInclude(counts.stdout, '{')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // A scripted turn and six in-process reads on its home.
    30_000,
  )

  it.live(
    'names the next step when the inbox holds nothing, and refuses an unknown id with a command to run',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const mao = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

        // An empty inbox keeps its own empty state: what is empty, and the one command that fills it.
        const empty = yield* mao('inbox')
        assert.isTrue(empty.success, empty.output)
        assert.deepStrictEqual(empty.stdout.split('\n').slice(0, 2), ['nothing unread', 'next: `mao inbox --all` — shows the items already read'])
        const emptyAll = yield* mao('inbox', '--all')
        assert.isTrue(emptyAll.success, emptyAll.output)
        assert.match(emptyAll.stdout, /^the inbox is empty$/mu)

        const nothing = yield* mao('inbox', 'read', '--all')
        assert.isTrue(nothing.success, nothing.output)
        assert.match(nothing.stdout, /^marked 0 read$/mu)

        // Both, or neither: naming nothing to mark read is a usage failure that says what to type.
        const unnamed = yield* mao('inbox', 'read')
        assert.isFalse(unnamed.success)
        assert.strictEqual(unnamed.exitCode, 2)
        assert.strictEqual(unnamed.failure?.message, 'name the items to mark read')

        // An id of no row fails with the command a person runs to find theirs, not with the error's own tag.
        const unknown = yield* mao('inbox', 'read', 'no-such-item')
        assert.isFalse(unknown.success)
        assert.strictEqual(unknown.exitCode, 4, 'a missing target exits 4')
        assert.strictEqual(unknown.failure?.message, 'no inbox item named no-such-item')
        assert.include(unknown.failure?.hint ?? '', '`mao inbox --all`')
        assert.notInclude(unknown.failure?.message ?? '', 'InboxItemNotFound')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Five in-process commands, each booting the core profile.
    30_000,
  )
})
