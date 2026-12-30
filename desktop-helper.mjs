import { randomUUID, createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { createConnection } from 'node:net'
import { execFile, spawn } from 'node:child_process'
import { readFile, readdir, lstat, realpath, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { promisify } from 'node:util'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createInterface } from 'node:readline/promises'
import { waitMethods, windowWaitMethods, verificationCondition, nativeGesture, actionQuery, coordinateFrames, observationStore, elementPointer, treeRequest, validActions, validActionSchema, validHover,
  computerAction, computerMethods, basicComputerMethods, appMethods, discoveryMethods, pointerMethods,
  inputGap, recentActivityWindowMs, maxTreeBytes, treeLifetime, nativeInputMethods, eventMethods, holdTimeoutMs, maxClickHoldMs, inputMethods, inputBlock, listenForPair, packets, pairingCode, writePacket, newerHelper } from './desktop-channel.mjs'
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
$proc = [Diagnostics.Process]::GetCurrentProcess()
try {
$session = $proc.SessionId
if ('DshWindow' -as [type]) {
  if (!([DshWindow]::IntegritySid($id.Token) -match '^S-1-16-(\d{1,5})$')) { throw 'Cannot verify integrity' }
} else {
  $groups = & "$env:SystemRoot\System32\whoami.exe" /groups /fo csv /nh
  if ($LASTEXITCODE -or !(($groups -join ' ') -match '"S-1-16-(\d{1,5})"')) { throw 'Cannot verify integrity' }
}
$rid = [int]$Matches[1]
$integrity = if ($rid -ge 12288) {'high'} elseif ($rid -ge 8192) {'medium'} else {'low'}
$interactive = [Environment]::UserInteractive
$active = $false
$connected = $false
if ($interactive -and $session -gt 0) {
  if (-not ('DesktopProbe' -as [type])) {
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
  }
  $connected = [DesktopProbe]::Connected($session)
  $active = $connected -and [DesktopProbe]::InputActive()
}
@{sessionId=$session; user=$id.Name; sid=$id.User.Value; integrity=$integrity; interactive=$interactive; active=$active; connected=$connected
  elevated=$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)} | ConvertTo-Json -Compress
} finally { $proc.Dispose(); $id.Dispose() }
`

async function readDesktopState(options) {
  const shell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  return promisify(execFile)(shell, ['-NoProfile','-NonInteractive','-Command',probe], options)
}

// This read-only probe can be slow on a cold PowerShell / Add-Type start.
// Never retry a command, an authorization decision or a failed session check.
export async function desktopState({signal, log=()=>{}, run=readDesktopState, pause=delay}={}) {
  const timeout = 30000
  for (let attempt=1; attempt<=2; attempt++) {
    signal?.throwIfAborted()
    const started = performance.now()
    try {
      const {stdout} = await run({windowsHide:true, timeout, maxBuffer:16384, signal})
      signal?.throwIfAborted()
      const state = JSON.parse(stdout.trim())
      if (!Number.isInteger(state?.sessionId) || typeof state.interactive!=='boolean' ||
          typeof state.elevated!=='boolean') throw new SyntaxError()
      return state
    } catch (err) {
      signal?.throwIfAborted()
      const timedOut = err.code==='ETIMEDOUT' || (err.killed && err.code!=='ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
      const retryable = timedOut || ['EAGAIN','EBUSY'].includes(err.code)
      const reason = timedOut ? 'PowerShell 超时（上限 '+timeout/1000+' 秒）' :
        err instanceof SyntaxError ? 'PowerShell 返回的桌面状态不完整' :
        err.code==='ENOENT' ? '未找到 Windows PowerShell' :
        ['EACCES','EPERM'].includes(err.code) ? '无权启动 Windows PowerShell' :
        /Cannot verify integrity/.test(err.stderr) ? '无法核对当前账户的完整性级别' :
        /Add-Type|TYPE_ALREADY_EXISTS|COMPILER_ERRORS/i.test(err.stderr) ? 'PowerShell 无法加载桌面检测组件（Add-Type）' :
        Number.isInteger(err.code) ? 'PowerShell 退出码 '+err.code :
        err.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'PowerShell 输出过长' :
        retryable ? '系统暂时繁忙' : '无法运行 PowerShell 探测'
      const message = '[桌面状态] 第 '+attempt+'/2 次，耗时 '+((performance.now()-started)/1000).toFixed(1)+' 秒。'+reason+'。'
      if (!retryable || attempt===2) {
        // execFile errors contain the complete command, stderr and local paths.
        throw Object.assign(new Error(message),{code:'DESKTOP_PROBE'})
      }
      log(message+'1 秒后自动重试。')
      await pause(1000,undefined,{signal})
    }
  }
}

// Startup and R share the same check. P waits for the latest result, including
// a failed manual retry, instead of reusing an earlier initialization promise.
export function sandboxChecks({installed, idle, signal, log, inspect=desktopState,
  prepare=options=>prepareDesktopSandbox(helperDir,options)}) {
  let preparing=false, issue, ready=Promise.resolve()
  async function check() {
    const started=performance.now()
    let stage='桌面状态'
    const report=name=>{
      stage=name
      const elapsed=((performance.now()-started)/1000).toFixed(1)
      log('[写入沙箱 +'+elapsed+' 秒] '+stage+'…')
    }
    try {
      report(stage)
      const state=await inspect({signal,log})
      signal.throwIfAborted()
      if (state.elevated!==false || (state.integrity && !['low','medium'].includes(state.integrity))) {
        issue='[桌面状态] 助手权限过高或无法核实，请以普通权限重新启动。'
      } else if (state.interactive!==true || !(state.sessionId>0)) {
        issue='[桌面状态] 当前会话没有交互桌面，请在测试账户登录后打开助手。'
      } else {
        log('[桌面状态] 通过。缺少 Koffi 时将从 registry.npmjs.org 下载并校验。')
        stage='写入沙箱'
        const problem=await prepare({signal,report})
        issue=problem && '['+stage+'] '+problem
      }
    } catch(err) {
      if (signal.aborted) return
      issue=err.code==='DESKTOP_PROBE' ? err.message : '['+stage+'] 检查异常，请核对当前账户及助手安装目录。'
    } finally {
      preparing=false
    }
    if (signal.aborted) return
    const elapsed=((performance.now()-started)/1000).toFixed(1)
    log((issue || '写入沙箱组件校验通过。')+'共耗时 '+elapsed+' 秒。')
    if (issue) log('排除问题后按 R 并回车重试写入沙箱。若已配对，请先按 D 断开。')
  }
  function start() {
    if (signal.aborted) return
    if (!installed) return log('请在当前桌面账户安装的助手中重试写入沙箱。')
    if (preparing) return log('写入沙箱检查正在进行，请稍候。')
    if (!idle()) return log('请等待安装或更新完成，按 D 结束配对或连接后再按 R。')
    preparing=true
    ready=check()
  }
  return {start,get ready(){return ready},get preparing(){return preparing},get issue(){return issue}}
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
const windowCommand = windowLoader + '[Console]::WriteLine([DshWindow]::Run([Console]::ReadLine()))'

// One private, serial Win32 adapter per live pairing. The fixed source is
// compiled before the first request. All subsequent lines are data, never
// PowerShell source.
const windowServer=windowLoader+`
function Read-DesktopState {
${probe}
}
[Console]::WriteLine('ready')
while ($null -ne ($line=[Console]::ReadLine())) {
  if ($line -eq '?') { [Console]::WriteLine([string](Read-DesktopState)) }
  else { [Console]::WriteLine([DshWindow]::Run($line)) }
  $line=$null
}
`
const runtimes=new WeakMap()
const elapsed=start=>Math.round((performance.now()-start)*10)/10
async function measure(signal,key,task) {
  const stats=runtimes.get(signal)?.stats
  if (!stats) return task()
  const start=performance.now()
  try { return await task() }
  finally { stats[key]=Math.round(((stats[key]??0)+elapsed(start))*10)/10 }
}

export function pairedWindowWorker(signal,{launch=spawn,timeout=20000,idle=treeLifetime,systemRoot=process.env.SystemRoot}={}) {
  let current,busy=false,idleTimer
  const stop=worker=>{
    if (!worker || current!==worker) return
    clearTimeout(idleTimer)
    current=undefined
    worker.child.stdin.destroy()
    worker.reader.close()
    // EOF is also checked by DshWindow. Allow its cleanup to run first.
    if (worker.child.exitCode===null) {
      const kill=setTimeout(()=>worker.child.kill(),2000)
      kill.unref()
      worker.child.once('close',()=>clearTimeout(kill))
    }
  }
  const close=()=>stop(current)
  signal.addEventListener('abort',close,{once:true})
  async function read(worker,ready=false) {
    const timer=setTimeout(()=>stop(worker),timeout)
    try {
      const {value,done}=await worker.lines.next()
      if (current!==worker || done || value.length>24*1024*1024) throw Error('WINDOW_EXIT')
      if (ready) {
        if (value!=='ready') throw Error('WINDOW_START')
        return
      }
      return JSON.parse(value)
    } finally { clearTimeout(timer) }
  }
  async function start() {
    const code=embeddedSource ?? await readFile(new URL('./desktop-window.cs',import.meta.url),'utf8')
    signal.throwIfAborted()
    const shell=join(systemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
    const child=launch(shell,['-NoProfile','-NonInteractive','-STA','-Command',windowServer],
      {windowsHide:true,stdio:['pipe','pipe','ignore']})
    const reader=createInterface({input:child.stdout,crlfDelay:Infinity})
    const worker=current={child,reader,lines:reader[Symbol.asyncIterator]()}
    const failed=()=>stop(worker)
    child.on('error',failed)
    child.stdin.on('error',failed)
    reader.on('error',failed)
    child.once('close',failed)
    child.stdin.write(JSON.stringify({code})+'\n')
    await read(worker,true)
    return worker
  }
  async function request(action) {
    signal.throwIfAborted()
    if (busy) throw Error('Windows 窗口组件仍在执行上一步。')
    busy=true
    clearTimeout(idleTimer)
    try {
      const stats=runtimes.get(signal)?.stats
      if (stats && !current) stats.workerStarts++
      const worker=current ?? await measure(signal,'workerStartMs',start)
      const check=(action?.method==='windowKey' || action?.method==='activate') && action[checkActivity]
      if (check) await check()
      signal.throwIfAborted()
      if (worker!==current || !worker.child.stdin.writable) throw Error('WINDOW_EXIT')
      const line=action ? JSON.stringify(action) : '?'
      worker.child.stdin.write(line+'\n')
      const result=await measure(signal,action?'windowMs':'desktopMs',()=>read(worker))
      if (action ? !['ok','error','blocked'].includes(result?.state) : !Number.isInteger(result?.sessionId))
        throw Error('WINDOW_REPLY')
      idleTimer=setTimeout(()=>stop(worker),idle)
      idleTimer.unref()
      return result
    } catch (error) {
      close()
      signal.throwIfAborted()
      if (gapBlock(error)) throw error
      throw Error('Windows 窗口组件已中断或超时，未重放操作。请先核对窗口状态，再重新观察。')
    } finally { busy=false }
  }
  return {request,close}
}

export async function nativeWindow(action,signal) {
  if (inputMethods.includes(action.method) && action.useSystemInput!==true) throw Error('未明确请求系统键鼠，已停止输入。')
  const runtime=runtimes.get(signal)
  if (runtime && !action.useSystemInput) return runtime.worker.request(action)
  return measure(signal,'windowMs',()=>oneShotWindow(action,signal))
}

async function oneShotWindow(action,signal) {
  const shell = join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
  const code = embeddedSource ?? await readFile(new URL('./desktop-window.cs',import.meta.url),'utf8')
  signal.throwIfAborted()
  const source = JSON.stringify({code})+'\n'
  const preview=action.useSystemInput && pointerMethods.includes(action.method) && action[pointHint]
  const check=(action.method==='windowKey' || action.method==='activate' || action.useSystemInput===true)
    && action[checkActivity]
  // Do not move the real cursor for a preview. After the shared animator
  // reaches the target, recheck activity and let Win32 validate the window,
  // foreground, idle gap and hit target before dispatching exactly once.
  const command=check || preview
    ? windowLoader+"[Console]::Error.WriteLine('ready')\n"+windowCommand.slice(windowLoader.length)
    : windowCommand
  const work=promisify(execFile)(shell,['-NoProfile','-NonInteractive','-STA','-Command',command],
    {windowsHide:true,timeout:20000,maxBuffer:24*1024*1024})
  work.child.stdin.on('error',()=>{})
  const cancel=()=>work.child.stdin.destroy()
  signal.addEventListener('abort',cancel,{once:true})
  try {
    if (check || preview) {
      const ready=new Promise(resolve=>work.child.stderr.once('data',resolve))
      work.child.stdin.write(source)
      const line=await Promise.race([ready,work.then(()=>null)])
      if (!line || line.toString().trim()!=='ready') throw Error('WINDOW_START')
      signal.throwIfAborted()
      if (preview) await preview(pointerHint(action,action,action),true)
      await check?.()
      signal.throwIfAborted()
      work.child.stdin.write(JSON.stringify(action)+'\n')
    } else work.child.stdin.write(source+JSON.stringify(action)+'\n')
    const {stdout} = await work
    return JSON.parse(stdout.trim())
  } catch {
    throw new Error('Windows 窗口组件运行失败或超时，请检查 PowerShell、.NET 和桌面状态。请先核对操作结果。')
  } finally {
    signal.removeEventListener('abort',cancel)
    work.catch(()=>{})
    cancel()
  }
}

// Windows provider 0.3.0-rc.5, protocol 1. Keep this adapter inside the
// existing helper so beta.7's pinned source updater can assemble the same kit.
// No executable, selector, pipe, or provider method comes from the model.
const cuaVersion = '0.3.0-rc.5'
const cuaArchiveSHA512 = 'x08rOciUT+FUd97VdKh3YSow7jQZ99c3ygdV/82xq6ONgP3qmsx3zBXUQ9cwa5oClZJ4S+41pc6ZGKs1kjH1Vg=='
const cuaManifestSHA256 = '4709c995ccc31be863cea2a170247e79d2d5b741ff2d52ef64e99c721fe3d393'
const cuaCache = join(helperDir,'cua-'+cuaVersion)
const cuaLocations = [cuaCache,...(process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA,
  'Programs/DeepSeek Harness/resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-cua-windows/native/bin/win-x64')] : [])]

async function checkedCua(dir) {
  if (relative(dir,await realpath(dir)) || !(await lstat(dir)).isDirectory()) throw Error('CUA_DIRECTORY')
  // Electron keeps cua-helper.json in app.asar and unpacks the binaries.
  // Pin the sorted paths and hashes of all 39 payload files independently.
  const exe=join(dir,'dsh-cua-windows.exe')
  const runtimeKey='10d1c1000d30c966babbbdd17a48cd0b96bfe57439c271ab24b08e2ad931e1ca'
  const payload='d8bf6fd9815c5152f0d4f8c894c7c1ef835302a51f77725c04ff5e2072d261ae'
  const files=[]
  let bytes=0, entries=0
  async function verify(folder='') {
    for (const name of await readdir(join(dir,folder))) {
      const rel=folder+name
      const file=join(dir,rel)
      const info=await lstat(file)
      if (++entries>72) throw Error('CUA_ENTRIES')
      if (info.isDirectory() && !folder && /^[a-z]{2}(?:-[A-Za-z]+)?$/.test(name)) {
        await verify(name+'/')
        continue
      }
      if (!info.isFile()) throw Error('CUA_ENTRY')
      if (/^dsh-cua-windows\.log(?:\.\d+)?$/.test(rel)) continue
      bytes+=info.size
      if (bytes>8*1024*1024) throw Error('CUA_SIZE')
      const hash=sha256(await readFile(file))
      if (rel==='cua-helper.json' && hash===cuaManifestSHA256) continue
      files.push(rel+':'+hash)
    }
  }
  await verify()
  if (sha256(JSON.stringify(files.sort()))!==payload || !files.includes('dsh-cua-windows.exe:'+runtimeKey))
    throw Error('CUA_VERIFICATION')
  return {dir,exe,runtimeKey}
}

async function findCua(locations,signal) {
  return measure(signal,'nativeVerifyMs',()=>verifyProvider(locations))
}
async function verifyProvider(locations) {
  if (process.platform!=='win32' || process.arch!=='x64') return {reason:'unsupported_arch'}
  let reason='not_installed'
  for (const dir of locations) {
    try { return await checkedCua(dir) }
    catch (err) { if (err.code!=='ENOENT') reason='verification_failed' }
  }
  return {reason}
}

// Invoked only by the desktop user, never by pairing or a tool request.
export async function prepareNativeCua(signal, dest=cuaCache, download=fetch) {
  if (process.platform!=='win32' || process.arch!=='x64') throw Error('仅支持 Windows x64。')
  if ((await findCua([dest])).exe) return
  const limit=AbortSignal.any([signal,AbortSignal.timeout(45000)])
  const response=await download('https://registry.npmjs.org/@deepseek-ai/dsh-cua-windows/-/dsh-cua-windows-'+cuaVersion+'.tgz',
    {signal:limit,redirect:'error'})
  if (!response.ok || !response.body) throw Error('下载失败。')
  const chunks=[]
  let size=0
  for await (const chunk of response.body) {
    size+=chunk.byteLength
    if (size>8*1024*1024) throw Error('组件超过大小限制。')
    chunks.push(chunk)
  }
  const archive=Buffer.concat(chunks)
  if (createHash('sha512').update(archive).digest('base64')!==cuaArchiveSHA512) throw Error('组件包校验失败。')
  const temp=await mkdtemp(dest+'.tmp-')
  try {
    const unpack=promisify(execFile)(join(process.env.SystemRoot,'System32/tar.exe'),
      ['-xzf','-','-C',temp,'--strip-components','4','package/native/bin/win-x64'],
      {windowsHide:true,timeout:15000,signal:limit})
    unpack.child.stdin.on('error',()=>{})
    unpack.child.stdin.end(archive)
    await unpack
    await checkedCua(temp)
    limit.throwIfAborted()
    await rename(temp,dest)
  } finally { await rm(temp,{recursive:true,force:true}).catch(()=>{}) }
}

function frames(stream) {
  const input=createInterface({input:stream,crlfDelay:Infinity})
  // A cancelled pipe can close without 'end'. Settle any pending read too.
  stream.once('close',()=>input.close())
  const lines=input[Symbol.asyncIterator]()
  return async ()=>{
    const {value,done}=await lines.next()
    if (done || value.length>4194304) throw Error('CUA_FRAME')
    return JSON.parse(value)
  }
}

// The provider has already resolved this request against a specific window.
// See dsh-cua native-client.ts. A prepare frame is not the result. A waiting
// frame gets exactly one dispatch, never a second copy of the input request.
export async function preparedRequest(exchange,read,request,observe) {
  const frame=await exchange(observe?{...request,prepare:true}:request)
  if (frame.type!=='prepare') return frame
  if (!observe || frame.requestId!==request.id || typeof frame.wait!=='boolean') throw Error('CUA_REPLY')
  try {
    const painting=Promise.resolve(observe(frame.pointer,frame.wait)).catch(()=>{})
    if (frame.wait) await painting
  } catch { /* Rendering is optional and must not cause a replay. */ }
  return frame.wait ? exchange({type:'dispatch',id:request.id}) : read()
}

const pointHint=Symbol('point hint')
const inside=(x,y,r)=>r && Number.isFinite(x) && Number.isFinite(y) && x>=0 && y>=0 && x<r.width && y<r.height
function matchesBounds(a,b) {
  return a && b && ['x','y','width','height'].every(k=>Number.isSafeInteger(a[k]) && a[k]===b[k])
}

// The provider uses visible-frame pixels on Windows 11, while PrintWindow
// uses GetWindowRect. Keep positions relative to the latter for the renderer.
export function pointerHint(action,point,outer) {
  const {width,height}=outer
  const {x,y}=point
  if (!inside(x,y,outer)) return
  const hint={width,height,x:Math.floor(x),y:Math.floor(y)}
  if (action.method==='drag') {
    if (!inside(point.toX,point.toY,outer)) return
    Object.assign(hint,{toX:Math.floor(point.toX),toY:Math.floor(point.toY)})
  }
  return hint
}

function mousePreview(action,params,held=false) {
  if (!action[pointHint] || !pointerMethods.includes(action.method)) return
  return (point,wait)=>{
    // Only display the exact point verified by inputPosition, including
    // both ends of a drag. The model cannot submit a second visual target.
    if (!point || point.x!==(params.x??params.fromX) || point.y!==(params.y??params.fromY)) return
    if (action.method==='drag' && (point.gesture?.toX!==params.toX || point.gesture?.toY!==params.toY)) return
    const hint=pointerHint(action,action,action)
    return action[pointHint](hint && {...hint,held},wait)
  }
}

// selectText can have a prepare frame without a pointer. Only the final
// bounds field on the selected snapshot's own row may supply its center.
// Do not retain the tree, or echo names, values or element IDs to the painter.
export function elementGeometry(tree,bounds,{outer,visible}) {
  if (!matchesBounds(bounds,outer) && !matchesBounds(bounds,visible)) return
  const centers=new Map()
  for (const line of tree.split('\n')) {
    const row=/^ *- \[([^\]]{1,256})\] .* bounds=\[([-+\deE.,]{7,128})\]$/.exec(line)
    if (!row) continue
    const numbers=row[2].split(',')
    if (numbers.length!==4 || numbers.some(v=>!v || !Number.isFinite(Number(v)))) continue
    const [left,top,w,h]=numbers.map(Number)
    const x=left+w/2-bounds.x,y=top+h/2-bounds.y
    if (w>0 && h>0 && inside(x,y,bounds)) centers.set(row[1],centers.has(row[1])?null:{x,y})
  }
  return {centers,width:outer.width,height:outer.height,dx:bounds.x-outer.x,dy:bounds.y-outer.y,
    nativeWidth:bounds.width,nativeHeight:bounds.height}
}

export function elementHint(action,geometry,before,point) {
  const {outer,visible}=before
  if (!geometry || geometry.width!==outer.width || geometry.height!==outer.height) return
  const {dx,dy,nativeWidth:width,nativeHeight:height}=geometry
  const box={x:outer.x+dx,y:outer.y+dy,width,height}
  if (!matchesBounds(box,outer) && !matchesBounds(box,visible)) return
  const center=point??geometry.centers.get(action.elementId)
  if (!center || !inside(center.x,center.y,box)) return
  return pointerHint(action,{x:center.x+dx,y:center.y+dy},outer)
}

// The native provider owns snapshot references on its agent pipe. A tree and
// its element operations share this connection, with a fresh deadline per RPC.
async function openCua(provider,signal) {
  const stats=runtimes.get(signal)?.stats
  if (stats) stats.nativeStarts++
  const connection=await measure(signal,'nativeStartMs',()=>startCua(provider,signal))
  const {call}=connection
  connection.call=(method,...args)=>{
    const stage=['getApp','listWindows','listApps','findApps'].includes(method)?'nativeResolveMs'
      : ['getState','takeWindowActivity','getCapabilities','getHeldInputs'].includes(method)?'nativeObserveMs'
      : 'nativeActionMs'
    return measure(signal,'nativeRpcMs',()=>measure(signal,stage,()=>call(method,...args)))
  }
  return connection
}
async function startCua({dir,exe,runtimeKey},signal) {
  signal.throwIfAborted()
  const launcherId=randomUUID().replaceAll('-','')
  const child=spawn(exe,['--serve','--instance-id',launcherId,'--runtime-key',runtimeKey,
    '--connect-timeout-ms','8000','--grace-ms','3000','--host-pid',String(process.pid)],
    {cwd:dir,windowsHide:true,stdio:['pipe','pipe','ignore']})
  let socket
  const close=()=>{ socket?.destroy(); child.stdin.end() }
  const exited=new Promise(resolve=>child.once('close',resolve))
  child.on('error',close)
  child.stdin.on('error',()=>{})
  child.stdout.on('error',close)
  // A pipe disconnect asks the provider to release held inputs. Give its
  // native cleanup grace period a chance to finish before forcing exit.
  const abort=()=>{close();setTimeout(()=>child.kill(),4000).unref()}
  signal.addEventListener('abort',abort,{once:true})
  const dispose=async()=>{
    signal.removeEventListener('abort',abort)
    close()
    const grace=setTimeout(()=>child.kill(),4000)
    await exited
    clearTimeout(grace)
  }
  async function bounded(read) {
    const timer=setTimeout(abort,15000)
    try { return await read() }
    finally { clearTimeout(timer) }
  }
  try {
    const started=await bounded(frames(child.stdout))
    if (started.type!=='ready'||started.protocol!==1||started.runtimeKey!==runtimeKey||
        started.launcherId!==launcherId||!started.instanceId||!started.endpoint?.startsWith('\\\\.\\pipe\\dsh'))
      throw Error('CUA_LEASE')
    signal.throwIfAborted()
    socket=createConnection(started.endpoint)
    socket.on('error',()=>socket.destroy())
    const read=frames(socket)
    const exchange=async frame=>{
      signal.throwIfAborted()
      if (socket.destroyed) throw Error('CUA_CLOSED')
      socket.write(JSON.stringify(frame)+'\n')
      return bounded(read)
    }
    const config={maxRequestBytes:1048576,maxResponseBytes:4194304,axTimeoutMs:3000,textEventIntervalMs:0.25,
      screenshotTimeoutMs:5000,timeoutMs:8000,graceMs:3000,pollIntervalMs:25,maxClickHoldMs,
      recentActivityWindowMs,inputGap}
    const ready=await exchange({type:'hello',protocol:1,runtimeKey,config})
    if (ready.type!=='ready'||ready.protocol!==1||ready.runtimeKey!==runtimeKey||ready.instanceId!==started.instanceId)
      throw Error('CUA_INSTANCE')
    const call=async (method,params={},observe)=>{
      const id=randomUUID()
      const reply=await preparedRequest(exchange,()=>bounded(read),{id,method,params},observe)
      if (reply.id!==id) throw Error('CUA_REPLY')
      if (reply.error) {
        // Do not relay native error text, which may contain user values.
        const code=reply.error.code
        const known=['STALE_SNAPSHOT','WINDOW_NOT_FOUND','ELEMENT_NOT_FOUND','UNSUPPORTED',
          'INVALID_ARGUMENT','INVALID_PARAMS','ACCESS_DENIED','TIMEOUT','ELEMENT_NOT_AVAILABLE','APP_NOT_FOUND','AMBIGUOUS_APP','APP_DISCOVERY_FAILED',
          'CLIPBOARD_BUSY','CLIPBOARD_UNAVAILABLE','WINDOW_NOT_FOREGROUND','WINDOW_OBSCURED','FOREGROUND_REQUIRED','FOREGROUND_DENIED','WINDOW_CHANGED',...Object.keys(gapErrors)]
        throw Error(known.includes(code)?code:'CUA_REPLY')
      }
      if (!reply.result) throw Error('CUA_REPLY')
      return reply.result
    }
    return {call,cancel:abort,async close(){
      try {
        if (!signal.aborted && !socket.destroyed && (await exchange({type:'close'})).type!=='closed')
          throw Error('CUA_CLEANUP')
      } finally { await dispose() }
    }}
  } catch (err) {
    await dispose()
    throw err
  }
}

const gapErrors={
  USER_ACTIVE:'用户正在操作，请等待用户暂停后重新观察窗口。',
  INPUT_GAP_TIMEOUT:'未能及时确认用户已暂停输入，请稍后重新观察窗口。',
  DESKTOP_QUEUE_TIMEOUT:'桌面操作队列繁忙，已停止等待，请稍后重新观察窗口。',
  INPUT_UNAVAILABLE:'无法读取桌面输入状态，请检查桌面会话和原生组件。'
}
export function gapBlock(error) {
  const code=error.message
  if (Object.hasOwn(gapErrors,code)) return {state:'blocked',reason:code.toLowerCase(),
    // INPUT_UNAVAILABLE may also occur while dispatching a multi-event action.
    ...(code!=='INPUT_UNAVAILABLE' && {executed:false}),message:gapErrors[code]}
}

// Only stateless, sequential work borrows this connection. The native AX
// snapshot, activity monitor and split key/button gestures own separate pipes.
export function nativeSession(signal,{connect=openCua,idle=treeLifetime}={}) {
  let slot,timer,busy=false,closing=Promise.resolve()
  function reset() {
    clearTimeout(timer)
    const previous=slot
    slot=undefined
    if (previous) closing=previous.connection.close().catch(()=>{})
    return closing
  }
  signal.addEventListener('abort',()=>{void reset()},{once:true})
  async function use(provider,owner,run) {
    if (busy) throw Error('CUA_BUSY')
    busy=true
    clearTimeout(timer)
    try {
      await closing
      signal.throwIfAborted()
      if (slot && (!owner || slot.owner!==owner || slot.dir!==provider.dir || slot.key!==provider.runtimeKey))
        await reset()
      signal.throwIfAborted()
      if (!slot) {
        const connection=await connect(provider,signal)
        slot={owner,dir:provider.dir,key:provider.runtimeKey,connection}
      } else {
        const stats=runtimes.get(signal)?.stats
        if (stats) stats.nativeReuses++
      }
      signal.throwIfAborted()
      const result=await run(slot.connection.call,slot)
      signal.throwIfAborted()
      if (!owner || result?.state==='blocked' || result?.state==='error') await reset()
      else {
        timer=setTimeout(()=>{void reset()},idle)
        timer.unref()
      }
      return result
    } catch (error) {
      // No automatic replay, even if the native peer died before its receipt.
      await reset()
      throw error
    } finally { busy=false }
  }
  return {use,reset}
}

function pairingRuntime(signal) {
  const worker=pairedWindowWorker(signal)
  const control=nativeSession(signal)
  const runtime={worker,control,owner:undefined,stats:undefined}
  runtimes.set(signal,runtime)
  return runtime
}

function startStats() {
  return {start:performance.now(),workerStarts:0,nativeStarts:0,nativeReuses:0,
    workerStartMs:0,desktopMs:0,windowMs:0,nativeVerifyMs:0,nativeStartMs:0,nativeRpcMs:0,
    nativeResolveMs:0,nativeObserveMs:0,nativeActionMs:0}
}

function desktopReply(signal,meta,data) {
  const stats=runtimes.get(signal)?.stats
  if (!stats) return encode(meta,data)
  const {start,...timings}=stats
  timings.helperMs=elapsed(start)
  return encode({...meta,timings},data)
}

async function withCua(provider,signal,run) {
  const runtime=runtimes.get(signal)
  if (runtime) return runtime.control.use(provider,runtime.owner,run)
  const connection=await openCua(provider,signal)
  try { return await run(connection.call) }
  finally { await connection.close() }
}

function validAumid(id) {
  if (typeof id!=='string' || !id.trim() || id.length>512 ||
      /[\/:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(id)) return false
  if (!id.includes('\\')) return true
  // AppsFolder also uses known-folder GUIDs for classic desktop programs.
  // Keep the entire ID opaque. Never expand a folder or resolve a user path.
  return /^\{[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\}\\[^*?"<>|]+\.exe$/i.test(id) &&
    id.split('\\').every(part=>part && !/[. ]$/.test(part))
}

// Only the verified Win32 adapter supplies identities. A window's AUMID
// is not a path, an authorization grant or a substitute for the exact HWND.
export async function selectWindow(call,{path,aumid},windowId,slot) {
  // The freshly verified adapter identity includes PID, creation time and
  // HWND. Only reuse the selector on this exact provider pipe. Revalidate
  // HWND membership on every call, even when the previous app handle matches.
  const hwnd=windowId.split(':')[2]
  const last=slot?.selected
  if (last && last.windowId===windowId && last.path===path && last.aumid===aumid) {
    const windows=await call('listWindows',{appHandle:last.appHandle})
    if (!windows.some(w=>w.windowId===hwnd)) throw Error('CUA_WINDOW')
    return {appHandle:last.appHandle,windowId:hwnd}
  }
  let selector=path
  if (aumid!=null) {
    if (!validAumid(aumid)) throw Error('CUA_APP')
    const apps=await call('listApps')
    const match=apps.find(a=>a.isRunning===true && a.id===aumid)
    if (!match) throw Error('CUA_APP')
    selector=match.id
  }
  const app=await call('getApp',{selector})
  if (app.running!==true || !app.appHandle) throw Error('CUA_APP')
  const windows=await call('listWindows',{appHandle:app.appHandle})
  if (!windows.some(w=>w.windowId===hwnd)) throw Error('CUA_WINDOW')
  if (slot) slot.selected={windowId,path,aumid,appHandle:app.appHandle}
  return {appHandle:app.appHandle,windowId:hwnd}
}

const appMismatch='原生 CUA 未匹配到此窗口的应用标识'

// Convert PrintWindow pixels to the provider's window-relative pixels. Do
// not scale across a resize or clamp a click into the nearest visible control.
export function messageParams(action,before,bounds) {
  const {method,x,y,toX,toY,button,count}=action
  if (!['mouseMove','click','drag','scroll'].includes(method) || action.useSystemInput===true) throw Error('CUA_ROUTE')
  const {outer,visible}=before
  if (action.frameAumid!==before.aumid || action.width!==outer.width || action.height!==outer.height ||
      ![outer,visible].some(r=>matchesBounds(bounds,r)))
    throw Error('CUA_FRAME')
  function point(x,y) {
    const px=x+outer.x-bounds.x, py=y+outer.y-bounds.y
    if (!Number.isInteger(px)||!Number.isInteger(py)||x<0||x>=outer.width||y<0||y>=outer.height||
        px<0||px>=bounds.width||py<0||py>=bounds.height) throw Error('CUA_FRAME')
    return {x:px,y:py}
  }
  const from=point(x,y)
  if (method==='mouseMove') return {...from,useSystemInput:false}
  if (method==='scroll') return {...from,deltaLinesX:action.deltaLinesX,deltaLinesY:action.deltaLinesY}
  const options={...(button!==undefined && {mouseButton:button}),...(action.modifiers && {modifiers:action.modifiers})}
  if (method==='click') return {...from,...options,clickCount:count,...(action.holdMs!==undefined && {holdMs:action.holdMs})}
  const to=point(toX,toY)
  return {fromX:from.x,fromY:from.y,toX:to.x,toY:to.y,durationMs:300,steps:20,...options}
}

// One background keyboard recipient per gesture. Closing stdin also releases
// held keys if the connection drops between tool calls.
async function postedKeys(signal) {
  const code=embeddedSource ?? await readFile(new URL('./desktop-window.cs',import.meta.url),'utf8')
  signal.throwIfAborted()
  const child=spawn(join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-NonInteractive','-STA','-Command',windowLoader+'[DshWindow]::KeyEvents()'],
    {windowsHide:true,stdio:['pipe','pipe','ignore']})
  const read=frames(child.stdout)
  const close=()=>child.stdin.end()
  child.once('error',close)
  child.stdin.on('error',()=>{})
  child.stdout.on('error',close)
  signal.addEventListener('abort',close,{once:true})
  const done=new Promise(resolve=>child.once('close',()=>{signal.removeEventListener('abort',close);resolve()}))
  child.stdin.write(JSON.stringify({code})+'\n')
  return {
    async post({appId,windowId,key,direction},expectedAumid) {
      const timer=setTimeout(close,6000)
      try {
        child.stdin.write(JSON.stringify({method:'windowKey',appId,windowId,key,direction,expectedAumid})+'\n')
        return await read()
      } finally { clearTimeout(timer) }
    },
    async close(){close();await done}
  }
}

async function connectInput(locations,signal) {
  const provider=await findCua(locations,signal)
  if (!provider.exe) throw Error(provider.reason)
  return openCua(provider,signal)
}

async function inputPosition(call,target,action,before) {
  const state=await call('getState',{...target,maxElements:1,maxDepth:1,details:false})
  if (state.appHandle!==target.appHandle || state.windowId!==target.windowId) throw Error('CUA_WINDOW')
  const bounds=state.windows?.find(w=>w.windowId===target.windowId)?.bounds
  return messageParams({...action,useSystemInput:false},before,bounds)
}

// Native app handles, the virtual mouse position and held inputs belong to
// a single pipe. Never use a second pipe to release a previous pipe's press.
export function inputSession(signal,locations,log=()=>{},{connect=connectInput,inspect=nativeWindow,keys=postedKeys,timeout=holdTimeoutMs}={}) {
  let current, timer, closing=Promise.resolve()
  function clear(cue) {
    if (!current || (cue && cue!==current.cue)) return closing
    const old=current
    current=undefined
    clearTimeout(timer)
    // A deadline may interrupt an RPC. Never start a second read on a busy
    // pipe. Disconnect instead so native cleanup can unwind that operation.
    if (old.inRPC) old.connection.cancel?.()
    closing=(async()=>{
      try {
        await old.keys?.close()
        if (!signal.aborted && !old.inRPC && old.nativeHeld) await old.connection.call('releaseHeldInputs')
      } catch { log('未确认按键释放，正在关闭原生输入连接。') }
      finally { await old.connection.close().catch(()=>{}) }
    })()
    return closing
  }
  signal.addEventListener('abort',()=>{void clear()},{once:true})

  async function dispatch(action,owner,cue) {
    const {method,appId,windowId,direction}=action
    const event=eventMethods.includes(method), down=direction==='down'
    const control=action.key??action.button
    const system=action.useSystemInput===true
    const mode=system?'system':'window-message'
    const blocked=(reason,message)=>({state:'blocked',executed:false,reason,message})
    await closing
    if (current && (current.owner!==owner || current.cue!==cue || current.appId!==appId ||
        current.windowId!==windowId || Date.now()>=current.until)) {
      const held=current.held.length
      await clear()
      if (held) return blocked('input_changed','按住期间目标、对话或有效期已变化，已请求释放，请核对后再操作。')
    }
    if ((method==='paste' || method==='scroll') && !system) {
      await clear()
      return inputBlock(action,true)
    }
    if (current && !current.held.length && (method==='click' || method==='paste' || nativeGesture(action))) await clear()
    // Element IDs belong to the AX connection, not this coordinate input pipe.
    const extended=!elementPointer(action) && (nativeInputMethods.includes(method) || action.holdMs!==undefined || nativeGesture(action))
    const move=!elementPointer(action) && method==='mouseMove' && (current?.held.length || (!system && owner))
    if (!extended && !move) {
      if (current && method!=='screenshot') {
        const held=current.held.length
        await clear()
        if (held) return blocked('input_interrupted','已请求释放上次按住的键鼠，本次操作未执行。请先核对窗口。')
      }
      return
    }
    if (typeof owner!=='string' || !/^[a-f0-9-]{36}$/.test(owner)) {
      await clear()
      return blocked('input_owner','缺少本次输入的对话标识，请更新插件后重新配对。')
    }
    // A background click/drag has no held state. Use the same verified
    // request path as a plain click and keep the provider open for this owner.
    if (!current && !system && extended && (method==='click' || method==='drag') &&
        connect===connectInput && runtimes.get(signal)?.owner===owner)
      return windowMessage(action,signal,locations)
    const held=current?.held??[]
    const same=held.find(i=>i.method===method && i.control===control)
    const reject=async message=>{await clear();return blocked('input_sequence',message)}
    if (method==='toggleMouse' && down && !system && !current?.position)
      return reject('请先在目标窗口中用后台 mouseMove 定位，再按下鼠标。')
    if (event && !down && !same) return reject('按键未按住或已超时释放，请核对按键和窗口。')
    if (held.length && ((!event && !move) || held[0].useSystemInput!==system ||
        (down && (same || held.length>=5))))
      return reject('输入方式不一致、按键重复或仍有未释放的键鼠，已请求释放。')
    if (down && method==='sendKeyEvent') {
      const group=held.filter(i=>i.method===method).map(i=>i.control).concat(control)
      if ((group.includes('alt') && group.some(k=>['tab','escape','delete','space'].includes(k))) ||
          (group.includes('ctrl') && group.includes('escape')))
        return reject('该组合键不受支持，已请求释放。')
    }
    let submitted=false
    try {
      if (!current) {
        const connection=await connect(locations,signal)
        current={connection,appId,windowId,owner,cue,held:[],until:Infinity}
      }
      const session=current
      const assertLive=()=>{
        signal.throwIfAborted()
        if (session!==current || Date.now()>=session.until) throw Error('INPUT_TIMEOUT')
      }
      const call=async(...args)=>{
        assertLive()
        session.inRPC=true
        try { return await session.connection.call(...args) }
        finally { session.inRPC=false }
      }
      assertLive()
      const releasing=event && !down
      let before
      if (!releasing) {
        const caps=await call('getCapabilities')
        if (caps.sessionLocked!==false || caps.permissions?.accessibility!==true) throw Error('ACCESS_DENIED')
        before=await inspect({method:'inspectMessageTarget',appId,windowId,useSystemInput:system && !held.length},signal)
        if (before.state!=='ok') { await clear();return {...before,executed:false} }
        if (!session.target) {
          session.target=await selectWindow(call,before,windowId)
          session.aumid=before.aumid
        } else if (session.aumid!==before.aumid) throw Error('CUA_APP')
        if (method==='toggleMouse' && !system && (before.outer.width!==session.position.width ||
            before.outer.height!==session.position.height)) throw Error('CUA_FRAME')
      }
      const target=session.target
      let reply
      if (method==='sendKeyEvent' && !system) {
        assertLive()
        session.keys??=await keys(signal)
        if (current!==session) await session.keys.close()
        if (!releasing) await action[checkActivity]?.()
        assertLive()
        submitted=true
        reply=await session.keys.post(action,session.aumid)
      } else {
        let params
        if (event) {
          params={direction,useSystemInput:system,...(action.key?{key:control}:{mouseButton:control})}
        } else if (method==='paste') {
          params={text:action.text,format:action.format,maxClipboardBytes:32*1024*1024,pasteReadTimeoutMs:1000,
            maxElements:2000,maxDepth:25}
        } else {
          params=await inputPosition(call,target,action,before)
          // Windows scroll is always system input and has no route flag in CUA.
          if (method!=='scroll') params.useSystemInput=system
        }
        if (!releasing) await action[checkActivity]?.()
        assertLive()
        if (event && down) session.nativeHeld=true
        submitted=true
        reply=await call(method,{...target,...params},mousePreview(action,params,held.some(i=>i.method==='toggleMouse')))
        if (move && !system && (reply.hoverRoute!=='window-message' || reply.systemPointerMoved!==false)) throw Error('CUA_REPLY')
        if (event) {
          const native=await call('getHeldInputs')
          if (!Array.isArray(native) || native.some(i=>i.appHandle!==target.appHandle || i.windowId!==target.windowId ||
              i.mode!==(system?'system':'window'))) throw Error('CUA_REPLY')
          const match=native.some(i=>method==='sendKeyEvent'?i.kind==='key' && i.key===control:i.kind==='mouse' && i.button===control)
          if (match!==down) throw Error('CUA_REPLY')
          session.nativeHeld=native.length>0
        }
      }
      assertLive()
      if (typeof reply.dispatched!=='boolean' || (event && !reply.dispatched)) throw Error('CUA_REPLY')
      if (move && !system) session.position=reply.dispatched?pointerHint(action,action,before.outer):undefined
      if (move && system) session.systemPoint=reply.dispatched?pointerHint(action,action,before.outer):undefined
      if (method==='toggleMouse' && reply.dispatched) {
        // A split system press starts wherever the cursor actually is. Only
        // use a point in this window, never a previous background position.
        if (system && down) session.systemPoint=before.cursor && pointerHint(action,before.cursor,before.outer)
        const position=system?session.systemPoint:session.position
        if (position) action[pointHint]?.(position,false)
      }
      if (event) {
        if (down) {
          if (!session.held.length) session.until=Date.now()+timeout
          session.held.push({method,control,useSystemInput:system})
        } else {
          session.held.splice(session.held.indexOf(same),1)
          if (session.keys && !session.held.some(i=>i.method==='sendKeyEvent')) {
            await session.keys.close()
            session.keys=undefined
          }
        }
      }
      const result={state:'ok',method,appId,windowId,inputDelivery:mode,dispatched:reply.dispatched,
        foregroundChanged:typeof reply.foregroundChanged==='boolean'?reply.foregroundChanged:null,
        ...(move && {hoverRoute:reply.hoverRoute,systemPointerMoved:reply.systemPointerMoved}),
        ...(event && {direction,control})}
      if (session.held.length || (move && !system)) {
        if (!session.held.length) session.until=Date.now()+timeout
        const ms=Math.max(0,session.until-Date.now())
        if (session.held.length) Object.assign(result,{heldInputs:[...session.held],releaseWithinMs:ms})
        clearTimeout(timer)
        timer=setTimeout(()=>{ if(current===session) void clear() },ms)
        timer.unref()
      } else await clear()
      return result
    } catch (error) {
      await clear()
      signal.throwIfAborted()
      const blockedInput=gapBlock(error)
      if (blockedInput) return blockedInput
      const reasons={not_installed:'未安装原生 CUA，请在助手断开后按 N 安装。',verification_failed:'原生组件校验失败。',
        unsupported_arch:'原生输入需要 Windows x64。',INPUT_TIMEOUT:'按住已超时。',CUA_FRAME:'窗口尺寸或位置已变化，请重新观察。',
        CLIPBOARD_BUSY:'剪贴板正被其他程序使用。',CLIPBOARD_UNAVAILABLE:'无法写入剪贴板。',
        ACCESS_DENIED:'请检查桌面解锁状态和窗口权限。',UNSUPPORTED:'此窗口不支持该输入方式。',
        INVALID_ARGUMENT:'原生 CUA 不支持该输入参数。',INVALID_PARAMS:'原生 CUA 不接受本次参数。',
        WINDOW_OBSCURED:'鼠标目标被遮挡，请检查窗口。',WINDOW_NOT_FOREGROUND:'请核对前台窗口。',FOREGROUND_REQUIRED:'目标窗口必须位于前台。'}
      return {state:'error',reason:'native_input',...(!submitted && {executed:false}),
        message:(Object.hasOwn(reasons,error.message)?reasons[error.message]:'无法确认原生输入状态。')+
          (submitted?'请先核对窗口及键鼠状态，勿直接重发。':'未派发输入。')}
    }
  }
  return {dispatch,clear}
}

async function windowMessage(action,signal,locations) {
  const {method,appId,windowId}=action
  const provider=await findCua(locations,signal)
  signal.throwIfAborted()
  if (!provider.exe) return {state:'blocked',executed:false,reason:provider.reason,
    message:provider.reason==='unsupported_arch'?'后台窗口输入仅支持 Windows x64。':
      '后台输入需要已校验的原生 CUA 0.3.0-rc.5。请在 Windows 助手按 D 断开、按 N 安装并重新配对。'}
  let submitted=false
  try {
    return await withCua(provider,signal,async (call,slot)=>{
      const caps=await call('getCapabilities')
      if (caps.sessionLocked!==false || caps.permissions?.accessibility!==true) throw Error('ACCESS_DENIED')
      const before=await nativeWindow({method:'inspectMessageTarget',appId,windowId},signal)
      if (before.state!=='ok') return {...before,executed:false}
      const target=await selectWindow(call,before,windowId,slot)
      let reply
      if (method==='pressKey') {
        // The provider's pressKey calls SetFocus even in message mode. Reuse
        // the verified identity and the focus-preserving port of Input.cs.
        signal.throwIfAborted()
        submitted=true
        reply=await nativeWindow({method:'windowKey',appId,windowId,key:action.key,expectedAumid:before.aumid,[checkActivity]:action[checkActivity]},signal)
        if (reply.state!=='ok') return {...reply,message:reply.message+' 未改用系统键鼠。请先核对窗口结果。'}
      } else {
        // The provider requires an observation on this pipe before using
        // coordinates. Read the root only. No tree content leaves the helper.
        const params=await inputPosition(call,target,action,before)
        if (method==='click' || method==='drag') params.useSystemInput=false
        await action[checkActivity]?.()
        signal.throwIfAborted()
        submitted=true
        reply=await call(method,{...target,...params},mousePreview(action,params))
      }
      if (typeof reply.dispatched!=='boolean' || (method==='mouseMove' &&
          (reply.hoverRoute!=='window-message' || reply.systemPointerMoved!==false))) throw Error('CUA_REPLY')
      return {state:'ok',method,appId,windowId,inputDelivery:'window-message',dispatched:reply.dispatched,
        foregroundChanged:typeof reply.foregroundChanged==='boolean'?reply.foregroundChanged:null}
    })
  } catch (err) {
    signal.throwIfAborted()
    const blocked=gapBlock(err)
    if (blocked) return blocked
    const reasons={CUA_APP:appMismatch,CUA_FRAME:'窗口大小、应用标识或截图坐标已变化，请重新截图并选择可见边框内的点',
      CUA_WINDOW:'窗口不属于已授权的应用',WINDOW_NOT_FOUND:'目标窗口已关闭',ACCESS_DENIED:'请核对桌面解锁状态及辅助功能权限',
      UNSUPPORTED:'目标不支持该后台消息',INVALID_ARGUMENT:'原生组件不支持此输入参数',TIMEOUT:'原生组件响应超时'}
    const detail=Object.hasOwn(reasons,err.message)?reasons[err.message]:'未能确认原生后台输入结果'
    return {state:'error',reason:'native_window_message',...(!submitted && {executed:false}),
      message:detail+'。未切换到系统键鼠。'+(submitted?'请先核对窗口结果，勿直接重试。':'')}
  }
}

// An installed entry is a launch target, not a window grant. Keep selectors
// inside this pairing and re-resolve them after the host's approval prompt.
function catalogEntry(row) {
  const selector=row?.id, display=row?.displayName??row?.name
  if (typeof selector!=='string' || !selector || selector.length>512 ||
      typeof display!=='string' || !display.trim() || display.length>256 ||
      typeof row.isRunning!=='boolean' || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(selector+display)) return
  const exe=/^[a-z]:\\[^/:*?"<>|]+\.exe$/i.test(selector)
  if (!exe && !validAumid(selector)) return
  const name=display.split(/[\\/]/).at(-1)
  if (!name) return
  return {selector,name,path:exe?selector:'shell:AppsFolder\\'+selector,
    appId:sha256('catalog\0'+selector+'\0'+name).slice(0,24),isRunning:row.isRunning}
}

function cacheApplication(catalog,entry) {
  const {appId,name,path,isRunning}=entry
  catalog.delete(appId)
  catalog.set(appId,entry)
  if (catalog.size>512) catalog.delete(catalog.keys().next().value)
  return {appId,name,path,isRunning}
}

async function currentBindings(signal) {
  const result=await nativeWindow({method:'appBindings'},signal)
  if (result.state!=='ok') throw Error('ACCESS_DENIED')
  return result.apps
}

export async function nativeApplication(call,action,catalog,signal,bindings=currentBindings) {
  const {method,appId,offset,limit}=action
  const caps=await call('getCapabilities')
  if (caps.sessionLocked!==false) throw Error('ACCESS_DENIED')
  const installed=query=>call('findApps',{query,maxAppMatches:1000})
  if (discoveryMethods.includes(method)) {
    const rows=method==='listApps'?await call('listApps'):await installed(action.query)
    const running=rows.some(row=>row.isRunning)?await bindings(signal):[]
    const entries=new Map()
    for (const row of rows) {
      const entry=catalogEntry(row)
      if (!entry) continue
      if (!entry.isRunning) {
        if (method==='findApps') entries.set(entry.appId,entry)
        continue
      }
      for (const binding of running) {
        if (binding.selector===entry.selector)
          entries.set(binding.appId,{...entry,path:binding.path,appId:binding.appId})
      }
    }
    const page=[...entries.values()].sort((a,b)=>a.name.localeCompare(b.name)||a.appId.localeCompare(b.appId))
    const apps=page.slice(offset,offset+limit).map(entry=>cacheApplication(catalog,entry))
    return {state:'ok',method,apps,total:page.length,nextOffset:offset+limit<page.length?offset+limit:null}
  }

  const entry=catalog.get(appId)
  if (!entry || method!=='app.launch') throw Error('APP_NOT_FOUND')
  const {selector}=entry
  let observedRunning=false
  if (!entry.isRunning) {
    const matches=(await installed(null)).filter(row=>row.id===selector)
    if (matches.length!==1 || catalogEntry(matches[0])?.appId!==appId) throw Error('APP_NOT_FOUND')
    observedRunning=matches[0].isRunning
  }
  const app=await call('getApp',{selector})
  if (!app.appHandle || app.authorization?.id!==sha256('windows-aumid\0'+selector) ||
      typeof app.running!=='boolean' || ((entry.isRunning || observedRunning) && !app.running)) throw Error('APP_NOT_FOUND')

  // Skip launch if getApp now sees an existing instance. Consume a
  // stopped entry before dispatch, including on an uncertain transport result.
  const dispatched=!app.running
  if (!entry.isRunning) catalog.delete(appId)
  if (dispatched) {
    signal.throwIfAborted()
    const reply=await call('launchApp',{appHandle:app.appHandle})
    if (reply.appHandle!==app.appHandle || reply.dispatched!==true) throw Error('CUA_DISPATCH')
  }
  const receipt={state:'ok',method,requestedAppId:appId,alreadyRunning:!dispatched,dispatched}
  try {
    const windows=await call('listWindows',{appHandle:app.appHandle})
    const handles=new Set(windows.map(w=>w.windowId))
    const matches=new Map()
    for (const binding of await bindings(signal)) {
      if (binding.selector!==selector || !handles.has(binding.windowId.split(':')[2])) continue
      if (entry.isRunning && binding.appId!==entry.appId) continue
      matches.set(binding.appId,{...entry,path:binding.path,appId:binding.appId,isRunning:true})
    }
    if (matches.size===1)
      return {...receipt,app:cacheApplication(catalog,matches.values().next().value)}
  } catch { signal.throwIfAborted() }
  return receipt
}

async function applicationAction(action,signal,locations,catalog) {
  const provider=await findCua(locations,signal)
  if (!provider.exe) return {state:'blocked',executed:false,reason:provider.reason,
    message:'应用发现和启动需要校验通过的原生 CUA 0.3.0-rc.5。请在 Windows x64 助手按 D 断开、按 N 安装后重新配对。'}
  let submitted=false
  try {
    return await withCua(provider,signal,call=>nativeApplication((method,params)=>{
      if (method==='launchApp') submitted=true
      return call(method,params)
    },action,catalog,signal))
  } catch (err) {
    signal.throwIfAborted()
    const blocked=gapBlock(err)
    if (blocked) return blocked
    const reasons={APP_DISCOVERY_FAILED:'无法读取 Windows 应用目录，请检查资源管理器是否可用。',
      APP_NOT_FOUND:'应用条目已变化或失效，请重新 findApps。',AMBIGUOUS_APP:'匹配过多，请缩小搜索范围。',
      ACCESS_DENIED:'无法核验当前桌面，请检查桌面解锁状态和账户。',TIMEOUT:'原生应用查询超时。'}
    const message=Object.hasOwn(reasons,err.message)?reasons[err.message]:'无法核验原生应用信息，请重新查询。'
    return {state:'error',reason:'native_application',...(!submitted && {executed:false}),
      message:submitted?'无法确认启动结果，请先用 listApps 检查，勿直接重试。':message}
  }
}

async function showApplication(appId,signal,locations) {
  const result=await nativeWindow({method:'getWindows',appId},signal)
  if (result.state!=='ok') return result
  const {windows}=result
  if (!windows.length) return {state:'blocked',executed:false,reason:'window_not_found',
    message:'该应用当前没有可恢复的窗口，请重新 listApps 或 findApps。'}
  const visible=windows.filter(w=>!w.minimized)
  const target=windows.find(w=>w.foreground) ?? (visible.length===1?visible[0]:windows.length===1?windows[0]:null)
  if (!target) return {state:'blocked',executed:false,reason:'ambiguous_window',
    message:'该应用有多个候选窗口，请用 getWindows 选择 windowId，再调用 show。'}
  const shown=await desktopComputer({method:'show',appId,windowId:target.windowId},signal,locations)
  return {...shown,method:'app.show',appId}
}

export async function activateNativeWindow(action,signal,call,inspect=nativeWindow) {
  const start=performance.now()
  let stage='target'
  const info=()=>({stage,checks:0,elapsedMs:Math.round(performance.now()-start)})
  try {
    const before=await inspect({...action,method:'inspectTreeTarget'},signal)
    if (before.state!=='ok') return {...before,activation:info(),executed:false}
    const target=await selectWindow(call,before,action.windowId)
    await action[checkActivity]?.()
    signal.throwIfAborted()
    stage='request'
    const reply=await call('activate',target)
    if (reply?.windowId!==target.windowId || reply.dispatched!==true)
      return {state:'error',reason:'activation_receipt',activation:info(),
        message:'原生激活回执与目标或派发状态不符。请核对前台窗口，勿重复操作。'}
    stage='confirm'
    const after=await inspect({...action,method:'confirmActivation'},signal)
    if (after.state!=='ok') return {...after,activation:after.activation??info(),dispatched:true}
    return {...after,dispatched:true,foregroundChanged:reply.foregroundChanged??null}
  } catch(err) {
    signal.throwIfAborted()
    const blocked=gapBlock(err)
    if (blocked) return {...blocked,activation:info()}
    if (err.message==='FOREGROUND_DENIED') return {state:'error',reason:'foreground_denied',dispatched:false,
      activation:info(),message:'Windows 拒绝切换前台。请手动切到目标窗口后重新观察。'}
    if (stage==='target') return {state:'error',reason:'activation_target',activation:info(),
      executed:false,message:'未能核对应用和目标窗口，未派发激活请求。请重新 getWindows。'}
    return {state:'error',reason:stage==='confirm'?'activation_unconfirmed':'activation_request',
      activation:info(),...(stage==='confirm' && {dispatched:true}),
      message:(stage==='confirm'?'无法复核激活后的窗口状态。':err.message==='TIMEOUT'?'原生激活请求超时。':'未收到有效的原生激活回执。')+
        '请核对前台窗口，勿重复操作。'}
  }
}

export async function desktopComputer(action,signal,locations=cuaLocations,catalog=new Map()) {
  const {method,windowId}=action
  if (method==='app.show') return showApplication(action.appId,signal,locations)
  if (appMethods.includes(method)) return applicationAction(action,signal,locations,catalog)
  if (action.holdMs!==undefined || action.normalized || nativeGesture(action)) throw Error('此操作需要配对的输入会话。')
  if (!basicComputerMethods.includes(method)) throw Error('元素操作需要配对的原生 CUA 会话。')
  if (inputMethods.includes(method) && action.useSystemInput!==true)
    return inputBlock(action,true) ?? windowMessage(action,signal,locations)
  if (method!=='getCapabilities' && method!=='show' && method!=='activate') return nativeWindow(action,signal)
  const provider=await findCua(locations,signal)
  signal.throwIfAborted()
  let sent=false, checking=false, locked=false
  if (provider.exe) {
    try {
      return await withCua(provider,signal,async call=>{
        const caps=await call('getCapabilities')
        if (caps.sessionLocked!==false) { locked=true; throw Error('CUA_LOCKED') }
        if (typeof caps.permissions?.accessibility!=='boolean' ||
            typeof caps.permissions?.screenRecording!=='boolean') throw Error('CUA_STATE')
        if (method==='getCapabilities') return {state:'ok',methods:caps.permissions.accessibility?computerMethods:[...basicComputerMethods,...appMethods,...windowWaitMethods],native:{
          available:true,version:cuaVersion,accessibility:caps.permissions.accessibility,screenRecording:caps.permissions.screenRecording}}
        checking=true
        if (method==='activate') return activateNativeWindow(action,signal,call)
        const before=await nativeWindow({...action,method:'prepareShow'},signal)
        if (before.state!=='ok' || !before.minimized) return before
        const target=await selectWindow(call,before,windowId)
        sent=true
        const reply=await call('show',target)
        if (reply.windowId!==target.windowId || reply.dispatched!==true) throw Error('CUA_DISPATCH')
        const after=await nativeWindow({...action,method:'confirmShow'},signal)
        if (after.state!=='ok') return after
        // Native show samples focus immediately after ShowWindowAsync.
        // Also compare the selected window across the full restoration.
        const changed=before.wasForeground!==after.foreground || after.foregroundChanged===true
        return {...after,provider:'dsh-cua-windows',restored:true,wasForeground:before.wasForeground,
          foregroundChanged:changed?true:reply.foregroundChanged??null}
      })
    } catch (err) {
      signal.throwIfAborted()
      if (locked) throw Error('原生组件未能确认桌面已解锁。请检查桌面状态后重试。')
      const blocked=gapBlock(err)
      if (blocked) return blocked
      if (method==='activate') return {state:'error',reason:'activation_provider',
        ...(!checking && {executed:false}),message:checking?'原生激活会话意外结束，请核对前台窗口。':'原生组件未就绪，未派发激活请求。'}
      if (sent) throw Error('原生窗口还原结果未确认，未重复执行。请重新 getWindows。')
      if (checking && err.message==='CUA_APP') throw Error(appMismatch+' (CUA_APP)，未执行还原。请重新 getWindows。')
      if (checking) throw Error('原生组件无法验证目标窗口，未执行还原。请重新 getWindows。')
      provider.reason='unavailable'
    }
  }
  if (method==='getCapabilities') return {state:'ok',methods:[...basicComputerMethods,'app.show',...windowWaitMethods],native:{available:false,reason:provider.reason}}
  return nativeWindow(action,signal)
}

// Same ownership and clear protocol as dsh-cua-animations, transported over
// the existing pairing. The renderer receives no keystrokes, text or pixels.
export function animationWorker(signal,log,launch=spawn,systemRoot=process.env.SystemRoot) {
  let child,pending,serial=0
  function settle() {
    if (pending) {
      clearTimeout(pending.timer)
      pending.resolve()
      pending=undefined
    }
  }
  function close() {
    settle()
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
          {windowsHide:true,stdio:['pipe','pipe','ignore']})
        const stopped=()=>{
          if (child===current) {
            child=undefined
            settle()
            if (!signal.aborted) log('窗口高亮已停止，下次操作将重新启动。')
          }
        }
        current.once('error',stopped)
        current.once('close',stopped)
        current.stdin.on('error',settle)
        if (current.stdout) {
          const lines=createInterface({input:current.stdout,crlfDelay:Infinity})
          lines.on('error',settle)
          lines.on('line',line=>{
            if (current===child && pending && line===String(pending.ticket)) settle()
          })
        }
        child=current
        send({code})
      }
      if (!action.windowId) return // Pre-warm on authorized window selection.
      // A rendering packet has no input route or permission to send input.
      const {method,appId,windowId,x,y,toX,toY,button,count,lines,deltaLinesX,deltaLinesY,direction}=action
      send({owner,method,appId,windowId,x,y,toX,toY,button,count,lines,deltaLinesX,deltaLinesY,direction})
    },
    point(owner,{method,appId,windowId,direction,button,count,holdMs,lines,deltaLinesX,deltaLinesY},{x,y,toX,toY,width,height,held},wait) {
      if (!child || signal.aborted || child.stdin.destroyed) return
      settle()
      const ticket=wait ? ++serial : 0
      // Native input waits at most 2 s. Fail open for visual feedback only.
      // Never delay a release, wait on a non-waiting frame, or write user data.
      const ready=ticket ? new Promise(resolve=>{ pending={resolve,ticket,timer:setTimeout(settle,850)} }) : undefined
      send({point:true,owner,appId,windowId,method,direction,button,count,holdMs,lines,deltaLinesX,deltaLinesY,
        x,y,toX,toY,width,height,held,ticket})
      return ready
    },
    control(owner,method) { send({owner,method}) }
  }
}

// Each observed window owns its native AX snapshot. The model sees a fresh
// opaque snapshot ID, never the native handle, pipe name or the path selector.
function accessibilitySession(signal,locations) {
  let current, timer
  async function clear() {
    clearTimeout(timer)
    const previous=current
    current=undefined
    if (previous) await previous.connection.close().catch(()=>{})
  }
  const stale=()=>({state:'error',reason:'stale_snapshot',executed:false,
    message:'元素快照已过期或目标已改变，请重新 getAccessibilityTree。'})
  async function run(action,owner) {
    const {appId,windowId,method,elementId}=action
    const reading=method==='getAccessibilityTree'
    const schema=method==='getActionSchema'
    const pointer=elementPointer(action)
    if (!treeRequest(action) || typeof owner!=='string' || !/^[a-f0-9-]{36}$/.test(owner)) return stale()
    clearTimeout(timer)
    // App-scoped schema is static provider metadata, independent of any
    // observed window. It cannot read elements or replace the active tree.
    const appSchema=schema && !windowId
    if (current && (Date.now()>=current.expires || (!appSchema &&
        (current.owner!==owner || current.appId!==appId || current.windowId!==windowId)))) await clear()
    if (!reading && !schema && (!current || !current.id || action.snapshotId!==current.id)) {
      await clear()
      return stale()
    }
    let submitted=false
    try {
      signal.throwIfAborted()
      if (!current) {
        const provider=await findCua(locations,signal)
        if (!provider.exe) return {state:'blocked',executed:false,reason:provider.reason,
          message:provider.reason==='unsupported_arch'?'原生辅助功能目前仅支持 Windows x64。':
            '未找到校验通过的原生 CUA 0.3.0-rc.5。请在 Windows 助手按 D 断开、按 N 安装后重新配对。'}
        const connection=await openCua(provider,signal)
        current={connection,owner,appId,windowId}
      }
      const session=current
      const {call}=session.connection
      const caps=await call('getCapabilities')
      if (caps.sessionLocked!==false || caps.permissions?.accessibility!==true) throw Error('ACCESS_DENIED')
      const base={state:'ok',method,appId,windowId}
      const readSchema=async()=>{
        const definition=await call('getActionSchema',{action:action.action})
        if (!validActionSchema(definition)) throw Error('CUA_SCHEMA')
        return {...base,action:action.action,schema:definition}
      }
      if (appSchema) return await readSchema()
      // The adapter checks account, elevation, session, PID, start time, HWND
      // and minimized state on every call. Never forward element content to it.
      const before=await nativeWindow({method:'inspectMessageTarget',appId,windowId,
        useSystemInput:pointer && action.useSystemInput===true},signal)
      if (before.state!=='ok') {
        await clear()
        return {...before,executed:false}
      }
      if (!session.target) {
        session.target=await selectWindow(call,before,windowId)
        session.aumid=before.aumid
      } else if (session.aumid!==before.aumid) {
        await clear()
        return stale()
      }
      const target=session.target
      if (schema) return await readSchema()
      if (reading) {
        const {maxElements=2000,maxDepth=25,includeMenus=false,details=true,showDiff=false}=action
        const result=await call('getState',{...target,maxElements,maxDepth,includeMenus,details,
          showDiff:showDiff && session.diffReady===true})
        if (result.appHandle!==target.appHandle || result.windowId!==target.windowId ||
            typeof result.tree!=='string' || typeof result.snapshotId!=='string' || !result.snapshotId ||
            typeof result.truncated!=='boolean' ||
            (result.hasUnreadableElements!==undefined && typeof result.hasUnreadableElements!=='boolean'))
          throw Error('CUA_TREE')
        // Only window-local tree text travels back. Omit native windows, titles
        // of sibling windows, and private identity/authorization data.
        let data=Buffer.from(result.tree)
        const clipped=data.length>maxTreeBytes
        if (clipped) {
          const end=data.lastIndexOf(10,maxTreeBytes)
          if (end<0) throw Error('CUA_TREE_LIMIT')
          data=data.subarray(0,end)
        }
        // A client cannot interpret a diff against a tree it never received.
        session.diffReady=!clipped && !action.polling
        session.geometry=elementGeometry(data.toString('utf8'),
          result.windows?.find(w=>w.windowId===target.windowId)?.bounds,before)
        session.width=before.outer.width
        session.height=before.outer.height
        session.nativeId=result.snapshotId
        session.id=randomUUID()
        session.expires=Date.now()+treeLifetime
        return {...base,snapshotId:session.id,treeData:data,geometry:{width:before.outer.width,height:before.outer.height,aumid:before.aumid},
          truncated:clipped||result.truncated,
          hasUnreadableElements:result.hasUnreadableElements===true}
      }
      if (Date.now()>=session.expires || before.outer.width!==session.width || before.outer.height!==session.height) {
        await clear()
        return stale()
      }
      const params={...target,snapshotId:session.nativeId,elementId}
      if (method==='listActions' || method==='performAction') {
        const actions=await call('listActions',params)
        if (!validActions(actions)) throw Error('CUA_ACTIONS')
        if (method==='listActions') return {...base,actions}
        if (!actions.includes(action.action)) {
          await clear()
          return {state:'error',reason:'unsupported_action',executed:false,
            message:'控件不支持此动作，请重新读树。可用动作：'+(actions.slice(0,24).join('、')||'无')}
        }
        params.action=action.action
        if (action.argument!==undefined) params.argument=action.argument
      }
      if (pointer) {
        params.useSystemInput=action.useSystemInput
        if (method==='click') {
          if (action.modifiers) params.modifiers=action.modifiers
          params.mouseButton=action.button
          params.clickCount=action.count
          if (action.holdMs!==undefined) params.holdMs=action.holdMs
        }
      }
      if (method==='setValue') params.value=action.value
      if (method==='selectText') {
        for (const key of ['text','prefix','suffix','selectionType']) if (action[key]!==undefined) params[key]=action[key]
      }
      await action[checkActivity]?.()
      if (Date.now()>=session.expires) { await clear(); return stale() }
      signal.throwIfAborted()
      submitted=true
      const preview=action[pointHint] && ((point,wait)=>
        action[pointHint](elementHint(action,session.geometry,before,point),wait))
      const reply=await call(method,params,preview)
      if (typeof reply.dispatched!=='boolean') throw Error('CUA_REPLY')
      if (pointer) {
        base.inputDelivery=action.useSystemInput?'system':'window-message'
        if (method==='mouseMove') {
          if (!validHover(reply,action.useSystemInput)) throw Error('CUA_REPLY')
          base.hoverRoute=reply.hoverRoute
          base.systemPointerMoved=reply.systemPointerMoved
        }
      }
      return {...base,dispatched:reply.dispatched,
        foregroundChanged:typeof reply.foregroundChanged==='boolean'?reply.foregroundChanged:null}
    } catch (err) {
      await clear()
      signal.throwIfAborted()
      const blocked=gapBlock(err)
      if (blocked) return blocked
      const code=err.message
      const reasons={
        CUA_SCHEMA:'无法核对原生动作参数定义',CUA_ACTIONS:'无法核对原生控件动作列表',
        WINDOW_OBSCURED:'目标控件已被遮挡',WINDOW_CHANGED:'目标窗口已变化',
        WINDOW_NOT_FOREGROUND:'系统输入要求目标窗口位于前台',FOREGROUND_REQUIRED:'此操作要求目标窗口位于前台',
        STALE_SNAPSHOT:'元素快照已失效',ELEMENT_NOT_FOUND:'控件已消失',ELEMENT_NOT_AVAILABLE:'控件暂不可用',
        WINDOW_NOT_FOUND:'目标窗口已关闭',CUA_WINDOW:'窗口不属于已授权的应用',CUA_APP:appMismatch,
        UNSUPPORTED:'控件不支持该操作',INVALID_ARGUMENT:'控件参数无效',INVALID_PARAMS:'控件参数无效',
        ACCESS_DENIED:'请检查桌面解锁状态及原生辅助功能权限',TIMEOUT:'原生组件响应超时',
        CUA_TREE_LIMIT:'控件文本超过限制，请降低节点数或关闭 details'
      }
      const detail=Object.hasOwn(reasons,code)?reasons[code]+' ('+code+')':'未能确认原生辅助功能响应'
      return {state:'error',reason:'native_accessibility',...(!submitted && {executed:false}),
        message:detail+'。'+(submitted?'未重试，请先核对窗口结果。':'')+'请重新 getAccessibilityTree。'}
    } finally {
      if (current && !current.id) await clear()
      if (current) {
        timer=setTimeout(()=>{void clear()},Math.max(0,current.expires-Date.now()))
        timer.unref()
      }
    }
  }
  function matches(owner,action,shot) {
    return !!current && current.owner===owner && current.windowId===action.windowId && current.appId===action.appId &&
      Date.now()<current.expires && (!shot || (current.aumid===shot.aumid &&
        current.width===shot.width && current.height===shot.height))
  }
  return {clear,run,matches}
}

export function scalePosition(action,frame) {
  if (frame.tree && !action.normalized) throw Error('控件树仅支持千分比定位，请先截图。')
  const {width,height}=frame
  if (![width,height].every(n=>Number.isInteger(n) && n>0 && n<=32768)) throw Error('无法核对窗口尺寸，请重新观察。')
  if (action.normalized) {
    for (const k of ['x','y','toX','toY']) {
      if (k in action) action[k]=Math.floor(action[k]*(k==='x'||k==='toX'?width:height)/1000)
    }
    delete action.normalized
  }
  Object.assign(action,{width,height,frameAumid:frame.aumid})
}

// The provider owns the raw-input monitor. One observation pipe per pairing
// survives short-lived action pipes. Keep native handles and watch results
// local; never return activity for a different window or conversation.
const checkActivity=Symbol('before dispatch')
const observed=method=>method==='screenshot'||method==='getAccessibilityTree'
export function activitySession(signal,locations,{connect=connectInput,inspect=nativeWindow,now=Date.now}={}) {
  const watches=new Map()
  let connection,timer,closing
  function disconnect() {
    // A failed RPC must not erase confirmed notices on unrelated windows.
    for (const watch of watches.values()) watch.since=-Infinity
    const old=connection
    connection=undefined
    if (old) closing=old.close().catch(()=>{})
  }
  function reset() {
    clearTimeout(timer)
    watches.clear()
    disconnect()
  }
  signal.addEventListener('abort',reset,{once:true})

  async function collect(own) {
    const rows=await connection.call('takeWindowActivity')
    if (!Array.isArray(rows)) throw Error('CUA_ACTIVITY')
    for (const hit of rows) {
      if (!['agent','external-input'].includes(hit?.source)) throw Error('CUA_ACTIVITY')
      for (const watch of watches.values()) {
        if (watch.since===-Infinity || watch.target.windowId!==hit.windowId || watch.target.appHandle!==hit.appHandle) continue
        // Our other native pipe is also an agent to this observer. Exclude
        // only that dispatch, never suppress physical user activity.
        if (hit.source==='agent' && watch===own) continue
        watch.pending??=hit.source
      }
    }
  }
  async function arm(watch) {
    const {appHandle,windowId}=watch.target
    const root=await connection.call('getState',{appHandle,windowId,maxDepth:1,maxElements:1,details:false})
    if (root.appHandle!==appHandle || root.windowId!==windowId) throw Error('CUA_ACTIVITY')
    watch.since=now()
  }
  function conflict(source) {
    return {state:'blocked',reason:'window_activity',executed:false,recentActivity:source,
      message:(source==='agent'?'其他智能体':'用户或其他输入设备')+'刚操作了此窗口。请暂停并重新截图或读取控件树，核对后再操作。'}
  }
  const lost=()=>({state:'blocked',executed:false,reason:'activity_unavailable',
    message:'无法核对近期窗口活动，已停止本次操作。请重新截图或读取控件树。'})

  async function run(action,owner,dispatch,expectClose=false) {
    const {method,windowId,appId}=action
    if (!windowId || !owner || actionQuery(method)) return dispatch()
    const reading=observed(method), release=eventMethods.includes(method) && action.direction==='up'
    const key=windowId+'|'+owner
    const restore=method==='show'
    if (restore && !watches.has(key)) return dispatch()
    clearTimeout(timer)
    let watch=watches.get(key), notice, stopped
    try {
      if (!release && !restore) {
        try {
          await closing
          connection??=await connect(locations,signal)
          signal.throwIfAborted()
          await collect()
          if (watch?.pending && (!reading || action.polling)) return conflict(watch.pending)
          notice=watch?.pending
          if (!watch || watch.appId!==appId || now()-watch.since>=recentActivityWindowMs) {
            const identity=await inspect({method:'inspectTreeTarget',appId,windowId},signal)
            if (identity.state!=='ok') return {...identity,executed:false}
            const target=await selectWindow(connection.call,identity,windowId)
            watch={appId,target,pending:notice}
            watches.delete(key)
            if (watches.size>=16) watches.delete(watches.keys().next().value)
            watches.set(key,watch)
            await arm(watch)
          } else if (reading) await arm(watch)
          // A fresh read must succeed before clearing a conflict.
          if (reading) watch.pending=undefined
        } catch (err) {
          signal.throwIfAborted()
          disconnect()
          if (!watch && ['not_installed','unsupported_arch','verification_failed'].includes(err.message)) return dispatch()
          if (reading) return {...await dispatch(),activityUnavailable:true}
          return lost()
        }
        if (!reading) action[checkActivity]=async()=>{
          try { await collect() }
          catch { disconnect();stopped=lost() }
          if (watch.pending) stopped=conflict(watch.pending)
          if (stopped) throw Error('CUA_ACTIVITY')
          signal.throwIfAborted()
        }
      }
      // Never wait for monitoring before releasing a key or button.
      let result
      try { result=await dispatch() }
      catch (err) {
        if (reading && notice && watch) watch.pending??=notice
        if (stopped) return stopped
        throw err
      }
      if (stopped) return stopped
      if (!connection || !watch) return result
      const dispatchedAt=now()
      const acted=result.state==='ok' && !reading && result.dispatched!==false && (!restore || result.restored)
      try {
        await collect(acted ? watch : undefined)
        if (acted) {
          for (const peer of watches.values())
            if (peer!==watch && peer.target.windowId===watch.target.windowId && now()-peer.since<recentActivityWindowMs)
              peer.pending??='agent'
          // Watches are single-hit. Renew after our own action without
          // overwriting the input/AX pipe's current element snapshot.
          // Re-reading a window just destroyed by its own Close button fails.
          // Keep the prior watch until Win32 confirms closure or the next read.
          if (!watch.pending && !expectClose) await arm(watch)
        }
      } catch {
        signal.throwIfAborted()
        disconnect()
        // A dispatched action must never be reported as safe to replay.
        return {...result,activityUnavailable:true}
      }
      if (result.heldInputs) result.releaseWithinMs=Math.max(0,result.releaseWithinMs-(now()-dispatchedAt))
      if (reading && result.state!=='ok' && notice) watch.pending??=notice
      if (reading && result.state==='ok' && watch.pending) return conflict(watch.pending)
      return notice || watch.pending ? {...result,recentActivity:notice??watch.pending} : result
    } finally {
      delete action[checkActivity]
      if (connection || watches.size) {
        timer=setTimeout(reset,treeLifetime)
        timer.unref()
      }
    }
  }
  return {run,reset}
}

// Parse the provider's window-local AccessibilityText rows. Quoted names
// and values are JSON strings. Never match metadata, IDs or help text as UI text.
function axRow(line) {
  const head=/^ *- \[([^\s\[\]]{1,1024})\] ([\w.]+)/u.exec(line)
  if (!head) return
  const row={elementId:head[1],role:head[2],enabled:true}
  const token=/ (?:((?:\w+)=|= )?("(?:\\.|[^"\\])*")|([\w.-]+)(?:=(?:\[(?:"(?:\\.|[^"\\])*"|[^\]"\\])*\]|[^ "\[]+))?)/y
  token.lastIndex=head[0].length
  while (token.lastIndex<line.length) {
    const t=token.exec(line)
    if (!t) return
    if (t[3]==='disabled') row.enabled=false
    if (t[3]==='focused') row.focused=true
    if (t[3]==='selection') {
      const range=/^ selection=\[(\d+),(\d+)\]$/.exec(t[0])
      if (range) row.selection=[Number(range[1]),Number(range[2])]
    }
    if (t[2] && (!t[1] || t[1]==='= ' || t[1]==='automationId=')) {
      const key=!t[1]?'name':t[1]==='= '?'value':'automationId'
      if (Object.hasOwn(row,key)) return
      try { row[key]=JSON.parse(t[2]) } catch { return }
    }
  }
  return row
}

function windowBaseline({method,windowId},reply) {
  const source=reply.windows.find(w=>w.windowId===windowId)
  if (reply.windows.length>=100 || (windowId && !source)) return
  if (method==='waitForTitleChange') return {title:source.title}
  if (method==='waitForWindowClosed') return reply.closed===false ? {} : undefined
  // The worker keeps hidden titles private. Only handles are needed for
  // exclusion, and they never enter a tool result or the paired transport.
  if (!Array.isArray(reply.existing)) return
  return {handles:new Set([...reply.existing,...reply.windows.map(w=>w.windowId.split(':')[2])])}
}

function evaluateWait(action,reply,before) {
  const {method,windowId}=action
  if (windowWaitMethods.includes(method)) {
    const source=reply.windows.find(w=>w.windowId===windowId)
    if (method==='waitForWindowClosed')
      return reply.closed===true && !source ? {key:'closed',closed:true} : {}
    if (method==='waitForDialog' && !source) return {incomplete:true}
    const rows=reply.windows.filter(w=>!w.minimized && w.isOnScreen!==false &&
      (method!=='waitForTitleChange' || (w===source && w.title!==before.title)) &&
      (method!=='waitForDialog' || (w.owned===true && w!==source)) &&
      !before?.handles?.has(w.windowId.split(':')[2]) &&
      (action.title!==undefined?w.title===action.title:!action.titleIncludes || w.title?.includes(action.titleIncludes)))
    if (rows.length>1) return {ambiguous:true}
    if (reply.windows.length>=100) return {incomplete:true}
    if (!rows.length) return {}
    const window=rows[0]
    return {key:method==='waitForTitleChange'?window.title+'\0':window.windowId,window}
  }
  const tree=reply.treeData.toString('utf8')
  let incomplete=reply.truncated || reply.hasUnreadableElements
  if (method==='waitForIdle' || method==='waitForChange') {
    if (incomplete || !tree.trim()) return {incomplete:true}
    let content=tree.replace(/^( *)- \[[^\]\r\n]+\] /gm,'$1- ')
    // AX text/values are quoted. Skip entire quoted tokens so literal text
    // such as 'selection=[1,2]' still counts. Explicit change checks retain
    // selection metadata, even when the visible value has stayed the same.
    if (method==='waitForIdle') content=content.replace(
      /"(?:\\.|[^"\\\r\n])*"| selection=(?:\[\d+,\d+\]|unavailable)| selectedText="(?:\\.|[^"\\\r\n])*"/g,
      token=>token.startsWith('"')?token:'')
    return {key:sha256(Buffer.from(content))}
  }
  let found,rows=0
  for (const line of tree.split(/\r?\n/)) {
    if (!line.trim()) continue
    const row=axRow(line)
    if (!row) { incomplete=true; continue }
    rows++
    if (method==='waitForText') {
      if (row.name?.includes(action.text) || row.value?.includes(action.text)) return {key:'text'}
    } else if (['role','name','automationId','value','enabled'].every(k=>action[k]===undefined || action[k]===row[k])) {
      if (method==='waitForElementGone') return {}
      if (found) return {ambiguous:true}
      found=row.elementId
    }
  }
  // Missing rows can hide a second match or give a false disappearance.
  if (!rows || incomplete) return {incomplete:true}
  if (method==='waitForElementGone') return {key:'gone'}
  return found?{key:found,elementId:found,snapshotId:reply.snapshotId}:{}
}

// Only confirm a postcondition on a single identifiable editor. Neither
// its text nor its selection range is included in the receipt.
function selectionEffect(reply,expected) {
  if (reply.truncated || reply.hasUnreadableElements || !reply.treeData) return 'unavailable'
  const rows=reply.treeData.toString('utf8').split(/\r?\n/).filter(s=>s.trim()).map(axRow)
  if (rows.some(row=>!row)) return 'unavailable'
  const editors=rows.filter(row=>row.enabled && ['Document','Edit'].includes(row.role))
  const focused=rows.filter(row=>row.focused)
  // A non-focused window can have multiple editors. Only one of them
  // exposing a selection is not evidence that it received the chord.
  const targets=focused.length ? editors.filter(row=>row.focused) : editors
  if (targets.length>1 || focused.length>1) return 'ambiguous'
  const target=targets[0]
  if (!target?.selection || !target.value) return 'unavailable'
  const [start,length]=target.selection
  if (start+length>target.value.length) return 'unavailable'
  const matched=expected==='selectAll' ? start===0 && length===target.value.length :
    start===target.value.length && length===0
  return matched?'satisfied':'not_observed'
}

export async function checkBackgroundKey(action,result,{read,signal,sleep=delay}) {
  if (action.method!=='pressKey' || action.useSystemInput || action.verify ||
      result.state!=='ok' || result.dispatched!==true ||
      result.inputDelivery!=='window-message' || !['ctrl+a','ctrl+end'].includes(action.key)) return result
  const expected=action.key==='ctrl+a'?'selectAll':'caretAtEnd'
  const start=performance.now()
  let polls=0, status='unavailable'
  if (result.recentActivity || result.activityUnavailable) status='interrupted'
  else try {
    // Posted window messages are asynchronous. Allow a single follow-up
    // observation, never a second key press or a system-input fallback.
    for (let attempt=0;attempt<2;attempt++) {
      if (attempt) await sleep(100,undefined,{signal})
      signal.throwIfAborted()
      polls++
      const reply=await read()
      signal.throwIfAborted()
      if (reply.recentActivity || reply.activityUnavailable || reply.state==='blocked') {
        result={...result,...(reply.recentActivity && {recentActivity:reply.recentActivity}),
          ...((reply.activityUnavailable || reply.reason==='activity_unavailable') && {activityUnavailable:true})}
        status='interrupted'
        break
      }
      status=reply.state==='ok' ? selectionEffect(reply,expected) : 'unavailable'
      if (status!=='not_observed' || performance.now()-start>=1000) break
    }
  } catch {
    signal.throwIfAborted()
    status='unavailable'
  }
  return {...result,keyEffect:{expected,status,verified:status==='satisfied',polls,elapsedMs:Math.round(performance.now()-start)}}
}

// One channel request, many local reads. The polling loop never receives
// the command that triggered verification, so cannot replay an input.
export async function waitForDesktop(action,{read,signal,now=()=>performance.now(),sleep=delay,before}) {
  const {method,appId,windowId,timeoutMs,intervalMs,stableMs}=action
  const start=now(), end=start+timeoutMs
  let key,since,baseline=before?.key,polls=0,incomplete=false
  const idle=method==='waitForIdle' ? {samples:0,changes:0,incomplete:0,lateSamples:0,maxReadMs:0,stableForMs:0} : null
  const stats=()=>({polls,elapsedMs:Math.round(now()-start),...(idle && {idle})})
  const fail=(reason,message)=>({state:'error',reason,message,executed:false,verified:false,...stats()})
  while (now()<end) {
    signal.throwIfAborted()
    polls++
    const readStart=now()
    const initial=!before && (method==='waitForNewWindow' || method==='waitForTitleChange')
    const reply=await read(initial)
    const readMs=now()-readStart
    if (idle) idle.maxReadMs=Math.max(idle.maxReadMs,Math.ceil(readMs))
    signal.throwIfAborted()
    if (reply.state!=='ok') return {...reply,verified:false,...stats()}
    if (reply.recentActivity || reply.activityUnavailable)
      return fail('window_activity','窗口活动发生变化或无法确认，请重新观察后再操作。')
    if (initial) {
      before=windowBaseline(action,reply)
      if (!before) return fail('baseline_unavailable','无法取得完整的初始窗口状态，请重新检查窗口。')
    }
    const match=evaluateWait(action,reply,before)
    if (now()>end) {
      if (idle) idle.lateSamples++
      break
    }
    if (match.ambiguous) return fail('wait_ambiguous','有多个匹配项，请指定更精确的窗口标题或控件属性。')
    incomplete=!!match.incomplete
    if (idle) {
      if (incomplete) idle.incomplete++
      else {
        idle.samples++
        if (key && key!==match.key) idle.changes++
      }
    }
    if (method==='waitForChange') baseline??=match.key
    if (match.key!==key) { key=match.key; since=now() }
    if (idle) idle.stableForMs=key ? Math.floor(now()-since) : 0
    if (key && key!==baseline && now()-since>=stableMs) {
      return {state:'ok',method,appId,windowId,verified:true,...stats(),
        ...(match.window && {window:match.window}),
        ...(match.closed && {closed:true}),
        ...(match.elementId && {elementId:match.elementId,snapshotId:match.snapshotId})}
    }
    const remaining=end-now()
    if (remaining<=0) break
    // A slow AX read already consumes the polling interval. Never credit
    // the first read as stable time or accept a sample after the deadline.
    let gap=intervalMs
    if (idle) {
      gap=Math.max(0,intervalMs-readMs)
      if (key) gap=Math.min(gap,Math.max(0,stableMs-(now()-since)))
    }
    if (gap>0) await sleep(Math.min(remaining,gap),undefined,{signal})
  }
  if (idle && !incomplete) {
    if (idle.changes) return fail('wait_unstable','辅助功能树在采样间发生变化，未确认窗口持续稳定。')
    if (idle.lateSamples) return fail('wait_sample_timeout','读取辅助功能树超出等待时限，未能确认稳定。可增大 timeoutMs。')
    return fail('wait_insufficient_samples','时限内没有取得覆盖 stableMs 的连续有效样本。可增大 timeoutMs 或缩短 intervalMs。')
  }
  return incomplete ? fail('wait_incomplete','窗口列表或辅助功能树不完整，无法确认条件。') :
    fail('wait_timeout','等待条件超时，请重新观察窗口。')
}

export async function verifyDesktopResult(result,verify,wait,signal) {
  if (!verify || result.state!=='ok') return result
  let outcome
  try {
    if (result.dispatched===false) outcome={reason:'not_dispatched'}
    else if (result.recentActivity || result.activityUnavailable) outcome={reason:'window_activity'}
    else outcome=await wait(verificationCondition(verify))
  } catch {
    signal.throwIfAborted()
    outcome={reason:'observation_failed'}
  }
  const verified=outcome.verified===true
  const verification={verified,polls:outcome.polls??0,elapsedMs:outcome.elapsedMs??0}
  if (verified) {
    if (outcome.window || outcome.closed || verify.changed)
      Object.assign(verification,{method:outcome.method,appId:outcome.appId,windowId:outcome.windowId})
    if (outcome.window) verification.window=outcome.window
    if (outcome.closed) verification.closed=true
    if (verify.changed) verification.changed=true
    return {...result,verification}
  }
  const dispatched=result.dispatched!==false
  return {state:'error',reason:'verification_failed',dispatched,verification:{...verification,reason:outcome.reason??'observation_failed'},
    message:(dispatched?'操作已派发，未能验证结果。请先观察窗口，勿重复操作。':'操作未派发，未验证结果。')+(outcome.message??'')}
}

function windowSession(computer,signal,animation,locations,inputs,activity,checkDesktop) {
  const catalog=new Map()
  const views=observationStore()
  const legacy={frames:coordinateFrames(),ax:accessibilitySession(signal,locations)}
  const clear=()=>{
    views.clear()
    legacy.frames.clear()
    return legacy.ax.clear()
  }
  signal.addEventListener('abort',clear,{once:true})
  async function run(args,owner,treeOwner,inputOwner,multi) {
    const action = computerAction(args)
    const {verify,locator}=action
    delete action.verify
    const waiting=waitMethods.includes(action.method)
    if ((waiting || verify || locator) && !multi) throw Error('定位、等待和验证需要新版多窗口协议，请升级插件和桌面助手。')
    const {method,appId,windowId} = action
    const client=runtimes.get(signal)?.owner
    const accessibility=treeRequest(action)
    if (multi && (!client || (windowId && client!==inputOwner) || (accessibility && client!==treeOwner)))
      throw Error('观察所属对话无效，请重新选择窗口。')
    const view=multi?views.lookup(action,client):legacy
    const {frames}=view
    const trees=view.ax??=accessibilitySession(signal,locations)
    if (typeof inputOwner!=='string' || !/^[a-f0-9-]{36}$/.test(inputOwner)) inputOwner=undefined
    if (pointerMethods.includes(method) && !elementPointer(action)) {
      const frame=frames.select(action,inputOwner)
      if (!frame) throw new Error('截图已失效，请重新截图。')
      scalePosition(action,frame)
    }
    if (multi) {
      view.native=catalog.has(appId)
      views.touch(view,action)
    }
    const hover=multi && method==='mouseMove' && !action.useSystemInput
    if (!hover) frames.before(action,inputOwner)
    if (!hover && !accessibility && method!=='getCapabilities' &&
        (method!=='screenshot' || !trees.matches(inputOwner,action))) await trees.clear()
    if (owner && (windowId || method==='getWindows')) await animation?.hold(owner,action).catch(()=>{})
    if (owner && windowId && animation?.point) {
      action[pointHint]=(hint,wait)=>{
        if (signal.aborted) return
        try {
          if (!hint) return // No verified point. Keep the last valid tip.
          return Promise.resolve(animation.point(owner,action,hint,wait)).catch(()=>{})
        }
        catch { /* A visual failure never changes input handling. */ }
      }
    }
    const block=inputBlock(action,true)
    if (block) await inputs.clear()
    const sample=async(condition,initial=false,reader=trees)=>{
      const denied=await checkDesktop()
      if (denied) return denied
      if (windowWaitMethods.includes(condition.method)) {
        const trackWindows=initial && ['waitForNewWindow','waitForDialog'].includes(condition.method)
        return computer({method:'getWindows',appId,...(windowId && {windowId}),...(trackWindows && {trackWindows})},signal,locations,catalog)
      }
      const read={method:'getAccessibilityTree',appId,windowId,polling:true,
        ...(condition.method==='keySelection' && {details:false})}
      return activity.run(read,client,()=>reader.run(read,client))
    }
    const wait=(condition,before)=>waitForDesktop({...condition,appId,windowId},{
      signal,before,read:initial=>sample(condition,initial)})
    let result=block
    const condition=verify && verificationCondition(verify)
    const windowCheck=condition && windowWaitMethods.includes(condition.method)
    if (verify && !windowCheck && !result) {
      const caps=await computer({method:'getCapabilities'},signal,locations,catalog)
      if (caps.native?.accessibility!==true || !caps.methods?.includes(condition.method))
        result={state:'blocked',reason:'verification_unavailable',executed:false,message:'原生辅助功能不可用，未派发需验证的动作。'}
    }
    // Keep retries confined to observation. Resolve a fresh snapshot in this
    // caller's AX session and dispatch through the ordinary input gates once.
    let location
    if (!result && locator) {
      const condition={method:'waitForElement',...locator}
      result=await inputs.dispatch({...condition,appId,windowId},inputOwner,owner)
      if (!result) {
        const found=await wait(condition)
        const {polls,elapsedMs,verified,reason}=found
        location={polls,elapsedMs,verified,...(reason && {reason})}
        if (found.state!=='ok') result={...found,executed:false}
        else {
          result=await checkDesktop()
          signal.throwIfAborted()
          if (!result) {
            delete action.locator
            action.elementId=found.elementId
            action.snapshotId=found.snapshotId
          }
        }
      }
    }
    // Snapshot as late as possible, after resolving the locator. A fresh AX
    // read on the action's own pipe would invalidate its selected element.
    let before
    if (!result && (windowCheck || verify?.changed)) {
      const reader=windowCheck ? null : accessibilitySession(signal,locations)
      try {
        const reply=await sample(condition,true,reader)
        if (reply.state!=='ok') result={...reply,executed:false}
        else if (reply.recentActivity || reply.activityUnavailable)
          result={state:'blocked',reason:'window_activity',executed:false,message:'窗口活动发生变化，请重新观察。'}
        else if (windowCheck) before=windowBaseline({...condition,windowId},reply)
        else if (!reply.truncated && !reply.hasUnreadableElements) {
          const match=evaluateWait(condition,reply)
          if (!match.incomplete && !match.ambiguous) {
            if (condition.method==='waitForChange') before={key:match.key}
            else if (!match.key) before={}
            else result={state:'blocked',reason:'condition_already_met',executed:false,
              message:'操作前已满足验证条件，无法确认状态变化，未执行。'}
          }
        }
      } catch {
        signal.throwIfAborted()
        result={state:'blocked',reason:'baseline_unavailable',executed:false,message:'读取操作前状态失败，未执行。请检查目标窗口。'}
      } finally { await reader?.clear() }
      if (!result && !before) result={state:'blocked',reason:'baseline_unavailable',executed:false,
        message:'无法取得完整的操作前状态，未执行。请重新观察目标窗口。'}
      if (!result) result=await checkDesktop()
      signal.throwIfAborted()
    }
    if (!result && waiting) {
      result=await inputs.dispatch(action,inputOwner,owner) ?? await wait(action)
      if (method!=='waitForElement') await trees.clear()
    } else if (!result) {
      result=await activity.run(action,inputOwner,async()=>await inputs.dispatch(action,inputOwner,owner) ??
        (accessibility ? await trees.run(action,treeOwner) : await computer(action,signal,locations,catalog)),verify?.windowClosed)
      if (verify) {
        result=await verifyDesktopResult(result,verify,c=>wait(c,before),signal)
      } else if (multi && method==='pressKey' && !action.useSystemInput) {
        result=await checkBackgroundKey(action,result,{signal,read:()=>sample({method:'keySelection'})})
      }
      if (verify || locator || result.keyEffect) await trees.clear()
    }
    if (location) result={...result,location}
    signal.throwIfAborted()
    const notices={...(result.recentActivity && {recentActivity:result.recentActivity}),
      ...(result.activityUnavailable && {activityUnavailable:true})}
    if (result.state!=='ok') {
      frames.clear()
      await inputs.clear()
      await trees.clear()
      if (windowId) { try { animation?.control?.(owner,'unpoint') } catch {} }
    }
    if (multi && result.state==='ok') views.reconcile(action,client,result)
    if (result.closed===true || result.verification?.closed===true) views.drop(s=>s.windowId===windowId)
    if (result.recentActivity || result.activityUnavailable || (hover && result.heldInputs?.length)) {
      frames.clear()
      if (method!=='getAccessibilityTree') await trees.clear()
    }
    if (accessibility) {
      const {treeData,geometry,...meta}=result
      if (geometry) {
        if (multi) {
          const {width,height,aumid}=geometry
          if (view.size && (view.size.width!==width || view.size.height!==height || view.size.aumid!==aumid)) frames.clear()
          view.size=geometry
          meta.outerSize={width,height}
          meta.screenshotRetained=!!frames.ids(Date.now()).screenshotId
        }
        frames.save({...geometry,appId,windowId,tree:true,snapshotId:meta.snapshotId},inputOwner)
      }
      return desktopReply(signal,meta,treeData)
    }
    if (waiting || result.verification) return desktopReply(signal,result)
    if (result.state!=='ok') return desktopReply(signal,{...notices,state:result.state==='blocked'?'blocked':'error',
      ...(result.activation && {activation:result.activation}),...(typeof result.dispatched==='boolean' && {dispatched:result.dispatched}),
      ...(result.reason && {reason:result.reason}),...(result.executed===false && {executed:false}),
      message:result.message || '无法完成窗口操作。'})
    if (method!=='screenshot') return desktopReply(signal,result)
    const {width,height,png} = result
    const snapshotId = randomUUID()
    const treeRetained=!result.recentActivity && !result.activityUnavailable && trees.matches(inputOwner,action,result)
    if (!treeRetained) {
      await trees.clear()
      frames.forgetTree()
    }
    if (multi) view.size={width,height,aumid:result.aumid}
    frames.save({width,height,appId,windowId,snapshotId,aumid:result.aumid},inputOwner)
    return desktopReply(signal,{state:'ok',snapshotId,width,height,bounds:result.bounds,treeRetained,...notices},Buffer.from(png,'base64'))
  }
  return {run,clear}
}

export async function serveDesktop(socket, { inspect = desktopState, run = handle, sandbox = localSandbox,
  computer = desktopComputer, sandboxIssue, log = () => {}, animator, nativeLocations=cuaLocations } = {}) {
  const stop = new AbortController()
  socket.once('close',()=>stop.abort())
  socket.once('end',()=>stop.abort())
  const runtime=pairingRuntime(stop.signal)
  const animation=animator ?? (computer===desktopComputer ? animationWorker(stop.signal,log) : undefined)
  const inputs=inputSession(stop.signal,nativeLocations,log)
  const activity=activitySession(stop.signal,nativeLocations)
  let project, paired
  async function checkDesktop() {
    const state=await (inspect===desktopState ? runtime.worker.request() : inspect()).catch(()=>null)
    if (desktopBlock(state) || state.sessionId!==paired.sessionId || state.user!==paired.user ||
        state.integrity!==paired.integrity || state.sid!==paired.sid) {
      await windows.clear()
      activity.reset()
      return {state:'blocked',reason:'desktop_unavailable',executed:false,message:'等待期间桌面锁定或账户已变更，请检查并重新配对。'}
    }
  }
  const windows = windowSession(computer,stop.signal,animation,nativeLocations,inputs,activity,checkDesktop)
  for await (const {meta, data} of packets(socket)) {
    if (socket.destroyed) break
    let result, acl
    runtime.stats=meta.op==='computer_use'?startStats():undefined
    const client=meta.action?.clientOwner
    runtime.owner=runtime.stats && typeof client==='string' && /^[a-f0-9-]{36}$/.test(client)?client:undefined
    try {
      const {op} = meta
      const owner=typeof meta.cueOwner==='string' && /^[a-f0-9]{32}$/.test(meta.cueOwner) ? meta.cueOwner : undefined
      if (op==='cue') {
        // Turn completion can only release its own existing inputs.
        if (project && meta.project===project && owner && ['clear','renew'].includes(meta.method)) {
          if (meta.method==='clear') await inputs.clear(owner)
          try { animation?.control?.(owner,meta.method) } catch { log('未能更新窗口高亮。') }
        }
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
        const status = await (inspect===desktopState && op==='computer_use'
          ? runtime.worker.request()
          : measure(stop.signal,'desktopMs',inspect)).catch(() => null)
        if (socket.destroyed) break
        const changed = paired && status && (paired.sessionId !== status.sessionId ||
          paired.user !== status.user || paired.integrity !== status.integrity || status.elevated !== false)
        const message = changed ? '环境阻塞。当前账户、令牌或会话已改变，请重新配对。' :
          desktopBlock(status, op === 'computer_use' || op === 'open' || meta.interactive !== false)
        if (message) {
          await inputs.clear()
          await windows.clear()
          activity.reset()
          runtime.worker.close()
          await runtime.control.reset()
          log(message)
          writePacket(socket, desktopReply(stop.signal,{state:'blocked',reason:'desktop_unavailable',message,executed:false}))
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
          paired = {sessionId,user,integrity:status.integrity,sid:status.sid}
          const workspaceExec = !!(await sandbox())
          result = encode({...info,sessionId,user,interactive,elevated:false,integrity:status.integrity,helperVersion:pkg.version,commandsWhenLocked:true,
            cueProtocol:1,computerProtocol:3,performanceProtocol:1,observationProtocol:1,objectProtocol:1,pointerProtocol:1,elementProtocol:1,windowMessageProtocol:1,applicationProtocol:1,inputProtocol:1,activityProtocol:1,desktopIdentity:status.sid ? sha256(Buffer.from(status.sid)) : undefined,
            computerUse:true,waitProtocol:1,locatorProtocol:1,transitionProtocol:1,workspaceExec,...(!workspaceExec && {sandboxRetry:!!sandboxIssue,sandboxIssue:sandboxIssue ||
              '写入沙箱组件缺失或校验失败，请检查桌面助手并重新配对。'})})
          log('已配对 Windows 工作区 ' + project + ' · ' + user + ' · Session ' + sessionId)
        }
      }
      if (op === 'computer_use') {
        const {treeOwner,inputOwner,clientOwner,observationProtocol,...request}=meta.action
        const action = computerAction(request)
        const route=inputMethods.includes(action.method) ? (action.useSystemInput?' · 系统键鼠':' · 后台消息') : ''
        log('Computer Use · ' + action.method + route + ' · ' + project)
        result = await windows.run(action,owner ?? 'legacy',treeOwner,inputOwner,observationProtocol===1)
      }
      if (op==='exec' || op==='workspaceExec') await inputs.clear()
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
    } catch (err) {
      await inputs.clear()
      if (meta.op==='computer_use') await runtime.control.reset()
      result = desktopReply(stop.signal,{state:'error',message:err.message})
    }
    if (!socket.destroyed) writePacket(socket,result)
  }
}

export { newerHelper }

// Also embedded in the runner's pinned HTTPS fallback. Keep these functions
// self-contained. The installed version selects the feed, never the network.
export function helperBranch(version, switchChannel=false) {
  if (typeof version !== 'string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-beta\.\d{1,6})?$/.test(version)) return
  const beta=version.includes('-beta.')
  if (switchChannel===true) return beta ? 'main' : 'dev'
  return beta ? 'dev' : 'main'
}

export function helperFolder(version, manifestHash) {
  const branch = helperBranch(version)
  if (!branch || !/^[a-f0-9]{64}$/.test(manifestHash)) throw Error('INDEX')
  // 0.2.3 scans every desktop-<hash> folder. Hide opt-in builds from that scan.
  return (branch === 'dev' ? 'desktop-beta-' : 'desktop-') + manifestHash.slice(0,24)
}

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

export async function githubSource(pin,dir,signal,progress,download=fetch,current=pkg.version,switchChannel=false) {
  const branch=helperBranch(current,switchChannel)
  if (!branch) throw Error('INDEX')
  const {createHash}=await import('node:crypto')
  const {join,relative}=await import('node:path')
  const fs=await import('node:fs/promises')
  const hash=b=>createHash('sha256').update(b).digest('hex')
  const check=p=>{
    if(!helperBranch(p?.version)||
       typeof p.commit!=='string'||!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(p.commit)||
       typeof p.manifestHash!=='string'||!/^[a-f0-9]{64}$/.test(p.manifestHash))throw Error('INDEX')
    if(helperBranch(p.version)!==branch)throw Error('CHANNEL')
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
  if(!pin)return check(JSON.parse(await get(branch+'/windows-update.json')))
  const {version,commit,manifestHash}=check(pin)
  const entries=await helperFiles(version,name=>get(commit+'/'+name),hash)
  if(hash(entries.get('desktop-manifest.json'))!==manifestHash)throw Error('MANIFEST')
  signal.throwIfAborted()
  if(!(await fs.lstat(dir)).isDirectory()||relative(await fs.realpath(dir),dir)!=='')throw Error('PATH')
  const folder=join(dir,helperFolder(version,manifestHash))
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
  const branch = helperBranch(current)
  if (!branch) return
  if (!(await lstat(dir)).isDirectory() || relative(await realpath(dir),dir) !== '') return
  let best
  for (const entry of await readdir(dir,{withFileTypes:true})) {
    if (!entry.isDirectory() || !/^desktop-(?:beta-)?[a-f0-9]{24}$/.test(entry.name) ||
        entry.name.startsWith('desktop-beta-') !== (branch === 'dev')) continue
    try {
      const folder = join(dir,entry.name)
      const file = join(folder,'desktop-manifest.json')
      const stat = await lstat(file)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 32768) continue
      const bytes = await readFile(file)
      if (helperFolder(current,sha256(bytes))!==entry.name) continue
      const {version} = JSON.parse(bytes)
      if (helperBranch(version)===branch && newerHelper(version,best?.version ?? current))
        best = {version,folder}
    } catch { /* Incomplete packages never trigger a prompt. */ }
  }
  return best
}

async function reviewUpdate(folder,online,change) {
  // Invoke the already installed, local review dialog. It verifies the complete
  // package before prompting. No program in the new package is launched here.
  const script = fileURLToPath(new URL('./desktop-setup.ps1',import.meta.url))
  const shell = join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
  const args=['-NoProfile','-File',script,'-PackageDirectory',folder]
  if(online) args.push('-Online')
  if(change) args.push('-SwitchTo',change.branch,'-ExpectedManifestHash',change.manifestHash)
  const {stdout} = await promisify(execFile)(shell,args,
    {maxBuffer:65536})
  return /^DSH_UPDATED\r?$/m.test(stdout)
}

// The Windows user can retry a declined or failed review without restarting
// the helper. An automatic scan must never interrupt pairing or a live session.
export function updateChecks({source,idle,log,finish,find=availableUpdate,inspect,review=reviewUpdate,
  current=pkg.version, remote=(pin,dir,deadline,progress,switching)=>githubSource(pin,dir,deadline,progress,fetch,current,switching),
  directory=helperDir, signal=new AbortController().signal}) {
  const branch=helperBranch(current)
  if (!branch) throw Error('INDEX')
  const eligible=version=>helperBranch(version)===branch && newerHelper(version,current)
  let checking = false, reviewing = false, declined, failed
  async function run(manual, switching) {
    // Only the explicit C action can change tracks. Never use a cached
    // candidate as a downgrade target: get the other branch's current pin.
    const target=helperBranch(current,switching)
    const local=!switching && /^[a-z]:\\/i.test(source)
    const key=switching?'C':'U'
    if(!manual && !local)return
    if (checking || !idle()) {
      if (manual) log(checking ? '正在检查更新，请稍候。' : '请等助手准备完成，并按 D 结束配对或连接后重试。')
      return
    }
    checking = true
    try {
      const checkState=inspect ?? (()=>desktopState({signal,log:manual ? log : undefined}))
      let candidate, online=false, change
      if (local) {
        try {
          candidate=await find(source,current)
          if (candidate && !eligible(candidate.version)) candidate=undefined
        }
        catch { if(manual)log('无法读取本地更新目录。') }
      }
      if (!idle()) return
      if (!candidate && manual) {
        const blocked=desktopBlock(await checkState())
        if (!idle())return
        if (blocked){ log(blocked); return }
        log('正在从 GitHub 检查'+(switching?'目标通道':'新版助手')+'（'+target+'）…')
        const deadline=AbortSignal.any([signal,AbortSignal.timeout(60000)])
        try {
          const pin=await remote(null,null,deadline,undefined,switching)
          if(!idle())return
          if(helperBranch(pin.version)!==target)throw Error('CHANNEL')
          if(!newerHelper(pin.version,current) && !(switching && target==='main')){
            log('当前版本 '+current+'，目标通道没有可用的新版助手。')
            return
          }
          if(switching) {
            if(!/^[a-f0-9]{64}$/.test(pin.manifestHash))throw Error('INDEX')
            change={branch:target,manifestHash:pin.manifestHash}
          }
          log('正在下载 '+pin.version+'，来源为 ulooln/dsh-rustdesk-use · '+pin.commit.slice(0,12))
          const root=join(directory,'updates')
          await mkdir(root,{recursive:true})
          candidate=await remote(pin,root,deadline,(files,bytes)=>{
            if(idle())log('已下载 '+files+' 个文件，共 '+bytes+' 字节。')
          },switching)
          if(candidate.version!==pin.version)throw Error('VERSION')
          online=true
        } catch(e) {
          if(idle())log(e.message==='CHANNEL'
            ? '更新清单与目标通道（'+target+'）不符，已保留当前版本。'
            : /^(INDEX|MANIFEST|VERSION|SIZE|CONFLICT|PATH)$/.test(e.message)
            ? '更新来源、文件或目录校验失败，保留当前版本。'
            : '下载未完成，保留当前版本。请核对 raw.githubusercontent.com 的网络和本机写入权限后按 '+key+' 重试。')
          return
        }
      }
      if (!candidate || !idle()) return
      const {version,folder} = candidate
      if (!manual && (declined === version || failed === folder)) return
      const blocked = desktopBlock(await checkState())
      if (!idle()) return
      if (blocked) { if (manual) log(blocked); return }
      reviewing = true
      log((switching ? '切换助手通道 '+branch+' '+current+' → '+target+' ' : '可更新至 ') + version + '。请在桌面核对来源并确认，取消将保留当前版本。')
      try {
        if (await review(folder,online,change)) {
          log('新助手已启动，当前窗口即将退出。')
          finish()
        } else {
          if (!switching) declined = version
          log('本次未更新，继续使用 ' + current + '。按 '+key+' 并回车可重新确认。')
        }
      } catch {
        // A failure may occur after confirmation. Do not re-open a dialog
        // automatically or treat a failed installation as a user refusal.
        if (!switching) failed = folder
        log('未完成更新，请在 dsh 重新检查助手，核对文件和权限后按 '+key+' 重试。')
      }
    } catch(err) {
      if (manual && !signal.aborted) log(err.code==='DESKTOP_PROBE' ? err.message :
        '无法检查更新，请核对已确认的更新目录、读取权限和桌面状态。')
    } finally { reviewing = checking = false }
  }
  return {check:(manual=false)=>run(manual,false),switchChannel:()=>run(true,true),
    get checking(){return checking},get reviewing() { return reviewing }}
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
    console.log('\n  P  生成配对码     D  断开     U  同通道更新     Q  退出')
    console.log('  R  重试写入沙箱（未配对时可用）')
    console.log('  C  切换到' + (helperBranch(pkg.version)==='dev' ? '稳定版（main，可回退）' : '测试版（dev）') + '，需在桌面确认')
    console.log('  N  安装可选原生 CUA 0.3.0-rc.5（Windows x64，从 registry.npmjs.org 下载并校验）\n')
  }
  console.log('\n  DSH · Windows 桌面测试助手 ' + pkg.version + '\n')
  console.log('  更新通道 · ' + (helperBranch(pkg.version)==='dev' ? '测试版（dev）' : '稳定版（main）'))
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
  let closed = false, pairing = false, preparingNative = false
  const idle=()=>!closed && !pending && !current && !pairing && !preparingNative
  const inspect=()=>desktopState({signal:controller.signal,log})
  const source = (await readFile(new URL('./update-source.txt',import.meta.url),'utf8').catch(()=> '')).trim()
  const updates = updateChecks({source,log,signal:controller.signal,
    idle:() => idle() && !sandbox.preparing,
    finish() { closed = true; cli.close() }
  })
  const sandbox=sandboxChecks({installed,log,signal:controller.signal,idle:()=>idle() && !updates.checking})
  if (installed) sandbox.start()
  menu()
  const timer = source && setInterval(updates.check,20000)
  if (source) void sandbox.ready.then(()=>updates.check())
  try {
    for await (const input of cli) {
      const cmd = input.trim().toLowerCase()
      if (updates.reviewing) { log('请先完成或取消桌面更新确认。'); continue }
      if (cmd === 'r') { sandbox.start(); continue }
      if (cmd === 'n') {
        if (!installed || sandbox.preparing || !idle() || updates.checking) {
          log('请在已安装的助手中断开配对，等待准备完成后再按 N。')
          continue
        }
        preparingNative=true
        try {
          const state=await inspect()
          if (desktopBlock(state)) { log(desktopBlock(state)); continue }
          if (!(await findCua(cuaLocations)).exe) {
            log('正在下载并校验原生 CUA 组件。')
            await prepareNativeCua(controller.signal)
          }
          log('原生 CUA 文件校验通过。配对后可使用 getCapabilities 检查运行状态。')
        } catch(err) {
          log(err.code==='DESKTOP_PROBE' ? err.message : '未能安装原生 CUA。请核对 Windows x64、网络、tar.exe 和组件目录。仍可使用内置窗口还原。')
        } finally { preparingNative=false }
        continue
      }
      if (cmd === 'u') { void updates.check(true); continue }
      if (cmd === 'c') {
        if (!installed) log('请在当前账户已安装的助手中切换通道。')
        else void updates.switchChannel()
        continue
      }
      if (cmd === 'q') break
      if (cmd === 'd') { stop(); log('已断开。'); menu(); continue }
      if (cmd !== 'p') { menu(); continue }
      if (current) { log('已有连接。如要更换，请先按 D 并回车。'); continue }
      stop()
      pairing = true
      try {
        if (sandbox.preparing) log('正在准备写入沙箱，完成后显示配对码。')
        await sandbox.ready
        if (controller.signal.aborted) break
        const state = await inspect()
        const message = desktopBlock(state)
        if (message) { log(message); continue }
        const code = pairingCode()
        pending = await listenForPair(code, async socket => {
          current = socket
          pending = null
          socket.setKeepAlive(true,15000)
          socket.setTimeout(15000, () => socket.destroy())
          socket.once('data', () => socket.setTimeout(0))
          try { await serveDesktop(socket,{log,sandboxIssue:sandbox.issue}) }
          finally {
            socket.destroy()
            if (current === socket) { current = null; log('连接已结束。'); menu() }
          }
        }, () => { pending = null; log('配对码已过期。'); menu() })
        log(state.user + ' · Session ' + state.sessionId)
        console.log('\n  在 dsh 的「交互桌面通道或双通道」中输入下方配对码，2 分钟内有效。\n\n  ' + code + '\n')
      } catch (err) {
        if (!controller.signal.aborted) log(err.code==='DESKTOP_PROBE' ? err.message :
          err.code === 'EADDRINUSE' ? '已有助手正在等待配对，请先关闭它。' : '无法启动配对，请检查交互桌面及 PowerShell。')
      }
      finally { pairing = false }
    }
  } finally { closed = true; if (timer) clearInterval(timer); stop(); cli.close() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(err => { console.error(err.message); process.exitCode=1 })
