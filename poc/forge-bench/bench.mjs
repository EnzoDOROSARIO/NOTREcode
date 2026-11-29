#!/usr/bin/env node
/* oxlint-disable no-restricted-imports -- measurement tool: /proc, taskset and GNU time have no Effect equivalent */
// Paired, interleaved startup benchmark for forge variants. Linux only (reads /proc, uses taskset and GNU time).
// Usage: node bench.mjs <spec.json> <out.json>
// spec: { cpus, runs, warmup, cwd, env, variants: [{ name, command: [...], env }], workloads: [{ id, args, env, serve }] }
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [specPath, outPath] = process.argv.slice(2)
const spec = JSON.parse(readFileSync(specPath, 'utf8'))
const scratch = mkdtempSync(join(tmpdir(), 'forge-bench-'))
const timeFile = join(scratch, 'time.txt')

const pinned = command => (spec.cpus ? ['taskset', '-c', spec.cpus, ...command] : command)

const oneShot = (variant, workload) => {
  const command = pinned(['/usr/bin/time', '-f', '%M %U %S', '-o', timeFile, ...variant.command, ...workload.args])
  const env = { ...process.env, ...spec.env, ...variant.env, ...workload.env }
  const started = process.hrtime.bigint()
  const result = spawnSync(command[0], command.slice(1), { cwd: spec.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 })
  const wallMs = Number(process.hrtime.bigint() - started) / 1e6
  const [rssKb, user, sys] = readFileSync(timeFile, 'utf8').trim().split('\n').at(-1).split(' ').map(Number)
  if (result.status !== 0 && !workload.allowFailure) {
    throw new Error(`${variant.name} ${workload.id} exited ${result.status}: ${result.stderr.toString().slice(-800)}`)
  }
  return { wallMs, rssMiB: rssKb / 1024, cpuMs: (user + sys) * 1000 }
}

const readyPattern = /^https?:\/\//u
const procRss = pid => {
  const status = readFileSync(`/proc/${pid}/status`, 'utf8')
  const rss = Number(/VmRSS:\s+(\d+)/u.exec(status)?.[1] ?? NaN) / 1024
  const rollup = readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8')
  const pss = Number(/^Pss:\s+(\d+)/mu.exec(rollup)?.[1] ?? NaN) / 1024
  return { rss, pss }
}

const serve = (variant, workload) =>
  new Promise((resolve, reject) => {
    const command = pinned([...variant.command, ...workload.args])
    const env = { ...process.env, ...spec.env, ...variant.env, ...workload.env }
    const started = process.hrtime.bigint()
    const child = spawn(command[0], command.slice(1), { cwd: spec.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    // taskset execs the target, so the pid is the node process itself.
    let buffer = ''
    let stderr = ''
    let readyMs
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`${variant.name} serve not ready: ${stderr.slice(-800)}`))
    }, 120_000)
    child.stderr.on('data', chunk => (stderr += chunk))
    child.stdout.on('data', chunk => {
      buffer += chunk
      if (readyMs !== undefined) return
      if (!buffer.split('\n').some(line => readyPattern.test(line.trim()))) return
      readyMs = Number(process.hrtime.bigint() - started) / 1e6
      const atReady = procRss(child.pid)
      setTimeout(() => {
        const settled = procRss(child.pid)
        clearTimeout(timer)
        child.once('exit', () => resolve({ wallMs: readyMs, rssMiB: settled.rss, pssMiB: settled.pss, readyRssMiB: atReady.rss }))
        child.kill('SIGTERM')
      }, workload.settleMs ?? 3000)
    })
    child.once('exit', code => {
      if (readyMs === undefined) {
        clearTimeout(timer)
        reject(new Error(`${variant.name} serve exited ${code}: ${stderr.slice(-800)}`))
      }
    })
  })

const quantile = (values, fraction) => {
  const sorted = values.toSorted((a, b) => a - b)
  if (sorted.length === 0) return NaN
  const index = (sorted.length - 1) * fraction
  const low = Math.floor(index)
  return sorted[low] + (sorted[Math.ceil(index)] - sorted[low]) * (index - low)
}
const r1 = value => Math.round(value * 10) / 10

const machine = {
  cpu: /model name\s*:\s*(.*)/u.exec(readFileSync('/proc/cpuinfo', 'utf8'))?.[1],
  node: process.version,
  kernel: spawnSync('uname', ['-r']).stdout.toString().trim(),
  loadBefore: readFileSync('/proc/loadavg', 'utf8').trim(),
}

const results = []
for (const workload of spec.workloads) {
  const run = workload.serve ? serve : (variant, w) => Promise.resolve(oneShot(variant, w))
  for (let index = 0; index < (workload.warmup ?? spec.warmup ?? 2); index++) for (const variant of spec.variants) await run(variant, workload)
  const samples = Object.fromEntries(spec.variants.map(variant => [variant.name, []]))
  const runs = workload.runs ?? spec.runs ?? 20
  // Interleave variants (A B C A B C …) so drift and background load hit every variant alike.
  for (let index = 0; index < runs; index++) for (const variant of spec.variants) samples[variant.name].push(await run(variant, workload))
  for (const variant of spec.variants) {
    const list = samples[variant.name]
    const summary = { workload: workload.id, variant: variant.name, runs: list.length }
    for (const key of Object.keys(list[0])) {
      const values = list.map(sample => sample[key])
      summary[key] = { median: r1(quantile(values, 0.5)), p10: r1(quantile(values, 0.1)), p90: r1(quantile(values, 0.9)) }
    }
    results.push({ ...summary, samples: list })
    const cells = Object.keys(list[0]).map(key => `${key}=${summary[key].median} [${summary[key].p10}–${summary[key].p90}]`)
    console.log(`${workload.id.padEnd(16)} ${variant.name.padEnd(22)} ${cells.join('  ')}`)
  }
}
machine.loadAfter = readFileSync('/proc/loadavg', 'utf8').trim()
writeFileSync(outPath, JSON.stringify({ machine, spec, results }, null, 2))
rmSync(scratch, { recursive: true, force: true })
console.log(`load ${machine.loadBefore} → ${machine.loadAfter}`)
