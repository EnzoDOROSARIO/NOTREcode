import type { Exposure } from '@notrecode/runtime-contracts/exposure'

/** Who reaches the shared panels: agents read values once with a tool; only an open panel follows and writes them. */
export const entries: ReadonlyArray<Exposure> = [
  {
    _tag: 'Tool',
    operation: 'sharedPanels.get',
    title: 'Read the shared panels of a thread, a project or the installation',
    render: {
      _tag: 'Table',
      rows: 'panels',
      columns: [
        { label: 'KIND', value: '{kind}' },
        { label: 'PANEL', value: '{panel}' },
        { label: 'UPDATED', value: '{updatedAt|time}' },
        { label: 'VALUES', value: '{values|json}' },
      ],
      empty: 'nothing is set in these shared panels',
    },
  },
  {
    _tag: 'Tool',
    operation: 'sharedPanels.kinds',
    title: 'List the kinds of shared panels',
    render: {
      _tag: 'Text',
      lines: [{ each: '', lines: ['{kind}  {plugin}  written by {writers}'], empty: 'no plugin shares a panel' }],
    },
  },
  {
    _tag: 'View',
    operation: 'sharedPanels.watch',
    reason: 'an open panel follows its values to redraw on every device; an agent reads them once with sharedPanels.get',
  },
  {
    _tag: 'View',
    operation: 'sharedPanels.look',
    reason: 'an open panel draws who else looks at it and where, on the screen of a person; an agent is never among them',
  },
  {
    _tag: 'View',
    operation: 'sharedPanels.show',
    reason: 'an open panel tells where its person is in it, as they move; it is refused to a program, which has no place there',
  },
  {
    _tag: 'View',
    operation: 'sharedPanels.set',
    reason: 'an open panel writes what people set in it; an agent writing it would change the panel behind their back',
  },
  { _tag: 'Internal', operation: 'sharedPanels.check', reason: 'asks the plugin that owns a kind which panel an id stands for, before a read or a write' },
  {
    _tag: 'Internal',
    operation: 'sharedPanels.seen',
    reason: 'shared panels ask presence whether the caller chose to be shown, and by which name, before showing them',
  },
  {
    _tag: 'Internal',
    operation: 'sharedPanels.seenChanged',
    reason: 'presence, on the server, tells shared panels that a person hid, so others stop seeing them at once; no page, guest or agent calls it',
  },
  { _tag: 'Internal', operation: 'sharedPanels.seed', reason: 'the plugin that owns a kind copies what it kept before into a panel that holds nothing' },
  { _tag: 'Internal', operation: 'sharedPanels.refresh', reason: 'the plugin that owns a kind calls it after an id came to stand for another panel' },
]
