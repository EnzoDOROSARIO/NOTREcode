/**
 * What `starters.list` offers each channel, as data: the exposure entry the runtime built-in turns into a contribution
 * when the mcp built-in is active. It lives here, next to the operation it shows, so the plugin package never imports mcp
 * or docklayout (the runtime built-in already depends on both).
 */

/** One exposure entry: a tool every channel gets, with the CLI spelling and the human rendering. */
export type StartersExposureEntry = {
  readonly _tag: 'Tool'
  readonly operation: string
  readonly title: string
  readonly readOnly: boolean
  readonly cli: { readonly path: ReadonlyArray<string> }
  readonly render: { readonly _tag: 'Text'; readonly lines: ReadonlyArray<unknown> }
}

/**
 * `mao starters`: the three tasks an empty thread offers, each with the prompt picking it writes. A projectless
 * installation says so instead of printing an empty list.
 */
export const startersExposureEntries = [
  {
    _tag: 'Tool',
    operation: 'starters.list',
    title: 'Starter tasks',
    readOnly: true,
    cli: { path: ['starters'] },
    render: {
      _tag: 'Text',
      lines: [
        {
          each: 'tasks',
          lines: ['{title}', '  {prompt}'],
          empty: 'No starter tasks: this installation runs without a project. Start maocode in one with --project <dir>.',
        },
      ],
    },
  },
] as const satisfies ReadonlyArray<StartersExposureEntry>
