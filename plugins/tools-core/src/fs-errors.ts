import type { PlatformError } from 'effect'
import { FsFailure } from './contracts.ts'

export const toFsFailure =
  (target: string) =>
  (error: PlatformError.PlatformError): FsFailure =>
    new FsFailure({ path: target, message: error.message, hint: 'Check the path and its permissions, then retry; fs.glob lists what exists.' })

export const isNotFound = (error: PlatformError.PlatformError): boolean => error.reason._tag === 'NotFound'
