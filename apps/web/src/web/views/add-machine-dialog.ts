import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Popover } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { copyText } from '@maocode/web-plugin/clipboard'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes, inlineError, phoneTargets } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { iconMasks } from '@maocode/web-plugin/icons'
import { Effect, Schema } from 'effect'
import { AddMachineDraft, emptyMachineDraft } from './add-machine-draft.ts'

/**
 * Add a machine… (owner round 21, r21-img3), from the Runs on menu or `page.composer.machine.add`: t3code's Add environment
 * (MIT, `AddEnvironmentDialog.tsx`: a host and a pairing code, a pasted pairing URL fills both) as a guided pairing —
 * paste the address or the one-use link `mao web login` printed, test the connection (`servers.check`, nothing spent),
 * name it, then pair (`servers.add`). The token stays on this server; the page only ever sees the name and the address.
 * Machines a plugin knows (`servers.suggest`, a tailnet's computers when tailscale is on) are rows above the address:
 * picking one fills the address and the name and tests it, as the VS Code Tailscale explorer lists machines (name, OS,
 * online) and t3code's Add environment fills the host on pick, at Raycast's list-row density.
 *
 * Owner round 35 #1 rebuilt it list first, as VS Code Remote-SSH opens on its recent hosts and Tailscale's admin on its
 * machines: Your machines (the ones `web.servers` already pairs, each with a live dot from `servers.check`, a press
 * picks it), then the tailnet's others, then Add by address, tested the moment an address is pasted, with each check
 * on its own line and the other machine's `mao web login` one copy away.
 *
 * Owner round 37 #7 ("the modal with a backdrop feels like a confirm"): it hangs from the Runs on chip in the container
 * the composer's MCP servers popover uses (the kit's Popover against an anchor, a header with ✕, a footer with the one
 * action; a bottom sheet on a phone), with no dimmed page behind it on a desktop and no Cancel. A press outside, Escape or
 * ✕ closes it and hands the page what was typed (`Closed.draft`), which the next open restores; only pairing clears it.
 * A refusal reads under the fields it is about, with its next step.
 */

const Checked = Schema.Struct({ url: Schema.String, code: Schema.Boolean, name: Schema.String })
const decodeChecked = Schema.decodeUnknownEffect(Checked)
const decodePaired = Schema.decodeUnknownEffect(Schema.Struct({ name: Schema.String }))

const Suggestion = Schema.Struct({ name: Schema.String, url: Schema.String, source: Schema.String, online: Schema.Boolean, os: Schema.NullOr(Schema.String) })
const Suggestions = Schema.Struct({
  machines: Schema.Array(Suggestion),
  notes: Schema.Array(Schema.Struct({ source: Schema.String, message: Schema.String })),
})
const decodeSuggestions = Schema.decodeUnknownEffect(Suggestions)

const Paired = Schema.Struct({ name: Schema.String, url: Schema.String })
const decodePairedList = Schema.decodeUnknownEffect(Schema.Struct({ servers: Schema.Array(Paired) }))
const Reach = Schema.Literals(['checking', 'ok', 'down'])

/** What the other machine runs to print its one-use pairing link. */
const loginCommand = 'mao web login'

/** `anchor`: the id of the element the popover hangs from (the Runs on chip); `draft`'s address is tested at once. */
const AddMachineProps = Schema.Struct({ id: Schema.String, anchor: Schema.String, draft: AddMachineDraft })

/** What the page hears: the popover closed, with the machine it paired (`''` when dismissed) and what was left typed. */
export const AddMachineEvents = UiSchema.TaggedEnum({ Closed: { name: Schema.String, draft: AddMachineDraft } })

export const AddMachineMessage = UiSchema.TaggedEnum({
  TypedAddress: { value: Schema.String },
  TypedCode: { value: Schema.String },
  TypedName: { value: Schema.String },
  PressedTest: {},
  Tested: { result: Schema.NullOr(Checked), error: Schema.String },
  PressedPair: {},
  Paired: { name: Schema.String, error: Schema.String },
  PressedClose: {},
  Suggested: { machines: Schema.Array(Suggestion), notes: Schema.Array(Schema.Struct({ source: Schema.String, message: Schema.String })) },
  PickedSuggestion: { url: Schema.String, name: Schema.String },
  /** `web.servers` answered: the machines this installation already pairs. */
  Listed: { servers: Schema.Array(Paired) },
  Probed: { reached: Schema.Array(Schema.Struct({ url: Schema.String, ok: Schema.Boolean })) },
  PickedPaired: { name: Schema.String },
  /** A paste into the address: tested at once, as t3code's Add environment reads a pasted pairing URL. */
  PastedAddress: { value: Schema.String },
  PressedCopyCommand: {},
  CopiedCommand: { ok: Schema.Boolean },
})

