/**
 * Every built-in plugin's `ui/` folder as `{ "<plugin>/<path under ui/>": "<source>" }`, replaced in the `notre` bundle by
 * `apps/cli/build.ts` (its rolldown `load` hook answers this module with the generated map). A source checkout leaves it
 * `null`, so `serve-ui.ts` reads each plugin's folder from disk; a compiled binary has no folder to read (the plugin root
 * resolves inside the bundle), and without this map every panel said "This view could not load".
 */
export const embeddedUi: Readonly<Record<string, string>> | null = null
