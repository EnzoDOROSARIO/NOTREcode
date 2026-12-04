import { contribute, type InvokeError, type Kernel } from '@maocode/kernel'
import { type ModelMessage, type ModelRequest, modelsInvoke, type UserAttachment } from '@maocode/models/contracts'
import { Effect, Result, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { type Artifact, artifactIdOf, type ArtifactIdInvalid, type ArtifactNotFound, type ArtifactStorageFailure } from './contracts.ts'
import { isTextual } from './sniff.ts'

/** `ArtifactIdInvalid` is unreachable here (an attachment carries the full artifact id) but part of what `artifacts.get` fails with. */
type Get = (
  id: string,
) => Effect.Effect<
  { readonly artifact: Artifact; readonly base64: string | null },
  ArtifactNotFound | ArtifactIdInvalid | ArtifactStorageFailure | InvokeError,
  Kernel
>

/** Images Anthropic, the strictest of the vision providers, reads in one request (OpenAI reads 500, Gemini 3000). */
const providerImageCap = 100

/** What a model can be sent as a file part (vision models); the models plugin describes them to others. */
const viewable: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf'])

const ArtifactLike = Schema.Struct({ uri: Schema.String, mediaType: Schema.String, name: Schema.optionalKey(Schema.NullOr(Schema.String)) })
const isArtifactLike = Schema.is(ArtifactLike)

/** Artifact references a tool result carries (`artifacts.put` returns one; `artifacts.get` nests it), up to three levels deep. */
const artifactsIn = (value: Schema.Json, depth = 0): ReadonlyArray<typeof ArtifactLike.Type> => {
  if (depth > 3 || value === null || typeof value !== 'object') return []
  if (Array.isArray(value)) return value.flatMap(item => artifactsIn(item, depth + 1))
  if (isArtifactLike(value) && artifactIdOf(value.uri) !== undefined) return [value]
  return Object.values(value).flatMap(item => artifactsIn(item, depth + 1))
}

const sizeLabel = (size: number) => (size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${Math.round(size / 1024)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`)

/**
 * Resolves `artifact:` references in a model request just before the provider sees it: images and PDFs become file
 * parts (every image of the newest message that has any, up to the provider cap, and at least the most recent
 * `maxImagesPerRequest` overall), text is inlined up to `maxInlineTextChars`, anything else and missing
 * artifacts become a one-line description with what to do. Images a tool result points at (a screenshot the agent
 * stored) are attached in a user turn right after that result, so the model sees what its tool produced.
 */
export const modelsAttachments = (options: { readonly get: Get; readonly maxInlineTextChars: number; readonly maxImagesPerRequest: number }) => {
  const resolveRequest = (request: ModelRequest) =>
    Effect.gen(function* () {
      const withToolImages = attachToolArtifacts(request.messages)
      const refs = withToolImages.flatMap(message =>
        message.role === 'user'
          ? (message.attachments ?? []).filter(attachment => attachment._tag === 'Ref' && artifactIdOf(attachment.uri) !== undefined)
          : [],
      )
      if (refs.length === 0) return withToolImages === request.messages ? request : { ...request, messages: withToolImages }
      const uris = [...new Set(refs.flatMap(ref => (ref._tag === 'Ref' ? [ref.uri] : [])))]
      const results = yield* Effect.forEach(
        uris,
        uri =>
          options.get(artifactIdOf(uri) ?? '').pipe(
            Effect.map((found): { readonly artifact: Artifact; readonly base64: string | null } | string => ({
              artifact: found.artifact,
              base64: found.base64,
            })),
            Effect.catch(error => Effect.succeed(error._tag === 'ArtifactNotFound' ? 'it was removed or pruned' : 'it could not be read')),
          ),
        { concurrency: 4 },
      )
      const loaded = new Map(uris.map((uri, index) => [uri, results[index]] as const))
      // Images are what the store holds, not what a reference claims to be; the newest of them win the budget.
      const images = withToolImages.flatMap((message, messageIndex) =>
        message.role === 'user' && message.attachments !== undefined
          ? message.attachments.flatMap((attachment, attachmentIndex) => {
              if (attachment._tag !== 'Ref' || artifactIdOf(attachment.uri) === undefined) return []
              const found = loaded.get(attachment.uri)
              if (found === undefined || typeof found === 'string') return []
              return viewable.has(found.artifact.mediaType) && found.base64 !== null
                ? [{ key: `${messageIndex}:${attachmentIndex}`, messageIndex, uri: attachment.uri }]
                : []
            })
          : [],
      )
      // Every distinct image of the newest message that has any is what the person just sent: it always fits the budget.
      const newest = images.at(-1)?.messageIndex
      const newestCount = new Set(images.filter(image => image.messageIndex === newest).map(image => image.uri)).size
      const budget = options.maxImagesPerRequest === 0 ? 0 : Math.min(providerImageCap, Math.max(options.maxImagesPerRequest, newestCount))
      const sent = images.slice(Math.max(0, images.length - budget))
      const sendable = new Set(sent.map(image => image.key))
      const sentUris = new Set(sent.map(image => image.uri))
      const messages = withToolImages.map((message, messageIndex): ModelMessage => {
        if (message.role !== 'user' || message.attachments === undefined) return message
        const kept: Array<UserAttachment> = []
        const notes: Array<string> = []
        for (const [attachmentIndex, attachment] of message.attachments.entries()) {
          if (attachment._tag !== 'Ref' || artifactIdOf(attachment.uri) === undefined) {
            kept.push(attachment)
            continue
          }
          const label = attachment.name ?? attachment.uri
          const found = loaded.get(attachment.uri)
          if (found === undefined || typeof found === 'string') {
            notes.push(`[attachment ${label} (${attachment.mediaType}) unavailable: ${found ?? 'it could not be read'}; ask the user to attach it again]`)
            continue
          }
          const artifact = found.artifact
          if (viewable.has(artifact.mediaType)) {
            if (!sendable.has(`${messageIndex}:${attachmentIndex}`) || found.base64 === null) {
              notes.push(
                messageIndex === newest && budget > 0 && !sentUris.has(attachment.uri)
                  ? `[image ${label} (${sizeLabel(artifact.size)}) not sent with this request: a model reads at most ${providerImageCap} images per request; call artifacts.get ${artifact.id} to view it]`
                  : `[earlier image ${label} (${sizeLabel(artifact.size)}) omitted to bound the prompt; artifacts.get ${artifact.id} shows it again]`,
              )
              continue
            }
            kept.push({ _tag: 'File', mediaType: artifact.mediaType, data: found.base64, ...(artifact.name === null ? {} : { name: artifact.name }) })
            continue
          }
          if (isTextual(artifact.mediaType) && found.base64 !== null) {
            const bytes = Base64.decode(found.base64)
            const text = Result.isSuccess(bytes) ? new TextDecoder().decode(bytes.success) : ''
            const clipped =
              text.length > options.maxInlineTextChars
                ? `${text.slice(0, options.maxInlineTextChars)}\n[…${text.length - options.maxInlineTextChars} characters omitted]`
                : text
            notes.push(`<file name="${artifact.name ?? artifact.id}" type="${artifact.mediaType}">\n${clipped}\n</file>`)
            continue
          }
          notes.push(
            `[attachment ${label} (${artifact.mediaType}, ${sizeLabel(artifact.size)}) cannot be sent to a model; ask for a text, image or PDF version, or read it with a tool]`,
          )
        }
        const content = notes.length === 0 ? message.content : `${message.content}\n\n${notes.join('\n\n')}`
        return kept.length === 0 ? { role: 'user', content } : { role: 'user', content, attachments: kept }
      })
      return { ...request, messages }
    }).pipe(Effect.withSpan('artifacts resolve', { attributes: { model: request.model } }))

  return [contribute(modelsInvoke).prepare({ name: 'resolve-attachments', map: resolveRequest })]
}

/** After each tool message whose results point at viewable artifacts, a user turn carrying them as references. */
const attachToolArtifacts = (messages: ReadonlyArray<ModelMessage>): ReadonlyArray<ModelMessage> => {
  if (!messages.some(message => message.role === 'tool')) return messages
  const out: Array<ModelMessage> = []
  let changed = false
  let pending: { readonly content: string; readonly attachments: ReadonlyArray<UserAttachment> } | undefined
  for (const message of messages) {
    if (pending !== undefined) {
      // Merged into the following user turn, so two user turns never follow each other.
      if (message.role === 'user')
        out.push({ role: 'user', content: `${pending.content}\n\n${message.content}`, attachments: [...pending.attachments, ...(message.attachments ?? [])] })
      else out.push({ role: 'user', content: pending.content, attachments: pending.attachments }, message)
      pending = undefined
      if (message.role === 'user') continue
    } else out.push(message)
    if (message.role !== 'tool') continue
    const found = message.content.flatMap(result => artifactsIn(result.result).map(artifact => ({ tool: result.name, artifact })))
    const refs = found.filter(item => viewable.has(item.artifact.mediaType))
    if (refs.length === 0) continue
    changed = true
    const attachments: Array<UserAttachment> = refs.map(item => ({
      _tag: 'Ref',
      uri: item.artifact.uri,
      mediaType: item.artifact.mediaType,
      ...(item.artifact.name === undefined || item.artifact.name === null ? {} : { name: item.artifact.name }),
    }))
    pending = { content: `Files produced by ${[...new Set(refs.map(item => item.tool))].join(', ')}:`, attachments }
  }
  if (pending !== undefined) out.push({ role: 'user', content: pending.content, attachments: pending.attachments })
  return changed ? out : messages
}