const AddMachineModel = Schema.Struct({
  address: Schema.String,
  code: Schema.String,
  name: Schema.String,
  /** What `servers.check` answered for the address as it is now; typing the address again tests it again. */
  checked: Schema.NullOr(Checked),
  busy: Schema.Literals(['', 'testing', 'pairing']),
  error: Schema.String,
  /** What `servers.suggest` offered, online machines first; the notes of the sources that could not answer. */
  suggestions: Schema.Array(Suggestion),
  notes: Schema.Array(Schema.String),
  /** The machines already paired, and what their `/health` answered. */
  paired: Schema.Array(Paired),
  reach: Schema.Record(Schema.String, Reach),
  copied: Schema.Boolean,
})

export class Suggest extends Command.Service<Suggest>()('add-machine/Suggest', { args: {}, success: AddMachineMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      // Suggestions are a convenience: a server without them (or refusing them) leaves the address field as it was.
      return () =>
        client.invokeById('servers.suggest', {}).pipe(
          Effect.flatMap(decodeSuggestions),
          Effect.map(answer => AddMachineMessage.Suggested(answer)),
          Effect.catch(() => Effect.succeed(AddMachineMessage.Suggested({ machines: [], notes: [] }))),
        )
    }),
  )
}

export class ListPaired extends Command.Service<ListPaired>()('add-machine/ListPaired', { args: {}, success: AddMachineMessage }) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client => () =>
        client.invokeById('web.servers', {}).pipe(
          Effect.flatMap(decodePairedList),
          Effect.map(answer => AddMachineMessage.Listed(answer)),
          Effect.orElseSucceed(() => AddMachineMessage.Listed({ servers: [] })),
        ),
    ),
  )
}

/** Each paired machine's `/health` (`servers.check`, nothing sent): the dot beside its name. */
export class Probe extends Command.Service<Probe>()('add-machine/Probe', { args: { urls: Schema.Array(Schema.String) }, success: AddMachineMessage }) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client =>
        ({ urls }) =>
          Effect.forEach(
            urls,
            url =>
              client.invokeById('servers.check', { url }).pipe(
                Effect.as({ url, ok: true }),
                Effect.orElseSucceed(() => ({ url, ok: false })),
              ),
            { concurrency: 4 },
          ).pipe(Effect.map(reached => AddMachineMessage.Probed({ reached }))),
    ),
  )
}

export class CopyCommand extends Command.Service<CopyCommand>()('add-machine/CopyCommand', { args: { text: Schema.String }, success: AddMachineMessage }) {
  static readonly layer = this.toLayer(Effect.succeed(({ text }) => Effect.map(copyText(text), ok => AddMachineMessage.CopiedCommand({ ok }))))
}

export class Test extends Command.Service<Test>()('add-machine/Test', { args: { url: Schema.String }, success: AddMachineMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ url }) =>
        client.invokeById('servers.check', { url }).pipe(
          Effect.flatMap(decodeChecked),
          Effect.map(result => AddMachineMessage.Tested({ result, error: '' })),
          Effect.catch(error => Effect.succeed(AddMachineMessage.Tested({ result: null, error: describeError(error) }))),
        )
    }),
  )
}

export class Pair extends Command.Service<Pair>()('add-machine/Pair', {
  args: { name: Schema.String, url: Schema.String, code: Schema.String },
  success: AddMachineMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ name, url, code }) =>
        client.invokeById('servers.add', code === '' ? { name, url } : { name, url, code }).pipe(
          Effect.flatMap(decodePaired),
          Effect.map(paired => AddMachineMessage.Paired({ name: paired.name, error: '' })),
          Effect.catch(error => Effect.succeed(AddMachineMessage.Paired({ name: '', error: describeError(error) }))),
        )
    }),
  )
}

const rowBase = {
  display: 'flex',
  alignItems: 'center',
  gap: 1,
  boxSizing: 'border-box',
  width: '100%',
  minHeight: '36px',
  paddingInline: 1,
  border: 0,
  borderRadius: 'sm',
  backgroundColor: 'transparent',
  color: 'fg',
  fontFamily: 'sans',
  fontSize: 'sm',
  textAlign: 'left',
  cursor: 'pointer',
  _hover: { backgroundColor: 'bg-hover' },
  _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-1px' },
  '&[aria-pressed="true"]': { backgroundColor: 'bg-active' },
  '&:disabled': { cursor: 'default', opacity: 0.6 },
  phone: { minHeight: '44px' },
} as const

