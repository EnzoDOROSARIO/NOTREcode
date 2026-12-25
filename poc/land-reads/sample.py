from pathlib import Path
import sys
p=Path(sys.argv[1])
p.mkdir(parents=True,exist_ok=True)
(p/'folder').mkdir(exist_ok=True)
for f in 'data config dynamic child nested folder/item meta target copy'.split(): (p/f).write_text('ok')
if not (p/'link').exists(): (p/'link').symlink_to('target')
for f in ['shared','lazy']: (p/(f+'.mjs')).write_text('export default "ok"')
(p/'pick.ts').write_text('export default "ok"'); (p/'tool.js').write_text('ok'); (p/'native-input').write_text('x')
# Cases beyond the fs calls: a program named in one module and started in another, a Vite glob, a value kept in the worker.
(p/'names.ts').write_text("export const program = '%s/prog.ts'" % p)
(p/'start.ts').write_text("import { execFileSync } from 'child_process'; export const start = (x) => execFileSync('node', [x], { encoding: 'utf8' })")
(p/'prog.ts').write_text("import { answer } from './prog-lib.ts'; process.stdout.write(answer)")
(p/'prog-lib.ts').write_text("export const answer = 'ok'")
(p/'globbed'/'one').mkdir(parents=True, exist_ok=True)
(p/'globbed'/'one'/'meta.ts').write_text("export default 'ok'")
(p/'kept').write_text('ok')
(p/'keep.ts').write_text("import fs from 'fs'; export const kept = () => (globalThis.__kept ??= fs.readFileSync('%s/kept', 'utf8'))" % p)
for n, code in dict(
  e="import { program } from './names.ts'; import { start } from './start.ts'; it('e', () => { if (start(program) !== 'ok') throw Error() })",
  g="const all = import.meta.glob('./globbed/*/meta.ts', { eager: true }); it('g', () => { if (Object.keys(all).length !== 1 || Object.values(all)[0].default !== 'ok') throw Error() })",
  h1="import { kept } from './keep.ts'; it('h1', () => { if (kept() !== 'ok') throw Error() })",
  h2="import { kept } from './keep.ts'; it('h2', () => { if (kept() !== 'ok') throw Error() })",
  o="import fs from 'fs'; it('o', () => { if (fs.existsSync('/outside-file')) throw Error() })",
  n="import net from 'net'; it('n', () => new Promise(ok => { const s = net.connect(80, '192.0.2.1'); s.on('error', ok); s.on('connect', ok) }))",
).items(): (p/(n+'.test.ts')).write_text("import { it } from 'vitest'; " + code)
(p/'child.sh').write_text('cat "$1/child"; sh "$1/grand.sh" "$1"')
(p/'grand.sh').write_text('cat "$1/nested"')
for name,body in dict(a="""for(const f of ['data','config','link']) check(fs.readFileSync(d+f,'utf8'))
check(await fs.promises.readFile(d+'dynamic','utf8'))
check((await import('./lazy.mjs')).default)
fs.copyFileSync(d+'copy',d+'out')
check(fs.readFileSync(d+'out','utf8'))
if(fs.statSync(d+'meta').size!==2) throw Error()""",
b="""if(fs.readdirSync(d+'folder').join()!=='item'||fs.existsSync(d+'missing')||fs.statSync(d+'absent',{throwIfNoEntry:false})) throw Error()""",
c="""check(execFileSync('sh',[d+'child.sh',d],{encoding:'utf8'}),'okok')""",
d="""check((await import('./pick')).default)
check(fs.readFileSync(d+(fs.existsSync(d+'tool.ts')?'tool.ts':'tool.js'),'utf8'))
execFileSync('./native',{cwd:d})""").items():
 code=f"""import fs from 'fs'
import {{execFileSync}} from 'child_process'
import shared from './shared.mjs'
const d='{p}/'
const check=(x,y='ok')=>{{if(x!==y) throw Error(x)}}
async function probe(){{
check(shared)
{body}
}}
"""
 (p/(name+'.test.ts')).write_text(code+"import {it} from 'vitest'; it('probe',probe)")
 (p/(name+'.mjs')).write_text(code+"await probe()")

