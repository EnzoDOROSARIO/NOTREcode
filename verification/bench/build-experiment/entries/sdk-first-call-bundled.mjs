// `sdk-first-call.ts` against the shipped SDK bundle (`node packages/sdk/build.ts` first): `@notrecode/sdk/bundled`.
import { connectLocal } from '../../../../packages/sdk/dist/index.mjs'

const notrecode = connectLocal({ project: null })
const listed = await notrecode.threads.list({})
const firstCallMs = performance.now()
await notrecode.close()
console.log(JSON.stringify({ firstCallMs, threads: listed.threads.length }))
