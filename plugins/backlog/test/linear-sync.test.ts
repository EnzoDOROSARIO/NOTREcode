import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { Effect, Layer, Redacted, Schema, type Scope } from 'effect'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { backlogList, backlogMove, backlogSync, type TrackerSource } from '../src/contracts.ts'
import { scratch, session } from './harness.ts'

const live = <A, E>(name: string, body: () => Effect.Effect<A, E, Scope.Scope | NodeServices.NodeServices>) =>
  it.live(name, () => Effect.scoped(Effect.provide(body(), NodeServices.layer)))

const GraphqlRequest = Schema.Struct({ query: Schema.String, variables: Schema.Record(Schema.String, Schema.String) })
const decodeRequest = Schema.decodeUnknownSync(Schema.fromJsonString(GraphqlRequest))

/** An in-process Linear GraphQL endpoint: answers the four documents the tracker sends and records what it received. */
const fakeLinear = () => {
  const received: Array<{ readonly authorization: string | undefined; readonly query: string; readonly variables: Readonly<Record<string, string>> }> = []
  const issue = { state: 'started' }
  const client = HttpClient.make(request =>
    Effect.sync(() => {
      const body = request.body._tag === 'Uint8Array' ? new TextDecoder().decode(request.body.body) : '{}'
      const parsed = decodeRequest(body)
      received.push({ authorization: request.headers['authorization'], query: parsed.query, variables: parsed.variables })
      const answer = (data: unknown) =>
        HttpClientResponse.fromWeb(request, new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } }))
      if (parsed.query.startsWith('query Issues'))
        return answer({
          issues: {
            nodes: [
              {
                identifier: 'ENG-7',
                url: 'https://linear.app/acme/issue/ENG-7',
                title: 'Speed up search',
                description: null,
                updatedAt: '2026-01-01T00:00:00Z',
                state: { type: issue.state },
                labels: { nodes: [{ name: 'perf' }] },
                comments: { nodes: [{ id: 'c1', body: 'p95 is 2 s', createdAt: '2026-01-01T00:00:00Z', user: { name: 'Ana' } }] },
              },
            ],
          },
        })
      if (parsed.query.startsWith('query States'))
        return answer({
          issue: {
            id: 'uuid-7',
            team: {
              states: {
                nodes: [
                  { id: 's-started', type: 'started' },
                  { id: 's-done', type: 'completed' },
                ],
              },
            },
          },
        })
      if (parsed.query.startsWith('mutation Comment')) return answer({ commentCreate: { comment: { id: 'c2' } } })
      issue.state = 'completed'
      return answer({ issueUpdate: { success: true } })
    }),
  )
  return { received, layer: Layer.succeed(HttpClient.HttpClient, client) }
}

const source: TrackerSource = { id: 'lin', kind: 'linear', team: 'ENG', token: 'secret:LINEAR', endpoint: 'https://linear.test/graphql' }

describe('linear sync', () => {
  live('imports team issues with the token resolved server-side, and pushes a done move as the completed state', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const linear = fakeLinear()
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          backlog: { sources: [source], http: linear.layer, resolveSecret: ref => Effect.succeed(Redacted.make(`token-for-${ref}`)) },
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const [first] = yield* kernel.invoke(backlogSync, {})
          assert.isNull(first?.error ?? null)
          const [item] = (yield* kernel.invoke(backlogList, {})).items
          assert.strictEqual(item?.external?.key, 'ENG-7')
          assert.deepStrictEqual(item?.tags, ['perf'])
          assert.strictEqual(linear.received[0]?.authorization, 'token-for-secret:LINEAR', 'the resolved token goes to the endpoint only')
          assert.deepStrictEqual(linear.received[0]?.variables, { team: 'ENG' })

          yield* kernel.invoke(backlogMove, { id: item?.id ?? '', status: 'done' })
          const [second] = yield* kernel.invoke(backlogSync, {})
          assert.deepStrictEqual(
            second?.pushed.map(push => push.change),
            ['close'],
          )
          const update = linear.received.find(entry => entry.query.startsWith('mutation Update'))
          assert.deepStrictEqual(update?.variables, { id: 'uuid-7', stateId: 's-done' })
          assert.lengthOf((yield* kernel.invoke(backlogSync, {}))[0]?.flagged ?? [], 0, 'the tracker now agrees')
        }),
      )
    }),
  )

  live('without a secret resolver the sync reports how to fix it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const linear = fakeLinear()
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, backlog: { sources: [source], http: linear.layer } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const [report] = yield* kernel.invoke(backlogSync, {})
          assert.include(report?.error ?? '', 'no secret resolver')
          assert.lengthOf(linear.received, 0, 'nothing is sent without a token')
        }),
      )
    }),
  )
})
