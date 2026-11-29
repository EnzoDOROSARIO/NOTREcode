#!/usr/bin/env node
/* oxlint-disable no-restricted-imports -- measurement tool reading a profile file */
// Summarises a V8 .cpuprofile: self time by chunk (package), by function, and special buckets (GC, program, idle).
// Usage: node profile-summary.mjs <file.cpuprofile> [topN]
import { readFileSync } from 'node:fs'

const [file, topArg] = process.argv.slice(2)
const top = Number(topArg ?? 25)
const profile = JSON.parse(readFileSync(file, 'utf8'))
const byId = new Map(profile.nodes.map(node => [node.id, node]))
const selfMs = new Map()
for (let index = 0; index < profile.samples.length; index++) {
  const id = profile.samples[index]
  selfMs.set(id, (selfMs.get(id) ?? 0) + (profile.timeDeltas[index] ?? 0) / 1000)
}
const total = [...selfMs.values()].reduce((a, b) => a + b, 0)
const chunkOf = url => {
  if (url === '') return '(native)'
  const name = url.split('/').at(-1)
  return name.replace(/-[\w-]{8}\.mjs$/u, '').replace(/\.mjs$/u, '')
}
const add = (map, key, value) => map.set(key, (map.get(key) ?? 0) + value)
const chunks = new Map()
const functions = new Map()
const special = new Map()
// Top-level module bodies show up as an anonymous function at line 0 of their chunk: evaluation cost.
let moduleEval = 0
for (const [id, ms] of selfMs) {
  const node = byId.get(id)
  const frame = node.callFrame
  if (frame.functionName.startsWith('(')) {
    add(special, frame.functionName, ms)
    continue
  }
  add(chunks, chunkOf(frame.url), ms)
  add(functions, `${frame.functionName || '(anonymous)'} ${chunkOf(frame.url)}:${frame.lineNumber}`, ms)
}
// Inclusive time of module top-level bodies (line 0, anonymous): an upper bound on evaluation.
const parents = new Map()
for (const node of profile.nodes) for (const child of node.children ?? []) parents.set(child, node.id)
for (const [id, ms] of selfMs) {
  let cursor = id
  while (cursor !== undefined) {
    const frame = byId.get(cursor).callFrame
    if (frame.functionName === '' && frame.lineNumber === 0 && frame.url.endsWith('.mjs')) {
      moduleEval += ms
      break
    }
    cursor = parents.get(cursor)
  }
}
const print = (title, map) => {
  console.log(`\n## ${title}`)
  for (const [key, ms] of [...map].sort((a, b) => b[1] - a[1]).slice(0, top))
    console.log(`${ms.toFixed(1).padStart(8)} ms  ${((ms / total) * 100).toFixed(1).padStart(5)}%  ${key}`)
}
// Timeline: classify each sample as loader (resolve/read/compile), eval (under a module top-level body), gc, or runtime.
const loaderUrls = /(?:^node:internal\/modules|loader|module_job|module_map|resolve|get_format|translators|utils|realm)$/u
const classify = id => {
  let cursor = id
  let leaf = true
  while (cursor !== undefined) {
    const frame = byId.get(cursor).callFrame
    if (leaf && frame.functionName === '(garbage collector)') return 'gc'
    if (leaf && frame.functionName.startsWith('(')) return 'other'
    if (frame.functionName === '' && frame.lineNumber === 0 && frame.url.endsWith('.mjs')) return 'eval'
    if (frame.functionName === 'compileSourceTextModule' || loaderUrls.test(chunkOf(frame.url))) return 'loader'
    leaf = false
    cursor = parents.get(cursor)
  }
  return 'runtime'
}
const bucketMs = Number(process.env.BUCKET_MS ?? 50)
const timeline = new Map()
const totals = new Map()
let clock = 0
for (let index = 0; index < profile.samples.length; index++) {
  clock += (profile.timeDeltas[index] ?? 0) / 1000
  const kind = classify(profile.samples[index])
  const delta = (profile.timeDeltas[index + 1] ?? 0) / 1000
  const bucket = Math.floor(clock / bucketMs)
  if (!timeline.has(bucket)) timeline.set(bucket, new Map())
  add(timeline.get(bucket), kind, delta)
  add(totals, kind, delta)
}
console.log(`totals: ${[...totals].map(([k, v]) => `${k}=${v.toFixed(0)}ms`).join(' ')}`)
for (const [bucket, kinds] of [...timeline].sort((a, b) => a[0] - b[0]))
  console.log(
    `${String(bucket * bucketMs).padStart(6)}ms ${[...kinds]
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k}=${v.toFixed(0)}`)
      .join(' ')}`,
  )

const spanMs = (profile.endTime - profile.startTime) / 1000
console.log(`profile span ${spanMs.toFixed(1)} ms, sampled ${total.toFixed(1)} ms, module top-level (inclusive) ${moduleEval.toFixed(1)} ms`)
print('special', special)
print('self time by chunk', chunks)
print('self time by function', functions)
