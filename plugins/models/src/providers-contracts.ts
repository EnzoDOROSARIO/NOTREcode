import { defineOperation } from '@notrecode/kernel/operation'
import { Schema } from 'effect'
import { Count } from './contracts.ts'

/**
 * The built-in providers the AI accounts panel lists under the accounts. Kept out of `contracts.ts`, which the page loads
 * at boot, so it costs only the panel that reads it.
 */

export const ModelProvider = Schema.Struct({
  /** The model id prefix the provider serves (`deepseek`). */
  id: Schema.String,
  /** Its name for people (`DeepSeek`). */
  label: Schema.String,
  /** How many models it lists. */
  models: Count,
  /** True when at least one of its models can be called now (an account is configured, or it needs none). */
  available: Schema.Boolean,
  /** The variable its key is conventionally read from (`ANTHROPIC_API_KEY`); `null` when it needs no key. */
  keyVariable: Schema.NullOr(Schema.String),
})
export type ModelProvider = typeof ModelProvider.Type

export const modelsProviders = defineOperation({
  id: 'models.providers',
  kind: 'query',
  exposure: ['ui'],
  description:
    "The built-in model providers this installation runs (DeepSeek, Anthropic, OpenAI, …): each one's name, how many models it lists and whether any can be called now. Reads models.list only.",
  input: Schema.Struct({}),
  output: Schema.Array(ModelProvider),
})
