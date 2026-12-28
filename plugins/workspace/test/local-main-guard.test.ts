import { assert, describe, it } from '@effect/vitest'
import { guardedLandingCommandOf } from '../src/local-main-guard.ts'

/**
 * Agents land through the queue: a shell command that moves or publishes the repository's local `main` bookmark is
 * refused before `shell.run` spawns it. The reading is textual like the git guard, so `cd`/wrappers/assignments are
 * peeled off and a command that only mentions the words stays allowed.
 */
describe('guardedLandingCommandOf', () => {
  it('recognizes direct close and merge commands through repository flags, wrappers and shell scripts', () => {
    for (const command of [
      'gh pr close 12',
      'gh pr merge 12 --auto',
      'gh -R acme/widget pr close 12',
      'gh pr --repo acme/widget merge 12',
      'gh --repo=acme/widget pr merge 12',
      'env GH_REPO=acme/widget /usr/bin/gh pr close 12',
      'env -u GH_REPO gh pr close 12',
      'sudo -n command gh pr merge 12',
      'gh pr view 12 && gh pr close 12',
      'gh pr view 12 2>&1 & gh pr merge 12',
      '(gh pr close)',
      "bash -lc 'gh pr merge 12'",
      '/bin/zsh -lc gh pr close 12',
    ])
      assert.isDefined(guardedLandingCommandOf(command), command)
  })

  it('leaves GitHub reads, help and quoted examples alone', () => {
    for (const command of [
      'gh pr view 12 --json mergeStateStatus',
      'gh pr list --search merge',
      'gh pr close --help',
      'gh pr merge -h',
      'command -v gh pr close',
      'gh pr comment 12 --body "gh pr close 12"',
      'echo "gh pr merge 12"',
      "sh -c 'echo gh pr close 12'",
    ])
      assert.isUndefined(guardedLandingCommandOf(command), command)
  })

  it('recognizes jj commands that move or create the local main bookmark', () => {
    assert.strictEqual(guardedLandingCommandOf('jj bookmark set main -r @'), 'jj bookmark set main -r @')
    assert.strictEqual(guardedLandingCommandOf('jj bookmark set -r @ main'), 'jj bookmark set -r @ main')
    assert.strictEqual(guardedLandingCommandOf('jj bookmark move main --to @'), 'jj bookmark move main --to @')
    assert.strictEqual(guardedLandingCommandOf('jj bookmark create main -r @'), 'jj bookmark create main -r @')
    assert.strictEqual(guardedLandingCommandOf('jj bookmark delete main'), 'jj bookmark delete main')
    assert.strictEqual(guardedLandingCommandOf('jj bookmark s main -r @'), 'jj bookmark s main -r @')
    assert.strictEqual(
      guardedLandingCommandOf('jj --ignore-working-copy bookmark set --allow-backwards main -r main@origin'),
      'jj --ignore-working-copy bookmark set --allow-backwards main -r main@origin',
    )
  })

  it('recognizes rewrites and pushes that would move main', () => {
    assert.strictEqual(guardedLandingCommandOf('jj rebase -s main -d main@origin'), 'jj rebase -s main -d main@origin')
    assert.strictEqual(guardedLandingCommandOf('jj rebase --branch main --onto main@origin'), 'jj rebase --branch main --onto main@origin')
    assert.strictEqual(guardedLandingCommandOf('jj squash --into main'), 'jj squash --into main')
    assert.strictEqual(guardedLandingCommandOf('jj squash -t main'), 'jj squash -t main')
    assert.strictEqual(guardedLandingCommandOf('jj abandon main'), 'jj abandon main')
    assert.strictEqual(guardedLandingCommandOf('jj describe main -m x'), 'jj describe main -m x')
    assert.strictEqual(guardedLandingCommandOf('jj git push --bookmark main'), 'jj git push --bookmark main')
    assert.strictEqual(guardedLandingCommandOf('jj git push -b main'), 'jj git push -b main')
  })

  it('recognizes git commands that move or push refs/heads/main', () => {
    assert.strictEqual(guardedLandingCommandOf('git update-ref refs/heads/main deadbeef'), 'git update-ref refs/heads/main deadbeef')
    assert.strictEqual(guardedLandingCommandOf('git branch -f main HEAD'), 'git branch -f main HEAD')
    assert.strictEqual(guardedLandingCommandOf('git branch -M main'), 'git branch -M main')
    assert.strictEqual(guardedLandingCommandOf('git push origin main'), 'git push origin main')
    assert.strictEqual(guardedLandingCommandOf('git push origin HEAD:refs/heads/main'), 'git push origin HEAD:refs/heads/main')
    assert.strictEqual(guardedLandingCommandOf('git switch -C main'), 'git switch -C main')
  })

  it('reads through wrappers, assignments and command separators', () => {
    assert.strictEqual(guardedLandingCommandOf('cd repo && jj bookmark set main -r @'), 'jj bookmark set main -r @')
    assert.strictEqual(guardedLandingCommandOf('FOO=1 sudo jj bookmark set main -r @'), 'FOO=1 sudo jj bookmark set main -r @')
    assert.strictEqual(guardedLandingCommandOf('/usr/bin/git push origin main'), '/usr/bin/git push origin main')
  })

  it('leaves commands that do not move main alone', () => {
    assert.strictEqual(guardedLandingCommandOf('jj bookmark set feature -r @'), undefined)
    assert.strictEqual(guardedLandingCommandOf('jj bookmark set feature -r main'), undefined)
    assert.strictEqual(guardedLandingCommandOf('jj rebase -d main'), undefined)
    assert.strictEqual(guardedLandingCommandOf('jj new main'), undefined)
    assert.strictEqual(guardedLandingCommandOf('jj log -r main'), undefined)
    assert.strictEqual(guardedLandingCommandOf('jj git push --bookmark thread-1'), undefined)
    assert.strictEqual(guardedLandingCommandOf('git push origin feature'), undefined)
    assert.strictEqual(guardedLandingCommandOf('git branch --list main'), undefined)
    assert.strictEqual(guardedLandingCommandOf('git branch --contains main'), undefined)
    assert.strictEqual(guardedLandingCommandOf('git branch --merged main'), undefined)
    assert.strictEqual(guardedLandingCommandOf('git branch feature main'), undefined)
    assert.strictEqual(guardedLandingCommandOf('jj describe -m main -r @'), undefined)
    assert.strictEqual(guardedLandingCommandOf('echo "jj bookmark set main -r @"'), undefined)
  })

  // Owner, 2026-12-19: `jj describe -m "fix(workspace): guard local main …"` was refused; the words were split on spaces,
  // so `main` inside the quoted message read as a revision.
  it('reads a quoted argument as one word', () => {
    assert.strictEqual(guardedLandingCommandOf('jj describe -m "fix: guard local main only where it lands"'), undefined)
    assert.strictEqual(guardedLandingCommandOf("jj describe --message 'keep main green' -r @"), undefined)
    assert.strictEqual(guardedLandingCommandOf('jj squash -m "land; then main"'), undefined)
    assert.strictEqual(guardedLandingCommandOf('jj commit -m "a && jj bookmark set main -r @"'), undefined)
    assert.strictEqual(guardedLandingCommandOf('jj describe -m "it\\"s main" -r @'), undefined)
    assert.strictEqual(guardedLandingCommandOf('jj bookmark set "main" -r @'), 'jj bookmark set "main" -r @')
    assert.strictEqual(guardedLandingCommandOf('jj describe -m "about main" && jj git push -b main'), 'jj git push -b main')
  })
})
