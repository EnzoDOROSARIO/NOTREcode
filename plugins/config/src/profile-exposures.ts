import type { Exposure } from '@maocode/mcp/contracts'
import { profilesCreate, profilesDiff, profilesExport, profilesGet, profilesImport, profilesList, profilesRemove, profilesUse } from './profile-contracts.ts'

/** The `config` capability: the profile commands boot the settings registry and nothing else. */
const cli = { capabilities: ['config'] }

const diffRow = '  {key} = {value|json}  [was {base|json} · {baseSource}]'
const diffLines = { each: 'diff', lines: [diffRow], empty: '  (no setting differs from the defaults)' }

/**
 * Every `profiles.*` operation offered as a tool (agents, MCP, `mao profiles …`, the web palette) with how it prints.
 * Writes say they run only when the user asked; `remove` needs its explicit confirm.
 */
export const profileExposures: ReadonlyArray<Exposure> = [
  {
    _tag: 'Tool',
    operation: profilesList.id,
    // `mao profile list` / `mao profile use` are the everyday spelling: one word, the same read and the same write.
    cli: { ...cli, aliases: [['profile', 'list']] },
    render: {
      _tag: 'Text',
      lines: [
        { when: '{active.name}', lines: ['active: {active.name} ({active.selectedBy}, {active.source})'] },
        { when: '{active|missing:none}', lines: ['active: minimal (defaults)'] },
        // The bottom of the stack, under the installation, every profile and the project.
        'base: {base.name}\t{base.file}\teverything sets over it',
        {
          each: 'profiles',
          lines: [
            '{active|map:true=*,*= } {name}\t{source}[[\t+{enables|join:,}]][[\t-{disables|join:,}]][[\tapprovals {approvals}]][[\tfrom {composition}]][[\t{shadowed|yes:(base under the home profile)}]]\t{description|head:80}',
          ],
        },
      ],
    },
  },
  {
    _tag: 'Tool',
    operation: profilesGet.id,
    cli: { ...cli, path: ['profiles', 'show'], aliases: [['profiles', 'get']], positional: ['name'] },
    render: {
      _tag: 'Text',
      lines: [
        '{name} · {source}[[ · {file}]][[ · extends {chain|join: → }]]',
        '[[{document.description}]]',
        {
          each: 'contributions',
          sort: 'order',
          lines: ['  {order}. {profile}\t{source}[[\t{file}]][[\t{parts|join:,}]][[\tvia {via}]]'],
        },
        'differs from the defaults:',
        diffLines,
      ],
    },
  },
  {
    _tag: 'Tool',
    operation: profilesDiff.id,
    cli: { ...cli, positional: ['name'] },
    render: {
      _tag: 'Text',
      lines: ['{name} vs {against|default:defaults}: {count} setting(s)', { each: 'rows', lines: [diffRow], empty: '  (identical)' }],
    },
  },
  {
    _tag: 'Tool',
    operation: profilesCreate.id,
    cli: { ...cli, positional: ['name'], flags: { fromCurrent: 'from-current' } },
    render: { _tag: 'Text', lines: ['{replaced|map:true=replaced,*=created} {name} at {file}', diffLines, { status: '{hint}' }] },
  },
  {
    _tag: 'Tool',
    operation: profilesUse.id,
    cli: { ...cli, positional: ['name'], flags: { thisProject: 'this-project' }, aliases: [['profile', 'use']] },
    render: { _tag: 'Text', lines: ['{key} = {name|default:(defaults)}[[ (was {previous})]]', { status: '{hint}' }] },
  },
  {
    _tag: 'Tool',
    operation: profilesExport.id,
    cli: { ...cli, positional: ['name'] },
    render: { _tag: 'Text', lines: ['{document|json}', { status: 'share: {share}' }] },
  },
  {
    _tag: 'Tool',
    operation: profilesImport.id,
    cli: { ...cli, positional: ['share'] },
    render: {
      _tag: 'Text',
      lines: [
        '{applied|map:true=saved,*=preview} {name} → {file}[[{replaces|yes: (replaces the existing one)}]]',
        diffLines,
        '[[not shipped here, skipped at boot: {unknownBuiltins|join:, }]]',
        { status: '{hint}' },
      ],
    },
  },
  {
    _tag: 'Tool',
    operation: profilesRemove.id,
    cli: { ...cli, positional: ['name'] },
    render: { _tag: 'Text', lines: ['removed {name} ({file})', '[[cleared: {cleared|join:, }]]', { status: '{hint}' }] },
  },
]
