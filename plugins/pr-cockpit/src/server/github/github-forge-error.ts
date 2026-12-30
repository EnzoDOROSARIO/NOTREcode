import type { ForgeHost } from '../../domain/forge-repository.ts'
import { ForgeRequestFailed } from '../../forge/forge.ts'

const GITHUB_REQUEST_FAILED_HINT = 'Check that the forge is reachable and your sign-in is still valid (run `gh auth status`), then refresh.'

export const gitHubRequestFailed = (fields: { readonly host: ForgeHost; readonly message: string; readonly unknown?: boolean }): ForgeRequestFailed =>
  ForgeRequestFailed.make({
    host: fields.host,
    message: fields.message,
    hint: GITHUB_REQUEST_FAILED_HINT,
    ...(fields.unknown === undefined ? {} : { unknown: fields.unknown }),
  })
