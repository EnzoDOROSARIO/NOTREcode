/**
 * What `projectScripts.*` offer each channel, as data: the exposure entries the runtime built-in turns into a
 * contribution when the mcp built-in is active (`notre scripts list`, `notre scripts run dev`, `notre scripts stop dev`).
 */

type ProjectScriptsExposureEntry = {
  readonly _tag: 'Tool'
  readonly operation: string
  readonly title: string
  readonly readOnly: boolean
  readonly cli: { readonly path: ReadonlyArray<string>; readonly positional?: ReadonlyArray<string> }
  readonly render: { readonly _tag: 'Text'; readonly lines: ReadonlyArray<unknown> }
}

export const projectScriptsExposureEntries = [
  {
    _tag: 'Tool',
    operation: 'projectScripts.list',
    title: "This project's scripts",
    readOnly: true,
    cli: { path: ['scripts', 'list'] },
    render: {
      _tag: 'Text',
      lines: [
        {
          each: 'scripts',
          lines: ['{id|pad:12}{name|pad:24}{command}'],
          empty: 'no script is declared: add one with `notre config set project-scripts.scripts`',
        },
        { when: '{scripts|count|map:0=,*=1}', lines: ['next: notre scripts run <id>'] },
      ],
    },
  },
  {
    _tag: 'Tool',
    operation: 'projectScripts.run',
    title: 'Run a project script',
    readOnly: false,
    cli: { path: ['scripts', 'run'], positional: ['id'] },
    render: { _tag: 'Text', lines: ['{process.name} {process.status} (pid {process.pid})', 'logs: notre processes logs {process.name}'] },
  },
  {
    _tag: 'Tool',
    operation: 'projectScripts.stop',
    title: 'Stop a project script',
    readOnly: false,
    cli: { path: ['scripts', 'stop'], positional: ['id'] },
    render: { _tag: 'Text', lines: ['{process.name} {process.status}'] },
  },
] as const satisfies ReadonlyArray<ProjectScriptsExposureEntry>
