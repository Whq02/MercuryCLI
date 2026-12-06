import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'

const windows = process.platform === 'win32'

function standInExe(source, exe) {
  const built = spawnSync(process.execPath, ['build', '--compile', source, '--outfile', exe], { encoding: 'utf8' })
  if (built.status !== 0) throw new Error('the stand-in ' + exe + ' did not build from ' + source + ': ' + built.stdout + built.stderr)
  return exe
}

export function boxFixture(parent) {
  const home = mkdtempSync(join(parent, 'box-fixture-'))
  const bin = join(home, 'bin')
  mkdirSync(bin)
  const registry = join(home, 'service.json')
  const serverSource = join(bin, windows ? 'llama-server.mjs' : 'llama-server')
  writeFileSync(serverSource, `#!/usr/bin/env node
import { createServer } from 'node:http'
const arg=(key)=>process.argv[process.argv.indexOf(key)+1]
if(process.argv.includes('--version')) {console.log('fixture-llama');process.exit(0)}
const model=arg('--alias'), slots=Number(arg('--parallel')), window=Number(arg('--ctx-size'))/slots/(model.includes('half-window')?2:1)
createServer(async(req,res)=>{
 const path=new URL(req.url,'http://localhost').pathname
 const json=x=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(x))}
 if(path==='/v1/models') return json({data:[{id:model,owned_by:'llamacpp'}]})
 if(path==='/props') return json({default_generation_settings:{n_ctx:window},total_slots:slots})
 if(path==='/slots') return json(Array.from({length:slots},(_,id)=>({id,is_processing:false, timings:{predicted_per_second:9.5}})))
 if(path==='/health') return json({status:'ok'})
 if(path==='/v1/chat/completions') { for await(const part of req){}; res.setHeader('content-type','text/event-stream');res.end('data: '+JSON.stringify({model,choices:[{index:0,delta:{content:'BOX-FIXTURE-READY'},finish_reason:null}]})+'\\n\\ndata: '+JSON.stringify({model,choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:20,completion_tokens:4}})+'\\n\\ndata: [DONE]\\n\\n');return }
 res.statusCode=404;res.end('fixture not found')
}).listen(Number(arg('--port')),'127.0.0.1')
`, { mode: 0o700 })
  const server = windows ? standInExe(serverSource, join(bin, 'llama-server.exe')) : serverSource
  writeFileSync(join(bin, 'launchctl'), `#!/usr/bin/env node
import {readFileSync,writeFileSync,existsSync,unlinkSync,openSync} from 'node:fs'
import {spawn} from 'node:child_process'
const args=process.argv.slice(2), action=args[0]
const label=action==='bootstrap'?readFileSync(args[2],'utf8').split('<key>Label</key><string>')[1].split('</string>')[0]:args.at(-1).split('/').at(-1)
const path=${JSON.stringify(registry)}+'.'+label
const read=()=>{try{return JSON.parse(readFileSync(path,'utf8'))}catch{return {}}}
const alive=p=>{try{process.kill(p,0);return true}catch{return false}}
const stop=()=>{const r=read();if(r.pid&&alive(r.pid))process.kill(r.pid,'SIGTERM');try{unlinkSync(path)}catch{}}
if(action==='enable'||action==='disable')process.exit(0)
if(action==='print'){const r=read();if(r.pid&&alive(r.pid)){console.log('state = running');process.exit(0)}process.exit(1)}
if(action==='bootout'){stop();process.exit(0)}
const unit=action==='bootstrap'?args[2]:read().unit
if(!unit)throw new Error('fixture has no unit')
const xml=readFileSync(unit,'utf8'), decode=s=>s.replaceAll('&amp;','&').replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&quot;','"').replaceAll('&apos;',"'")
const script=decode(xml.split('<array><string>/bin/sh</string><string>')[1].split('</string>')[0])
const log=decode(xml.split('<key>StandardOutPath</key><string>')[1].split('</string>')[0])
stop()
const fd=openSync(log,'a'), child=spawn('/bin/sh',[script],{stdio:['ignore',fd,fd],detached:true,env:process.env})
writeFileSync(path,JSON.stringify({pid:child.pid,unit}));child.unref()
`, { mode: 0o700 })
  const base64 = (process.env.PATH ?? '').split(':').map(dir => join(dir, 'base64')).find(file => existsSync(file))
  if (process.platform !== 'darwin' && base64) writeFileSync(join(bin, 'base64'), `#!/bin/sh
if [ "$1" = -D ]; then shift; exec ${JSON.stringify(base64)} -d "$@"; fi
exec ${JSON.stringify(base64)} "$@"
`, { mode: 0o700 })
  writeFileSync(join(bin, 'ssh'), `#!/usr/bin/env node
import {createServer,connect} from 'node:net'
if(!process.argv.includes('fixture.invalid')) throw new Error('No real SSH in a proof')
const spec=process.argv[process.argv.indexOf('-L')+1].split(':')
createServer(client=>{const remote=connect(Number(spec[3]),spec[2]);client.pipe(remote).pipe(client);remote.on('error',()=>client.destroy());client.on('error',()=>remote.destroy())}).listen(Number(spec[1]),spec[0])
`, {mode:0o700})
  writeFileSync(join(bin, 'ollama'), `#!/usr/bin/env node
import {createServer} from 'node:http'
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
const host=process.env.OLLAMA_HOST||'127.0.0.1:30000'
if(process.argv.includes('--version')){console.log('fixture-ollama');process.exit(0)}
if(process.argv[2]==='pull'){const r=await fetch('http://'+host+'/fixture/pull',{method:'POST',body:process.argv[3]});if(!r.ok)process.exit(1);process.exit(0)}
if(process.argv[2]!=='serve')throw new Error('fixture supports serve and pull only')
const dir=process.env.OLLAMA_MODELS;mkdirSync(dir,{recursive:true});const file=join(dir,'.fixture-model')
let model='';try{model=readFileSync(file,'utf8')}catch{}
let loaded=false
createServer(async(req,res)=>{
 const path=new URL(req.url,'http://localhost').pathname
 let body='';for await(const bytes of req)body+=bytes
 const json=x=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(x))}
 if(path==='/fixture/pull'){model=body;writeFileSync(file,model);return json({ok:true})}
 if(path==='/api/generate'){loaded=true;return json({done:true})}
 if(path==='/api/tags')return json({models:model?[{name:model,digest:'f1x7ure0d1ge5'}]:[]})
 if(path==='/api/ps')return json({models:loaded?[{name:model,context_length:Number(process.env.OLLAMA_CONTEXT_LENGTH||262144)}]:[]})
 if(path==='/v1/models')return json({data:model?[{id:model}]:[]})
 res.statusCode=404;res.end('fixture not found')
}).listen(Number(host.split(':')[1]),'127.0.0.1')
`, {mode:0o700})
  const bank = join(home, 'bank')
  mkdirSync(bank)
  const content = 'a fixture weight file, never a downloaded model'
  writeFileSync(join(bank, 'model.gguf'), content)
  writeFileSync(join(bank, 'SHA256SUMS'), createHash('sha256').update(content).digest('hex') + '  model.gguf\n')
  const env = { ...process.env, HOME: home, PATH: bin + delimiter + process.env.PATH }
  if (windows) for (const key of Object.keys(env)) if (key.toUpperCase() === 'PSMODULEPATH') delete env[key]
  const commands = []
  const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
  const endTree = pid => { if (pid && alive(pid)) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }) }
  const scheduledTask = script => {
    const path = registry + '.' + /-TaskName '([^']+)'/.exec(script)?.[1]
    const read = () => { try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return {} } }
    if (script.includes('-eq "Running"')) return alive(read().pid) ? 'running\n' : 'stopped\n'
    endTree(read().pid)
    rmSync(path, { force: true })
    if (script.includes('Register-ScheduledTask')) {
      const unit = /Get-Content -LiteralPath '([^']+)'/.exec(script)[1]
      const xml = readFileSync(unit, 'utf8'), decode = s => s.replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
      const child = spawn(decode(/<Command>(.*?)<\/Command>/.exec(xml)[1]), [decode(/<Arguments>(.*?)<\/Arguments>/.exec(xml)[1])], { env, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true })
      child.unref()
      writeFileSync(path, JSON.stringify({ pid: child.pid, unit }))
    }
    if (script.includes('Unregister-ScheduledTask')) for (const match of script.matchAll(/'([^']+)'/g)) if (/[\\/](engine\.ps1|task\.xml)$/.test(match[1])) rmSync(match[1], { force: true })
    return ''
  }
  const runner = {
    run(command, args, signal, timeout = 30000) {
      const script = command === 'powershell.exe' ? Buffer.from(args.at(-1) ?? '', 'base64').toString('utf16le') : args.at(-1)
      commands.push({ command, args, script })
      if (windows && command === 'powershell.exe' && script.includes('-ScheduledTask')) return Promise.resolve(scheduledTask(script))
      if (command === 'ssh') {
        if (!args.includes('fixture.invalid')) throw new Error('A proof cannot SSH to a real computer')
        command = '/bin/sh'; args = ['-c', args.at(-1)]
      }
      return new Promise((resolve, reject) => {
        const child = spawn(command, args, { env, signal, stdio: ['ignore','pipe','pipe'], windowsHide: true })
        let output = ''
        const timer = setTimeout(()=>child.kill(),timeout)
        child.stdout.on('data',d=>output+=d); child.stderr.on('data',d=>output+=d)
        child.on('error',reject);child.on('exit',code=>{clearTimeout(timer);code===0?resolve(output):reject(new Error('fixture command exited '+code+' '+output))})
      })
    },
    tunnel() { throw new Error('Use the SSH forwarder fixture for tunnels') },
  }
  return { home, bank, bin, server, env, commands, runner,
    async close() {
      for (const file of readdirSync(home).filter(name => name.startsWith('service.json.'))) { const row=JSON.parse(readFileSync(join(home,file),'utf8')); if (windows) endTree(row.pid); else try { process.kill(row.pid,'SIGTERM') } catch {} }
      rmSync(home,{recursive:true,force:true})
    },
  }
}
