import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import type { TransportClient } from '@notrecode/transport/client'
import { Effect, Stream } from 'effect'
import { journalPlugin, journalTool } from '../../tui/test/fixtures/journal-formatter.ts'
import { PaletteTools } from '../src/web/views/palette-tools-body.ts'

/**
 * A Formatter render spec in the command palette (`plans/17-verification-debt.md` EX1). The CLI half is proven
 * (`apps/cli/test/generated.test.ts`) and so is the TUI's (`apps/tui/test/invoke-formatter.test.ts`); this is the page's
 * generated action: `PaletteTools.run` calls the operation, then the formatter the exposure names, and shows the lines it
 * answered. A palette that fell back to pretty JSON on a formatter's refusal would draw a working-looking result, so the
 * assertion is the exact lines, status line included.
 */

/** The page's `KernelClient`, over a real kernel instead of a socket: `run` only calls operations by id. */
const client = (kernel: KernelShape): TransportClient => ({
  participant: { id: 'local', kind: 'human' },
  invoke: (operation, input) => kernel.invoke(operation, input),
  invokeById: (operation, input) => kernel.invokeEncoded(operation, input),
  stream: (operation, input) => kernel.stream(operation, input),
  generations: Stream.empty,
  status: Stream.empty,
  nextAttempt: Stream.empty,
  retryNow: Effect.void,
  protocol: Effect.succeed(2),
  backlog: Effect.succeed({ streams: 0, queued: 0 }),
})

describe('a Formatter render spec in the command palette', () => {
  it.effect('the generated action answers the formatter lines, the status line included, never the entry JSON', () =>
    Effect.gen(function* () {
      // No `mcp` plugin in this kernel: the page reads the descriptor's own formatter spec, as `tools.list` answers it.
      const kernel = yield* makeKernel([journalPlugin({ expose: false })])
      const tool = journalTool()
      const result = yield* PaletteTools.run({ client: client(kernel), tool, input: { id: 'e1' } })
      assert.strictEqual(result.operation, 'journal.show', 'the result names the operation it rendered')
      assert.deepStrictEqual(result.lines, [
        { status: false, text: 'e1: a first entry' },
        { status: true, text: '3 words in journal.show' },
      ])
      assert.notInclude(result.lines.map(line => line.text).join('\n'), '"words"', 'the formatter answered, so the palette never drew the entry JSON')
      // A formatter is lines, not a table: the page draws no columns and no rows for it.
      assert.deepStrictEqual(result.columns, [])
      assert.deepStrictEqual(result.rows, [])
    }),
  )
})
