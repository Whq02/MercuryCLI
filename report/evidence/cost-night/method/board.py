"""board.py PASS[,PASS] ARM...: per arm, dollars a run, requests, tokens, shell calls by kind, solved, wall, peak memory."""
import json,glob,sys,collections,statistics
import os
R=os.environ.get('REAL_RUNS','/Volumes/BIWIN/quicksilver-scratch/tmp/R2/real/runs')+'/'
SHELL=('Bash','bash','shell')
def kind(c):
    c=c.strip()
    if 'pytest' in c or 'unittest' in c or 'python -m' in c and 'test' in c: return 'test'
    if c.startswith('git') or ' git ' in c or c.startswith('cd ') and ' git ' in c: return 'git'
    if any(w in c for w in ('grep','cat ','sed ','head ','tail ','ls','find ','rg ','awk','wc ')): return 'read/search'
    return 'other'
def one(run):
    fs=sorted(glob.glob(run+'/cap/req-*.json'))
    if not fs or not glob.glob(run+'/result.json'): return None
    res=json.load(open(run+'/result.json'))
    t=collections.Counter()
    for f in fs:
        d=json.load(open(f)); u=d.get('usage') or {}
        t['req']+=1; t['in']+=u.get('input_tokens',0); t['w']+=u.get('cache_creation_input_tokens',0); t['rd']+=u.get('cache_read_input_tokens',0); t['out']+=u.get('output_tokens',0); t['cost']+=d.get('cost') or 0
        if d.get('kind')!='main': t['side']+=1
    msgs=json.load(open(fs[-1]))['body'].get('messages',[])
    last=json.load(open(fs[-1])).get('answer') or []
    for m in msgs+[{'role':'assistant','content':last}]:
        if m['role']=='assistant' and isinstance(m['content'],list):
            for b in m['content']:
                if b.get('type')=='tool_use':
                    n=b['name']; t['call:'+n.lower()]+=1
                    if n in SHELL: t['shell:'+kind(b['input'].get('command',''))]+=1
    t['solved']=1 if res.get('solved') else 0
    t['wall']=res.get('wall',0)
    pk=res.get('peak_kib') or {}
    if pk: t['own_mib']=pk.get('own',0)/1024; t['tree_mib']=pk.get('tree',0)/1024; t['has_mem']=1
    return t
def table(passes,arm):
    runs=[r for p in passes for r in sorted(glob.glob(R+p+'-*-'+arm))]
    per=[x for x in (one(r) for r in runs) if x]
    if not per: return None
    n=len(per); tot=collections.Counter()
    for x in per: tot.update(x)
    bypass=collections.defaultdict(list)
    for p in passes:
        rs=[one(r) for r in sorted(glob.glob(R+p+'-*-'+arm))]
        rs=[x for x in rs if x]
        if rs: bypass[p]=sum(x['cost'] for x in rs)/len(rs)
    mem=[x for x in per if x.get('has_mem')]
    return n,tot,bypass,mem
passes=sys.argv[1].split(',')
for arm in sys.argv[2:]:
    got=table(passes,arm)
    if not got: print(arm,'no runs'); continue
    n,tot,bypass,mem=got
    calls={k[5:]:round(v/n,2) for k,v in sorted(tot.items()) if k.startswith('call:')}
    shell={k[6:]:round(v/n,2) for k,v in sorted(tot.items()) if k.startswith('shell:')}
    memtxt=f" own {statistics.median([x['own_mib'] for x in mem]):.0f} MiB tree {statistics.median([x['tree_mib'] for x in mem]):.0f} MiB (median of {len(mem)})" if mem else ''
    print(f"{arm}: {n} runs solved {tot['solved']} | $ {tot['cost']/n:.4f} a run | req {tot['req']/n:.2f} (side {tot['side']}) | in {tot['in']/n:.0f} written {tot['w']/n:.0f} read {tot['rd']/n:.0f} out {tot['out']/n:.0f} | wall {tot['wall']/n:.1f}s{memtxt}")
    print('   passes $/run:', {p:round(v,4) for p,v in bypass.items()})
    print('   calls/run:', calls, ' shell/run:', shell)
