import { assert, describe, it } from '@effect/vitest'
import { HostToolSteps } from '../src/host-tool-steps.ts'

/** Who raises a tool, and with which line, from the way it was installed on an invented machine. */

type Raised = Parameters<typeof HostToolSteps.stepOf>[0]

const planned = (manager: 'cargo' | 'brew' | 'apt-get' | 'pacman', command: readonly [string, ...Array<string>], needsRoot = false): Raised['plan'] => ({
  tool: 'jj',
  minimum: '0.40.0',
  state: 'below',
  choice: { manager, basis: 'installer', path: null, why: '' },
  steps: [{ manager, command, needsRoot, note: '' }],
  recheck: ['jj', '--version'],
})

const raised = (change: Partial<Raised>): Raised => ({
  tool: 'jj',
  from: '0.47.1',
  wanted: '0.48.0',
  minimum: '0.40.0',
  exact: true,
  installer: { manager: null, path: '/usr/local/bin/jj', evidence: '' },
  onPath: '/usr/local/bin/jj',
  platform: 'linux',
  plan: null,
  offer: null,
  ...change,
})
const stepOf = (change: Partial<Raised>) => HostToolSteps.stepOf(raised(change))?.step ?? assert.fail('no step')
const from = (manager: Raised['installer']['manager'], path: string): Raised['installer'] => ({ manager, path, evidence: '' })

describe('fleet: how a tool is raised', () => {
  it('cargo takes the exact release and can go back', () => {
    const step = stepOf({ installer: from('cargo', '/home/a/.cargo/bin/jj'), plan: planned('cargo', ['cargo', 'install', 'jj-cli']) })
    assert.deepStrictEqual(
      [step.by, step.command, step.to, step.undo],
      ['notrecode', 'cargo install --locked jj-cli@0.48.0', '0.48.0', 'cargo install --locked jj-cli@0.47.1'],
    )
  })

  it('Homebrew raises the formula that owns the copy to the one release it offers, and cannot go back', () => {
    const installer = from('brew', '/opt/homebrew/Cellar/node@24/24.10.0/bin/node')
    const formula = HostToolSteps.formulaOf('node', installer.path)
    assert.strictEqual(formula, 'node@24')
    const step = stepOf({
      tool: 'node',
      from: '24.10.0',
      wanted: '24.22.3',
      minimum: '24.12.0',
      exact: false,
      installer,
      offer: { formula, version: '24.21.0', pinned: false },
    })
    assert.deepStrictEqual([step.by, step.command, step.to, step.undo], ['notrecode', 'brew upgrade node@24', '24.21.0', null])
  })

  it('a pin, another release than the exact one, and one that is not newer stay a person’s', () => {
    const installer = from('brew', '/opt/homebrew/Cellar/jj/0.47.1/bin/jj')
    const pinned = stepOf({ installer, offer: { formula: 'jj', version: '0.48.0', pinned: true } })
    assert.deepStrictEqual([pinned.by, pinned.command], ['person', 'brew unpin jj'])
    const ahead = stepOf({ installer, offer: { formula: 'jj', version: '0.49.0', pinned: false } })
    assert.deepStrictEqual([ahead.by, ahead.command], ['person', null])
    const same = stepOf({ installer, exact: false, offer: { formula: 'jj', version: '0.47.1', pinned: false } })
    assert.strictEqual(same.by, 'person')
  })

  it('Nix is changed where it is configured: the system, the Mac, or the profile', () => {
    const installer = from('nix', '/nix/store/x-jujutsu/bin/jj')
    const system = stepOf({ installer, onPath: '/run/current-system/sw/bin/jj' })
    assert.deepStrictEqual([system.by, system.command], ['person', 'nix flake update nixpkgs && sudo nixos-rebuild switch --flake .'])
    assert.include(stepOf({ installer, onPath: '/run/current-system/sw/bin/jj', platform: 'darwin' }).command ?? '', 'darwin-rebuild')
    assert.strictEqual(stepOf({ installer, onPath: '/home/a/.nix-profile/bin/jj' }).command, 'nix profile upgrade jujutsu')
  })

  it('a step that needs a password is named and never run, and an unknown origin is said and not guessed', () => {
    const root = stepOf({ installer: from('pacman', '/usr/bin/jj'), plan: planned('pacman', ['pacman', '-S', 'jujutsu'], true) })
    assert.deepStrictEqual([root.by, root.command], ['person', 'sudo pacman -S jujutsu'])
    const unknown = stepOf({})
    assert.deepStrictEqual([unknown.by, unknown.command], ['person', null])
    assert.include(unknown.note, '/usr/local/bin/jj')
    assert.include(unknown.note, 'Raise it to 0.48.0 the way it was installed')
    assert.include(stepOf({ exact: false }).note, 'Raise it to 0.40.0 or newer', 'the oldest that works, as the list says')
  })

  it('a missing tool is never installed from here', () => {
    assert.strictEqual(stepOf({ from: null, plan: planned('cargo', ['cargo', 'install', 'jj-cli']) }).by, 'person')
  })
})
