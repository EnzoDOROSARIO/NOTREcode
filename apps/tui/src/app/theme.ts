import { Colors, type Style } from '../render/style.ts'

/** Named styles the views draw with. Colors are RGB; the renderer maps them to the terminal's depth (or drops them). */
export interface Theme {
  readonly text: Style
  readonly muted: Style
  readonly faint: Style
  readonly heading: Style
  readonly accent: Style
  readonly user: Style
  readonly agent: Style
  readonly selected: Style
  readonly focusBorder: Style
  readonly border: Style
  readonly inlineCode: Style
  readonly codeBlock: Style
  readonly codeLabel: Style
  readonly ok: Style
  readonly warn: Style
  readonly error: Style
  readonly card: Style
  readonly statusBar: Style
  readonly statusKey: Style
  readonly overlay: Style
  readonly badge: Style
}

const palette = {
  fg: Colors.rgb('#d4d4d8'),
  muted: Colors.rgb('#a1a1aa'),
  faint: Colors.rgb('#71717a'),
  accent: Colors.rgb('#60a5fa'),
  violet: Colors.rgb('#c4b5fd'),
  green: Colors.rgb('#4ade80'),
  amber: Colors.rgb('#fbbf24'),
  red: Colors.rgb('#f87171'),
  surface: Colors.rgb('#27272a'),
  raised: Colors.rgb('#3f3f46'),
  code: Colors.rgb('#1f2937'),
  bar: Colors.rgb('#18181b'),
}

export const darkTheme: Theme = {
  text: { fg: palette.fg },
  muted: { fg: palette.muted },
  faint: { fg: palette.faint },
  heading: { fg: palette.fg, bold: true },
  accent: { fg: palette.accent },
  user: { fg: palette.accent, bold: true },
  agent: { fg: palette.violet, bold: true },
  selected: { fg: palette.fg, bg: palette.raised, bold: true },
  focusBorder: { fg: palette.accent },
  border: { fg: palette.faint },
  inlineCode: { fg: palette.amber },
  codeBlock: { fg: palette.fg, bg: palette.code },
  codeLabel: { fg: palette.muted, bg: palette.code, italic: true },
  ok: { fg: palette.green },
  warn: { fg: palette.amber, bold: true },
  error: { fg: palette.red, bold: true },
  card: { fg: palette.fg, bg: palette.surface },
  statusBar: { fg: palette.muted, bg: palette.bar },
  statusKey: { fg: palette.fg, bg: palette.bar, bold: true },
  overlay: { fg: palette.fg, bg: palette.surface },
  badge: { fg: palette.bar, bg: palette.amber, bold: true },
}

/**
 * The theme without colors (`--color none`, `NO_COLOR`): selection and emphasis use inverse and bold, which every
 * terminal renders, so nothing depends on color to be readable.
 */
export const monoTheme: Theme = {
  text: {},
  muted: {},
  faint: { dim: true },
  heading: { bold: true },
  accent: { bold: true },
  user: { bold: true },
  agent: { bold: true },
  selected: { inverse: true },
  focusBorder: { bold: true },
  border: {},
  inlineCode: { bold: true },
  codeBlock: {},
  codeLabel: { italic: true },
  ok: {},
  warn: { bold: true },
  error: { bold: true },
  card: {},
  statusBar: { inverse: true },
  statusKey: { inverse: true, bold: true },
  overlay: {},
  badge: { inverse: true, bold: true },
}
