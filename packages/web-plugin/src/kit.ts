import { UiSchema, type View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { Schema, type Scope } from 'effect'
import type { KernelClient } from './client.ts'
import type { IslandParams } from './island.ts'

/**
 * The component kit as data (golden rule 16): each shared component declares what it is, its props, a usage snippet and
 * its live examples in a `<component>.kit.ts` beside it, and a package lists its entries in one `./kit-entries` export.
 * The UI kit panel and `ui-kit.catalog` read every package that exports one, so a plugin adds its components by
 * exporting its own `./kit-entries`; nothing in the viewer names a component.
 *
 * Borrowed from Ladle's stories (one example per state, its source beside it, the actions it fires logged) and shadcn's
 * docs (a preview with its code, a usage block, a props table), without a Storybook build: an example is a function of
 * the page's own `h`, drawn by the running app with its own stylesheet.
 */

/** What a demo component emits for each thing done in it; the viewer logs each one (Ladle's Actions), so a press proves the wiring. */
export const KitAction = UiSchema.TaggedEnum({ Acted: { label: Schema.String } })
export type KitAction = typeof KitAction.Type

/** What an example may use: what an island may (the page's connection, its params), and the Scope a mount runs in. */
export type KitRequirements = KernelClient | IslandParams | Scope.Scope

/** The states an example shows, as the viewer's filter chips name them. */
const kitStates = ['default', 'size', 'variant', 'disabled', 'error', 'loading', 'empty', 'selected', 'open', 'long'] as const
type KitState = (typeof kitStates)[number]

/** One live example: a variant or a state, the snippet that draws it, and the view itself. */
export interface KitExample {
  /** Unique in its entry: `primary`, `disabled`. */
  readonly id: string
  readonly label: string
  readonly states: ReadonlyArray<KitState>
  /** What Copy puts on the clipboard: the call that draws this example. */
  readonly code: string
  /** The example drawn with the viewer's own `h`; `act` is the message a control sends, logged by its words. */
  readonly render: <M>(h: Html.H<M>, act: (label: string) => M) => View.Content<M, KitRequirements>
}

/** One row of an entry's props table. */
interface KitProp {
  readonly name: string
  readonly type: string
  readonly default?: string
  readonly description: string
}

export interface KitEntry {
  /** Unique across the kit: `button`, `count-badge`. */
  readonly id: string
  readonly title: string
  /** The sidebar section: `Actions`, `Forms`, `Overlays`, `Feedback`, `Display`, `Layout`. */
  readonly group: string
  /** The import a view writes to use it. */
  readonly source: string
  /**
   * What this entry stands for, so the kit's coverage check knows a shared component has an example: a package export
   * (`@notrecode/web-plugin/count-badge`) or one export of a package (`@effect/ui-kit#Button`).
   */
  readonly covers: ReadonlyArray<string>
  readonly description: string
  readonly keywords?: ReadonlyArray<string>
  readonly props?: ReadonlyArray<KitProp>
  readonly usage: string
  readonly examples: ReadonlyArray<KitExample>
}

/** The few arrangements examples need, so an example draws only its component and these. */
export const kitLayout = {
  row: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }),
  column: css.class({ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1 }),
  stack: css.class({ display: 'flex', flexDirection: 'column', gap: 1, width: '100%', minWidth: 0 }),
  grid: css.class({ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(112px, 1fr))', gap: 1, width: '100%' }),
  cell: css.class({ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, fontSize: '2xs', color: 'fg-muted' }),
  cut: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
}
