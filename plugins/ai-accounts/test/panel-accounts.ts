import { Clock, Effect } from 'effect'
import { notreCli, type openLiveSession } from '@notrecode/web-plugin/testing'

type Session = Effect.Success<ReturnType<typeof openLiveSession>>

/** One Codex account and one Claude account, both without a sign-in. */
export const addAccounts = ({ invoke }: Pick<Session, 'invoke'>) =>
  Effect.gen(function* () {
    yield* invoke('accounts.add', { id: 'codex-mine', kind: 'codex', displayName: 'Codex Mine' })
    yield* invoke('accounts.add', { id: 'claude-work', kind: 'claude', displayName: 'Claude Work' })
  })

/** The gateway's own reading: no page may write it, so the CLI does. */
export const readLimits = ({ home }: Pick<Session, 'home'>) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    yield* notreCli(home, [
      'ops',
      'run',
      'accounts.observeRateLimits',
      JSON.stringify({
        account: 'claude-work',
        windows: [
          { id: 'five_hour', usedPercent: 40, resetsAt: now + 3 * 3_600_000, status: 'allowed' },
          { id: 'seven_day', usedPercent: 88, resetsAt: now + 75 * 3_600_000, status: 'allowed' },
        ],
      }),
    ])
  })
