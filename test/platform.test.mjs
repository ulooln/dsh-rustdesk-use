import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import ssh2 from '../vendor/ssh2.cjs'
import { managedAsset, binary, startManaged } from '../managed.mjs'
import { openSSH, rustdeskApp, managedEnv } from '../control-platform.mjs'
import { createHostKeys, hostAlias } from '../hostkey.mjs'
import { sshArgs, sshFailure } from '../transport.mjs'
import { windowsLogin, loginKey } from '../login.mjs'

const signal=new AbortController().signal
const folder=()=>mkdtemp(join(process.env.VM_TEST_DIR||tmpdir(),'host test-'))
const password='only-a-fixture!'
const pair={identityFile:'generated',key:'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI'+'a'.repeat(43)}
const fileId='A'.repeat(64), aclId='B'.repeat(64)
const acl={file:'C:\\Users\\tester\\.ssh\\authorized_keys',users:['LAB\\other'],inherited:true}
const report='DSH_KEY_ACCESS '+Buffer.from(JSON.stringify({...acl,fileId,aclId})).toString('base64')
const fixtureKey=ssh2.utils.generateKeyPairSync('ed25519')

test('Windows enrollment ships with no dependency build or native extension at install time',async()=>{
  const read=name=>readFile(new URL('../'+name,import.meta.url),'utf8')
  const pkg=JSON.parse(await read('package.json'))
  const lock=JSON.parse(await read('package-lock.json'))
  assert.equal(lock.version,pkg.version)
  assert.deepEqual(Object.keys(lock.packages),[''])
  assert.deepEqual({...pkg.dependencies,...pkg.optionalDependencies},{})
  for(const stage of ['preinstall','install','postinstall','prepare']) assert.equal(pkg.scripts[stage],undefined)
  for(const file of ['vendor/ssh2.cjs','vendor/ssh2.NOTICES.txt']) assert.ok(pkg.files.includes(file))
  assert.match(await read('vendor/ssh2.NOTICES.txt'),/ssh2@2\.0\.0/)
  assert.doesNotMatch(await read('vendor/ssh2.cjs'),/require\(["'](?:cpu-features|[^"']*\.node)["']\)/)
  assert.equal(typeof ssh2.Client,'function')
})

test('select a pinned tunnel executable per host, refuse unsupported downloads and malformed assets',async()=>{
  const digests=new Set()
  const dir=await folder()
  for (const [platform,os] of [['win32','windows'],['darwin','darwin'],['linux','linux']]) {
    for (const arch of ['x64','arm64']) {
      const {digest,url,filename}=managedAsset(platform,arch)
      const version=platform==='linux'?'0.2.0':'0.5.0'
      const suffix=os+'-'+(arch==='x64'?'amd64':'arm64')+(platform==='win32'?'.exe':'')
      assert.equal(filename,'rdcli-'+version+'-'+suffix)
      assert.ok(url.endsWith('/v'+version+'/rdcli-'+suffix))
      assert.match(digest,/^[a-f\d]{64}$/)
      digests.add(digest)
      let called
      await assert.rejects(binary(dir,signal,{platform,arch,download:async u=>{called=u;return new Response('invalid')}}),/校验失败/)
      assert.equal(called,url)
    }
  }
  assert.equal(digests.size,6)
  for(const [os,cpu] of [['win32','ia32'],['__proto__','x64'],['linux','version']])
    assert.throws(()=>managedAsset(os,cpu),/手动隧道/)
})

