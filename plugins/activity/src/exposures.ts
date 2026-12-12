/**
 * What `activity.list` offers each channel, as data. They live in this package so the timeline and its rendering are
 * described next to the operation they show, and the runtime built-in (which already depends on mcp) turns them into
 * contributions. Nothing here imports those packages, because `@notrecode/runtime` wires them and this package may only
 * depend on the kernel and Effect. The web panel is an Effect UI island of the page (`apps/web/src/web/effect-ui/
 * islands.ts`), not a panel module this package serves.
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
          // The level prints only when it is louder than `info`, so a normal row reads row-first; the command that digs
          // in sits at the end of the row, where a reader's eye already is. (The CLI adds the age: a template cannot see
          // the clock.)
          lines: ['{at|time}  {kind|pad:10}{level|map:info=,warn=! warn ,error=✗ error }{title}[[  next: {inspect}]]', { status: '[[  {detail}]]' }],
          // An empty window is a scope question, not a dead end: the same read, widened or narrowed, is one command away.
          empty:
            'No activity in this window. Widen it with `notre activity --since 7d`, or narrow it to the sources that matter with `notre activity --kinds run,plugin`.',
        },
        // A non-ok kind carries a message and an ok one does not, so only the kinds that could not be read print.
        { each: 'kinds', lines: ['[[{kind|pad:10}{state|pad:12}{message}]]'] },
      ],
    },
  },
  { _tag: 'Internal', operation: 'activity.scan', reason: 'plugin seam: each owner reads the recent entries of its own kind' },
] as const satisfies ReadonlyArray<ActivityExposureEntry>
