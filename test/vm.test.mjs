import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import { createWorkspace } from '../workspace.mjs'
import { registry } from './registry.mjs'
import { encode, receive, partsOf } from '../wire.mjs'
import { rustdeskPeer, sshArgs } from '../transport.mjs'

const base = resolve(process.env.VM_TEST_DIR || tmpdir())
const host = { name: 'win11', port: 22011, user: 'dshtest', rustdeskId: '123456789',
  identityFile: join(base, 'test-key'), exchangeDir: base }
const signal = new AbortController().signal
const exec = { agent: { session: { id: 'one' } }, signal }
const allow = { request: async () => 'allowed-once' }
const packet = (meta, data) => receive(Readable.from([encode(meta, data)]))

test('RustDesk server selection, key escaping and fixed SSH destination', () => {
  assert.equal(rustdeskPeer(host), '123456789')
  assert.equal(rustdeskPeer({ ...host, serverMode: 'public' }), '123456789@public')
  const key = Buffer.alloc(32, 251).toString('base64')
  const custom = { ...host, serverMode: 'custom', server: 'rd.example.org:21116', publicKey: key }
  assert.equal(rustdeskPeer(custom), '123456789@rd.example.org:21116?key=' + key)
  assert.equal(new URL('rustdesk://port-forward/' + rustdeskPeer(custom, true)).searchParams.get('key'), key)
  for (const server of ['public', 'bad?key=abc', 'foo:65536', 'https://host', '1.2.3.400'])
    assert.throws(() => rustdeskPeer({ ...custom, server }))
  assert.throws(() => rustdeskPeer({ ...custom, publicKey: 'not a key' }))
  assert.throws(() => rustdeskPeer({ ...host, rustdeskId: '--help' }))
  const args = sshArgs(host)
  assert.ok(args.includes('HostKeyAlias=dsh-vm-win11'))
  assert.ok(args.includes('StrictHostKeyChecking=yes'))
  assert.equal(args.at(-2), '127.0.0.1')
  assert.equal(args.at(-1), 'C:\\DshVM\\node.exe C:\\DshVM\\runner.mjs')
})

test('no traversal, absolute paths or truncated transfers', async () => {
  for (const bad of ['../x', '/file', 'C:/file', 'a/./b', 'a//b', 'a\\b', 'x:ads', 'file.', 'CON.txt', 'LPT1'])
    assert.throws(() => partsOf(bad))
  const b = encode({ state: 'uploaded' }, Buffer.from([0, 10, 255]))
  await assert.rejects(receive(Readable.from([b.subarray(0, -1)])), /SHA-256/)
})

async function fixture(send) {
  const root = await mkdtemp(join(base, 'dsh-vm-'))
  const exchangeDir = join(root, 'exchange')
  await mkdir(exchangeDir)
  const vm = createWorkspace(join(root, 'plugin'), { workspaceRegistry: registry(['one','side','diagnostic'], ['two']), send: async (...args) => {
    const packet = await send(root,...args)
    if (args[1].op === 'open') Object.assign(packet.meta,{integrity:'medium',elevated:false,sessionId:0})
    return packet
  } })
  const ui = (action, args) => vm.ui({ sessionId: 'one', action, ...args }, signal)
  const tool = (op, args, auth = allow) => vm.tool(op, args, exec, auth)
  const target = { ...host, exchangeDir }
  await ui('save', { host: target })
  await ui('connect', { name: target.name, project: 'sample' })
  return { vm, ui, tool, exchangeDir, target }
}

