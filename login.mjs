import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { loginUser, sshBaseArgs } from './transport.mjs'
import { identifier, sha256 } from './wire.mjs'
import { decodeStderr, errorWithDiagnostic, redactDiagnostic } from './diagnostic.mjs'

const run = promisify(execFile)
const publicKey = /^ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43}$/
const remove = async path => unlink(path).catch(e => { if (e.code !== 'ENOENT') throw e })

async function privatePath(path, directory) {
  const st = await lstat(path)
  if ((directory ? !st.isDirectory() : !st.isFile() || st.nlink !== 1) ||
      (process.platform !== 'win32' && ((st.mode & 0o077) || st.uid !== process.getuid())))
    throw new Error('SSH 专用密钥路径或权限异常，请核对插件目录。')
}

// Never write to an identity path supplied by a browser. Publish a complete pair
// in a private per-host, per-account directory without replacing an old key.
export async function loginKey(home, target, signal) {
  const root = join(home, 'login-keys')
  const id = identifier(target.name)
  const scope = JSON.stringify([id, target.rustdeskId, target.serverMode, target.server, loginUser(target.user).toLowerCase()])
  const dir = join(root, sha256(Buffer.from(scope)))
  const identityFile = join(dir, 'id_ed25519')
  await mkdir(root, { recursive: true, mode: 0o700 })
  await privatePath(root, true)
  try { await privatePath(dir, true) }
  catch (err) {
    if (err.code !== 'ENOENT') throw err
    const fresh = await mkdtemp(join(root, '.new-'))
    const file = join(fresh, 'id_ed25519')
    try {
      await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'dsh-rustdesk-' + id, '-f', file],
        { signal, timeout: 15000, windowsHide: true })
      await rename(fresh, dir)
    } catch (err) {
      await remove(file)
      await remove(file + '.pub')
      await rmdir(fresh)
      if (!['EEXIST', 'ENOTEMPTY'].includes(err.code)) throw new Error('无法生成 SSH 密钥，请检查 ssh-keygen 和插件目录权限。')
    }
    await privatePath(dir, true)
  }
  await privatePath(identityFile, false)
  const { stdout } = await run('ssh-keygen', ['-y', '-P', '', '-f', identityFile],
    { signal, timeout: 10000, windowsHide: true })
  const key = stdout.trim().split(/\s+/).slice(0, 2).join(' ')
  if (!publicKey.test(key)) throw new Error('无法验证插件的 SSH 登录公钥。')
  return { identityFile, key }
}

// Only the validated public key and a restricted label enter this fixed script.
// Only the ordinary user path can request an ACL review.
export function installScript(key, name, { admin = false } = {}) {
  if (!publicKey.test(key)) throw new Error('SSH 公钥无效。')
  return [
    '& {',
    "$ErrorActionPreference = 'Stop'",
    'trap { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }',
    "$identity = [Security.Principal.WindowsIdentity]::GetCurrent()",
    admin ? "$dir = Join-Path $env:ProgramData 'ssh'" : "$dir = Join-Path $env:USERPROFILE '.ssh'",
    admin ? "$file = Join-Path $dir 'administrators_authorized_keys'" : "$file = Join-Path $dir 'authorized_keys'",
    admin ? '' : "if ($identity.Groups.Value -contains 'S-1-5-32-544') { Write-Output 'DSH_ADMIN_ACCOUNT'; exit 3 }",
    admin ? '' : readFileSync(new URL('./login-acl.ps1', import.meta.url),'utf8').trim().replace(/\r?\n/g,'\r\n'),
    '[void][IO.Directory]::CreateDirectory($dir)',
    admin ? 'foreach ($path in @($dir, $file)) {' : 'foreach ($path in @($env:USERPROFILE, $dir, $file)) {',
    "  if ((Test-Path -LiteralPath $path) -and ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected link' }",
    '}',
    "$key = '" + key + "'",
    "$line = $key + ' dsh-rustdesk-" + identifier(name) + "'",
    admin ? '$stream = [IO.File]::Open($file, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::Read)'
      : "$stream = [IO.FileStream]::new($file, [IO.FileMode]::OpenOrCreate, [Security.AccessControl.FileSystemRights]'Read,Write,ChangePermissions', [IO.FileShare]::Read, 4096, [IO.FileOptions]::None)",
    'try {',
    admin ? '' : "  if ((Get-Item -LiteralPath $file -Force).LinkType -eq 'HardLink') { throw 'Unexpected link' }",
    "  if ($stream.Length -gt 4MB) { throw 'Unexpected file size' }",
    '  $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::UTF8, $true, 1024, $true)',
    '  $text = $reader.ReadToEnd()',
    "  if ($reader.CurrentEncoding.CodePage -ne 65001 -or $text.Contains([char]0)) { throw 'Unsupported encoding' }",
    '  $reader.Dispose()',
    admin ? '' : '  Confirm-KeyAccess $stream $identity',
    "  if (-not ($text -split '\\s+' -ccontains $key.Split(' ')[1])) {",
    '    $lf = [char]10',
    '    if ($text.Length -and $text[-1] -ne $lf) { $line = [string]$lf + $line }',
    '    $bytes = [Text.Encoding]::ASCII.GetBytes($line + $lf)',
    '    $stream.Position = $stream.Length',
    '    $stream.Write($bytes, 0, $bytes.Length)',
    '  }',
    '} finally { $stream.Dispose() }',
    admin ? "  & icacls.exe $file /inheritance:r /grant:r 'Administrators:F' /grant:r 'SYSTEM:F' | Out-Null; if ($LASTEXITCODE -ne 0) { throw 'Unable to protect administrators_authorized_keys' }" : '',
    "Write-Output 'DSH_KEY_READY'",
    'exit 0',
    '}', '', ''
  ].join('\r\n')
}

