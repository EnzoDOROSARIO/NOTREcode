import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsList, runsRecord } from '@notrecode/runs/contracts'
import { Effect, FileSystem, Option, Path, Random } from 'effect'
import { ClaudeSessions } from './claude-session.ts'
import { activeStates } from './contributions/run-common.ts'
import { ExternalReceipt, warmStep } from './external-receipt.ts'
import { decodeSpoolEntry } from './keeper/wire.ts'

/** Recovery tolerates damaged rows. Deletion requires positive evidence for the entire stream. */
export const endedSession = (text: string) => {
  if (!text.endsWith('\n')) return
  const rows = text.slice(0, -1).split('\n')
  let last = 0
  let ack = 0
  for (const [index, row] of rows.entries()) {
    const decoded = decodeSpoolEntry(row)
    if (Option.isNone(decoded)) return
    const entry = decoded.value
    if (index === 0) {
      if (entry._tag !== 'Opened' || !entry.token) return
    } else if (entry._tag === 'Line') {
      last += 1
      if (entry.seq !== last) return
    } else if (entry._tag === 'Ack') {
      if (entry.seq < ack || entry.seq > last) return
      ack = entry.seq
    } else {
      if (entry._tag !== 'Exit' || index !== rows.length - 1 || last === 0 || ack !== last || entry.exitCode !== 0 || entry.signal !== null) return
      return entry.settled
    }
  }
  return undefined
}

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
  let budget = 4 * 1024 * 1024
  for (const name of [...files.slice(start), ...files.slice(0, start)].slice(0, 12)) {
    yield* Effect.gen(function* () {
      const file = path.join(directory, name)
      const id = name.slice(0, -'.spool.jsonl'.length)
      if (yield* fs.exists(path.join(directory, id + '.json'))) return
      const stat = yield* fs.stat(file)
      const size = Number(stat.size)
      if (size * 2 > budget || stat.type !== 'File') return
      budget -= size * 2
      const original = yield* fs.readFileString(file)
      const proof = endedSession(original)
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
      if ((yield* fs.readFileString(file)) !== original) return
      yield* fs.remove(file)
      count += 1
      bytes += size
    }).pipe(Effect.scoped, Effect.ignoreCause)
  }
  yield* Effect.logInfo('ended session spools removed', { count, bytes })
})
