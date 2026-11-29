/**
 * Who this adapter is, in one place so the rest of the plugin never repeats a name. `plugins.create` writes your own
 * `<id>`, binary and model label here; keep the three fields and the wiring follows.
 */
export const identity = {
  /** The protocol id the runtime resolves, and the agent id `agents.list` shows. Lower-case letters, digits and `-`. */
  id: 'my-cli',
  /** The executable this adapter speaks to, resolved on `PATH`. */
  binary: 'my-cli',
  /** The model label a usage entry carries when your CLI does not report one. */
  defaultModel: 'my-cli-default',
} as const
