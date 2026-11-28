import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { runCliIn, scratch } from './harness.ts'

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
})
