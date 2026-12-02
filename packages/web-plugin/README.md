# Web plugin islands

Use `@maocode/web-plugin` for a plugin's Effect UI component. It has no web-app dependency.

1. Export your component module under a concrete `./ui/<name>` key in the plugin's `package.json`. Default-export `{ component, events: IslandEvents } satisfies IslandModule`. The component can read the host's connection from `@maocode/web-plugin/client` and its instance's params from `IslandParams`. Emit `IslandEvents.OpenPanel({ kind, params })` to navigate.
2. Declare the URL parameters your view owns with `PluginUrl.declare({ tab: Schema.Literals([...]).pipe(Schema.withDecodingDefaultKey(...)) })` as the module's `urlParams`. The host namespaces them (`p.<plugin>.<tab>`), decodes them from the address bar and hands the values to the island through `IslandParams`, so a link to your view is shareable and a reload restores it; write a change through the page's typed URL-state API, never through `location` or `history`.
3. Use `contributeUi` from `@maocode/runtime-contracts/ui` to provide its id, label (`title`) and placement (`PanelKind` or `SlotItem`). Set its source to `{ _tag: 'Island', module: '@scope/plugin/ui/<name>' }`. The panel params (or slot inputs) are supplied separately per instance. A plugin's server entry should not import its component.
4. Link the bundled plugin as a workspace dependency of the web app if it isn't already linked, then run `node --run regen -- --only plugin-islands`. The generated allowlist gives Vite literal dynamic imports: the host loads the component only when it draws the contribution. Disabling the plugin removes its contributions.

Use the preset's `css` from `@maocode/design/css` in `plugins/<name>/src/ui/`; shared styles are available from `@maocode/web-plugin/design` and `@maocode/web-plugin/button-classes`. Bundled islands run as trusted page code, using the same kernel checks as the rest of the web app. Runtime-installed ESM is not loaded through this source.
