import { captureProcess } from '@notrecode/kernel/bounded-output'
import type { ToolCommand, ToolchainFixPlan } from '@notrecode/toolchain/fix'
import type { Installer } from '@notrecode/toolchain/installer'
import { Toolchain } from '@notrecode/toolchain/toolchain'
import { Duration, Effect, Option, Schema } from 'effect'
import type { HostToolStep } from './contracts.ts'

/**
 * How one tool of a machine is raised, the way it was installed there: by NOTREcode through a manager that needs no
 * password and replaces the copy it installed itself, by a person everywhere else. The machine works it out, not the
 * server that asks, so a step is never run on a guess about another machine.
 */

/** What Homebrew says about a formula it installed: the one version it offers, and whether a person pinned it. */
interface BrewOffer {
  readonly formula: string
  readonly version: string
  readonly pinned: boolean
}

interface RaisedTool {
  readonly tool: string
  /** The version that answers now; null when the tool is absent. */
  readonly from: string | null
  /** What it is raised to: the oldest that works, or what the asking machine has when that is newer. */
  readonly wanted: string
  /** The oldest that works by itself. */
  readonly minimum: string
  /** Only `wanted` itself will do, because both machines must have the same release. */
  readonly exact: boolean
  readonly installer: Installer
  /** The entry of `PATH` that answers, links not followed. */
  readonly onPath: string | null
  readonly platform: string
  readonly plan: ToolchainFixPlan | null
  readonly offer: BrewOffer | null
}

/** A step with what the machine runs for it, which never leaves the machine: the wire carries the line a person reads. */
interface RunnableStep {
  readonly step: HostToolStep
  readonly argv: ReadonlyArray<ToolCommand>
}

const gigabyte = 1024 ** 3
/** A `cargo install` builds its whole dependency tree; the others unpack a release. */
const buildBytes = 5 * gigabyte

/** The attribute nixpkgs calls a tool by. */
const nixNames = new Map([
  ['node', 'nodejs'],
  ['jj', 'jujutsu'],
])

interface ExactManager {
  readonly bytes: number
  readonly to: (tool: string, version: string) => ReadonlyArray<ToolCommand>
}

/** The version managers that take an exact release, and so can go back to the one before. */
const exactManagers = new Map<string, ExactManager>([
  ['cargo', { bytes: buildBytes, to: (_, version) => [['cargo', 'install', '--locked', `jj-cli@${version}`]] }],
  ['corepack', { bytes: gigabyte, to: (tool, version) => [['corepack', 'install', '-g', `${tool}@${version}`]] }],
  ['volta', { bytes: gigabyte, to: (tool, version) => [['volta', 'install', `${tool}@${version}`]] }],
  [
    'fnm',
    {
      bytes: gigabyte,
      to: (_, version) => [
        ['fnm', 'install', version],
        ['fnm', 'default', version],
      ],
    },
  ],
])

const lineOf = (argv: ReadonlyArray<ToolCommand>) => argv.map(command => command.join(' ')).join(' && ')

const byPerson = (tool: string, note: string, command: string | null, manager: string | null = null): RunnableStep => ({
  step: { tool, command, by: 'person', manager, to: null, undo: null, needsBytes: 0, note },
  argv: [],
})

/** The step for a tool that Nix put there: raised in the configuration it came from, never beside it. */
const nixStep = (raised: RaisedTool): RunnableStep => {
  const name = nixNames.get(raised.tool) ?? raised.tool
  if (raised.onPath?.includes('/run/current-system/') === true || raised.onPath?.includes('/etc/profiles/per-user/') === true) {
    const rebuild = raised.platform === 'darwin' ? 'darwin-rebuild' : 'nixos-rebuild'
    return byPerson(
      raised.tool,
      `${raised.tool} comes from that machine’s Nix configuration. In its folder, raise nixpkgs and rebuild:`,
      `nix flake update nixpkgs && sudo ${rebuild} switch --flake .`,
      'nix',
    )
  }

  return byPerson(
    raised.tool,
    `${raised.tool} comes from a Nix profile. When home-manager fills it, raise nixpkgs there instead; otherwise run this on that machine:`,
    `nix profile upgrade ${name}`,
    'nix',
  )
}

const brewStep = (raised: RaisedTool): RunnableStep => {
  const { tool, offer, from } = raised
  if (offer === null) return byPerson(tool, `Homebrew did not say which ${tool} it offers. Run this on that machine to see why:`, `brew info ${tool}`, 'brew')
  const upgrade: ToolCommand = ['brew', 'upgrade', offer.formula]
  if (offer.pinned) return byPerson(tool, `${tool} is pinned in Homebrew on that machine, so it stays. To let it move:`, `brew unpin ${offer.formula}`, 'brew')
  if (raised.exact && offer.version !== raised.wanted)
    return byPerson(
      tool,
      `Homebrew offers ${tool} ${offer.version}, and it must be ${raised.wanted} here and there. NOTREcode leaves it as it is.`,
      null,
      'brew',
    )
  if ((from !== null && Toolchain.compareVersions(offer.version, from) <= 0) || Toolchain.compareVersions(offer.version, raised.minimum) < 0)
    return byPerson(
      tool,
      `Homebrew offers ${tool} ${offer.version}, which is not new enough. Once it knows a newer one:`,
      `brew update && ${lineOf([upgrade])}`,
      'brew',
    )

  return {
    // Homebrew keeps one release of a formula, so there is no command that puts the old one back.
    step: { tool, command: lineOf([upgrade]), by: 'notrecode', manager: 'brew', to: offer.version, undo: null, needsBytes: gigabyte, note: '' },
    argv: [upgrade],
  }
}

