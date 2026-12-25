"""Turns one test file's strace logs into a record, and says later whether that record still holds.

record.py make <log prefix> <root> <record.json>   after the run, on the same tree
record.py check <root> <record.json>               0 = nothing it read changed, 10 = run the test (says why)

A record that cannot be proven whole is written with `incomplete`, and check always answers "run" for it.
"""
import glob, hashlib, json, os, re, sys

QUOTED = r'"((?:[^"\\]|\\.)*)"'
LINE = re.compile(r'^(\d+\.\d+) (\w+)\((.*)$', re.S)
AT = re.compile(r'(?:AT_FDCWD|\d+)<([^>]*)>, ' + QUOTED)
CLONES = {'clone', 'clone3', 'fork', 'vfork'}
# Not test inputs: installed packages (the lockfile stands for them) and this tool's own output.
SKIP = ('node_modules',)
ALWAYS = ('pnpm-lock.yaml', 'patches')


FORMAT = 2
# Programs and libraries of the host: compared by size and time, they change with an upgrade.
MACHINE = ('/usr/', '/nix/store/', '/bin/', '/lib', '/etc/')
# The kernel's own files, and scratch space the box empties before each run.
OWN = ('/proc/', '/sys/', '/dev/', '/tmp/', '/out/')


def stamp(path):
    try:
        s = os.stat(path)
        return f'{s.st_size}:{s.st_mtime_ns}'
    except OSError:
        return 'gone'


def unescape(s):
    return s.encode('latin-1', 'backslashreplace').decode('unicode_escape').encode('latin-1', 'replace').decode('utf-8', 'surrogateescape')


def parse(prefix):
    """Every path each thread named, in order: (time, tid, kind, path). Kinds: name, list. Plus reasons for distrust."""
    events, why, children, cwd0, own = [], [], {}, {}, {}
    files = {int(f.rsplit('.', 1)[1]): f for f in glob.glob(glob.escape(prefix) + '.*')}
    if not files:
        return [], ['no log at all'], {}, None, {}
    text = {t: open(f, encoding='utf-8', errors='surrogateescape').read().split('\n') for t, f in files.items()}
    parent = {}
    for t, lines in text.items():
        last = next((l for l in reversed(lines) if l), '')
        if not re.search(r'\+\+\+ (exited with|killed by|superseded by)', last):
            why.append(f'log of {t} stops early')
        for l in lines:
            m = LINE.match(l)
            if m and m[2] in CLONES and (r := re.search(r'= (\d+)(?:<[^>]*>)?$', l)):
                parent[int(r[1])] = (t, float(m[1]))
                if int(r[1]) not in files:
                    why.append(f'child {r[1]} has no log')
    roots = [t for t in files if t not in parent]
    if len(roots) != 1:
        why.append(f'{len(roots)} processes have no known parent')
    order = sorted(files, key=lambda t: parent.get(t, (0, 0))[1])
    where = {}
    for t in order:
        # The folder a thread starts in is its parent's; a thread shares it, so any relative path without one is refused.
        here = where.get(parent.get(t, (None,))[0])
        for l in text[t]:
            m = LINE.match(l)
            if not m:
                if l and not re.match(r'^\d+\.\d+ (\+\+\+|---)', l) and 'resumed' not in l and l.strip():
                    why.append(f'line not understood: {l[:80]}')
                continue
            at, call, rest = float(m[1]), m[2], m[3]
            failed = re.search(r'= -1 E', rest)
            if call == 'io_uring_setup' and 'INJECTED' not in rest and not failed:
                why.append('io_uring: reads that no trace sees')
            if call == 'open_by_handle_at':
                why.append('open_by_handle_at: a file without a name')
            if call in ('getdents64', 'fchdir'):
                f = re.match(r'\d+<([^>]*)>', rest)
                if not f:
                    why.append(f'{call} on an unknown folder')
                elif call == 'fchdir':
                    here = f[1]
                else:
                    events.append((at, t, 'list', f[1]))
                continue
            if call == 'connect':
                port, ip = re.search(r'sin6?_port=htons\((\d+)\)', rest), re.search(r'inet_(?:addr|pton)\((?:AF_INET6, )?"([^"]*)"', rest)
                sock = re.search(r'sun_path="([^"]*)"', rest)
                if ip and (port and port[1] == '53' or not re.match(r'127\.|::1$|::ffff:127\.', ip[1])):
                    why.append('network: ' + ip[1])
                elif sock and not failed and not sock[1].startswith(('/tmp/', '/repo/')):
                    why.append('talks to a program outside: ' + sock[1])
                continue
            if call in ('exit_group', 'exit', 'wait4', 'waitid', 'kill', 'tgkill', 'tkill', 'pidfd_open', 'pidfd_send_signal', 'rt_sigqueueinfo', 'rt_tgsigqueueinfo') or call in CLONES:
                continue
            for folder, name in AT.findall(rest):
                here_at = unescape(folder)
                if 'AT_FDCWD<' in rest:
                    here = re.search(r'AT_FDCWD<([^>]*)>', rest)[1]
                if name == '':
                    continue
                events.append((at, t, 'name', os.path.normpath(os.path.join(here_at, unescape(name)))))
            if not AT.search(rest) and (q := re.match(QUOTED, rest)):
                name = unescape(q[1])
                if not name.startswith('/'):
                    if here is None:
                        why.append(f'{call} of a relative path, folder unknown: {name[:60]}')
                        continue
                    name = os.path.join(here, name)
                events.append((at, t, 'name', os.path.normpath(name)))
                if call == 'chdir' and not failed:
                    here = os.path.normpath(name)
            # What the kernel really opened, behind any link.
            if r := re.search(r'= \d+<(/[^>]*)>$', rest):
                events.append((at, t, 'name', unescape(r[1])))
        where[t] = here
    return sorted(events), why, parent, (roots[0] if len(roots) == 1 else None), text


