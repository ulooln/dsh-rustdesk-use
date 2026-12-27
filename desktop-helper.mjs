import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { readFile, readdir, lstat, realpath, mkdir } from 'node:fs/promises'
import { promisify } from 'node:util'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createInterface } from 'node:readline/promises'
import { computerAction, pointerMethods, listenForPair, packets, pairingCode, writePacket, newerHelper } from './desktop-channel.mjs'
import { encode, identifier, partsOf, receive, sha256 } from './wire.mjs'
import { handle } from './runner.mjs'
import { desktopSandbox, prepareDesktopSandbox } from './sandbox.mjs'
import pkg from './package.json' with { type: 'json' }

const helperDir = fileURLToPath(new URL('.',import.meta.url))
const localSandbox = () => desktopSandbox(helperDir)

// Inspect only our own logon session and desktop. UOI_IO is false on a
// locked desktop or while a different input desktop (e.g. UAC) is active.
const probe = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($id)
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$groups = & "$env:SystemRoot\System32\whoami.exe" /groups /fo csv /nh
if ($LASTEXITCODE -or !(($groups -join ' ') -match '"S-1-16-(\d{1,5})"')) { throw 'Cannot verify integrity' }
$rid = [int]$Matches[1]
$integrity = if ($rid -ge 12288) {'high'} elseif ($rid -ge 8192) {'medium'} else {'low'}
$interactive = [Environment]::UserInteractive
$active = $false
$connected = $false
if ($interactive -and $session -gt 0) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DesktopProbe {
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint id);
  [DllImport("user32.dll")] static extern bool GetUserObjectInformationW(IntPtr h, int kind, out int value, int size, out int needed);
  [DllImport("wtsapi32.dll")] static extern bool WTSQuerySessionInformationW(IntPtr server, int session, int field, out IntPtr buf, out int size);
  [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr buf);
  public static bool InputActive() {
    int input, size;
    return GetUserObjectInformationW(GetThreadDesktop(GetCurrentThreadId()), 6, out input, 4, out size) && input != 0;
  }
  public static bool Connected(int session) {
    int size;
    IntPtr buf;
    if (!WTSQuerySessionInformationW(IntPtr.Zero, session, 8, out buf, out size)) return false;
    try { return size >= 4 && Marshal.ReadInt32(buf) == 0; }
    finally { WTSFreeMemory(buf); }
  }
}
'@
  $connected = [DesktopProbe]::Connected($session)
  $active = $connected -and [DesktopProbe]::InputActive()
}
@{sessionId=$session; user=$id.Name; sid=$id.User.Value; integrity=$integrity; interactive=$interactive; active=$active; connected=$connected
  elevated=$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)} | ConvertTo-Json -Compress
`

export async function desktopState() {
  const shell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const {stdout} = await promisify(execFile)(shell, ['-NoProfile','-NonInteractive','-Command',probe],
    {windowsHide:true, timeout:12000, maxBuffer:16384})
  return JSON.parse(stdout.trim())
}

export function desktopBlock(state, needsInput = true) {
  if (!state || !Number.isInteger(state.sessionId) || state.sessionId < 1 || state.interactive !== true || !state.user)
    return '环境阻塞。桌面助手没有交互式会话，请在测试账户的 Windows 桌面上打开。'
  if (state.elevated !== false || (state.integrity && !['low','medium'].includes(state.integrity)))
    return '环境阻塞。请用普通权限启动桌面助手，不要以管理员身份运行。'
  if (state.connected === false || (state.active !== true && (needsInput || state.connected !== true)))
    return '环境阻塞。请解锁并切回测试账户的当前输入桌面，关闭安全提示后再运行。'
}


// The kit embeds this fixed source so beta.8's existing updater can verify and
// install the same list of files. No request data is compiled or interpolated.
const embeddedSource = /*window-source*/null
export const windowLoader = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$source = ConvertFrom-Json -InputObject ([Console]::ReadLine())
Add-Type -TypeDefinition $source.code -ReferencedAssemblies System.Drawing,System.Windows.Forms,System.Web.Extensions
`
const windowCommand = windowLoader + '[Console]::WriteLine([DshWindow]::Run([Console]::ReadLine(),$source.cursor))'
const cursorCommand = windowLoader + '[DshWindow]::WatchCursor($source.cursor)'

