import assert from 'node:assert/strict'
import test from 'node:test'
import { makeCache } from '../src/cache.js'

const clock = start => {
  let time = start
  return {
    now: () => time,
    advance: ms => {
      time += ms
    },
  }
}

test('an entry past its time to live is gone', () => {
  const time = clock(1_000)
  const cache = makeCache({ ttlMs: 1_000, max: 2, now: time.now })
  cache.set('a', 1)
  time.advance(1_001)
  assert.equal(cache.get('a'), undefined)
})

test('a fresh entry is still there', () => {
  const time = clock(0)
  const cache = makeCache({ ttlMs: 1_000, max: 2, now: time.now })
  cache.set('a', 1)
  assert.equal(cache.get('a'), 1)
})
