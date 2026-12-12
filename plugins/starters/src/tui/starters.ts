import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@notrecode/cli-plugin/tui'
import { Schema } from 'effect'
import { startersList, StarterTask } from '../contracts.ts'

/**
 * The Starters screen (the TUI half of the starters plugin, beside the three rows an empty draft draws above its
 * composer): `/starters` reads `starters.list` and lists this project's starter tasks, each with the fact that suggested
 * it — the test script the project declares, the first open TODO, its README. That second half is what the draft cannot
 * say: a row above the composer has one line for a title, while the screen has a column for the reason.
 *
 * Read-only, and the reason it is: a plugin screen's key can run an operation and show its answer, and the composer is not
 * an operation. Filling the composer from a row is the TUI's own command (`tui.composer.type`, the same one the draft's
 * `ctrl+1`..`ctrl+3` presses), so this screen declares no action rather than a key that does nothing, and its empty state
 * names the step that does fill it.
 *
 * A row carries what `starters.list` answered and nothing else: a title and its source. The read names no path, and no row
 * repeats the project the installation configured.
 */

/** The answer narrowed to what the rows draw: the project, so the empty state can tell the two reasons apart. */
const StartersAnswer = Schema.Struct({
  project: Schema.NullOr(Schema.String),
  tasks: Schema.Array(StarterTask),
  unreadable: Schema.Int,
})

/**
 * The fact that suggested one task, in the words a row has room for. Keyed on the id where one source covers two cases —
 * `tests` is both "a script runs them" and "nothing runs them" — so a row never claims a script the project lacks.
 */
const why = (task: typeof StarterTask.Type): string => {
  if (task.id === 'add-a-test') return 'test files, but no script runs them'
  switch (task.source) {
    case 'tests':
      return 'the project declares a test script'
    case 'todos':
      return 'an open TODO'
    case 'readme':
      return 'its README'
    case 'scripts':
      return 'a script it declares'
    case 'project':
      return 'the project-wide fallback'
  }
}

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const { project, tasks, unreadable } = ScreenSpecs.decode(StartersAnswer, output)
  // No task at all: one row says which of the two reasons it is, and the command that changes it, instead of an empty
  // list whose keys do nothing.
  if (tasks.length === 0)
    return [
      {
        key: 'empty',
        label: 'No starter task yet',
        // The two reasons an empty read has, each with the command that changes it: the row is never a dead end.
        detail: project === null ? 'no project → `notre setup` picks one' : `could not read ${unreadable} → \`notre doctor\` says why`,
        data: {},
      },
    ]
  return tasks.map(task => ({ key: task.id, label: task.title, detail: why(task), data: { id: task.id, prompt: task.prompt } }))
}

/** This installation's starter tasks, with why each was suggested: `/starters` opens it, `esc` closes it. */
const startersScreen: ScreenSpec = {
  id: 'starters',
  title: 'Starters',
  slash: 'starters',
  load: { operation: startersList.id, input: () => ({}) },
  when: model => model.channel === 'local' || (model.tools ?? []).some(tool => tool.operation === startersList.id),
  rows,
  actions: [],
}

export default startersScreen