export async function nativeWindow(action,signal) {
  const shell = join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
  const code = embeddedSource ?? await readFile(new URL('./desktop-window.cs',import.meta.url),'utf8')
  signal.throwIfAborted()
  const cursor = pointerMethods.includes(action.method) ? randomUUID() : ''
  const source = JSON.stringify({code,cursor})+'\n'
  const start = command => {
    const work = promisify(execFile)(shell,['-NoProfile','-NonInteractive','-STA','-Command',command],
      {windowsHide:true,timeout:command===cursorCommand ? 25000 : 20000,maxBuffer:24*1024*1024})
    work.child.stdin.on('error',()=>{})
    return work
  }
  const work = start(windowCommand)
  // Run in parallel with the input worker's compilation. The guard receives
  // no action or key data. Closing its pipe requests restoration.
  const guard = cursor && start(cursorCommand)
  const stopped = guard && guard.catch(()=>{})
  const cancel = () => {
    work.child.stdin.destroy()
    if (guard) guard.child.stdin.destroy()
  }
  signal.addEventListener('abort',cancel,{once:true})
  if (guard) guard.child.stdin.write(source)
  work.child.stdin.write(source+JSON.stringify(action)+'\n')
  try {
    const {stdout,stderr} = await work
    if (stderr.includes('DSH_CURSOR_RESTORE_FAILED'))
      console.error('Windows 未确认光标已恢复。请停止桌面操作并检查光标是否可见。')
    return JSON.parse(stdout.trim())
  } catch {
    throw new Error('Windows 窗口组件运行失败或超时，请检查 PowerShell、.NET 和桌面状态。请先核对操作结果。')
  } finally {
    signal.removeEventListener('abort',cancel)
    cancel()
    await stopped
  }
}

