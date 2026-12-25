import json,os,subprocess,re,sys
from pathlib import Path
D=Path('.tmp/land-study/2026-12-25').absolute()
p=Path('poc/land-reads/test')
os.chdir(D)
subprocess.run(['python3',sys.argv[1],p],check=True)
raw=(D/'linux').read_text()
logs=dict(zip(*[iter(re.split(r'^TIME (\w \w+) .*?\n',raw,flags=re.M)[1:25])]*2))
def run(x):
 return subprocess.run(['node',p/(x+'.mjs')],env=dict(PATH=os.environ['PATH'],HOME=str(D/'home')),capture_output=True).returncode
for x,items in dict(a='shared.mjs lazy.mjs data config dynamic link target copy meta -data -lazy.mjs -config',b='+folder/new -folder/item +missing +absent',c='child.sh grand.sh child nested -child -nested').items():
 assert run(x)==0
 j=json.loads((D/(x+'.test.ts.json')).read_text())
 paths=set(j['read']+j['probed']+j.get('ran',[])+j['listed'])
 for item in items.split():
  f=p/item.lstrip('+-')
  backup=f.read_bytes() if f.exists() else None
  try:
   if item=='link':
    f.unlink()
    f.symlink_to('gone')
   elif item.startswith('-'): f.unlink()
   else:f.write_text('broken')
   assert run(x)!=0,item
  finally:
   if item=='link':
    f.unlink()
    f.symlink_to('target')
   elif backup is None:f.unlink()
   else:f.write_bytes(backup)
  key=str(f.parent if f.parent.name=='folder' else f)
  hits=[key in paths,j['spawned'] or key in paths]
  for mode in ['lib','ptrace','seccomp']:
   log=logs[x+' '+mode].replace('//','/')
   hits.append(bool(re.search(re.escape(key)+r'(?=[" >\n])',log)))
  print(x,item,*map(int,hits))
 assert run(x)==0

