import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Writable } from 'node:stream'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, open, readFile, readdir, rename, writeFile, stat } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { exchangeLogin, loginKey, installScript, passwordArgs, withAskpass } from '../login.mjs'
import { loginUser, loginMethods, sshArgs } from '../transport.mjs'
import { createWorkspace } from '../workspace.mjs'
import { registry } from './registry.mjs'

const dir = () => mkdtemp(join(resolve(process.env.VM_TEST_DIR || tmpdir()), 'login-test-'))
const signal = new AbortController().signal
const secret = ' only-for-login-123! '
const base = { name: 'test_win11', user: 'old', port: 22011, serverMode: 'public', rustdeskId: '987654321',
  identityFile: resolve('manual-key'), exchangeDir: resolve('.') }
const denial = 'tester@127.0.0.1: Permission denied (publickey,password,keyboard-interactive).'

test('only password enrollment uses interactive auth, with strict host checking and one prompt', () => {
  const args = passwordArgs(base)
  assert.ok(args.includes('StrictHostKeyChecking=yes'))
  assert.ok(args.includes('NumberOfPasswordPrompts=1'))
  assert.ok(args.includes('HostKeyAlias=dsh-vm-test_win11'))
  assert.ok(args.includes('PreferredAuthentications=password'))
  assert.ok(sshArgs(base).includes('PreferredAuthentications=publickey'))
  assert.deepEqual(loginMethods(denial), ['publickey','password','keyboard-interactive'])
  assert.equal(loginMethods('Host key verification failed.\n' + denial), undefined)
  assert.equal(loginMethods('Permission denied writing file'), undefined)
  assert.equal(loginUser('测试 用户'), '测试 用户')
  for (const name of [null, '-v', 'a\nb', 'a/b', 'a;whoami']) assert.throws(() => loginUser(name))
})

test('IPC helper exposes no password in argv, file or environment and releases the secret once', async () => {
  const home = await dir()
  await withAskpass(home, secret, signal, async env => {
    assert.ok(!JSON.stringify(env).includes(secret))
    assert.ok(!JSON.stringify(passwordArgs(base)).includes(secret))
    assert.ok(!(await readFile(env.SSH_ASKPASS,'utf8')).includes(secret))
    const read = async () => {
      const socket = connect(env.DSH_LOGIN_SOCKET)
      const parts = []
      for await (const chunk of socket) parts.push(chunk)
      return Buffer.concat(parts).toString()
    }
    assert.equal(await read(), secret + '\n')
    assert.equal(await read(), '')
  })
  assert.deepEqual(await readdir(home), [])
  await assert.rejects(withAskpass(home, 'first\nsecond', signal, () => {}), /密码/)
})

test('isolated user keys are stable, separate from manual paths and derived from the private key', async () => {
  const home = await dir()
  const target = { ...base, identityFile: join(home, 'existing') }
  await writeFile(target.identityFile, 'unchanged')
  const a = await loginKey(home, target, signal)
  const b = await loginKey(home, { ...target, user: 'other' }, signal)
  assert.notEqual(a.key, b.key)
  await writeFile(a.identityFile + '.pub', b.key)
  assert.deepEqual(await loginKey(home, target, signal), a)
  assert.equal(await readFile(target.identityFile,'utf8'), 'unchanged')
  if (process.platform !== 'win32') assert.equal((await stat(a.identityFile)).mode & 0o077,0)
  const script = installScript(a.key, target.name)
  assert.match(script,/S-1-5-32-544/)
  assert.ok(!script.includes('administrators_authorized_keys'))
  assert.throws(() => installScript(a.key + '\nfoo',target.name))
  assert.throws(() => installScript(a.key,"a'; exit"))
  const admin = installScript(a.key, target.name, { admin: true })
  assert.match(admin, /administrators_authorized_keys/)
  assert.match(admin, /icacls\.exe/)
  assert.doesNotMatch(admin, /DSH_ADMIN_ACCOUNT|Confirm-KeyAccess/)
  for (const source of [script,admin]) {
    assert.match(source,/Deadline\(180000\)/)
    assert.ok(source.indexOf('::Deadline(')<source.indexOf("Open-KeyFile 'Inspect'"))
    assert.doesNotMatch(source,/OpenOrCreate|Stop-Process/)
  }
})

