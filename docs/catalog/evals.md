---
readme: plugins/evals/README.md
---

Run small deterministic tasks under several agent configurations (model, agent preset) and compare pass, cost, tokens and time. Each run gets a scratch home and workspace of its own, removed afterwards; a hard per-run budget and an accepted total gate the spend before anything starts. Off by default.

## Use cases

1. **Prove the pipeline for free**: `notre evals run --configs '[{"label":"executor","preset":"executor"}]' --dry --budget-micros 1 --accept-total-micros 0` replays scripted transcripts at zero tokens.
2. **See the cost first**: `notre evals estimate --configs '[{"label":"flash","model":"opencode-go/deepseek-v4.1-flash"}]' --budget-micros 200000` prints one estimate per run and the total.
3. **Compare configurations**: run the same tasks with and without a preset, or on two models, then read `notre evals results`.

## Key settings

1. `evals.tasks`: replaces the task set.
2. `evals.accounts`: the ids of the only accounts evals may use, subscriptions and API keys alike (default none).
3. `evals.cli`: how a run starts NOTREcode in its scratch home (default `notre` on PATH).
4. `evals.scratchRoot`: where runs make their scratch directories (default the system temporary directory).
5. `evals.environment`: names of more server variables a run and its command checks get (default none; never name a key).
