import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { loginUser, sshBaseArgs } from './transport.mjs'
import { openSSH } from './control-platform.mjs'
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

export function loginIdentity(home, target) {
  const id = identifier(target.name)
  const scope = JSON.stringify([id, target.rustdeskId, target.serverMode, target.server, loginUser(target.user).toLowerCase()])
  return join(home, 'login-keys', sha256(Buffer.from(scope)), 'id_ed25519')
}

// Never write to an identity path supplied by a browser. Publish a complete pair
// in a private per-host, per-account directory without replacing an old key.
export async function loginKey(home, target, signal) {
  const root = join(home, 'login-keys')
  const identityFile = loginIdentity(home, target)
  const dir = dirname(identityFile)
  await mkdir(root, { recursive: true, mode: 0o700 })
  await privatePath(root, true)
  try { await privatePath(dir, true) }
  catch (err) {
    if (err.code !== 'ENOENT') throw err
    const fresh = await mkdtemp(join(root, '.new-'))
    const file = join(fresh, 'id_ed25519')
    try {
      await run(openSSH('ssh-keygen'), ['-q', '-t', 'ed25519', '-N', '', '-C', 'dsh-rustdesk-' + target.name, '-f', file],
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
  const { stdout } = await run(openSSH('ssh-keygen'), ['-y', '-P', '', '-f', identityFile],
    { signal, timeout: 10000, windowsHide: true })
  const key = stdout.trim().split(/\s+/).slice(0, 2).join(' ')
  if (!publicKey.test(key)) throw new Error('无法验证插件的 SSH 登录公钥。')
  return { identityFile, key }
}

function loginSource(file) {
  return readFileSync(new URL(file, import.meta.url),'utf8').trim()
}

// A follow-up carries only a fixed operation and hex digests. The remote
// account determines the file, and Windows derives the ACL from it again.
export function installScript(key, name, { admin = false, plan } = {}) {
  if (!publicKey.test(key)) throw new Error('SSH 公钥无效。')
  const { phase, fileId = '', aclId = '' } = plan ?? {phase:'inspect'}
  if (plan && (admin || !['create','append','repair'].includes(phase) ||
      !validMark(fileId) || (phase === 'create' ? aclId !== '' : !validMark(aclId))))
    throw new Error('公钥检查记录无效，请重新连接。')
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
    "LoginStep 'INIT'",
    loginSource('./login-file.ps1'),
    '$deadline = [DshLogin]::Deadline(180000)',
    '$identity = $null',
    'try {',
    "$identity = [Security.Principal.WindowsIdentity]::GetCurrent()",
    admin ? "$dir = Join-Path $env:ProgramData 'ssh'" : "$dir = Join-Path $env:USERPROFILE '.ssh'",
    admin ? "$file = Join-Path $dir 'administrators_authorized_keys'" : "$file = Join-Path $dir 'authorized_keys'",
    admin ? '$keyPaths = @($dir, $file)' : '$keyPaths = @($env:USERPROFILE, $dir, $file)',
    admin ? '' : "if ($identity.Groups.Value -contains 'S-1-5-32-544') { Write-Output 'DSH_ADMIN_ACCOUNT'; exit 3 }",
    admin ? '' : loginSource('./login-acl.ps1'),
    "$key = '" + key + "'",
    "$line = $key + ' dsh-rustdesk-" + identifier(name) + "'",
    "LoginStep 'OPEN'",
    admin ? `$opened = Open-KeyFile 'Inspect'
if ($null -eq $opened) {
  LoginStep 'CREATE'
  Check-KeyPath
  [void][IO.Directory]::CreateDirectory($dir)
  $opened = Open-KeyFile 'Create'
}
try {
  $before = $opened.Before
  $snapshot = $opened.Snapshot
  $append = -not ($opened.Text -split '\\s+' -ccontains $key.Split(' ')[1])
  $review = $null
} finally {
  $opened.Stream.Dispose()
  $opened = $null
}` : [
      "$phase = '" + phase + "'",
      "$expectedFile = '" + fileId + "'",
      "$expectedAcl = '" + aclId + "'",
      `# Inspection never creates directories or files. Bind even an absent file to
# the same account, destination and requested public key.
$binding = $identity.User.Value + [char]0 + $file + [char]0 + $line + [char]0
$opened = Open-KeyFile 'Inspect'
if ($null -eq $opened) {
  $missing = Get-KeyMark ($binding + 'missing')
  if ($phase -eq 'inspect') {
    Write-Output ('DSH_KEY_MISSING ' + $missing)
    exit 0
  }
  if ($phase -ne 'create' -or $missing -cne $expectedFile) { throw 'DSH_KEY_CHANGED' }
  LoginStep 'CREATE'
  Check-KeyPath
  [void][IO.Directory]::CreateDirectory($dir)
  $opened = Open-KeyFile 'Create'
}
try {
  if ($phase -eq 'create' -and $null -eq $missing) { throw 'DSH_KEY_CHANGED' }
  $before = $opened.Before
  $snapshot = $opened.Snapshot
  $append = -not ($opened.Text -split '\\s+' -ccontains $key.Split(' ')[1])
  $fileId = Get-KeyMark ($binding + $snapshot)
  $aclId = Get-KeyMark $before
  if ($phase -in @('repair','append')) {
    LoginStep 'PLAN'
    if ($fileId -cne $expectedFile) { throw 'DSH_KEY_CHANGED' }
    if ($aclId -cne $expectedAcl) { throw 'DSH_ACL_CHANGED' }
  }
  $review = Get-KeyReview $opened $identity
} finally {
  $opened.Stream.Dispose()
  $opened = $null
}
if ($phase -in @('inspect','create') -and $review) {
  Write-KeyReview $review $fileId $aclId
  exit 0
}
if ($phase -eq 'inspect') {
  if ($append) { Write-Output ('DSH_KEY_APPEND ' + $fileId + ' ' + $aclId) }
  else { Write-Output 'DSH_KEY_READY' }
  exit 0
}
if (($phase -eq 'repair') -ne [bool]$review) { throw 'DSH_ACL_CHANGED' }
if ($phase -eq 'append' -and !$append) { throw 'DSH_KEY_CHANGED' }`
    ].join('\n'),
    `if ($append -or $review) {
  $purpose = if (!$review) { 'Append' } elseif ($append) { 'Both' } else { 'Repair' }
  if ($review) { LoginStep 'REOPEN' } else { LoginStep 'APPEND' }
  $opened = Open-KeyFile $purpose
  try {
    LoginStep 'PLAN'
    if ($opened.Snapshot -cne $snapshot) { throw 'DSH_KEY_CHANGED' }
    if ($opened.Before -cne $before) { throw 'DSH_ACL_CHANGED' }
    $stream = $opened.Stream
    ${admin ? '' : 'if ($review) { Repair-KeyAccess $stream $identity $review }'}
    if ($append) {
      LoginStep 'KEY'
      $lf = [char]10
      if ($opened.Text.Length -and $opened.Text[-1] -ne $lf) { $line = [string]$lf + $line }
      $bytes = [Text.Encoding]::ASCII.GetBytes($line + $lf)
      $stream.Position = $stream.Length
      $stream.Write($bytes, 0, $bytes.Length)
    }
  } finally {
    $opened.Stream.Dispose()
  }
}`,
    admin ? "  & icacls.exe $file /inheritance:r /grant:r 'Administrators:F' /grant:r 'SYSTEM:F' | Out-Null; if ($LASTEXITCODE -ne 0) { throw 'DSH_ADMIN_PROTECT' }" : '',
    "LoginStep 'READY'",
    phase === 'repair' ? "[Console]::WriteLine('DSH_KEY_REPAIRED ' + $fileId + ' ' + $aclId)" : "[Console]::WriteLine('DSH_KEY_READY')",
    '[Console]::Out.Flush()',
    '} finally {',
    '  if ($null -ne $identity) { $identity.Dispose() }',
    '  $deadline.Dispose()',
    '}',
    'exit 0',
    '}', '', ''
  ].join('\n').replace(/\r?\n/g,'\r\n')
}

// The short-lived askpass program contains no credentials. Only the first
// password prompt can read the secret over this private local IPC endpoint.
const askpass = [
  '#!/bin/sh',
  'case "$1" in *"password:"*) ;; *) exit 1 ;; esac',
  'exec "$DSH_LOGIN_NODE" -e \'const s=require("node:net").connect(process.env.DSH_LOGIN_SOCKET);s.pipe(process.stdout);s.setTimeout(5000,()=>s.destroy());\'',
  ''
].join('\n')

function validatePassword(password) {
  if (typeof password !== 'string' || !password || password.length > 512 || /[\0\r\n]/.test(password))
    throw new Error('请填写 Windows 账户密码。')
}

export async function withAskpass(home, password, signal, fn) {
  validatePassword(password)
  signal.throwIfAborted()
  const dir = await mkdtemp(join(home, 'ask-'))
  const helper = join(dir, 'askpass')
  let socketDir, server
  try {
    await writeFile(helper, askpass, { mode: 0o700, flag: 'wx' })
    socketDir = await mkdtemp(join(process.platform==='darwin'?'/tmp':tmpdir(), 'dsh-login-'))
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

const loginCommand = 'powershell.exe -NoLogo -NoProfile -NonInteractive -Command -'
const validMark = value => typeof value === 'string' && /^[0-9A-F]{64}$/.test(value)

export function passwordArgs(target, socket) {
  const mux = socket ? ['-M', '-S', socket, '-o', 'ControlPersist=150'] : []
  return [...sshBaseArgs(target), ...mux, '-o', 'PreferredAuthentications=password', '-o', 'NumberOfPasswordPrompts=1',
    '-o', 'PubkeyAuthentication=no', '-o', 'KbdInteractiveAuthentication=no', '-o', 'PasswordAuthentication=yes',
    '127.0.0.1', loginCommand]
}

function accessReport(line) {
  const match = /^DSH_KEY_ACCESS ([A-Za-z0-9+/]{1,32768}={0,2})$/.exec(line)
  if (!match) return
  let value
  try { value = JSON.parse(Buffer.from(match[1],'base64').toString('utf8')) } catch { return }
  const valid = s => typeof s === 'string' && s.length > 0 && s.length <= 512 &&
    !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s)
  if (!valid(value?.file) || !/^[a-z]:\\.+\\\.ssh\\authorized_keys$/i.test(value.file) ||
      !validMark(value.fileId) || !validMark(value.aclId) || !Array.isArray(value.users) || !value.users.length || value.users.length > 32 ||
      !value.users.every(valid) || typeof value.inherited !== 'boolean') return
  return {
    review: { file:value.file, users:value.users, inherited:value.inherited },
    plan: {phase:'repair', fileId:value.fileId, aclId:value.aclId}
  }
}

// Parse complete, non-empty protocol lines only. Never log the access report:
// it contains the Windows path and the accounts shown for confirmation.
function replyLines(output) {
  return output.split('\n').map(line => line.trim()).filter(Boolean)
}

const loginSteps = {
  INIT:'初始化 Windows 登录脚本', OPEN:'只读检查公钥文件', CREATE:'创建缺失的公钥文件',
  APPEND:'重新打开文件以追加公钥', REOPEN:'确认后重新打开公钥文件', CHECK:'检查文件权限', REPORT:'返回公钥权限清单',
  PLAN:'复核原权限并准备修复', APPLY:'写入权限', VERIFY:'回读并核对权限',
  VERIFIED:'权限已核对', KEY:'检查或追加登录公钥', READY:'发送完成回执'
}
const windowsFailures = {
  DSH_KEY_CHANGED:'检查后 authorized_keys 文件已更换、删除或内容已变化，请重新连接并核对。',
  DSH_KEY_ID:'无法核对公钥文件的标识，已停止修复。',
  DSH_KEY_LINK:'公钥文件或所在目录是链接，已停止操作。',
  DSH_KEY_SIZE:'公钥文件超过 4 MiB，已停止操作。',
  DSH_KEY_ENCODING:'公钥文件编码异常，已停止操作。',
  DSH_ADMIN_PROTECT:'管理员共享公钥文件的权限配置失败。',
  DSH_ACL_OWNER:'文件所有者不是当前 SSH 账户，已停止修复。',
  DSH_ACL_ORDER:'访问规则顺序异常，无法安全修复。',
  DSH_ACL_LIMIT:'冲突账户或组超过 32 个，请在 Windows 核对。',
  DSH_ACL_COMPLEX:'无法在保留其他规则的情况下安全移除全部冲突授权。',
  DSH_ACL_CHANGED:'检查后 authorized_keys 权限已变化，已停止修复，请重新连接并核对。',
  DSH_ACL_VERIFY:'已尝试写入，但回读的权限与确认方案不一致，请在 Windows 核对。',
  '0x80070005':'当前 SSH 账户没有执行此操作所需的权限。',
  '0x80070020':'公钥文件正被其他进程占用。',
  '0x80070021':'公钥文件的部分内容被其他进程锁定。',
  '0x80070002':'找不到公钥文件。',
  '0x80070003':'找不到公钥文件所在目录。',
  '0x80070070':'目标磁盘空间不足。'
}

function loginFailure({err, stderr, stdout, elapsed, phase, receipt, inputError}) {
  const repair = phase === 'repair'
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
    if (['OPEN','REOPEN','APPEND'].includes(steps.at(-1)) && retries.length && ['0x80070020','0x80070021'].includes(fault[3]))
      message = '公钥文件仍被占用，自动重试已结束。请关闭占用文件的程序后重新连接。'
  } else if (code === 124 && steps.length) {
    reason = message = 'Windows 登录脚本已达到运行时限，已退出。请核对公钥文件后重新连接。'
  } else if (/Host key verification failed|IDENTIFICATION HAS CHANGED|REVOKED/i.test(stderr)) {
    reason = message = 'SSH 主机指纹校验失败，已停止登录。请先核对目标主机。'
  } else if (code === 255 && ['repair','append','create'].includes(phase) && !steps.length) {
    reason = message = '原 SSH 登录连接已失效，无法确认后续命令结果，请核对公钥文件后重新连接。'
  } else if (!repair && /Permission denied/i.test(stderr)) {
    reason = message = 'Windows 登录失败。请核对本地用户名和账户密码（非 PIN），并确认 SSH 服务允许密码登录。'
  } else if (err?.killed || /timed out/i.test(stderr)) reason = '等待 SSH 或 Windows 响应超时。'
  else if (code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER') reason = 'SSH 返回的输出超过上限，无法核实完整回执。'
  else if (/Connection refused/i.test(stderr)) reason = 'SSH 连接被拒绝。'
  else if (/connection (?:reset|closed)|broken pipe/i.test(stderr)) reason = 'SSH 连接被关闭或中断。'
  else if (inputError) reason = 'SSH 输入通道提前关闭，无法确认 Windows 是否收到了请求。'
  else if (err) reason = 'SSH 未正常退出，无法确认操作结果。'
  else reason = receipt + '，无法确认操作结果。'
  const diagnostic = [
    '[命令] '+({ inspect:'检查公钥',create:'创建公钥文件',append:'追加公钥',repair:'确认后修复权限',admin:'管理员密钥配置' }[phase]),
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

// Each invocation owns one child and sends exactly one complete script.
// Only the exit callback can deliver a report to the sidebar.
function commandResult(start, script, phase, signal) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const began = performance.now()
    let inputError
    let child
    const abort = () => child?.kill()
    child = start((err, stdout, bytes) => {
      signal.removeEventListener('abort', abort)
      if (signal.aborted) return reject(signal.reason)
      resolve({err, stdout, stderr:decodeStderr(bytes), elapsed:performance.now()-began, phase, inputError})
    },phase)
    signal.addEventListener('abort',abort,{once:true})
    child.stdin.on('error', e => { inputError = e.code || 'unknown' })
    child.stdin.end(script)
  })
}

export async function exchangeLogin(start, build, identityFile, signal, admin = false) {
  return exchangeSteps((script,phase,active)=>commandResult(start,script,phase,active),build,identityFile,signal,admin)
}

async function exchangeSteps(runStep, build, identityFile, signal, admin) {
  async function step(plan, active) {
    const phase = plan?.phase ?? (admin ? 'admin' : 'inspect')
    const result = await runStep(build(plan),phase,active)
    active.throwIfAborted()
    const {err,stdout,stderr,inputError} = result
    const lines = replyLines(stdout.toString('utf8'))
    const line = lines.length === 1 ? lines[0] : ''
    if (phase === 'inspect' && line === 'DSH_ADMIN_ACCOUNT' && (!err || err.code === 3))
      throw Object.assign(new Error('该账户属于管理员组。请确认后使用管理员共享授权。'),{adminAccount:true})
    const repair = phase === 'repair'
    const expected = repair ? 'DSH_KEY_REPAIRED '+plan.fileId+' '+plan.aclId : 'DSH_KEY_READY'
    if (!err && !inputError && !/^DSH_LOGIN_ERROR /m.test(stderr)) {
      if (line === expected) return identityFile
      if (phase === 'inspect') {
        const missing = /^DSH_KEY_MISSING ([A-F0-9]{64})$/.exec(line)
        if (missing) return step({phase:'create',fileId:missing[1]},active)
        const append = /^DSH_KEY_APPEND ([A-F0-9]{64}) ([A-F0-9]{64})$/.exec(line)
        if (append) return step({phase:'append',fileId:append[1],aclId:append[2]},active)
      }
      if (phase === 'inspect' || phase === 'create') {
        const report = accessReport(line)
        if (report) {
          let pending = true
          return {
            review:report.review,
            cancel() { pending = false },
            confirm(nextSignal) {
              if (!pending) throw new Error('权限确认已失效，请重新连接。')
              pending = false
              nextSignal.throwIfAborted()
              return step(report.plan,nextSignal)
            }
          }
        }
      }
    }
    const receipt = !lines.length ? '缺少完成回执' : lines.length !== 1 ? '回执异常，收到 '+lines.length+' 行非空结果'
      : line === expected ? '已收到完成回执' : repair ? '权限确认记录不匹配' : '公钥检查回执异常'
    throw loginFailure({...result,receipt})
  }
  return step(undefined,signal)
}

// OpenSSH normally falls back to a fresh connection if a socket vanishes.
// Even in the race after a successful check, never make a new TCP connection.
export function reuseArgs(target, socket, operation) {
  const args = [...sshBaseArgs(target), '-S',socket, '-o','ControlMaster=no',
    '-o','BatchMode=yes', '-o','ProxyCommand=/bin/false',
    '-o','PasswordAuthentication=no', '-o','PubkeyAuthentication=no', '-o','KbdInteractiveAuthentication=no']
  return operation ? [...args,'-O',operation,'127.0.0.1'] : [...args,'127.0.0.1',loginCommand]
}

function retainReview(result,close) {
  let consumed=false
  const cancel=()=>{ consumed=true; result.cancel(); return close() }
  const idle=setTimeout(cancel,125000)
  idle.unref()
  return {
    review:result.review,
    cancel() { clearTimeout(idle); return cancel() },
    async confirm(nextSignal) {
      if (consumed) throw new Error('权限确认已失效，请重新连接。')
      consumed=true
      clearTimeout(idle)
      try { return await result.confirm(nextSignal) }
      finally { await close() }
    }
  }
}

export async function loginSession(home, target, password, signal, {key,identityFile,admin=false}, launch=execFile) {
  // A private socket per attempt, never shared by profile, workspace or peer.
  // Short, fixed Unix parent avoids path expansion and AF_UNIX length limits.
  const dir = admin ? null : await mkdtemp(join(process.platform==='win32' ? home : '/tmp', 'dsh-key-'))
  const socket = dir && join(dir,'ctl')
  const control = action => new Promise(resolve => {
    const child = launch('ssh',reuseArgs(target,socket,action),
      {timeout:3500, windowsHide:true, maxBuffer:16384},err=>resolve(!err))
    child.stdin.on('error',()=>{})
    child.stdin.end()
  })
  let closing
  function close() {
    if (!dir) return
    return closing ??= (async()=>{
      // ControlPersist also bounds the idle master if the host dies.
      try { await control('exit') } catch {}
      await remove(socket).catch(()=>{})
      await rmdir(dir).catch(()=>{})
    })()
  }
  let retained = false
  try {
    if (dir) await privatePath(dir,true)
    const result = await withAskpass(home,password,signal,env=>{
      const start = (finish,phase) => {
        const first = phase === 'inspect' || phase === 'admin'
        const args = first ? passwordArgs(target,socket) : reuseArgs(target,socket)
        return launch('ssh',args,{
          env:first ? {...process.env,...env} : {...process.env,LC_ALL:'C'},
          timeout:first ? 60000 : 45000, maxBuffer:65536, windowsHide:true, encoding:'buffer'
        },finish)
      }
      return exchangeLogin(start,plan=>installScript(key,target.name,{admin,plan}),identityFile,signal,admin)
    })
    password = undefined
    signal.throwIfAborted()
    if (!result?.review) return result
    if (!await control('check')) throw errorWithDiagnostic(
      '原 SSH 登录连接已失效，无法等待权限确认，请重新连接。',
      '[阶段] 检查 SSH 连接复用\n[原因] 无法确认原登录连接仍然可用，未发送修复命令。')
    signal.throwIfAborted()
    retained = true
    return retainReview(result,close)
  } catch (err) {
    if (err.diagnostic) err.diagnostic = redactDiagnostic(err.diagnostic,[password])
    throw err
  } finally {
    password = undefined
    if (!retained) await close()
  }
}

export async function windowsLogin(target, password, signal, {key,identityFile,admin=false}, hostKeys) {
  validatePassword(password)
  const {connectWindows}=await import('./windows-login.mjs')
  const session=await connectWindows(target,password,signal,hostKeys)
  password=undefined
  let retained=false
  try {
    const result=await exchangeSteps(session.run,plan=>installScript(key,target.name,{admin,plan}),identityFile,signal,admin)
    signal.throwIfAborted()
    if (!result?.review) return result
    if (!session.alive()) throw new Error('原 SSH 登录连接已失效，请重新连接。')
    retained=true
    return retainReview(result, session.close)
  } finally {
    if (!retained) session.close()
  }
}

export async function setupLogin(home, target, password, signal, { allowAdmin = false } = {}) {
  if (!['linux','darwin','win32'].includes(process.platform)) throw new Error('当前主控端不支持自动配置登录密钥，请使用已有私钥。')
  validatePassword(password)
  const pair = await loginKey(home,target,signal)
  if (process.platform==='win32') return windowsLogin(target,password,signal,{...pair,admin:allowAdmin})
  return loginSession(home,target,password,signal,{...pair,admin:allowAdmin})
}
