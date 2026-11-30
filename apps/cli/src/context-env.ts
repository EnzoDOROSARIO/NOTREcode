/**
 * The variables a turn's shell commands see: `@maocode/tools-core` exports them into every `shell.run`, so a nested `mao`
 * call targets the same thread, run and project by default. The list lives here because `mao status` reports what this
 * process exported; `apps/cli/test/core-imports.test.ts` holds it equal to the plugin's.
 */
export const contextVariables = ['MAO_THREAD_ID', 'MAO_RUN_ID', 'MAO_PROJECT', 'MAO_WORKSPACE', 'MAO_HOME', 'MAO_CLI'] as const