test('approval, disconnect and workspace isolation, no replay after SSH failure', async () => {
  let n = 0
  const { vm, ui, tool, target } = await fixture(async (_, t, m) => {
    if (m.op === 'open') return packet({ state: 'ready', os: 'Windows', hostname: 'win11' })
    n++
    throw new Error('offline')
  })
  await assert.rejects(vm.tool('status', {}, { agent: { session: { id: 'two' } } }, allow), /没有绑定/)
  await assert.rejects(ui('save', { host: target, createOnly: true }), /别名已存在/)
  await assert.rejects(tool('exec', { command: 'Get-Date' }, { request: async () => 'rejected' }), /未批准/)
  assert.equal(n, 0)
  await assert.rejects(tool('exec', { command: 'Get-Date' }), /结果未知/)
  assert.equal(n, 1)
  assert.match((await tool('status', {})).lastJob, /^[0-9a-f-]{36}$/)
  await ui('disconnect')
  await assert.rejects(tool('status', {}), /没有绑定/)
  vm.dispose()
})

test('main, sibling and detached side chats share a workspace, one-off approvals stay with the caller', async t => {
  const workspaceRegistry = registry(['main','peer'], ['elsewhere'])
  const [first, second] = workspaceRegistry.list()
  const detached = new Map([
    ['side', { header: { cwd: first.path } }],
    ['child', { header: { origin: 'subagent', parentSession: 'side' } }],
    ['loop', { header: { origin: 'subagent', parentSession: 'loop' } }],
    ['other', { header: { cwd: second.path, origin: 'subagent', parentSession: 'main' } }],
    ['orphan', { header: { cwd: join(first.path,'not-a-workspace'), parentSession: 'main' } }]
  ])
  const calls = [], approvals = []
  const vm = createWorkspace(await mkdtemp(join(base,'share-')), {
    workspaceRegistry, sessions: detached,
    send: async (target, meta) => {
      calls.push([target.name,meta.project,meta.op])
      return packet(meta.op === 'open' ? { state:'ready',os:'Windows',hostname:'lab',integrity:'medium',elevated:false,sessionId:0 }
        : { state:'finished', job:meta.job })
    }
  })
  t.after(()=>vm.dispose())
  const ui = (sessionId,action='list',extra) => vm.ui({sessionId, action,...extra},signal)
  const tool = (id,op='status',args={},header) => vm.tool(op,args,{agent:{session:{id,header}},signal}, {
    request: async ({agent}) => { approvals.push(agent.session.id); return 'allowed-once' }
  })
  const secondHost = {...host,name:'second',port:22012}
  await ui('main','save',{host})
  await ui('main','save',{host:secondHost})
  await ui('main','connect',{name:host.name,project:'build'})
  for (const id of ['main','peer','side','child']) {
    assert.equal((await ui(id)).workspace.id,first.id)
    assert.equal((await ui(id)).active.name,host.name)
    assert.equal((await tool(id)).project,'build')
  }
  assert.equal((await tool('live-only','status',{}, {cwd:first.path})).name,host.name)
  assert.equal(calls.length,1)
  const job = await tool('side','exec',{command:'Get-Date'})
  assert.equal((await tool('peer')).lastJob,job.job)
  await tool('main','status',{job:job.job})
  assert.deepEqual(approvals,['side','main'])
  for (const id of ['other','elsewhere','orphan','loop','unknown',undefined]) {
    assert.equal((await ui(id,'list',{workspaceId:first.id,cwd:first.path})).active,null)
    await assert.rejects(tool(id),/没有绑定/)
  }
  await assert.rejects(ui('unknown','connect',{name:host.name,project:'other',workspaceId:first.id}),/工作区/)
  await assert.rejects(ui('side','disconnect',{expectedWorkspaceId:second.id}),/已变化/)
  await assert.rejects(ui('elsewhere','remove',{host}),/其他 dsh 工作区/)
  await ui('elsewhere','connect',{name:secondHost.name,project:'other'})
  assert.equal((await tool('other')).name,'second')
  await ui('child','disconnect')
  await assert.rejects(tool('main'),/没有绑定/)
  assert.equal((await tool('elsewhere')).project,'other')
  workspaceRegistry.remove(second.id)
  await assert.rejects(tool('other'),/没有绑定/)
})

