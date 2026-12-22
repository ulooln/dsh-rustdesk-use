import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { loginUser, sshBaseArgs } from './transport.mjs'
import { identifier, sha256 } from './wire.mjs'
import { decodeStderr, errorWithDiagnostic } from './diagnostic.mjs'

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
// Do not grant access through the shared Windows administrators_authorized_keys.
export function installScript(key, name, { admin = false } = {}) {
  if (!publicKey.test(key)) throw new Error('SSH 公钥无效。')
  return [
    '& {',
    "$ErrorActionPreference = 'Stop'",
    "$identity = [Security.Principal.WindowsIdentity]::GetCurrent()",
    admin ? "$dir = Join-Path $env:ProgramData 'ssh'" : "$dir = Join-Path $env:USERPROFILE '.ssh'",
    admin ? "$file = Join-Path $dir 'administrators_authorized_keys'" : "$file = Join-Path $dir 'authorized_keys'",
    admin ? '' : "if ($identity.Groups.Value -contains 'S-1-5-32-544') { Write-Output 'DSH_ADMIN_ACCOUNT'; exit 3 }",
    '[void][IO.Directory]::CreateDirectory($dir)',
    'foreach ($path in @($dir, $file)) {',
    "  if ((Test-Path -LiteralPath $path) -and ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected link' }",
    '}',
    "$key = '" + key + "'",
    "$line = $key + ' dsh-rustdesk-" + identifier(name) + "'",
    '$stream = [IO.File]::Open($file, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::Read)',
    'try {',
    "  if ($stream.Length -gt 4MB) { throw 'Unexpected file size' }",
    '  $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::UTF8, $true, 1024, $true)',
    '  $text = $reader.ReadToEnd()',
    "  if ($reader.CurrentEncoding.CodePage -ne 65001 -or $text.Contains([char]0)) { throw 'Unsupported encoding' }",
    '  $reader.Dispose()',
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

export async function setupLogin(home, target, password, signal, { allowAdmin = false } = {}) {
  if (process.platform !== 'linux') throw new Error('自动配置登录密钥需要 Linux 端的 dsh Host。')
  const { identityFile, key } = await loginKey(home, target, signal)
  const script = installScript(key, target.name, { admin: allowAdmin })
  return withAskpass(home, password, signal, env => new Promise((resolve, reject) => {
    const child = execFile('ssh', passwordArgs(target), {
      env: { ...process.env, ...env }, signal, timeout: 60000, maxBuffer: 65536, windowsHide: true, encoding: 'buffer'
    }, (err, stdout, bytes) => {
      const marker = stdout.toString('utf8').trim()
      if (!err && marker === 'DSH_KEY_READY') return resolve(identityFile)
      if (marker === 'DSH_ADMIN_ACCOUNT') {
        const error = new Error('该账户属于管理员组。请确认后使用管理员共享授权。')
        error.adminAccount = true
        return reject(error)
      }
      const stderr = decodeStderr(bytes)
      if (/Host key verification failed|IDENTIFICATION HAS CHANGED|REVOKED/i.test(stderr))
        return reject(errorWithDiagnostic('SSH 主机指纹校验失败，已停止登录。请先核对目标主机。', stderr, [password]))
      if (/Permission denied/i.test(stderr))
        return reject(errorWithDiagnostic('Windows 登录失败。请核对本地用户名和账户密码（非 PIN），并确认 SSH 服务允许密码登录。', stderr, [password]))
      reject(errorWithDiagnostic('未能确认 Windows 公钥写入结果，请检查普通账户的 .ssh 目录权限和 PowerShell。', stderr, [password]))
    })
    child.stdin.on('error', () => {})
    child.stdin.end(script)
  }))
  .finally(() => { password = undefined })
}
