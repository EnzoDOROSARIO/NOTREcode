import { artifactsGet, artifactsPut, artifactsReveal } from '@notrecode/artifacts/contracts'
import { fsReadImage } from '@notrecode/tools-core/contracts'
import { attachmentReads, type AttachmentReads } from '@notrecode/web-plugin/attachment-reads'
import { Effect } from 'effect'

/**
 * The page half of `@notrecode/web-plugin/attachment-reads`: the artifacts and file-tool contracts the attachment cluster
 * calls, named once at boot. The panel moves into `plugins/threads`, and `artifacts → threads` (and `tools-core` through
 * `inbox`) is a workspace edge, so the panel may not name these modules itself; the page is an app and may.
 */
const views: AttachmentReads = {
  get: (client, input) => client.invoke(artifactsGet, input),
  put: (client, input, options) => client.invoke(artifactsPut, input, options),
  reveal: (client, id) => Effect.asVoid(client.invoke(artifactsReveal, { id })),
  readImage: (client, input) => client.invoke(fsReadImage, input),
}

/** Writes the page's views for every view that reads them; called once by the shell at boot (`page-registry.ts`). */
export const provideAttachmentReads = (): void => {
  attachmentReads.provide(views)
}
