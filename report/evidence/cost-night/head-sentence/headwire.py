import json,sys,hashlib,difflib
def head(run):
    b=json.load(open('runs/%s/standin-cache/001.json'%run))['body']
    return {'model':b['model'],'tools':b['tools'],'system':[s['text'] for s in b['system']],'constant_reminders':[blk['text'] for blk in b['messages'][0]['content'][:3]]}
h=lambda s: hashlib.sha256(s.encode()).hexdigest()
def compare(a,b,na,nb):
    lines=['request 1 of a headless run on the stand-in (the Messages wire, model id %s), main %s against main %s'%(a['model'],na,nb)]
    dump=lambda t: json.dumps(t,sort_keys=True,ensure_ascii=False)
    full=lambda x:[t for t in x['tools'] if not t.get('defer_loading')]
    ta,tb=dump(a['tools']),dump(b['tools'])
    lines.append('tools: %d (%d in full), %d characters, sha256 %s | %d (%d in full), %d characters, sha256 %s | equal: %s'%(len(a['tools']),len(full(a)),len(ta),h(ta),len(b['tools']),len(full(b)),len(tb),h(tb),ta==tb))
    if ta!=tb:
        da={t['name']:dump(t) for t in a['tools']}; db={t['name']:dump(t) for t in b['tools']}
        lines.append('  tools only in %s: %s | only in %s: %s | different: %s'%(na,sorted(set(da)-set(db)),nb,sorted(set(db)-set(da)),sorted(n for n in da if n in db and da[n]!=db[n])))
    sa,sb='\n\n'.join(a['system']),'\n\n'.join(b['system'])
    lines.append('system: %d characters, sha256 %s | %d characters, sha256 %s | equal: %s'%(len(sa),h(sa),len(sb),h(sb),sa==sb))
    if sa!=sb:
        for l in difflib.unified_diff(sa.split('\n'),sb.split('\n'),lineterm='',n=0):
            if l[:1] in '+-' and l[:3] not in('+++','---'): lines.append('   '+l[:400])
    for i,(x,y) in enumerate(zip(a['constant_reminders'],b['constant_reminders'])):
        lines.append('constant reminder %d: %d characters, sha256 %s | %d characters, sha256 %s | equal: %s'%(i+1,len(x),h(x),len(y),h(y),x==y))
        if x!=y:
            for l in difflib.unified_diff(x.split('\n'),y.split('\n'),lineterm='',n=0):
                if l[:1] in '+-' and l[:3] not in('+++','---'): lines.append('   '+l[:400])
    return lines
if __name__=='__main__':
    print('\n'.join(compare(head(sys.argv[1]),head(sys.argv[3]),sys.argv[2],sys.argv[4])))
