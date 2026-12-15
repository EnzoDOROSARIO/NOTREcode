/**
 * An offline LLM endpoint for the memory bench, ported from `/tmp/mem-compare/tools/mock-llm.mjs`: it answers the three
 * wire protocols the harnesses speak (OpenAI Chat Completions, OpenAI Responses, Anthropic Messages) and streams a fixed
 * text slowly, so a harness stays mid-turn for `turnMs` without one token leaving the machine.
 *
 * The bench points every harness at this URL, so the measurement never depends on a provider's latency and never spends.
 */
import { Effect, Result, Schedule, Schema, Stream } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { makeNodeHttpServer } from '../../../packages/transport/src/index.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

export interface MockLlm {
  /** `http://127.0.0.1:<port>`, the base every provider is configured with (`<url>/v1`). */
  readonly url: string
}

export interface MockLlmOptions {
  /** How long one streamed answer takes. Default 30 s, what the harness comparison used. */
  readonly turnMs?: number
  /** Deltas per answer. Default 60, so the mock emits one every 500 ms. */
  readonly chunks?: number
}

const Request = Schema.Struct({ model: Schema.optionalKey(Schema.String), stream: Schema.optionalKey(Schema.Boolean) })
type Request = typeof Request.Type

const word = (index: number) => `token${index} `

/** One JSON object in an SSE `data:` line: a protocol event, whose fields differ per event name. */
const SseEvent = Schema.Record(Schema.String, Schema.Json)
type SseEvent = typeof SseEvent.Type

/** `event: …` when the protocol names its events, then the `data:` line every SSE client parses (`[DONE]` is a string). */
const sse = (name: string | null, data: SseEvent | string) =>
  `${name === null ? '' : `event: ${name}\n`}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`

/** OpenAI Chat Completions: one delta per chunk, then a `finish_reason: "stop"` chunk with usage and `[DONE]`. */
const chat = (options: { readonly turnMs: number; readonly chunks: number; readonly model: string }) => {
  const base = { id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: Math.floor(WallClock.currentTimeMillis() / 1000), model: options.model }
  const preamble = Stream.make({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] }).pipe(
    Stream.map(event => `data: ${JSON.stringify(event)}\n\n`),
  )
  const deltas = Stream.fromIterable(Array.from({ length: options.chunks }, (_, index) => index)).pipe(
    Stream.schedule(Schedule.spaced(`${options.turnMs / options.chunks} millis`)),
    Stream.map(index => `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { content: word(index) }, finish_reason: null }] })}\n\n`),
  )
  const tail = Stream.make(
    `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: options.chunks, total_tokens: 10 + options.chunks } })}\n\n`,
    'data: [DONE]\n\n',
  )
  return Stream.concat(preamble, Stream.concat(deltas, tail))
}

/** Anthropic Messages: `message_start`, one `content_block_delta` per chunk, then the stop events. */
const anthropic = (options: { readonly turnMs: number; readonly chunks: number; readonly model: string }) => {
  const message = {
    id: 'msg_mock',
    type: 'message',
    role: 'assistant',
    model: options.model,
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 1 },
  }
  const event = (name: string, data: SseEvent) => sse(name, { type: name, ...data })
  const preamble = Stream.make(event('message_start', { message }), event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }))
  const deltas = Stream.fromIterable(Array.from({ length: options.chunks }, (_, index) => index)).pipe(
    Stream.schedule(Schedule.spaced(`${options.turnMs / options.chunks} millis`)),
    Stream.map(index => event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: word(index) } })),
  )
  const tail = Stream.make(
    event('content_block_stop', { index: 0 }),
    event('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: options.chunks } }),
    event('message_stop', {}),
  )
  return Stream.concat(preamble, Stream.concat(deltas, tail))
}

