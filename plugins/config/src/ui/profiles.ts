import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { inlineError, settingsNote, settingsPanel } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { SelectField } from '@maocode/web-plugin/select-field'
import { Context, Effect, Schema, Stream } from 'effect'

/** What the active profile asks of the page; `null` fields ask nothing. */
export const ProfileLook = Schema.Struct({ profile: Schema.NullOr(Schema.String), theme: Schema.NullOr(Schema.String), layout: Schema.NullOr(Schema.String) })
export type ProfileLook = typeof ProfileLook.Type

/**
 * The user profiles (`profiles.*`, plugins/config): which one applies here and why, the others to switch to. Called by
 * id with the fields it reads decoded here, so the page does not carry the profile contracts (they import the runtime's
 * config module). Every tag below is the contract's own, spelled out rather than widened to `string`:
 * `plugins/config/test/profiles-ui-contract.test.ts` fails the typecheck when the contract renames or retypes one.
 */
export const ProfileRow = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  source: Schema.Literals(['builtin', 'home', 'project', 'distribution']),
  active: Schema.Boolean,
  shadowed: Schema.Boolean,
})
export type ProfileRow = typeof ProfileRow.Type

const ActiveProfile = Schema.Struct({
  name: Schema.String,
  selectedBy: Schema.Literals(['invocation', 'installation-project', 'installation', 'project']),
  source: Schema.String,
})

export const ProfileList = Schema.Struct({ active: Schema.NullOr(ActiveProfile), chosen: Schema.Boolean, profiles: Schema.Array(ProfileRow) })
export type ProfileList = typeof ProfileList.Type

/**
 * Settings › Profile, the config plugin's `SettingsSection`: the active profile with where it came from, one row
 * per profile with a switch, the way back to the defaults, and the form that creates a profile. It reads and writes
 * through `profiles.*` only — by operation id, with the fields it reads decoded here, so the page never carries the
 * profile contracts (they import the runtime's config module) — and tells the page what the active profile asks of it
 * (`IslandEvents.LookAsked`), so a switch repaints the theme and applies the layout preset.
 */

const ProfileDocument = Schema.Struct({
  document: Schema.Struct({ layout: Schema.optionalKey(Schema.String), theme: Schema.optionalKey(Schema.String) }),
})
const UseResult = Schema.Struct({ hint: Schema.String, name: Schema.NullOr(Schema.String) })
const CreateResult = Schema.Struct({ hint: Schema.String, name: Schema.String })

/** What a new profile starts from: an empty profile, or the settings this installation and project have now. */
const CreateFrom = Schema.Literals(['defaults', 'current'])
type CreateFrom = typeof CreateFrom.Type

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
  /** A create finished: the new profile is in the list, and the operation's hint says how to try it. */
  Created: { notice: Schema.String, list: ProfileList, look: ProfileLook },
  Failed: { message: Schema.String },
  Refresh: {},
  UseAsked: { name: Schema.String },
  ClearAsked: {},
  NameTyped: { value: Schema.String },
  DescriptionTyped: { value: Schema.String },
  FromChosen: { value: CreateFrom },
  CreateAsked: {},
})

/**
 * What the island tells the page: what the active profile asks of it. A read and a switch both end here, because both
 * leave a look the page applies (a theme to repaint with, a preset to lay out).
 */
export const ProfilesEvents = IslandEvents

const lookAsked = (look: ProfileLook) => ProfilesEvents.LookAsked({ owner: look.profile ?? '', theme: look.theme, layout: look.layout })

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

/**
 * Saving a profile from the form (`profiles.create`), then the profiles as they now stand so the new row is drawn. It
 * names, describes and starts the profile; `profiles.use` stays the person's own click on a row.
 */
export class CreateProfile extends Command.Service<CreateProfile>()('profiles-island/CreateProfile', {
  args: { name: Schema.String, description: Schema.String, fromCurrent: Schema.Boolean },
  success: ProfilesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ name, description, fromCurrent }: { readonly name: string; readonly description: string; readonly fromCurrent: boolean }) => {
        // A description left empty is one the person did not give: the operation writes the document it is handed.
        const named = description === '' ? { name } : { name, description }
        return client.invokeById('profiles.create', fromCurrent ? { ...named, fromCurrent: true } : named).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(CreateResult)),
          Effect.flatMap(result => readProfiles(client).pipe(Effect.map(({ list, look }) => ProfilesMessage.Created({ notice: result.hint, list, look })))),
          Effect.catch(error => failed(error)),
        )
      }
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
  heading: css.class({ margin: 0, fontSize: 'md', fontWeight: 'semibold' }),
  form: css.class({
    display: 'grid',
    gridTemplateColumns: 'repeat(3, minmax(0, 1fr)) auto',
    gap: 1,
    alignItems: 'end',
    phone: { gridTemplateColumns: 'minmax(0, 1fr)' },
  }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0, fontSize: 'xs', color: 'fg-muted' }),
  input: css.class(
    {
      boxSizing: 'border-box',
      minHeight: '32px',
      paddingBlock: 0.5,
      paddingInline: 1,
      borderWidth: '1px',
      borderStyle: 'solid',
      borderColor: 'border',
      borderRadius: 'md',
      backgroundColor: 'bg-raised',
      color: 'fg',
      font: 'inherit',
      fontSize: 'md',
      _focus: { borderColor: 'border-strong' },
      phone: { minHeight: '44px' },
    },
    { width: '100%' },
  ),
}

