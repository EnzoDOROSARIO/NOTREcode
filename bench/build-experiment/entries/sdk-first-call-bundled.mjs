// `sdk-first-call.ts` against the shipped SDK bundle (`node packages/sdk/build.ts` first): `@maocode/sdk/bundled`.
import { connectLocal } from '../../../packages/sdk/dist/index.mjs'

const maocode = connectLocal({ project: null })
const listed = await maocode.threads.list({})
const firstCallMs = performance.now()
await maocode.close()
console.log(JSON.stringify({ firstCallMs, threads: listed.threads.length }))
