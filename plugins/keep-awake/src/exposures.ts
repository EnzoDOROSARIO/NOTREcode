/**
 * What `keepAwake.status` offers each channel, as data: the exposure entry the runtime built-in turns into a
 * contribution when the mcp built-in is active. It lives here, next to the operation it shows, so the plugin package
 * never imports mcp or docklayout (the runtime built-in already depends on both).
 */

/** One exposure entry: a tool every channel gets, with the CLI spelling and the human rendering. */
export type KeepAwakeExposureEntry = {
  readonly _tag: 'Tool'
  readonly operation: string
  readonly title: string
  readonly readOnly: boolean
  readonly cli: { readonly path: ReadonlyArray<string> }
  readonly render: { readonly _tag: 'Text'; readonly lines: ReadonlyArray<unknown> }
}

/**
 * `mao keep-awake status`: the inhibitor this machine holds and the work holding it. A status line when nothing holds
 * it, one row per holder otherwise, oldest first.
 */
export const keepAwakeExposureEntries = [
  {
    _tag: 'Tool',
    operation: 'keepAwake.status',
    title: 'Keep awake',
    readOnly: true,
    cli: { path: ['keep-awake'] },
    render: {
      _tag: 'Text',
      lines: [
        { status: '[[the sleep inhibitor is unavailable: {unavailable}]]' },
        {
          each: 'holders',
          lines: ['{label}\t{operation}\t{subject|default:-}'],
          empty: 'Nothing holds it: no run, fleet command or test run is in flight here.',
        },
      ],
    },
  },
] as const satisfies ReadonlyArray<KeepAwakeExposureEntry>