// Same ownership and clear protocol as dsh-cua-animations, transported over
// the existing pairing. The renderer receives no keystrokes, text or pixels.
export function animationWorker(signal,log,launch=execFile,systemRoot=process.env.SystemRoot) {
  let child
  function close() {
    if (!child) return
    const previous=child
    child=undefined
    previous.stdin.end()
    const deadline=setTimeout(()=>previous.kill(),1500)
    deadline.unref()
    previous.once('exit',()=>clearTimeout(deadline))
  }
  signal.addEventListener('abort',close,{once:true})
  function send(event) {
    if (child && !signal.aborted && !child.stdin.destroyed) child.stdin.write(JSON.stringify(event)+'\n')
  }
  return {
    async hold(owner,action) {
      if ((!action.windowId && action.method!=='getWindows') || signal.aborted) return
      if (!child) {
        const code=embeddedSource ?? await readFile(new URL('./desktop-window.cs',import.meta.url),'utf8')
        if (signal.aborted) return
        const shell=join(systemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
        const current=launch(shell,['-NoProfile','-NonInteractive','-STA','-Command',windowLoader+'[DshWindow]::Animate()'],
          {windowsHide:true,maxBuffer:65536},()=>{
            if (child===current) {
              child=undefined
              if (!signal.aborted) log('窗口高亮已停止，下次操作将重新启动。')
            }
          })
        current.stdin.on('error',()=>{})
        child=current
        send({code})
      }
      if (!action.windowId) return // Pre-warm on authorized window selection.
      const {method,appId,windowId,x,y,toX,toY,button,count,lines}=action
      send({owner,method,appId,windowId,x,y,toX,toY,button,count,lines})
    },
    control(owner,method) { send({owner,method}) }
  }
}

function windowSession(computer,signal,animation) {
  let frame
  return async (args,owner)=>{
    const action = computerAction(args)
    const {method,appId,windowId} = action
    if (pointerMethods.includes(method)) {
      if (!frame || frame.snapshotId!==action.snapshotId || appId!==frame.appId || windowId!==frame.windowId ||
          Date.now()>frame.expires)
        throw new Error('截图已失效，请重新截图。')
      Object.assign(action,{width:frame.width,height:frame.height})
    }
    if (windowId) frame = undefined
    if (owner && (windowId || method==='getWindows')) await animation?.hold(owner,action).catch(()=>{})
    const result = await computer(action,signal)
    signal.throwIfAborted()
    if (result.state!=='ok') return encode({state:'error',message:result.message || '无法完成窗口操作。'})
    if (method!=='screenshot') return encode(result)
    const {width,height,png} = result
    const snapshotId = randomUUID()
    frame = {width,height,appId,windowId,snapshotId,expires:Date.now()+120000}
    return encode({state:'ok',snapshotId,width,height},Buffer.from(png,'base64'))
  }
}

export async function serveDesktop(socket, { inspect = desktopState, run = handle, sandbox = localSandbox,
  computer = nativeWindow, sandboxIssue, log = () => {}, animator } = {}) {
  const stop = new AbortController()
  socket.once('close',()=>stop.abort())
  socket.once('end',()=>stop.abort())
  const animation=animator ?? (computer===nativeWindow ? animationWorker(stop.signal,log) : undefined)
  const windows = windowSession(computer,stop.signal,animation)
  let project, paired
  for await (const {meta, data} of packets(socket)) {
    if (socket.destroyed) break
    let result, acl
    try {
      const {op} = meta
      const owner=typeof meta.cueOwner==='string' && /^[a-f0-9]{32}$/.test(meta.cueOwner) ? meta.cueOwner : undefined
      if (op==='cue') {
        // One-way lifecycle event. It cannot start an animation or dispatch input.
        if (project && meta.project===project && owner && ['clear','renew'].includes(meta.method))
          animation?.control(owner,meta.method)
        continue
      }
      if (!project) {
        if (op !== 'open') throw new Error('请先配对。')
        identifier(meta.project)
      } else if (project !== meta.project || !['exec','workspaceExec','status','push','pull','computer_use'].includes(op)) {
        throw new Error('桌面请求与已配对的工作区不匹配。')
      }
      if (op === 'push' || op === 'pull') {
        if (partsOf(meta.remote)[0].toLowerCase() === '_dsh_results') throw new Error('任务记录目录不可传输。')
      }
      if (op === 'computer_use' || op === 'open' || op === 'exec' || op === 'workspaceExec') {
        const status = await inspect().catch(() => null)
        if (socket.destroyed) break
        const changed = paired && status && (paired.sessionId !== status.sessionId ||
          paired.user !== status.user || paired.integrity !== status.integrity || status.elevated !== false)
        const message = changed ? '环境阻塞。当前账户、令牌或会话已改变，请重新配对。' :
          desktopBlock(status, op === 'computer_use' || op === 'open' || meta.interactive !== false)
        if (message) {
          log(message)
          writePacket(socket, encode({state:'blocked',reason:'desktop_unavailable',message,executed:false}))
          if (op === 'open' || changed) {
            await new Promise(resolve => socket.end(resolve))
            return
          }
          continue
        }
        if (op === 'open') {
          const {sessionId, user, interactive} = status
          const opened = await run({meta,data})
          const {meta:info} = await receive([opened])
          if (info.state !== 'ready') throw new Error('桌面工作区尚未准备好。')
          project = meta.project
          paired = {sessionId,user,integrity:status.integrity}
          const workspaceExec = !!(await sandbox())
          result = encode({...info,sessionId,user,interactive,elevated:false,integrity:status.integrity,helperVersion:pkg.version,commandsWhenLocked:true,
            cueProtocol:1,desktopIdentity:status.sid ? sha256(Buffer.from(status.sid)) : undefined,
            computerUse:true,workspaceExec,...(!workspaceExec && {sandboxIssue:sandboxIssue ||
              '写入沙箱组件缺失或校验失败，请检查桌面助手并重新配对。'})})
          log('已配对 Windows 工作区 ' + project + ' · ' + user + ' · Session ' + sessionId)
        }
      }
      if (op === 'computer_use') {
        const action = computerAction(meta.action)
        log('Computer Use · ' + action.method + ' · ' + project)
        result = await windows(action,owner ?? 'legacy')
      }
      if (op === 'workspaceExec') {
        acl = await sandbox()
        if (!acl || meta.interactive !== false) {
          writePacket(socket,encode({state:'blocked',reason:'sandbox_unavailable',executed:false,
            message:'工作区沙箱不可用或请求需要桌面交互，未执行命令。'}))
          continue
        }
      }
      if (socket.destroyed) break
      if (!result) {
        log('正在处理 ' + op + ' · ' + project)
        result = await run({meta,data},undefined,acl)
        log('已完成 ' + op)
      }
    } catch (err) { result = encode({state:'error',message:err.message}) }
    if (!socket.destroyed) writePacket(socket,result)
  }
}

export { newerHelper }

// One canonical file list for local ZIPs, pinned Windows downloads and U.
// Also embedded in the checked runner's stdin script. No downloaded code is
// imported or run here. The only variable URL component is a git object ID.
export async function helperFiles(version,read,hash) {
  const names=['runner.mjs','wire.mjs','sandbox.mjs','desktop-channel.mjs','desktop-helper.mjs',
    'desktop-setup.ps1','Install-Desktop.cmd','Remove-Desktop.cmd','LICENSE','THIRD_PARTY.md',
    'desktop-window.cs','vendor/windows-acl.mjs','docs/windows.md','package.json']
  const entries=new Map()
  for(let i=0;i<names.length;i+=4) {
    const group=names.slice(i,i+4)
    const data=await Promise.all(group.map(name=>read(name)))
    group.forEach((name,j)=>entries.set(name,data[j]))
  }
  const pkg=JSON.parse(entries.get('package.json'))
  if(pkg.name!=='dsh-rustdesk-use'||pkg.version!==version)throw Error('VERSION')
  for(const name of names.slice(6,8))
    entries.set(name,Buffer.from(entries.get(name).toString().replace(/\r?\n/g,'\r\n')))
  const marker='/*window-'+'source*/null', helper=entries.get('desktop-helper.mjs').toString()
  if(helper.split(marker).length!==2)throw Error('MANIFEST')
  entries.set('desktop-helper.mjs',Buffer.from(helper.replace(marker,()=>JSON.stringify(entries.get('desktop-window.cs').toString()))))
  const acl=entries.get('vendor/windows-acl.mjs'), doc=entries.get('docs/windows.md')
  for(const name of names.slice(10))entries.delete(name)
  entries.set('windows-acl-'+hash(acl).slice(0,16)+'.mjs',acl)
  entries.set('README.md',doc)
  entries.set('package.json',Buffer.from(JSON.stringify({name:pkg.name,version,type:'module'})+'\n'))
  const hashes=Object.fromEntries([...entries].map(([name,data])=>[name,hash(data)]))
  entries.set('desktop-manifest.json',Buffer.from(JSON.stringify({version,hashes},null,2)+'\n'))
  return entries
}

export async function githubSource(pin,dir,signal,progress,download=fetch) {
  const {createHash}=await import('node:crypto')
  const {join,relative}=await import('node:path')
  const fs=await import('node:fs/promises')
  const hash=b=>createHash('sha256').update(b).digest('hex')
  const check=p=>{
    if(typeof p?.version!=='string'||!(/^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-beta\.\d{1,6})?$/.test(p.version))||
       typeof p.commit!=='string'||!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(p.commit)||
       typeof p.manifestHash!=='string'||!/^[a-f0-9]{64}$/.test(p.manifestHash))throw Error('INDEX')
    return {version:p.version,commit:p.commit,manifestHash:p.manifestHash}
  }
  let count=0,bytes=0
  async function get(file) {
    const response=await download('https://raw.githubusercontent.com/ulooln/dsh-rustdesk-use/'+file,
      {signal,redirect:'error',credentials:'omit'})
    const limit=pin?1024*1024:2048
    if(response.status!==200||Number(response.headers.get('content-length'))>limit)throw Error('HTTP')
    const chunks=[]
    let length=0
    for await(const data of response.body) {
      if((length+=data.length)>limit)throw Error('SIZE')
      chunks.push(data)
    }
    bytes+=length
    progress?.(++count,bytes)
    return Buffer.concat(chunks)
  }
  if(!pin)return check(JSON.parse(await get('main/windows-update.json')))
  const {version,commit,manifestHash}=check(pin)
  const entries=await helperFiles(version,name=>get(commit+'/'+name),hash)
  if(hash(entries.get('desktop-manifest.json'))!==manifestHash)throw Error('MANIFEST')
  signal.throwIfAborted()
  if(!(await fs.lstat(dir)).isDirectory()||relative(await fs.realpath(dir),dir)!=='')throw Error('PATH')
  const folder=join(dir,'desktop-'+manifestHash.slice(0,24))
  async function verify(root) {
    if(!(await fs.lstat(root)).isDirectory()||(await fs.readdir(root)).length!==entries.size)throw Error('CONFLICT')
    for(const [name,data] of entries) {
      const path=join(root,name), info=await fs.lstat(path)
      if(!info.isFile()||info.nlink!==1||info.size!==data.length||!(await fs.readFile(path)).equals(data))throw Error('CONFLICT')
    }
  }
  try { await verify(folder); return {version,folder} }
  catch(e){ if(e.code!=='ENOENT')throw e }
  const tmp=await fs.mkdtemp(join(dir,'desktop-part-'))
  try {
    for(const [name,data] of entries)await fs.writeFile(join(tmp,name),data,{flag:'wx',signal})
    await verify(tmp)
    signal.throwIfAborted()
    await fs.rename(tmp,folder)
    return {version,folder}
  } catch(e) {
    await fs.rm(tmp,{recursive:true,force:true}).catch(()=>{})
    throw e
  }
}