async function fixture(t, { trusted = true, fail = '', methods = loginMethods(denial) } = {}) {
  const home = await dir()
  const generated = join(home, 'auto-key')
  const counts = { starts: 0, logins: 0, closes: 0 }
  const vm = createWorkspace(home, { workspaceRegistry: registry(['a','b']),
    manage: async () => { counts.starts++; return { signal, close: () => counts.closes++, error: () => 'tunnel' } },
    hostKeys: {
      inspect: async () => ({ alias: 'dsh-vm-test_win11', kind: 'ED25519', fingerprint: 'fixture' }),
      save: async () => { trusted = true }
    },
    enroll: async (_, target, pass) => {
      counts.logins++
      assert.ok(trusted)
      assert.equal(pass, secret)
      assert.equal(target.user, 'tester')
      assert.equal(target.identityFile, base.identityFile)
      if (fail === 'password') throw new Error('Windows 登录失败')
      return generated
    },
    send: async target => {
      if (!trusted) throw Object.assign(new Error('unknown'), { unknownKey: 'ED25519' })
      if (fail === 'verify' || target.identityFile !== generated)
        throw Object.assign(new Error(denial), { loginMethods: methods })
      return { meta: { state: 'ready', os: 'Windows', hostname: 'test' } }
    }
  })
  t.after(() => vm.dispose())
  const ui = (action, extra = {}, sessionId = 'a') => vm.ui({ sessionId, action, ...extra },signal)
  await ui('save', { host: base })
  const start = () => ui('auto', { name: base.name, project: 'demo', password: 'device-password' })
  const login = token => ({ token, user: 'tester', windowsPassword: secret, identityFile: 'ignored' })
  return { counts, ui, start, login, generated, home }
}

for (const trusted of [true, false]) {
  test('enroll and reconnect with ' + (trusted ? 'an already verified host' : 'a new host'), async t => {
    const { ui, start, login, generated, counts, home } = await fixture(t, { trusted })
    let first = await start()
    if (!trusted) {
      await assert.rejects(ui('login', login(first.trust.token)), /失效/)
      first = await ui('trust', { token: first.trust.token })
    }
    const { token } = first.login
    assert.equal(first.active,null)
    assert.equal((await ui('list')).login,undefined)
    await assert.rejects(ui('login', login(token), 'b'), /失效/)
    await assert.rejects(ui('trust', { token }), /失效/)
    const value = await ui('login', login(token))
    assert.equal(value.active.project,'demo')
    assert.equal(value.hosts[0].user,'tester')
    assert.equal(value.hosts[0].identityFile,generated)
    assert.equal(counts.starts,1)
    await assert.rejects(ui('login',login(token)),/失效/)
    const contents = JSON.stringify(value) + await readFile(join(home,'targets.json'),'utf8')
    assert.ok(!contents.includes(secret) && !contents.includes('device-password'))
    await ui('disconnect')
    assert.equal((await start()).active.hostname,'test')
    assert.equal(counts.logins,1)
  })
}

for (const fail of ['cancel', 'password', 'verify']) {
  test('no new profile, attachment or automatic password retry on ' + fail, async t => {
    const { ui, start, login, counts } = await fixture(t, { fail })
    const { login: { token } } = await start()
    if (fail === 'cancel') await ui('cancelTrust',{ token })
    else await assert.rejects(ui('login',login(token)),fail === 'password' ? /登录失败/ : /密钥登录验证失败/)
    assert.equal(counts.logins,fail === 'cancel' ? 0 : 1)
    assert.equal(counts.closes,1)
    assert.equal((await ui('list')).active,null)
    assert.equal((await ui('list')).hosts[0].identityFile,base.identityFile)
    await assert.rejects(ui('login',login(token)),/失效/)
  })
}

test('no account password prompt if the SSH server does not offer password auth', async t => {
  const { start, counts } = await fixture(t, { methods: ['publickey'] })
  await assert.rejects(start(), /未提供密码登录/)
  assert.equal(counts.logins,0)
})

const aclReview = {file:'C:\\Users\\tester\\.ssh\\authorized_keys',users:['LAB\\other'],inherited:true}

// This is a transport double. Only feed synthetic reports to the parser.
const reportLine='DSH_KEY_ACCESS '+Buffer.from(JSON.stringify(aclReview)).toString('base64')
const readyLine='DSH_KEY_READY'
const pqWarning='** WARNING: connection is not using a post-quantum key exchange algorithm.\r\n'