// The short-lived askpass program contains no credentials. Only the first
// password prompt can read the secret over this private local IPC endpoint.
const askpass = [
  '#!/bin/sh',
  'case "$1" in *"password:"*) ;; *) exit 1 ;; esac',
  'exec "$DSH_LOGIN_NODE" -e \'const s=require("node:net").connect(process.env.DSH_LOGIN_SOCKET);s.pipe(process.stdout);s.setTimeout(5000,()=>s.destroy());\'',
  ''
].join('\n')

export async function withAskpass(home, password, signal, fn) {
  if (typeof password !== 'string' || !password || password.length > 512 || /[\0\r\n]/.test(password))
    throw new Error('请填写 Windows 账户密码。')
  signal.throwIfAborted()
  const dir = await mkdtemp(join(home, 'ask-'))
  const helper = join(dir, 'askpass')
  let socketDir, server
  try {
    await writeFile(helper, askpass, { mode: 0o700, flag: 'wx' })
    socketDir = await mkdtemp(join(tmpdir(), 'dsh-login-'))
    const address = process.platform === 'win32' ? '\\\\.\\pipe\\dsh-' + randomUUID() : join(socketDir, 'prompt')
    if (process.platform !== 'win32' && Buffer.byteLength(address) > 100) throw new Error('临时目录路径过长。')
    server = createServer(socket => {
      socket.on('error', () => {})
      if (!password || signal.aborted) return socket.destroy()
      socket.end(password + '\n')
      password = undefined
    })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(address, resolve)
    })
    signal.throwIfAborted()
    return await fn({ SSH_ASKPASS: helper, SSH_ASKPASS_REQUIRE: 'force', DSH_LOGIN_NODE: process.execPath,
      DSH_LOGIN_SOCKET: address, LC_ALL: 'C' })
  } finally {
    password = undefined
    if (server?.listening) await new Promise(resolve => server.close(resolve))
    if (socketDir) await rmdir(socketDir)
    await remove(helper)
    await rmdir(dir)
  }
}

export function passwordArgs(target) {
  return [...sshBaseArgs(target), '-o', 'PreferredAuthentications=password', '-o', 'NumberOfPasswordPrompts=1',
    '-o', 'PubkeyAuthentication=no', '-o', 'KbdInteractiveAuthentication=no', '-o', 'PasswordAuthentication=yes',
    '127.0.0.1', 'powershell.exe -NoLogo -NoProfile -NonInteractive -Command -']
}

function accessReport(line) {
  const match = /^DSH_KEY_ACCESS ([A-Za-z0-9+/]{1,32768}={0,2})$/.exec(line)
  if (!match) return
  let value
  try { value = JSON.parse(Buffer.from(match[1],'base64').toString('utf8')) } catch { return }
  const valid = s => typeof s === 'string' && s.length > 0 && s.length <= 512 &&
    !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s)
  if (!valid(value?.file) || !/^[a-z]:\\.+\\\.ssh\\authorized_keys$/i.test(value.file) ||
      !Array.isArray(value.users) || !value.users.length || value.users.length > 32 ||
      !value.users.every(valid) || typeof value.inherited !== 'boolean') return
  return { file:value.file, users:value.users, inherited:value.inherited }
}

