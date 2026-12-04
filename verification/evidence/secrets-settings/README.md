# Settings › Secrets on the plugin UI API — evidence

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
  `packages/runtime/test/secrets-ui.test.ts` (`asks before it removes a stored key, and keeps it when the person says
  no`), not by a second screenshot: opening the section twice leaves the dialog on the section, so a `--role
  'tab:Secrets'` step matches nothing there.
- A dark cell is not captured. One cell state only (`light / default`): run `mao config set web.theme
  '{"mode":"dark","name":"default"}'` on the same instance and re-shoot for the pair.
- `cli.txt` records the `mao secrets` reads: the _CLI's_ environment has no demo value, so it reports the alias as
  missing while the page (connected to the server that has it) shows `Set`. Two environments, one answer each; a real
  installation sets the variable on the server.

## Times (2026-12-05)

Captured 2026-12-05 on one scripted scratch instance, before `fix(secrets): say a stored key is not used yet…` (the
`secrets-times-*` rows for `ANTHROPIC_API_KEY` still read "Used through the secrets mapping"; that fix is proven by
`packages/runtime/test/secrets-ui.test.ts`). Fixture: a fresh home, `secret-stores.writeTo` = `file`, two keys stored
with `printf %s <demo> | mao secrets set TYPESAFE_API_KEY` and `… ANTHROPIC_API_KEY`, and `decide.jev` =
`{"enabled":false,"credential":"secret:TYPESAFE_API_KEY"}`. `WEB_DEV_TOKEN` comes from the server's environment, and its
"Used 1m ago" is the server resolving the owner token for the page: a real `secrets.used` record, not a fixture.

| File                                | Viewport       | Actions (after `--phone-tap Menu` on the phone)     | `--expect`   |
| ----------------------------------- | -------------- | --------------------------------------------------- | ------------ |
| `secrets-times-{desktop,phone}.png` | 1280×800 / 390 | `--select '#open-settings'`, `--role 'tab:Secrets'` | `Never used` |

The picker these rows were shot with was folded into the secrets plugin's one `secret-ref` control (golden rule 15):
its store, uses and times per row are proven by `packages/runtime/test/secret-control-ui.test.ts`; screenshots of the
control's list are not re-shot yet. Light only.
