/**
 * The Prompts panel as data, in the shape `ui.contributions` lists. Plain data with a local interface rather than a value
 * typed by `@maocode/docklayout/contracts`, the same way `plugins/drop` does it: the kernel's `contributeEach` selects
 * `ui.contributions` by id, so a kernel without the layout plugin keeps this entry instead of closing a dependency cycle
 * through the layout package.
 *
 * `multiple: true`: two Prompts panels are two independent views (their own search box, their own open prompt, their own
 * half-typed Save), which is what a second panel of one kind means (writing plugins, rule 7).
 */
export interface PromptsPanelKind {
  readonly _tag: 'PanelKind'
  readonly plugin: string
  readonly id: string
  readonly title: string
  readonly icon?: string
  /** `true`: two panels of this kind are useful side by side, and each keeps its own view. */
  readonly multiple?: boolean
  readonly source: { readonly _tag: 'Island'; readonly module: string }
}

/** The prompt library panel: its own `./ui/prompts` export, loaded when a panel first draws it. */
export const promptsPanel = {
  _tag: 'PanelKind',
  plugin: 'prompt-stash',
  id: 'prompts',
  title: 'Prompts',
  // A name from the page's own outline set (`apps/web/src/web/icons.ts`); an unknown one draws no glyph.
  icon: 'plan',
  multiple: true,
  source: { _tag: 'Island', module: '@maocode/prompt-stash/ui/prompts' },
} satisfies PromptsPanelKind