// Check only the directory approved by the desktop user during installation.
// No network listener, pairing code, or remote command is involved.
export async function availableUpdate(dir, current = pkg.version) {
  if (!(await lstat(dir)).isDirectory() || relative(await realpath(dir),dir) !== '') return
  let best
  for (const entry of await readdir(dir,{withFileTypes:true})) {
    if (!entry.isDirectory() || !/^desktop-[a-f0-9]{24}$/.test(entry.name)) continue
    try {
      const folder = join(dir,entry.name)
      const file = join(folder,'desktop-manifest.json')
      const stat = await lstat(file)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 32768) continue
      const bytes = await readFile(file)
      if ('desktop-'+sha256(bytes).slice(0,24)!==entry.name) continue
      const {version} = JSON.parse(bytes)
      if (typeof version==='string' && newerHelper(version,best?.version ?? current))
        best = {version,folder}
    } catch { /* Incomplete packages never trigger a prompt. */ }
  }
  return best
}

async function reviewUpdate(folder,online) {
  // Invoke the already installed, local review dialog. It verifies the complete
  // package before prompting. No program in the new package is launched here.
  const script = fileURLToPath(new URL('./desktop-setup.ps1',import.meta.url))
  const shell = join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
  const {stdout} = await promisify(execFile)(shell,['-NoProfile','-File',script,'-PackageDirectory',folder,...(online?['-Online']:[])],
    {maxBuffer:65536})
  return /^DSH_UPDATED\r?$/m.test(stdout)
}

