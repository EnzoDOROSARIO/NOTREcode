/**
 * What `activity.list` offers each channel, as data: the exposure entries and the Activity panel. They live in this
 * package so the timeline and its view are described next to the operation they show, and the runtime built-in (which
 * already depends on mcp and docklayout) turns them into contributions. Nothing here imports those packages, because
 * `@maocode/runtime` wires them and this package may only depend on the kernel and Effect.
 */

/** One exposure entry: a tool every channel gets, or an internal seam no agent is offered. */
export type ActivityExposureEntry =
  | {
      readonly _tag: 'Tool'
      readonly operation: string
      readonly title: string
      readonly cli?: { readonly path: ReadonlyArray<string>; readonly positional?: ReadonlyArray<string> }
      readonly render: { readonly _tag: 'Text'; readonly lines: ReadonlyArray<unknown> }
    }
  | { readonly _tag: 'Internal'; readonly operation: string; readonly reason: string }

/**
 * `activity.list` is the one read every channel shows; `activity.scan` is the owner seam, internal because an agent asks
 * for the timeline, never for one owner's raw rows.
 */
export const activityExposureEntries = [
  {
    _tag: 'Tool',
    operation: 'activity.list',
    title: 'Activity',
    cli: { path: ['activity'] },
    render: {
      _tag: 'Text',
      lines: [
        {
          each: 'entries',
          lines: ['{at|time} {level|pad:6}{kind|pad:10}{title}', { status: '  [[{detail}]]' }, { status: '  [[→ {inspect}]]' }],
          empty: 'No activity in this window.',
        },
        // A non-ok kind carries a message and an ok one does not, so only the kinds that could not be read print.
        { each: 'kinds', lines: ['[[{kind|pad:10}{state|pad:12}{message}]]'] },
      ],
    },
  },
  { _tag: 'Internal', operation: 'activity.scan', reason: 'plugin seam: each owner reads the recent entries of its own kind' },
] as const satisfies ReadonlyArray<ActivityExposureEntry>

/** The Activity panel: a page module in this plugin's own `ui/` folder, served through `ui.module`. */
export const activityPanel = {
  _tag: 'PanelKind',
  plugin: 'activity',
  id: 'activity',
  title: 'Activity',
  icon: 'clock',
  multiple: true,
  source: { _tag: 'Module', path: 'ui/activity.js' },
} as const
