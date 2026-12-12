import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatUserName } from '../src/names.js'
import { invoiceLine } from '../src/invoice.js'
import { receiptLine } from '../src/receipt.js'
import { profileLine } from '../src/profile.js'
import { badgeLine } from '../src/badge.js'
import { emailLine } from '../src/email.js'
import { slackLine } from '../src/slack.js'
import { reportLine } from '../src/report.js'
import { auditLine } from '../src/audit.js'
import { exportLine } from '../src/export.js'
import { searchLine } from '../src/search.js'
import { adminLine } from '../src/admin.js'
import { billingLine } from '../src/billing.js'

const ada = { first: 'Ada', last: 'Lovelace' }

test('formats a name', () => {
  assert.equal(formatUserName(ada), 'Ada Lovelace')
})

test('every line uses it', () => {
  assert.equal(invoiceLine(ada), 'invoice: Ada Lovelace')
  assert.equal(receiptLine(ada), 'receipt: Ada Lovelace')
  assert.equal(profileLine(ada), 'profile: Ada Lovelace')
  assert.equal(badgeLine(ada), 'badge: Ada Lovelace')
  assert.equal(emailLine(ada), 'email: Ada Lovelace')
  assert.equal(slackLine(ada), 'slack: Ada Lovelace')
  assert.equal(reportLine(ada), 'report: Ada Lovelace')
  assert.equal(auditLine(ada), 'audit: Ada Lovelace')
  assert.equal(exportLine(ada), 'export: Ada Lovelace')
  assert.equal(searchLine(ada), 'search: Ada Lovelace')
  assert.equal(adminLine(ada), 'admin: Ada Lovelace')
  assert.equal(billingLine(ada), 'billing: Ada Lovelace')
})
