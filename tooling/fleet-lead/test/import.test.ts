import { assert, describe, it } from '@effect/vitest'
import { bookmarkGlobArgument } from '../import.ts'

describe('bookmark glob arguments', () => {
  it('quotes glob metacharacters and escapes literal strings', () => {
    assert.equal(bookmarkGlobArgument({ glob: 'd?-*' }), 'glob:"d?-*"')
    assert.equal(bookmarkGlobArgument({ glob: 'a"b\\c' }), 'glob:"a\\"b\\\\c"')
    assert.equal(bookmarkGlobArgument({ glob: 'x\ny' }), 'glob:"x\\ny"')
  })
})
