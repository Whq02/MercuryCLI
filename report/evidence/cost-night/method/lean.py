import json,glob,re,collections,sys
R='/Volumes/BIWIN/quicksilver-scratch/tmp/R2/real/runs/'
def text_of(c):
    if isinstance(c,str): return c
    return '\n'.join(x.get('text','') for x in c if isinstance(x,dict))
PARTS=[
 ('reminder block in a result', re.compile(r'<system-reminder>.*?</system-reminder>\n?', re.S)),
 ('anchor line', re.compile(r'^\(anchor: [^\n]*\)\n?', re.M)),
 ('line-number prefix (Read/Edit)', re.compile(r'^ *\d+\t', re.M)),
 ('Read continuation hint', re.compile(r'^\[lines \d+-\d+ of \d+[^\n]*\]\n?', re.M)),
 ('Edit receipt words', re.compile(r'^(Updated file [^\n]*|Before this edit[^\n]*|No Read necessary[^\n]*|Lines \d+-\d+ immediately after[^\n]*|Current lines [^\n]*)\n?', re.M)),
 ('scrub trailer', re.compile(r'^\[(?:session env scrubbed|Removed session variables)[^\n]*\]\n?', re.M)),
 ('colour codes', re.compile(r'\x1b\[[0-9;]*[A-Za-z]')),
 ('exit-code words', re.compile(r'(?:Exited with code \d+|no matches found \(exit code 1\))')),
 ('Grep path:line prefix', re.compile(r'^[^\s:]+\.\w+[:-]\d+[:-]', re.M)),
 ('OMP hashline prefix', re.compile(r'^\d+[a-z]{0,3}[│|:]', re.M)),
]
def scan(label,passes,arm):
    n=0; tot=collections.Counter(); bykind=collections.Counter(); allch=collections.Counter()
    for p in passes:
        for run in sorted(glob.glob(R+p+'-*-'+arm)):
            fs=sorted(glob.glob(run+'/cap/req-*.json'))
            if not fs: continue
            n+=1
            msgs=json.load(open(fs[-1]))['body']['messages']
            names={}
            for m in msgs:
                if m['role']=='assistant' and isinstance(m['content'],list):
                    for b in m['content']:
                        if b.get('type')=='tool_use': names[b['id']]=b['name']
                if m['role']=='user' and isinstance(m['content'],list):
                    for b in m['content']:
                        if b.get('type')=='tool_result':
                            nm=names.get(b.get('tool_use_id'),'?').lower(); t=text_of(b.get('content'))
                            allch[nm]+=len(t)
                            for name,rx in PARTS:
                                c=sum(len(x) for x in rx.findall(t)) if rx.groups==0 else sum(len(m.group(0)) for m in rx.finditer(t))
                                if c: tot[(name,nm)]+=c
                        elif b.get('type')=='text' and m is not msgs[0]:
                            allch['text in user turn']+=len(b.get('text',''))
    print(f'== {label}: {n} runs; result characters a run by tool:', {k:round(v/n) for k,v in sorted(allch.items(), key=lambda kv:-kv[1])})
    for (name,nm),c in sorted(tot.items(), key=lambda kv:-kv[1]):
        print(f'   {name:34} in {nm:9} {c/n:7.0f} ch/run')
scan('ours n1-n4',['n1','n2','n3','n4'],'0')
scan('OMP n1-n4',['n1','n2','n3','n4'],'A')