// The first reply is either a final result or an ACL review. Only this
// authenticated process receives the decision, never a new password login.
export function exchangeLogin(start, script, identityFile, signal, admin = false) {
  signal.throwIfAborted()
  const prompt = Promise.withResolvers()
  const done = Promise.withResolvers()
  let waiting = false, confirmed = false, closed = false, prefix = ''
  let activeSignal = signal
  const cancel = () => {
    if (closed) return
    waiting = false
    child.stdin.end()
    child.kill()
  }
  const child = start((err, stdout, bytes) => {
    closed = true
    clearTimeout(firstReply)
    activeSignal.removeEventListener('abort', cancel)
    if (activeSignal.aborted) return done.reject(activeSignal.reason)
    const marker = stdout.toString('utf8').trim()
    if (!err && (confirmed ? marker === prefix + 'DSH_KEY_READY' : marker === 'DSH_KEY_READY'))
      return done.resolve(identityFile)
    if (marker === 'DSH_ADMIN_ACCOUNT' && !admin)
      return done.reject(Object.assign(new Error('该账户属于管理员组。请确认后使用管理员共享授权。'),{adminAccount:true}))
    const stderr = decodeStderr(bytes)
    let message = '未能确认 Windows 公钥写入结果，请检查普通账户的 .ssh 目录权限和 PowerShell。'
    if (/Host key verification failed|IDENTIFICATION HAS CHANGED|REVOKED/i.test(stderr))
      message = 'SSH 主机指纹校验失败，已停止登录。请先核对目标主机。'
    else if (/DSH_ACL_CHANGED/.test(stderr))
      message = '确认期间 authorized_keys 权限已变化，已停止修复，请重新连接并核对。'
    else if (/DSH_ACL_OWNER|DSH_ACL_COMPLEX|Unexpected link/.test(stderr))
      message = 'authorized_keys 的所有者、权限或链接状态异常，无法安全修复。请在 Windows 核对。'
    else if (waiting || confirmed)
      message = '未能确认 authorized_keys 权限修复结果，请在 Windows 核对后重新连接。'
    else if (/Permission denied/i.test(stderr))
      message = 'Windows 登录失败。请核对本地用户名和账户密码（非 PIN），并确认 SSH 服务允许密码登录。'
    done.reject(errorWithDiagnostic(message, stderr))
  })
  const firstReply = setTimeout(cancel,60000)
  firstReply.unref()
  child.stdin.on('error', () => {})
  activeSignal.addEventListener('abort', cancel, {once:true})
  if (admin) child.stdin.end(script)
  else {
    child.stdout.on('data', chunk => {
      if (waiting || confirmed || closed) return
      prefix += chunk.toString('latin1')
      if (prefix.length > 33000) return cancel()
      if (!prefix.endsWith('\n')) return
      const review = accessReport(prefix.trimEnd())
      if (!review) return child.stdin.end()
      clearTimeout(firstReply)
      waiting = true
      // The HTTP request may end now. The connection owns cancellation
      // until the original sidebar submits its one-time decision.
      activeSignal.removeEventListener('abort', cancel)
      prompt.resolve({review, cancel, confirm(nextSignal) {
        if (!waiting || closed || child.stdin.destroyed) throw new Error('权限确认已失效，请重新连接。')
        nextSignal.throwIfAborted()
        waiting = false
        confirmed = true
        activeSignal = nextSignal
        nextSignal.addEventListener('abort', cancel, {once:true})
        child.stdin.end('CONFIRM_KEY_ACCESS\r\n')
        return done.promise
      }})
    })
    child.stdin.write(script)
  }
  return Promise.race([done.promise,prompt.promise])
}

export async function setupLogin(home, target, password, signal, { allowAdmin = false } = {}) {
  if (process.platform !== 'linux') throw new Error('自动配置登录密钥需要 Linux 端的 dsh Host。')
  const { identityFile, key } = await loginKey(home, target, signal)
  const script = installScript(key, target.name, { admin: allowAdmin })
  try {
    return await withAskpass(home, password, signal, env => exchangeLogin(
      finish => execFile('ssh', passwordArgs(target), {
        env: { ...process.env, ...env }, timeout: 185000, maxBuffer: 65536, windowsHide: true, encoding: 'buffer'
      }, finish), script, identityFile, signal, allowAdmin))
  } catch (err) {
    if (err.diagnostic) err.diagnostic = redactDiagnostic(err.diagnostic, [password])
    throw err
  } finally { password = undefined }
}
