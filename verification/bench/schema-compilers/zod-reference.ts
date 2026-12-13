/* oxlint-disable antislop/require-safety-comment-for-type-assertion, antislop/no-unknown-parameters, antislop/no-unknown-returns, antislop/no-unsafe-dictionary-type, antislop/no-known-value-widening, antislop/no-runtime-typeof -- verification/bench/ is evidence, not product code: these files intentionally type from the untyped shape each compiler actually receives (a decoded JSON value, a Zod mirror declared structurally, a workload harness), which is exactly what the rules police in shipped boundaries. */
/**
 * The slice of the Zod 4 API this reference uses, typed structurally: the bench does not depend on Zod, so it does not
 * get Zod's types either. Only the members the rows below reach for are declared.
 */
export interface ZodType {
  parse(input: unknown): unknown
  optional(): ZodType
  min(value: number): ZodType
  max(value: number): ZodType
}

interface ZodObject extends ZodType {
  readonly shape: Record<string, ZodType>
}

export interface Zod {
  readonly core: { readonly version: { readonly major: number; readonly minor: number; readonly patch: number } }
  readonly compile: (schema: ZodType) => ZodType
  string(): ZodType
  number(): ZodType
  int(): ZodType
  boolean(): ZodType
  unknown(): ZodType
  literal(value: unknown): ZodType
  enum(values: ReadonlyArray<string>): ZodType
  array(item: ZodType): ZodType
  record(key: ZodType, value: ZodType): ZodType
  object(shape: Record<string, ZodType>): ZodObject
  discriminatedUnion(discriminator: string, options: ReadonlyArray<ZodObject>): ZodType
}

/** Resolved through `apps/cli`'s dependency, because the bench itself does not depend on Zod: knip reads this module
 *  name as an undeclared dependency, and it is one on purpose — the comparison must run against the Zod the repo already
 *  installs, never a second copy added for the bench. */
const zodBase = new URL('../../../apps/cli/node_modules/zod/', import.meta.url)

/** Zod's three modes, loaded in the order each one needs: the global compiler is a side effect, not a function call. */
export const loadZod = async (mode: 'runtime' | 'global' | 'selective'): Promise<{ readonly z: Zod; readonly version: string }> => {
  if (mode === 'global') await import(new URL('compile.js', zodBase).href)
  const module = (await import(new URL('index.js', zodBase).href)) as { default?: Zod } & Zod
  const z = (module.default ?? module) as Zod
  return { z, version: `${z.core.version.major}.${z.core.version.minor}.${z.core.version.patch}` }
}

/** One Zod row: the same payload and the same failure the matching Effect row uses. */
interface ZodWorkload {
  readonly name: string
  readonly valid: unknown
  readonly invalid: unknown
}

