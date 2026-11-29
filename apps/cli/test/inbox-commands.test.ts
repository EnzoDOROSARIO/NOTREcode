import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { runCliIn, scratch, withScript } from './harness.ts'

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
    'separates what needs you from what is only for information, and names the one next step',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const script = yield* withScript(dirs, [{ text: ['Counted.'], usage: { inputTokens: 40, outputTokens: 10 } }])
        // A finished turn is informational: it leaves a row and asks nothing of the reader.
        const turn = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['chat', 'new', 'count the files'], env: script })
        assert.isTrue(turn.success, turn.output)

        const inbox = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['inbox'] })
        assert.isTrue(inbox.success, inbox.output)
        // Empty pending approvals: no row needs an answer, and the line says so with the scope of what is left.
        assert.match(inbox.stdout, /^nothing needs you; 1 for information\.$/mu)
        assert.notInclude(inbox.stdout, '1 needs you')
        // The listing ends with the way on: how to clear a row, and how to see the ones already read.
        assert.include(inbox.stdout, '`mao inbox read <id…>` marks items read')
        assert.include(inbox.stdout, '`mao inbox --all` shows read items too')
        // The rows themselves are unchanged, and the machine read is still the page contract.
        assert.match(inbox.stdout, /\t \t\*\tfinished\t/mu)
        const json = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['inbox', '--json'] })
        assert.isTrue(json.success, json.output)
        // SAFETY: `--json` prints `inbox.storage`'s own `InboxPage`, whose `items` carry `needsYou`.
        const page = JSON.parse(json.stdout) as { items: ReadonlyArray<{ needsYou: boolean }> }
        assert.deepStrictEqual(
          page.items.map(item => item.needsYou),
          [false],
        )

        // An inbox with nothing in it keeps its own empty line: scope, then the command that widens it.
        const fresh = yield* scratch
        const empty = yield* runCliIn({ home: fresh.home, project: fresh.project, args: ['inbox'] })
        assert.isTrue(empty.success, empty.output)
        assert.include(empty.stdout, 'nothing unread; `mao inbox --all` shows read items too.')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // A scripted turn, two inbox reads on its home, and one on an empty installation.
    30_000,
  )
})
