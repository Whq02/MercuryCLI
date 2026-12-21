"""mdtable.py LABEL:PASSES:ARM ...: one markdown row per arm: runs, solved, dollars a run, requests, input, written, read, output, wall, memory."""
import json,glob,sys,collections,statistics,os
R=os.environ.get('REAL_RUNS','/Volumes/BIWIN/quicksilver-scratch/tmp/R2/real/runs')+'/'
print('| arm | runs | solved | dollars a run | requests | plain input | written | read | output | wall s (median) | memory MiB (median) |')
print('|---|---|---|---|---|---|---|---|---|---|---|')
for spec in sys.argv[1:]:
    label,passes,arm=spec.split(':')
    tot=collections.Counter(); n=0; walls=[]; mem=[]
    for p in passes.split(','):
        for run in sorted(glob.glob(R+p+'-*-'+arm)):
            fs=sorted(glob.glob(run+'/cap/req-*.json'))
            if not fs or not os.path.exists(run+'/result.json'): continue
            res=json.load(open(run+'/result.json')); n+=1
            tot['solved']+=1 if res.get('solved') else 0
            walls.append(res.get('wall',0))
            pk=res.get('peak_kib') or {}
            if pk.get('own'): mem.append(pk['own']/1024)
            for f in fs:
                d=json.load(open(f)); u=d.get('usage') or {}
                tot['req']+=1; tot['in']+=u.get('input_tokens',0); tot['w']+=u.get('cache_creation_input_tokens',0); tot['rd']+=u.get('cache_read_input_tokens',0); tot['out']+=u.get('output_tokens',0); tot['cost']+=d.get('cost') or 0
    if not n: print(f'| {label} | 0 | | | | | | | | | |'); continue
    print(f"| {label} | {n} | {tot['solved']} | {tot['cost']/n:.4f} | {tot['req']/n:.2f} | {tot['in']/n:.0f} | {tot['w']/n:,.0f} | {tot['rd']/n:,.0f} | {tot['out']/n:,.0f} | {statistics.median(walls):.0f} | {statistics.median(mem):.0f} |" if mem else f"| {label} | {n} | {tot['solved']} | {tot['cost']/n:.4f} | {tot['req']/n:.2f} | {tot['in']/n:.0f} | {tot['w']/n:,.0f} | {tot['rd']/n:,.0f} | {tot['out']/n:,.0f} | {statistics.median(walls):.0f} | |")
