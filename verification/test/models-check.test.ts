import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { anthropicCache, anthropicHaiku, cacheSmokes, deepseekCache, deepseekFlash, ModelSmoke, providerSmokes } from '../src/checks/models.ts'

/**
 * plans/17 M1: `models/deepseek-flash` asked `api.deepseek.com` for `deepseek/deepseek-v4.1-flash`, a gateway name that
 * API never serves, and only a live key would have said so. The catalog rows are plain data in each provider file
 * (`plugins/models/src/deepseek.ts`, `anthropic.ts`), so a keyless unit test reads them back and compares.
 *
 * plans/17 M2, X5: the titles promise a tool call, recorded usage and honest token estimates. `ModelSmoke` judges what
 * the smoke script printed, so these tests feed it the same lines a real turn prints — one per claim, one that breaks it.
 */

/** The repository root: this file sits two directories below it. */
const repoRoot = Effect.map(Path.Path, path => path.resolve(import.meta.dirname, '..', '..'))

/** The `name:` of every `CatalogEntry` in a provider's source: the model names that provider actually serves. */
const catalogNames = (source: string): ReadonlyArray<string> => [...source.matchAll(/\bname: '([^']+)'/g)].map(match => match[1]!)

/** The four checks this file guards, with the plans/17 row each one closes. */
const checks = [
  { check: deepseekFlash, ledger: 'M1' },
  { check: anthropicHaiku, ledger: 'M2' },
  { check: deepseekCache, ledger: 'CX1' },
  { check: anthropicCache, ledger: 'CX2' },
] as const

describe('the models periodic checks', () => {
  it('closes one plans/17 row each, spends tokens, and asks for a key before it runs', () => {
    for (const { check, ledger } of checks) {
      expect(check.ledger, check.id).toBe(ledger)
      expect(check.cost, check.id).toBe('tokens')
      expect(check.requires.env, check.id).toHaveLength(1)
      expect(check.requires.note, check.id).toContain(check.requires.env?.[0] ?? 'no key named')
    }
  })
})

