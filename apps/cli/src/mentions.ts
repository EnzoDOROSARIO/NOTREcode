import type { MessagePart } from '@maocode/threads/contracts'
import { Effect, FileSystem, Option, Path } from 'effect'

/** Larger files are named, not inlined: the agent can read them with its own tools. */
const maxInlineBytes = 256 * 1024

const mentionPattern = /(?:^|\s)@([^\s@]+)/gu

export interface ExpandedPrompt {
  readonly parts: ReadonlyArray<MessagePart>
  /** Files whose content was attached, relative as written. */
  readonly attached: ReadonlyArray<string>
  /** Mentions that name a file too large to inline. */
  readonly skipped: ReadonlyArray<string>
}

/**
 * `@path` mentions (pi style): each one that names an existing file under the project attaches its content as a text
 * part after the prompt, so the turn sees it without a tool call. Anything else (an email, a missing path) stays text.
 */
export const expandMentions = (options: { readonly text: string; readonly project: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const names = [...new Set([...options.text.matchAll(mentionPattern)].flatMap(match => (match[1] === undefined ? [] : [match[1]])))]
    const found = yield* Effect.forEach(
      names,
      name =>
        Effect.gen(function* () {
          const file = path.resolve(options.project, name)
          const info = yield* fs.stat(file).pipe(Effect.option)
          if (Option.isNone(info) || info.value.type !== 'File') return { name, _tag: 'NotAFile' as const }
          if (Number(info.value.size) > maxInlineBytes) return { name, _tag: 'TooLarge' as const }
          const content = yield* fs.readFileString(file).pipe(Effect.option)
          return Option.isNone(content) ? { name, _tag: 'NotAFile' as const } : { name, _tag: 'Attached' as const, content: content.value }
        }),
      { concurrency: 8 },
    )
    const attached = found.flatMap(entry => (entry._tag === 'Attached' ? [entry] : []))
    const skipped = found.flatMap(entry => (entry._tag === 'TooLarge' ? [entry.name] : []))
    const parts: ReadonlyArray<MessagePart> = [
      { _tag: 'Text', text: options.text },
      ...attached.map((entry): MessagePart => ({ _tag: 'Text', text: `<file path="${entry.name}">\n${entry.content}\n</file>` })),
    ]
    return { parts, attached: attached.map(entry => entry.name), skipped } satisfies ExpandedPrompt
  })
