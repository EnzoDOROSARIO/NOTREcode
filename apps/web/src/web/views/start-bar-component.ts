import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Combobox } from '@effect/ui-kit'
import { iconMasks } from '@maocode/web-plugin/icons'
import { Effect, Schema } from 'effect'
import { classes, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { HostCall } from './host-call.ts'

/**
 * Where a new thread works, beside its folder chip on the new-thread page: t3code's run context ("Current checkout" /
 * "New worktree" and its branch, "Run on" a machine) and DSH's own workspace. The choices are the owner plugins'
 * operations: `workspaces.startOptions` says what the project can start from and what was chosen last,
 * `workspaces.startDefault` remembers a pick per project, and `web.servers` lists the paired servers a thread can start
 * on. The page keeps the picks (`page.composer.where`, `page.composer.host`); this view only draws and emits them.
 */

const StartMode = Schema.Literals(['folder', 'workspace'])

const StartVcs = Schema.NullOr(Schema.Literals(['jj', 'git', 'multi']))

const StartOptions = Schema.Struct({ project: Schema.String, vcs: StartVcs, bases: Schema.Array(Schema.String), base: Schema.String, mode: StartMode })
const decodeOptions = Schema.decodeUnknownEffect(StartOptions)
const decodeServers = Schema.decodeUnknownEffect(Schema.Struct({ servers: Schema.Array(Schema.Struct({ name: Schema.String, url: Schema.String })) }))

const StartBarProps = Schema.Struct({
  id: Schema.String,
  /** The folder chosen on the page (`''` is the server's own). */
  project: Schema.String,
  /** The paired server the thread starts on; `''` is this machine. */
  host: Schema.String,
  mode: StartMode,
  base: Schema.String,
})

export const StartBarEvents = UiSchema.TaggedEnum({
  /** What the project can start from, and the remembered pick the page starts with. */
  Loaded: { project: Schema.String, host: Schema.String, vcs: StartVcs, base: Schema.String, mode: StartMode },
  ChoseWhere: { mode: StartMode, base: Schema.String },
  ChoseHost: { host: Schema.String },
})

export const StartBarMessage = UiSchema.TaggedEnum({
  LoadedOptions: { options: Schema.NullOr(StartOptions) },
  LoadedHosts: { hosts: Schema.Array(Schema.String) },
  ToggledWhere: { open: Schema.Boolean },
  ToggledHost: { open: Schema.Boolean },
  Typed: { value: Schema.String },
  Picked: { value: Schema.String },
  Remembered: { error: Schema.String },
})

/** The project's start options, on this machine or through the paired server; `null` where no workspace plugin answers. */
export class LoadOptions extends Command.Service<LoadOptions>()('start-bar/Options', {
  args: { project: Schema.String, host: Schema.String },
  success: StartBarMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ project, host }) =>
        HostCall.call(client, { host, operation: 'workspaces.startOptions', input: project === '' ? {} : { project } }).pipe(
          Effect.flatMap(decodeOptions),
          Effect.map(options => StartBarMessage.LoadedOptions({ options })),
          Effect.orElseSucceed(() => StartBarMessage.LoadedOptions({ options: null })),
        )
    }),
  )
}

export class LoadHosts extends Command.Service<LoadHosts>()('start-bar/Hosts', { args: {}, success: StartBarMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invokeById('web.servers', {}).pipe(
          Effect.flatMap(decodeServers),
          Effect.map(answer => StartBarMessage.LoadedHosts({ hosts: answer.servers.map(server => server.name) })),
          Effect.orElseSucceed(() => StartBarMessage.LoadedHosts({ hosts: [] })),
        )
    }),
  )
}

/** A pick is remembered for the project, where the next new thread there starts (`workspaces.startDefault`). */
export class Remember extends Command.Service<Remember>()('start-bar/Remember', {
  args: { project: Schema.String, host: Schema.String, mode: StartMode, base: Schema.String },
  success: StartBarMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ project, host, mode, base }) =>
        HostCall.call(client, { host, operation: 'workspaces.startDefault', input: base === '' ? { project, mode } : { project, mode, base } }).pipe(
          Effect.as(StartBarMessage.Remembered({ error: '' })),
          Effect.catch(error => Effect.succeed(StartBarMessage.Remembered({ error: describeError(error) }))),
        )
    }),
  )
}

const branchMask = css.class({
  display: 'inline-flex',
  flex: 'none',
  width: '16px',
  height: '16px',
  backgroundColor: 'currentColor',
  maskRepeat: 'no-repeat',
  maskPosition: 'center',
  maskSize: 'contain',
  maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='6' cy='5' r='2'/%3E%3Ccircle cx='6' cy='19' r='2'/%3E%3Ccircle cx='18' cy='8' r='2'/%3E%3Cpath d='M6 7v10M18 10c0 4-6 3-11 7'/%3E%3C/svg%3E")`,
})

