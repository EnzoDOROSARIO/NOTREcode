#!/bin/sh
# Reference solution: join members, teams and invoices into report.json.
cat > .solve.mjs <<'JS'
import fs from 'node:fs'

const read = path => JSON.parse(fs.readFileSync(path, 'utf8'))
const names = files => files.map(name => read(`data/members/${name}`))
const teams = read('data/teams.json')
const members = names(fs.readdirSync('data/members')).sort((left, right) => left.id.localeCompare(right.id))
const invoices = fs.readdirSync('data/invoices').map(name => read(`data/invoices/${name}`))
const teamName = new Map(teams.map(team => [team.id, team.name]))
const known = new Map(members.map(member => [member.id, member]))
const centsByMember = new Map()
const errors = []
for (const invoice of invoices) {
  const member = known.get(invoice.member)
  if (member === undefined) errors.push({ invoice: invoice.id, reason: 'unknown-member' })
  else centsByMember.set(member.id, (centsByMember.get(member.id) ?? 0) + invoice.cents)
}
const rows = members.map(member => ({ member: member.id, team: teamName.get(member.team) ?? null, cents: centsByMember.get(member.id) ?? 0 }))
const byTeam = new Map()
for (const row of rows) {
  if (row.team === null) continue
  byTeam.set(row.team, (byTeam.get(row.team) ?? 0) + row.cents)
}
const report = {
  teams: [...byTeam].map(([team, cents]) => ({ team, cents })).sort((left, right) => (left.team < right.team ? -1 : left.team > right.team ? 1 : 0)),
  members: rows,
  errors: errors.sort((left, right) => (left.invoice < right.invoice ? -1 : left.invoice > right.invoice ? 1 : 0)),
}
fs.writeFileSync('report.json', `${JSON.stringify(report, null, 2)}\n`)
const total = report.teams.reduce((sum, row) => sum + row.cents, 0)
const share = cents => `${(Math.round((cents / total) * 1000) / 10).toFixed(1)}%`
const lines = ['| Team | Cents | Share |', '| --- | ---: | ---: |', ...report.teams.map(row => `| ${row.team} | ${row.cents} | ${share(row.cents)} |`), `| Total | ${total} | 100.0% |`]
fs.writeFileSync('summary.md', `${lines.join('\n')}\n`)
JS
node .solve.mjs && rm .solve.mjs
