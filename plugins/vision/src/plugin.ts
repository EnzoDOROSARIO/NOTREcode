import { artifactsGet, artifactsPut } from '@notrecode/artifacts/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { type ModelRequest, modelsInvoke, modelsList, modelsRecommend, type UserAttachment } from '@notrecode/models/contracts'
import { Effect, Stream } from 'effect'
import type { VisionConfig } from './config.ts'
import { operations, type VisionAnswer, VisionImageUnreadable, visionLook, VisionUnavailable } from './contracts.ts'
import { exposures } from './exposures.ts'
import { normalizedQuestion, promptVersion, visionPrompt, visionSystem } from './prompt.ts'

const defaultMaxOutputTokens = 1_500
const defaultCacheEntries = 256
/** What every vision provider accepts as one encoded image (Bedrock's 5 MB is the strictest). */
const maxImageChars = 5 * 1024 * 1024
const readable: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/** The tool name the agent loop gives `vision.look` (`toolNameOf`: dots become underscores). */
const lookTool = visionLook.id.replaceAll('.', '_')

/** An artifact address (`artifact:` URI, `sha256:` id or a short prefix) rather than a file path. */
const artifactAddressOf = (image: string): string | undefined => {
  if (image.startsWith('artifact:')) return image.slice('artifact:'.length)
  if (image.startsWith('sha256:')) return image
  return /^[0-9a-f]{8,64}$/.test(image) ? `sha256:${image}` : undefined
}

const unreadable = (image: string, error: { readonly _tag: string; readonly hint: string; readonly message: string }) =>
  new VisionImageUnreadable({ image, message: error.message === '' ? `${image} could not be read (${error._tag})` : error.message, hint: error.hint })

/** The image's bytes from the artifact store; a path is stored first, which applies the store's path rules to the caller. */
const loadImage = Effect.fn('vision image load')(function* (kernel: KernelShape, image: string) {
  const address =
    artifactAddressOf(image) ??
    (yield* kernel
      .invoke(artifactsPut, { path: image })
      .pipe(Effect.catchTag(['ArtifactRejected', 'ArtifactStorageFailure'], error => Effect.fail(unreadable(image, error))))).id
  const found = yield* kernel.invoke(artifactsGet, { id: address, include: 'base64' }).pipe(
    Effect.catchTag('ArtifactIdInvalid', error =>
      Effect.fail(new VisionImageUnreadable({ image, message: `${image} names no single artifact (${error.reason})`, hint: error.hint })),
    ),
    Effect.catchTag(['ArtifactNotFound', 'ArtifactStorageFailure'], error => Effect.fail(unreadable(image, error))),
  )
  if (!readable.has(found.artifact.mediaType) || found.base64 === null)
    return yield* new VisionImageUnreadable({
      image,
      message: `${found.artifact.name ?? found.artifact.id} is ${found.artifact.mediaType}, not an image a model reads`,
      hint: 'Pass a PNG, JPEG, GIF or WebP image; read other files with artifacts.get or fs.read.',
    })
  if (found.base64.length > maxImageChars)
    return yield* new VisionImageUnreadable({
      image,
      message: `${found.artifact.name ?? found.artifact.id} is too large for a vision model (${Math.round(found.base64.length / 1024 / 1024)} MB encoded, 5 MB at most)`,
      hint: 'Store a smaller copy (a crop or a lower resolution) and look at that.',
    })

  return { artifact: found.artifact, base64: found.base64 }
})

/** The image as a file part; its name, when it has one, tells the describer what it looks at. */
const attachmentOf = (image: { readonly artifact: { readonly mediaType: string; readonly name: string | null }; readonly base64: string }): UserAttachment => {
  const file = { _tag: 'File', mediaType: image.artifact.mediaType, data: image.base64 } as const
  if (image.artifact.name === null) return file
  return { ...file, name: image.artifact.name }
}

/**
 * Vision for blind models (owner 2026-12-07): `vision.look` runs a model that reads images for one that does not, and the
 * agent loop offers its tool only to an agent whose model cannot see: a model with vision never has it in its request.
 */
