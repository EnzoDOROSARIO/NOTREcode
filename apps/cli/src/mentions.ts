import type { AttachmentInput, MessagePart } from '@maocode/threads/contracts'
import { Effect, FileSystem, Option, Path } from 'effect'
import { Base64 } from 'effect/encoding'

/** Larger text files are named, not inlined: the agent can read them with its own tools. */
const maxInlineBytes = 256 * 1024
/** Images and other binary files travel as attachments up to the artifact store's default limit. */
const maxAttachBytes = 20 * 1024 * 1024

const mentionPattern = /(?:^|\s)@([^\s@]+)/gu

/** Extensions sent as files (stored as artifacts) rather than inlined as text. */
const binaryExtensions = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf'])

const isBinaryName = (name: string) => binaryExtensions.has(name.slice(name.lastIndexOf('.') + 1).toLowerCase())

export interface ExpandedPrompt {
  readonly parts: ReadonlyArray<MessagePart>
  /** Files stored as artifacts (images, PDFs), sent with the message as `attachments`. */
  readonly attachments: ReadonlyArray<AttachmentInput>
  /** Files whose content was attached, relative as written. */
  readonly attached: ReadonlyArray<string>
  /** Mentions that name a file too large to attach. */
  readonly skipped: ReadonlyArray<string>
}

type Found =
  | { readonly _tag: 'NotAFile'; readonly name: string }
  | { readonly _tag: 'TooLarge'; readonly name: string }
  | { readonly _tag: 'Text'; readonly name: string; readonly content: string }
  | { readonly _tag: 'File'; readonly name: string; readonly attachment: AttachmentInput }

/**
 * One file as the CLI sends it: base64 read here, so it works against a remote server too. Text files under 256 KiB
 * are inlined as text (no artifact store needed); images and PDFs, and `--attach` of anything, are attachments.
 */
const readFile = (options: { readonly name: string; readonly project: string; readonly forceAttachment: boolean }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const name = options.name
    const file = path.resolve(options.project, name)
    const info = yield* fs.stat(file).pipe(Effect.option)
    if (Option.isNone(info) || info.value.type !== 'File') return { _tag: 'NotAFile', name } satisfies Found
    const size = Number(info.value.size)
    if (options.forceAttachment || isBinaryName(name)) {
      if (size > maxAttachBytes) return { _tag: 'TooLarge', name } satisfies Found
      const bytes = yield* fs.readFile(file).pipe(Effect.option)
      if (Option.isNone(bytes)) return { _tag: 'NotAFile', name } satisfies Found
      return { _tag: 'File', name, attachment: { base64: Base64.encode(bytes.value), name: path.basename(file) } } satisfies Found
    }
    if (size > maxInlineBytes) return { _tag: 'TooLarge', name } satisfies Found
    const content = yield* fs.readFileString(file).pipe(Effect.option)
    return Option.isNone(content) ? ({ _tag: 'NotAFile', name } satisfies Found) : ({ _tag: 'Text', name, content: content.value } satisfies Found)
  })

/**
 * `@path` mentions (pi style) and `--attach` files. A mentioned text file is inlined as a text part after the prompt,
 * so the turn sees it without a tool call; a mentioned image or PDF, and every `--attach` file, is sent as an
 * attachment the artifact store keeps and vision models see. Anything else (an email, a missing path) stays text.
 */
export const expandMentions = (options: { readonly text: string; readonly project: string; readonly attach?: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const names = [...new Set([...options.text.matchAll(mentionPattern)].flatMap(match => (match[1] === undefined ? [] : [match[1]])))]
    const forced = new Set(options.attach ?? [])
    const mentioned = yield* Effect.forEach(names, name => readFile({ name, project: options.project, forceAttachment: false }), { concurrency: 8 })
    const explicit = yield* Effect.forEach([...forced], name => readFile({ name, project: options.project, forceAttachment: true }), { concurrency: 8 })
    const missing = explicit.flatMap(entry => (entry._tag === 'NotAFile' ? [entry.name] : []))
    const found: ReadonlyArray<Found> = [...mentioned, ...explicit]
    const inlined = found.flatMap(entry => (entry._tag === 'Text' ? [entry] : []))
    const files = found.flatMap(entry => (entry._tag === 'File' ? [entry] : []))
    const parts: ReadonlyArray<MessagePart> = [
      ...(options.text.trim() === '' && files.length > 0 ? [] : [{ _tag: 'Text' as const, text: options.text }]),
      ...inlined.map((entry): MessagePart => ({ _tag: 'Text', text: `<file path="${entry.name}">\n${entry.content}\n</file>` })),
    ]
    return {
      parts,
      attachments: files.map(entry => entry.attachment),
      attached: [...inlined, ...files].map(entry => entry.name),
      skipped: found.flatMap(entry => (entry._tag === 'TooLarge' ? [entry.name] : [])),
      missing,
    }
  })
