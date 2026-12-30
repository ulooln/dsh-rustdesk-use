import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, readFile, writeFile, rename, chmod, lstat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { sha256 } from './wire.mjs'
import { rustdeskPeer } from './transport.mjs'
import { managedEnv, rustdeskApp } from './control-platform.mjs'
import { errorWithDiagnostic, redactDiagnostic } from './diagnostic.mjs'

// Preserve the Linux cache. Windows requires a release with native executables.
const assets = {
  linux: {version:'0.2.0', x64:'bb7378807a7dc120ce62ddc8c6363c7f99acf16d98f4b721e3c2d9f1180e66eb',
    arm64:'4549eb26eec98895a140763a8222b7ee2dd6f26af6e68ac5f84f6eef2f221878'},
  darwin: {version:'0.5.0', x64:'dacde969f42f42288b6b4818d39bae08dce543960ae63424614ff26fe2d39af2',
    arm64:'077caf0b0e2c6a0c06e9fd8044e7e4bbfc719193adff85a36d81255a9015f58b'},
  win32: {version:'0.5.0', x64:'288d36b24e4a2ba8659656e38f0bc3f0d911896b8cf22f1872bcb114f622cb05',
    arm64:'6ba29a3aed2319bad32864572962161029af8cd63aef3e3d32f6a1ced65ec8b0'}
}

export function managedAsset(platform,arch) {
  if (!Object.hasOwn(assets,platform) || !['x64','arm64'].includes(arch))
    throw new Error('自动隧道支持 Linux、Windows、macOS 的 x64 和 ARM64 主控端，其他平台请使用手动隧道。')
  const {version,[arch]:digest}=assets[platform]
  const cpu=arch==='x64'?'amd64':'arm64'
  const suffix=platform==='win32' ? 'windows-'+cpu+'.exe' : platform+'-'+cpu
  return {digest,filename:'rdcli-'+version+'-'+suffix,
    url:'https://github.com/4nkitd/rustdesk-cli/releases/download/v'+version+'/rdcli-'+suffix}
}

export async function binary(home, signal, { platform = process.platform, arch = process.arch, download = fetch, report } = {}) {
  const {filename,url,digest}=managedAsset(platform,arch)
  const dir = join(home, 'bin')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, filename)
  let bytes
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.nlink !== 1 || info.size > 16 * 1024 * 1024)
      throw new Error('rdcli 本地文件异常，已拒绝启动。')
    bytes = await readFile(path, { signal })
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
    try {
      report?.('download', { file: 'rdcli', bytes: 0 })
      const resp = await download(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]) })
      if (!resp.ok) throw new Error()
      const length = Number(resp.headers?.get('content-length'))
      const total = !resp.headers?.get('content-encoding') && length > 0 && length <= 16 * 1024 * 1024 ? length : undefined
      const chunks = []
      let size = 0
      for await (const chunk of resp.body) {
        size += chunk.length
        if (size > 16 * 1024 * 1024) throw new Error()
        chunks.push(chunk)
        report?.('download', { file: 'rdcli', bytes: size, total: size <= total ? total : undefined })
      }
      bytes = Buffer.concat(chunks)
    } catch {
      signal.throwIfAborted()
      throw new Error('下载 rdcli 失败。请检查 GitHub 网络访问，或按部署说明离线放置文件。')
    }
    if (sha256(bytes) !== digest) throw new Error('rdcli 下载校验失败，已拒绝启动。')
    const temp = path + '.' + randomUUID()
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o700 })
    await rename(temp, path)
  }
  if (sha256(bytes) !== digest) throw new Error('rdcli 文件与固定版本不符，已拒绝启动。')
  if (platform!=='win32') await chmod(path, 0o700)
  return path
}

async function option(name, signal) {
  try {
    const { stdout } = await promisify(execFile)(rustdeskApp(), ['--option', name],
      { timeout: 5000, maxBuffer: 4096, windowsHide:true, signal })
    return stdout.trim()
  } catch {
    throw new Error('无法读取本机 RustDesk 网络设置，请明确选择官方公共或自建服务器。')
  }
}

export async function serverArgs(t, signal, readOption = option) {
  if (!t.serverMode || t.serverMode === 'default') {
    const server = await readOption('custom-rendezvous-server', signal)
    if (!server) throw new Error('未读到自建 ID 服务器。若使用公共服务，请在主机设置中明确选择「官方公共」。')
    t = { ...t, serverMode: 'custom', server, publicKey: await readOption('key', signal) }
  }
  rustdeskPeer(t)
  if (t.serverMode === 'public') return []
  // Do not forward a public account's login to another rendezvous server.
  return ['--server', t.server.includes(':') ? t.server : t.server + ':21116', '--key', t.publicKey, '--token=']
}

