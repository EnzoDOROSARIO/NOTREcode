"""Runs inside box.sh: records each test under Vitest, then plants faults one at a time and asks the record.

faults.py toy|real|tamper     a fault that breaks the test while the record says "skip" is a WRONG SKIP
"""
import json, os, shutil, subprocess as s, sys, time
sys.path.insert(0, '/repo/poc/land-reads')
import record

T = 'poc/land-reads/test/'
STRACE = ['strace', '-s', '400', '--seccomp-bpf', '-ff', '-ttt', '-y', '-e',
          'trace=%file,%process,getdents64,fchdir,io_uring_setup,open_by_handle_at,connect', '-e', 'inject=io_uring_setup:error=ENOSYS']


def vitest(f, trace=None):
    cmd = ['node', 'node_modules/vitest/vitest.mjs', 'run', '--project', 'unit', '--pool=forks', '--maxWorkers=1', f]
    r = s.run((STRACE + ['-o', trace] if trace else []) + cmd, capture_output=True, text=True)
    if trace and os.path.dirname(trace) != '/small': open(trace + '-stderr', 'w').write(r.stderr)
    return r


def rec(f):
    d = '/tmp/log-' + os.path.basename(f)
    shutil.rmtree(d, ignore_errors=True); os.makedirs(d)
    t = time.monotonic(); r = vitest(f, d + '/t')
    if r.returncode:
        print('RED WITHOUT A FAULT', f, r.stdout[-1500:]); return None
    out = d + '.json'
    print(f, f'{time.monotonic() - t:.1f}s', end=' '); record.make(d + '/t', '/repo', out)
    shutil.copy(out, '/out/' + os.path.basename(f) + '.json')
    return out


def plant(path, how):
    """Changes one path, returns what undoes it."""
    link, was = os.path.islink(path), None
    if link: was = os.readlink(path); os.unlink(path)
    elif os.path.exists(path): was = open(path, 'rb').read(); mode = os.stat(path).st_mode
    def undo():
        if os.path.lexists(path): os.unlink(path)
        if link: os.symlink(was, path)
        elif was is not None: open(path, 'wb').write(was); os.chmod(path, mode)
        for d in made: shutil.rmtree(d)
    made = []
    if link: os.symlink(how, path)
    elif how is None: os.unlink(path)
    else:
        d = os.path.dirname(path)
        if d and not os.path.isdir(d):
            top = d
            while not os.path.isdir(os.path.dirname(top)): top = os.path.dirname(top)
            os.makedirs(d); made.append(top)
        if was is not None: os.unlink(path)
        open(path, 'wb').write(how if isinstance(how, bytes) else how.encode())
        if was is not None: os.chmod(path, mode)
    return undo


def ask(out):
    p = s.run(['python3', '-I', '/repo/poc/land-reads/record.py', 'check', '/repo', out], capture_output=True, text=True)
    return p.stdout.strip() or 'crash'


def judge(out, name, path, how, red):
    undo = plant(path, how)
    try: answer, broken = ask(out), red()
    finally: undo()
    verdict = 'WRONG SKIP' if broken and answer == 'skip' else 'ok' if broken else 'harmless, ' + ('carried' if answer == 'skip' else 'ran anyway')
    print(f'{verdict:22} {name:34} -> {answer[:110]}', flush=True)
    return verdict


BAD = 'export default "broken"'
TOY = {
    'a': [('shared module', 'shared.mjs', BAD), ('lazy module', 'lazy.mjs', BAD), ('data file', 'data', 'no'), ('configuration', 'config', 'no'),
          ('promise read', 'dynamic', 'no'), ('link moved', 'link', 'gone'), ('link target', 'target', 'no'), ('copied file', 'copy', 'no'),
          ('stat only', 'meta', 'longer'), ('data deleted', 'data', None), ('module deleted', 'lazy.mjs', None), ('config deleted', 'config', None)],
    'b': [('new file in listed folder', 'folder/new', 'x'), ('listed file deleted', 'folder/item', None), ('missing file appears', 'missing', 'x'),
          ('stat-missing file appears', 'absent', 'x')],
    'c': [('child script', 'child.sh', 'exit 3'), ('grandchild script', 'grand.sh', 'exit 3'), ('child data', 'child', 'no'), ('grandchild data', 'nested', 'no'),
          ('child data deleted', 'child', None), ('grandchild data deleted', 'nested', None)],
    'd': [('new tool.ts wins over tool.js', 'tool.ts', 'no'), ('new pick.js wins over pick.ts', 'pick.js', BAD), ('new pick.mjs wins over pick.ts', 'pick.mjs', BAD),
          ('direct kernel read', 'native-input', 'y'), ('native program replaced', 'native', '#!/bin/sh\nexit 3\n')],
}