function scriptedLogin(initial=[reportLine+'\r\n']) {
  const stdout=new EventEmitter()
  const input=[]
  const stdin=new Writable({write(data,_,cb){input.push(data.toString());cb()}})
  let finish
  const result=exchangeLogin(callback=>{
    finish=callback
    return {stdout,stdin,kill(){throw Error('unexpected timeout')}}
  },'request','fixture',signal)
  for (const chunk of initial) stdout.emit('data',Buffer.from(chunk))
  return {result,input,finish(tail,{err=null,stderr='',prefix=initial.join('')}={}){
    finish(err,Buffer.from(prefix+tail),Buffer.from(pqWarning+stderr))
  }}
}

test('repair accepts split records and extra blank lines without sending a second confirmation',async()=>{
  for(const initial of [[reportLine+'\r\n'],[' \t\r','\n',reportLine.slice(0,11),reportLine.slice(11)+'\r','\n\n']]) {
    const login=scriptedLogin(initial)
    const review=await login.result
    assert.deepEqual(review.review,aclReview)
    assert.deepEqual(login.input,['request'])
    const completed=review.confirm(signal)
    login.finish('\r\n  \t\n'+readyLine+'\r\n\r\n')
    assert.equal(await completed,'fixture')
    assert.deepEqual(login.input,['request','CONFIRM_KEY_ACCESS\r\n'])
    assert.throws(()=>review.confirm(signal),/失效/)
  }
})

test('a missing, duplicated, mismatched or failed response cannot confirm a repair',async()=>{
  for(const [tail,options,expected] of [
    ['\r\n',{},/缺少完成回执/],
    [readyLine+'\n'+readyLine,{},/回执异常/],
    ['unexpected private output\n'+readyLine,{},/回执异常/],
    [readyLine,{prefix:reportLine+'x\n'},/记录不匹配/],
    [readyLine,{err:{code:255}},/exit code=255/],
    ['',{err:{killed:true,signal:'SIGTERM'}},/超时/],
    [readyLine,{stderr:'DSH_LOGIN_ERROR DSH_ACL_VERIFY RuntimeException 0x80131501 50\n'},/回读的权限/]
  ]) {
    const login=scriptedLogin()
    const completed=(await login.result).confirm(signal)
    login.finish(tail,options)
    await assert.rejects(completed,err=>{
      assert.match(err.diagnostic,expected)
      assert.match(err.diagnostic,/\[SSH\] exit code=/)
      assert.doesNotMatch(err.diagnostic,/DSH_KEY_ACCESS|private output|post-quantum/)
      return true
    })
  }
})

test('diagnostics include Windows stage, exception and error code without echoing input or output',async()=>{
  const login=scriptedLogin()
  const completed=(await login.result).confirm(signal)
  login.finish('untrusted output',{err:{code:1},stderr:[
    'DSH_LOGIN_STEP CHECK','DSH_LOGIN_STEP APPLY',
    'DSH_LOGIN_ERROR DSH_EXCEPTION UnauthorizedAccessException 0x80070005 38',
    'ssh-ed25519 example '+secret,reportLine,'C:\\Users\\tester'
  ].join('\r\n')})
  await assert.rejects(completed,err=>{
    assert.match(err.diagnostic,/写入权限/)
    assert.match(err.diagnostic,/没有执行此操作所需的权限/)
    assert.match(err.diagnostic,/UnauthorizedAccessException.*0x80070005.*38/)
    assert.doesNotMatch(err.diagnostic,/tester|other|ssh-ed25519|only-for-login|DSH_KEY_ACCESS|untrusted/)
    return true
  })
})

test('SSH exit while waiting preserves the cause when the user subsequently confirms',async()=>{
  const login=scriptedLogin()
  const review=await login.result
  login.finish('',{err:{code:255},stderr:'DSH_LOGIN_STEP WAIT\nConnection reset by peer\n'})
  await assert.rejects(review.confirm(signal),err=>/等待用户确认/.test(err.diagnostic) &&
    /连接被关闭或中断/.test(err.diagnostic) && /255/.test(err.diagnostic))
  assert.deepEqual(login.input,['request'])
})

