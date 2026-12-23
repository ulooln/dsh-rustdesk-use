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

// Retry only before we change permissions or append a key. Never create a
// replacement file in response to a confirmation for a previous one.
function openKeyScript(admin) {
  const paths = admin ? '@($dir, $file)' : '@($env:USERPROFILE, $dir, $file)'
  const open = admin
    ? '[IO.File]::Open($file, $mode, [IO.FileAccess]::ReadWrite, [IO.FileShare]::Read)'
    : "[IO.FileStream]::new($file, $mode, [Security.AccessControl.FileSystemRights]'Read,Write,ChangePermissions', [IO.FileShare]::Read, 4096, [IO.FileOptions]::None)"
  return `function Check-KeyPath {
  foreach ($path in ${paths}) {
    if (Test-Path -LiteralPath $path) {
      $item = Get-Item -LiteralPath $path -Force
      if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType -eq 'HardLink') { throw 'DSH_KEY_LINK' }
    }
  }
}
function Open-KeyFile([bool]$reopen) {
  $mode = if ($reopen) { [IO.FileMode]::Open } else { [IO.FileMode]::OpenOrCreate }
  $delays = @(200, 400, 800, 1200, 1600)
  for ($i = 0; ; $i++) {
    $stream = $null
    try {
      Check-KeyPath
      $stream = ${open}
      Check-KeyPath
      if ($stream.Length -gt 4MB) { throw 'DSH_KEY_SIZE' }
      $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::UTF8, $true, 1024, $true)
      try {
        $text = $reader.ReadToEnd()
        if ($reader.CurrentEncoding.CodePage -ne 65001 -or $text.Contains([char]0)) { throw 'DSH_KEY_ENCODING' }
      } finally { $reader.Dispose() }
      return @{ Stream=$stream; Text=$text }
    } catch {
      if ($null -ne $stream) { $stream.Dispose() }
      $hr = $_.Exception.GetBaseException().HResult.ToString('X8')
      if ($reopen -and $hr -in @('80070002','80070003')) { throw 'DSH_KEY_CHANGED' }
      if ($hr -notin @('80070020','80070021') -or $i -ge $delays.Count) { throw }
      [Console]::Error.WriteLine(('DSH_KEY_RETRY {0} {1}' -f ($i+1), $delays[$i]))
      Start-Sleep -Milliseconds $delays[$i]
    }
  }
}`.replaceAll('\n','\r\n')
}

