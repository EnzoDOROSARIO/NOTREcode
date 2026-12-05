import { Schema } from 'effect'

const web = 'apps/web/src/bundle-size.ts'
const sdk = 'packages/sdk/test/browser-bundle-size.test.ts'
const dock = 'packages/docklayout/test/bundle-size.ts'
export const budgetFiles = [web, sdk, dock, 'tooling/knip/caps.json', 'tooling/lint-ratchet/caps.json', 'verification/features/caps.json']

const caps = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))))

type Budgets = Readonly<Record<string, number>>

const readBudgets = (file: string, source: string) => {
  if (file.endsWith('.json')) return caps(source)
  const text = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu, '')
  const match =
    file === web
      ? /^\s*export const webBudgets\s*=\s*\{\s*entryGzipBytes:\s*([\d_]+),\s*initialGzipBytes:\s*([\d_]+),?\s*\}\s+as const\s*$/mu.exec(text)
      : file === dock
        ? // A landing range can include declarations from before the body budget was removed.
          /^\s*export const layoutBudgets\s*=\s*\{\s*eagerGzipBytes:\s*([\d_]+)(?:,\s*bodyGzipBytes:\s*([\d_]+))?,?\s*\}\s+as const\s*$/mu.exec(text)
        : /^\s*const budgetGzipBytes\s*=\s*([\d_]+)\s*$/mu.exec(text)
  const first = Number(match?.[1]?.replaceAll('_', ''))
  const second = Number(match?.[2]?.replaceAll('_', ''))
  if (!Number.isSafeInteger(first) || ((file === web || match?.[2] !== undefined) && !Number.isSafeInteger(second))) {
    throw new Error(`Cannot read budget literals in ${file}; update the ratchet alongside any declaration format change.`)
  }
  if (file === web) return { entryGzipBytes: first, initialGzipBytes: second }
  if (file === dock && match?.[2] !== undefined) return { eagerGzipBytes: first, bodyGzipBytes: second }
  if (file === dock) return { eagerGzipBytes: first }
  return { budgetGzipBytes: first }
}

export const increasesOf = (input: { readonly file: string; readonly before: string; readonly after: string }): ReadonlyArray<string> => {
  const before: Budgets = readBudgets(input.file, input.before)
  const after: Budgets = readBudgets(input.file, input.after)
  return Object.entries(after).flatMap(([key, value]) => {
    const previous = Object.hasOwn(before, key) ? (before[key] ?? 0) : 0
    return value > previous ? [`${input.file}: ${key} ${previous} → ${value}`] : []
  })
}

const sha = /^[0-9a-f]{40}$/u

/**
 * The commit the budget history starts from. A pull request names its base, a push names the commit before it, and a
 * `workflow_dispatch` or a schedule names neither: an empty value is the parent of `tip`, which is the same previous
 * commit a push would have named. It never answers "nothing to compare", so a run cannot pass silently.
 */
export const resolveBase = (input: { readonly base: string | undefined; readonly tip: string; readonly parentOfTip: string | undefined }): string => {
  if (input.base !== undefined && sha.test(input.base)) return input.base
  if (input.parentOfTip === undefined || !sha.test(input.parentOfTip))
    throw new Error(`No previous commit to compare ${input.tip} against: the checkout has no parent commit, and the event named no base.`)
  return input.parentOfTip
}
