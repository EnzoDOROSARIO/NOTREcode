import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@notrecode/cli-plugin/tui'
import { Schema } from 'effect'
import { type Mail, Mail as MailSchema } from '../contracts.ts'

/**
 * Messages between agents and people, as `agents.read` answers them: the plugin's own `Mail` contract, decoded once at
 * the screen boundary so the rows below take the decoded type rather than a copy that could drift from it.
 */
const Mails = Schema.Array(MailSchema)

const MailRef = Schema.Struct({ id: Schema.String })

const idOf = (row: ScreenRow) => ScreenSpecs.decode(MailRef, row.data).id

/** Each state at a glance: not yet posted, posted, a turn's prompt reached it, answered, or ended by a guard. */
const glyphs = {
  queued: '◌',
  delivered: '◍',
  read: '◉',
  answered: '✓',
  refused: '✗',
  failed: '✗',
} satisfies Record<Mail['state'], string>

/** The opening of the message: one row is one message, and Enter shows the whole body. */
const firstLine = (body: string) => body.split('\n')[0] ?? ''

/** An instant in UTC to the millisecond with an explicit `Z`, so two installations comparing a mail read the same one. */
const at = (millis: number): string => new Date(millis).toISOString()

/**
 * When the message reached each state it is in: accepted (`createdAt`), and only the later stamps it has. A mail that no
 * turn read yet names no read time, rather than a zero that would read as an instant in 1970.
 */
const lifecycle = (mail: Mail): ReadonlyArray<string> => [
  `queued ${at(mail.createdAt)}`,
  ...(mail.deliveredAt === null ? [] : [`delivered ${at(mail.deliveredAt)}`]),
  ...(mail.readAt === null ? [] : [`read ${at(mail.readAt)}`]),
]

const detailOf = (mail: Mail) =>
  [
    `${mail.state} · ${mail.from.id} → ${mail.to}`,
    ...(mail.replyTo === null ? [] : [`replies to ${mail.replyTo}`]),
    ...(mail.answerId === null ? [] : [`answered by ${mail.answerId}`]),
    ...(mail.reason === null ? [] : [mail.reason]),
  ].join(' · ')

/** One row per message, in the order `agents.read` answers (newest first), each with where it is in its life. */
const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> =>
  ScreenSpecs.decode(Mails, output).map(mail => ({
    key: mail.id,
    label: `${glyphs[mail.state]} ${firstLine(mail.body)}`,
    detail: detailOf(mail),
    data: { id: mail.id },
  }))

/**
 * One message as Enter reads it: its state, who wrote it and where it went, the message it answers, when it passed each
 * state of its life, and the body.
 */
const entryText = (output: Schema.Json): string => {
  const mail = ScreenSpecs.decode(MailSchema, output)
  return [
    `${mail.state} · ${mail.from.id} → ${mail.to}`,
    `message ${mail.id}${mail.replyTo === null ? '' : ` · answers ${mail.replyTo}`}${mail.answerId === null ? '' : ` · answered by ${mail.answerId}`}`,
    ...lifecycle(mail),
    ...(mail.reason === null ? [] : [mail.reason]),
    '',
    mail.body,
  ].join('\n')
}

/**
 * The messages this installation sent and received: `/mail` lists them with their delivery state, Enter reads one whole,
 * and `r` answers it through @notrecode/agent-mail's `agents.send` with `replyTo`, so the answer goes back to the thread the
 * message came from (or to the person's inbox) the way an agent's answer does. Answering is the person's own decision, so
 * it stays behind this screen and its form: the paired agent channel drives no command that sends.
 */
const mailScreen: ScreenSpec = {
  id: 'mail',
  title: 'Mail',
  slash: 'mail',
  load: { operation: 'agents.read', input: () => ({ box: 'all', limit: 100 }) },
  rows,
  actions: [
    {
      key: 'return',
      label: 'Read',
      operation: 'agents.mail',
      input: row => ({ id: idOf(row) }),
      confirm: false,
      after: 'result',
      format: entryText,
    },
    {
      key: 'r',
      label: 'Answer',
      operation: 'agents.send',
      input: row => ({ body: '', replyTo: idOf(row) }),
      confirm: false,
      after: 'form',
    },
  ],
}

export default mailScreen