// Only the validated public key and a restricted label enter this fixed script.
// Only the ordinary user path can request an ACL review.
export function installScript(key, name, { admin = false } = {}) {
  if (!publicKey.test(key)) throw new Error('SSH 公钥无效。')
  return [
    '& {',
    "$ErrorActionPreference = 'Stop'",
    'trap {',
    '  $cause = $_.Exception.GetBaseException()',
    "  $reason = if ($_.Exception.Message -cmatch '^DSH_[A-Z_]+$') { $_.Exception.Message } else { 'DSH_EXCEPTION' }",
    "  [Console]::Error.WriteLine(('DSH_LOGIN_ERROR {0} {1} 0x{2:X8} {3}' -f $reason, $cause.GetType().Name, $cause.HResult, [int]$_.InvocationInfo.ScriptLineNumber))",
    '  exit 1',
    '}',
    "function LoginStep($step) { [Console]::Error.WriteLine('DSH_LOGIN_STEP ' + $step) }",
    "LoginStep 'OPEN'",
    "$identity = [Security.Principal.WindowsIdentity]::GetCurrent()",
    admin ? "$dir = Join-Path $env:ProgramData 'ssh'" : "$dir = Join-Path $env:USERPROFILE '.ssh'",
    admin ? "$file = Join-Path $dir 'administrators_authorized_keys'" : "$file = Join-Path $dir 'authorized_keys'",
    admin ? '' : "if ($identity.Groups.Value -contains 'S-1-5-32-544') { Write-Output 'DSH_ADMIN_ACCOUNT'; exit 3 }",
    admin ? '' : readFileSync(new URL('./login-acl.ps1', import.meta.url),'utf8').trim().replace(/\r?\n/g,'\r\n'),
    openKeyScript(admin),
    '[void][IO.Directory]::CreateDirectory($dir)',
    "$key = '" + key + "'",
    "$line = $key + ' dsh-rustdesk-" + identifier(name) + "'",
    '$opened = Open-KeyFile $false',
    'try {',
    ...(admin ? [] : [
      '  $review = Get-KeyReview $opened.Stream $identity',
      '  if ($review) {',
      '    $opened.Stream.Dispose()',
      '    $opened = $null',
      '    Confirm-KeyAccess $review',
      "    LoginStep 'REOPEN'",
      '    $opened = Open-KeyFile $true',
      '    Repair-KeyAccess $opened.Stream $identity $review',
      '  }'
    ]),
    '  $stream = $opened.Stream',
    '  $text = $opened.Text',
    "  LoginStep 'KEY'",
    "  if (-not ($text -split '\\s+' -ccontains $key.Split(' ')[1])) {",
    '    $lf = [char]10',
    '    if ($text.Length -and $text[-1] -ne $lf) { $line = [string]$lf + $line }',
    '    $bytes = [Text.Encoding]::ASCII.GetBytes($line + $lf)',
    '    $stream.Position = $stream.Length',
    '    $stream.Write($bytes, 0, $bytes.Length)',
    '  }',
    '} finally { if ($null -ne $opened) { $opened.Stream.Dispose() } }',
    admin ? "  & icacls.exe $file /inheritance:r /grant:r 'Administrators:F' /grant:r 'SYSTEM:F' | Out-Null; if ($LASTEXITCODE -ne 0) { throw 'DSH_ADMIN_PROTECT' }" : '',
    "LoginStep 'READY'",
    "[Console]::WriteLine('DSH_KEY_READY')",
    '[Console]::Out.Flush()',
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

// Parse complete, non-empty protocol lines only. Never log the access report:
// it contains the Windows path and the accounts shown for confirmation.
function replyLines(output) {
  return output.split('\n').map(line => line.trim()).filter(Boolean)
}

const loginSteps = {
  OPEN:'打开公钥文件', REOPEN:'确认后重新打开公钥文件', CHECK:'检查文件权限', WAIT:'等待用户确认',
  PLAN:'复核原权限并准备修复', APPLY:'写入权限', VERIFY:'回读并核对权限',
  VERIFIED:'权限已核对', KEY:'检查或追加登录公钥', READY:'发送完成回执'
}
const windowsFailures = {
  DSH_KEY_CHANGED:'确认期间 authorized_keys 文件已更换、删除或内容已变化，请重新连接并核对。',
  DSH_KEY_ID:'无法核对公钥文件的标识，已停止修复。',
  DSH_KEY_LINK:'公钥文件或所在目录是链接，已停止操作。',
  DSH_KEY_SIZE:'公钥文件超过 4 MiB，已停止操作。',
  DSH_KEY_ENCODING:'公钥文件编码异常，已停止操作。',
  DSH_ADMIN_PROTECT:'管理员共享公钥文件的权限配置失败。',
  DSH_ACL_OWNER:'文件所有者不是当前 SSH 账户，已停止修复。',
  DSH_ACL_ORDER:'访问规则顺序异常，无法安全修复。',
  DSH_ACL_LIMIT:'冲突账户或组超过 32 个，请在 Windows 核对。',
  DSH_ACL_COMPLEX:'无法在保留其他规则的情况下安全移除全部冲突授权。',
  DSH_ACL_CHANGED:'确认期间 authorized_keys 权限已变化，已停止修复，请重新连接并核对。',
  DSH_ACL_CANCELLED:'Windows 未收到有效的修复确认，未写入权限。',
  DSH_ACL_VERIFY:'已尝试写入，但回读的权限与确认方案不一致，请在 Windows 核对。',
  '0x80070005':'当前 SSH 账户没有执行此操作所需的权限。',
  '0x80070020':'公钥文件正被其他进程占用。',
  '0x80070021':'公钥文件的部分内容被其他进程锁定。',
  '0x80070002':'找不到公钥文件。',
  '0x80070003':'找不到公钥文件所在目录。',
  '0x80070070':'目标磁盘空间不足。'
}

function loginFailure({err, stderr, stdout, elapsed, confirmed, waiting, timedOut, receipt, inputError}) {
  const repair = confirmed || waiting
  const steps = Array.from(stderr.matchAll(/^DSH_LOGIN_STEP ([A-Z]+)\r?$/gm), m=>m[1])
  const retries = [...stderr.matchAll(/^DSH_KEY_RETRY ([1-5]) (\d{1,4})\r?$/gm)]
  const delay = retries.reduce((ms,m)=>ms+Number(m[2]),0)
  const stage = loginSteps[steps.at(-1)] ?? (repair ? '确认权限修复结果' : '配置 Windows 登录密钥')
  const fault = /^DSH_LOGIN_ERROR (DSH_[A-Z_]+) ([A-Za-z0-9_]+) (0x[0-9A-F]{8}) (\d+)\r?$/m.exec(stderr)
  const code = err ? err.code ?? err.signal ?? 'unknown' : 0
  let message = repair ? '未能确认 authorized_keys 权限修复结果，请查看本次修复日志。'
    : '未能确认 Windows 公钥写入结果，请检查普通账户的 .ssh 目录权限和 PowerShell。'
  let reason
  if (fault) {
    reason = windowsFailures[fault[1]] ?? windowsFailures[fault[3]] ?? 'Windows 在「'+stage+'」阶段报告异常。'
    if (['DSH_ACL_CHANGED','DSH_KEY_CHANGED'].includes(fault[1])) message = reason
    if (['OPEN','REOPEN'].includes(steps.at(-1)) && retries.length && ['0x80070020','0x80070021'].includes(fault[3]))
      message = '公钥文件仍被占用，自动重试已结束。请关闭占用文件的程序后重新连接。'
  } else if (/Host key verification failed|IDENTIFICATION HAS CHANGED|REVOKED/i.test(stderr)) {
    reason = message = 'SSH 主机指纹校验失败，已停止登录。请先核对目标主机。'
  } else if (!repair && /Permission denied/i.test(stderr)) {
    reason = message = 'Windows 登录失败。请核对本地用户名和账户密码（非 PIN），并确认 SSH 服务允许密码登录。'
  } else if (timedOut || err?.killed || /timed out/i.test(stderr)) reason = '等待 SSH 或 Windows 响应超时。'
  else if (code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER') reason = 'SSH 返回的输出超过上限，无法核实完整回执。'
  else if (/Connection refused/i.test(stderr)) reason = 'SSH 连接被拒绝。'
  else if (/connection (?:reset|closed)|broken pipe/i.test(stderr)) reason = 'SSH 连接被关闭或中断。'
  else if (waiting) reason = '确认前 SSH 进程已退出，修复确认未发送。'
  else if (inputError) reason = 'SSH 输入通道提前关闭，无法确认 Windows 是否收到了请求。'
  else if (err) reason = 'SSH 未正常退出，无法确认操作结果。'
  else reason = receipt + '，无法确认操作结果。'
  const diagnostic = [
    '[阶段] '+stage, '[原因] '+reason,
    '[SSH] exit code='+code+'，耗时 '+(elapsed/1000).toFixed(1)+' 秒',
    '[回执] '+receipt+'，收到 '+stdout.length+' 字节标准输出',
    retries.length > 0 && '[文件占用] 共重试 '+retries.length+' 次，累计等待 '+(delay/1000).toFixed(1)+' 秒',
    steps.includes('VERIFIED') && '[Windows] 权限写入后已回读核对成功',
    fault && '[Windows] '+fault[1]+' · '+fault[2]+' · '+fault[3]+' · 脚本第 '+fault[4]+' 行',
    inputError && '[SSH] 写入失败 '+inputError
  ]
  return errorWithDiagnostic(message,diagnostic.filter(Boolean).join('\n'))
}

// The first reply is either a final result or an ACL review. Only this
// authenticated process receives the decision, never a new password login.
export function exchangeLogin(start, script, identityFile, signal, admin = false) {
  signal.throwIfAborted()
  const prompt = Promise.withResolvers()
  const done = Promise.withResolvers()
  const started = performance.now()
  let waiting = false, confirmed = false, closed = false, timedOut = false
  let prefix = '', reportLine, inputError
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
    const lines = replyLines(stdout.toString('utf8'))
    const actual = reportLine ? lines.slice(1) : lines
    const matches = !reportLine || (confirmed && lines[0] === reportLine)
    const ready = actual.length === 1 && actual[0] === 'DSH_KEY_READY'
    const stderr = decodeStderr(bytes)
    if (!err && !timedOut && matches && ready && !/^DSH_LOGIN_ERROR /m.test(stderr))
      return done.resolve(identityFile)
    if (!reportLine && lines.length === 1 && lines[0] === 'DSH_ADMIN_ACCOUNT' && !admin)
      return done.reject(Object.assign(new Error('该账户属于管理员组。请确认后使用管理员共享授权。'),{adminAccount:true}))
    const receipt = reportLine && lines[0] !== reportLine ? '权限确认记录不匹配'
      : !actual.length ? '缺少完成回执'
      : !ready ? '回执异常，收到 '+actual.length+' 行非空结果'
      : '已收到完成回执'
    done.reject(loginFailure({err, stderr, stdout, elapsed:performance.now()-started,
      confirmed, waiting, timedOut, receipt, inputError}))
  })
  const firstReply = setTimeout(()=>{ timedOut = true; cancel() },60000)
  firstReply.unref()
  child.stdin.on('error', e => { inputError = e.code || 'unknown' })
  activeSignal.addEventListener('abort', cancel, {once:true})
  if (admin) child.stdin.end(script)
  else {
    child.stdout.on('data', chunk => {
      if (waiting || confirmed || closed || child.stdin.writableEnded) return
      prefix += chunk.toString('latin1')
      if (prefix.length > 33000) return cancel()
      const end = prefix.lastIndexOf('\n')
      if (end < 0) return
      const lines = replyLines(prefix.slice(0,end))
      if (!lines.length) return
      const review = lines.length === 1 && accessReport(lines[0])
      if (!review) return child.stdin.end()
      reportLine = lines[0]
      clearTimeout(firstReply)
      waiting = true
      // The HTTP request may end now. The connection owns cancellation
      // until the original sidebar submits its one-time decision.
      activeSignal.removeEventListener('abort', cancel)
      prompt.resolve({review, cancel, confirm(nextSignal) {
        if (closed && waiting) return done.promise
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