test('host tool selection and minimal tunnel environment are independent of the viewer',()=>{
  const env={ProgramFiles:'C:\\Program Files',SystemRoot:'C:\\Windows',APPDATA:'private',
    RDC_TOKEN:'discard',NODE_OPTIONS:'discard',XDG_CONFIG_HOME:'/cfg'}
  assert.equal(openSSH('ssh','win32',env,()=>true),'C:\\Windows\\System32\\OpenSSH\\ssh.exe')
  assert.equal(rustdeskApp('win32',env,()=>true),'C:\\Program Files\\RustDesk\\RustDesk.exe')
  assert.equal(rustdeskApp('darwin',env,()=>true),'/Applications/RustDesk.app/Contents/MacOS/RustDesk')
  assert.equal(rustdeskApp('linux',env,()=>true),'rustdesk')
  assert.deepEqual(managedEnv('win32',env),{SystemRoot:env.SystemRoot,APPDATA:'private'})
  assert.deepEqual(managedEnv('linux',env),{XDG_CONFIG_HOME:'/cfg'})
})

// In-process, loopback only. Never run any received script or touch the user's keys.
async function fixture(t,replies=[],reject=false) {
  const home=await folder()
  const pins=createHostKeys(home,null)
  const seen={connections:0,auth:0,scripts:[]}
  const peers=new Set()
  const server=new ssh2.Server({hostKeys:[fixtureKey.private]},conn=>{
    peers.add(conn)
    seen.connections++
    conn.on('error',()=>{})
    conn.on('close',()=>peers.delete(conn))
    conn.on('authentication',ctx=>{
      if(ctx.method!=='password') return ctx.reject(['password'])
      seen.auth++
      if (reject || ctx.username!=='tester' || ctx.password!==password) return ctx.reject(['password'])
      ctx.accept()
    })
    conn.on('session',accept=>{
      accept().on('exec',(allow,deny,info)=>{
        assert.equal(info.command,'powershell.exe -NoLogo -NoProfile -NonInteractive -Command -')
        const stream=allow()
        let text=''
        stream.on('error',()=>{})
        stream.on('data',b=>{text+=b})
        stream.on('end',()=>{
          assert.ok(!text.includes(password))
          const next=replies[seen.scripts.length]
          seen.scripts.push(text)
          if (next===undefined) return
          stream.write(next+'\r\n')
          stream.exit(0)
          stream.end()
        })
      })
    })
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{ for(const peer of peers) peer.end(); server.close() })
  const target={name:'loopback',port:server.address().port,user:'tester',rustdeskId:'123456789',serverMode:'public'}
  const file=join(home,'known_hosts')
  const trust=(key=fixtureKey.public)=>writeFile(file,hostAlias(target)+' '+key+'\n')
  const login=(active=signal)=>windowsLogin(target,password,active,pair,pins)
  return {seen,pins,target,home,file,trust,login,peers}
}

test('Windows login uses one pinned connection and awaits confirmation before a second command',{timeout:15000},async t=>{
  const f=await fixture(t,[report,'DSH_KEY_REPAIRED '+fileId+' '+aclId])
  await f.trust()
  const exchange=await f.login()
  assert.deepEqual(exchange.review,acl)
  assert.equal(f.seen.scripts.length,1)
  assert.equal(await exchange.confirm(signal),pair.identityFile)
  await assert.rejects(exchange.confirm(signal),/失效/)
  assert.equal(f.seen.connections,1)
  assert.equal(f.seen.auth,1)
  assert.equal(f.seen.scripts.length,2)
  assert.match(f.seen.scripts[1],/\$phase = 'repair'/)
  assert.ok(!(await readFile(f.file,'utf8')).includes(password))
})

test('Windows enrollment requires the trusted alias and refuses a changed key before authentication',{timeout:15000},async t=>{
  const f=await fixture(t)
  await assert.rejects(f.login(),/受信任/)
  await f.trust(ssh2.utils.generateKeyPairSync('ed25519').public)
  await assert.rejects(f.login(),/指纹|主机密钥/)
  await f.trust()
  await writeFile(f.file,'@revoked '+hostAlias(f.target)+' '+fixtureKey.public+'\n',{flag:'a'})
  await assert.rejects(f.login(),/撤销|核对/)
  assert.equal(f.seen.auth,0)
  assert.deepEqual(f.seen.scripts,[])
})

test('Windows enrollment never retries the password or opens another connection after cancellation',{timeout:15000},async t=>{
  const bad=await fixture(t,[],true)
  await bad.trust()
  await assert.rejects(bad.login(),/Windows 登录失败/)
  assert.equal(bad.seen.auth,1)
  const f=await fixture(t,[report])
  await f.trust()
  const review=await f.login()
  review.cancel()
  await assert.rejects(review.confirm(signal),/失效/)
  assert.equal(f.seen.scripts.length,1)
  assert.equal(f.seen.connections,1)
})

test('Windows setup reuses login for a missing file and handles an interrupted request',{timeout:15000},async t=>{
  const f=await fixture(t,['DSH_KEY_MISSING '+fileId,'DSH_KEY_READY'])
  await f.trust()
  assert.equal(await f.login(),pair.identityFile)
  assert.equal(f.seen.connections,1)
  assert.equal(f.seen.auth,1)
  assert.match(f.seen.scripts[1],/\$phase = 'create'/)
  const controller=new AbortController()
  const interrupted=f.login(controller.signal)
  setTimeout(()=>controller.abort(),500)
  await assert.rejects(interrupted,{name:'AbortError'})
})

test('system OpenSSH can scan and save a temporary loopback host alias, including paths with spaces',{timeout:30000},async t=>{
  const f=await fixture(t)
  const login=await loginKey(f.home,f.target,signal)
  assert.match(login.key,/^ssh-ed25519 /)
  // Keep the real client's trust store inside this fixture. It must reject an
  // unknown host first, then report only a login failure after user approval.
  const tryKey=async()=>{
    const args=sshArgs({...f.target,identityFile:login.identityFile})
    const file=f.file.replaceAll('\\','/')
    args.unshift('-o','UserKnownHostsFile="'+file+'"','-o','GlobalKnownHostsFile=none')
    try {
      await promisify(execFile)(openSSH('ssh'),args,{encoding:'buffer',windowsHide:true,timeout:7000})
    } catch (error) {return sshFailure(f.target,error,error.stderr)}
    assert.fail('unexpected login')
  }
  assert.equal((await tryKey()).unknownKey,'ED25519')
  const candidate=await f.pins.inspect(f.target,'ED25519',signal)
  await f.pins.save(f.target,candidate,signal)
  const keys=await f.pins.pinnedKeys(f.target,signal)
  assert.ok(keys.has(fixtureKey.public.split(' ')[1]))
  assert.deepEqual((await tryKey()).loginMethods,['password'])
  assert.equal(f.seen.auth,0)
})

test('verified native rdcli starts the loopback listener and releases it without connecting to a peer',
  {skip:!process.env.VM_TEST_RDCLI,timeout:15000},async t=>{
    const home=await folder()
    const bytes=await readFile(process.env.VM_TEST_RDCLI)
    const program=await binary(home,signal,{download:async()=>new Response(bytes)})
    const {createServer}=await import('node:net')
    const reservation=createServer()
    reservation.listen(0,'127.0.0.1')
    await once(reservation,'listening')
    const port=reservation.address().port
    await new Promise(resolve=>reservation.close(resolve))
    const tunnel=await startManaged(home,{rustdeskId:'123456789',serverMode:'public',port},password,signal,
      {binary:async()=>program})
    t.after(()=>tunnel.close())
    assert.match(tunnel.diagnostic(),/listening on 127\.0\.0\.1/)
    const bind=async()=>{
      const check=createServer()
      check.listen(port,'127.0.0.1')
      await once(check,'listening')
      await new Promise(resolve=>check.close(resolve))
    }
    await assert.rejects(bind(),{code:'EADDRINUSE'})
    tunnel.close()
    assert.ok(tunnel.signal.aborted)
    for (let retry=0;;retry++) {
      try { await bind(); break }
      catch(error) {
        if (error.code!=='EADDRINUSE' || retry>=40) throw error
        await sleep(50)
      }
    }
  })