async function repairFixture(t, rejectKey=false, trustTimeout=120000) {
  const calls={password:0, repair:0, cancel:0, close:0}
  const home=await dir()
  const generated=join(home,'approved')
  const vm=createWorkspace(home,{
    workspaceRegistry:registry(['a','side']),trustTimeout,
    manage:async()=>({signal, close:()=>calls.close++}),
    enroll:async(_,host,pass)=>{
      assert.equal(host.user,'tester')
      assert.equal(pass,secret)
      calls.password++
      return {review:aclReview,confirm:async s=>{
        s.throwIfAborted()
        calls.repair++
        return generated
      },cancel:()=>calls.cancel++}
    },
    send:async host=>{
      if(host.identityFile!==generated || rejectKey) throw Object.assign(new Error(denial),{loginMethods:loginMethods(denial)})
      assert.equal(host.user,'tester')
      return {meta:{state:'ready',os:'Windows',hostname:'lab'}}
    }
  })
  t.after(()=>vm.dispose())
  const ui=(action,data={},sessionId='a')=>vm.ui({action,sessionId,expectedWorkspaceId:'workspace-0',...data},signal)
  await ui('save',{host:base})
  const {login}=await ui('auto',{name:base.name,project:'demo',password:'device'})
  const result=await ui('login',{token:login.token,user:'tester',windowsPassword:secret})
  assert.equal(result.active,null)
  assert.equal(result.repairKeys.user,'tester')
  assert.deepEqual(result.repairKeys.users,aclReview.users)
  assert.equal(result.repairKeys.file,aclReview.file)
  assert.equal(result.repairKeys.inherited,true)
  assert.ok(!JSON.stringify(result).includes(secret))
  assert.ok(!JSON.stringify(await ui('list',{},'side')).includes('authorized_keys'))
  assert.ok(!(await readFile(join(home,'targets.json'),'utf8')).includes('authorized_keys'))
  assert.equal(calls.repair,0)
  return {ui,token:result.repairKeys.token,calls,generated}
}

test('one ACL confirmation stays with its initiator and verifies the key before attaching',async t=>{
  const {ui,token,calls,generated}=await repairFixture(t)
  await assert.rejects(ui('repairKeys',{token},'side'),/失效/)
  await assert.rejects(ui('repairKeys',{token:'old'}),/失效/)
  await assert.rejects(ui('login',{token}),/失效/)
  assert.equal(calls.repair,0)
  const result=await ui('repairKeys',{token,user:'ignored',file:'ignored',users:['ignored']})
  assert.equal(result.active.user,'tester')
  assert.equal(result.hosts[0].identityFile,generated)
  assert.deepEqual(calls,{password:1,repair:1,cancel:0,close:0})
  await assert.rejects(ui('repairKeys',{token}),/失效/)
})

for(const action of ['cancelTrust','disconnect']) test(action+' cancels the outstanding permission review',async t=>{
  const {ui,token,calls}=await repairFixture(t)
  await ui(action,{token})
  await assert.rejects(ui('repairKeys',{token}),/失效/)
  assert.deepEqual(calls,{password:1,repair:0,cancel:1,close:1})
  assert.equal((await ui('list')).hosts[0].identityFile,base.identityFile)
})

test('expired ACL prompts close the exchange and cannot be confirmed',async t=>{
  const {ui,token,calls}=await repairFixture(t,false,300)
  await new Promise(resolve=>setTimeout(resolve,400))
  await assert.rejects(ui('repairKeys',{token}),/失效/)
  assert.deepEqual(calls,{password:1,repair:0,cancel:1,close:1})
})

