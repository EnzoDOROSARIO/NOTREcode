import { PageCommands } from '@maocode/runtime-contracts/page-commands'
import type { UiContribution } from '@maocode/runtime-contracts/ui'
import { Schema } from 'effect'
import { EditorId } from './editors.ts'

/**
 * The thread header's Open split button, as data: a slot item of `thread.header.actions` before the diff stat (so the bar
 * reads Open · +N −M · Own workspace, as Codex and Claude Code desktop order the same actions), and the typed page command
 * the palette lists once per detected editor.
 */

/** The Open split button: its own island, loaded when the header first draws it. Before the thread's diff stat. */
export const openInEditorPicker = {
  _tag: 'SlotItem',
  plugin: 'host-open',
  slot: 'thread.header.actions',
  id: 'host-open.picker',
  before: ['reviews.diff-stat'],
  title: 'Open in editor',
  source: { _tag: 'Island', module: '@maocode/host-open/ui/picker' },
} satisfies UiContribution

/**
 * `page.hostopen.open { editor }`: open the focused thread's workspace in one editor. A person decides it (`human`): a
 * window opens on the machine maocode runs on, and `host.open` refuses every caller that is not this machine's own user.
 * The palette's rows come from `host.editors`, one per editor this machine actually has.
 */
export const openInEditorCommand = {
  _tag: 'PageCommand',
  plugin: 'host-open',
  id: 'page.hostopen.open',
  title: 'Open in editor',
  description:
    "Open the focused thread's workspace folder in an editor installed on the machine maocode runs on (`host.open`), optionally on a file and line. Only on that machine; runs only when the user asked.",
  input: PageCommands.input(
    Schema.Struct({
      editor: EditorId,
      path: Schema.optionalKey(Schema.NonEmptyString),
      line: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
    }),
  ),
  authority: 'human',
  run: { _tag: 'Operation', operation: 'host.open', input: { thread: '{threadId}', editor: '{input.editor}', path: '{input.path}', line: '{input.line}' } },
  rows: {
    operation: 'host.editors',
    input: {},
    list: 'editors',
    keywords: 'open editor ide code cursor zed jetbrains idea sublime',
    label: ['Open in {label}'],
    runWith: { editor: '{id}' },
  },
} satisfies UiContribution
