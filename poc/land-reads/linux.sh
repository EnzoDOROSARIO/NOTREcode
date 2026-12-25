set -eu
gcc -shared -fPIC poc/land-reads/probe.c -ldl -o /work/probe.so
python3 - <<'PY'
import time,subprocess,os
for i in range(5):
 for x in 'abc':
  for m in ['base','lib','ptrace','seccomp'][::1 if i%2==0 else -1]:
   if int(open('/temp').read())>=80000:raise SystemExit('hot')
   cmd=['node','poc/land-reads/test/'+x+'.mjs']
   env=dict(os.environ)
   if m=='lib':env['LD_PRELOAD']='/work/probe.so'
   if m in ['ptrace','seccomp']:cmd=['strace','-f','-yy','-e','trace=%file,getdents64']+(['--seccomp-bpf'] if m=='seccomp' else [])+cmd
   t=time.monotonic()
   r=subprocess.run(cmd,env=env,capture_output=True)
   print('TIME',x,m,round((time.monotonic()-t)*1000,2),r.returncode,flush=True)
   if not i or r.returncode:print(r.stderr.decode(),flush=True)
PY