export const zodWorkloads = (z: Zod, mode: 'runtime' | 'global' | 'selective') => {
  const built: Array<ZodWorkload & { readonly schema: ZodType }> = []

  /** `selective` is an explicit per-schema opt-in, the equivalent of `SchemaJITCompiler.enable(ast)`. */
  const push = (name: string, schema: ZodType, valid: unknown, invalid: unknown) => {
    built.push({ name, schema: mode === 'selective' ? z.compile(schema) : schema, valid, invalid })
  }

  const clientInfo = z.object({
    kind: z.enum(['cli', 'web', 'tui', 'mcp', 'worker', 'sdk', 'other']),
    name: z.string().max(80).optional(),
    version: z.string().max(40).optional(),
    host: z.string().max(255).optional(),
    user: z.string().max(80).optional(),
    platform: z.string().max(40).optional(),
  })

  const request = z.object({ id: z.string(), operation: z.string(), input: z.unknown(), correlationId: z.string().optional() })
  const clientFrame = z.discriminatedUnion('_tag', [
    z.object({
      _tag: z.literal('Hello'),
      token: z.string(),
      protocol: z.object({ min: z.int().min(1), max: z.int().min(1) }).optional(),
      client: clientInfo.optional(),
    }),
    z.object({ _tag: z.literal('Invoke'), ...request.shape }),
    z.object({ _tag: z.literal('Stream'), ...request.shape, cursor: z.string().optional(), credit: z.int().min(0).optional() }),
    z.object({ _tag: z.literal('Credit'), id: z.string(), n: z.int().min(0) }),
    z.object({ _tag: z.literal('Cancel'), id: z.string() }),
  ])

  const participant = z.object({
    id: z.string(),
    kind: z.enum(['human', 'agent', 'bot', 'service', 'webhook', 'mcp', 'automation', 'worker']),
    installation: z.string().optional(),
  })
  const generation = z.object({
    id: z.number(),
    identity: z.string(),
    plugins: z.array(z.object({ id: z.string(), version: z.string() })),
    changes: z.object({ added: z.array(z.string()), removed: z.array(z.string()), changed: z.array(z.string()) }),
    diagnostics: z.array(z.string()),
  })
  const serverFrame = z.discriminatedUnion('_tag', [
    z.object({
      _tag: z.literal('Welcome'),
      participant,
      generation,
      protocol: z.int().optional(),
      contracts: z.record(z.string(), z.string()).optional(),
      limits: z.object({ maxFrameBytes: z.int().min(1), maxInFlight: z.int().min(1) }).optional(),
    }),
    z.object({ _tag: z.literal('Result'), id: z.string(), output: z.unknown() }),
    z.object({ _tag: z.literal('Complete'), id: z.string() }),
    z.object({ _tag: z.literal('Cancelled'), id: z.string() }),
    z.object({ _tag: z.literal('ProtocolError'), message: z.string() }),
  ])

  const operationSpec = z.object({
    id: z.string().min(1),
    kind: z.enum(['query', 'mutation']),
    description: z.string().min(1),
    version: z.string().optional(),
    input: z.record(z.string(), z.unknown()),
    output: z.record(z.string(), z.unknown()),
    error: z.record(z.string(), z.unknown()).optional(),
  })
  const contributionSpec = z.object({
    name: z.string().min(1),
    operation: z.string().min(1),
    phase: z.enum(['admit', 'prepare', 'impl', 'finalize', 'observe']),
    band: z.enum(['outermost', 'policy', 'caching', 'resilience', 'default', 'transport', 'innermost']).optional(),
    before: z.array(z.string()).optional(),
    after: z.array(z.string()).optional(),
  })
  const hello = z.object({
    protocol: z.literal(1),
    plugin: z.object({ id: z.string().min(1), version: z.string().min(1) }),
    operations: z.array(operationSpec),
    contributions: z.array(contributionSpec),
  })

  const pluginFrame = z.discriminatedUnion('t', [
    z.object({
      t: z.literal('hello'),
      protocol: z.literal(1),
      plugin: z.object({ id: z.string().min(1), version: z.string().min(1) }),
      operations: z.array(operationSpec),
      contributions: z.array(contributionSpec),
    }),
    z.object({ t: z.literal('result'), id: z.int(), value: z.unknown() }),
    z.object({ t: z.literal('error'), id: z.int(), error: z.unknown() }),
    z.object({ t: z.literal('fault'), id: z.int(), message: z.string(), hint: z.string().optional() }),
    z.object({ t: z.literal('call'), id: z.int(), run: z.int().optional(), operation: z.string(), input: z.unknown() }),
    z.object({ t: z.literal('log'), level: z.enum(['debug', 'info', 'warning', 'error']), message: z.string() }),
  ])

  const finding = z.object({ severity: z.enum(['error', 'warn']), operation: z.string().optional(), message: z.string(), fix: z.string() })
  const conformanceReport = z.object({
    plugin: z.string(),
    version: z.string(),
    operations: z.array(z.string()),
    checks: z.array(
      z.object({
        check: z.enum([
          'contracts-serialize',
          'writes-say-when',
          'destructive-confirm',
          'errors-hint',
          'exposure-classified',
          'isolated-setup',
          'isolated-grants',
          'no-node-imports',
          'hot-reload',
        ]),
        status: z.enum(['pass', 'fail', 'skip']),
        findings: z.array(finding),
        note: z.string().optional(),
      }),
    ),
  })

  const invoke = { _tag: 'Invoke' as const, id: 'r-1', operation: 'threads.list', input: { limit: 50 } }
  const helloFrame = {
    _tag: 'Hello' as const,
    token: 'tok_bench',
    protocol: { min: 1, max: 2 },
    client: { kind: 'web', name: 'notrecode-web', version: '0.0.0', host: 'workstation.local', user: 'owner', platform: 'linux' },
  }
  const welcome = {
    _tag: 'Welcome' as const,
    participant: { id: 'web-1', kind: 'human', installation: 'bench' },
    generation: {
      id: 7,
      identity: 'sha256:8f14e45fceea167a5a36dedd4bea2543',
      plugins: [
        { id: 'agent-loop', version: '0.0.0' },
        { id: 'threads', version: '0.0.0' },
        { id: 'memory', version: '0.0.0' },
        { id: 'watchtower', version: '0.0.0' },
      ],
      changes: { added: ['memory'], removed: [], changed: ['watchtower'] },
      diagnostics: [],
    },
    protocol: 2,
    contracts: { 'threads.list': 'sha256:1', 'threads.get': 'sha256:2' },
    limits: { maxFrameBytes: 1 << 20, maxInFlight: 32 },
  }
  const helloPayload = {
    protocol: 1,
    plugin: { id: 'bench-plugin', version: '1.2.3' },
    operations: Array.from({ length: 8 }, (_, index) => ({
      id: `bench.op${index}`,
      kind: index % 2 === 0 ? 'query' : 'mutation',
      description: `Operation ${index}: a bench fixture that says enough to pass the description check.`,
      input: { type: 'object' },
      output: { type: 'object' },
      expose: { title: `Op ${index}` },
    })),
    contributions: Array.from({ length: 6 }, (_, index) => ({ name: `contribution-${index}`, operation: `bench.op${index}`, phase: 'impl', band: 'default' })),
  }
  const report = {
    plugin: 'watchtower',
    version: '0.0.0',
    operations: ['watchtower.list', 'watchtower.get', 'watchtower.observe', 'watchtower.refresh'],
    checks: [
      { check: 'contracts-serialize', status: 'pass', findings: [] },
      {
        check: 'writes-say-when',
        status: 'fail',
        findings: [
          {
            severity: 'error',
            operation: 'watchtower.refresh',
            message: 'A write operation does not say when it runs.',
            fix: 'Describe it as a write, or make it a query.',
          },
          { severity: 'warn', operation: 'watchtower.list', message: 'A read named like a destructive verb.', fix: 'Rename it, or confirm it writes.' },
        ],
      },
      { check: 'errors-hint', status: 'pass', findings: [] },
      { check: 'no-node-imports', status: 'pass', findings: [] },
    ],
  }

  push('clientFrame.invoke.zod', clientFrame, invoke, { _tag: 'Invoke', id: 42, operation: 'threads.list', input: {} })
  push('clientFrame.hello.zod', clientFrame, helloFrame, { ...helloFrame, client: { ...helloFrame.client, name: 'x'.repeat(81) } })
  push('serverFrame.welcome.zod', serverFrame, welcome, { ...welcome, participant: { id: 'x' } })
  push('serverFrame.result.zod', serverFrame, { _tag: 'Result', id: 'r-1', output: { threads: 20 } }, { _tag: 'Result', id: 'r-1' })
  push('hello.zod', hello, helloPayload, { ...helloPayload, contributions: [{ name: '', operation: '', phase: 'impl' }] })
  push(
    'pluginFrame.call.zod',
    pluginFrame,
    { t: 'call', id: 13, run: 12, operation: 'threads.list', input: { limit: 10 } },
    { t: 'call', id: 13, operation: 'threads.list' },
  )
  push('conformanceReport.zod', conformanceReport, report, { ...report, checks: [{ check: 'nope', status: 'pass', findings: [] }] })

  return built
}
