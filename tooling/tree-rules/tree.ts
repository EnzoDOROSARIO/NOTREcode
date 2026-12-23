import { Effect, FileSystem, Path } from 'effect'
import { Tree } from '../composition/tree.ts'
import type { TreeRule } from './rule.ts'
import { appLiterals, commentBlocks, coreExposure, frameSources, operationIds, systemBoots } from './rules/composition.ts'
import { glyphs, maskNames } from './rules/glyphs.ts'
import { errorHints, handEdits } from './rules/hints.ts'
import { edges, imports } from './rules/imports.ts'
import { islandParams } from './rules/island-params.ts'
import { migrations } from './rules/migrations.ts'
import { notices } from './rules/notices.ts'
import { ownerNames } from './rules/owner-names.ts'
import { hoverRules, paneRecipes } from './rules/styles.ts'
import { urlState } from './rules/url-state.ts'
import { cssBindings, labels, nativeTitles } from './rules/web.ts'

const rules: ReadonlyArray<TreeRule> = [
  appLiterals,
  commentBlocks,
  coreExposure,
  frameSources,
  operationIds,
  systemBoots,
  errorHints,
  handEdits,
  edges,
  imports,
  islandParams,
  cssBindings,
  labels,
  nativeTitles,
  glyphs,
  maskNames,
  hoverRules,
  migrations,
  notices,
  ownerNames,
  paneRecipes,
  urlState,
]

/** The directories the workspace keeps sources in. */
const sourceRoots = ['apps', 'packages', 'plugins', 'packs', 'tooling', 'deploy', 'poc', 'docs', 'verification'] as const

/** The tree one run read: every rule's facts, by path. */
export interface TreeReading {
  /** Every file read, sorted. */
  readonly files: ReadonlyArray<string>
  /** The files that could not be read and the directories that could not be listed: no rule judged them, so `reach` refuses each one. */
  readonly unreadable: ReadonlyArray<string>
  /** The files one rule reads, sorted: a scan that read nothing would pass whatever the tree holds. */
  readonly readBy: (rule: Pick<TreeRule, 'reads'>) => ReadonlyArray<string>
  /** One rule's facts by path, in path order. */
  readonly factsOf: <Fact>(rule: TreeRule<Fact>) => ReadonlyMap<string, Fact>
}

/**
 * Reads the tree under `root` once and hands each file to every rule that reads it: one walk, one read and one parse per
 * file (`parse.ts`), where each guard used to do its own. Nothing is kept between runs or between test files: Vitest's
 * record of what a test read is what decides whether its verdict may be reused, and a remembered reading would hide it.
 */
const read = Effect.fn('tree rules read')(function* (root: string, only: ReadonlyArray<TreeRule> = rules) {
  const keep = (path: string) => only.some(rule => rule.reads(path))
  const unreadable: Array<string> = []
  const unlisted = (directory: string) => void unreadable.push(directory)
  const walked = yield* Effect.forEach(sourceRoots, directory => Tree.files({ root, directory, keep, unlisted }), { concurrency: 4 })
  const files = walked.flat().toSorted()
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const texts = yield* Effect.forEach(files, file => Effect.option(fs.readFileString(path.join(root, file))), { concurrency: 16 })
  const facts = new Map(only.map(rule => [rule.id, new Map<string, unknown>()]))
  for (const [index, name] of files.entries()) {
    const text = texts[index]
    if (text === undefined || text._tag === 'None') {
      unreadable.push(name)
      continue
    }
    const file = { path: name, text: text.value }
    for (const rule of only) {
      if (!rule.reads(file.path)) continue
      const fact = rule.scan(file)
      if (fact !== undefined) facts.get(rule.id)?.set(file.path, fact)
    }
  }

  const reading: TreeReading = {
    files,
    unreadable: unreadable.toSorted(),
    readBy: rule => files.filter(rule.reads),
    factsOf: <Fact>(rule: TreeRule<Fact>) => {
      const found = facts.get(rule.id)
      if (found === undefined) throw new Error(`the tree was read without the rule ${rule.id}`)
      // SAFETY: a map is filled only by the `scan` of the rule its id names, and ids are unique.
      return found as ReadonlyMap<string, Fact>
    },
  }
  return reading
})

/** The rules over the tree, and the one pass that reads it for all of them. */
export class TreeRules {
  static readonly all = rules
  static readonly read = read
}
