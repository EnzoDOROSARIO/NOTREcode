import { assert, describe, it } from '@effect/vitest'
import type { Schema } from 'effect'
import { processesScreen } from '../src/app/screens/processes.ts'

/**
 * A process that has written nothing yet is not a broken log view. `processes.logs` answers `text: ''` for a command
 * that started a moment ago and for one that exited without printing a line, and the screen printed its header over
 * blank space: a person could not tell a quiet process from a view that never read anything.
 *
 * The `l` Logs action's own `format` is what the view draws, so the three cases are read through it here: an empty log
 * names the process's state, and a log with lines keeps them exactly as the operation answered them.
 */

type Status = 'running' | 'exited' | 'failed' | 'stopped' | 'orphaned'

/** The `l` Logs action's formatter: the lines the log view draws for one `processes.logs` answer. */
const formatted = (input: Schema.Json): string => {
  const format = processesScreen.actions.find(action => action.key === 'l')?.format
  assert.isDefined(format, 'the processes screen has an `l` Logs action that formats its result')
  return format(input)
}

/** One `processes.logs` answer, as the operation sends it: the process it read, its text, and whether it was cut. */
const logs = (status: Status, pid: number | null, text: string, truncated: boolean): Schema.Json => ({
  process: { name: 'web', command: 'pnpm dev', cwd: '/p', status, pid, restarts: 0, note: null },
  text,
  cursor: 0,
  truncated,
})

describe('an empty process log', () => {
  it('a running process with no output says so', () => {
    assert.deepStrictEqual(formatted(logs('running', 4711, '', false)).split('\n'), ['web · running · pid 4711 · the log', '', 'No output yet.'])
  })

  it('an exited process with no output says so', () => {
    const lines = formatted(logs('exited', null, '', false)).split('\n')
    assert.deepStrictEqual(lines.slice(0, 2), ['web · exited · the log', ''])
    assert.strictEqual(lines.at(-1), 'Exited without output.')
  })

  it('a truncated log keeps its lines verbatim', () => {
    assert.deepStrictEqual(formatted(logs('running', 4711, 'a\n  b', true)).split('\n'), [
      'web · running · pid 4711 · the last lines of the log',
      '',
      'a',
      '  b',
    ])
  })
})
