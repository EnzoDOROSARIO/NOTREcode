import { Schema } from 'effect'
import { AgentPreset, PresetChoice } from './contracts.ts'

/** The plugin configuration (`plugins.builtin.agent-presets.config`). */
export const AgentPresetsOptions = Schema.Struct({
  /**
   * The preset a thread without its own runs with: unset (default) leaves every thread as the agent loop configures it.
   * A thread chooses its own with `mao presets set <id> <thread>` (the thread value of this same setting); a thread value
   * `none` opts that thread out of the default.
   */
  preset: Schema.optionalKey(PresetChoice).annotate({
    description:
      'The preset a thread without its own runs with: unset (default) leaves every thread as the agent loop configures it. A thread chooses its own with `mao presets set <id> <thread>` (the thread value of this same setting); a thread value `none` opts that thread out of the default.',
  }),
  /** Presets as config, below the home and project files and above the built-ins. */
  presets: Schema.optionalKey(Schema.Array(AgentPreset)).annotate({
    description: 'Presets as config, below the home and project files and above the built-ins.',
  }),
  /** The preset picker in the web thread header. On by default. */
  picker: Schema.optionalKey(Schema.Boolean).annotate({ description: 'The preset picker in the web thread header. On by default.', default: true }),
})
export type AgentPresetsOptions = typeof AgentPresetsOptions.Type