/**
 * How a person reads `selectedBy` (the runtime's `ProfileSelectedBy`), keyed by any tag: a value this build does not
 * know shows its own tag.
 */
interface SelectedByWords {
  readonly [selectedBy: string]: string
}

const selectedByText: SelectedByWords = {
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
  /** The Create form's fields, as typed; `from` is what the new profile starts from. */
  draft: Schema.Struct({ name: Schema.String, description: Schema.String, from: CreateFrom }),
  /** A create is on its way to the kernel. */
  creating: Schema.Boolean,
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

/** The starting points the form offers, in the words a person reads them in. */
const fromText = {
  defaults: 'the defaults (empty)',
  current: 'the settings here now',
} satisfies Record<CreateFrom, string>

const fromValues: ReadonlyArray<CreateFrom> = ['defaults', 'current']

/** The Create form: a name, a description, what it starts from, and the one button that saves it. */
const createView = ProfilesDef.fragment((h, model: ProfilesModel) => {
  const name = model.draft.name.trim()
  return h.div.children(
    h.h3.class(styles.heading).children('Create a profile'),
    h.div
      .attr('id', 'profile-create-form')
      .class(styles.form)
      .children(
        h.label
          .class(styles.field)
          .attr('for', 'profile-create-name')
          .children(
            'Name',
            h.input
              .attr('id', 'profile-create-name')
              .class(styles.input)
              .attr('type', 'text')
              .attr('autocomplete', 'off')
              .attr('placeholder', 'your-name')
              .value(model.draft.name)
              .on('input', ({ value }) => ProfilesMessage.NameTyped({ value })),
          ),
        h.label
          .class(styles.field)
          .attr('for', 'profile-create-description')
          .children(
            'Description',
            h.input
              .attr('id', 'profile-create-description')
              .class(styles.input)
              .attr('type', 'text')
              .value(model.draft.description)
              .on('input', ({ value }) => ProfilesMessage.DescriptionTyped({ value })),
          ),
        h.label
          .class(styles.field)
          .attr('for', 'profile-create-from')
          .children(
            'Start from',
            SelectField(h, {
              key: 'profile-create-from',
              props: {
                id: 'profile-create-from',
                label: 'Start from',
                value: model.draft.from,
                options: fromValues.map(from => ({ value: from, label: fromText[from] })),
                wide: true,
              },
              onEmit: { Changed: ({ value }) => ProfilesMessage.FromChosen({ value: value === 'current' ? 'current' : 'defaults' }) },
            }),
          ),
        Button(h, { props: { type: 'button', disabled: model.creating || name === '' }, onPress: ProfilesMessage.CreateAsked() })
          .attr('id', 'profile-create')
          .class(buttonClasses.primarySm)
          .children(model.creating ? 'Creating…' : 'Create'),
      ),
    model.notice === '' ? null : h.p.attr('id', 'profile-create-notice').attr('role', 'status').class(settingsNote).children(model.notice),
  )
})

export const ProfilesNoDeps = ProfilesDef.make({
  init: $ =>
    $.set({ list: null, look: noLook, busy: '', notice: '', error: '', draft: { name: '', description: '', from: 'defaults' }, creating: false }).run(
      LoadProfiles.make({}),
    ),
  update: {
    Refresh: $ => $.run(LoadProfiles.make({})),
    Loaded: ($, { list, look }) => $.evolve({ list, look, busy: '', error: '' }).emit(lookAsked(look)),
    Used: ($, { notice, list, look }) => $.evolve({ list, look, busy: '', notice, error: '' }).emit(lookAsked(look)),
    // A created profile is not the active one: the look the page applies does not change, so nothing is emitted.
    Created: ($, { notice, list, look }) =>
      $.evolve({ list, look, creating: false, notice, error: '', draft: { ...$.model.draft, name: '', description: '' } }),
    Failed: ($, { message }) => $.evolve({ busy: '', creating: false, error: message }),
    UseAsked: ($, { name }) => ($.model.busy === '' ? $.evolve({ busy: name, notice: '', error: '' }).run(UseProfile.make({ name })) : $),
    ClearAsked: $ => ($.model.busy === '' ? $.evolve({ busy: 'defaults', notice: '', error: '' }).run(UseProfile.make({ name: null })) : $),
    NameTyped: ($, { value }) => $.evolve({ draft: { ...$.model.draft, name: value }, error: '' }),
    DescriptionTyped: ($, { value }) => $.evolve({ draft: { ...$.model.draft, description: value }, error: '' }),
    FromChosen: ($, { value }) => $.evolve({ draft: { ...$.model.draft, from: value } }),
    // Creating is a person's action, done from this form: a blank name has nothing to save, and one at a time.
    CreateAsked: $ => {
      const name = $.model.draft.name.trim()
      if ($.model.creating || name === '') return $
      return $.evolve({ creating: true, notice: '', error: '' }).run(
        CreateProfile.make({ name, description: $.model.draft.description.trim(), fromCurrent: $.model.draft.from === 'current' }),
      )
    },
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
        // Nothing is created out of a list that could not be read: the form would offer a name that may already exist.
        model.list === null ? null : createView(h, model),
      )
  },
})

/** Profiles on Effect UI: its Commands read and write through the page's connection, provided by the island at mount. */
export const Profiles = ProfilesNoDeps.pipe(Component.provide([LoadProfiles.layer, UseProfile.layer, CreateProfile.layer]))

export default { component: Profiles, events: ProfilesEvents } satisfies IslandModule
