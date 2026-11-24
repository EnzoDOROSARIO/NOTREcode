import { encode, renderUnicodeCompact } from 'uqr'

/**
 * QR codes through `uqr` (MIT, zero dependencies): adopted rather than written, since a correct encoder (Reed-Solomon,
 * masking, version selection) is several hundred lines that would need their own decoder to prove.
 */
const options = { ecc: 'M', border: 2 } as const

/** The link as Unicode half blocks: two modules per character row, readable by a phone camera off a terminal. */
export const terminalQr = (text: string): string => renderUnicodeCompact(text, options)

/** The module matrix (`true` = dark), with the quiet zone. */
export const qrModules = (text: string): ReadonlyArray<ReadonlyArray<boolean>> => encode(text, options).data
