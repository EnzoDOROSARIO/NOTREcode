import type { KitEntry } from './kit.ts'
import { qrView } from './qr.ts'
import { encodeQr } from './qr-encode.ts'

const pairing = encodeQr('https://notrecode.local:7340/pair?code=K3F9-7QX2')

export const qrKit: KitEntry = {
  id: 'qr',
  title: 'QR code',
  group: 'Display',
  source: "import { qrView } from '@notrecode/web-plugin/qr'; import { encodeQr } from '@notrecode/web-plugin/qr-encode'",
  covers: ['@notrecode/web-plugin/qr', '@notrecode/web-plugin/qr-encode'],
  description:
    "The page's one QR code: square modules a whole number of pixels each, the four-module quiet zone a camera needs, dark modules on a light plate in both schemes. The encoder is its own module, loaded where a link is encoded.",
  keywords: ['pairing', 'invite', 'phone', 'scan', 'link'],
  props: [
    { name: 'code', type: 'QrCode', description: 'What encodeQr(text) returns.' },
    { name: 'label', type: 'string', description: 'What a screen reader says the code is.' },
  ],
  usage: "qrView(h, { code: encodeQr(link), label: 'Pairing code for this server' })",
  examples: [
    {
      id: 'pairing',
      label: 'A pairing link',
      states: ['default'],
      code: "qrView(h, { code: encodeQr('https://notrecode.local:7340/pair?code=K3F9-7QX2'), label: 'Pairing code for this server' })",
      render: h => qrView(h, { code: pairing, label: 'Pairing code for this server' }),
    },
  ],
}
