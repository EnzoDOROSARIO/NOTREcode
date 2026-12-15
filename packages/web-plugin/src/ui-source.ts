/**
 * Element → Effect UI component → `file:line`, from the attributes the web app's dev server stamps on every element
 * builder (`packages/web-plugin/src/vite-ui-source.ts`). Effect UI keeps its instance ↔ DOM link internal (no public
 * `instanceAt(element)`, plans/work/visual-editing.md Open 2), so the stamp is written at the definition site instead,
 * the way React's `_debugSource`, LocatorJS and Vue's inspector do it. A production page carries no stamp and answers
 * only the `data-part` it names.
 */

/** `<repository path>:<line>` of the builder that made the element. */
const sourceAttribute = 'data-notre-source'
/** The `Html.component({ name })` defined around that builder. */
const componentAttribute = 'data-notre-component'
const maxComponents = 8

interface UiSourceOf {
  source?: { readonly file: string; readonly line: number }
  /** Innermost first, each name once in a row: `['Composer', 'Shell']`. */
  readonly components: ReadonlyArray<string>
  /** The nearest `data-part` name, the app's own name for the region. */
  part?: string
}

const parsedSource = (value: string | null): UiSourceOf['source'] => {
  const found = value === null ? null : /^(?<file>[^:\s]+):(?<line>\d+)$/u.exec(value)
  if (found?.groups === undefined) return undefined
  return { file: found.groups.file ?? '', line: Number(found.groups.line) }
}

const of = (element: Element): UiSourceOf => {
  const components: Array<string> = []
  for (let at: Element | null = element.closest(`[${componentAttribute}]`); at !== null && components.length < maxComponents; at = at.parentElement) {
    const name = at.getAttribute(componentAttribute)
    if (name !== null && components.at(-1) !== name) components.push(name)
  }
  const source = parsedSource(element.closest(`[${sourceAttribute}]`)?.getAttribute(sourceAttribute) ?? null)
  const part = element.closest('[data-part]')?.getAttribute('data-part') ?? undefined
  const found: UiSourceOf = { components }
  if (source !== undefined) found.source = source
  if (part !== undefined) found.part = part
  return found
}

export const UiSource = { sourceAttribute, componentAttribute, of } as const
