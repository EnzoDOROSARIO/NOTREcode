/**
 * The one seeded defect of the J29 dogfood project: `titleOf` reads the key literally named `title` instead of the
 * caller's argument, so it answers with the fallback for every other title. This file is valid in this repository, where
 * `noPropertyAccessFromIndexSignature` is off; the disposable project the dogfood test writes turns that flag on, and a
 * real `tsrs --lsp` reports TS4111 on the `issues.title` access. `issues[title]` is the whole fix.
 */
export interface Issue {
  readonly title: string
  readonly state: 'open' | 'closed'
}

export const byTitle = (issues: ReadonlyArray<Issue>): Readonly<Record<string, Issue>> => Object.fromEntries(issues.map(issue => [issue.title, issue]))

export const titleOf = (issues: Readonly<Record<string, Issue>>, title: string): string => issues.title?.title ?? title
