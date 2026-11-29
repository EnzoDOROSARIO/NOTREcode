# Settings › Secrets on the plugin UI API v2 — evidence

Captured 2026-11-29 on one scripted scratch instance (`node verification/src/scratch/main.ts`, `--evidence
verification/evidence/secrets-settings`), commit `2b20f12f`. One `up` … one `down` covers both cells; no provider, no
tokens, no `~/.maocode`.

| File                           | Viewport and pixels | Scheme / theme    | Seed                     | Actions                                                                 | `--expect`                     |
| ------------------------------ | ------------------- | ----------------- | ------------------------ | ----------------------------------------------------------------------- | ------------------------------ |
| `secrets-settings-desktop.png` | 1280×800            | light / `default` | default scripted replies | `--select '#open-settings'`, `--role 'tab:Secrets'`                     | `MAOCODE_SECRET_WEB_DEV_TOKEN` |
| `secrets-settings-phone.png`   | 390×844, touch      | light / `default` | default scripted replies | `--phone-tap Menu`, `--select '#open-settings'`, `--role 'tab:Secrets'` | `MAOCODE_SECRET_WEB_DEV_TOKEN` |

Fixture: a fresh scratch home whose server env holds `MAOCODE_SECRET_WEB_DEV_TOKEN=<demo value>`, so the one alias the
installation references (`server.tokens[0].token`) reads as set. The row draws the alias, the variable it reads, `Set`,
`in env`, the document that writes it and the `Remove` button — and never the value, which is the point of the page:
the screenshots carry no part of it.

Limits, stated rather than faked:

- The `Remove` question (`Remove the stored key for secret:WEB_DEV_TOKEN from env?`) is proven by
  `packages/runtime/test/secrets-ui-v2.test.ts` (`asks before it removes a stored key, and keeps it when the person says
  no`), not by a second screenshot: opening the section twice leaves the dialog on the section, so a `--role
  'tab:Secrets'` step matches nothing there.
- A dark cell is not captured. One cell state only (`light / default`): run `mao config set web.theme
  '{"mode":"dark","name":"default"}'` on the same instance and re-shoot for the pair.
- `cli.txt` records the `mao secrets` reads: the _CLI's_ environment has no demo value, so it reports the alias as
  missing while the page (connected to the server that has it) shows `Set`. Two environments, one answer each; a real
  installation sets the variable on the server.