const stepOf = (raised: RaisedTool): RunnableStep | null => {
  const { tool, installer, plan } = raised
  const planned = plan?.steps.find(step => step.manager === plan.choice.manager)
  const line = planned === undefined ? null : `${planned.needsRoot ? 'sudo ' : ''}${planned.command.join(' ')}`
  // An absent tool is never installed from here: where it belongs on that machine is a person's choice.
  if (raised.from === null) return line === null ? null : byPerson(tool, 'Run this on that machine:', line, plan?.choice.manager ?? null)
  if (installer.manager === 'nix') return nixStep(raised)
  if (installer.manager === 'brew') return brewStep(raised)
  const manager = installer.manager === null ? undefined : exactManagers.get(installer.manager)
  if (manager !== undefined && plan?.choice.basis === 'installer') {
    const argv = manager.to(tool, raised.wanted)
    return {
      step: {
        tool,
        command: lineOf(argv),
        by: 'notrecode',
        manager: installer.manager,
        to: raised.wanted,
        undo: lineOf(manager.to(tool, raised.from)),
        needsBytes: manager.bytes,
        note: '',
      },
      argv,
    }
  }
  if (plan?.choice.basis === 'installer' && line !== null)
    return byPerson(
      tool,
      planned?.needsRoot === true ? 'It needs that machine’s password, so run this there yourself:' : 'Run this on that machine:',
      line,
      installer.manager,
    )

  return byPerson(
    tool,
    `How ${tool} got on that machine is not known. Raise it to ${raised.exact ? raised.wanted : `${raised.minimum} or newer`} the way it was installed; it answers from ${installer.path ?? 'an unknown place'}.`,
    null,
  )
}

const BrewInfo = Schema.fromJsonString(
  Schema.Struct({
    formulae: Schema.Array(Schema.Struct({ name: Schema.String, pinned: Schema.Boolean, versions: Schema.Struct({ stable: Schema.NullOr(Schema.String) }) })),
  }),
)
const decodeBrewInfo = Schema.decodeUnknownOption(BrewInfo)

/** `node@24` for `/opt/homebrew/Cellar/node@24/24.10.0/bin/node`: the formula that owns the copy, which is not always the tool's name. */
const formulaOf = (tool: string, installedAt: string | null) => /\/Cellar\/([^/]+)\//u.exec(installedAt ?? '')?.[1] ?? tool

const brewOffer = Effect.fn('fleet host tools brew offer')(function* (input: { readonly tool: string; readonly installedAt: string | null }) {
  const formula = formulaOf(input.tool, input.installedAt)
  const told = yield* captureProcess({
    command: 'brew',
    args: ['info', '--json=v2', formula],
    timeout: Duration.seconds(30),
    maxBytes: 512 * 1024,
  }).pipe(Effect.option)
  const info = Option.flatMap(told, ({ exitCode, stdout }) => (exitCode === 0 ? decodeBrewInfo(stdout) : Option.none()))
  const found = Option.getOrUndefined(info)?.formulae[0]
  const version = found?.versions.stable

  return found === undefined || version === undefined || version === null ? null : ({ formula, version, pinned: found.pinned } satisfies BrewOffer)
})

/** An upgrade raises what it was asked to and nothing else: no catalog refresh that moves the offer, no clean-up, no dependents. */
const brewEnvironment = {
  HOMEBREW_NO_AUTO_UPDATE: '1',
  HOMEBREW_NO_INSTALL_CLEANUP: '1',
  HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK: '1',
  HOMEBREW_NO_ENV_HINTS: '1',
}

/** How long a step's caller waits. A source build is the slowest; the step itself is never killed half way. */
const stepTimeout = Duration.minutes(30)

/** The last lines a failed step printed: where a package manager says what went wrong. */
const lastLines = (text: string) =>
  text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')
    .slice(-6)
    .join('\n')

/** What a compiler or a package manager prints when the disk is full, usually under lines about something else. */
const diskFull = /No space left on device|ENOSPC/u

/** Runs a step's commands in order, to the end of each: a manager killed in the middle leaves a half-installed tool. */
const run = Effect.fn('fleet host tool step')(function* (runnable: RunnableStep) {
  yield* Effect.annotateCurrentSpan({ tool: runnable.step.tool, manager: runnable.step.manager ?? 'none' })
  for (const [command, ...args] of runnable.argv) {
    const ran = yield* captureProcess({ command, args, env: brewEnvironment, timeout: stepTimeout, maxBytes: 16 * 1024, writes: true }).pipe(Effect.result)
    if (ran._tag === 'Failure') return `${command} did not start.`
    if (ran.success.timedOut) return `${command} has not finished after ${Duration.format(stepTimeout)}. It goes on there.`
    if (ran.success.exitCode !== 0) {
      const said = lastLines(`${ran.success.stdout}\n${ran.success.stderr}`)
      if (said === '') return `${command} ended with exit code ${ran.success.exitCode ?? 'none'}.`
      return diskFull.test(said) ? `The disk filled up.\n${said}` : said
    }
  }

  return null
})

export const HostToolSteps = { stepOf, brewOffer, formulaOf, run }
