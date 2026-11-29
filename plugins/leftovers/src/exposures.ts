/**
 * What `leftovers.list` offers each channel, as data: the exposure entries and the Settings section. They live in this
 * package so the preview and its view are described next to the operations they show, and the runtime built-in (which
 * already depends on mcp and docklayout) turns them into contributions. Nothing here imports those packages, because
 * `@maocode/runs` depends on this one and mcp reaches runs through the inbox.
 */

/** One exposure entry: a tool every channel gets, or an internal seam no agent is offered. */
export type LeftoverExposureEntry =
  | {
      readonly _tag: 'Tool'
      readonly operation: string
      readonly title: string
      readonly destructive?: boolean
      readonly cli?: { readonly path: ReadonlyArray<string>; readonly positional?: ReadonlyArray<string> }
      readonly render: { readonly _tag: 'Text'; readonly lines: ReadonlyArray<unknown> }
    }
  | { readonly _tag: 'Internal'; readonly operation: string; readonly reason: string }

/**
 * `leftovers.list` is the preview every channel shows; `leftovers.remove` is destructive and takes its ids from it. The
 * two halves of the owner seam are internal: an agent calls the operations that own a leftover, never the seam.
 */
export const leftoversExposureEntries = [
  {
    _tag: 'Tool',
    operation: 'leftovers.list',
    title: 'Leftovers',
    cli: { path: ['leftovers'] },
    render: {
      _tag: 'Text',
      lines: [
        // One block per leftover, its id on a line of its own: an id is a path or a run (79 cells for a workspace), and a
        // tab column either cuts it or runs past the terminal. Only what exists is listed — an `ok` kind with nothing to
        // remove is not a row — and a clean installation says so in one line instead of six zeros.
        {
          each: 'items',
          lines: ['{id}', { status: '  {title}' }, { status: '  {detail}' }, { status: '[[  blocked: {blocker}]]' }],
          empty: '✓ nothing left over',
        },
        // `map:0=,*=1` inverts the count: a line of a `when` block prints when its template renders something, and an
        // empty list must not offer the command that removes what is not there.
        { when: '{items|count|map:0=,*=1}', lines: ['next: mao leftovers remove <id> --yes'] },
        // A kind that could not be read is the one thing worth a row when nothing was found: it hides leftovers.
        { each: 'kinds', where: { field: 'state', equals: 'unavailable' }, lines: ['{kind}: no plugin lists it — {message}'] },
        { each: 'kinds', where: { field: 'state', equals: 'failed' }, lines: ['{kind}: could not be read — {message}'] },
      ],
    },
  },
  {
    _tag: 'Tool',
    operation: 'leftovers.remove',
    destructive: true,
    title: 'Remove leftovers',
    cli: { path: ['leftovers', 'remove'], positional: ['ids'] },
    render: {
      _tag: 'Text',
      lines: [{ each: 'outcomes', lines: ['{id}', { status: '  {removed|yes:removed}{removed|no:kept}: {message}' }], empty: 'nothing to remove' }],
    },
  },
  { _tag: 'Internal', operation: 'leftovers.scan', reason: 'plugin seam: each owner lists the leftovers of its own kind' },
  { _tag: 'Internal', operation: 'leftovers.reap', reason: 'plugin seam: each owner removes only ids a fresh scan still lists' },
  { _tag: 'Internal', operation: 'leftovers.own', reason: 'plugin seam: a starter records what it leaves running, under its owner' },
  { _tag: 'Internal', operation: 'leftovers.disown', reason: 'plugin seam: a starter drops the record it wrote once it stops what it started' },
  { _tag: 'Internal', operation: 'leftovers.ownerGone', reason: 'plugin seam: threads and this plugin answer whether a recorded owner is gone' },
] as const satisfies ReadonlyArray<LeftoverExposureEntry>

/** `Settings › Leftovers`: a page module in this package's own `ui/` folder, served through `ui.module`. */
export const leftoversSettingsSection = {
  _tag: 'SlotItem',
  plugin: 'leftovers',
  slot: 'settings.sections',
  id: 'leftovers.settings',
  title: 'Leftovers',
  icon: 'trash',
  source: { _tag: 'Module', path: 'ui/leftovers.js' },
} as const
