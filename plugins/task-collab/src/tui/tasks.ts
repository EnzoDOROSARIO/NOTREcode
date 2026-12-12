import { presentation, type StatusRole } from '@notrecode/cli-plugin/presentation'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@notrecode/cli-plugin/tui'
import { Schema } from 'effect'
import { type Task, Task as TaskSchema, Contributor, TaskDetail, TaskReceipt, VerificationResult } from '../contracts.ts'
import { TextKit } from '@notrecode/runtime-contracts/text'

/**
 * The tasks the backlog items were published as: what state each reached, how many contributors hold it and what
 * decides that it is done. `c` claims the selected one, `v` verifies a contributed one after a second press, `r` lists
 * the receipts this installation signed, and Enter reads the task itself.
 */

/** The same minute-precision stamp the other screens print, in UTC so a frame is the same on every machine. */
const moment = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

/** Each state's role in the shared status vocabulary, so a task reads with the same glyph as a run in the same state. */
const roles = { open: 'pending', verifying: 'waiting', completed: 'ok', cancelled: 'cancelled' } satisfies Record<Task['state'], StatusRole>

/** What a row's keys read: which task it is, and whether it still takes a claim or a verification. */
const RowKey = Schema.Struct({
  task: Schema.String,
  state: Schema.Literals(['open', 'verifying', 'completed', 'cancelled']),
  contributions: Schema.Int,
})

/**
 * The row a fresh installation lists instead of an empty screen names no task, so no key can act on it: each key refuses
 * it with what it wanted to do, that nothing is published, and the two commands that publish the first task.
 */
const nothingPublished = (refused: string) =>
  `${refused}: nothing is published here yet; publish a backlog item as a task first: \`notre tool backlog.create title="…"\`, then \`notre tool tasks.publish item=<id>\``

const keyOf = (row: ScreenRow, refused: string) => {
  if (row.key === 'nothing-published') throw new Error(nothingPublished(refused))
  return ScreenSpecs.decode(RowKey, row.data)
}

/** How a task counts as done, in the words a person reads it in: a command that must exit 0, or a reviewer agent. */
const verificationText = (task: Task): string =>
  task.verification._tag === 'Command' ? `a command: ${task.verification.command}` : `reviewer agent ${task.verification.agent}`

const verified = (receipt: { readonly verified: boolean }) => (receipt.verified ? 'receipt signed and verified' : 'receipt FORGED')

const contributions = (count: number) => TextKit.plural({ count: count, one: 'contribution' })

const contributors = (task: Task) => `${task.activeContributors}/${task.maxContributors} contributors`

const taskRow = (task: Task): ScreenRow => ({
  key: task.id,
  label: `${presentation.statusGlyph(roles[task.state])} ${task.title} · ${task.state}`,
  detail: [task.activeContributors === 0 ? 'unclaimed' : contributors(task), contributions(task.contributions)].join(' · '),
  data: { task: task.id, state: task.state, contributions: task.contributions },
})

/** Every published task newest first, or one row naming what publishes the first: a task starts as a backlog item. */
const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const listed = ScreenSpecs.decode(Schema.Array(TaskSchema), output)
  if (listed.length > 0) return listed.map(taskRow)
  return [
    {
      key: 'nothing-published',
      label: '○ no tasks published',
      detail:
        'publish a backlog item as a task: `notre tool backlog.create title="…"`, then `notre tool tasks.publish item=<id>` names its pool and how a pass counts',
      data: { task: '', state: 'open', contributions: 0 },
    },
  ]
}

/** One task as `tasks.get` answers it: its state, what decides it is done, who holds it, and every receipted step. */
const detailText = (output: Schema.Json): string => {
  const detail = ScreenSpecs.decode(TaskDetail, output)
  const { task } = detail
  return [
    `${task.title} · ${task.state}`,
    `b:${task.id} · published by ${task.publishedBy.id} at ${moment(task.publishedAt)}${task.completedAt === null ? '' : ` · completed ${moment(task.completedAt)}`}`,
    `verification: ${verificationText(task)} · a pass ${task.doneWhen === 'verified' ? 'marks the item done' : 'moves it to review, where a person marks it done'}`,
    `${contributors(task)} · ${contributions(task.contributions)}${task.lastVerification === null ? '' : ` · last verification ${task.lastVerification}`}`,
    ...(detail.contributors.length === 0
      ? ['no contributor holds a claim · time to contribute with `c`, then `notre tool tasks.contribute task=<id> summary="…"`']
      : detail.contributors.map(entry => `claim: ${entry.participant.id} until ${moment(entry.until)}`)),
    ...detail.contributions.map(
      entry =>
        `${entry.receipt.verified ? '✓' : '✗'} ${entry.summary}${entry.ref === null ? '' : ` · ${entry.ref}`} · ${entry.participant.id} · ${verified(entry.receipt)}`,
    ),
    ...detail.verifications.map(
      entry =>
        `${entry.passed ? '✓' : '✗'} attempt ${entry.attempt} ${entry.passed ? 'passed' : 'failed'} · ${entry.output.split('\n')[0] ?? ''} · ${verified(entry.receipt)}`,
    ),
  ].join('\n')
}

