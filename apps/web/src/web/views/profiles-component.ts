import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { Context, Effect, Schema, Stream } from 'effect'
import { inlineError, settingsNote, settingsPanel } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { ProfileList, ProfileLook, type ProfileRow } from './profiles.ts'

/**
 * Settings › Profile as an Effect UI island (`effect-ui/island.ts`): the active profile with where it came from, one row
 * per profile with a switch, and the way back to the defaults. It reads and writes through `profiles.*` only — by
 * operation id, with the fields it reads decoded here, so the page never carries the profile contracts (they import the
 * runtime's config module) — and tells the page what the active profile asks of it, so a switch repaints the theme and
 * applies the layout preset (`plans/30-effect-ui.md`, phase 1).
 */

const ProfileDocument = Schema.Struct({
  document: Schema.Struct({ layout: Schema.optionalKey(Schema.String), theme: Schema.optionalKey(Schema.String) }),
})
const UseResult = Schema.Struct({ hint: Schema.String, name: Schema.NullOr(Schema.String) })

const noLook: ProfileLook = { profile: null, theme: null, layout: null }

type Kernel = Context.Service.Shape<typeof KernelClient>

const failed = (error: unknown) => Effect.succeed(ProfilesMessage.Failed({ message: describeError(error) }))

/** `profiles.list`, then the active profile's `theme` and `layout` (`profiles.get`). */
const readProfiles = (client: Kernel) =>
  Effect.gen(function* () {
    const list = yield* Effect.flatMap(client.invokeById('profiles.list', {}), Schema.decodeUnknownEffect(ProfileList))
    const active = list.active
    // No profile applies (or the chosen one is gone): there is no document to read, and the defaults' look is `minimal`'s.
    if (active === null || active.source === 'missing') return { list, look: noLook }
    const detail = yield* Effect.flatMap(client.invokeById('profiles.get', { name: active.name }), Schema.decodeUnknownEffect(ProfileDocument))
    return { list, look: { profile: active.name, theme: detail.document.theme ?? null, layout: detail.document.layout ?? null } }
  })

export const ProfilesMessage = UiSchema.TaggedEnum({
  Loaded: { list: ProfileList, look: ProfileLook },
  /** A switch finished: what the profiles are now, and the notice the operation answered with. */
  Used: { notice: Schema.String, list: ProfileList, look: ProfileLook },
  Failed: { message: Schema.String },
  Refresh: {},
  UseAsked: { name: Schema.String },
  ClearAsked: {},
})

/**
 * What the island tells the page: the profiles as they now stand, and what the active one asks of the page. A read and a
 * switch both end here, because both leave a look the page applies (a theme to repaint with, a preset to lay out).
 */
export const ProfilesEvents = UiSchema.TaggedEnum({ Switched: { list: ProfileList, look: ProfileLook } })

type ProfilesMessage = typeof ProfilesMessage.Type

/** The profiles and the active one's look: the only read this panel makes. */
export class LoadProfiles extends Command.Service<LoadProfiles>()('profiles-island/LoadProfiles', {
  args: {},
  success: ProfilesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        readProfiles(client).pipe(
          Effect.map(({ list, look }) => ProfilesMessage.Loaded({ list, look })),
          Effect.catch(error => failed(error)),
        )
    }),
  )
}

/** One switch (`name`) or the way back to the defaults (`null`), then the profiles as they now stand. */
export class UseProfile extends Command.Service<UseProfile>()('profiles-island/UseProfile', {
  args: { name: Schema.NullOr(Schema.String) },
  success: ProfilesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ name }: { readonly name: string | null }) =>
        client.invokeById('profiles.use', name === null ? { clear: true } : { name }).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(UseResult)),
          Effect.flatMap(result => readProfiles(client).pipe(Effect.map(({ list, look }) => ProfilesMessage.Used({ notice: result.hint, list, look })))),
          Effect.catch(error => failed(error)),
        )
    }),
  )
}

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

const sourceText = (row: ProfileRow) =>
  `${row.source === 'builtin' ? 'Built in' : row.source === 'project' ? 'In this project' : 'In your home'}${row.shadowed ? ' · hidden by your home copy' : ''}`

/** The active profile in one line, and why it is the active one. */
const summaryOf = (model: ProfilesModel, active: ProfileList['active']) => {
  // A refused read is not "no profile applies": the headline only claims the defaults once the list actually said so.
  if (model.list === null) {
    return model.error === '' ? 'Reading profiles…' : 'The active profile could not be read; the profiles are not shown.'
  }
  if (active === null) return 'The defaults (minimal): no profile applies here.'
  return `${active.name}, ${selectedByText[active.selectedBy] ?? active.selectedBy}${active.source === 'missing' ? ' — that profile is gone; pick another or go back to the defaults' : ''}.`
}