def shape(path, listed):
    """What a test could learn from this path. A name that is not there is a fact too."""
    if os.path.islink(path):
        return 'link ' + os.readlink(path) + ' > ' + (shape(os.path.realpath(path), listed) if os.path.exists(path) else 'gone')
    if os.path.isdir(path):
        return 'folder ' + hashlib.sha256('\n'.join(sorted(os.listdir(path))).encode('utf-8', 'surrogateescape')).hexdigest() if listed else 'folder'
    if os.path.isfile(path):
        with open(path, 'rb') as f:
            return f'file {os.stat(path).st_mode & 0o111:o} ' + hashlib.sha256(f.read()).hexdigest()
    return 'other' if os.path.exists(path) else 'missing'


def inside(path, root):
    if path == root:
        return '.'
    if not path.startswith(root + '/'):
        return None
    rel = path[len(root) + 1:]
    return None if any(p in SKIP for p in rel.split('/')) else rel


def make(prefix, root, out):
    parsed = parse(prefix)
    events, why, parent = parsed[0], parsed[1], parsed[2]
    # The runner is the first process; its workers are the processes (not threads) it forks for tests.
    text = parsed[4] if len(parsed) > 4 else {}
    workers = {t: next(float(l.split(' ', 1)[0]) for l in ls if 'execve(' in l and ' = 0' in l)
               for t, ls in text.items() if any('execve(' in l and '/workers/forks' in l and l.rstrip().endswith(' = 0') for l in ls[:8])}
    first = min(workers.values(), default=None)
    # strace says so itself when it could not write a line (a full disk) or lost a process.
    if os.path.exists(prefix + '-stderr') and (said := re.search(r'^strace: .*', open(prefix + '-stderr').read(), re.M)):
        why.append(said[0])
    names, lists, dropped, outside = set(), set(), set(), {}
    runner = next((l for l in text.get(parsed[3], []) if 'execve(' in l), '') if len(parsed) > 4 else ''
    tests = set(re.findall(r'"([^"]*\.test\.tsx?)"', runner))
    if len(tests) != 1:
        why.append(f'{len(tests)} test files in one run: no trace says which of them read a path')
    for at, _t, kind, path in events:
        rel = inside(path, root)
        if rel is None:
            # Installed packages, the box's own scratch and the kernel's files are no input. Everything else outside is one, absent files too.
            if path.startswith(root + '/') or (path + '/').startswith(OWN) or kind == 'name' and os.path.isdir(path):
                continue
            if (path + '/').startswith(MACHINE) or not os.path.lexists(path):
                outside[path] = stamp(path)  # A folder's time changes with its entries.
            else:
                why.append('reads outside the checkout: ' + path)
            continue
        if rel.split('/')[0] == '.git':
            why.append('reads .git: the history is an input')
            continue
        if kind == 'name':
            names.add(rel)
        elif first is None or at >= first:
            lists.add(rel)
        else:
            dropped.add(rel)  # Vitest looking for test files, before any worker exists.
    if first is None:
        why.append('no test worker seen')
    names |= {p for p in ALWAYS if os.path.lexists(os.path.join(root, p))}
    # A link on the way to a file is an input of its own.
    for rel in list(names):
        parts = rel.split('/')
        for i in range(1, len(parts)):
            if os.path.islink(os.path.join(root, *parts[:i])):
                names.add('/'.join(parts[:i]))
    record = {'format': FORMAT, 'test': sorted(tests), 'outside': outside, 'incomplete': sorted(set(why)), 'workers': len(workers), 'discovery': len(dropped),
              'paths': {p: shape(os.path.join(root, p), p in lists) for p in sorted(names | lists)}, 'listed': sorted(lists)}
    json.dump(record, open(out, 'w'), indent=0)
    n = list(record['paths'].values())
    print(f"files={sum('file' in v for v in n)} missing={n.count('missing')} listed={len(lists)} discovery={len(dropped)} workers={len(workers)} incomplete={record['incomplete'][:3]}")


def check(root, path):
    try:
        record = json.load(open(path))
        listed, paths = set(record['listed']), record['paths']
        if record['format'] != FORMAT:
            print('run: record of another recorder version'); return 10
        if record['incomplete']:
            print('run: incomplete record:', record['incomplete'][0]); return 10
        if not paths:
            print('run: empty record'); return 10
    except Exception as e:
        print('run: no usable record:', type(e).__name__); return 10
    for p, was in paths.items():
        if shape(os.path.join(root, p), p in listed) != was:
            print('run:', p); return 10
    for p, was in record['outside'].items():
        if stamp(p) != was:
            print('run: machine:', p); return 10
    print('skip'); return 0


if __name__ == '__main__':
    if sys.argv[1] == 'make':
        make(*sys.argv[2:5])
    else:
        sys.exit(check(*sys.argv[2:4]))
