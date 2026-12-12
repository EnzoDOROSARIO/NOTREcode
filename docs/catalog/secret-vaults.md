---
readme: plugins/secret-vaults/README.md
---

Read `secret:ALIAS` from the vault CLIs this machine already has: the user's `secret` CLI, 1Password (`op`), Bitwarden
(`bw`), pass and Doppler. Off by default and **read-only in v1**: the plugin detects each CLI, checks that it is unlocked
or signed in, and reads only the aliases you map to a vault item. It never writes or deletes a vault item, so a pasted
key (`notre secrets set`) still lands in the OS keyring or the plain 0600 file, and the vault keeps owning its value.

## Use cases

1. **The key already lives in a vault**: enable the plugin, map one alias per vault item (an `op://vault/item/field`
   reference for 1Password, an item name for the others), and `secret:ALIAS` resolves exactly like a stored key, after
   the environment.
2. **See what this machine has**: `notre secrets backends` lists each vault with the version it detected, whether it is
   `ready`, `locked`, `missing` or `unsupported` here, and the one command that fixes it.
3. **The server cannot see your shell**: a vault unlocked in a terminal is `locked` to a server started elsewhere. The
   row says to start `notre serve` from the shell where the unlock command ran (`BW_SESSION` exported, `op signin`
   evaluated, gpg-agent available).
4. **Nothing may write to a vault**: the rows are read-only, `notre secrets set` never targets one, and
   `notre secrets remove` refuses to touch one; delete items in the vault itself.
5. **One vault is down**: a locked or missing vault never hides a key the environment or another store has, and a
   missing alias still names the next command (`notre doctor` includes the chain).

## Key settings

1. `secret-vaults.op`: one block per vault (the same shape under `bw`, `pass`, `doppler` and `secret-cli`): the per-alias
   map (`items` holds `op://` references, `names` the item names the other CLIs read) plus an optional `order` for that
   vault (default 20; the chain is environment, OS keyring 10, vaults 20, plain file 90).
