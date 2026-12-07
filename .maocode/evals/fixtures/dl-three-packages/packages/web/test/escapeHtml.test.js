import assert from 'node:assert/strict'
import { test } from 'node:test'
import { escapeHtml } from '../src/escapeHtml.js'

test('escapeHtml', () => {
  assert.deepStrictEqual(escapeHtml('<a href="x">&</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;')
})
