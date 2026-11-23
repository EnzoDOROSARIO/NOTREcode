import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { noteOperations } from './contracts.ts'
import { contractManifest } from './manifest.ts'

export const manifestPath = fileURLToPath(new URL('../contracts.manifest.json', import.meta.url))

export const renderManifest = (): string => `${JSON.stringify(contractManifest(noteOperations), null, 2)}\n`

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(manifestPath, renderManifest())
  console.log(`wrote ${manifestPath}`)
}
