# `private-dep`

Two halves of one claim: a plugin that imports a package no registry publishes, and the package itself.

- `greeting/` — `notrecode-private-greeting`, a bare ESM package (`index.js.tmpl` → `index.js`). Nothing installs it from
  a registry: like a user's private package, it exists only in the plugin's own `node_modules`.
- `plugin/` — `private-greeter` (`3.1.0`), whose entry (`src/greeter.mjs.tmpl` → `src/greeter.mjs`) imports that
  package and serves `private-greeter.greet` with it.

`test/install-sources.system.test.ts` copies both into a temporary directory outside this package, so nothing resolves
from the repository's `node_modules`, and installs the plugin from the copy with the package at the plugin root.

The code files carry a `.tmpl` suffix because they are data the test copies into place under the name the manifest
names, and `knip.jsonc` declares entry points (`plugins/*`: `test/fixtures/*.{ts,mjs}`) for a workspace's own files
directly under `test/fixtures`, not for a tree a test writes elsewhere.