export const visionPlugin = (config: VisionConfig = {}) =>
  definePlugin({
    id: 'vision',
    version: '0.1.0',
    operations,
    setup: Effect.sync(() => {
      const cacheEntries = config.cacheEntries ?? defaultCacheEntries
      const answers = new Map<string, Omit<VisionAnswer, 'cached' | 'costMicros'>>()

      const remember = (key: string, answer: Omit<VisionAnswer, 'cached' | 'costMicros'>) => {
        if (cacheEntries === 0) return
        answers.delete(key)
        answers.set(key, answer)
        for (const oldest of answers.keys()) {
          if (answers.size <= cacheEntries) break
          answers.delete(oldest)
        }
      }

      const modelFor = (kernel: KernelShape, requested: string | undefined) =>
        Effect.gen(function* () {
          if (requested !== undefined) return requested
          if (config.model !== undefined) return config.model
          const recommendation = yield* kernel.invoke(modelsRecommend, { vision: true })
          if (recommendation.recommended === null)
            return yield* new VisionUnavailable({
              message: 'no model that reads images is available on this installation',
              hint: `Add an account for a model with vision (\`notre accounts add\`; \`notre models list\` marks them), or set vision.model. ${recommendation.reason}`,
            })

          return recommendation.recommended
        })

      const look = (input: typeof visionLook.input.Type) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const image = yield* loadImage(kernel, input.image)
          const model = yield* modelFor(kernel, input.model)
          const key = [image.artifact.id, model, promptVersion, normalizedQuestion(input.question)].join('\u0000')
          const known = answers.get(key)
          if (known !== undefined) {
            remember(key, known)
            return { ...known, cached: true, costMicros: 0 } satisfies VisionAnswer
          }
          const parts = yield* kernel
            .stream(modelsInvoke, {
              model,
              system: visionSystem,
              messages: [
                {
                  role: 'user',
                  content: visionPrompt(input.question),
                  attachments: [attachmentOf(image)],
                },
              ],
              maxOutputTokens: config.maxOutputTokens ?? defaultMaxOutputTokens,
              reasoningEffort: config.reasoningEffort ?? 'low',
              purpose: 'other',
            })
            .pipe(Stream.runCollect)
          const text = parts
            .flatMap(part => (part._tag === 'TextDelta' ? [part.delta] : []))
            .join('')
            .trim()
          const finish = parts.find(part => part._tag === 'Finish')
          if (text === '' || finish === undefined)
            return yield* new VisionUnavailable({
              message: `${model} answered nothing about ${image.artifact.name ?? image.artifact.id}`,
              hint: 'Retry once; if it happens again, set vision.model to another model with vision.',
            })

          const answer = { text, model: finish.model, image: { id: image.artifact.id, mediaType: image.artifact.mediaType } }
          remember(key, answer)
          return { ...answer, cached: false, costMicros: finish.costMicros } satisfies VisionAnswer
        }).pipe(Effect.withSpan('vision look'))

      /** A model that reads images never sees the tool: it would describe what it already sees, and pay twice. */
      const offerToBlind = (request: ModelRequest) =>
        Effect.gen(function* () {
          const tools = request.tools ?? []
          if (!tools.some(tool => tool.name === lookTool)) return request
          const kernel = yield* Kernel
          const listed = yield* kernel.invoke(modelsList, {}).pipe(Effect.orElseSucceed(() => []))

          const sees = listed.find(model => model.id === request.model)?.vision === true
          return sees ? { ...request, tools: tools.filter(tool => tool.name !== lookTool) } : request
        })

      return [
        contribute(visionLook).impl({ name: 'model', strength: 'default', run: look }),
        // Only where the models plugin is loaded: with it off, the generation still boots and vision.look refuses alone.
        whenLoaded(
          contribute(modelsInvoke).around({
            name: 'look-for-blind-models',
            band: 'policy',
            match: { participant: 'agent' },
            wrap: next => request => Stream.unwrap(Effect.map(offerToBlind(request), next)),
          }),
        ),
        whenLoaded(exposures),
      ]
    }),
  })
