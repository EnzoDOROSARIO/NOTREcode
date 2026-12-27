import type { HostToolsPlan, HostToolsReport, HostToolsUpdate, ToolPlanStep, ToolUpdateStep } from '../contracts.ts'

/**
 * What the Fleet panel says about an update of tools: the plan a person confirms, how far an approved one is, and what
 * came of it. One place, so the closed row, the opened machine and the line above the list never tell it differently.
 */

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`

const managers = new Map([
  ['brew', 'Homebrew'],
  ['nix', 'Nix'],
])

/** `2.43.0 → 2.45.0`; a missing side is said in a word, never left out. */
const change = (from: string | null, to: string | null) => (to === null ? (from ?? 'Not installed') : `${from ?? 'not installed'} → ${to}`)

const runnable = (plan: HostToolsPlan) => (plan.blocked === null ? plan.steps.filter(step => step.by === 'notrecode') : [])
const byPerson = (plan: HostToolsPlan) => plan.steps.filter(step => step.by === 'person')

/** The tools a press would update now. In an update of every machine, a busy one is left out: it may still be skipped. */
const counted = (plans: ReadonlyArray<HostToolsPlan>, every: boolean) => {
  const machines = plans.filter(plan => runnable(plan).length > 0 && (!every || plan.busy === null))
  return { plans: machines, machines: machines.length, tools: machines.reduce((sum, plan) => sum + runnable(plan).length, 0) }
}

const isLive = (update: HostToolsUpdate | undefined) => update !== undefined && (update.state === 'waiting' || update.state === 'running')

const inState = (update: HostToolsUpdate, state: ToolUpdateStep['state']) => update.steps.filter(step => step.state === state)

/** `1 of 2`: the tool it is on, among those approved. */
const placeOf = (update: HostToolsUpdate) => {
  const ended = update.steps.filter(step => step.state === 'done' || step.state === 'failed').length
  return `${Math.min(ended + 1, update.steps.length)} of ${update.steps.length}`
}

/** What came of an update that ended, or what one that has not is doing. */
const titleOf = (update: HostToolsUpdate) => {
  const done = inState(update, 'done').length
  const failed = inState(update, 'failed').length
  if (update.state === 'waiting') return 'Update waits'
  if (update.state === 'running') return inState(update, 'unknown').length > 0 ? 'Update: checking again' : `Updating, ${placeOf(update)}`
  if (update.state === 'done') return `${plural(done, 'tool')} updated`
  if (update.state === 'skipped') return 'Update skipped'
  if (update.state === 'stopped') return `Update stopped, ${done} of ${update.steps.length} done`
  if (failed === 0) return 'Not updated'
  return done === 0 ? `${plural(failed, 'tool')} not updated` : `${done} updated, ${failed} failed`
}

/** Why it waits or what ended it, without the word the title already says. */
const reasonOf = (update: HostToolsUpdate) => {
  if (update.stopping) return 'Stops after this tool.'
  if (update.sentence === null) return update.state === 'waiting' ? 'It is next.' : ''
  const said = update.sentence.replace(/^(?:Waits|Skipped|Stopped): /u, '')
  return `${said.charAt(0).toUpperCase()}${said.slice(1)}`
}

/** One closed row's line about its update. */
const rowLineOf = (update: HostToolsUpdate) => {
  const running = inState(update, 'running')[0]
  if (update.state === 'running' && running !== undefined) return `Updating ${running.tool}, ${placeOf(update)}`
  const reason = update.state === 'waiting' || update.state === 'skipped' ? reasonOf(update) : ''
  return reason === '' ? titleOf(update) : `${titleOf(update)}: ${reason.charAt(0).toLowerCase()}${reason.slice(1).replace(/\.$/u, '')}`
}

/** What a step of an update says after its versions. */
const stepWords = {
  waiting: 'waits',
  running: 'updating…',
  done: 'updated',
  failed: 'failed',
  unknown: 'unknown, checking again',
  'not-run': 'not run',
} as const satisfies Readonly<Record<ToolUpdateStep['state'], string>>

/** The versions of one step: what was found once it ran, never what was hoped for. */
const stepVersions = (step: ToolUpdateStep) => {
  if (step.state === 'done') return change(step.from, step.found)
  if (step.state === 'failed') return step.found === step.from ? `Still ${step.from ?? 'not installed'}` : `Now ${step.found ?? 'unknown'}`
  return step.state === 'not-run' || step.state === 'unknown' ? (step.from ?? 'Not installed') : change(step.from, step.to)
}

/** How NOTREcode raises it, which rule picks the version, and whether it can go back. */
const howOf = (step: ToolPlanStep) =>
  [step.manager === null ? '' : `with ${managers.get(step.manager) ?? step.manager}`, step.rule, step.undo === null ? 'cannot be put back' : 'can be put back']
    .filter(Boolean)
    .join(' · ')

interface FleetUpdate {
  readonly hosts: ReadonlyArray<string>
  readonly live: boolean
  readonly line: string
}

/** The last "every machine" that waits, runs, or whose result nobody dismissed; null without one. */
const everyOf = (reports: ReadonlyArray<HostToolsReport>): FleetUpdate | null => {
  const all = reports
    .flatMap(report => (report.update?.group == null ? [] : [{ name: report.name === '' ? report.host : report.name, update: report.update }]))
    .sort((left, right) => left.update.askedAt - right.update.askedAt)
  const group = all.at(-1)?.update.group
  if (group === undefined) return null
  const members = all.filter(({ update }) => update.group === group)
  const hosts = members.map(({ update }) => update.host)
  const live = members.filter(({ update }) => isLive(update))
  const current = live[0]
  if (current !== undefined)
    return { hosts, live: true, line: `Updating ${current.name}, ${members.length - live.length + 1} of ${plural(members.length, 'machine')}` }
  const updated = members.filter(({ update }) => inState(update, 'done').length > 0)
  const tools = updated.reduce((sum, { update }) => sum + inState(update, 'done').length, 0)
  const named = (state: HostToolsUpdate['state'], word: string) => {
    const names = members.filter(({ update }) => update.state === state).map(({ name }) => name)
    return names.length === 0 ? '' : `${names.join(', ')} ${word}`
  }
  const line = [
    tools === 0 ? 'No tool updated' : `${plural(tools, 'tool')} updated on ${plural(updated.length, 'machine')}`,
    named('failed', 'failed'),
    named('stopped', 'stopped'),
    named('skipped', 'skipped'),
  ]
    .filter(Boolean)
    .join(' · ')
  return { hosts, live: false, line }
}

/** The machines of a plan for every machine that need no block of their own, in one line. */
const restOf = (plans: ReadonlyArray<HostToolsPlan>) => {
  const quiet = plans.filter(plan => runnable(plan).length === 0 && (plan.blocked !== null || byPerson(plan).length === 0))
  const fine = quiet.filter(plan => plan.blocked === null).map(plan => plan.name)
  return [
    fine.length === 0 ? '' : `Nothing to update on ${fine.join(', ')}.`,
    ...quiet.flatMap(plan => (plan.blocked === null ? [] : [`${plan.name} is left out: ${plan.blocked.charAt(0).toLowerCase()}${plan.blocked.slice(1)}`])),
  ]
    .filter(Boolean)
    .join(' ')
}

export const UpdateWords = {
  byPerson,
  change,
  counted,
  everyOf,
  howOf,
  isLive,
  plural,
  reasonOf,
  restOf,
  rowLineOf,
  runnable,
  stepVersions,
  stepWords,
  titleOf,
}
