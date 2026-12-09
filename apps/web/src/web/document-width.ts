import { Option, Schema } from 'effect'

/** `web.documentWidth` as it arrives from the config: kinds to values the Schema has not narrowed yet. */
const DocumentWidthsSetting = Schema.Record(Schema.String, Schema.Unknown)

/**
 * How wide a panel page may be, and what it starts at. A page's own default (`panelClasses.page` 1200, `pageLane` 880,
 * the Settings section page 880) is its class's; this owns the bounds a person can drag to and the setting's shape
 * (`web.documentWidth`: panel kind → pixels). The page's handle (`views/column-handle-component.ts`) draws the width and
 * follows the setting itself, so the shell carries no map of widths.
 */
export class DocumentWidth {
  /** The setting the handle follows and Settings lists under Layout. */
  static readonly key = 'web.documentWidth'
  /** The narrowest and widest a page can be dragged, and how far an arrow key moves it. */
  static readonly min = 480
  static readonly max = 1600
  static readonly step = 32

  /** A page's width, inside the bounds a person can still read and a page is still worth. */
  static clamp(width: number): number {
    return Math.round(Math.min(DocumentWidth.max, Math.max(DocumentWidth.min, width)))
  }

  /** `web.documentWidth` for one panel kind, clamped; `null` when the setting names none (the page's class default holds). */
  static settingOf(value: Schema.Json | undefined, kind: string): number | null {
    if (value === undefined) return null
    const decoded = Schema.decodeUnknownOption(DocumentWidthsSetting)(value)
    if (Option.isNone(decoded)) return null
    const width = decoded.value[kind]
    return typeof width === 'number' && Number.isFinite(width) ? DocumentWidth.clamp(width) : null
  }

  /**
   * The width a panel page draws: the panel's own (the address bar kept a drag), else the setting for its kind, else its
   * own default — `null` until the page is measured, where the class's default holds.
   */
  static effective(options: { readonly setting: number | null; readonly override: number | null; readonly fallback: number | null }): number | null {
    const chosen = options.override ?? options.setting
    return chosen === null ? options.fallback : DocumentWidth.clamp(chosen)
  }
}