describe('the models periodic checks name a model their provider serves', () => {
  it.effect('finds every smoke model in its own provider catalog', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* repoRoot

      for (const smoke of [...providerSmokes, ...cacheSmokes]) {
        const [provider, ...rest] = smoke.model.split('/')
        const source = yield* fs.readFileString(path.join(root, 'plugins/models/src', `${provider}.ts`))
        // The prefixed id the check sends against the provider's own, unprefixed catalog row.
        expect(catalogNames(source), `${smoke.id} sends ${smoke.model}`).toContain(rest.join('/'))
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

/** One part exactly as `plugins/models/smoke.ts` prints it: `Console.log(JSON.stringify(part))`, no spaces. */
const textPart = '{"_tag":"TextDelta","delta":"Hello there, friend."}'
const toolCallPart = '{"_tag":"ToolCall","id":"call_1","name":"get_time","params":{"timezone":"Europe/Paris"}}'
const finishPart =
  '{"_tag":"Finish","reason":"stop","model":"deepseek/deepseek-flash","provider":"deepseek","account":"smoke","usage":{"inputTokens":26,"outputTokens":5,"cachedTokens":0,"cacheWriteTokens":0},"costMicros":1,"measured":true}'
const usageLine =
  'usage: [{"key":"deepseek/deepseek-flash","calls":1,"inputTokens":26,"outputTokens":5,"cachedTokens":0,"cacheWriteTokens":0,"costMicros":1,"estimatedCalls":0}]'

/** What the script prints for one finished turn, `estimate:` last. */
const smokeOutput = (parts: ReadonlyArray<string>, estimate = 'estimate: 30 measured: 26') =>
  ['→ deepseek/deepseek-flash', ...parts, usageLine, estimate].join('\n')

const clean = { model: 'deepseek/deepseek-flash', exitCode: 0, stderr: '' }

describe('a provider smoke turn', () => {
  it('passes a turn that called its tool, recorded usage and estimated within twice the measured input', () => {
    const judged = ModelSmoke.turn({ ...clean, stdout: smokeOutput([textPart, toolCallPart, finishPart]) })
    expect(judged.ok).toBe(true)
    if (!judged.ok) return
    expect(judged.result.status).toBe('passed')
    expect(judged.result.detail).toContain('0.87')
  })

  it('fails a turn that finished without calling the offered tool, naming the part it never saw', () => {
    const judged = ModelSmoke.turn({ ...clean, stdout: smokeOutput([textPart, finishPart]) })
    expect(judged.ok).toBe(false)
    if (judged.ok) return
    expect(judged.failure.message).toContain('"_tag":"ToolCall"')
  })

  it('fails a turn with no recorded usage: an empty report proves no token was measured', () => {
    const judged = ModelSmoke.turn({ ...clean, stdout: smokeOutput([textPart, toolCallPart, finishPart]).replace(usageLine, 'usage: []') })
    expect(judged.ok).toBe(false)
    if (judged.ok) return
    expect(judged.failure.message).toContain('usage')
  })

  it('fails an estimate more than twice the measured input, quoting both numbers and the ratio', () => {
    const judged = ModelSmoke.turn({ ...clean, stdout: smokeOutput([textPart, toolCallPart, finishPart], 'estimate: 90 measured: 26') })
    expect(judged.ok).toBe(false)
    if (judged.ok) return
    expect(judged.failure.message).toContain('90')
    expect(judged.failure.message).toContain('26')
    expect(judged.failure.message).toContain('0.29')
  })

  it('fails an estimate under half the measured input, the other side of the same band', () => {
    const judged = ModelSmoke.turn({ ...clean, stdout: smokeOutput([textPart, toolCallPart, finishPart], 'estimate: 10 measured: 26') })
    expect(judged.ok).toBe(false)
    if (judged.ok) return
    expect(judged.failure.message).toContain('2.60')
  })

  it('fails a script that printed no estimate line at all, so X5 is never silently unproven', () => {
    const judged = ModelSmoke.turn({ ...clean, stdout: smokeOutput([textPart, toolCallPart, finishPart], '') })
    expect(judged.ok).toBe(false)
    if (judged.ok) return
    expect(judged.failure.message).toContain('estimate:')
  })

  it('fails a non-zero exit before reading anything else out of its output', () => {
    const judged = ModelSmoke.turn({ ...clean, exitCode: 1, stderr: 'DeepSeek rejected the model', stdout: '' })
    expect(judged.ok).toBe(false)
    if (judged.ok) return
    expect(judged.failure.message).toContain('exited 1')
  })
})

/** One `usage call <n>:` line as `plugins/models/smoke-cache.ts` prints it: the Finish usage of that call. */
const cached = (call: number, inputTokens: number, cachedTokens: number) =>
  `usage call ${call}: {"inputTokens":${inputTokens},"outputTokens":3,"cachedTokens":${cachedTokens},"cacheWriteTokens":0}`
const cacheOutput = (first: string, second: string) => ['→ deepseek/deepseek-flash ×2', first, second].join('\n')

describe('a provider cache smoke', () => {
  it('passes a second identical prompt that read part of its prefix back from the cache', () => {
    const judged = ModelSmoke.cache({ ...clean, stdout: cacheOutput(cached(1, 2_604, 0), cached(2, 2_604, 2_560)) })
    expect(judged.ok).toBe(true)
    if (!judged.ok) return
    expect(judged.result.status).toBe('passed')
    expect(judged.result.detail).toContain('2560')
  })

  it('fails a second call that read nothing from the cache, naming both counts', () => {
    const judged = ModelSmoke.cache({ ...clean, stdout: cacheOutput(cached(1, 2_604, 0), cached(2, 2_604, 0)) })
    expect(judged.ok).toBe(false)
    if (judged.ok) return
    expect(judged.failure.message).toContain('2604')
    expect(judged.failure.message).toContain('cachedTokens 0')
  })

  it('fails a run that printed usage for one call, so a missing second call is never read as a cache hit', () => {
    const judged = ModelSmoke.cache({ ...clean, stdout: cacheOutput(cached(1, 2_604, 0), '') })
    expect(judged.ok).toBe(false)
    if (judged.ok) return
    expect(judged.failure.message).toContain('one')
  })

  it('fails a non-zero exit before reading the usage lines', () => {
    const judged = ModelSmoke.cache({ ...clean, exitCode: 2, stderr: 'Anthropic rejected the key', stdout: '' })
    expect(judged.ok).toBe(false)
    if (judged.ok) return
    expect(judged.failure.message).toContain('exited 2')
  })
})
