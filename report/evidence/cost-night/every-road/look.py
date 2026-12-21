import json,sys,glob,os,re
SENT='After a change, run the test that the user names. Run all the tests only when no smaller test includes the change.'
def texts(x):
    """all text leaves of a content value, in order"""
    if isinstance(x,str): return [x]
    out=[]
    if isinstance(x,list):
        for v in x: out+=texts(v)
    elif isinstance(x,dict):
        for k in ('text','content','parts','output'):
            if k in x: out+=texts(x[k])
        if 'functionResponse' in x: out.append(json.dumps(x['functionResponse'],ensure_ascii=False))
    return out
def marks(x,path=''):
    out=[]
    if isinstance(x,dict):
        for k in ('cache_control','prompt_cache_breakpoint'):
            if k in x: out.append((path,k,x[k]))
        for k,v in x.items(): out+=marks(v,path+'.'+k)
    elif isinstance(x,list):
        for i,v in enumerate(x): out+=marks(v,path+'[%d]'%i)
    return out
def look(road):
    files=sorted(glob.glob('runs/%s/standin-cache/[0-9]*.json'%road))
    if not files: return None
    d=json.load(open(files[0])); b=d['body']; path=d['path'].split('?')[0]; host=d['host']
    r={'road':road,'host':host,'path':path,'model':b.get('model') or path}
    # system text and first user message by wire
    if path.endswith('/messages'):
        system='\n\n'.join(texts(b.get('system'))); first=b['messages'][0]['content']; tools=b.get('tools') or []
        full=[t['name'] for t in tools if not t.get('defer_loading')]; held=[t['name'] for t in tools if t.get('defer_loading')]
    elif path.endswith('/responses'):
        system=b.get('instructions') or ''
        inp=b.get('input') or []
        dev=[i for i in inp if isinstance(i,dict) and i.get('role') in ('developer','system')]
        if dev: system+='\n\n'.join(t for i in dev for t in texts(i))
        users=[i for i in inp if isinstance(i,dict) and i.get('role')=='user']
        first=users[0]['content'] if users else []
        tools=b.get('tools') or []
        def names(ts):
            f,h=[],[]
            for t in ts:
                if t.get('type')=='namespace':
                    a,c=names(t.get('tools') or []); f+=a; h+=c
                else: (h if t.get('defer_loading') else f).append(t.get('name') or t.get('type'))
            return f,h
        full,held=names(tools)
    elif path.endswith('/chat/completions'):
        ms=b['messages']; system='\n\n'.join(t for m in ms if m['role'] in('system','developer') for t in texts(m.get('content')))
        first=next(m['content'] for m in ms if m['role']=='user'); tools=b.get('tools') or []
        full=[(t.get('function') or {}).get('name') or t.get('name') for t in tools]; held=[]
    elif 'enerateContent' in path:
        system='\n\n'.join(texts((b.get('systemInstruction') or b.get('system_instruction') or {}).get('parts')))
        first=next(c['parts'] for c in b['contents'] if c.get('role')=='user'); tools=b.get('tools') or []
        full=[f['name'] for t in tools for f in t.get('functionDeclarations') or t.get('function_declarations') or []]; held=[]
    elif path.endswith('/interactions'):
        system=b.get('system_instruction') or ''; system=system if isinstance(system,str) else '\n\n'.join(texts(system))
        first=(b.get('input') or [{}])[0].get('content'); tools=b.get('tools') or []; full=[t.get('name') for t in tools]; held=[]
    else:
        return {'road':road,'host':host,'path':path,'unknown':sorted(b.keys())}
    ft=texts(first)
    r['system chars']=len(system)
    r['1 sentences end the system text']=system.rstrip().endswith(SENT)
    r['1 sentences in first message']=any(SENT in t for t in ft)
    r['2 tools in full']=len(full); r['2 ChangeSet in full']='ChangeSet' in full; r['2 held by the wire']=len(held)
    lst=next((t for t in ft if 'Deferred tools' in t[:80]),None)
    r['2 ChangeSet line in the deferred list']=bool(lst and 'ChangeSet — ' in lst)
    r['3 working set block']=any('# Working set' in t for t in ft)
    order=[]
    for t in ft:
        h=t[:90].replace('\n',' ')
        for key,lab in (('Deferred tools','deferred list'),('# MCP server instructions','MCP'),('## Skills','skills'),('Working directory:','session lines'),('# Working set','working set'),('# environment','environment'),('TOOLCALL','prompt')):
            if key in h: order.append(lab); break
        else: order.append('?'+h[:30])
    r['5 first message order']=order
    r['5 session lines in system']=('Working directory:' in system) or ('Scratchpad directory:' in system)
    r['6 marks']=[(p[-60:],k,v) for p,k,v in marks(b)]
    r['6 cache fields']={k:b[k] for k in b if 'cache' in k.lower()}
    if len(files)>1:
        b2=json.load(open(files[1]))['body']
        allt=texts(b2.get('messages') or b2.get('input') or b2.get('contents'))
        res=[t for t in allt if 'test_calc.py' in t and ('def ' in t) and 'TOOLCALL' not in t]
        r['4 Grep result']=res[-1][:200] if res else None
    return r
if __name__=='__main__':
    for road in sys.argv[1:]:
        r=look(road)
        print('=====',road)
        for k,v in (r or {}).items(): print('  %-40s %s'%(k,json.dumps(v,ensure_ascii=False)[:420]))
