import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Dialog } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes, inlineError, phoneTargets } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { iconMasks } from '@maocode/web-plugin/icons'
import { Effect, Schema } from 'effect'

/**
 * Add a machine… (owner round 21, r21-img3), from the Runs on menu or `page.composer.machine.add`: t3code's Add environment
 * (MIT, `AddEnvironmentDialog.tsx`: a host and a pairing code, a pasted pairing URL fills both) as a guided pairing —
 * paste the address or the one-use link `mao web login` printed, test the connection (`servers.check`, nothing spent),
 * name it, then pair (`servers.add`). The token stays on this server; the page only ever sees the name and the address.
 * Machines a plugin knows (`servers.suggest`, a tailnet's computers when tailscale is on) are rows above the address:
 * picking one fills the address and the name and tests it, as the VS Code Tailscale explorer lists machines (name, OS,
 * online) and t3code's Add environment fills the host on pick, at Raycast's list-row density.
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

/** `address`: opened on a machine already (`page.composer.machine.add { url }`), which is tested at once. */
const AddMachineProps = Schema.Struct({ id: Schema.String, address: Schema.String })

/** What the page hears: the dialog closed, with the machine it paired (`''` when cancelled). */
export const AddMachineEvents = UiSchema.TaggedEnum({ Closed: { name: Schema.String } })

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

