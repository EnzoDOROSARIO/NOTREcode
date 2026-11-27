import { Effect, FileSystem, Option, Path } from 'effect'
import { makeIgnoreCheck } from './gitignore.ts'

/**
 * Mechanical checks on the files every agent reads first: AGENTS.md, PRINCIPLES.md, each plan under `plans/` and each
 * file under `.agents/skills/`. The skills index must match `.agents/skills/`, and every relative link (path and
 * `#anchor`) must still resolve after a plan is renamed or retired by `complete-plan` or a skill is adopted without some
 * of its files. Adapted from the dshfiles AGENTS.md "Skills" section (same author, MIT); the checks are new.
 */

/** A relative link in Markdown prose. `path` is `''` for an in-page `#anchor` link. */
export interface RelativeLink {
  readonly path: string
  readonly anchor: string | undefined
}

export interface DeadLink {
  /** Repository-relative, `/`-separated. */
  readonly file: string
  /** The target as written, `#anchor` included. */
  readonly target: string
  /** `ignored-file`: the target exists here but is gitignored, so it is machine-local and absent in a clean checkout. */
  readonly reason: 'missing-file' | 'missing-anchor' | 'ignored-file'
}

export interface LinkCheck {
  readonly files: number
  readonly links: number
  readonly dead: ReadonlyArray<DeadLink>
}

const fenceOpen = /^ {0,3}(`{3,}|~{3,})/
const fenceOnly = /^ {0,3}(`{3,}|~{3,})\s*$/
const htmlComment = /<!--[\s\S]*?-->/g
const inlineCode = /`[^`\n]*`/g
// `[text](target "title")`, `[text](<target with spaces>)`, `![image](…)` (matched then skipped).
const markdownLink = /(!?)\[[^\]\n]*\]\(\s*(<[^>\n]*>|[^)\s]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?\s*\)/g
const scheme = /^[a-z][a-z0-9+.-]*:/i
const slugDropped = /[^\p{L}\p{N}\p{M} _-]/gu

/** Markdown prose: fenced code blocks, HTML comments and inline code spans removed, so a documented example is not a link. */
const prose = (text: string): string => {
  const kept: Array<string> = []
  let fence: { readonly char: string; readonly length: number } | undefined
  for (const line of text.split('\n')) {
    if (fence !== undefined) {
      const closing = fenceOnly.exec(line)?.[1]
      if (closing !== undefined && closing[0] === fence.char && closing.length >= fence.length) fence = undefined
      continue
    }
    const opening = fenceOpen.exec(line)?.[1]
    if (opening !== undefined) {
      fence = { char: opening[0] ?? '`', length: opening.length }
      continue
    }
    kept.push(line)
  }
  return kept.join('\n').replace(htmlComment, '').replace(inlineCode, '')
}

const decode = (value: string): string => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** GitHub's heading slug: formatting characters dropped, spaces become `-` (not collapsed), duplicates get `-1`, `-2`… */
export class AgentsMd {
  /**
   * Skill names listed under `## Skills`: the backticked names that open each list item (`1. \`a\`, \`b\` — …`). Prose
   * paragraphs in the section (shared skills from `~/.agents/skills`) are not part of the index.
   */
  static skillIndex(text: string): ReadonlyArray<string> {
    const section = /^## Skills\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)?.[1] ?? ''
    const names: Array<string> = []
    for (const line of section.split('\n')) {
      const lead = /^\s*(?:\d+\.|-)\s+((?:`[a-z0-9-]+`(?:,\s*)?)+)/.exec(line)?.[1]
      if (lead === undefined) continue
      for (const match of lead.matchAll(/`([a-z0-9-]+)`/g)) if (match[1] !== undefined) names.push(match[1])
    }
    return names
  }

  /** Relative links outside code: URLs, protocol-relative links and image links are skipped, in-page anchors are kept. */
  static links(text: string): ReadonlyArray<RelativeLink> {
    const links: Array<RelativeLink> = []
    for (const match of prose(text).matchAll(markdownLink)) {
      if (match[1] === '!') continue
      const raw = (match[2] ?? '').replace(/^<|>$/g, '')
      if (raw === '' || raw.startsWith('//') || scheme.test(raw)) continue
      const hash = raw.indexOf('#')
      const anchor = hash === -1 ? undefined : raw.slice(hash + 1)
      links.push({ path: decode(hash === -1 ? raw : raw.slice(0, hash)), anchor: anchor === undefined || anchor === '' ? undefined : decode(anchor) })
    }
    return links
  }

