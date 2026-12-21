import json,glob,sys,os
def timeline(name):
    run=json.load(open(f'runs/{name}/run.json'))
    reqs=[json.load(open(f)) for f in sorted(glob.glob(f'runs/{name}/cap/req-*.json'))]
    posts=[r for r in reqs if r.get('method')=='POST']
    print(f"== {name}: wall {run['wall']:.2f}s exit {run['exit']} rss {run['rss']/1048576:.0f} MB, {len(posts)} posts")
    prev=run['started']
    for r in posts:
        call=r.get('call',{})
        arg=json.dumps(call.get('input',''))[:60] if call else ''
        print(f"   +{r['t']-prev:6.3f}s  {r.get('kind'):5} step {r.get('step','-')}  {r['bytes']:6d} B  -> {call.get('name','text'):6} {arg}")
        prev=r.get('done',r['t'])
    print(f"   +{run['started']+run['wall']-prev:6.3f}s  exit")
for n in sys.argv[1:]: timeline(n)
