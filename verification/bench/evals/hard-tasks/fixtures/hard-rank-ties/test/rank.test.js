import assert from 'node:assert/strict'
import test from 'node:test'
import { rank } from '../src/rank.js'

const entry = (name, points, wins = 0, extra = {}) => ({ name, points, wins, ...extra })

test('the most points ranks first', () => {
  assert.deepEqual(
    rank([entry('a', 3), entry('b', 9)]).map(one => one.name),
    ['b', 'a'],
  )
})

test('equal points rank by wins, then by name', () => {
  const ranked = rank([entry('zoe', 10, 2), entry('amy', 10, 2), entry('bob', 10, 5)])
  assert.deepEqual(
    ranked.map(one => one.name),
    ['bob', 'amy', 'zoe'],
  )
})

test('a disqualified entry is left out, and points are rounded to two decimals', () => {
  const ranked = rank([entry('a', 1.006), entry('b', 2.004, 0, { disqualified: true })])
  assert.deepEqual(
    ranked.map(one => [one.name, one.points]),
    [['a', 1.01]],
  )
})
