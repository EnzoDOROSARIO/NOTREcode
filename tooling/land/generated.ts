import { generatedPaths } from '../regen/generated.ts'

/** Only these exact files can change as a result of `regen`. */
export const isRegeneratedPath = (file: string): boolean => generatedPaths.includes(file)

// Evidence is generated with separate commands, not by `regen`. Preserve the existing conflict policy for it.
const recordedPaths = ['docs/start/quick-start.transcript.txt', 'apps/cli/artifacts/render-parity', 'apps/tui/test/__screens__']

export const isGeneratedPath = (file: string): boolean => isRegeneratedPath(file) || recordedPaths.some(root => file === root || file.startsWith(`${root}/`))