test('disconnect from a sibling or change of workspace during approval prevents the command',async t=>{
  const workspaceRegistry = registry(['main','side'],['elsewhere'])
  const vm = createWorkspace(await mkdtemp(join(base,'approval-')),{
    workspaceRegistry, send:async (_,m)=>{
      assert.equal(m.op,'open')
      return packet({state:'ready',os:'Windows'})
    }
  })
  t.after(()=>vm.dispose())
  const ui = (action,extra) => vm.ui({sessionId:'main',action,...extra},signal)
  await ui('save',{host})
  await ui('connect',{name:host.name,project:'demo'})
  const run = fn=>vm.tool('exec',{command:'Get-Date'},{agent:{session:{id:'side'}},signal},{
    request:async()=>{await fn(); return 'allowed-once'}
  })
  const [first,second] = workspaceRegistry.list()
  await assert.rejects(run(()=>second.sessionIds.push(first.sessionIds.pop())),/工作区已变化/)
  first.sessionIds.push(second.sessionIds.pop())
  await assert.rejects(run(()=>ui('disconnect')),/aborted/i)
})

test('SSH and RustDesk diagnostics are retained separately for the error panel', async () => {
  const root = await mkdtemp(join(base, 'dsh-diagnostic-'))
  const vm = createWorkspace(join(root, 'plugin'), { workspaceRegistry: registry(['one','side','diagnostic'], ['two']),
    manage: async () => ({ signal, close() {}, error: () => undefined,
      diagnostic: () => 'rdcli: listening on 127.0.0.1:22011' }),
    send: async () => {
      throw Object.assign(new Error('SSH 连接或执行失败'), { diagnostic: 'ssh: connect to host 127.0.0.1 port 22011: Connection refused' })
    }
  })
  const ui = (action, args = {}) => vm.ui({ sessionId: 'diagnostic', action, ...args }, signal)
  await ui('save', { host })
  await assert.rejects(ui('auto', { name: host.name, project: 'demo', password: 'device-password' }), err => {
    assert.equal(err.message, 'SSH 连接或执行失败')
    assert.match(err.diagnostic, /Connection refused/)
    assert.match(err.diagnostic, /rdcli: listening/)
    return true
  })
  vm.dispose()
})

test('sidebar diagnostics stay out of tool status and clear after recovery', async t => {
  let failed = false
  const { vm, ui, tool } = await fixture(async (_, target, meta) => {
    if (meta.op === 'open') return packet({ state: 'ready', os: 'Windows' })
    if (!failed) {
      failed = true
      throw Object.assign(new Error('SSH 连接失败'), { diagnostic: '[SSH] exit code=255' })
    }
    return packet({ state: 'finished' })
  })
  t.after(() => vm.dispose())
  await assert.rejects(tool('status', { job: 'test' }), /SSH 连接失败/)
  assert.equal((await ui('list')).active.lastDiagnostic, '[SSH] exit code=255')
  assert.equal((await tool('status', {})).lastDiagnostic, undefined)
  await tool('status', { job: 'test' })
  assert.equal((await ui('list')).active.lastDiagnostic, undefined)
})

test('file and job errors redact absolute paths on both sides of the channel',async t=>{
  const {vm,tool,exchangeDir}=await fixture(async (_,host,m)=>{
    if (m.op==='open') return packet({state:'ready',os:'Windows'})
    const message = m.op==='push' ? "EEXIST: file already exists, open 'C:\\private\\secret'" :
      "ENOENT: no such file or directory, lstat 'C:\\private\\_dsh_results\\test.json'"
    return packet({state:'error',message})
  })
  t.after(()=>vm.dispose())
  const safe = re=>e=>re.test(e.message) && !/private|_dsh_results|lstat|dsh-vm-/.test(e.message)
  for(const op of ['read','pull']) await assert.rejects(tool(op,{path:'a',local:'a',remote:'a'}),safe(/不存在/))
  await assert.rejects(tool('write',{path:'a',content:'hi'}),safe(/expectedSha256/))
  await assert.rejects(tool('push',{local:'missing',remote:'a'}),safe(/不存在/))
  await writeFile(join(exchangeDir,'exists'),'data')
  await assert.rejects(tool('push',{local:'exists',remote:'a'}),safe(/replace=true/))
  for (const op of ['status','process']) {
    await assert.rejects(tool(op,{job:'abc'}),safe(/找不到该任务/))
    for (const job of ['',null,'..','!','_dsh_results']) await assert.rejects(tool(op,{job}),safe(/任务 ID 无效/))
  }
})

