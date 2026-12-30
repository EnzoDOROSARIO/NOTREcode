import { assert, describe, it } from '@effect/vitest'
import { OperationDenied, ResolutionError } from '@notrecode/kernel/errors'
import { Effect, Exit } from 'effect'
import type { whiteboardOpen } from '../src/contracts.ts'
import { lookOnlyNotice, openOrLook } from '../src/open-board.ts'

const drawn: typeof whiteboardOpen.output.Type = {
  board: {
    id: '0b1e5a52-4c1f-4d0e-9a7b-3f2c1d0e9a7b',
    title: 'Plan',
    project: null,
    thread: 't1',
    revision: 3,
    elementCount: 2,
    createdAt: 1,
    updatedAt: 2,
    deletedAt: null,
  },
  thread: 't1',
  shared: true,
  notice: null,
}

describe('opening a board', () => {
  it.effect('a person who may only read the board sees the drawing to look at, not an error', () =>
    Effect.gen(function* () {
      const opened = yield* openOrLook(
        Effect.fail(
          new OperationDenied({ operationId: 'whiteboard.open', reason: 'needs the right to draw', by: 'members', hint: 'Ask for the right to draw.' }),
        ),
      )

      assert.deepStrictEqual(opened, { shared: false, notice: lookOnlyNotice })
    }),
  )

  it.effect('a board that opens to draw is drawn on together, and any other failure still fails', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* openOrLook(Effect.succeed(drawn)), drawn)
      const broken = yield* Effect.exit(
        openOrLook(
          Effect.fail(
            new ResolutionError({
              operationId: 'whiteboard.open',
              kind: 'MissingImpl',
              involved: [],
              message: 'no plugin answers',
              hint: 'Turn the plugin on.',
            }),
          ),
        ),
      )

      assert.isTrue(Exit.isFailure(broken))
    }),
  )
})
