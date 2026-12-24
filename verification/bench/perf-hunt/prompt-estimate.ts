/**
 * What estimating a prompt's tokens costs: `assemblePrompt` runs it per model call, and a step assembles one to three
 * times, so every step of every turn pays it.
 *
 *   node verification/bench/perf-hunt/prompt-estimate.ts [tools=290] [messages=200]
 *
 * The estimate is `JSON.stringify({system, messages, tools}).length / 4`. `raw` serializes all three values; `cached` is
 * `Conversation.estimateTokens`, which measures each tool spec once (`tools.ts` shares one spec object per operation) and
 * frames the system prompt and messages itself. 290 tools is what a fully enabled installation offers, and their
 * schemas are about two thirds of a prompt's bytes. JSON line, no timing assertion.
 */
import { Schema } from 'effect'
import { Conversation } from '../../../plugins/agent-loop/src/history.ts'

const tools = Number(process.argv[2] ?? 290)
const messages = Number(process.argv[3] ?? 200)

const parameters = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))(
  Schema.toJsonSchemaDocument(Schema.Struct({ threadId: Schema.String, limit: Schema.optionalKey(Schema.Int), query: Schema.optionalKey(Schema.String) }))
    .schema,
)
const specs = Array.from({ length: tools }, (_, index) => ({
  name: `tool_${index}`,
  description: `Does the ${index}th thing, described at the length a real operation description is. `.repeat(3),
  parameters,
}))
const history = Array.from({ length: messages }, (_, index) => ({ role: 'user' as const, content: `Message ${index} `.repeat(20) }))
const system = 'You are an agent in a coding harness. '.repeat(100)
const prompt = { system, messages: history, tools: specs }

const raw = () => Math.ceil(JSON.stringify(prompt).length / 4)

const sample = (run: () => number) => {
  const samples: Array<number> = []
  for (let round = 0; round < 5; round++) {
    const started = performance.now()
    for (let call = 0; call < 200; call++) run()
    samples.push(((performance.now() - started) * 1000) / 200)
  }
  return Math.round(Math.min(...samples))
}

const cachedTokens = Conversation.estimateTokens(prompt)
const rawTokens = raw()
console.log(
  JSON.stringify({
    tools,
    messages,
    promptBytes: JSON.stringify(prompt).length,
    toolBytes: JSON.stringify(specs).length,
    rawTokens,
    cachedTokens,
    sameAnswer: rawTokens === cachedTokens,
    rawUsPerCall: sample(raw),
    cachedUsPerCall: sample(() => Conversation.estimateTokens(prompt)),
  }),
)