test('real Windows child process, binary roundtrip, exit code, job retrieval and timeout',
  { skip: process.platform !== 'win32' }, async () => {
    const runner = new URL('../runner.mjs', import.meta.url).href
    const { vm, ui, tool, exchangeDir } = await fixture(async (root, t, meta, data) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e',
        'import {serve} from ' + JSON.stringify(runner) + '; await serve(process.argv[1])', root],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
      const finished = once(child, 'close')
      child.stdin.end(encode(meta, data))
      const result = await receive(child.stdout)
      assert.equal((await finished)[0], 0)
      if (result.meta.state === 'error') throw new Error(result.meta.message)
      return result
    })
    const payload = Buffer.from([0, 0, 10, 13, 254, 255, 0, 32])
    await writeFile(join(exchangeDir, 'app.bin'), payload)
    await tool('push', { local: 'app.bin', remote: '中文 文件/app.bin' })
    const result = await vm.tool('exec', { command: "Copy-Item -LiteralPath '中文 文件/app.bin' -Destination output.bin\nWrite-Output '测试成功'\ncmd.exe /d /c exit 7" },
      { signal, agent: { session: { id: 'side' } } }, allow)
    assert.equal((await tool('status', {})).lastJob, result.job)
    assert.equal(result.exitCode, 7, JSON.stringify(result))
    assert.match(result.stdout.text, /测试成功/)
    await ui('disconnect')
    await ui('connect', { name: 'win11', project: 'sample' })
    assert.equal((await tool('status', { job: result.job })).exitCode, 7)
    await tool('pull', { remote: 'output.bin', local: 'result.bin' })
    assert.deepEqual(await readFile(join(exchangeDir, 'result.bin')), payload)
    await assert.rejects(tool('pull', { remote: 'output.bin', local: 'result.bin' }), /EEXIST/)
    const noisy = await tool('exec', { command: "Write-Output 'do-not-echo'; Write-Error 'sample error'" })
    assert.equal(noisy.exitCode,1)
    assert.match(noisy.stderr.text,/sample error/)
    assert.doesNotMatch(noisy.stderr.text,/OutputEncoding|LASTEXITCODE|do-not-echo|ErrorActionPreference/)
    assert.equal((await tool('process',{job:noisy.job})).stderr.text,noisy.stderr.text)
    await assert.rejects(tool('process',{job:'missing'}),e=>/找不到该任务/.test(e.message) && !e.message.includes('_dsh_results'))
    assert.doesNotMatch((await tool('status',{})).lastError,/_dsh_results/)
    await assert.rejects(tool('read',{path:'missing.txt'}),e=>/不存在/.test(e.message) && !e.message.includes('DshVM'))
    const timed = await tool('exec', { command: 'Start-Sleep -Seconds 5', seconds: 1 })
    assert.equal(timed.state, 'timeout')
    vm.dispose()
  })

