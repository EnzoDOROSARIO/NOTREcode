import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { AssistAudit, auditLineLimit, type AssistAuditEntry } from '../src/index.ts'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { FileSystem } from 'effect'

const entry: AssistAuditEntry = {
  at: 1_000,
  caller: 'did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK',
  operation: 'fs.read',
  verdict: 'read',
}

describe('the host audit log', () => {
  it('prints one bounded terminal line per call: clock, verdict, operation and a shortened caller', () => {
    const line = AssistAudit.line(entry)
    assert.strictEqual(line, `00:00:01 ${'read'.padEnd(10)} fs.read …${entry.caller.slice(-23)}`)
    assert.isAtMost(line.length, auditLineLimit)
  })

  it('stays under 160 characters even when the operation, caller and preview are long', () => {
    const line = AssistAudit.line({
      at: 3_600_000,
      caller: `did:key:${'z'.repeat(200)}`,
      operation: 'processes.restart',
      verdict: 'refused',
      detail: `command=${'x'.repeat(400)}`,
    })
    assert.isAtMost(line.length, auditLineLimit)
    assert.isTrue(line.endsWith('…'), line)
  })

  it('keeps the whole fact in JSONL, including the epoch timestamp and the preview', () => {
    const parsed = JSON.parse(AssistAudit.json({ ...entry, verdict: 'approved', detail: 'command=pnpm test' }))
    assert.deepStrictEqual(parsed, {
      at: 1_000,
      caller: entry.caller,
      operation: 'fs.read',
      verdict: 'approved',
      detail: 'command=pnpm test',
    })
    assert.isFalse(AssistAudit.json(entry).includes('\n'), 'one record is one line')
  })

  it.live('appends one JSONL record per call, creating the file on the first one', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* fs.makeTempDirectoryScoped({ prefix: 'assist-audit-' })
      const file = `${path}/notre-get-help.log`
      yield* AssistAudit.append(file, entry)
      yield* AssistAudit.append(file, { ...entry, operation: 'shell.run', verdict: 'approved' })
      const lines = (yield* fs.readFileString(file)).trim().split('\n')
      assert.lengthOf(lines, 2)
      assert.deepStrictEqual(JSON.parse(lines[1] ?? ''), {
        at: 1_000,
        caller: entry.caller,
        operation: 'shell.run',
        verdict: 'approved',
      })
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
