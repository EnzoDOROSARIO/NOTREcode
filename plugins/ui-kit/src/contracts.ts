import { defineOperation } from '@notrecode/kernel/operation'
import { Schema } from 'effect'

/**
 * The component kit and the design tokens as data: what the UI kit panel lists and what an agent reads to pick the
 * component, variant or token a view should use. The live examples stay in the browser; this is everything else.
 */

const KitExampleInfo = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  states: Schema.Array(Schema.String),
  /** The snippet that draws it, as Copy puts it on the clipboard. */
  code: Schema.String,
})

const KitPropInfo = Schema.Struct({
  name: Schema.String,
  type: Schema.String,
  default: Schema.optionalKey(Schema.String),
  description: Schema.String,
})

export const KitComponent = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  group: Schema.String,
  /** The import a view writes. */
  source: Schema.String,
  /** The package export whose `./kit-entries` declared it. */
  declaredBy: Schema.String,
  covers: Schema.Array(Schema.String),
  description: Schema.String,
  keywords: Schema.Array(Schema.String),
  props: Schema.Array(KitPropInfo),
  usage: Schema.String,
  examples: Schema.Array(KitExampleInfo),
})
export type KitComponent = typeof KitComponent.Type

/** One token's value in one theme and scheme. */
const TokenPaint = Schema.Struct({ theme: Schema.String, light: Schema.String, dark: Schema.String })

export const KitToken = Schema.Struct({
  name: Schema.String,
  /** The custom property a plugin's own CSS reads: `--notre-radius-md`. */
  variable: Schema.String,
  /** The value it paints by default (light, default theme). */
  value: Schema.String,
  /** Per theme and scheme, for the tokens that follow them (semantic colors, elevation); empty for the others. */
  paints: Schema.Array(TokenPaint),
})
export type KitToken = typeof KitToken.Type

export const KitTokenGroup = Schema.Struct({
  /** The preset's group: `semantic`, `radii`, `spacing`, `fontSizes`, `shadows`… */
  id: Schema.String,
  title: Schema.String,
  tokens: Schema.Array(KitToken),
})
export type KitTokenGroup = typeof KitTokenGroup.Type

/** A `./kit-entries` module that failed to load: the kit lists the rest and says which one is missing. */
const KitSourceFailure = Schema.Struct({ source: Schema.String, message: Schema.String })

export const KitCatalog = Schema.Struct({
  components: Schema.Array(KitComponent),
  tokens: Schema.Array(KitTokenGroup),
  /** The themes the tokens are painted in, the default first. */
  themes: Schema.Array(Schema.String),
  failures: Schema.Array(KitSourceFailure),
})
export type KitCatalog = typeof KitCatalog.Type

export const kitCatalog = defineOperation({
  id: 'kit.catalog',
  kind: 'query',
  exposure: ['default'],
  description:
    "The UI component kit and the design tokens: every shared component's group, import, props, usage snippet and examples (the variants and states it shows), and every token (semantic colors per theme and scheme, radii, spacing, type scale, shadows) with its `--notre-*` variable. `query` keeps the components and tokens whose words hold every word typed. Read-only.",
  input: Schema.Struct({
    query: Schema.optionalKey(
      Schema.String.annotate({ description: 'Words a component (title, group, import, keywords, description) or a token (name, variable, value) must hold.' }),
    ),
  }),
  output: KitCatalog,
})

export const kitOperations = [kitCatalog] as const
