import { assert, describe, it } from '@effect/vitest'
import type { Command } from '../src/collect.ts'
import { CommandMentions } from '../src/command-mentions.ts'

/** A command row as `notre guide commands --json` publishes it: the check only reads the path. */
const command = (path: string): Command => ({ path, summary: '', target: { kind: 'operations', operations: [] }, json: '' })

const commands = [command('setup'), command('threads list'), command('docklayout presets list'), command('config set'), command('ops list')]

const page = (markdown: string, options: { readonly route?: string; readonly source?: string } = {}) => ({
  route: options.route ?? 'start/quick-start',
  source: options.source ?? 'docs/start/quick-start.md',
  markdown,
})

describe('docs command mentions', () => {
  it('accepts a one-, two- or three-word command path, in inline code and in a shell block', () => {
    const problems = CommandMentions.validate({
      pages: [page(['Run `notre setup`, then `notre threads list`.', '', '```sh', 'notre docklayout presets list', 'notre ops list', '```'].join('\n'))],
      commands,
    })
    assert.deepStrictEqual(problems, [])
  })

  it('fails on a command the registry does not publish, naming the page, the line and the mention', () => {
    const problems = CommandMentions.validate({ pages: [page('First.\n\n```sh\nnotre opne\n```\n')], commands })
    assert.deepStrictEqual(problems, ['/start/quick-start (line 4) mentions notre opne, which is not a command (fix the page or the command)'])
  })

  it('fails on a two-word mention whose first word is a command and whose second is not', () => {
    const problems = CommandMentions.validate({ pages: [page('`notre threads thraeds`')], commands })
    assert.deepStrictEqual(problems, ['/start/quick-start (line 1) mentions notre threads thraeds, which is not a command (fix the page or the command)'])
  })

  it('skips placeholders, flags and a bare notre, and reads a shell line written with a $ prompt', () => {
    const problems = CommandMentions.validate({
      pages: [page(['`notre <group> <command>`', '`notre -p "<prompt>"`', '`notre`', '', '```sh', '$ notre setup', '```'].join('\n'))],
      commands,
    })
    assert.deepStrictEqual(problems, [])
  })

  it('checks the pages a person is onboarded through only, and lets the plugin-author guide run its own plugin', () => {
    const unknown = '`notre nope`'
    assert.deepStrictEqual(CommandMentions.validate({ pages: [page(unknown, { route: 'packages/kernel' })], commands }), [])
    assert.deepStrictEqual(CommandMentions.validate({ pages: [page(unknown, { route: 'plugins/goals' })], commands }), [])
    assert.deepStrictEqual(
      CommandMentions.validate({ pages: [page(unknown, { route: 'guides/plugin-author', source: 'docs/guide/plugin-author.md' })], commands }),
      [],
    )
    assert.strictEqual(CommandMentions.validate({ pages: [page(unknown, { route: 'guides/what-you-can-do' })], commands }).length, 1)
    assert.strictEqual(CommandMentions.validate({ pages: [page(unknown, { route: 'start/quick-start' })], commands }).length, 1)
    assert.strictEqual(CommandMentions.validate({ pages: [page(unknown, { route: 'catalog/goals' })], commands }).length, 1)
    assert.strictEqual(CommandMentions.validate({ pages: [page(unknown, { route: '' })], commands }).length, 1)
  })

  it('reads commands from a shell fence, not from a recording that shows the REPL prompt', () => {
    const recording = ['```ansi frame="terminal"', 'notre › [thread 1]', '```'].join('\n')
    assert.deepStrictEqual(CommandMentions.validate({ pages: [page(recording)], commands }), [])
    assert.strictEqual(CommandMentions.validate({ pages: [page(['```console', 'notre nope', '```'].join('\n'))], commands }).length, 1)
  })
})