const styles = {
  // The composer's MCP servers popover container (`plugins/mcp/src/ui/servers.ts`): nothing dims a desktop page, and a
  // phone's popover is a bottom sheet over the home bar.
  layer: css.class({ position: 'fixed', inset: 0, pointerEvents: 'none', phone: { backgroundColor: 'scrim', pointerEvents: 'auto' } }),
  popup: css.class({
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
    width: 'min(420px, calc(100vw - 24px))',
    maxHeight: 'min(70vh, 36rem, var(--available-height, 36rem))',
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'popover',
    phone: {
      position: 'fixed',
      right: 0,
      left: 0,
      bottom: 0,
      width: 'auto',
      maxHeight: '85dvh',
      borderBottomWidth: 0,
      borderBottomLeftRadius: 0,
      borderBottomRightRadius: 0,
      $raw: { paddingBottom: 'env(safe-area-inset-bottom)' },
    },
  }),
  header: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 1.5,
    paddingBlock: 1,
    paddingLeft: 2,
    paddingRight: 1,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
  }),
  title: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'semibold', color: 'fg' }),
  body: css.class({ display: 'flex', flexDirection: 'column', gap: 2, minHeight: 0, overflowY: 'auto', padding: 2 }),
  /** One group of the list: its small heading, then its rows (Raycast's and Linear's section headings). */
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25 }),
  heading: css.class({ margin: 0, paddingInline: 1, paddingBottom: 0.5, color: 'fg-muted', fontSize: 'xs', fontWeight: 'medium' }),
  row: css.class(rowBase),
  rowName: css.class({ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 'medium' }),
  rowMeta: css.class({
    flex: '1 1 auto',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: 'fg-subtle',
    fontSize: 'xs',
    fontFamily: 'mono',
  }),
  rowAction: css.class({ flex: 'none', color: 'fg-muted', fontSize: 'xs' }),
  dot: css.class({ flex: 'none', width: '8px', height: '8px', borderRadius: 'full' }),
  online: css.class({ backgroundColor: 'success' }),
  offline: css.class({ backgroundColor: 'border-strong' }),
  checking: css.class({ backgroundColor: 'warning' }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 'sm', color: 'fg-muted' }),
  row2: css.class({ display: 'flex', gap: 1, alignItems: 'center' }),
  input: css.class({
    boxSizing: 'border-box',
    flex: '1 1 auto',
    width: '100%',
    minWidth: 0,
    minHeight: '32px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'sm',
    backgroundColor: 'bg',
    color: 'fg',
    fontSize: 'md',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-1px' },
    phone: { minHeight: '44px', fontSize: 'lg' },
  }),
  test: css.class({ flex: 'none' }),
  /** The test's checks, one per line (JetBrains Gateway's connection steps): a mark, then what it found. */
  checks: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, padding: 0, listStyle: 'none', fontSize: 'sm', color: 'fg-muted' }),
  check: css.class({ display: 'flex', alignItems: 'center', gap: 0.75, overflowWrap: 'anywhere' }),
  ok: css.class({ flex: 'none', color: 'success' }),
  pending: css.class({ flex: 'none', color: 'warning' }),
  /** The other machine's command: the words, the command in mono, its copy button. */
  hint: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', lineHeight: 'base' }),
  copy: css.class({ verticalAlign: 'middle', marginLeft: 0.25 }),
  command: css.class({
    paddingInline: 0.75,
    paddingBlock: 0.25,
    borderRadius: 'sm',
    backgroundColor: 'bg-muted',
    color: 'fg',
    fontFamily: 'mono',
    fontSize: 'xs',
  }),
  footer: css.class({
    display: 'flex',
    justifyContent: 'flex-end',
    gap: 1,
    padding: 1.25,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    phone: { '& > button': { width: '100%' } },
  }),
}

/** A machine already paired is listed once, under Your machines: the tailnet's rows leave it out. */
const unpaired = (machines: ReadonlyArray<typeof Suggestion.Type>, paired: ReadonlyArray<typeof Paired.Type>) =>
  machines.filter(machine => !paired.some(server => server.url === machine.url || server.name === machine.name))