test('real DSH defineTool, route header and no remote tools before attachment',
  { skip: !process.env.DSH_TOOLS_ENTRY }, async () => {
    const { registerHooks } = await import('node:module')
    const hook = registerHooks({ resolve(spec, ctx, next) {
      return spec === '@deepseek-ai/dsh-tools' ? { url: pathToFileURL(process.env.DSH_TOOLS_ENTRY).href, shortCircuit: true } : next(spec, ctx)
    } })
    const { apply, name } = await import('../index.js')
    assert.equal(name, 'dsh-rustdesk-use')
    hook.deregister()
    const registered = new Map()
    let route,bindAuth,unbindAuth
    function setAuth(service) {
      unbindAuth?.()
      unbindAuth=service && bindAuth({'connection.authentication':service})
    }
    const ctx = { workspaceRegistry: registry(['one','two']), sessions: new Map(),
      inject(deps,fn) { assert.deepEqual(deps,['connection.authentication']);bindAuth=fn },
      effect: fn => fn(), tools: { register(t) { registered.set(t.name, t) } },
      connection: { fetch: { register(r) { route = r } } }, approval: allow }
    apply(ctx, { home: await mkdtemp(join(base, 'dsh-vm-plugin-')) })
    assert.deepEqual([...registered.keys()].sort(), ['vm_apply_patch','vm_computer_use','vm_cua_run_code','vm_exec','vm_process','vm_pull','vm_push','vm_read','vm_search','vm_ssh_exec','vm_status','vm_write'])
    assert.equal(route.path, '/api/rustdesk-use')
    const call = headers => route.fetch(new Request('http://localhost/api/rustdesk-use', {
      method: 'POST', headers, body: JSON.stringify({ action: 'list' })
    }))
    assert.equal((await call({})).status, 403)
    const panel=(extra,action='fileOpen',url='http://localhost/api/rustdesk-use')=>route.fetch(new Request(url,{
      method:'POST',headers:{'content-type':'application/json','x-dsh-rustdesk-use':'1',...extra},
      body:JSON.stringify({action})
    }))
    assert.equal((await panel({'sec-fetch-site':'same-origin'})).status,403)
    assert.equal((await panel({'sec-fetch-site':'cross-site','x-dsh-file-panel':'1'})).status,403)
    assert.equal((await panel({'x-dsh-file-panel':'1'})).status,403)
    assert.equal((await (await panel({'sec-fetch-site':'same-origin','x-dsh-file-panel':'1'})).json()).ok,false)
    const desktop={'x-dsh-file-panel':'1',cookie:'dsh-desktop-session='+'a'.repeat(43)}
    const internal='http://dsh.internal/api/rustdesk-use'
    const web={'x-dsh-file-panel':'1',host:'lab.local:9000',origin:'http://lab.local:9000'}
    for(const action of ['fileAuthorize','fileOpen','fileRequest']) {
      const check=async(extra,status,code,url=internal)=>{
        const res=await panel(extra,action,url)
        assert.equal(res.status,status,action)
        assert.equal(res.headers.get('cache-control'),'no-store')
        const body=await res.json()
        if(status===403)assert.deepEqual(body,{ok:false,code})
        else assert.match(body.message,/文件管理会话已变化/) // accepted at HTTP, still gated by workspace
      }
      await check(web,200)
      await check({...web,origin:'https://lab.local:9000','sec-fetch-site':'same-origin'},200)
      await check({...web,origin:'https://elsewhere.example'},403,'file_origin')
      await check({'x-dsh-file-panel':'1',origin:'http://localhost'},200,undefined,'http://localhost/api/rustdesk-use')
      await check({'x-dsh-file-panel':'1'},403,'file_source_missing')
      await check({cookie:desktop.cookie},403,'file_headers')
      setAuth(undefined)
      await check(desktop,403,'file_desktop_service')
      const calls=[]
      setAuth({authenticate({headers}) {
        calls.push(headers)
        return headers.cookie===desktop.cookie ? {peer:{principal:{kind:'owner'},signal}} : {rejection:401}
      }})
      await check({...desktop,'sec-fetch-site':'same-site'},403,'file_origin')
      await check({...desktop,origin:'null'},403,'file_origin')
      await check({...desktop,origin:'https://elsewhere.example','sec-fetch-site':'same-origin'},403,'file_origin')
      await check({...desktop,'sec-fetch-site':'cross-site'},403,'cross_site')
      await check({...desktop,cookie:desktop.cookie+'; extra=abc'},403,'file_source_missing')
      assert.equal(calls.length,0)
      await check({...desktop,authorization:'other'},200)
      assert.deepEqual(calls,[{cookie:desktop.cookie}])
      await check({...desktop,cookie:'dsh-desktop-session=wrong'},403,'file_desktop_auth')
      for(const peer of [{principal:{kind:'remote'},signal},{principal:{kind:'owner'},signal:AbortSignal.abort()}]){
        setAuth({authenticate:()=>({peer})})
        await check(desktop,403,'file_desktop_auth')
      }
      setAuth({authenticate:()=>({rejection:503})})
      await check(desktop,403,'file_desktop_service')
      setAuth({authenticate(){throw Error('private')}})
      await check(desktop,403,'file_desktop_service')
      setAuth(undefined)
      await check(desktop,403,'file_desktop_service')
      await check(web,200)
    }
    assert.equal((await route.fetch(new Request('http://localhost/api/rustdesk-use?desktopKit=bad'))).status,404)
    assert.equal((await (await call({ 'content-type': 'application/json', 'x-dsh-rustdesk-use': '1' })).json()).ok, true)
    const program = registered.get('vm_cua_run_code')
    assert.match((await program.execute({code:'42'},exec)).message,/没有绑定/)
    const computer = registered.get('vm_computer_use')
    assert.match((await computer.execute({method:'getApps'},exec)).message,/没有绑定/)
    assert.match(await registered.get('vm_status').execute({}, exec), /没有绑定/)
  })