const hostMask = css.class({
  display: 'inline-flex',
  flex: 'none',
  width: '16px',
  height: '16px',
  backgroundColor: 'currentColor',
  maskRepeat: 'no-repeat',
  maskPosition: 'center',
  maskSize: 'contain',
  maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='3' y='4' width='18' height='12' rx='2'/%3E%3Cpath d='M8 20h8M12 16v4'/%3E%3C/svg%3E")`,
})

const styles = {
  // Its chips are the start row's own items: the row wraps or scrolls them with the folder chip.
  bar: css.class({ display: 'contents' }),
  chip: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.75,
    maxWidth: '240px',
    height: '28px',
    paddingInline: 1,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px' },
    phone: { height: '44px', maxWidth: '180px' },
  }),
  quiet: css.class({ cursor: 'default', _hover: { backgroundColor: 'transparent', color: 'fg-muted' } }),
  positioner: css.class({
    margin: 0,
    padding: 0,
    border: 0,
    backgroundColor: 'transparent',
    overflow: 'visible',
    outline: 'none',
    zIndex: 30,
    '&:not([style*="--anchor-width"])': { opacity: 0, pointerEvents: 'none' },
  }),
  popup: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 'px',
    width: '300px',
    maxHeight: 'min(400px, var(--available-height, 400px))',
    padding: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'popover',
    outline: 'none',
    // A phone's menu is a bottom sheet, as the folder picker's is.
    phone: {
      position: 'fixed',
      right: 0,
      left: 0,
      bottom: 0,
      width: 'auto',
      maxHeight: '80dvh',
      borderBottomWidth: 0,
      borderBottomLeftRadius: 0,
      borderBottomRightRadius: 0,
      paddingBottom: 1.5,
    },
  }),
  search: css.class({
    boxSizing: 'border-box',
    flex: 'none',
    width: '100%',
    height: '32px',
    marginBottom: 0.5,
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    appearance: 'none',
    outline: 'none',
    _focusVisible: { borderColor: 'focus' },
    phone: { height: '44px', fontSize: 'lg' },
  }),
  list: css.class({ display: 'flex', flexDirection: 'column', gap: 'px', minHeight: 0, overflowY: 'auto' }),
  heading: css.class({ paddingInline: 1.25, paddingTop: 0.75, paddingBottom: 0.25, color: 'fg-subtle', fontSize: 'xs', fontWeight: 'medium' }),
  entry: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.25,
    minHeight: '32px',
    paddingInline: 1.25,
    borderRadius: 'md',
    fontSize: 'sm',
    cursor: 'pointer',
    userSelect: 'none',
    outline: 'none',
    '&[data-highlighted]': { backgroundColor: 'bg-hover' },
    phone: { minHeight: '44px' },
  }),
  label: css.class({ flex: 1, minWidth: 0 }),
  check: css.class({ flex: 'none', color: 'fg-muted' }),
  spacer: css.class({ flex: 'none', width: '16px' }),
  note: css.class({ margin: 0, paddingInline: 1.25, paddingBlock: 0.75, color: 'fg-subtle', fontSize: 'xs' }),
  error: css.class({ margin: 0, paddingInline: 1.25, paddingBlock: 0.75, color: 'danger-ink', fontSize: 'sm' }),
}

const StartBarModel = Schema.Struct({
  options: Schema.NullOr(StartOptions),
  hosts: Schema.Array(Schema.String),
  whereOpen: Schema.Boolean,
  hostOpen: Schema.Boolean,
  query: Schema.String,
  error: Schema.String,
})
type StartBarModel = typeof StartBarModel.Type

const StartBarDef = Html.component({ name: 'StartBar', props: StartBarProps, model: StartBarModel, message: StartBarMessage, events: StartBarEvents })

/** jj calls it a workspace, git a worktree: the label follows the repository, as t3code's and DSH's do. */
const workspaceLabel = (vcs: typeof StartVcs.Type) => (vcs === 'git' ? 'New worktree' : 'New workspace')

interface Row {
  readonly value: string
  readonly label: string
  readonly section: string
  readonly selected: boolean
}

const whereRows = (model: StartBarModel, props: typeof StartBarProps.Type): ReadonlyArray<Row> => {
  const options = model.options
  const inFolder = { value: 'mode:folder', label: 'In the folder', section: 'Works', selected: props.mode === 'folder' }
  if (options === null || options.vcs === null) return [inFolder]
  const needle = model.query.trim().toLowerCase()
  const chosenBase = props.base === '' ? options.base : props.base
  const bases = options.bases
    .filter(name => name.toLowerCase().includes(needle))
    .map(name => ({ value: `base:${name}`, label: name, section: 'Start from', selected: props.mode === 'workspace' && name === chosenBase }))
  const modes =
    needle === '' ? [inFolder, { value: 'mode:workspace', label: workspaceLabel(options.vcs), section: 'Works', selected: props.mode === 'workspace' }] : []
  return [...modes, ...bases]
}

