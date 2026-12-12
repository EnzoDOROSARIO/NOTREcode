import type { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { Schema } from 'effect'

/**
 * The page's one QR code (owner round 40: "the QR code looks so bad"): square modules from an SVG mask, a whole number of
 * pixels each so no module blurs into its neighbour, and the four-module quiet zone a camera needs, as Chrome's page
 * share and WhatsApp's pairing draw it. Dark modules on a light plate in both schemes: a reader expects dark on light,
 * so in dark the plate is the page's ink and the modules its background. The encoder (`qr-encode.ts`, `uqr`) is a
 * separate module a view loads when it has a link to draw, so this one carries no encoder into a chunk.
 */
export const QrCode = Schema.Struct({
  /** The modules as a CSS `url()` of an SVG whose dark modules are filled, one viewBox unit each. */
  mask: Schema.String,
  /** Modules per side, quiet zone excluded. */
  modules: Schema.Int,
})

export type QrCode = typeof QrCode.Type

/** About 176 px of code at 4 px or more per module: a phone camera reads it from an arm's length. */
const targetSide = 176
const minimumModule = 4

/** Each module's whole-pixel size for a code of `modules` per side. */
export const qrModulePixels = (modules: number) => Math.max(minimumModule, Math.floor(targetSide / modules))

const qrClasses = {
  plate: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignSelf: 'center',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    _osDark: { backgroundColor: 'fg', color: 'bg' },
    _dark: { backgroundColor: 'fg', color: 'bg' },
    $raw: { padding: 'var(--qr-quiet)' },
  }),
  modules: css.class({
    display: 'block',
    width: 'var(--qr-side)',
    height: 'var(--qr-side)',
    backgroundColor: 'currentColor',
    maskImage: 'var(--qr-mask)',
    maskSize: '100% 100%',
    maskRepeat: 'no-repeat',
  }),
}

/** The code on its plate, named for a screen reader by `label`. */
export const qrView = <M>(h: Html.H<M>, input: { readonly code: QrCode; readonly label: string }) => {
  const module = qrModulePixels(input.code.modules)
  return h.span
    .attr('role', 'img')
    .attr('aria-label', input.label)
    .attr('data-qr-modules', String(input.code.modules))
    .class(qrClasses.plate)
    .style({ '--qr-quiet': `${module * 4}px`, '--qr-side': `${module * input.code.modules}px`, '--qr-mask': input.code.mask })
    .children(h.span.class(qrClasses.modules))
}
