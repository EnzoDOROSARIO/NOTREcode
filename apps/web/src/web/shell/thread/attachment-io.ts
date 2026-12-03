import { HtmlFiles } from '@effect/ui/html'
import { artifactsGet } from '@maocode/artifacts/contracts'
import { fsReadImage } from '@maocode/tools-core/contracts'
import { Effect } from 'effect'
import { KernelClient } from '../../kernel-client.ts'
import { maxBytes } from '../../views/attachments.ts'

/**
 * Loaded on first use (reading a picked, dropped or pasted file, or a thumbnail to draw), so the shell's chunk carries
 * neither the file reader nor this operation's schema. Picking itself is `HtmlFiles.pick`, a Command of the thread view.
 */

/** Reads files into pending attachments; files over the limit are reported by name instead. */
export const readFiles = (files: ReadonlyArray<globalThis.File>) =>
  Effect.gen(function* () {
    const fitting = files.filter(file => file.size <= maxBytes)
    const tooLarge = files.filter(file => file.size > maxBytes).map(file => file.name)
    const items = yield* Effect.forEach(fitting, file =>
      Effect.map(HtmlFiles.readAsDataUrl(file), dataUrl => ({
        name: file.name === '' ? 'pasted' : file.name,
        mediaType: file.type === '' ? 'application/octet-stream' : file.type,
        size: file.size,
        dataUrl,
      })),
    )
    return { items, tooLarge }
  })

/**
 * One image as a data URL, through the same operations agents and the CLI use: an `artifact:` uri (a sent attachment's
 * thumbnail, or one a message names) through `artifacts.get`, a path a message names through `fs.readImage` in the
 * thread's workspace, which refuses one outside it.
 */
export const loadImage = Effect.fn('image load')(function* (client: KernelClient['Service'], input: { readonly uri: string; readonly threadId: string }) {
  if (input.uri.startsWith('artifact:')) {
    const found = yield* client.invoke(artifactsGet, { id: input.uri.slice('artifact:'.length), include: 'base64' })
    return found.base64 === null ? '' : `data:${found.artifact.mediaType};base64,${found.base64}`
  }
  const image = yield* client.invoke(fsReadImage, input.threadId === '' ? { path: input.uri } : { path: input.uri, thread: input.threadId })
  return `data:${image.mediaType};base64,${image.base64}`
})