const hostRows = (model: StartBarModel, props: typeof StartBarProps.Type): ReadonlyArray<Row> => [
  { value: 'host:', label: 'This machine', section: 'Runs on', selected: props.host === '' },
  ...model.hosts.map(name => ({ value: `host:${name}`, label: name, section: 'Runs on', selected: props.host === name })),
]

/** What a Works row picks: in the folder, a new workspace from the current base, or one from the row's base. */
const whereChoice = (input: { readonly value: string; readonly base: string; readonly defaultBase: string }) => {
  if (input.value === 'mode:folder') return { mode: 'folder' as const, base: input.base }
  if (input.value === 'mode:workspace') return { mode: 'workspace' as const, base: input.base === '' ? input.defaultBase : input.base }
  if (input.value.startsWith('base:')) return { mode: 'workspace' as const, base: input.value.slice('base:'.length) }
  return undefined
}

export const StartBarNoDeps = StartBarDef.make({
  init: $ =>
    $.set({ options: null, hosts: [], whereOpen: false, hostOpen: false, query: '', error: '' }).run(
      LoadOptions.make({ project: $.props.project, host: $.props.host }),
      LoadHosts.make(),
    ),
  update: {
    LoadedOptions: ($, { options }) => {
      const next = $.evolve({ options })
      return next.emit(
        StartBarEvents.Loaded({
          project: $.props.project,
          host: $.props.host,
          vcs: options?.vcs ?? null,
          base: options?.base ?? '',
          mode: options === null || options.vcs === null ? 'folder' : options.mode,
        }),
      )
    },
    LoadedHosts: ($, { hosts }) => $.evolve({ hosts }),
    ToggledWhere: ($, { open }) => $.evolve({ whereOpen: open, query: '', error: '' }),
    ToggledHost: ($, { open }) => $.evolve({ hostOpen: open }),
    Typed: ($, { value }) => $.evolve({ query: value }),
    Picked: ($, { value }) => {
      if (value.startsWith('host:')) return $.evolve({ hostOpen: false }).emit(StartBarEvents.ChoseHost({ host: value.slice('host:'.length) }))
      const options = $.model.options
      const project = options?.project ?? ''
      const choice = whereChoice({ value, base: $.props.base, defaultBase: options?.base ?? '' })
      if (choice === undefined) return $
      const closed = $.evolve({ whereOpen: false, query: '' }).emit(StartBarEvents.ChoseWhere(choice))
      return project === '' ? closed : closed.run(Remember.make({ project, host: $.props.host, mode: choice.mode, base: choice.base }))
    },
    Remembered: ($, { error }) => $.evolve({ error }),
  },
  view: (h, model) => {
    const props = h.props
    const options = model.options
    const vcs = options?.vcs ?? null
    const whereLabel =
      props.mode === 'workspace' && vcs !== null ? `${workspaceLabel(vcs)} · ${props.base === '' ? (options?.base ?? '') : props.base}` : 'In the folder'
    const hostLabel = props.host === '' ? 'This machine' : props.host
    const rowView = (combobox: Component.Headless.Parts<typeof Combobox>, rows: ReadonlyArray<Row>, attribute: string) =>
      rows.flatMap((row, index) => [
        ...(row.section !== rows[index - 1]?.section ? [h.div.class(styles.heading).attr('aria-hidden', 'true').children(row.section)] : []),
        combobox
          .item({ element: h.div, value: row.value })
          .class(styles.entry)
          .attr(attribute, row.value)
          .attr('aria-selected', row.selected ? 'true' : 'false')
          .children(
            row.selected ? h.span.class(classes(iconMasks.check, styles.check)).attr('aria-hidden', 'true') : h.span.class(styles.spacer),
            h.span.class(classes(styles.label, truncate)).children(row.label),
          ),
      ])
    const where =
      vcs === null
        ? h.span
            .attr('id', `${props.id}-where`)
            .attr('data-start-where', 'folder')
            .attr('data-tip', 'Not a repository: the thread works in the folder')
            .attr('data-tip-side', 'top')
            .class(classes(styles.chip, styles.quiet))
            .children(h.span.class(branchMask).attr('aria-hidden', 'true'), h.span.class(truncate).children('In the folder'))
        : Combobox(h, {
            key: 'start-where',
            props: {
              open: model.whereOpen,
              inputValue: model.query,
              items: whereRows(model, props).map(row => ({ value: row.value, label: row.label })),
              filteredItems: whereRows(model, props).map(row => ({ value: row.value, label: row.label })),
              multiple: true,
              value: [],
              inputInPopup: true,
              autoHighlight: true,
              id: `${props.id}-where`,
              side: 'top',
              align: 'start',
              sideOffset: 4,
            },
            onEmit: {
              RequestedOpen: () => StartBarMessage.ToggledWhere({ open: true }),
              RequestedClose: ({ reason }) => (reason === 'none' ? undefined : StartBarMessage.ToggledWhere({ open: false })),
              Picked: ({ value }) => {
                const picked = Array.isArray(value) ? value.at(-1) : value
                return typeof picked === 'string' ? StartBarMessage.Picked({ value: picked }) : undefined
              },
              RequestedInputValue: ({ inputValue, reason }) => (reason === 'input-change' ? StartBarMessage.Typed({ value: inputValue }) : undefined),
              Highlighted: () => undefined,
              Settled: () => undefined,
            },
            view: combobox =>
              h.span.children(
                combobox
                  .trigger(h.button)
                  .attr('type', 'button')
                  .attr('aria-label', `Works: ${whereLabel}`)
                  .attr('data-start-where', props.mode)
                  .attr('data-tip', props.mode === 'workspace' ? 'The thread gets its own workspace' : 'The thread edits the folder itself')
                  .attr('data-tip-side', 'top')
                  .class(styles.chip)
                  .children(
                    h.span.class(branchMask).attr('aria-hidden', 'true'),
                    h.span.class(truncate).children(whereLabel),
                    h.span.class(iconMasks.chevronDown).attr('aria-hidden', 'true'),
                  ),
                combobox.positioner(h.div.class(styles.positioner)).children(
                  combobox
                    .popup(h.div.class(styles.popup))
                    .attr('id', `${props.id}-where-popup`)
                    .children(
                      combobox
                        .input(h.input)
                        .attr('id', `${props.id}-where-search`)
                        .attr('aria-label', vcs === 'git' ? 'Search branches' : 'Search bookmarks')
                        .attr('placeholder', vcs === 'git' ? 'Search branches…' : 'Search bookmarks…')
                        .attr('autocomplete', 'off')
                        .attr('spellcheck', 'false')
                        .class(styles.search),
                      combobox.list(h.div.class(styles.list)).children(...rowView(combobox, whereRows(model, props), 'data-where-option')),
                      model.error === '' ? null : h.p.class(styles.error).attr('role', 'alert').children(model.error),
                    ),
                ),
              ),
          })
    const host = Combobox(h, {
      key: 'start-host',
      props: {
        open: model.hostOpen,
        inputValue: '',
        items: hostRows(model, props).map(row => ({ value: row.value, label: row.label })),
        filteredItems: hostRows(model, props).map(row => ({ value: row.value, label: row.label })),
        multiple: true,
        value: [],
        autoHighlight: true,
        id: `${props.id}-host`,
        side: 'top',
        align: 'start',
        sideOffset: 4,
      },
      onEmit: {
        RequestedOpen: () => StartBarMessage.ToggledHost({ open: true }),
        RequestedClose: () => StartBarMessage.ToggledHost({ open: false }),
        Picked: ({ value }) => {
          const picked = Array.isArray(value) ? value.at(-1) : value
          return typeof picked === 'string' ? StartBarMessage.Picked({ value: picked }) : undefined
        },
        RequestedInputValue: () => undefined,
        Highlighted: () => undefined,
        Settled: () => undefined,
      },
      view: combobox =>
        h.span.children(
          combobox
            .trigger(h.button)
            .attr('type', 'button')
            .attr('aria-label', `Runs on: ${hostLabel}`)
            .attr('data-start-host', props.host === '' ? 'local' : props.host)
            .attr('data-tip', 'The machine the thread runs on')
            .attr('data-tip-side', 'top')
            .class(styles.chip)
            .children(
              h.span.class(hostMask).attr('aria-hidden', 'true'),
              h.span.class(truncate).children(hostLabel),
              h.span.class(iconMasks.chevronDown).attr('aria-hidden', 'true'),
            ),
          combobox.positioner(h.div.class(styles.positioner)).children(
            combobox
              .popup(h.div.class(styles.popup))
              .attr('id', `${props.id}-host-popup`)
              .children(
                combobox.list(h.div.class(styles.list)).children(...rowView(combobox, hostRows(model, props), 'data-host-option')),
                model.hosts.length === 0 ? h.p.class(styles.note).children('Pair a server with mao servers add <name> <url> --code <code>') : null,
              ),
          ),
        ),
    })
    return h.span.class(styles.bar).attr('id', props.id).attr('data-part', 'start-bar').children(where, host)
  },
})

export const StartBar = StartBarNoDeps.pipe(Component.provide([LoadOptions.layer, LoadHosts.layer, Remember.layer], { local: true }))
