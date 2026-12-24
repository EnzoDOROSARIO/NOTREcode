import { Catalog, type ComponentName } from '../lang/catalog.ts'
import { contentRenderers } from './components/content.ts'
import { dataRenderers } from './components/data.ts'
import { inputRenderers } from './components/input.ts'
import { layoutRenderers } from './components/layout.ts'
import type { Renderer } from './render-types.ts'

/** The drawing of every component the catalog (`lang/catalog.ts`) names. */
const renderers = { ...layoutRenderers, ...contentRenderers, ...dataRenderers, ...inputRenderers } satisfies {
  readonly [Name in ComponentName]: Renderer
}

/** The drawing a program's name resolves to, or `null` outside the catalog: such a name draws nothing. */
export const rendererOf = (name: string): Renderer | null => {
  const canonical = Catalog.canonicalName(name)
  return canonical === null ? null : renderers[canonical]
}