const genericFailure = 'RustDesk 隧道未能连接。请核对 ID、设备密码、服务器、被控端隧道权限及 SSH 设置。'
function failure(line) {
  const text = line.trim()
  if (!text || /^listening on 127\.0\.0\.1:/i.test(text)) return
  // rdcli's listener reports each completed Pipe independently. A client
  // (e.g. ssh-keyscan on Windows) can reset its socket while the port lives.
  if (/^tunnel:\s*(?:local|peer|remote) side:/i.test(text)) return
  if (/address already in use|bind 127\.0\.0\.1/i.test(text)) return '本地端口被占用，请关闭重复隧道或换一个端口。'
  if (/wrong password|invalid password|password is wrong|empty password/i.test(text)) return 'RustDesk 设备密码错误，请重新输入。'
  if (/login required|(?:invalid|expired|missing) token|token (?:is )?(?:required|expired|invalid)|sign in/i.test(text))
    return '服务器要求账户登录，请先在主控端登录 RustDesk。'
  if (/peer .*2FA|2FA code/i.test(text)) return 'RustDesk 设备要求二次验证，请在桌面客户端中建立手动隧道。'
  if (/permission denied|no permission|permission (?:is )?(?:required|disabled)|access denied|not allowed|(?:tunnel(?:ing)?|forwarding) (?:is )?(?:disabled|denied)/i.test(text))
    return '连接被拒绝，请检查被控端 TCP 隧道授权。'
  if (/peer rejected login|no password access/i.test(text)) return 'RustDesk 被控端拒绝登录，请核对访问方式和设备密码。'
  if (/key mismatch|key overuse/i.test(text)) return 'RustDesk 服务器拒绝连接，请核对自选服务器及其公钥配置。'
  if (/offline|(?:peer|id|desktop) (?:does )?not (?:exist|found)/i.test(text)) return '远端未在线或 ID 不存在，请核对主机与服务器。'
  if (/^(?:tunnel|error|fatal)\b|\b(?:failed|failure|refused|timeout|timed out|unable|cannot)\b/i.test(text))
    return genericFailure
}

// rdcli binds before authenticating. Wait for its own exact readiness line, then let
// the real SSH handshake and Windows runner response determine whether to attach.
export async function startManaged(home, t, password, signal, deps = {}) {
  if (typeof password !== 'string' || !password || password.includes('\0') || password.length > 512)
    throw new Error('请填写 RustDesk 设备密码。')
  const options = await serverArgs(t, signal, deps.option)
  const program = await (deps.binary ?? binary)(home, signal, { report: deps.report })
  signal.throwIfAborted()
  deps.report?.('listen')
  const args = [...options, 'tunnel', t.rustdeskId, '-L', t.port + ':127.0.0.1:22']
  let diagnosticSecret = password
  const env = { ...managedEnv(), HOME: homedir(), RDC_CONFIG: join(home, 'rdcli-empty.toml'), RDC_PASSWORD: password }
  let child
  try {
    child = (deps.spawn ?? spawn)(program, args, { env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
  } catch { throw new Error('无法启动已校验的 rdcli，请检查执行权限。') }
  finally { delete env.RDC_PASSWORD; password = undefined }

  return new Promise((resolve, reject) => {
    let ready = false, closed = false, partial = '', problem, transcript = ''
    const lost = new AbortController()
    const timer = setTimeout(() => finish('等待 RustDesk 监听超时。'), 12000)
    const kill = () => { if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL') }
    const cancel = () => finish('连接已取消。')
    function append(line) {
      const value = redactDiagnostic(line, [diagnosticSecret])
      if (!value) return
      transcript = (transcript ? transcript + '\n' : '') + value
      transcript = transcript.slice(-6000)
    }
    function finish(message, detail = '') {
      if (closed) return
      closed = true
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      process.removeListener('exit', kill)
      kill()
      append(partial)
      partial = ''
      append(detail)
      const error = errorWithDiagnostic(message, transcript, [diagnosticSecret])
      diagnosticSecret = undefined
      lost.abort(error)
      if (!ready) reject(error)
    }
    const handle = {
      signal: lost.signal,
      close: cancel,
      // A listening helper alone is not evidence of a tunnel failure.
      error: () => problem || lost.signal.reason?.message,
      diagnostic: () => transcript
    }
    process.once('exit', kill)
    signal.addEventListener('abort', cancel, { once: true })
    child.on('error', error => finish('rdcli 启动失败，请检查系统架构和执行权限。', error?.message))
    child.once('close', (code, signalCode) => finish(problem || '自动隧道已退出，请重新连接。',
      'rdcli exit code=' + (code ?? 'null') + (signalCode ? ' signal=' + signalCode : '')))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', text => {
      if (closed) return
      const lines = (partial + text).split('\n')
      partial = lines.pop().slice(-512)
      for (const line of lines) {
        append(line)
        if (!ready && !closed && line.trim() === 'listening on 127.0.0.1:' + t.port + ', forwarding to 127.0.0.1:22') {
          ready = true
          problem = undefined
          clearTimeout(timer)
          signal.removeEventListener('abort', cancel)
          resolve(handle)
        } else if (line.trim()) {
          const issue = failure(line)
          if (!ready) {
            if (issue) problem = issue
          } else if (issue && issue !== genericFailure && /^tunnel:/i.test(line.trim())) {
            // Only a specific rejection ends the active listener. Retain
            // other diagnostics and let SSH report the operation's outcome.
            return finish(issue)
          }
        }
      }
    })
    if (signal.aborted) cancel()
  })
}
