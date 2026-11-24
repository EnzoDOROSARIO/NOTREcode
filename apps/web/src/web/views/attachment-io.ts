import { defineOperation } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { File } from 'foldkit'
import { KernelClient } from '../kernel-client.ts'
import { maxBytes } from './attachments.ts'

/**
 * Loaded on first use (picking, dropping or pasting a file, or a thumbnail to draw), so the entry chunk carries neither
 * Foldkit's file reader nor this operation's schema.
 */

/** The page's view of `artifacts.get`: only what a thumbnail needs, not the plugin's contracts. */
const artifactsGet = defineOperation({
  id: 'artifacts.get',
  kind: 'query',
  description: 'Metadata and bytes of one stored artifact.',
  input: Schema.Struct({ id: Schema.String, include: Schema.Literal('base64') }),
  output: Schema.Struct({ artifact: Schema.Struct({ mediaType: Schema.String }), base64: Schema.NullOr(Schema.String) }),
})

export const pickFiles = File.selectMultiple([])

/** Reads files into pending attachments; files over the limit are reported by name instead. */
export const readFiles = (files: ReadonlyArray<File.File>) =>
  Effect.gen(function* () {
    const fitting = files.filter(file => File.size(file) <= maxBytes)
    const tooLarge = files.filter(file => File.size(file) > maxBytes).map(File.name)
    const items = yield* Effect.forEach(fitting, file =>
      Effect.map(File.readAsDataUrl(file), dataUrl => ({
        name: File.name(file) === '' ? 'pasted' : File.name(file),
        mediaType: File.mimeType(file) === '' ? 'application/octet-stream' : File.mimeType(file),
        size: File.size(file),
        dataUrl,
      })),
    )
    return { items, tooLarge }
  })

/** One thumbnail as a data URL, through the same operation agents and the CLI use. */
export const loadThumb = (uri: string) =>
  KernelClient.use(client => client.invoke(artifactsGet, { id: uri.slice('artifact:'.length), include: 'base64' })).pipe(
    Effect.map(found => (found.base64 === null ? '' : `data:${found.artifact.mediaType};base64,${found.base64}`)),
  )
