import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createInterface } from 'node:readline/promises'
import { listenForPair, packets, pairingCode, writePacket } from './desktop-channel.mjs'
import { encode, identifier, partsOf, receive } from './wire.mjs'
import { handle } from './runner.mjs'
import { desktopSandbox } from './sandbox.mjs'
import pkg from './package.json' with { type: 'json' }

const localSandbox = () => desktopSandbox(fileURLToPath(new URL('.',import.meta.url)))

// Inspect only our own logon session and desktop. UOI_IO is false on a
// locked desktop or while a different input desktop (e.g. UAC) is active.
const probe = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($id)
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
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
@{sessionId=$session; user=$id.Name; interactive=$interactive; active=$active; connected=$connected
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
  if (state.elevated !== false)
    return '环境阻塞。请用普通权限启动桌面助手，不要以管理员身份运行。'
  if (state.connected === false || (state.active !== true && (needsInput || state.connected !== true)))
    return '环境阻塞。请解锁并切回测试账户的当前输入桌面，关闭安全提示后再运行。'
}

export async function serveDesktop(socket, { inspect = desktopState, run = handle, sandbox = localSandbox, log = () => {} } = {}) {
  let project, paired
  for await (const {meta, data} of packets(socket)) {
    if (socket.destroyed) break
    let result, acl
    try {
      const {op} = meta
      if (!project) {
        if (op !== 'open') throw new Error('请先配对。')
        identifier(meta.project)
      } else if (project !== meta.project || !['exec','workspaceExec','status','push','pull'].includes(op)) {
        throw new Error('桌面请求与已配对的工作区不匹配。')
      }
      if (op === 'push' || op === 'pull') {
        if (partsOf(meta.remote)[0].toLowerCase() === '_dsh_results') throw new Error('任务记录目录不可传输。')
      }
      if (op === 'open' || op === 'exec' || op === 'workspaceExec') {
        const status = await inspect().catch(() => null)
        if (socket.destroyed) break
        const message = desktopBlock(status, op === 'open' || meta.interactive !== false) ||
          (paired && (paired.sessionId !== status.sessionId || paired.user !== status.user)
            ? '环境阻塞。当前账户或会话已改变，请重新配对。' : null)
        if (message) {
          log(message)
          writePacket(socket, encode({state:'blocked',reason:'desktop_unavailable',message,executed:false}))
          if (op === 'open') {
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
          paired = {sessionId,user}
          result = encode({...info,sessionId,user,interactive,helperVersion:pkg.version,commandsWhenLocked:true,workspaceExec:!!(await sandbox())})
          log('已配对 Windows 工作区 ' + project + ' · ' + user + ' · Session ' + sessionId)
        }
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
    console.log('\n  P  生成配对码     D  断开     Q  退出\n')
  }
  console.log('\n  DSH · Windows 桌面测试助手 ' + pkg.version + '\n')
  console.log('  配对将允许 dsh 工作区在当前账户下运行 PowerShell、操作桌面和传输文件。')
  console.log('  仅在专用测试机中使用。不要把配对码发到聊天里。')
  console.log('  配对后锁屏仍允许运行普通命令。停止新请求请按 D 并回车。')
  console.log('  断开会禁止新请求。已经启动的程序可能继续运行。')
  menu()
  try {
    for await (const input of cli) {
      const cmd = input.trim().toLowerCase()
      if (cmd === 'q') break
      if (cmd === 'd') { stop(); log('已断开。'); menu(); continue }
      if (cmd !== 'p') { menu(); continue }
      if (current) { log('已有连接。如要更换，请先按 D 并回车。'); continue }
      stop()
      try {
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
          try { await serveDesktop(socket,{log}) }
          finally {
            socket.destroy()
            if (current === socket) { current = null; log('连接已结束。'); menu() }
          }
        }, () => { pending = null; log('配对码已过期。'); menu() })
        log(state.user + ' · Session ' + state.sessionId)
        console.log('\n  在 dsh 的「运行模式 → 完整模式」中输入下方配对码，2 分钟内有效。\n\n  ' + code + '\n')
      } catch (err) { log(err.code === 'EADDRINUSE' ? '已有助手正在等待配对，请先关闭它。' : '无法启动配对，请检查交互桌面及 PowerShell。') }
    }
  } finally { stop(); cli.close() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(err => { console.error(err.message); process.exitCode=1 })