/** OpenAI Responses: the item and part lifecycle around one `response.output_text.delta` per chunk. */
const responses = (options: { readonly turnMs: number; readonly chunks: number; readonly model: string }) => {
  const response = {
    id: 'resp_mock',
    object: 'response',
    created_at: Math.floor(WallClock.currentTimeMillis() / 1000),
    model: options.model,
    status: 'in_progress',
    output: [],
  }
  const item = { id: 'msg_mock', type: 'message', role: 'assistant', status: 'in_progress', content: [] }
  const event = (name: string, data: SseEvent) => sse(name, { type: name, sequence_number: 0, ...data })
  const preamble = Stream.make(
    event('response.created', { response }),
    event('response.in_progress', { response }),
    event('response.output_item.added', { output_index: 0, item }),
    event('response.content_part.added', { item_id: 'msg_mock', output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } }),
  )
  const deltas = Stream.fromIterable(Array.from({ length: options.chunks }, (_, index) => index)).pipe(
    Stream.schedule(Schedule.spaced(`${options.turnMs / options.chunks} millis`)),
    Stream.map(index => event('response.output_text.delta', { item_id: 'msg_mock', output_index: 0, content_index: 0, delta: word(index) })),
  )
  const tail = Stream.make(
    event('response.output_text.done', { item_id: 'msg_mock', output_index: 0, content_index: 0, text: word(0) }),
    event('response.content_part.done', { item_id: 'msg_mock', output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } }),
    event('response.output_item.done', { output_index: 0, item: { ...item, status: 'completed' } }),
    event('response.completed', {
      response: {
        ...response,
        status: 'completed',
        usage: {
          input_tokens: 10,
          output_tokens: options.chunks,
          total_tokens: 10 + options.chunks,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens_details: { reasoning_tokens: 0 },
        },
      },
    }),
  )
  return Stream.concat(preamble, Stream.concat(deltas, tail))
}

const json = (body: SseEvent) => HttpServerResponse.jsonUnsafe(body)
const notFound = HttpServerResponse.jsonUnsafe({ error: 'mock: unknown route' }, { status: 404 })

/** Which protocol a path belongs to; anything else is the 404, so a typo in a harness config is visible at once. */
const answer = (
  settings: { readonly turnMs: number; readonly chunks: number },
  request: { readonly method: string; readonly url: string; readonly body: Request },
) => {
  const path = request.url.split('?')[0] ?? ''
  const model = request.body.model ?? 'mock'
  if (request.method === 'GET' && path.endsWith('/models'))
    return json({ object: 'list', data: [{ id: 'mock', object: 'model', created: 0, owned_by: 'mock' }], models: [] })
  if (path.endsWith('/messages/count_tokens')) return json({ input_tokens: 10 })
  if (request.method !== 'POST') return notFound
  if (!path.endsWith('/messages') && !path.endsWith('/chat/completions') && !path.endsWith('/responses')) return notFound
  // A non-streaming call answers once; only the streaming form carries the slow answer the bench measures.
  if (request.body.stream !== true)
    return path.endsWith('/messages')
      ? json({
          id: 'msg_mock',
          type: 'message',
          role: 'assistant',
          model,
          content: [{ type: 'text', text: 'ok' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 1 },
        })
      : json({
          id: 'chatcmpl-mock',
          object: 'chat.completion',
          created: Math.floor(WallClock.currentTimeMillis() / 1000),
          model,
          choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 },
        })
  const events = path.endsWith('/messages')
    ? anthropic({ ...settings, model })
    : path.endsWith('/responses')
      ? responses({ ...settings, model })
      : chat({ ...settings, model })
  return HttpServerResponse.stream(Stream.encodeText(events), { contentType: 'text/event-stream', headers: { 'cache-control': 'no-cache' } })
}

/**
 * Starts the mock on a free loopback port; closing the scope stops it. One server serves every scenario of a run, so the
 * harnesses and the NOTREcode runs share the same latency.
 */
export const startMockLlm = (options: MockLlmOptions = {}) =>
  Effect.gen(function* () {
    const settings = { turnMs: options.turnMs ?? 30_000, chunks: options.chunks ?? 60 }
    const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
    yield* server.serve(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        // `GET /models` and a body-less probe carry no JSON: an empty input is a valid `Request` (both fields optional).
        const raw = yield* request.json.pipe(Effect.orElseSucceed(() => ({})))

        return answer(settings, { method: request.method, url: request.url, body: Result.getOrElse(Schema.decodeUnknownResult(Request)(raw), () => ({})) })
      }),
    )

    return { url: HttpServer.formatAddress(server.address) } satisfies MockLlm
  })
