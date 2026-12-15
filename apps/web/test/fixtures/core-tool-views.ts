import type { ToolView } from '@notrecode/runtime-contracts/ui'
import { pageRegistry } from '../../src/web/shell/page-registry.ts'

/**
 * Two tools' approval readings as their plugin declares them (`ToolView.approval`), so a card test draws declared data
 * the way the page does once `ui.contributions` loaded; the readings themselves are tested in tools-core.
 */
const views: ReadonlyArray<ToolView> = [
  {
    _tag: 'ToolView',
    plugin: 'tools-core',
    id: 'fixture.view.fs.write',
    tool: 'fs.write',
    label: 'Write',
    approval: {
      verb: 'Write',
      noun: 'a file',
      target: [{ field: 'path', read: 'path' }],
      lines: { field: 'content', read: 'added' },
      risk: [{ when: 'outside-project', field: 'path', text: 'Outside the project' }],
    },
  },
  {
    _tag: 'ToolView',
    plugin: 'tools-core',
    id: 'fixture.view.shell.run',
    tool: 'shell.run',
    label: 'Run',
    approval: {
      verb: 'Run',
      noun: 'a command',
      target: [{ field: 'command', read: 'first-line' }],
      lines: { field: 'command', read: 'command' },
      risk: [
        { when: 'destructive-command', field: 'command', text: 'Deletes files' },
        { when: 'always', text: 'Runs a command' },
      ],
    },
  },
]

/** Registers the views; the returned function removes them (a `beforeAll` teardown). */
export const registerCoreToolViews = (): (() => void) => {
  const disposers = views.map(view => pageRegistry.registerToolView(view))
  return () => disposers.forEach(dispose => dispose())
}
