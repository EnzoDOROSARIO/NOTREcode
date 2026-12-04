import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import {
  HarnessSkillSource,
  ImportableSkill,
  SkillDetail,
  SkillSummary,
  skillsGet,
  skillsImport,
  skillsImportable,
  skillsList,
  skillsRemove,
} from '../contracts.ts'
import { Effect, Layer, Schema, Stream } from 'effect'
import { classes, inlineError, phoneTargets, settingsNote, settingsPanel } from '@maocode/web-plugin/design'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, PluginUrl } from '@maocode/web-plugin'
import { describeError } from '@maocode/web-plugin/errors'
import { KernelClient } from '@maocode/web-plugin/client'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { PluginUrlState } from '@maocode/web-plugin/url-state'
import { buttonClasses } from '@maocode/web-plugin/button-classes'

/**
 * The Skills section (`plans/ui-parity.md` §4.5): the skills this installation and project offer (`skills.list`), one
 * skill's instructions (`skills.get`), the other harnesses' folders worth importing (`skills.importable` →
 * `skills.import`), and Remove (`skills.remove`) behind a confirmation. An Effect UI island (`effect-ui/island.ts`)
 * opened as a Settings tab; it reads and writes through the page's connection.
 */

/** Settings › Skills' own URL parameters (`p.skills.q`, `p.skills.skill`): the search and the skill a link opens. */
export const urlParams = PluginUrl.declare({ q: Schema.optionalKey(Schema.String), skill: Schema.optionalKey(Schema.String) })

const urlState = () => {
  const carried = PluginUrlState.current({ plugin: 'skills', params: urlParams })
  return { q: carried['q'] ?? '', skill: carried['skill'] ?? '' }
}

export const SkillsMessage = UiSchema.TaggedEnum({
  Loaded: { skills: Schema.Array(SkillSummary) },
  /** One skill's instructions: `detail.name` is the skill asked for, so an answer for another one is dropped. */
  LoadedDetail: { detail: SkillDetail },
  /** `skills.get` failed for `name`: shown only while that is still the skill the section waits on. */
  FailedDetail: { name: Schema.String, message: Schema.String },
  LoadedImportable: { importable: Schema.Array(ImportableSkill) },
  Imported: { skills: Schema.Array(SkillSummary) },
  Removed: { name: Schema.String, removed: Schema.Boolean },
  ClickedShow: { name: Schema.String },
  ClickedRemove: { name: Schema.String },
  /** A keystroke in the search: the list narrows, and the address bar carries the search a reload opens. */
  TypedSearch: { value: Schema.String },
  /** The address bar moved (Back or Forward): this search and this skill's instructions are what it names now. */
  OpenedByUrl: { query: Schema.String, name: Schema.String },
  ClickedFindImportable: {},
  ClickedImport: { source: HarnessSkillSource, name: Schema.String, replace: Schema.Boolean },
  Cancelled: {},
  Confirmed: { name: Schema.String },
  Failed: { message: Schema.String },
})

