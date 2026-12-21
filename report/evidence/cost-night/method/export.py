"""export.py OUT PASS...: one line a run of every named pass (tab-separated), from the relay's recordings and result.json."""
import json,glob,sys,os
R='/Volumes/BIWIN/quicksilver-scratch/tmp/R2/real/runs/'
BIN='/Volumes/BIWIN/quicksilver-scratch/tmp/R2/real/bin/'
ARMBIN={}
src=open('/Volumes/BIWIN/quicksilver-scratch/tmp/R2/real/real.py').read()
import re
m=re.search(r'BINS = (\{.*?\})\n',src,re.S); bins=eval(m.group(1))
m=re.search(r'ARMS = (\{.*?\})\n',src,re.S); arms=eval(m.group(1))
def rev(arm):
    if arms.get(arm)!='ours': return {'omp':'omp 19.8.6','opencode':'opencode 2.6.6','today':"today's 1.1.9"}.get(arms.get(arm),'')
    b=bins.get(arm,'quicksilver-C')
    for p in (BIN+b+'.rev','/Users/user/r2rig/bin/'+b+'.rev'):
        if os.path.exists(p): return 'ours '+open(p).read().strip()
    return 'ours '+b
out=open(sys.argv[1],'w')
out.write('\t'.join(['run','arm','harness_build','task','solved','requests','plain_input','written_5m','written_1h','read','output','thinking','dollars','wall_s','peak_rss_mib'])+'\n')
for p in sys.argv[2:]:
    for run in sorted(glob.glob(R+p+'-*')):
        if not os.path.exists(run+'/result.json'): continue
        res=json.load(open(run+'/result.json'))
        t=dict(req=0,inp=0,w5=0,w1=0,rd=0,out=0,th=0,cost=0.0)
        for f in sorted(glob.glob(run+'/cap/req-*.json')):
            d=json.load(open(f)); u=d.get('usage') or {}; cc=u.get('cache_creation') or {}
            t['req']+=1; t['inp']+=u.get('input_tokens',0); t['w5']+=cc.get('ephemeral_5m_input_tokens',0); t['w1']+=cc.get('ephemeral_1h_input_tokens',0); t['rd']+=u.get('cache_read_input_tokens',0); t['out']+=u.get('output_tokens',0); t['th']+=(u.get('output_tokens_details') or {}).get('thinking_tokens',0); t['cost']+=d.get('cost') or 0
        pk=(res.get('peak_kib') or {}).get('own',0)/1024
        out.write('\t'.join(map(str,[os.path.basename(run),res.get('arm'),rev(res.get('arm')),res.get('task'),res.get('solved'),t['req'],t['inp'],t['w5'],t['w1'],t['rd'],t['out'],t['th'],round(t['cost'],6),round(res.get('wall',0),1),round(pk) if pk else '']))+'\n')
out.close()
print(sum(1 for _ in open(sys.argv[1]))-1,'runs')
