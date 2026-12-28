import { Schema } from 'effect'

/**
 * Why a copy of the live database ended without a verified file. `reason` is the name a caller matches, `detail` says
 * what was seen, `hint` is the one thing to do. None of these ever means the live database was changed: nothing here
 * writes to it.
 */
export class CopyFailed extends Schema.TaggedError<CopyFailed>()('CopyFailed', {
  reason: Schema.String,
  detail: Schema.String,
  hint: Schema.String,
}) {}

export const failed = (reason: string, detail: string, hint: string) => new CopyFailed({ reason, detail, hint })

/** Another folder, or a link, lies where the backup made its own. */
export const folderSwapped = (folder: string) =>
  failed(
    'folder-swapped',
    `${folder} is no longer the folder this backup made, so nothing in it was opened or removed`,
    'Look at what is at that place now, then move it away and start the backup again.',
  )
