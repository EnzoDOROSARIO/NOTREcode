import type { Signal } from '../../src/contracts.ts'

/**
 * Hand-labeled readings of one project per row: the signals the deterministic extractors see, and what a person
 * concluded after opening the project — `yes` the feature is really there, `no` it is only mentioned. The advisory
 * judge is measured against these labels: where a label disagrees with the rule's status, the label is the second
 * opinion a reader gets beside it, and the rule's own status stays as the extractors computed it.
 */
export interface LabeledSignal {
  /** Catalog feature id. */
  readonly feature: string
  readonly signals: ReadonlyArray<Signal>
  readonly labeled: 'yes' | 'no'
  /** Why the label says yes or no, in the reviewer's words; the judge's reason in the verdict. */
  readonly note: string
}

export const labeledSignals: ReadonlyArray<LabeledSignal> = [
  {
    feature: 'skills',
    signals: [
      { kind: 'heading', text: 'Skills', location: 'README.md' },
      { kind: 'changelog', text: 'New skills picker', location: 'CHANGELOG.md' },
    ],
    labeled: 'no',
    note: 'a heading and a changelog bullet mention skills; neither shows a command, a package or an operation of its own',
  },
  {
    feature: 'plan-mode',
    signals: [{ kind: 'flag', text: '--plan Start in plan mode (restricted exploration and planning)', location: 'pi --help' }],
    labeled: 'yes',
    note: 'the CLI ships `--plan`, so the mode exists even with nothing else read',
  },
  {
    feature: 'mcp-client',
    signals: [{ kind: 'command', text: 'mcp Manage MCP servers', location: 'alpha --help' }],
    labeled: 'yes',
    note: 'an `mcp` command is proof on its own',
  },
  {
    feature: 'federation',
    signals: [{ kind: 'heading', text: 'Release checklist', location: 'docs/release.md' }],
    labeled: 'no',
    note: 'a release checklist says nothing about federation; the rule sees nothing here either',
  },
]