/** What the active profile asks of the page, when it asks anything. */
const lookText = (look: ProfileLook) =>
  [look.theme === null ? '' : `Theme ${look.theme}`, look.layout === null ? '' : `layout ${look.layout}`].filter(part => part !== '').join(' · ') +
  ' from the profile.'

const ProfilesModelSchema = Schema.Struct({
  list: Schema.NullOr(ProfileList),
  look: ProfileLook,
  /** The profile a switch is on its way to, `''` for none. */
  busy: Schema.String,
  notice: Schema.String,
  error: Schema.String,
})
type ProfilesModel = typeof ProfilesModelSchema.Type
type H = Html.Tags<ProfilesMessage>

const ProfilesDef = Html.component({
  name: 'Profiles',
  model: ProfilesModelSchema,
  message: ProfilesMessage,
  events: ProfilesEvents,
})

const rowView = (h: H, model: ProfilesModel, row: ProfileRow) => {
  // No profile applies: the defaults are `minimal`'s, so that row is the current one.
  const current = row.active || (model.list?.active === null && row.name === 'minimal')
  return h.li
    .key(row.name)
    .class(styles.row)
    .attr('data-profile', row.name)
    .attr('data-active', String(current))
    .children(
      h.div
        .class(styles.text)
        .children(
          h.span.class(styles.name).children(row.name),
          row.description === '' ? null : h.span.class(styles.meta).children(row.description),
          h.span.class(styles.meta).children(sourceText(row)),
        ),
      current
        ? h.span.class(styles.current).children('Active')
        : Button(h, {
            props: { type: 'button', disabled: model.busy !== '' },
            onPress: ProfilesMessage.UseAsked({ name: row.name }),
          })
            .attr('id', `profile-use-${row.name}`)
            .attr('data-profile-use', row.name)
            .attr('aria-label', `Use the ${row.name} profile`)
            .class(buttonClasses.secondarySm)
            .children(model.busy === row.name ? 'Switching…' : 'Use'),
    )
}

export const ProfilesNoDeps = ProfilesDef.make({
  init: $ => $.set({ list: null, look: noLook, busy: '', notice: '', error: '' }).run(LoadProfiles.make({})),
  update: {
    Refresh: $ => $.run(LoadProfiles.make({})),
    Loaded: ($, { list, look }) => $.evolve({ list, look, busy: '', error: '' }).emit(ProfilesEvents.Switched({ list, look })),
    Used: ($, { notice, list, look }) => $.evolve({ list, look, busy: '', notice, error: '' }).emit(ProfilesEvents.Switched({ list, look })),
    Failed: ($, { message }) => $.evolve({ busy: '', error: message }),
    UseAsked: ($, { name }) => ($.model.busy === '' ? $.evolve({ busy: name, notice: '', error: '' }).run(UseProfile.make({ name })) : $),
    ClearAsked: $ => ($.model.busy === '' ? $.evolve({ busy: 'defaults', notice: '', error: '' }).run(UseProfile.make({ name: null })) : $),
  },
  subscriptions: () => [
    // A switch elsewhere (the CLI, an agent, another page) swaps a generation: read the profiles again, so the badge
    // and the look follow it rather than going stale.
    Subscription.make(
      'profilesRefresh',
      Stream.unwrap(KernelClient.use(client => Effect.succeed(client.generations))).pipe(
        Stream.drop(1),
        Stream.map(() => ProfilesMessage.Refresh()),
        Stream.catch(() => Stream.empty),
      ),
    ),
  ],
  view: (h, model) => {
    const active = model.list?.active ?? null
    return h.section
      .attr('id', 'profiles')
      .class(settingsPanel)
      .children(
        h.p
          .attr('id', 'profile-active')
          .class(styles.head)
          .attr('data-active-profile', active?.name ?? '')
          .children(summaryOf(model, active)),
        model.look.theme === null && model.look.layout === null ? null : h.p.class(settingsNote).children(lookText(model.look)),
        model.list === null
          ? model.error === ''
            ? h.p.attr('aria-busy', 'true').class(settingsNote).children('Reading profiles…')
            : null
          : h.ul.class(styles.list).children(...model.list.profiles.map(row => rowView(h, model, row))),
        active === null
          ? null
          : Button(h, {
              props: { type: 'button', disabled: model.busy !== '' },
              onPress: ProfilesMessage.ClearAsked(),
            })
              .attr('id', 'profile-clear')
              .class(buttonClasses.ghostSm)
              .children('Back to the defaults'),
        model.notice === '' ? null : h.p.attr('role', 'status').class(settingsNote).children(model.notice),
        model.error === '' ? null : h.p.attr('role', 'alert').class(inlineError).children(model.error),
      )
  },
})

/** Profiles on Effect UI: its Commands read and write through the page's connection, provided by the island at mount. */
export const Profiles = ProfilesNoDeps.pipe(Component.provide([LoadProfiles.layer, UseProfile.layer]))