// The Windows user can retry a declined or failed review without restarting
// the helper. An automatic scan must never interrupt pairing or a live session.
export function updateChecks({source,idle,log,finish,find=availableUpdate,inspect=desktopState,review=reviewUpdate,
  remote=githubSource, directory=helperDir, signal=new AbortController().signal}) {
  let checking = false, reviewing = false, declined, failed
  async function check(manual = false) {
    const local=/^[a-z]:\\/i.test(source)
    if(!manual && !local)return
    if (checking || !idle()) {
      if (manual) log(checking ? '正在检查更新，请稍候。' : '请等助手准备完成，并按 D 结束配对或连接后重试。')
      return
    }
    checking = true
    try {
      let candidate, online=false
      if (local) {
        try { candidate=await find(source) }
        catch { if(manual)log('无法读取本地更新目录。') }
      }
      if (!idle()) return
      if (!candidate && manual) {
        const blocked=desktopBlock(await inspect())
        if (!idle())return
        if (blocked){ log(blocked); return }
        log('正在从 GitHub 检查新版助手…')
        const deadline=AbortSignal.any([signal,AbortSignal.timeout(60000)])
        try {
          const pin=await remote(null,null,deadline)
          if(!idle())return
          if(!newerHelper(pin.version,pkg.version)){
            log('当前版本 '+pkg.version+'，没有可用的新版助手。')
            return
          }
          log('正在下载 '+pin.version+'，来源为 ulooln/dsh-rustdesk-use · '+pin.commit.slice(0,12))
          const root=join(directory,'updates')
          await mkdir(root,{recursive:true})
          candidate=await remote(pin,root,deadline,(files,bytes)=>{
            if(idle())log('已下载 '+files+' 个文件，共 '+bytes+' 字节。')
          })
          online=true
        } catch(e) {
          if(idle())log(/^(INDEX|MANIFEST|VERSION|SIZE|CONFLICT|PATH)$/.test(e.message)
            ? '更新来源、文件或目录校验失败，保留当前版本。'
            : '下载未完成，保留当前版本。请核对 raw.githubusercontent.com 的网络和本机写入权限后按 U 重试。')
          return
        }
      }
      if (!candidate || !idle()) return
      const {version,folder} = candidate
      if (!manual && (declined === version || failed === folder)) return
      const blocked = desktopBlock(await inspect())
      if (!idle()) return
      if (blocked) { if (manual) log(blocked); return }
      reviewing = true
      log('可更新至 ' + version + '。请在桌面核对来源并确认，取消将保留当前版本。')
      try {
        if (await review(folder,online)) {
          log('新助手已启动，当前窗口即将退出。')
          finish()
        } else {
          declined = version
          log('本次未更新，继续使用 ' + pkg.version + '。按 U 并回车可重新确认。')
        }
      } catch {
        // A failure may occur after confirmation. Do not re-open a dialog
        // automatically or treat a failed installation as a user refusal.
        failed = folder
        log('未完成更新，请在 dsh 重新检查助手，核对文件和权限后按 U 重试。')
      }
    } catch {
      if (manual) log('无法检查更新，请核对已确认的更新目录、读取权限和桌面状态。')
    } finally { reviewing = checking = false }
  }
  return {check, get reviewing() { return reviewing }}
}