test('Cordis scopes desktop authentication separately from connection and leaves Web available',
  {skip:!process.env.DSH_TOOLS_ENTRY},async t=>{
    const {createRequire,registerHooks}=await import('node:module')
    const entry=process.env.DSH_TOOLS_ENTRY
    const {Context,Service}=await import(pathToFileURL(createRequire(entry).resolve('@deepseek-ai/cordis')))
    const hooks=registerHooks({resolve(spec,ctx,next){
      return spec==='@deepseek-ai/dsh-tools'?{url:pathToFileURL(entry).href,shortCircuit:true}:next(spec,ctx)
    }})
    t.after(()=>hooks.deregister())
    const plugin=await import('../index.js')
    const ctx=new Context()
    ctx.provide('tools',{register(){}})
    ctx.provide('sessions',new Map())
    ctx.provide('workspaceRegistry',registry(['one']))
    ctx.provide('approval',allow)
    let route,calls=0
    // A plain {connection:{authentication}} fixture misses Cordis access checks.
    class Connection extends Service {
      get fetch() { return {register:r=>{route=r}} }
    }
    new Connection(ctx,'connection')
    const cookie='dsh-desktop-session='+'b'.repeat(43)
    class Auth extends Service {
      authenticate({headers}) {
        calls++
        return headers.cookie===cookie?{peer:{principal:{kind:'owner'},signal}}:{rejection:401}
      }
    }
    new Auth(ctx,'connection.authentication')
    const fiber=ctx.plugin(plugin,{home:await mkdtemp(join(base,'dsh-file-ctx-'))})
    t.after(()=>fiber.dispose())
    await fiber
    const panel=async extra=>route.fetch(new Request('http://dsh.internal/api/rustdesk-use',{
      method:'POST',headers:{'content-type':'application/json','x-dsh-rustdesk-use':'1','x-dsh-file-panel':'1',...extra},
      body:JSON.stringify({action:'fileAuthorize'})
    }))
    const response=await panel({cookie})
    assert.equal(response.status,200)
    assert.match((await response.json()).message,/文件管理会话已变化/)
    assert.equal((await panel({cookie:cookie+'x'})).status,403)
    assert.equal(calls,2)
    assert.equal((await panel({'sec-fetch-site':'same-origin'})).status,200)
    assert.equal(calls,2)
  })
