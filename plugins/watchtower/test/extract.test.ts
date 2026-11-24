import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { catalog } from '../src/catalog.ts'
import type { Signal } from '../src/contracts.ts'
import { Extractors } from '../src/extract.ts'

const texts = (signals: ReadonlyArray<Signal>, kind: Signal['kind']) => signals.filter(signal => signal.kind === kind).map(signal => signal.text)

// Excerpts of the real `--help` pages read on 2026-11-24, one per layout the parser must handle.
const claudeHelp = `Usage: claude [options] [command] [prompt]

Options:
  --bg, --background                    Start the session in the background and
                                        return immediately.
  -c, --continue                        Continue the most recent conversation in
  --add-dir <directories...>            Additional directories to allow tool

Commands:
  agents [options]                      Manage background agents
  attach <id|name>                      Open a background session in this
                                        terminal.
  plugin|plugins                        Manage Claude Code plugins
`

const opencodeHelp = `USAGE
  opencode <subcommand> [flags] [<directory>]

FLAGS
  --continue, -c          Continue the last session

SUBCOMMANDS
  upgrade, update    Upgrade OpenCode to the latest or a specific version
  acp                Start an Agent Client Protocol server
`

const piHelp = `Usage:
  pi [options] [--] [@files...] [messages...]

Commands:
  pi install <source> [-l]     Install extension source and add to settings
  pi <command> --help          Show help for install/remove

Options:
  --plan                      Start in plan mode (restricted exploration and planning)
`

describe('extractors', () => {
  it('reads commands and flags from three --help layouts', () => {
    const claude = Extractors.helpSignals({ text: claudeHelp, location: 'claude --help', cli: 'claude' })
    assert.deepStrictEqual(texts(claude, 'command'), [
      'agents Manage background agents',
      'attach Open a background session in this',
      'plugin Manage Claude Code plugins',
      'plugins Manage Claude Code plugins',
    ])
    assert.deepStrictEqual(texts(claude, 'flag'), [
      '--bg , --background Start the session in the background and',
      '--continue Continue the most recent conversation in',
      '--add-dir Additional directories to allow tool',
    ])

    const opencode = Extractors.helpSignals({ text: opencodeHelp, location: 'opencode --help', cli: 'opencode' })
    assert.deepStrictEqual(texts(opencode, 'command'), [
      'upgrade Upgrade OpenCode to the latest or a specific version',
      'update Upgrade OpenCode to the latest or a specific version',
      'acp Start an Agent Client Protocol server',
    ])

    const pi = Extractors.helpSignals({ text: piHelp, location: 'pi --help', cli: 'pi' })
    assert.deepStrictEqual(texts(pi, 'command'), ['install Install extension source and add to settings'], 'the CLI name prefix is not a command')
    assert.deepStrictEqual(texts(pi, 'flag'), ['--plan Start in plan mode (restricted exploration and planning)'])
  })

  it('reads Markdown headings outside code fences and strips links and code marks', () => {
    const signals = Extractors.markdownHeadings({
      text: '# Title\n\n```sh\n# a comment, not a heading\n```\n\n## [MCP servers](docs/mcp.md)\n### `--plan` mode ###\nnot # a heading',
      location: 'README.md',
    })
    assert.deepStrictEqual(texts(signals, 'heading'), ['Title', 'MCP servers', '--plan mode'])
    assert.deepStrictEqual(
      Extractors.htmlHeadings({ text: '<h1 id="x">Docs</h1><h2>Agent <em>skills</em></h2><h4>skip</h4>', location: 'https://example.test' }).map(
        signal => signal.text,
      ),
      ['Docs', 'Agent skills'],
    )
  })

  it('keeps only the newest changelog section', () => {
    const section = Extractors.changelogEntries({
      text: '# Changelog\n\n## v2.0.0\n\n### Highlights\n\n- **Worktrees** per [session](https://x.test)\n* Faster compaction\n\n## v1.0.0\n\n- Old entry',
    })
    assert.deepStrictEqual(section, { version: 'v2.0.0', entries: ['Worktrees per session', 'Faster compaction'] })
    assert.deepStrictEqual(Extractors.changelogEntries({ text: 'no sections' }), { version: null, entries: [] })
  })

  it.effect('reads nested property paths from a JSON Schema and rejects other JSON', () =>
    Effect.gen(function* () {
      const keys = yield* Extractors.configKeys({
        text: '{"properties":{"compaction":{"properties":{"buffer":{"type":"string"}}},"theme":{"type":"string"}}}',
        location: 'config.schema.json',
      })
      assert.deepStrictEqual(
        keys.map(signal => signal.text),
        ['compaction', 'compaction.buffer', 'theme'],
      )
      const invalid = yield* Effect.flip(Extractors.configKeys({ text: '{"properties": 3}', location: 'bad.json' }))
      assert.include(invalid.message, 'properties')
    }),
  )

  it('detects catalog features: a command is proof, one heading is partial, nothing is no', () => {
    const signals: ReadonlyArray<Signal> = [
      { kind: 'command', text: 'mcp Manage MCP servers', location: 'x --help' },
      { kind: 'heading', text: 'Plan mode', location: 'README.md' },
      { kind: 'heading', text: 'Skills', location: 'docs/a.md' },
      { kind: 'changelog', text: 'New skills picker', location: 'CHANGELOG.md' },
    ]
    const detected = Extractors.detect(catalog, signals)
    assert.strictEqual(detected.get('mcp-client')?.status, 'yes')
    assert.strictEqual(detected.get('plan-mode')?.status, 'partial')
    assert.strictEqual(detected.get('skills')?.status, 'yes', 'two independent weak signals')
    assert.strictEqual(detected.get('federation')?.status, 'no')
    assert.deepStrictEqual(Extractors.detectedIds(detected).includes('federation'), false)
  })

  it('marks feature, performance, breaking and release commits as notable', () => {
    const commit = (subject: string) => ({ hash: 'a'.repeat(40), at: '2026-11-24T00:00:00Z', author: 'x', subject })
    assert.deepStrictEqual(
      ['feat(tui): add a session picker', 'perf: faster startup', 'fix!: drop v1 BREAKING', 'v2.2.5', 'fix: typo', 'chore(deps): bump'].map(subject =>
        Extractors.isNotable(commit(subject)),
      ),
      [true, true, true, true, false, false],
    )
  })
})
