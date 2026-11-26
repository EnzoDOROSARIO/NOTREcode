import { Effect, Schema } from 'effect'
import { Command, type Update } from 'foldkit'
import type { HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { Button } from 'foldkit-mixins-ui'
import { inlineError, settingsNote, settingsPanel } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { ButtonStyles } from '../ui/button.ts'
import { Message, type Model, ProfileList, type ProfileLook, type ProfileRow } from './profiles.ts'

const ProfileDocument = Schema.Struct({
  document: Schema.Struct({ layout: Schema.optionalKey(Schema.String), theme: Schema.optionalKey(Schema.String) }),
})
const UseResult = Schema.Struct({ hint: Schema.String, name: Schema.NullOr(Schema.String) })

const noLook: ProfileLook = { profile: null, theme: null, layout: null }

/** `profiles.list`, then the active profile's `theme` and `layout` (`profiles.get`). */
const Load = Command.define('LoadProfiles', {
  messages: [Message.Loaded, Message.Failed],
  execute: KernelClient.use(client =>
    Effect.gen(function* () {
      const list = yield* Effect.flatMap(client.invokeById('profiles.list', {}), Schema.decodeUnknownEffect(ProfileList))
      const active = list.active
      if (active === null || active.source === 'missing') return Message.Loaded({ list, look: noLook })
      const detail = yield* Effect.flatMap(client.invokeById('profiles.get', { name: active.name }), Schema.decodeUnknownEffect(ProfileDocument))
      return Message.Loaded({ list, look: { profile: active.name, theme: detail.document.theme ?? null, layout: detail.document.layout ?? null } })
    }),
  ).pipe(Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) })))),
})

const UseProfile = Command.define('UseProfile', {
  args: { name: Schema.NullOr(Schema.String) },
  messages: [Message.Used, Message.Failed],
  execute: ({ name }: { readonly name: string | null }) =>
    KernelClient.use(client => client.invokeById('profiles.use', name === null ? { clear: true } : { name })).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(UseResult)),
      Effect.map(result => Message.Used({ notice: result.hint })),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    Load: () => ({ model, commands: [Load()] }),
    Loaded: ({ list, look }) => ({ model: { ...model, list, look, busy: '', error: '' } }),
    Use: ({ name }) => ({ model: { ...model, busy: name, notice: '', error: '' }, commands: [UseProfile({ name })] }),
    Clear: () => ({ model: { ...model, busy: 'defaults', notice: '', error: '' }, commands: [UseProfile({ name: null })] }),
    Used: ({ notice }) => ({ model: { ...model, notice }, commands: [Load()] }),
    Failed: ({ message: error }) => ({ model: { ...model, busy: '', error } }),
  })

const styles = {
  list: css.class({
    display: 'flex',
    flexDirection: 'column',
    margin: 0,
    padding: 0,
    listStyle: 'none',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
  }),
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.5,
    minHeight: '52px',
    paddingBlock: 1,
    paddingInline: 1.75,
    borderLeftWidth: '2px',
    borderLeftStyle: 'solid',
    borderLeftColor: 'transparent',
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
    '&[data-active="true"]': { borderLeftColor: 'accent' },
    phone: { flexWrap: 'wrap' },
  }),
  text: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, flex: '1 1 auto', minWidth: 0 }),
  name: css.class({ fontSize: 'md', fontWeight: 'medium', overflowWrap: 'anywhere' }),
  meta: css.class({ color: 'fg-muted', fontSize: 'sm' }),
  current: css.class({ color: 'accent-ink', fontSize: 'sm', whiteSpace: 'nowrap' }),
  head: css.class({ margin: 0, fontSize: 'md' }),
}

/** How a person reads `selectedBy` (the runtime's `ProfileSelectedBy`). */
const selectedByText: Readonly<Record<string, string>> = {
  invocation: 'chosen with --profile or MAOCODE_PROFILE',
  installation: 'the installation default',
  'installation-project': 'the installation default for this project',
  project: 'this project’s choice',
}

const rowView = (model: Model, row: ProfileRow, h: HtmlBuilder<Message>) => {
  // No profile applies: the defaults are `minimal`'s, so that row is the current one.
  const current = row.active || (model.list?.active === null && row.name === 'minimal')
  return h.keyed('li')(
    row.name,
    [h.Class(styles.row), h.DataAttribute('profile', row.name), h.DataAttribute('active', String(current))],
    [
      h.div(
        [h.Class(styles.text)],
        [
          h.span([h.Class(styles.name)], [row.name]),
          row.description === '' ? null : h.span([h.Class(styles.meta)], [row.description]),
          h.span(
            [h.Class(styles.meta)],
            [
              row.source === 'builtin' ? 'Built in' : row.source === 'project' ? 'In this project' : 'In your home',
              row.shadowed ? ' · hidden by your home copy' : '',
            ],
          ),
        ],
      ),
      current
        ? h.span([h.Class(styles.current)], ['Active'])
        : Button.view(
            {
              label: model.busy === row.name ? 'Switching…' : 'Use',
              style: ButtonStyles.secondarySm,
              disabled: model.busy !== '',
              onClick: Message.Use({ name: row.name }),
              attributes: { button: [h.DataAttribute('profile-use', row.name), h.AriaLabel(`Use the ${row.name} profile`)] },
            },
            h,
          ),
    ],
  )
}

const view = defineView<Model, Message>((model, h) => {
  const active = model.list?.active ?? null
  // A refused read is not "no profile applies": the headline only claims the defaults once the list actually said so.
  const summary =
    model.list === null
      ? model.error === ''
        ? 'Reading profiles…'
        : 'The active profile could not be read; the profiles are not shown.'
      : active === null
        ? 'The defaults (minimal): no profile applies here.'
        : `${active.name}, ${selectedByText[active.selectedBy] ?? active.selectedBy}${active.source === 'missing' ? ' — that profile is gone; pick another or go back to the defaults' : ''}.`
  return h.section(
    [h.Id('profiles'), h.Class(settingsPanel)],
    [
      h.p([h.Id('profile-active'), h.Class(styles.head), h.DataAttribute('active-profile', active?.name ?? '')], [summary]),
      model.look.theme === null && model.look.layout === null
        ? null
        : h.p(
            [h.Class(settingsNote)],
            [
              [model.look.theme === null ? '' : `Theme ${model.look.theme}`, model.look.layout === null ? '' : `layout ${model.look.layout}`]
                .filter(part => part !== '')
                .join(' · '),
              ' from the profile.',
            ],
          ),
      model.list === null
        ? model.error === ''
          ? h.p([h.Class(settingsNote), h.AriaBusy(true)], ['Reading profiles…'])
          : null
        : h.ul(
            [h.Class(styles.list)],
            model.list.profiles.map(row => rowView(model, row, h)),
          ),
      active === null
        ? null
        : Button.view(
            {
              label: 'Back to the defaults',
              style: ButtonStyles.ghostSm,
              disabled: model.busy !== '',
              onClick: Message.Clear(),
              attributes: { button: [h.Id('profile-clear')] },
            },
            h,
          ),
      model.notice === '' ? null : h.p([h.Class(settingsNote), h.Role('status')], [model.notice]),
      model.error === '' ? null : h.p([h.Class(inlineError), h.Role('alert')], [model.error]),
    ],
  )
})

export const body: Bundle.Body<Model, Message, void, never, KernelClient, void> = { update, view }