const styles = {
  viewport: css.class({ position: 'fixed', inset: 0, display: 'grid', placeItems: 'center', padding: 2, phone: { padding: 0, alignItems: 'end' } }),
  backdrop: css.class({ position: 'fixed', inset: 0, backgroundColor: 'scrim' }),
  popup: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    boxSizing: 'border-box',
    width: 'min(28rem, calc(100vw - 2rem))',
    maxHeight: 'calc(100dvh - 2rem)',
    overflowY: 'auto',
    padding: 3,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'palette',
    // A phone's pairing is a sheet on the bottom edge, as the page dialog is.
    phone: {
      width: '100vw',
      maxHeight: '90dvh',
      borderBottomWidth: 0,
      borderBottomLeftRadius: 0,
      borderBottomRightRadius: 0,
      padding: 2,
      $raw: { paddingBottom: 'max(16px, env(safe-area-inset-bottom))' },
    },
  }),
  title: css.class({ margin: 0, fontSize: 'lg', fontWeight: 'semibold', color: 'fg' }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 'sm', color: 'fg-muted' }),
  row: css.class({ display: 'flex', gap: 1, alignItems: 'center', phone: { flexDirection: 'column', alignItems: 'stretch' } }),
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
  reached: css.class({ display: 'flex', alignItems: 'center', gap: 0.75, margin: 0, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
  ok: css.class({ flex: 'none', color: 'success' }),
  footer: css.class({ display: 'flex', justifyContent: 'flex-end', gap: 1, phone: { flexDirection: 'column-reverse', '& > button': { width: '100%' } } }),
  suggestions: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25 }),
  suggestion: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '32px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'transparent',
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-1px' },
    '&[aria-pressed="true"]': { borderColor: 'border', backgroundColor: 'bg-active' },
    '&[data-online="false"]': { color: 'fg-muted' },
    phone: { minHeight: '44px' },
  }),
  suggestionName: css.class({ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  suggestionOs: css.class({ flex: 'none', color: 'fg-subtle', fontSize: 'xs' }),
  dot: css.class({ flex: 'none', width: '8px', height: '8px', borderRadius: 'full' }),
  online: css.class({ backgroundColor: 'success' }),
  offline: css.class({ backgroundColor: 'border-strong' }),
}

const AddMachineDef = Html.component({
  name: 'AddMachineDialog',
  props: AddMachineProps,
  model: AddMachineModel,
  message: AddMachineMessage,
  events: AddMachineEvents,
})

export const AddMachineDialogNoDeps = AddMachineDef.make({
  init: $ => {
    const address = $.props.address.trim()
    const opened = $.set({ address, code: '', name: '', checked: null, busy: address === '' ? '' : 'testing', error: '', suggestions: [], notes: [] }).run(
      Suggest.make({}),
    )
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
    Paired: ($, { name, error }) => (error === '' ? $.evolve({ busy: '' }).emit(AddMachineEvents.Closed({ name })) : $.evolve({ busy: '', error })),
    PressedClose: $ => $.emit(AddMachineEvents.Closed({ name: '' })),
    Suggested: ($, { machines, notes }) =>
      $.evolve({
        suggestions: [...machines.filter(machine => machine.online), ...machines.filter(machine => !machine.online)],
        notes: notes.map(note => note.message),
      }),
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
    return Dialog(h, {
      props: { open: true, id: id('dialog') },
      onEmit: { RequestedOpen: () => undefined, RequestedClose: () => AddMachineMessage.PressedClose(), Settled: () => undefined },
      view: dialog =>
        h.div.attr('data-add-machine-dialog', '').children(
          dialog.portal(h.dialog)?.children(
            dialog.backdrop(h.div.class(styles.backdrop)),
            dialog.viewport(h.div.class(styles.viewport)).children(
              dialog
                .popup(h.div.class(classes(styles.popup, phoneTargets)))
                .attr('data-machine-step', checked === null ? 'address' : 'name')
                .children(
                  dialog.title(h.h2.class(styles.title)).children('Add a machine'),
                  model.suggestions.length === 0
                    ? null
                    : h.div
                        .attr('role', 'group')
                        .attr('aria-labelledby', id('suggested'))
                        .attr('data-machine-suggestions', '')
                        .class(styles.suggestions)
                        .children(
                          h.span.attr('id', id('suggested')).class(styles.field).children('Suggested'),
                          ...model.suggestions.map(machine =>
                            h.button
                              .attr('type', 'button')
                              .attr('data-machine-suggestion', machine.url)
                              .attr('data-online', machine.online ? 'true' : 'false')
                              .attr('aria-pressed', model.address === machine.url ? 'true' : 'false')
                              .attr('disabled', model.busy === 'pairing' ? '' : undefined)
                              .class(styles.suggestion)
                              .on('click', AddMachineMessage.PickedSuggestion({ url: machine.url, name: machine.name }))
                              .children(
                                h.span
                                  .class(classes(styles.dot, machine.online ? styles.online : styles.offline))
                                  .attr('aria-label', machine.online ? 'online' : 'offline')
                                  .attr('role', 'img'),
                                h.span.class(styles.suggestionName).children(machine.name),
                                machine.os === null ? null : h.span.class(styles.suggestionOs).children(machine.os),
                              ),
                          ),
                        ),
                  ...model.notes.map(note => h.p.attr('data-machine-note', '').class(inlineError).children(note)),
                  h.label.class(styles.field).children(
                    'Address or pairing link',
                    h.div.class(styles.row).children(
                      input('address', model.address)
                        .attr('placeholder', 'http://box.tail1234.ts.net:7340')
                        .attr('autofocus', '')
                        .on('input', ({ value }) => AddMachineMessage.TypedAddress({ value }))
                        .on('keydown', onEnter(checked === null ? AddMachineMessage.PressedTest() : AddMachineMessage.PressedPair())),
                      h.button
                        .attr('type', 'button')
                        .attr('data-machine-test', '')
                        .attr('disabled', model.busy !== '' ? '' : undefined)
                        .class(classes(buttonClasses.secondary, styles.test))
                        .on('click', AddMachineMessage.PressedTest())
                        .children(model.busy === 'testing' ? 'Testing…' : 'Test connection'),
                    ),
                  ),
                  checked === null
                    ? null
                    : h.p
                        .class(styles.reached)
                        .attr('role', 'status')
                        .attr('data-machine-reached', checked.url)
                        .children(h.span.class(classes(iconMasks.check, styles.ok)).attr('aria-hidden', 'true'), `maocode answers at ${checked.url}`),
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
                  model.error === '' ? null : h.p.attr('role', 'alert').attr('data-machine-error', '').class(inlineError).children(model.error),
                  h.div.class(styles.footer).children(
                    h.button
                      .attr('type', 'button')
                      .attr('data-machine-cancel', '')
                      .class(buttonClasses.ghost)
                      .on('click', AddMachineMessage.PressedClose())
                      .children('Cancel'),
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

export const AddMachineDialog = AddMachineDialogNoDeps.pipe(Component.provide([Test.layer, Pair.layer, Suggest.layer], { local: true }))
