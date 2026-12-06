import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { panelClasses, PanelParts } from '@maocode/web-plugin/panel'
import { describeError } from '@maocode/web-plugin/errors'
import { Clock, Effect, Schema } from 'effect'
import { webLogin } from '../contracts.ts'

/**
 * Pair a phone (owner round 9, dshfiles' sidebar QR): a person's press mints a one-time sign-in link to this server's web
 * UI (`web.login`), drawn as a QR code the phone's camera opens. Nothing is minted until the press, so a panel restored
 * with the layout lets nobody in; the code works once and lives ten minutes, and the operation's warnings (a loopback
 * address a phone cannot reach, a missing exposure) say what to fix first.
 */

export const Pairing = Schema.Struct({
  link: Schema.String,
  /** The link as an SVG QR code, a `data:` URL the page's `img-src` allows. */
  qr: Schema.String,
  expiresAt: Schema.Int,
  warnings: Schema.Array(Schema.String),
})

export const PairPhoneMessage = UiSchema.TaggedEnum({
  ClickedShow: {},
  /** `now` is the clock at the answer, so the expiry reads against one moment. */
  Minted: { pairing: Pairing, now: Schema.Int },
  Failed: { message: Schema.String },
})

/**
 * `web.login`, then the QR code from `uqr`, loaded only when a code is made (its own chunk): the panel's and the rail
 * foot popover's (`./pair-phone-popover.ts`) one way to mint, each answering with its own messages.
 */
export const mintPairing = (client: typeof KernelClient.Service) =>
  client.invoke(webLogin, {}).pipe(
    Effect.flatMap(login =>
      Effect.all([Effect.promise(() => import('uqr')), Clock.currentTimeMillis]).pipe(
        Effect.map(([uqr, now]) => ({
          pairing: {
            link: login.link,
            qr: `data:image/svg+xml,${encodeURIComponent(uqr.renderSVG(login.link, { ecc: 'M', border: 2, pixelSize: 8 }))}`,
            expiresAt: login.expiresAt,
            warnings: [...login.warnings],
          },
          now,
        })),
      ),
    ),
  )

export class MintPairing extends Command.Service<MintPairing>()('pair-phone/MintPairing', {
  args: {},
  success: PairPhoneMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client => () =>
        mintPairing(client).pipe(
          Effect.map(minted => PairPhoneMessage.Minted(minted)),
          Effect.catch(error => Effect.succeed(PairPhoneMessage.Failed({ message: describeError(error) }))),
        ),
    ),
  )
}

const styles = {
  // The dock draws a panel edge to edge: the panel keeps its own margin.
  card: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 1.5,
    alignSelf: 'flex-start',
    width: '100%',
    maxWidth: '320px',
    boxSizing: 'border-box',
    padding: 2,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
  }),
  // A QR code reads dark on light in either theme: the image carries its own white quiet zone.
  qr: css.class({ display: 'block', width: '192px', height: '192px', borderRadius: 'md', imageRendering: 'pixelated' }),
  link: css.class({
    maxWidth: '100%',
    fontFamily: 'mono',
    fontSize: 'xs',
    color: 'fg-muted',
    overflowWrap: 'anywhere',
    textAlign: 'center',
    userSelect: 'all',
  }),
  note: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs', textAlign: 'center' }),
  warnings: css.class({ margin: 0, paddingLeft: 2, color: 'warning-ink', fontSize: 'xs' }),
}

const PairPhoneModel = Schema.Struct({
  pairing: Schema.NullOr(Pairing),
  now: Schema.Int,
  busy: Schema.Boolean,
  error: Schema.String,
})

type PairPhoneModel = typeof PairPhoneModel.Type

const PairPhoneDef = Html.component({ name: 'PairPhone', model: PairPhoneModel, message: PairPhoneMessage, events: IslandEvents })

export const minutesLeft = (expiresAt: number, now: number) => Math.max(0, Math.ceil((expiresAt - now) / 60_000))

const pairingView = PairPhoneDef.fragment((h, model: PairPhoneModel, pairing: typeof Pairing.Type) =>
  h.div
    .class(styles.card)
    .attr('id', 'pair-phone-code')
    .children(
      h.img.class(styles.qr).attr('src', pairing.qr).attr('alt', 'QR code that signs a phone in to this maocode').attr('data-pair-phone', 'qr'),
      h.p.class(styles.note).children(`Scan it once with the phone's camera. It expires in ${minutesLeft(pairing.expiresAt, model.now)} min.`),
      h.code.class(styles.link).attr('data-pair-phone', 'link').children(pairing.link),
      pairing.warnings.length === 0
        ? []
        : h.ul
            .class(styles.warnings)
            .attr('role', 'status')
            .children(...pairing.warnings.map(warning => h.li.children(warning))),
      Button(h, { props: { type: 'button', disabled: model.busy }, onPress: PairPhoneMessage.ClickedShow() })
        .attr('data-pair-phone', 'again')
        .class(buttonClasses.secondarySm)
        .children('New code'),
    ),
)

export const PairPhoneNoDeps = PairPhoneDef.make({
  init: $ => $.set({ pairing: null, now: 0, busy: false, error: '' }),
  update: {
    ClickedShow: $ => $.evolve({ busy: true, error: '' }).run(MintPairing.make()),
    Minted: ($, { pairing, now }) => $.evolve({ pairing, now, busy: false }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  view: (h, model) =>
    h.div.children(
      h.section
        .attr('id', 'pair-phone-panel')
        .attr('aria-busy', String(model.busy))
        .attr('data-panel-page', '')
        .class(panelClasses.pageLane)
        .children(
          PanelParts.header(h, { title: 'Pair a phone', subtitle: 'Open this installation on a phone with a one-time code.' }),
          model.error === '' ? [] : PanelParts.error(h, { message: model.error, id: 'pair-phone-error' }),
          model.pairing === null
            ? h.div.children(
                Button(h, { props: { type: 'button', disabled: model.busy }, onPress: PairPhoneMessage.ClickedShow() })
                  .attr('data-pair-phone', 'show')
                  .class(buttonClasses.primarySm)
                  .children(model.busy ? 'Making a code…' : 'Show a pairing code'),
              )
            : pairingView(h, model, model.pairing),
          model.pairing === null
            ? h.p.class(panelClasses.note).children('The phone must reach this server: on the same network, or through its public URL.')
            : [],
        ),
    ),
})

/** Pair a phone on Effect UI: its one write goes through the page's connection. */
export const PairPhone = PairPhoneNoDeps.pipe(Component.provide([MintPairing.layer]))

export default { component: PairPhone, events: IslandEvents } satisfies IslandModule
