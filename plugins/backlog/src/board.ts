import type { Column, ColumnCategory, Item, Link, LinkRelation, LinkType, Priority } from './contracts.ts'

const priorityRank: Readonly<Record<Priority, number>> = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 }

/** Highest priority first, then most recently updated. */
const byPriority = (left: Item, right: Item) => priorityRank[left.priority] - priorityRank[right.priority] || right.updatedAt - left.updatedAt

const makeBoard = (columns: ReadonlyArray<Column>) => {
  const categoryOf = (status: string): ColumnCategory | undefined => columns.find(column => column.id === status)?.category
  /** The first column of a category; the settings Schema guarantees todo, doing, review and done exist. */
  const columnFor = (category: ColumnCategory): string => columns.find(column => column.category === category)?.id ?? columns[0]?.id ?? category
  const isClosed = (item: Item) => {
    const category = categoryOf(item.status)
    return category === 'done' || category === 'dropped'
  }

  /** Open, unclaimed, and every `depends-on` item done (GC1 "a bead with an open blocker is invisible"). */
  const isReady = (item: Item, all: ReadonlyMap<string, Item>, now: number) => {
    if (isClosed(item) || categoryOf(item.status) === 'review' || categoryOf(item.status) === 'doing') return false
    if (item.claim !== null && item.claim.until > now) return false
    return item.links.every(link => {
      if (link.type !== 'item' || link.relation !== 'depends-on') return true
      const blocker = all.get(link.target)
      return blocker === undefined || categoryOf(blocker.status) === 'done'
    })
  }

  return { columns, categoryOf, columnFor, isClosed, isReady }
}
export type BoardShape = ReturnType<typeof makeBoard>

const hasLink = (item: Item, type: LinkType, target: string) => item.links.some(link => link.type === type && link.target === target)

const withLink = (item: Item, link: { readonly type: LinkType; readonly target: string; readonly relation: LinkRelation; readonly at: number }): Item =>
  hasLink(item, link.type, link.target) ? item : { ...item, links: [...item.links, link satisfies Link] }

const withoutLink = (item: Item, type: LinkType, target: string): Item => ({
  ...item,
  links: item.links.filter(link => !(link.type === type && link.target === target)),
})

/** `{{name}}` placeholders; unknown names render empty so a template typo never leaks braces into a prompt. */
const renderTemplate = (template: string, values: Readonly<Record<string, string>>) =>
  template.replace(/\{\{\s*([a-z]+)\s*\}\}/gu, (_whole, name: string) => values[name] ?? '').trim()

/** WORKFLOW.md (Symphony SY1): optional `---` front matter, then the prompt template. The front matter is not read yet. */
const workflowPrompt = (text: string): string => {
  if (!text.startsWith('---')) return text.trim()
  const end = text.indexOf('\n---', 3)
  return end === -1 ? text.trim() : text.slice(text.indexOf('\n', end + 1) + 1).trim()
}

export class BoardRules {
  static readonly byPriority = byPriority
  static readonly make = makeBoard
  static readonly hasLink = hasLink
  static readonly withLink = withLink
  static readonly withoutLink = withoutLink
  static readonly renderTemplate = renderTemplate
  static readonly workflowPrompt = workflowPrompt
}
