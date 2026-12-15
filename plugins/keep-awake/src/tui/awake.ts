import { type ScreenRow, type ScreenSpec, ScreenSpecs, type ScreenRowsContext } from '@notrecode/cli-plugin/tui'
import { Schema } from 'effect'
import { KeepAwakeStatus, keepAwakeStatus } from '../contracts.ts'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/**
 * The Awake screen (the TUI half of the keep-awake plugin, beside `/health` and the web chip): `keepAwake.status` as one
 * header line — whether this machine is held awake, and by which tool — then one row per piece of work holding it, with
 * since when. Read-only: a hold ends when its work does, so the terminal offers no key that takes one back.
 *
 * A row carries what the status carries and nothing else: the work's words, its operation and the run, worker or thread
 * it belongs to — never a command line or a path.
 */

const rows = (output: Schema.Json, _also?: Schema.Json, context: ScreenRowsContext = { now: WallClock.currentTimeMillis() }): ReadonlyArray<ScreenRow> => {
  const status = ScreenSpecs.decode(KeepAwakeStatus, output)
  const now = context.now
  const tool = status.inhibitor === 'none' ? 'no sleep inhibitor' : status.inhibitor
  const work = status.holders.length === 1 ? 'one piece of work is' : `${status.holders.length} pieces of work are`
  // One header line: held or not, by which tool. A machine that runs work without holding it says so instead of claiming
  // an idle one, and `unavailable` carries the fix `notre doctor` reports for it.
  const header: ScreenRow = status.inhibited
    ? { key: 'hold', label: `◐ held by ${status.inhibitor}`, detail: `${work} holding it · until it ends`, data: {} }
    : status.holders.length > 0
      ? { key: 'hold', label: '! work is running, nothing is held', detail: status.unavailable ?? `${tool} did not hold it`, data: {} }
      : {
          key: 'hold',
          label: '○ nothing holds this machine awake',
          detail: status.enabled ? `${tool} is not held` : `${tool} · the plugin is off`,
          data: {},
        }
  return [
    header,
    ...status.holders.map(holder => ({
      key: holder.key,
      label: holder.label,
      detail: `since ${TextKit.age({ now, at: holder.since, style: 'detail' })} · ${holder.operation}${holder.subject === null ? '' : ` · ${holder.subject}`}`,
      data: {},
    })),
  ]
}

/** What holds this machine awake, oldest first: `/awake` opens it, `esc` closes it. */
const awakeScreen: ScreenSpec = {
  id: 'awake',
  title: 'Awake',
  slash: 'awake',
  load: { operation: keepAwakeStatus.id, input: () => ({}) },
  when: model => model.channel === 'local' || (model.tools ?? []).some(tool => tool.operation === keepAwakeStatus.id),
  rows,
  actions: [],
}

export default awakeScreen