const AddMachineDef = Html.component({
  name: 'AddMachineDialog',
  props: AddMachineProps,
  model: AddMachineModel,
  message: AddMachineMessage,
  events: AddMachineEvents,
})

export const AddMachineDialogNoDeps = AddMachineDef.make({
  init: $ => {
    const address = $.props.draft.address.trim()
    const opened = $.set({
      address,
      code: $.props.draft.code,
      name: $.props.draft.name,
      checked: null,
      busy: address === '' ? '' : 'testing',
      error: '',
      suggestions: [],
      notes: [],
      paired: [],
      reach: {},
      copied: false,
    })
      .run(Suggest.make({}))
      .run(ListPaired.make({}))
    return address === '' ? opened : opened.run(Test.make({ url: address }))
  },
  update: {
    // A new address is a new machine until it is tested again.
    TypedAddress: ($, { value }) => $.evolve({ address: value, checked: null, error: '' }),
    TypedCode: ($, { value }) => $.evolve({ code: value, error: '' }),
    TypedName: ($, { value }) => $.evolve({ name: value, error: '' }),
    PressedTest: $ => {
      const address = $.model.address.trim()
      if (address === '') return $.evolve({ error: 'Paste the address `mao serve` printed, or the link `mao web login` printed.' })
      return $.evolve({ busy: 'testing', error: '' }).run(Test.make({ url: address }))
    },
    Tested: ($, { result, error }) =>
      result === null
        ? $.evolve({ busy: '', checked: null, error })
        : $.evolve({ busy: '', checked: result, error: '', name: name => (name.trim() === '' ? result.name : name) }),
    PressedPair: $ => {
      const checked = $.model.checked
      if (checked === null || $.model.busy !== '') return $
      if (!checked.code && $.model.code.trim() === '') return $.evolve({ error: 'Paste the one-time code `mao web login` printed on that machine.' })
      if ($.model.name.trim() === '') return $.evolve({ error: 'Name the machine.' })
      return $.evolve({ busy: 'pairing', error: '' }).run(Pair.make({ name: $.model.name.trim(), url: $.model.address.trim(), code: $.model.code.trim() }))
    },
    Paired: ($, { name, error }) =>
      error === '' ? $.evolve({ busy: '' }).emit(AddMachineEvents.Closed({ name, draft: emptyMachineDraft })) : $.evolve({ busy: '', error }),
    PressedClose: $ => $.emit(AddMachineEvents.Closed({ name: '', draft: { address: $.model.address.trim(), code: $.model.code, name: $.model.name } })),
    Suggested: ($, { machines, notes }) =>
      $.evolve({
        suggestions: unpaired([...machines.filter(machine => machine.online), ...machines.filter(machine => !machine.online)], $.model.paired),
        notes: notes.map(note => note.message),
      }),
    Listed: ($, { servers }) => {
      const listed = $.evolve({
        paired: servers,
        reach: Object.fromEntries(servers.map(server => [server.url, 'checking' as const])),
        suggestions: unpaired($.model.suggestions, servers),
      })
      return servers.length === 0 ? listed : listed.run(Probe.make({ urls: servers.map(server => server.url) }))
    },
    Probed: ($, { reached }) => $.evolve({ reach: Object.fromEntries(reached.map(each => [each.url, each.ok ? ('ok' as const) : ('down' as const)])) }),
    PickedPaired: ($, { name }) => $.emit(AddMachineEvents.Closed({ name, draft: emptyMachineDraft })),
    // Into an empty field only: a paste inside a typed address is an edit, tested on Enter or Test. The input event that
    // follows writes the same text.
    PastedAddress: ($, { value }) => {
      const address = value.trim()
      if (address === '' || $.model.address.trim() !== '' || $.model.busy === 'pairing') return $
      return $.evolve({ address, checked: null, busy: 'testing', error: '' }).run(Test.make({ url: address }))
    },
    PressedCopyCommand: $ => $.run(CopyCommand.make({ text: loginCommand })),
    CopiedCommand: ($, { ok }) => $.evolve({ copied: ok }),
    PickedSuggestion: ($, { url, name }) => {
      if ($.model.busy === 'pairing') return $
      return $.evolve({ address: url, name, checked: null, busy: 'testing', error: '' }).run(Test.make({ url }))
    },
  },
  view: (h, model) => {
    const id = (name: string) => `${h.props.id}-${name}`
    const checked = model.checked
    const onEnter =
      (message: typeof AddMachineMessage.Type) =>
      ({ key }: { readonly key: string }) =>
        key === 'Enter' ? message : undefined
    const input = (name: string, value: string) =>
      h.input
        .attr('type', 'text')
        .attr('id', id(name))
        .attr('autocomplete', 'off')
        .attr('spellcheck', 'false')
        .attr(`data-machine-${name}`, '')
        .class(styles.input)
        .value(value)
    const dot = (state: 'ok' | 'down' | 'checking', label: string) =>
      h.span
        .class(classes(styles.dot, state === 'ok' ? styles.online : state === 'checking' ? styles.checking : styles.offline))
        .attr('aria-label', label)
        .attr('role', 'img')
    // Raycast's and Linear's section headings: a group named by its small heading.
    const group = (name: string) => h.div.attr('role', 'group').attr('aria-labelledby', id(name)).attr(`data-machine-${name}`, '').class(styles.section)
    const heading = (name: string, title: string) => h.h3.attr('id', id(name)).class(styles.heading).children(title)
    const paired = model.paired.map(server => {
      const reach = model.reach[server.url] ?? 'checking'
      return h.button
        .attr('type', 'button')
        .attr('data-machine-paired-row', server.name)
        .attr('data-reach', reach)
        .class(styles.row)
        .on('click', AddMachineMessage.PickedPaired({ name: server.name }))
        .children(
          dot(reach, reach === 'ok' ? 'reachable' : reach === 'checking' ? 'checking' : 'not answering'),
          h.span.class(styles.rowName).children(server.name),
          h.span.class(styles.rowMeta).children(server.url),
          h.span.class(styles.rowAction).children(reach === 'down' ? 'Not answering' : 'Use'),
        )
    })
    const tailnet = model.suggestions.map(machine =>
      h.button
        .attr('type', 'button')
        .attr('data-machine-suggestion', machine.url)
        .attr('data-online', machine.online ? 'true' : 'false')
        .attr('aria-pressed', model.address === machine.url ? 'true' : 'false')
        .attr('disabled', model.busy === 'pairing' ? '' : undefined)
        .class(styles.row)
        .on('click', AddMachineMessage.PickedSuggestion({ url: machine.url, name: machine.name }))
        .children(
          dot(machine.online ? 'ok' : 'down', machine.online ? 'online' : 'offline'),
          h.span.class(styles.rowName).children(machine.name),
          h.span.class(styles.rowMeta).children(machine.os ?? ''),
          h.span.class(styles.rowAction).children('Add'),
        ),
    )
    const checks =
      checked === null
        ? model.busy === 'testing'
          ? [h.li.class(styles.check).children(h.span.class(classes(iconMasks.clock, styles.pending)).attr('aria-hidden', 'true'), 'Testing the connection…')]
          : []
        : [
            h.li
              .class(styles.check)
              .attr('data-machine-reached', checked.url)
              .children(h.span.class(classes(iconMasks.check, styles.ok)).attr('aria-hidden', 'true'), `maocode answers at ${checked.url}`),
            h.li
              .class(styles.check)
              .attr('data-machine-code-check', checked.code ? 'in-link' : 'needed')
              .children(
                h.span.class(classes(checked.code ? iconMasks.check : iconMasks.key, checked.code ? styles.ok : styles.pending)).attr('aria-hidden', 'true'),
                checked.code ? 'The link carries its one-time code' : 'It needs a one-time code',
              ),
          ]
    const error = model.error === '' ? null : h.p.attr('role', 'alert').attr('data-machine-error', '').class(inlineError).children(model.error)
    return Popover(h, {
      key: 'add-machine-popover',
      props: {
        open: true,
        id: id('popover'),
        anchor: h.props.anchor,
        side: 'top',
        align: 'start',
        sideOffset: 8,
        collisionPadding: 8,
        // A dropdown's rule: above or below the chip, never beside it; the body scrolls in the room that side has.
        collisionAvoidance: { side: 'flip', align: 'shift', fallbackAxisSide: 'none' },
      },
      onEmit: { RequestedOpen: () => undefined, RequestedClose: () => AddMachineMessage.PressedClose(), Settled: () => undefined },
      view: popover =>
        h.div.attr('data-add-machine-dialog', '').children(
          popover.portal(h.dialog)?.children(
            popover.backdrop(h.div.class(styles.layer)),
            popover.positioner(h.div).children(
              popover
                .popup(h.div.class(classes(styles.popup, phoneTargets)))
                .attr('aria-labelledby', id('title'))
                .attr('data-machine-step', checked === null ? 'address' : 'name')
                .children(
                  h.div
                    .class(styles.header)
                    .children(
                      h.h2.attr('id', id('title')).class(styles.title).children('Add a machine'),
                      h.button
                        .attr('type', 'button')
                        .attr('data-machine-cancel', '')
                        .attr('aria-label', 'Close')
                        .attr('data-tip', 'Close')
                        .class(buttonClasses.iconSm)
                        .on('click', AddMachineMessage.PressedClose())
                        .children(h.span.class(iconMasks.close).attr('aria-hidden', 'true')),
                    ),
                  h.div.class(styles.body).children(
                    paired.length === 0 ? null : group('paired').children(heading('paired', 'Your machines'), ...paired),
                    tailnet.length === 0 ? null : group('suggestions').children(heading('suggestions', 'On your tailnet'), ...tailnet),
                    ...model.notes.map(note => h.p.attr('data-machine-note', '').class(inlineError).children(note)),
                    h.div.class(styles.section).children(
                      h.label.class(styles.field).attr('for', id('address')).children('Add by address or pairing link'),
                      h.div.class(styles.row2).children(
                        input('address', model.address)
                          .attr('placeholder', 'http://box.tail1234.ts.net:7340')
                          .attr('autofocus', '')
                          .on('input', ({ value }) => AddMachineMessage.TypedAddress({ value }))
                          .on('paste', ({ text }) => AddMachineMessage.PastedAddress({ value: text }))
                          .on('keydown', onEnter(checked === null ? AddMachineMessage.PressedTest() : AddMachineMessage.PressedPair())),
                        h.button
                          .attr('type', 'button')
                          .attr('data-machine-test', '')
                          .attr('disabled', model.busy !== '' ? '' : undefined)
                          .class(classes(buttonClasses.secondary, styles.test))
                          .on('click', AddMachineMessage.PressedTest())
                          .children(model.busy === 'testing' ? 'Testing…' : 'Test'),
                      ),
                    ),
                    // Under the field it is about: the address until it answers, then the code and the name.
                    checked === null ? error : null,
                    checks.length === 0
                      ? null
                      : h.ul
                          .attr('role', 'status')
                          .attr('data-machine-checks', '')
                          .class(styles.checks)
                          .children(...checks),
                    checked === null || checked.code
                      ? null
                      : h.label.class(styles.field).children(
                          'One-time code',
                          input('code', model.code)
                            .attr('placeholder', 'mao web login prints it')
                            .on('input', ({ value }) => AddMachineMessage.TypedCode({ value }))
                            .on('keydown', onEnter(AddMachineMessage.PressedPair())),
                        ),
                    checked === null
                      ? null
                      : h.label.class(styles.field).children(
                          'Name',
                          input('name', model.name)
                            .attr('maxlength', '80')
                            .on('input', ({ value }) => AddMachineMessage.TypedName({ value }))
                            .on('keydown', onEnter(AddMachineMessage.PressedPair())),
                        ),
                    checked === null ? null : error,
                    h.p
                      .class(styles.hint)
                      .attr('data-machine-hint', '')
                      .children(
                        'Run ',
                        h.code.class(styles.command).children(loginCommand),
                        ' on the other machine for its pairing link',
                        h.button
                          .attr('type', 'button')
                          .attr('data-machine-copy-command', model.copied ? 'copied' : '')
                          .attr('aria-label', model.copied ? 'Copied' : `Copy ${loginCommand}`)
                          .attr('data-tip', model.copied ? 'Copied' : 'Copy')
                          .class(classes(buttonClasses.iconSm, styles.copy))
                          .on('click', AddMachineMessage.PressedCopyCommand())
                          .children(
                            h.span.class(classes(model.copied ? iconMasks.check : iconMasks.copy, model.copied ? styles.ok : '')).attr('aria-hidden', 'true'),
                          ),
                      ),
                  ),
                  h.div.class(styles.footer).children(
                    h.button
                      .attr('type', 'button')
                      .attr('data-machine-pair', '')
                      .attr('disabled', checked === null || model.busy !== '' ? '' : undefined)
                      .class(buttonClasses.primary)
                      .on('click', AddMachineMessage.PressedPair())
                      .children(model.busy === 'pairing' ? 'Pairing…' : 'Add machine'),
                  ),
                ),
            ),
          ),
        ),
    })
  },
})

export const AddMachineDialog = AddMachineDialogNoDeps.pipe(
  Component.provide([Test.layer, Pair.layer, Suggest.layer, ListPaired.layer, Probe.layer, CopyCommand.layer], { local: true }),
)