test('Windows reviews explicit and inherited grants, protects other entries and reuses the public key',
  {skip:process.platform!=='win32',timeout:90000},async t=>{
    const root=await dir()
    const folder=join(root,'.ssh')
    const file=join(folder,'authorized_keys')
    await mkdir(folder)
    const env={...process.env,DSH_TEST_PROFILE:root}
    for(const k of Object.keys(env)) if(k.toLowerCase()==='psmodulepath') delete env[k]
    const args=['-NoProfile','-NonInteractive','-Command']
    const options={env,windowsHide:true,timeout:12000}
    const ps=async code=>(await promisify(execFile)('powershell.exe',[...args,code],options)).stdout.trim()
    const fake='S-1-5-21-100-200-300-1003'
    const setup=[
      "$ErrorActionPreference='Stop'",
      "$dir=Join-Path $env:DSH_TEST_PROFILE '.ssh'",
      "$p=Join-Path $dir 'authorized_keys'",
      "$me=[Security.Principal.WindowsIdentity]::GetCurrent().User",
      "$other=[Security.Principal.SecurityIdentifier]::new('"+fake+"')",
      "$deny=[Security.Principal.SecurityIdentifier]::new('S-1-5-21-100-200-300-1004')"
    ].join('; ')+'; '
    await ps(setup+[
      '$a=Get-Acl -LiteralPath $dir',
      '$a.SetAccessRuleProtection($true,$false)',
      "$a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($me,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))",
      "$a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($other,'Read','ObjectInherit','None','Allow'))",
      '[IO.Directory]::SetAccessControl($dir,$a)'
    ].join('; '))
    const key='ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI'+'a'.repeat(43)
    const original='# keep this line\n'+key+' existing\n'
    await writeFile(file,original)
    await ps(setup+[
      '$a=Get-Acl -LiteralPath $p',
      '$a.SetOwner($me)',
      "$a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($deny,'Delete','Deny'))",
      "$a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-5-18'),'FullControl','Allow'))",
      "$a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'),'FullControl','Allow'))",
      '[IO.File]::SetAccessControl($p,$a)'
    ].join('; '))
    const parent=await ps(setup+'(Get-Acl -LiteralPath $dir).Sddl')
    // Simulate ordinary membership; fixtures never refer to a real user profile.
    const script=installScript(key,'fixture')
      .replaceAll('$env:USERPROFILE','$env:DSH_TEST_PROFILE')
      .replace('$identity.Groups.Value', '@()')
    assert.ok(!script.includes('USERPROFILE') && !script.includes('ProgramData'))
    let releaseBusyFile
    const start=finish=>{
      const child=execFile('powershell.exe',[...args,'-'],{...options,encoding:'buffer'},finish)
      let trace=''
      child.stderr.on('data',chunk=>{
        trace+=chunk.toString()
        if (releaseBusyFile && trace.includes('DSH_KEY_RETRY ')) {
          trace=''
          releaseBusyFile()
          releaseBusyFile=undefined
        }
      })
      return child
    }
    // On Windows a second opener with FileShare.Read conflicts with this
    // handle's write access. Release on the actual retry, independent of CPU load.
    async function brieflyBusy(action) {
      const held=await open(file,'r+')
      let closing
      releaseBusyFile=()=>{closing=held.close()}
      try {
        const result=await action()
        assert.ok(closing,'the opener must have retried')
        return result
      } finally {
        releaseBusyFile=undefined
        await (closing ?? held.close())
      }
    }
    const login=()=>exchangeLogin(start,script,'fixture',signal)
    const exclusive=()=>ps(setup+"$f=[IO.File]::Open($p,'Open','ReadWrite','None'); $f.Dispose(); 'released'")
    // An older PowerShell login can still have read/write access. Inspection
    // must be possible while the writer remains open, not after a retry.
    async function whileOldWriterIsOpen(action) {
      // Reproduce the old plugin's exact FileShare.Read handle in a second
      // process. A new writer would be denied even with FileShare.ReadWrite.
      const ready=Promise.withResolvers()
      const cmd=setup+"$h=[IO.File]::Open($p,'Open','ReadWrite','Read'); "+
        "try { [Console]::WriteLine('held'); [void][Console]::ReadLine() } finally { $h.Dispose() }"
      const holder=promisify(execFile)('powershell.exe',[...args,cmd],options)
      holder.child.stdout.once('data',()=>ready.resolve())
      try {
        await Promise.race([ready.promise,holder.then(()=>assert.fail('lock exited early'))])
        const value=await action()
        assert.equal(holder.child.exitCode,null)
        return value
      } finally {
        holder.child.stdin.end()
        await holder
      }
    }
    const review=await whileOldWriterIsOpen(login)
    t.after(()=>review.cancel())
    assert.equal(review.review.file,file)
    assert.deepEqual(review.review.users,[fake])
    assert.equal(review.review.inherited,true)
    assert.equal(await readFile(file,'utf8'),original)
    assert.equal(await exclusive(),'released')
    assert.equal(await brieflyBusy(()=>review.confirm(signal)),'fixture')
    assert.equal(await exclusive(),'released')
    const after=await ps(setup+'(Get-Acl -LiteralPath $p).Sddl')
    assert.ok(!after.includes(fake))
    assert.match(after,/1004\)/)
    assert.match(after,/;;;SY\)/)
    assert.match(after,/;;;BA\)/)
    assert.equal(await ps(setup+'(Get-Acl -LiteralPath $dir).Sddl'),parent)
    await t.test('read-only inspection reuses the installed key while an old writer is still open',async()=>{
      const modified=(await stat(file)).mtimeMs
      assert.equal(await whileOldWriterIsOpen(login),'fixture')
      assert.equal((await stat(file)).mtimeMs,modified)
      assert.equal(await readFile(file,'utf8'),original)
    })
    await t.test('missing key requires append without an ACL change, then becomes read-only',async()=>{
      await writeFile(file,'# existing')
      assert.equal(await brieflyBusy(login),'fixture')
      assert.equal(await readFile(file,'utf8'),'# existing\n'+key+' dsh-rustdesk-fixture\n')
      assert.equal(await ps(setup+'(Get-Acl -LiteralPath $p).Sddl'),after)
      assert.equal(await whileOldWriterIsOpen(login),'fixture')
      await writeFile(file,original)
    })
    const grant="$a=Get-Acl -LiteralPath $p; $a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($other,'Read','Allow')); [IO.File]::SetAccessControl($p,$a)"
    await ps(setup+grant)
    const originalAcl=await ps(setup+'(Get-Acl -LiteralPath $p).Sddl')
    for(const [kind,src,expected] of [
      ['open pipe',script.replace('$decision.Wait(120000)','$decision.Wait(450)'),/DSH_ACL_TIMEOUT/],
      ['disconnected pipe',script,/DSH_ACL_CANCELLED/],
      ['invalid confirmation',script,/DSH_ACL_CANCELLED/]
    ]) await t.test('Windows releases the pending login with '+kind,async()=>{
      const finished=Promise.withResolvers()
      let child
      const pending=await exchangeLogin(callback=>{
        child=start((err,...rest)=>{ callback(err,...rest); finished.resolve(err) })
        return child
      },src,'fixture',signal)
      try {
        // Do not signal cancellation or close stdin in the open-pipe case.
        if(kind==='disconnected pipe') child.stdin.end()
        if(kind==='invalid confirmation') child.stdin.end('CANCEL\r\n')
        const err=await finished.promise
        assert.equal(err?.code,1)
        assert.ok(!err.killed)
        await assert.rejects(pending.confirm(signal),e=>expected.test(e.diagnostic))
      } finally { pending.cancel() }
      assert.equal(await exclusive(),'released')
      assert.equal(await readFile(file,'utf8'),original)
      assert.equal(await ps(setup+'(Get-Acl -LiteralPath $p).Sddl'),originalAcl)
    })
    await t.test('Windows watchdog ends only the stalled login and frees its open handle',async()=>{
      // Inject a stall inside the read-only section. Do not rely on the
      // parent closing the input pipe or the execFile timeout.
      const stalled=script.replace('::Deadline(180000)','::Deadline(2000)')
        .replace('  $before = $opened.Before','  LoginStep \'STALLED\'\r\n  Start-Sleep -Seconds 30\r\n  $before = $opened.Before')
      let log=''
      await assert.rejects(exchangeLogin(cb=>{
        const child=start(cb)
        child.stderr.on('data',chunk=>{log+=chunk.toString()})
        return child
      },stalled,'fixture',signal),e=>/运行时限/.test(e.message) && /exit code=124/.test(e.diagnostic))
      assert.match(log,/DSH_LOGIN_STEP STALLED/)
      assert.equal(await exclusive(),'released')
      assert.equal(await readFile(file,'utf8'),original)
      assert.equal(await ps(setup+'(Get-Acl -LiteralPath $p).Sddl'),originalAcl)
    })
    await t.test('waiting never holds the key file and replacement content invalidates approval',async()=>{
      const edited=await login()
      t.after(()=>edited.cancel())
      await writeFile(file,'# changed by another program\n')
      await assert.rejects(edited.confirm(signal),err=>/DSH_KEY_CHANGED/.test(err.diagnostic))
      assert.equal(await readFile(file,'utf8'),'# changed by another program\n')
      assert.equal(await ps(setup+'(Get-Acl -LiteralPath $p).Sddl'),originalAcl)
      await writeFile(file,original)
    })
    await t.test('an identical replacement file cannot reuse the original approval',async()=>{
      const replaced=await login()
      t.after(()=>replaced.cancel())
      const saved=join(folder,'original')
      await rename(file,saved)
      await writeFile(file,original)
      try {
        const copied=await ps(setup+[
          "$acl=[Security.AccessControl.FileSecurity]::new()",
          "$acl.SetSecurityDescriptorSddlForm((Get-Acl -LiteralPath (Join-Path $dir 'original')).Sddl,[Security.AccessControl.AccessControlSections]'Owner,Access')",
          '[IO.File]::SetAccessControl($p,$acl)',
          '(Get-Acl -LiteralPath $p).Sddl'
        ].join('; '))
        assert.equal(copied,originalAcl)
        await assert.rejects(replaced.confirm(signal),err=>/DSH_KEY_CHANGED/.test(err.diagnostic))
        assert.equal(await ps(setup+'(Get-Acl -LiteralPath $p).Sddl'),originalAcl)
        assert.equal(await readFile(file,'utf8'),original)
      } finally {
        await rename(file,join(folder,'replacement'))
        await rename(saved,file)
      }
    })
    await t.test('confirmation cannot recreate a removed authorization file',async()=>{
      const removed=await login()
      t.after(()=>removed.cancel())
      const backup=join(root,'test-backup')
      await rename(file,backup)
      await assert.rejects(removed.confirm(signal),err=>/DSH_KEY_CHANGED/.test(err.diagnostic))
      await assert.rejects(stat(file),{code:'ENOENT'})
      await rename(backup,file)
    })
    await t.test('persistent contention stops after five retries, without a write or a new login',async()=>{
      const busy=await login()
      t.after(()=>busy.cancel())
      const held=await open(file,'r+')
      try {
        await assert.rejects(busy.confirm(signal),err=>/仍被占用/.test(err.message) &&
          /确认后重新打开/.test(err.diagnostic) && /共重试 5 次，累计等待 4\.2 秒/.test(err.diagnostic) &&
          /0x80070020/.test(err.diagnostic))
      } finally {await held.close()}
      assert.equal(await ps(setup+'(Get-Acl -LiteralPath $p).Sddl'),originalAcl)
      assert.equal(await readFile(file,'utf8'),original)
    })
    const stale=await login()
    t.after(()=>stale.cancel())
    await ps(setup+grant.replace("'Read','Allow'","'Write','Allow'"))
    const changed=await ps(setup+'(Get-Acl -LiteralPath $p).Sddl')
    await assert.rejects(stale.confirm(signal),err=>/权限已变化/.test(err.message) &&
      /DSH_ACL_CHANGED/.test(err.diagnostic) && /复核原权限/.test(err.diagnostic) && !err.diagnostic.includes(fake))
    assert.equal(await ps(setup+'(Get-Acl -LiteralPath $p).Sddl'),changed)
    const direct=await login()
    t.after(()=>direct.cancel())
    assert.equal(direct.review.inherited,false)
    assert.equal(await direct.confirm(signal),'fixture')
    assert.equal(await ps(setup+'(Get-Acl -LiteralPath $p).Sddl'),after)
    assert.equal(await readFile(file,'utf8'),original)
    await t.test('missing file uses create-new, then reviews inherited grants before writing',async()=>{
      await rename(file,join(folder,'previous'))
      const created=await login()
      t.after(()=>created.cancel())
      assert.equal(created.review.inherited,true)
      assert.equal(await readFile(file,'utf8'),'')
      assert.equal(await exclusive(),'released')
      assert.equal(await created.confirm(signal),'fixture')
      assert.equal(await readFile(file,'utf8'),key+' dsh-rustdesk-fixture\n')
      assert.equal(await whileOldWriterIsOpen(login),'fixture')
    })
  })

test('failed key verification after ACL repair never repeats password login or binds the workspace',async t=>{
  const {ui,token,calls}=await repairFixture(t,true)
  await assert.rejects(ui('repairKeys',{token}),/密钥登录验证失败/)
  assert.equal(calls.password,1)
  assert.equal(calls.repair,1)
  assert.equal((await ui('list')).active,null)
  assert.equal((await ui('list')).hosts[0].identityFile,base.identityFile)
})