TOY['e'] = [('.ts program started elsewhere', 'prog.ts', 'process.exit(1)'), ('module of that program', 'prog-lib.ts', "export const answer = 'no'")]
TOY['g'] = [('new folder in a Vite glob', 'globbed/two/meta.ts', BAD), ('globbed file changed', 'globbed/one/meta.ts', BAD), ('globbed file deleted', 'globbed/one/meta.ts', None)]
TOY['o'] = [('missing file outside appears', '/outside-file', 'x'),
            ('Vitest configuration', '../../../vitest.config.ts', BAD), ('module of the configuration', '../../../tooling/vitest/cache-key.ts', BAD)]
TOY['h2'] = [('value kept in the worker', 'kept', 'no')]


def tamper():
    """Damages the evidence. Every line must say run."""
    f, d, out = T + 'c.test.ts', '/tmp/log-c.test.ts', '/tmp/x.json'
    good = rec(f); print('   untouched ->', ask(good))
    logs = sorted(n for n in os.listdir(d) if n.startswith("t.")); size = lambda n: os.path.getsize(f'{d}/{n}')
    root = min(logs, key=lambda n: int(n[2:]))
    child = next(n for n in logs if 'child.sh' in open(f'{d}/{n}', errors='replace').read() and 'execve("/usr/bin/sh"' in open(f'{d}/{n}', errors='replace').read())
    def again(name, change):
        c = '/tmp/copy'; shutil.rmtree(c, ignore_errors=True); shutil.copytree(d, c); change(c)
        try: record.make(c + '/t', '/repo', out)
        except Exception as e:
            print('   recorder failed:', type(e).__name__); os.path.exists(out) and os.unlink(out)
        a = ask(out); print(f'{"WRONG SKIP" if a == "skip" else "ok":10} {name:30} -> {a}')
    def cut(p, n): b = open(p, 'rb').read(); open(p, 'wb').write(b[:n])
    again('no logs', lambda c: [os.unlink(f'{c}/{n}') for n in logs])
    again('log of the shell child lost', lambda c: os.unlink(f'{c}/{child}'))
    again('log of the runner lost', lambda c: os.unlink(f'{c}/{root}'))
    again('child log cut in half', lambda c: cut(f'{c}/{child}', size(child) // 2))
    again('runner log cut in half', lambda c: cut(f'{c}/{root}', size(root) // 2))
    again('child log empty', lambda c: cut(f'{c}/{child}', 0))
    again('garbled line', lambda c: open(f'{c}/{child}', 'r+b').write(b'#' * 40))
    def one(c):
        p = f'{c}/{child}'; ls = open(p).read().split('\n'); i = next(i for i, l in enumerate(ls) if 'nested' in l or 'child.sh' in l and 'open' in l)
        open(p, 'w').write('\n'.join(ls[:i] + ls[i + 1:]))
    again('one line removed from the middle', one)
    # strace itself shot halfway
    shutil.rmtree('/tmp/k', ignore_errors=True); os.makedirs('/tmp/k')
    p = s.Popen(STRACE + ['-o', '/tmp/k/t', 'node', 'node_modules/vitest/vitest.mjs', 'run', '--project', 'unit', '--pool=forks', '--maxWorkers=1', f], stdout=s.DEVNULL, stderr=s.DEVNULL)
    time.sleep(1.2); p.kill(); p.wait(); record.make('/tmp/k/t', '/repo', out); print('ok' if ask(out) != 'skip' else 'WRONG SKIP', 'recorder killed ->', ask(out))
    for name, text in [('record half written', open(good).read()[:900]), ('record empty', '{}'), ('older recorder', open(good).read().replace('"format": 2', '"format": 1'))]:
        open(out, 'w').write(text); print('ok' if ask(out) != 'skip' else 'WRONG SKIP', name, '->', ask(out))
    print('no record ->', ask('/tmp/none.json'))
    for f in ['n']: o = rec(T + f + '.test.ts'); print('network ->', ask(o))
    # Two files in one worker.
    shutil.rmtree('/tmp/two', ignore_errors=True); os.makedirs('/tmp/two')
    s.run(STRACE + ['-o', '/tmp/two/t', 'node', 'node_modules/vitest/vitest.mjs', 'run', '--project', 'unit', '--pool=forks', '--maxWorkers=1', T + 'h1.test.ts', T + 'h2.test.ts'], capture_output=True)
    print('opens of the kept file with two tests:', sum(open('/tmp/two/' + n, errors='replace').read().count('/test/kept"') for n in os.listdir('/tmp/two')))
    record.make('/tmp/two/t', '/repo', out); print('two tests in one worker ->', ask(out))


def full():
    """The one natural way to lose lines: the log's disk fills up. /small is a tmpfs of 2 MB."""
    f = T + 'c.test.ts'
    r = vitest(f, '/small/t'); print('disk full: exit', r.returncode, 'strace says:', r.stderr.strip()[:200])
    record.make('/small/t', '/repo', '/tmp/x.json'); print('disk full ->', ask('/tmp/x.json'))


def scramble(f):
    """The strong check: ruin every checkout file the record does not hold, add a file to every folder it did not list. The test must stay green."""
    out = rec(f)
    if not out: return
    r = json.load(open(out)); print('   untouched ->', ask(out))
    if r['incomplete']: print('   always run:', r['incomplete'][:3]); 
    known, listed, ruined, added = set(r['paths']), set(r['listed']), 0, 0
    behind = {os.path.relpath(os.path.realpath(p), '/repo') for p in known}
    for top, dirs, files in os.walk('.'):
        dirs[:] = [d for d in dirs if d not in ('node_modules', '.git', '.tmp', '.notrecode') and not os.path.islink(os.path.join(top, d))]
        rel = os.path.relpath(top)
        for n in files:
            p = os.path.normpath(os.path.join(rel, n))
            if p in known or p in behind or os.path.islink(p) or p.startswith('poc/land-reads/') and p.endswith('.py'): continue
            os.unlink(p); open(p, 'w').write('ruined )('); ruined += 1
        if rel not in listed and os.path.normpath(os.path.join(rel, 'planted.ts')) not in known:
            open(os.path.join(rel, 'planted.ts'), 'w').write('ruined )('); added += 1
    a, v = ask(out), vitest(f)
    print(f'{"HOLDS" if v.returncode == 0 else "RECORD MISSES SOMETHING"} {f}: ruined {ruined}, added {added}, record says {a}, test {"green" if v.returncode == 0 else "RED"}')
    if v.returncode: print(v.stdout[-1200:], v.stderr[-600:])


def toy(names):
    n = []
    for x in names:
        f = T + x + '.test.ts'
        if not (out := rec(f)): continue
        print('   untouched ->', ask(out))
        red = lambda: vitest(f).returncode != 0
        for name, p, how in TOY[x]: n.append(judge(out, name, p if p[0] == '/' else T + p, how, red))
        # What must NOT force a run: the November failure.
        for name, p, how in [('another test file edited', T + ('b' if x == 'a' else 'a') + '.test.ts', 'broken'),
                             ('a new test file elsewhere', 'packages/kernel/test/new-one.test.ts', 'x'), ('a document edited', 'README.md', 'x')]:
            undo = plant(p, how); print(f'{"control":22} {name:34} -> {ask(out)}'); undo()
    print('faults', len(n), 'wrong skips', n.count('WRONG SKIP'))


if __name__ == '__main__':
    if sys.argv[1] == 'toy': toy(sys.argv[2:])
    elif sys.argv[1] == 'tamper': tamper()
    elif sys.argv[1] == 'full': full()
    elif sys.argv[1] == 'record':
        for f in sys.argv[2:]: rec(f)
    else:
        for f in sys.argv[2:]: scramble(f)
