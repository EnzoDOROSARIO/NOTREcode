import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsList, runsRecord } from '@notrecode/runs/contracts'
import { Effect, FileSystem, Option, Path, Random } from 'effect'
import { Digest } from 'effect/crypto'
import { ClaudeSessions } from './claude-session.ts'
import { activeStates } from './contributions/run-common.ts'
import { ExternalReceipt, warmStep } from './external-receipt.ts'
import { decodeSpoolEntry, type SpoolEntry } from './keeper/wire.ts'

/** Recovery tolerates damaged rows. Deletion requires positive evidence for the entire stream. */
type Proof = Extract<SpoolEntry, { _tag: 'Exit' }>['settled']
export const endedSession = () => {
  let opened = false
  let last = 0
  let ack = 0
  let proof: Proof
  const accept = (row: string) => {
    const decoded = decodeSpoolEntry(row)
    if (Option.isNone(decoded) || proof !== undefined) return false
    const entry = decoded.value
    if (!opened) {
      if (entry._tag !== 'Opened' || !entry.token) return false
      opened = true
    } else if (entry._tag === 'Line') {
      last += 1
      if (entry.seq !== last) return false
    } else if (entry._tag === 'Reader') {
      if (!entry.id || entry.after < 0 || entry.after > last) return false
    } else if (entry._tag === 'Identity') {
      if (!entry.sessionId || entry.seq !== last) return false
    } else if (entry._tag === 'Ack') {
      if (entry.seq < ack || entry.seq > last) return false
      ack = entry.seq
    } else {
      if (entry._tag !== 'Exit' || last === 0 || ack !== last || entry.exitCode !== 0 || entry.signal !== null || !entry.settled) return false
      proof = entry.settled
    }
    return true
  }
  return { accept, proof: () => proof }
}

export const sweepAllowance = (spent: number, size: number) => (spent === 0 || spent + size * 2 <= 4 * 1024 * 1024 ? size * 2 : 0)

/** Chain SHA-256 over fixed-size pieces. A short read can only cause a conservative mismatch. */
const scan = (file: string, validate: boolean) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const hash = yield* Digest.Digest
    const handle = yield* fs.open(file)
    const state = endedSession()
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let carry = ''
    let peak = 0
    let digest: Uint8Array = new Uint8Array(32)
    let size = 0
    while (true) {
      const part = yield* handle.readAlloc(64 * 1024)
      if (Option.isNone(part)) break
      const bytes = part.value
      size += bytes.length
      const block = new Uint8Array(32 + bytes.length)
      block.set(digest)
      block.set(bytes, 32)
      digest = yield* hash.digest(Digest.sha256, block)
      if (!validate) continue
      const chunk = decoder.decode(bytes, { stream: true })
      let from = 0
      for (let end = chunk.indexOf('\n'); end >= 0; end = chunk.indexOf('\n', from)) {
        const row = carry + chunk.slice(from, end)
        peak = Math.max(peak, row.length)
        if (!state.accept(row)) return
        carry = ''
        from = end + 1
      }
      carry += chunk.slice(from)
      if (carry.length > 16 * 1024 * 1024) return
    }
    if (carry || decoder.decode()) return

    return { proof: state.proof(), size, peak, digest: Array.from(digest).join('.') }
  }).pipe(Effect.scoped, Effect.provide(Digest.layerWebCrypto))

export const inspectEnded = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  const stat = yield* fs.stat(file)
  if (Option.isNone(stat.mtime)) return
  const read = yield* scan(file, true)
  if (!read?.proof || read.size !== Number(stat.size)) return

  return { ...read, proof: read.proof, time: stat.mtime.value.getTime() }
})

export const removeUnchanged = Effect.fnUntraced(function* (file: string, seen: { size: number; time: number; digest: string }) {
  const fs = yield* FileSystem.FileSystem
  const read = yield* scan(file, false)
  if (read?.digest !== seen.digest || read.size !== seen.size) return false
  const stat = yield* fs.stat(file)
  if (Number(stat.size) !== seen.size || !Option.exists(stat.mtime, time => time.getTime() === seen.time)) return false
  yield* fs.remove(file)

  return true
})

/** Sample a different window each boot so old, unprovable files cannot starve later ones. */
export const sweepEnded = Effect.fnUntraced(function* (
  directory: string,
  names: readonly string[],
  kind: string,
  gone: (pid: number) => Effect.Effect<boolean>,
) {
  const kernel = yield* Kernel
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const files = names.filter(name => /^session-[a-f0-9]{16}\.spool\.jsonl$/u.test(name))
  const start = yield* Random.nextIntBetween(0, Math.max(1, files.length))
  let count = 0
  let bytes = 0
  let spent = 0
  for (const name of [...files.slice(start), ...files.slice(0, start)].slice(0, 12)) {
    yield* Effect.gen(function* () {
      const file = path.join(directory, name)
      const id = name.slice(0, -'.spool.jsonl'.length)
      if (yield* fs.exists(path.join(directory, id + '.json'))) return
      const stat = yield* fs.stat(file)
      const size = Number(stat.size)
      const allowance = sweepAllowance(spent, size)
      if (allowance === 0 || stat.type !== 'File') return
      spent += allowance
      const original = yield* inspectEnded(file)
      if (!original) return
      const proof = original.proof
      if (proof === undefined || proof.keeperId !== id || !proof.threadId || proof.pid <= 0 || !(yield* gone(proof.pid))) return
      const threadId = proof.threadId
      const lock = yield* ClaudeSessions.startLock(threadId)
      yield* lock.take
      if ((yield* kernel.invoke(runsList, { threadId, states: [...activeStates], limit: 1 })).length) return
      const [run] = yield* kernel.invoke(runsList, { threadId, kind, limit: 1 })
      if (run?.state !== 'completed') return
      const record = yield* kernel.invoke(runsRecord, { runId: run.runId })
      const warm = record.entries.findLast(entry => entry.name === warmStep)
      if (warm === undefined || !Option.exists(ExternalReceipt.readWarm(warm.data), turn => turn.keeperId === id)) return
      if ((yield* fs.readDirectory(directory)).some(other => other.startsWith(id + '.') && other !== name && other !== id + '.end.jsonl')) return
      if (!(yield* removeUnchanged(file, original))) return
      count += 1
      bytes += size
    }).pipe(Effect.scoped, Effect.ignoreCause)
  }
  yield* Effect.logInfo('ended session spools removed', { count, bytes })
})
