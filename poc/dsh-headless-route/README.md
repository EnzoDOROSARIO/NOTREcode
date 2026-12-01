# poc/dsh-headless-route — does the official CLI take the route we pin?

Proof of concept for **AI accounts parity: the official DeepSeek harness CLI can select a provider route in an isolated
profile**. Not product code, not a provider integration and not a claim that any account or subscription works. The
deliverable is the pair [probe.ts](probe.ts) + [test/probe.test.ts](test/probe.test.ts): one scratch-only run of the
installed binary, reduced to a verdict a supervisor can trust.

## What it proves

| #   | Claim                                                                                                                                                                                                                               | Where                                 |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| 1   | Two runs in two scratch homes keep their own home and their own `agent-default-model` pin: neither sees the other's home, patch or session identity.                                                                                | `keeps two runs in their own home…`   |
| 2   | A route the shipped `headless` profile does not compose is **refused before a child starts** — no patch, no session, no guess at a flag.                                                                                            | `refuses a route…`                    |
| 3   | A stream that ends without a completed `final` is a **failure**, not a pass, and nothing of the diagnostics or the model text reaches the report.                                                                                   | `fails a stream…`                     |
| 4   | A home that would be the caller's own install, and a binary that is not an absolute reviewed path, are refused.                                                                                                                     | `refuses a home that is not scratch…` |
| 5   | Against the real binary, the probe either answers from the wire — the pinned model ids in the Messages bodies, one public session id, the placeholder key — or records the refusal it hit, with **no request leaving the machine**. | `answers from the official binary…`   |

The probe accepts a reviewed absolute `dsh` path, a scratch DSH home and a validated provider/model pair, writes an
ephemeral `agent-default-model` patch (plus an `llm-deepseek` overlay when the caller points the route at a loopback
Messages origin), and runs:

```sh
dsh --profile headless --patch <scratch>/home/probe/patch-<uuid>.yml --json \
  --permission-mode workspace-write --approval-policy never -
```

with the harmless task on stdin. `--permission-mode workspace-write --approval-policy never` is the restrictive pair the
[headless README](https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/master/packages/bundle/headless/README.md)
documents for supervision: the workspace stays the only writable root and no call waits for a person who is not there.
The child's environment is built from nothing — `PATH`, the scratch `HOME`/`DSH_HOME`, a scratch `TMPDIR`, no proxy, and
one **placeholder** under the credential reference the overlay names. Nothing of the caller's install, no stored
credential, no real key.

Retained: the opening `session.sessionId`, the terminal `final.reason.kind`, the exit code and a count of events.
Dropped: every `text`, `thinking`, `tool_call`, `tool_result`, `error` event, and all of stderr (drained, never kept).

Run it yourself, on a home you created for the purpose:

```sh
mkdir -p /tmp/dsh-proof/{home,work}
node poc/dsh-headless-route/probe.ts \
  --dsh "$(command -v dsh)" --home /tmp/dsh-proof/home --work /tmp/dsh-proof/work \
  --provider deepseek-official --model deepseek-flash --prompt 'reply with the single word: ok'
# {"outcome":"failed","code":"exit-1","sessionId":null,"reason":null}   — on a Node the install cannot boot (below)
# {"outcome":"completed","sessionId":"session-…","reason":"completed","events":7,"patch":"…"}   — on the pinned Node
```

Exit code `0` completed, `1` failed, `2` refused: a script can tell "it worked" from "it did not run" without parsing the
line.

## What the installed CLI actually did (0.2.2-rc.2, this machine, 2026-12-01)

- `dsh --version` → `0.2.2-rc.2`; `dsh --help` names `--profile`, `--patch` (repeatable), `--json`, and the arg pass-through
  to the profile's app. `--profile headless --help` is documented to print help without running; here it dies during
  host preparation (first row below), before anything mounts.
- A scratch `DSH_HOME` needs no install step: `dsh --profile headless --dump-config` materialises
  `$DSH_HOME/profiles/headless` from the shipped template and composes `@deepseek-ai/dsh-base` +
  `@deepseek-ai/dsh-headless`. The composed tree carries `agent-default-model` already pinned to
  `deepseek-official`/`deepseek-flash`, `llm-deepseek` = `@deepseek-ai/dsh-llm-deepseek-api-key`, and `llm-deepseek-account`
  beside it.
- **Under Node 24.21.0 the install cannot boot at all.** Every invocation that mounts a profile fails in host
  preparation, exit 1, no `session`, no `final`:

  ```text
  dsh: fatal uncaught exception: Error: dsh: host preparation failed: node-addon-require-builtin unsupported:
  Unsupported/no-getter (x64 sysv getter is not a recognized this->field accessor (wide-window retry: …))
  ```

  The probe reports `{"outcome":"failed","code":"exit-1","sessionId":null,"reason":null}` — the honest verdict, and the
  reason the test has a refusal branch instead of only a happy path.

