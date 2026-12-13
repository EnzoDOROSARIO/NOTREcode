import { Effect, type FileSystem } from 'effect'
import type { ScriptedModel, ScriptedModelInvalid } from '@notrecode/models/scripted-file'

/**
 * The test-only model switches a surface reads before it boots (`NOTRECODE_SCRIPTED_MODEL`, `NOTRECODE_OFFLINE_MODEL`).
 * The models plugin owns them; a shell reaches them here instead of importing the plugin, and the module loads only when
 * a boot reads one, so the core never evaluates the plugin for a command that calls no model.
 */
export type { ScriptedModel }

const scriptedFile = Effect.promise(() => import('@notrecode/models/scripted-file'))

/** The `NOTRECODE_SCRIPTED_MODEL` script, or `undefined` when it is unset. */
export const loadScriptedModel: Effect.Effect<ScriptedModel | undefined, ScriptedModelInvalid, FileSystem.FileSystem> = Effect.flatMap(
  scriptedFile,
  module => module.loadScriptedModel,
)

/** `NOTRECODE_OFFLINE_MODEL=1`: load the test-only offline demo model. */
export const offlineModelFlag: Effect.Effect<boolean> = Effect.flatMap(scriptedFile, module => module.offlineModelFlag)