/** What `c` sends, or why this row takes no claim: a refusal reads as the next step, never as a dead end. */
const claimInput = (row: ScreenRow): Schema.Json => {
  const key = keyOf(row, 'nothing to claim yet')
  if (key.state === 'completed') throw new Error('that task is done: a claim on it would have nothing left to contribute; publish another item instead')
  if (key.state === 'cancelled') throw new Error('that task was withdrawn: nobody claims it any more; publish another item instead')
  return { task: key.task }
}

/** What `v` sends, or why this row cannot be verified: a task with no contribution has nothing to check. */
const verifyInput = (row: ScreenRow): Schema.Json => {
  const key = keyOf(row, 'nothing to verify yet')
  if (key.state === 'completed') throw new Error('that task already passed its verification: publish another item to check the work again')
  if (key.state === 'cancelled') throw new Error('that task was withdrawn: nothing verifies it now; publish another item instead')
  if (key.contributions === 0)
    throw new Error(`nothing to verify yet: record the work first with \`notre tool tasks.contribute task=${key.task} summary="…"\`, then press v`)
  return { task: key.task }
}

/** Who holds the lease: the person at this terminal claims as the installation's participant, always "you". */
const claimedBy = (contributor: { readonly participant: { readonly id: string; readonly kind: string } }): string =>
  contributor.participant.kind === 'human' ? 'you' : contributor.participant.id

const claimedText = (output: Schema.Json): string => {
  const contributor = ScreenSpecs.decode(Contributor, output)
  return [
    `claimed by ${claimedBy(contributor)} until ${moment(contributor.until)}`,
    `contribute what you did with \`notre tool tasks.contribute task=${contributor.task} summary="…"\`, then v verifies it`,
  ].join('\n')
}

/**
 * What the verification answered: the attempt, the check's output, the receipt it signed, and what that means for the
 * task. A pass does not say where the backlog item went: the result carries no destination, and the publish policy picks
 * it (`review` by default, `done` under `doneWhen: verified`), while the hand-back may itself refuse. Detail reads the
 * task as it now stands, so the result points there instead of guessing.
 */
const verifiedText = (output: Schema.Json): string => {
  const result = ScreenSpecs.decode(VerificationResult, output)
  return [
    `verification ${result.attempt} of b:${result.task}: ${result.passed ? 'passed' : 'failed'}`,
    ...result.output.split('\n').slice(0, 3),
    verified(result.receipt),
    result.passed ? 'the task is completed: ⏎ on its row reads its state and receipts' : 'the task stayed open, for more contributions',
  ].join('\n')
}

const receiptsText = (output: Schema.Json): string => {
  const receipts = ScreenSpecs.decode(Schema.Array(TaskReceipt), output)
  if (receipts.length === 0) return 'no receipts yet: contribute to the task first (`notre tool tasks.contribute task=<id> summary="…"`)'
  return receipts
    .map(
      receipt =>
        `${receipt.verified ? '✓' : '✗ FORGED'} ${receipt.kind} · ${receipt.participant.id} · ${moment(receipt.at)} · ${receipt.text.split('\n')[0] ?? ''}`,
    )
    .join('\n')
}

/** The tasks published on this installation's backlog, and the four things a person does with one. */
const tasksScreen: ScreenSpec = {
  id: 'tasks',
  title: 'Tasks',
  slash: 'tasks',
  load: { operation: 'tasks.list', input: () => ({}) },
  rows,
  actions: [
    {
      key: 'c',
      label: 'Claim',
      operation: 'tasks.claim',
      input: claimInput,
      confirm: false,
      after: 'result',
      format: claimedText,
    },
    {
      key: 'v',
      label: 'Verify',
      operation: 'tasks.verify',
      input: verifyInput,
      confirm: true,
      after: 'result',
      format: verifiedText,
    },
    {
      key: 'r',
      label: 'Receipts',
      operation: 'tasks.receipts',
      input: row => ({ task: keyOf(row, 'no receipts yet').task }),
      confirm: false,
      after: 'result',
      format: receiptsText,
    },
    {
      key: 'return',
      label: 'Detail',
      operation: 'tasks.get',
      input: row => ({ task: keyOf(row, 'no task to read yet').task }),
      confirm: false,
      after: 'result',
      format: detailText,
    },
  ],
}

/** The `./tui/tasks` module `notrecode.tui` declares: the TUI loads it the first time `/tasks` opens. */
export default tasksScreen