- **Under the repository's pinned Node (`.node-version`, v24.11.1) the same install boots**, and the loopback run
  completes. Evidence from one run (`--base-url http://127.0.0.1:PORT/v1 --api-key-env PROBE_DUMMY_KEY`):

  | Run                                             | Verdict                                                               |
  | ----------------------------------------------- | --------------------------------------------------------------------- |
  | `deepseek-flash`                                | `completed`, `session-c79bd3ec-7f21-4b70-bbed-3120d0d0d1ba`, 7 events |
  | resume `deepseek-v4-pro`, `--session <that id>` | `completed`, **the same** session id                                  |
  | `--session session-probe-unknown`               | `failed`, `exit-1`, no session event                                  |
  | same session, different working directory       | `failed`, `exit-1`, no session event                                  |

  The loopback endpoint received three `POST /v1/messages` bodies, in order `deepseek-flash`, `deepseek-flash`,
  `deepseek-v4-pro` — the second `deepseek-flash` is the session-title plugin asking its own route for a title — each with
  `x-api-key: probe-dummy-not-a-credential` and `x-deepseek-harness-session-id` equal to that one session id. That is the
  route proved by the wire, not inferred from the overlay. (The first run is two requests because the composed tree
  includes `session-title-llm`; nothing else in the profile sends a request on its own.)

Nothing was spent and no key exists in this repository: the endpoint is loopback, the credential value is a placeholder
the provider would reject, and the model answers are six hand-written SSE events.

## DeepSeek Account and DSH Free Model, recorded separately

Four things that are easy to conflate; only the first is covered above.

1. **DeepSeek API-key route** (`llm-deepseek` = `dsh-llm-deepseek-api-key`, provider `deepseek-official`): what this PoC
   proves. `apiKeyEnv` defaults to `DEEPSEEK_API_KEY`; in the shipped headless profile credentials come from the launch
   environment, then `<cwd>/.env`, then `$DSH_HOME/.env`, and the managed store is disabled.
2. **DeepSeek Account models** (subscription sign-in, `llm-deepseek-account`): **not proved here, and not attempted.**
   The shipped headless profile ships `deepseek-account`, `credentials` and `authorization` **disabled**; the documented
   way to restore them is a patch layer (`- id: deepseek-account / disabled: false`, with `credentials` and
   `authorization`) in that same scratch home. That needs a real browser sign-in inside the isolated home, which this
   order forbids: no sign-in, no key, no spend.
3. **OpenCode free**: unrelated route from another harness. Nothing here touches it.
4. **DSH Free Model**: unrelated to all of the above. 0.2.2-rc.2 documents no unsigned headless route to it —
   the headless profile mounts no Host, no account plugin and no free-model provider, so there is nothing to select
   without a sign-in or a key. No claim is made that one exists.

## The next proof

1. Browser sign-in in that same isolated DSH home — a scratch `HOME`/`DSH_HOME`, the sign-in driven in a headless browser
   against the account page, this probe reading only the verdict afterwards — then the supported headless composition for
   DeepSeek Account (the three re-enabled rows above, `agent-default-model` pinned to an account-served model id). Until
   then the account route is unproven, and report it that way.
2. A supported unsigned Free Model headless route, **if one exists**: read the composed tree of 0.2.2-rc.2 (or whatever
   the installed version is by then) and name the row that would serve it. If no row does, write that down — that is the
   answer, not a gap to paper over.
3. `--add-dir` and a Git worktree, if an implementation task ever runs through this path: the shared Git directory is a
   separate grant the probe does not make.

## Limits

- The fixture child in the test is a real child process, but it proves only the probe's own bookkeeping: two homes, two
  pins, a verdict and no payload. It is never evidence that a route worked.
- `--session-id` adoption is cwd-, ownership- and preset-scoped by the harness: an unknown id and a recorded cwd that
  differs are both refused before the task runs (observed above as `exit-1` with no session event).
- The `--json` stream is a projection, not the log: every string except the terminal `final` is capped at 8 KiB and a
  line at 32 KiB, and the probe reads neither.
- One run, one task, one process: no interactive follow-up, no cross-machine or remote-host claim, no compiled-artifact
  restore.
- The test needs the official binary on `PATH` and a Node the install can boot to take its completed branch; otherwise it
  asserts the refusal branch. It never fails a run for a missing install, and it never passes one by pretending.

The test spawns real processes, so it is a candidate for the `system` vitest project (`vitest.config.ts`) — that file is
outside this order's `Own` list, so the file currently runs in-process and sets its own 40 s budget with the reason
stated.
