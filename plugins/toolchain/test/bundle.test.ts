import { describe, expect, it } from '@effect/vitest'
import { Toolchain } from '../src/toolchain.ts'

describe('bundle toolchain', () => {
  it('off a checkout a missing pnpm is optional, so the tools finding is not fail', () => {
    const rows = Toolchain.forInstallation({ requirements: Toolchain.requirements, checkout: false }).map(requirement => ({
      ...requirement,
      state: requirement.tool === 'node' ? ('installed' as const) : ('missing' as const),
      version: requirement.tool === 'node' ? '24.11.1' : null,
    }))
    expect(rows.filter(row => row.required).map(row => row.tool)).toEqual(['node'])
    expect(Toolchain.finding(rows).status).not.toBe('fail')
  })

  it('keeps pnpm required in a checkout', () => {
    expect(Toolchain.forInstallation({ requirements: Toolchain.requirements, checkout: true }).find(row => row.tool === 'pnpm')?.required).toBe(true)
  })
})
