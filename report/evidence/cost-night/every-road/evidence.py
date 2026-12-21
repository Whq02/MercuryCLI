import json,os,sys,re
sys.path.insert(0,'.')
import look
E='/Volumes/BIWIN/quicksilver-scratch/wave3/report/evidence/cost-night/every-road/'
os.makedirs(E,exist_ok=True)
SENT=look.SENT
out={}
for road in ('messages','responses','responses63','chat','deepseek','gemini','bedrock','local2'):
    r=look.look(road)
    d=json.load(open('runs/%s/standin-cache/001.json'%road)); b=d['body']; path=d['path'].split('?')[0]
    # system tail and tools in full
    if path.endswith('/messages'): system='\n\n'.join(look.texts(b.get('system'))); full=[t['name'] for t in b['tools'] if not t.get('defer_loading')]
    elif path.endswith('/responses'):
        dev=[i for i in b['input'] if isinstance(i,dict) and i.get('role') in('developer','system')]
        system=(b.get('instructions') or '')+'\n\n'.join(t for i in dev for t in look.texts(i)); full=[t.get('name') for t in b['tools'] if t.get('type')=='function']
        r['groups behind tool search']={t['name']:[x.get('name') for x in t.get('tools') or []] for t in b['tools'] if t.get('type')=='namespace'}
        r['developer message']=bool(dev); r['top-level instructions chars']=len(b.get('instructions') or '')
    elif path.endswith('/chat/completions'):
        system='\n\n'.join(t for m in b['messages'] if m['role'] in('system','developer') for t in look.texts(m.get('content'))); full=[t['function']['name'] for t in b['tools']]
        order=[]
        for m in b['messages'][1:]:
            c=m.get('content') or ''; c=c if isinstance(c,str) else ' '.join(look.texts(c)); h=c[:90]
            for key,lab in (('Deferred tools','deferred list'),('# MCP server instructions','MCP'),('## Skills','skills'),('Working directory:','session lines'),('# Working set','working set'),('# environment','environment'),('TOOLCALL','prompt')):
                if key in h: order.append(lab); break
        r['5 first message order']=order
    else:
        system='\n\n'.join(look.texts((b.get('systemInstruction') or {}).get('parts'))); full=[f['name'] for t in b['tools'] for f in t.get('functionDeclarations') or []]
    r['system text ends']=system[-190:]
    r['tools in full']=full
    r['request keys']=sorted(b.keys())
    for k in ('Working directory:','# Memory'):
        i=system.find(k); r['system text holds %r at character'%k]=i if i>=0 else None
    raw=json.dumps(r,ensure_ascii=False,indent=1)
    assert '/Users/' not in raw and '/private/' not in raw, road
    open(E+road+'.json','w').write(raw); out[road]=r
# devin: the connect wire's body as text
rows=[json.loads(l) for l in open('runs/devin/standin.jsonl')]
body=[x for x in rows if x['path'].endswith('GetChatMessage')][0]['body']
pos={k:body.find(k) for k in ('You are Mercury',SENT,'Deferred tools: available','ChangeSet — Preview one atomic refactor','# MCP server instructions','## Skills','Working directory:','# Working set','# environment','TOOLCALL Grep','"plan_id"')}
r={'road':'devin','host':'server.codeium.com','path':'/exa.api_server_pb.ApiServerService/GetChatMessage','body characters':len(body),'position of each part in the body (-1: absent)':pos,
   '1 sentences end the system text': body[pos[SENT]+len(SENT):pos[SENT]+len(SENT)+1] in ('\x1a','\n','\x12','"') and pos['Deferred tools: available']>pos[SENT],
   '2 ChangeSet in full': pos['"plan_id"']>=0,'2 ChangeSet line in the deferred list':pos['ChangeSet — Preview one atomic refactor']>=0,'3 working set block':pos['# Working set']>=0}
open(E+'devin.json','w').write(json.dumps(r,ensure_ascii=False,indent=1)); out['devin']=r
for k,v in out.items():
    print(k, {x:v.get(x) for x in ('1 sentences end the system text','2 ChangeSet in full','2 ChangeSet line in the deferred list','3 working set block','5 first message order','5 session lines in system','6 marks','6 cache fields','4 Grep result')})
