import { assert, it } from '@effect/vitest'
import problemsScreen from '../src/tui/problems.ts'

it('an unchecked file names a real command, not a plugin id', () => {
  assert.isDefined(problemsScreen.filter)
  const rows =
    problemsScreen.filter?.rows({
      diagnostics: [],
      checked: [],
      unchecked: [{ file: 'src/a.ts', reason: 'no server for .ts' }],
      truncated: false,
    }) ?? []
  const detail = rows.find(row => row.key === 'unchecked:src/a.ts')?.detail ?? ''
  assert.notInclude(detail, '`code-intel`')
  assert.include(detail, '`notre config get code-intel.servers`')
  for (const match of detail.matchAll(/`([^`]+)`/g)) assert.isTrue(match[1]?.startsWith('notre '))
})