async function main() {
  if (process.platform !== 'win32' || !process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error('请在 Windows 测试账户的可见终端中运行。')
  process.title = 'DSH 桌面测试助手'
  const cli = createInterface({input:process.stdin,output:process.stdout})
  let pending, current
  const log = text => console.log(new Date().toLocaleTimeString(),text)
  function stop() {
    pending?.stop()
    pending = null
    current?.destroy()
    current = null
  }
  function menu() {
    console.log('\n  P  生成配对码     D  断开     U  检查更新（本机及 GitHub）     Q  退出\n')
  }
  console.log('\n  DSH · Windows 桌面测试助手 ' + pkg.version + '\n')
  console.log('  配对将允许 dsh 工作区在当前账户下运行 PowerShell、操作桌面和传输文件。')
  console.log('  Computer Use 可截取指定窗口并使用系统键鼠，授权在 dsh 对话中完成。')
  console.log('  仅在专用测试机中使用。不要把配对码发到聊天里。')
  console.log('  配对后锁屏仍允许运行普通命令。停止新请求请按 D 并回车。')
  console.log('  断开会禁止新请求。已经启动的程序可能继续运行。')
  // beta.9's updater launches the new helper with the old installer.
  // Initialize here so both that update path and clean installs are covered.
  const controller = new AbortController()
  cli.once('close',()=>controller.abort())
  const installed = process.env.LOCALAPPDATA &&
    relative(join(process.env.LOCALAPPDATA,'DshDesktop'),helperDir)===''
  let sandboxIssue, preparing = !!installed
  const preparation = (async()=>{
    if (!installed) return
    log('正在检查写入沙箱。缺少 Koffi 时将从 registry.npmjs.org 下载并校验。')
    try {
      const state = await desktopState()
      if (state.elevated!==false || !state.interactive || state.sessionId<=0) {
        sandboxIssue = '请用普通权限在测试账户桌面启动助手。'
      } else {
        sandboxIssue = await prepareDesktopSandbox(helperDir,{signal:controller.signal})
      }
    } catch { sandboxIssue = '写入沙箱准备失败，请检查助手目录后重启。' }
    finally { preparing = false }
    if (!controller.signal.aborted) log(sandboxIssue || '写入沙箱组件校验通过。')
  })()
  menu()
  let closed = false, pairing = false
  const source = (await readFile(new URL('./update-source.txt',import.meta.url),'utf8').catch(()=> '')).trim()
  const updates = updateChecks({source,log,signal:controller.signal,
    idle:() => !preparing && !closed && !pending && !current && !pairing,
    finish() { closed = true; cli.close() }
  })
  const timer = source && setInterval(updates.check,20000)
  if (source) void preparation.then(()=>updates.check())
  try {
    for await (const input of cli) {
      const cmd = input.trim().toLowerCase()
      if (updates.reviewing) { log('请先完成或取消桌面更新确认。'); continue }
      if (cmd === 'u') { void updates.check(true); continue }
      if (cmd === 'q') break
      if (cmd === 'd') { stop(); log('已断开。'); menu(); continue }
      if (cmd !== 'p') { menu(); continue }
      if (current) { log('已有连接。如要更换，请先按 D 并回车。'); continue }
      stop()
      pairing = true
      try {
        if (preparing) log('正在准备写入沙箱，完成后显示配对码。')
        await preparation
        if (controller.signal.aborted) break
        const state = await desktopState()
        const message = desktopBlock(state)
        if (message) { log(message); continue }
        const code = pairingCode()
        pending = await listenForPair(code, async socket => {
          current = socket
          pending = null
          socket.setKeepAlive(true,15000)
          socket.setTimeout(15000, () => socket.destroy())
          socket.once('data', () => socket.setTimeout(0))
          try { await serveDesktop(socket,{log,sandboxIssue}) }
          finally {
            socket.destroy()
            if (current === socket) { current = null; log('连接已结束。'); menu() }
          }
        }, () => { pending = null; log('配对码已过期。'); menu() })
        log(state.user + ' · Session ' + state.sessionId)
        console.log('\n  在 dsh 的「交互桌面通道或双通道」中输入下方配对码，2 分钟内有效。\n\n  ' + code + '\n')
      } catch (err) { log(err.code === 'EADDRINUSE' ? '已有助手正在等待配对，请先关闭它。' : '无法启动配对，请检查交互桌面及 PowerShell。') }
      finally { pairing = false }
    }
  } finally { closed = true; if (timer) clearInterval(timer); stop(); cli.close() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(err => { console.error(err.message); process.exitCode=1 })
