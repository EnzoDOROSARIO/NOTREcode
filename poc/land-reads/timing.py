"""Inside box.sh: wall time of one test file, plain and recorded. timing.py <repeats> <modes> <file…>
threads = as the suite runs today; forks = one process per file; strace = forks, recorded."""
import json, os, shutil, sys, time
sys.path.insert(0, '/repo/poc/land-reads')
from faults import STRACE
import subprocess as s

temp = lambda: int(open('/tmp/temp').read()) // 1000
for f in sys.argv[3:]:
    for i in range(int(sys.argv[1]) + 1):
        modes = sys.argv[2].split(',')
        for m in modes if i % 2 else modes[::-1]:
            while temp() >= 85: time.sleep(5)
            shutil.rmtree('/tmp/log', ignore_errors=True); os.makedirs('/tmp/log')
            cmd = ['node', 'node_modules/vitest/vitest.mjs', 'run', '--project', 'unit', '--maxWorkers=1', '--pool=' + ('threads' if m == 'threads' else 'forks'), f]
            load, t = open('/proc/loadavg').read().split()[0], time.monotonic()
            r = s.run((STRACE + ['-o', '/tmp/log/t'] if m == 'strace' else []) + cmd, capture_output=True)
            print(json.dumps(dict(file=f, mode=m, run=i, ms=round(1000 * (time.monotonic() - t)), exit=r.returncode, load=float(load), temp=temp(),
                                  programs=len([1 for n in os.listdir('/tmp/log') for l in open('/tmp/log/' + n, errors='replace') if 'execve(' in l and l.endswith('= 0\n')]) if m == 'strace' else None,
                                  log_mb=round(sum(os.path.getsize('/tmp/log/' + n) for n in os.listdir('/tmp/log')) / 1e6, 1))), flush=True)
