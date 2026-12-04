/**
 * One line per view the shell itself registers (its own kinds and the built-in islands), as the new tab's launcher
 * shows it under the view's name. Its own module, loaded with the launcher's list, so the first paint carries none of it.
 * A plugin's view brings its own `PanelKind.description`.
 */
export const viewDescriptions = new Map(
  Object.entries({
    thread: 'A conversation with an agent.',
    usage: 'Tokens and cost by model, account and thread.',
    traces: 'Spans of turns, tool calls and operations, slowest first.',
    threads: 'Every thread, searchable and grouped.',
    settings: 'This installation, its plugins and accounts.',
    activity: 'Runs, decisions, traces and failures across this installation, newest first.',
    team: 'Who works in this installation and what each is doing.',
    discover: 'Installations and peers this one can reach.',
  }),
)
