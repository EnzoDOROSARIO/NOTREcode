import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@maocode/cli-plugin/tui'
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

/** One message as Enter reads it: its state, who wrote it and where it went, the message it answers, and the body. */
const entryText = (output: Schema.Json): string => {
  const mail = ScreenSpecs.decode(MailSchema, output)
  return [
    `${mail.state} · ${mail.from.id} → ${mail.to}`,
    `message ${mail.id}${mail.replyTo === null ? '' : ` · answers ${mail.replyTo}`}${mail.answerId === null ? '' : ` · answered by ${mail.answerId}`}`,
    ...(mail.reason === null ? [] : [mail.reason]),
    '',
    mail.body,
  ].join('\n')
}

/**
 * The messages this installation sent and received: `/mail` lists them with their delivery state, Enter reads one whole,
 * and `r` answers it through @maocode/agent-mail's `agents.send` with `replyTo`, so the answer goes back to the thread the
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