/** `skills.list`: the installed and project skills, name, description, origin and files. */
export class LoadSkills extends Command.Service<LoadSkills>()('skills-island/LoadSkills', {
  args: {},
  success: SkillsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(skillsList, {}).pipe(
          Effect.match({
            onSuccess: skills => SkillsMessage.Loaded({ skills }),
            onFailure: error => SkillsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `skills.get`: one skill's SKILL.md body, the instructions to follow; its files come from the list's row. */
export class LoadDetail extends Command.Service<LoadDetail>()('skills-island/LoadDetail', {
  args: { name: Schema.String },
  success: SkillsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ name }: { readonly name: string }) =>
        client.invoke(skillsGet, { name }).pipe(
          Effect.match({
            onSuccess: detail => SkillsMessage.LoadedDetail({ detail }),
            onFailure: error => SkillsMessage.FailedDetail({ name, message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `skills.importable`: the skills other harnesses keep, and whether importing one would add it, match it or differ. */
export class LoadImportable extends Command.Service<LoadImportable>()('skills-island/LoadImportable', {
  args: {},
  success: SkillsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(skillsImportable, {}).pipe(
          Effect.match({
            onSuccess: importable => SkillsMessage.LoadedImportable({ importable }),
            onFailure: error => SkillsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `skills.import`: copy one other harness's skill into <home>/skills, replacing a differing version only on the row's ask. */
export class ImportSkill extends Command.Service<ImportSkill>()('skills-island/ImportSkill', {
  args: { source: HarnessSkillSource, name: Schema.String, replace: Schema.Boolean },
  success: SkillsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ source, name, replace }: { readonly source: HarnessSkillSource; readonly name: string; readonly replace: boolean }) =>
        client.invoke(skillsImport, { source, names: [name], mode: 'copy', replace }).pipe(
          Effect.match({
            onSuccess: skills => SkillsMessage.Imported({ skills }),
            onFailure: error => SkillsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** Remove asks a person first, in the page dialog: the folder is deleted and the manager keeps no copy of it. */
export class AskRemoveSkill extends Command.Service<AskRemoveSkill>()('skills-island/AskRemoveSkill', {
  args: { name: Schema.String },
  success: SkillsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return ({ name }: { readonly name: string }) =>
        askPerson<typeof SkillsMessage.Type>(dialogs, {
          plugin: 'skills',
          title: 'Remove this skill?',
          body: `${name}: its folder is deleted from this installation.`,
          confirmLabel: 'Remove',
          tone: 'danger',
          yes: SkillsMessage.Confirmed({ name }),
          no: SkillsMessage.Cancelled(),
          busy: message => SkillsMessage.Failed({ message }),
        })
    }),
  )
}

/** `skills.remove`: delete one installed skill folder, confirmed first because the folder is gone afterwards. */
export class RemoveSkill extends Command.Service<RemoveSkill>()('skills-island/RemoveSkill', {
  args: { name: Schema.String },
  success: SkillsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ name }: { readonly name: string }) =>
        client.invoke(skillsRemove, { name, confirm: true }).pipe(
          Effect.match({
            onSuccess: removed => SkillsMessage.Removed({ name: removed.name, removed: removed.removed }),
            onFailure: error => SkillsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const pillBase = { paddingBlock: 0, $raw: { paddingInline: '7px' }, borderRadius: 'xs', fontSize: '2xs', fontWeight: 'medium' } as const

const pills = {
  installed: css.class(pillBase, { backgroundColor: 'accent-subtle', color: 'accent-ink' }),
  project: css.class(pillBase, { backgroundColor: 'bg-muted', color: 'fg-muted' }),
  new: css.class(pillBase, { backgroundColor: 'success-subtle', color: 'success-ink' }),
  differs: css.class(pillBase, { backgroundColor: 'warning-subtle', color: 'warning-ink' }),
  installedAlready: css.class(pillBase, { backgroundColor: 'bg-muted', color: 'fg-muted' }),
  invalid: css.class(pillBase, { backgroundColor: 'danger-subtle', color: 'danger-ink' }),
}

/** One pill per importable status: the row says what an import would add, match or differ from before its button. */
const importPills = {
  new: pills.new,
  differs: pills.differs,
  installed: pills.installedAlready,
  invalid: pills.invalid,
} satisfies Readonly<Record<ImportableSkill['status'], string>>

const styles = {
  search: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5 }),
  searchField: css.class({
    boxSizing: 'border-box',
    flex: '1 1 200px',
    minWidth: 0,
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
    _focusVisible: { borderColor: 'accent' },
    phone: { minHeight: '44px' },
  }),
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 1.5,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    flexWrap: 'wrap',
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  rowText: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0, fontSize: 'md' }),
  head: css.class({ display: 'inline-flex', alignItems: 'center', gap: 1, fontWeight: 'medium', overflowWrap: 'anywhere' }),
  description: css.class({ color: 'fg-muted', fontSize: 'sm' }),
  facts: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  detail: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
  }),
  instructions: css.class({
    margin: 0,
    padding: 1.25,
    backgroundColor: 'bg-muted',
    borderRadius: 'md',
    fontFamily: 'mono',
    fontSize: 'xs',
    lineHeight: 'code',
    maxHeight: '240px',
    overflow: 'auto',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  }),
}

const SkillsModel = Schema.Struct({
  skills: Schema.Array(SkillSummary),
  /** The search over the rows: the list it narrows, never the list itself. */
  query: Schema.String,
  /** The skill whose instructions the section asked for and still wants: `null` when it asks for none. */
  requested: Schema.NullOr(Schema.String),
  detail: Schema.NullOr(SkillDetail),
  /** `null` until "Find skills to import" ran; the rows are that read's answer, kept until it runs again. */
  importable: Schema.NullOr(Schema.Array(ImportableSkill)),
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
})

type SkillsModel = typeof SkillsModel.Type
type SkillRow = typeof SkillSummary.Type
type ImportableRow = typeof ImportableSkill.Type
type SkillDetailValue = typeof SkillDetail.Type

const SkillsDef = Html.component({ name: 'Skills', model: SkillsModel, message: SkillsMessage, events: IslandEvents })

/** Where a skill came from, in the words the row shows: an installed folder, or a folder in the project. */
const originText = (skill: SkillRow): string => (skill.origin === 'installed' ? 'installed' : 'project')

/** What an importable row would do, named before the button that does it. */
const statusText = (row: ImportableRow): string => {
  if (row.status === 'new') return 'new'
  if (row.status === 'differs') return 'differs'
  return 'installed'
}

/** Whether a row survives the search: its name, its description, where it lives or the pack that put it there. */
const matches = (query: string, skill: SkillRow): boolean => {
  const needle = query.trim().toLowerCase()
  if (needle === '') return true
  return [skill.name, skill.description, skill.path, skill.pack ?? ''].some(field => field.toLowerCase().includes(needle))
}

const skillRowView = SkillsDef.fragment((h, model: SkillsModel, skill: SkillRow) =>
  h.li
    .attr('data-skill', skill.name)
    .class(styles.row)
    .children(
      h.div.class(styles.rowText).children(
        h.span.class(styles.head).children(
          skill.name,
          h.span
            .class(skill.origin === 'installed' ? pills.installed : pills.project)
            .attr('data-origin', skill.origin)
            .children(originText(skill)),
        ),
        h.span.class(styles.description).children(skill.description),
        h.span.class(styles.facts).children(`${skill.files.length} file(s)${skill.pack === null ? '' : ` · pack ${skill.pack}`} · ${skill.path}`),
      ),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button' }, onPress: SkillsMessage.ClickedShow({ name: skill.name }) })
          .attr('data-skill-action', 'show')
          .class(buttonClasses.secondarySm)
          .children('Show'),
        // A project skill is a file in the project: `skills.remove` leaves it, so the row offers no Remove.
        skill.origin === 'installed'
          ? Button(h, { props: { type: 'button', disabled: model.busy }, onPress: SkillsMessage.ClickedRemove({ name: skill.name }) })
              .attr('data-skill-action', 'remove')
              .class(buttonClasses.danger)
              .children('Remove')
          : [],
      ),
    ),
)

/** What an import would add, match or differ from: the row says which before its button imports it. */
const importRowView = SkillsDef.fragment((h, model: SkillsModel, row: ImportableRow) =>
  h.li
    .attr('data-import', `${row.source}:${row.name}`)
    .class(styles.row)
    .children(
      h.div
        .class(styles.rowText)
        .children(
          h.span
            .class(styles.head)
            .children(
              row.name,
              h.span.class(styles.facts).children(row.source),
              h.span.class(importPills[row.status]).attr('data-import-status', row.status).children(statusText(row)),
            ),
          h.span.class(styles.description).children(row.description),
          h.span.class(styles.facts).children(row.reason === null ? row.path : `${row.path} — ${row.reason}`),
        ),
      h.div.class(styles.actions).children(
        Button(h, {
          // Importing cannot overwrite an installed copy, and the already-installed and invalid rows have nothing to add.
          props: { type: 'button', disabled: model.busy || row.status === 'installed' || row.status === 'invalid' },
          onPress: SkillsMessage.ClickedImport({ source: row.source, name: row.name, replace: row.status === 'differs' }),
        })
          .attr('data-import-action', 'import')
          .class(buttonClasses.secondarySm)
          .children('Import'),
      ),
    ),
)

/** One skill's instructions, as `skills.get` returned the SKILL.md body. */
const detailView = SkillsDef.fragment((h, detail: SkillDetailValue) =>
  h.div
    .attr('data-skill-detail', detail.name)
    .class(styles.detail)
    .children(
      h.p.class(styles.facts).children(`${detail.path} · ${detail.files.length} file(s)`),
      h.pre.class(styles.instructions).children(detail.instructions === '' ? 'Its SKILL.md has no instructions.' : detail.instructions),
    ),
)

export const SkillsNoDeps = SkillsDef.make({
  init: $ => {
    // A link may carry the search it narrows and the skill whose instructions it shows: `skills.get` loads with the list.
    const url = urlState()
    const name = url.skill
    return $.set({
      skills: [],
      query: url.q,
      requested: name === '' ? null : name,
      detail: null,
      importable: null,
      notice: '',
      error: '',
      busy: false,
    }).run(LoadSkills.make(), ...(name === '' ? [] : [LoadDetail.make({ name })]))
  },
  update: {
    Loaded: ($, { skills }) => $.evolve({ skills, busy: false, error: '' }),
    // `skills.get` answers one skill at a time: only the skill asked for last is drawn, so Back, a clear or a newer
    // Show makes an answer still in flight obsolete.
    LoadedDetail: ($, { detail }) => (detail.name === $.model.requested ? $.evolve({ detail, error: '' }) : $),
    FailedDetail: ($, { name, message }) => (name === $.model.requested ? $.evolve({ requested: null, error: message }) : $),
    LoadedImportable: ($, { importable }) => $.evolve({ importable, busy: false, error: '' }),
    Imported: ($, { skills }) =>
      $.evolve({ busy: false, notice: `Imported ${skills.map(skill => skill.name).join(', ')}.`, error: '' })
        .run(LoadSkills.make())
        // The imported skill's row is `installed` now, so the importable list is read again too.
        .run(LoadImportable.make()),
    Removed: ($, { name, removed }) => {
      const wasOpen = $.model.detail?.name === name || $.model.requested === name
      // The skill whose instructions were open is gone: its name leaves the address bar with it.
      if (wasOpen) PluginUrlState.write({ plugin: 'skills', values: { skill: '' } })
      return $.evolve({
        busy: false,
        notice: removed ? `Removed ${name}.` : `${name} was not there anymore.`,
        requested: wasOpen ? null : $.model.requested,
        detail: wasOpen ? null : $.model.detail,
        error: '',
      }).run(LoadSkills.make())
    },
    ClickedShow: ($, { name }) => {
      // The open skill is what a link carries, so it is the address bar's before `skills.get` is asked.
      PluginUrlState.write({ plugin: 'skills', values: { skill: name }, mode: 'push' })
      // The row says it is reading: the instructions it replaces go, with the failure the previous read left.
      return $.evolve({ requested: name, detail: null, error: '' }).run(LoadDetail.make({ name }))
    },
    /** A keystroke in the search refines the current history entry: a long search does not fill the history. */
    TypedSearch: ($, { value }) => {
      PluginUrlState.write({ plugin: 'skills', values: { q: value.trim() === '' ? '' : value } })
      return $.evolve({ query: value })
    },
    /** The address bar moved (Back or Forward): the search and the open skill are the ones it names now. */
    OpenedByUrl: ($, { query, name }) => {
      // A skill the address bar no longer names is not asked for again, so its answer is obsolete without a new read.
      const next = $.evolve({ query, requested: name === '' ? null : name, detail: null, error: '' })
      return name === '' ? next : next.run(LoadDetail.make({ name }))
    },
    ClickedRemove: ($, { name }) => $.evolve({ notice: '' }).run(AskRemoveSkill.make({ name })),
    ClickedFindImportable: $ => $.evolve({ busy: true, notice: '', error: '' }).run(LoadImportable.make()),
    ClickedImport: ($, { source, name, replace }) => $.evolve({ busy: true, notice: '', error: '' }).run(ImportSkill.make({ source, name, replace })),
    Cancelled: $ => $.evolve({}),
    Confirmed: ($, { name }) => $.evolve({ busy: true, error: '' }).run(RemoveSkill.make({ name })),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  view: (h, model) => {
    /** The rows the search keeps: `skills` stays the list `skills.list` answered, and the search only narrows it. */
    const listed = model.skills.filter(skill => matches(model.query, skill))
    return h.section
      .attr('id', 'skills-panel')
      .attr('aria-busy', String(model.busy))
      .class(classes(settingsPanel, phoneTargets))
      .children(
        model.error === '' ? h.p.attr('id', 'skills-error') : h.p.attrs({ id: 'skills-error', role: 'alert' }).class(inlineError).children(model.error),
        model.notice === '' ? [] : h.p.attr('id', 'skills-notice').attr('role', 'status').class(settingsNote).children(model.notice),
        h.div
          .attr('data-skills-import', '')
          .class(styles.detail)
          .children(
            h.div.class(styles.actions).children(
              Button(h, { props: { type: 'button', disabled: model.busy }, onPress: SkillsMessage.ClickedFindImportable() })
                .attr('data-action', 'find-importable')
                .class(buttonClasses.secondarySm)
                .children('Find skills to import'),
            ),
            model.importable === null
              ? []
              : model.importable.length === 0
                ? h.p.attr('data-importable-empty', '').class(settingsNote).children('No skill found in Claude Code, Codex, opencode or pi.')
                : h.ul
                    .attr('data-importable-list', '')
                    .class(styles.list)
                    .children(...model.importable.map(row => importRowView(h, model, row))),
          ),
        h.div
          .attr('data-skills-search', '')
          .class(styles.search)
          .children(
            h.input
              .attr('id', 'skills-search')
              .attr('type', 'search')
              .attr('aria-label', 'Search skills')
              .attr('placeholder', 'Search skills')
              .class(styles.searchField)
              .value(model.query)
              .on('input', ({ value }) => SkillsMessage.TypedSearch({ value })),
          ),
        model.skills.length === 0
          ? model.error === ''
            ? h.p.attr('data-skills-empty', '').class(settingsNote).children('No skill installed or in the project.')
            : []
          : listed.length === 0
            ? h.p.attr('data-skills-no-match', '').class(settingsNote).children(`No skill matches ${model.query.trim()}.`)
            : h.ul
                .attr('data-skill-list', '')
                .class(styles.list)
                .children(...listed.map(skill => skillRowView(h, model, skill))),
        // The row names the skill being read, so the section never shows the previous skill's instructions meanwhile.
        model.requested === null || model.detail !== null
          ? []
          : h.p.attr('data-skill-loading', model.requested).attr('role', 'status').class(settingsNote).children(`Reading ${model.requested}…`),
        model.detail === null ? [] : detailView(h, model.detail),
      )
  },
  subscriptions: () => [
    // The search and the open skill are what a link carries, so Back and Forward are that search and that skill again.
    Subscription.make('skillsUrl', PluginUrlState.changes.pipe(Stream.map(() => SkillsMessage.OpenedByUrl({ query: urlState().q, name: urlState().skill })))),
  ],
})

/** What the section tells the shell: nothing, an island's one event is its panels' (`effect-ui/island.ts`). */
export const SkillsEvents = IslandEvents

/** Skills on Effect UI: its Commands read and write through the page's connection, provided by the island. */
export const Skills = SkillsNoDeps.pipe(
  Component.provide([
    LoadSkills.layer,
    LoadDetail.layer,
    LoadImportable.layer,
    ImportSkill.layer,
    RemoveSkill.layer,
    AskRemoveSkill.layer.pipe(Layer.provide(PageDialog.layer)),
  ]),
)

export default { component: Skills, events: SkillsEvents, urlParams } satisfies IslandModule
