# @maocode/secret-stores

A pasted key needs somewhere to live. This plugin is that place, behind one contract: a `secret:ALIAS` reference resolves
from the environment first (`MAOCODE_SECRET_<ALIAS>`, or the variable the `secrets` mapping names), then from the stores
this plugin registers, in the declared order. Nothing changes for an installation that only exports variables.

## What it provides

| Operation           | Kind     | Notes                                                                                                                  |
| ------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------- |
| `secrets.set`       | mutation | Stores a value under an alias (or a provider's derived alias) and answers the `secret:` reference to configure instead |
| `secrets.remove`    | mutation | `confirm: true` required. Reads every readable store first: an unreadable one aborts the removal instead of guessing   |
| `secrets.backends`  | query    | Every store: ready/locked/missing/unsupported, where it keeps values, the one command that fixes it, the lookup order  |
| `secrets.lookup`    | query    | Internal: the runtime's resolution chain calls it, and no exposure group lists it. A value never crosses a transport   |
| `secrets.backend.*` | seam     | Internal: `get`, `names`, `set` and `remove` per store, matched on its id, called only by the four operations above    |

## Backends

| Backend | Platform | Store                                                                  | Writable |
| ------- | -------- | ---------------------------------------------------------------------- | -------- |
| `file`  | all      | `<home>/secrets/store.json`, mode 0600 in a 0700 directory, plain JSON | yes      |

The file store refuses to read a file anyone else can read (`mode 600`) and says `chmod 600 <path>`; it writes to a
temporary file and renames, so a reader never sees half a document. It is the store every platform has, which is why it
ships on by default; `installation.doctor` warns while it is what a new key lands in, and names the keyring's next
command. The OS keyring and vault backends register themselves when their plugins load, each with its own row.

Values are `Redacted` end to end and never leave the server: not in `secrets.list`, not in a span, not in an error.
Spans carry the alias and the backend only. A value with a line break is refused, so it never reaches a command line.

## Configuration

| Setting                 | Default | What it does                                                                                                  |
| ----------------------- | ------- | ------------------------------------------------------------------------------------------------------------- |
| `secret-stores.order`   | `[]`    | Backend ids in lookup order; ids it does not name follow by their own number (keyring 10, vaults 20, file 90) |
| `secret-stores.writeTo` | `auto`  | Where `secrets.set` writes: a backend id, or `auto` for the first ready writable one                          |
