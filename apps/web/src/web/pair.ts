import { DeviceCredentials, type PairingLink, PairingLinks, pairDevice, relayCryptoLayer } from '@maocode/relay/client'
import { Effect, Layer, Match, Option, Schema } from 'effect'
import { Socket } from 'effect/socket'
import { Command, type Update } from 'foldkit'
import type { HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { Button } from 'foldkit-mixins-ui'
import { inlineError, settingsNote } from './design/common.ts'
import { css } from './design/css.ts'
import { describeError } from './errors.ts'
import { ButtonStyles } from './ui/button.ts'

/**
 * The page a phone opens from a pairing link (`mao pair`). The link's fields live in the URL fragment, so the server
 * that hosts this page never sees them. Pairing runs the relay handshake in the browser (WebCrypto X25519, HKDF,
 * AES-GCM, Ed25519), keeps the device key and token in `localStorage`, then opens the app through the relay.
 */
const credentialsKey = 'maocode.relay.device'

const decodeCredentials = Schema.decodeUnknownOption(Schema.fromJsonString(DeviceCredentials))
const encodeCredentials = Schema.encodeSync(Schema.fromJsonString(DeviceCredentials))

/** The credentials this browser paired with, if any. */
const storedCredentials = (): Option.Option<DeviceCredentials> => decodeCredentials(globalThis.localStorage?.getItem(credentialsKey) ?? '')

/** The pairing link in this page's fragment, if it holds one. */
const pairingLinkOf = (hash: string): Option.Option<PairingLink> => (hash.length > 1 ? PairingLinks.parse(hash) : Option.none())

const Phase = Schema.Literals(['ready', 'pairing', 'paired', 'failed'])

const Model = Schema.Struct({
  relay: Schema.String,
  rendezvous: Schema.String,
  installation: Schema.String,
  pairing: Schema.String,
  secret: Schema.String,
  name: Schema.String,
  phase: Phase,
  deviceId: Schema.String,
  /** The match code both screens show (`XXXX-XXXX`); empty until the handshake answers. */
  sas: Schema.String,
  error: Schema.String,
})
type Model = typeof Model.Type

const Message = defineMessageUnion({
  Named: { value: Schema.String },
  Submitted: {},
  Paired: { deviceId: Schema.String, sas: Schema.String },
  Failed: { message: Schema.String },
  Opened: {},
  Left: {},
})
type Message = typeof Message.Type

const PairThisDevice = Command.define('PairThisDevice', {
  args: {
    link: Schema.Struct({ relay: Schema.String, rendezvous: Schema.String, installation: Schema.String, pairing: Schema.String, secret: Schema.String }),
    name: Schema.String,
  },
  messages: [Message.Paired, Message.Failed],
  execute: (args: { readonly link: PairingLink; readonly name: string }) =>
    pairDevice({ link: args.link, name: args.name }).pipe(
      Effect.tap(credentials => Effect.sync(() => globalThis.localStorage.setItem(credentialsKey, encodeCredentials(credentials)))),
      Effect.map(credentials => Message.Paired({ deviceId: credentials.deviceId, sas: credentials.sas })),
      Effect.provide(Layer.mergeAll(Socket.layerWebSocketConstructorGlobal, relayCryptoLayer)),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

/** Leaves the pairing page for the app, which connects through the relay with the stored credentials. */
const OpenApp = Command.define('OpenApp', {
  messages: [Message.Left],
  execute: Effect.sync(() => {
    globalThis.location.assign(`${globalThis.location.pathname}?relay=1`)
    return Message.Left()
  }),
})

const linkOf = (model: Model): PairingLink => ({
  relay: model.relay,
  rendezvous: model.rendezvous,
  installation: model.installation,
  pairing: model.pairing,
  secret: model.secret,
})

const update = (model: Model, message: Message): Update.Return<Model, Message> =>
  Match.valueTags(message, {
    Named: ({ value }) => ({ model: { ...model, name: value } }),
    Submitted: () =>
      model.phase === 'pairing' || model.phase === 'paired' || model.name.trim() === ''
        ? { model }
        : { model: { ...model, phase: 'pairing' as const, error: '' }, commands: [PairThisDevice({ link: linkOf(model), name: model.name.trim() })] },
    Paired: ({ deviceId, sas }) => ({ model: { ...model, phase: 'paired' as const, deviceId, sas } }),
    Failed: ({ message: error }) => ({ model: { ...model, phase: 'failed' as const, error } }),
    Opened: () => ({ model, commands: [OpenApp()] }),
    Left: () => ({ model }),
  })

const styles = {
  page: css.class({
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    maxWidth: '30rem',
    minHeight: '100vh',
    marginInline: 'auto',
    padding: 3,
    color: 'fg',
    backgroundColor: 'bg',
    fontFamily: 'sans',
    phone: { padding: 2 },
  }),
  title: css.class({ margin: 0, fontSize: 'lg', fontWeight: 'semibold' }),
  facts: css.class({
    display: 'grid',
    gridTemplateColumns: 'auto 1fr',
    gap: 1,
    margin: 0,
    padding: 2,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    fontSize: 'sm',
    '& dt': { color: 'fg-muted' },
    '& dd': { margin: 0, fontFamily: 'mono', fontSize: 'xs', overflowWrap: 'anywhere' },
  }),
  form: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  label: css.class({ fontSize: 'sm', color: 'fg-muted' }),
  field: css.class({
    boxSizing: 'border-box',
    minHeight: '44px',
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    fontSize: 'base',
    _focus: { borderColor: 'border-strong' },
  }),
  status: css.class({ margin: 0, fontSize: 'md', color: 'success-ink' }),
  code: css.class({ fontFamily: 'mono', fontSize: 'xl', fontWeight: 'semibold', letterSpacing: 'open', color: 'fg' }),
}

const PrimaryStyle = ButtonStyles.primary

/** `did:key:z6Mk…` is long; the head and tail are what a person compares with `mao relay status`. */
const shortDid = (did: string) => (did.length > 28 ? `${did.slice(0, 16)}…${did.slice(-8)}` : did)

const view = (model: Model, h: HtmlBuilder<Message>) => ({
  title: 'Pair with maocode',
  body: h.main(
    [h.Id('pair'), h.Class(styles.page), h.DataAttribute('phase', model.phase)],
    [
      h.h1([h.Class(styles.title)], ['Pair this device']),
      h.dl(
        [h.Class(styles.facts)],
        [
          h.dt([], ['Installation']),
          h.dd([h.Id('pair-installation'), h.Title(model.installation)], [shortDid(model.installation)]),
          h.dt([], ['Relay']),
          h.dd([h.Id('pair-relay')], [model.relay]),
        ],
      ),
      model.phase === 'paired'
        ? h.div(
            [h.Class(styles.form)],
            [
              h.p([h.Id('pair-status'), h.Class(styles.status), h.Role('status')], [`Paired as ${model.name}.`]),
              h.p([h.Id('pair-sas'), h.Class(styles.code)], [model.sas]),
              h.p(
                [h.Id('pair-sas-note'), h.Class(settingsNote)],
                ['Compare this code with the installation before it lets this device in; it confirms with `mao devices confirm`.'],
              ),
              Button.view({ label: 'Open maocode', style: PrimaryStyle, onClick: Message.Opened(), attributes: { button: [h.Id('pair-open')] } }, h),
            ],
          )
        : h.form(
            [h.Class(styles.form), h.OnSubmit(Message.Submitted())],
            [
              h.label([h.For('pair-name'), h.Class(styles.label)], ['Device name']),
              h.input([
                h.Type('text'),
                h.Id('pair-name'),
                h.Class(styles.field),
                h.Value(model.name),
                h.Autocomplete('off'),
                h.OnInput(value => Message.Named({ value })),
              ]),
              Button.view(
                {
                  label: model.phase === 'pairing' ? 'Pairing…' : 'Pair',
                  style: PrimaryStyle,
                  disabled: model.phase === 'pairing' || model.name.trim() === '',
                  onClick: Message.Submitted(),
                  attributes: { button: [h.Id('pair-submit'), h.Type('submit')] },
                },
                h,
              ),
              model.phase === 'failed' ? h.p([h.Id('pair-error'), h.Class(inlineError), h.Role('alert')], [model.error]) : h.span([], []),
            ],
          ),
      h.p([h.Class(settingsNote)], ['End-to-end encrypted: the relay forwards ciphertext only. The link works once.']),
    ],
  ),
})

/** The pairing application for one link; the entry runs it instead of the shell when the fragment holds a link. */
const pairApplication = (link: PairingLink) => ({
  Model,
  init: (): Update.Return<Model, Message> => ({
    model: { ...link, name: 'Phone', phase: 'ready', deviceId: '', sas: '', error: '' },
  }),
  update,
  view,
})

/** What the entry needs: the link in the fragment, the credentials stored by an earlier pairing, and the pairing app. */
export const Pairing = { linkOf: pairingLinkOf, stored: storedCredentials, application: pairApplication }