  /** The anchors a reader can reach in a Markdown file: heading slugs, then explicit `id="…"` / `<a name="…">` targets. */
  static anchors(text: string): ReadonlyArray<string> {
    const seen = new Map<string, number>()
    const ids: Array<string> = []
    const add = (base: string) => {
      const count = seen.get(base) ?? 0
      seen.set(base, count + 1)
      ids.push(count === 0 ? base : `${base}-${count}`)
    }
    let fence: { readonly char: string; readonly length: number } | undefined
    for (const line of text.split('\n')) {
      if (fence !== undefined) {
        const closing = fenceOnly.exec(line)?.[1]
        if (closing !== undefined && closing[0] === fence.char && closing.length >= fence.length) fence = undefined
        continue
      }
      const opening = fenceOpen.exec(line)?.[1]
      if (opening !== undefined) {
        fence = { char: opening[0] ?? '`', length: opening.length }
        continue
      }
      const heading = /^ {0,3}#{1,6}\s+(.*?)\s*$/.exec(line)?.[1]
      if (heading !== undefined) {
        add(
          heading
            .replace(/`([^`]*)`/g, '$1')
            .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
            .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
            .replace(/<[^>]*>/g, '')
            .replace(/(^|\s)_([^_]+)_(?=\s|$)/g, '$1$2')
            .replace(/[*~]/g, '')
            .toLowerCase()
            .trim()
            .replace(slugDropped, '')
            .replace(/ /g, '-'),
        )
        continue
      }
      for (const explicit of line.matchAll(/\b(?:id|name)=["']([^"']+)["']/g))
        if (explicit[1] !== undefined && !ids.includes(explicit[1].toLowerCase())) ids.push(explicit[1].toLowerCase())
    }
    return ids
  }

  /**
   * A working plan kept as a snapshot under `plans/work/`, given its path relative to `plans`: either the dated revision
   * (`work/<name>.vYYYY-MM-DD.md`) or the plain `work/<name>.md` that revision replaced. A snapshot preserves the prose
   * its live plan kept current, machine-local references included, so the live link check leaves its links alone; it is
   * still indexed once, and an entry outside `work/`, with another date shape or nested deeper, is a live document.
   */
  static archivedWorkingPlan(entry: string): boolean {
    return /^work\/[a-z][\w-]*(?:\.v\d{4}-\d{2}-\d{2})?\.md$/.test(entry)
  }
}

/**
 * Resolves every relative link of `files` (repository-relative) against `root`: the path must exist and, when it has an
 * `#anchor`, the target Markdown file must define it. An unreadable target is a missing file, never an exception: the
 * check reports, it does not stop at the first problem.
 */
export const checkLinks = Effect.fn('agents-md check links')(function* (input: { readonly root: string; readonly files: ReadonlyArray<string> }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const anchorsOf = new Map<string, ReadonlyArray<string>>()
  const ignored = yield* makeIgnoreCheck({ root: input.root })
  const dead: Array<DeadLink> = []
  let links = 0
  for (const file of input.files) {
    const text = yield* fs.readFileString(path.join(input.root, file))
    for (const link of AgentsMd.links(text)) {
      links++
      const target = link.path === '' ? file : path.normalize(path.join(path.dirname(file), link.path))
      const absolute = path.join(input.root, target)
      const info = yield* fs.stat(absolute).pipe(Effect.option)
      const asWritten = link.anchor === undefined ? link.path : `${link.path}#${link.anchor}`
      if (Option.isNone(info)) {
        dead.push({ file, target: asWritten, reason: 'missing-file' })
        continue
      }
      if (yield* ignored({ path: target, directory: info.value.type === 'Directory' })) {
        dead.push({ file, target: asWritten, reason: 'ignored-file' })
        continue
      }
      if (link.anchor === undefined || info.value.type === 'Directory' || !target.endsWith('.md')) continue
      let anchors = anchorsOf.get(absolute)
      if (anchors === undefined) {
        anchors = AgentsMd.anchors(yield* fs.readFileString(absolute))
        anchorsOf.set(absolute, anchors)
      }
      if (!anchors.includes(link.anchor.toLowerCase())) dead.push({ file, target: asWritten, reason: 'missing-anchor' })
    }
  }
  return { files: input.files.length, links, dead }
})
