import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { errorWithDiagnostic } from './diagnostic.mjs'
import { request, runSSH } from './transport.mjs'
import { partsOf, sha256 } from './wire.mjs'

const version = '24.22.1'
const digests = {
  x64: 'd702daa815eabbff763c7d3808e235cf031cf2ca70211b56847bc72f51e240e5',
  arm64: '8bea91dc437fe01e7d92ef0efc6c9eaf654369aaba9b2d3e9841552ea7b95a00'
}
const files = ['node.exe', 'runner.mjs', 'wire.mjs']
const legacy = 'C:\\DshVM'
const userPath = '%USERPROFILE%\\DshVM\\runtime'
const maxNode = 128 * 1024 * 1024
const compress = promisify(gzip)

export function runnerDirectory(value) {
  if (value == null || value === '') return ''
  if (typeof value === 'string' && value.length <= 180 && /^[a-z]:[\\/]/i.test(value)) {
    const rest = value.slice(3).replaceAll('\\', '/').replace(/\/$/, '')
    try {
      const parts = partsOf(rest)
      if (parts.every(p => p === p.trim() && !/[%$&;!'^]/.test(p)))
        return value[0].toUpperCase() + ':\\' + parts.join('\\')
    } catch { /* show a Windows-specific validation error below */ }
  }
  throw new Error('Windows 运行器目录应为本地绝对路径，例如 D:\\Tools\\DshVM。留空使用自动选择。')
}

// Only pinned official Windows builds can be downloaded. Never execute
// Windows binaries on the host. Recheck the cache before each upload.
export async function runtime(home, arch, signal, download = fetch, report) {
  if (!Object.hasOwn(digests, arch)) throw new Error('自动部署暂不支持该 Windows 架构。')
  const dir = join(home, 'bin')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const cache = join(dir, 'node-v' + version + '-win-' + arch + '.exe')
  try {
    const info = await lstat(cache)
    if (!info.isFile() || info.nlink !== 1 || info.size > maxNode)
      throw new Error('Windows Node.js 缓存文件异常。')
    const data = await readFile(cache, { signal })
    if (sha256(data) !== digests[arch]) throw new Error('Windows Node.js 缓存校验失败，请检查 ' + cache)
    return data
  } catch (err) { if (err.code !== 'ENOENT') throw err }

  const url = 'https://nodejs.org/dist/v' + version + '/win-' + arch + '/node.exe'
  let data
  try {
    report?.('download', { file: 'node.exe', bytes: 0 })
    const response = await download(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(180000)]) })
    if (!response.ok) throw new Error('HTTP ' + response.status)
    const length = Number(response.headers?.get('content-length'))
    const total = !response.headers?.get('content-encoding') && length > 0 && length <= maxNode ? length : undefined
    const chunks = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > maxNode) throw new Error('File too large')
      chunks.push(chunk)
      report?.('download', { file: 'node.exe', bytes: size, total: size <= total ? total : undefined })
    }
    data = Buffer.concat(chunks, size)
  } catch (err) {
    signal.throwIfAborted()
    throw errorWithDiagnostic('下载 Windows Node.js 失败，请检查 Linux 主控端到 nodejs.org 的网络或按文档预置缓存。',
      '[Node.js] ' + url + '\n' + (err.cause?.code || err.message))
  }
  report?.('cache')
  if (sha256(data) !== digests[arch]) throw new Error('Windows Node.js 下载校验失败，已停止部署。')
  const tmp = cache + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(tmp, data, { flag: 'wx', mode: 0o600, signal })
    await rename(tmp, cache)
  } finally { await unlink(tmp).catch(() => {}) }
  return data
}

const ps = 'powershell.exe -NoLogo -NoProfile -NonInteractive '
// Both cmd and PowerShell must pass the command unchanged with binary stdin.
function command(script) {
  const line = ps + '-EncodedCommand ' + Buffer.from(script.replace(/^\s+/gm, ''), 'utf16le').toString('base64')
  if (line.length > 7900) throw new Error('Windows 运行器目录太长。')
  return line
}

function directoryExpr(path) {
  if (path === userPath) return "(Join-Path $env:USERPROFILE 'DshVM\\runtime')"
  const literal = Buffer.from(runnerDirectory(path)).toString('base64')
  return "[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + literal + "'))"
}

const guard = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
function StreamHash($stream) {
  $hash = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-','') }
  finally { $hash.Dispose() }
}
function FileHash($file) {
  $s = [IO.File]::OpenRead($file)
  try { StreamHash $s } finally { $s.Dispose() }
}
function CheckPath([string]$path) {
  while ($path) {
    if (Test-Path -LiteralPath $path) {
      $item = Get-Item -LiteralPath $path -Force
      if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType -eq 'HardLink') { throw 'DSH_LINK' }
    }
    $path = [IO.Path]::GetDirectoryName($path)
  }
}
`

// Read-only. The optional partial is untrusted until both sides check its prefix.
function probeScript(custom, scripts) {
  const hashes = scripts.map(data => "'" + sha256(data) + "'").join(',')
  return `& {
${guard}
try {
  [Console]::WriteLine('DSH_CHECKING')
  [Console]::Out.Flush()
  $arch = $env:PROCESSOR_ARCHITEW6432
  if (!$arch) { $arch = $env:PROCESSOR_ARCHITECTURE }
  switch ($arch) {
    'AMD64' { $cpu = 'x64'; $node = '${digests.x64}' }
    'ARM64' { $cpu = 'arm64'; $node = '${digests.arm64}' }
    default { throw 'DSH_ARCH' }
  }
  $names = @('node.exe','runner.mjs','wire.mjs')
  $expected = @($node,${hashes})
  $dir = ${directoryExpr(custom || userPath)}
  $mode = '${custom ? 'custom' : 'user'}'
  if ($mode -eq 'user' -and !(Test-Path -LiteralPath $dir)) {
    $existing = @($names | Where-Object { Test-Path -LiteralPath (Join-Path 'C:\\DshVM' $_) -PathType Leaf })
    if ($existing.Count -eq 3) { $dir = 'C:\\DshVM'; $mode = 'legacy' }
  }
  CheckPath $dir
  $missing = ''
  for ($i=0; $i -lt 3; $i++) {
    $file = Join-Path $dir $names[$i]
    if (!(Test-Path -LiteralPath $file)) { $missing += '1'; continue }
    CheckPath $file
    $item = Get-Item -LiteralPath $file -Force
    if ($item.PSIsContainer -or $item.Length -gt 128MB) { throw "DSH_CONFLICT $file" }
    if ((FileHash $file) -ne $expected[$i]) {
      if ($i -ne 0) { throw "DSH_CONFLICT $file" }
      $sig = Get-AuthenticodeSignature -LiteralPath $file
      if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch '^CN=OpenJS Foundation,' -or
          $item.VersionInfo.ProductMajorPart -notin @(22,24)) { throw "DSH_CONFLICT $file" }
    }
    $missing += '0'
  }
  $resume = ''
  if ($missing[0] -eq '1') {
    $part = Join-Path $dir ('.dsh-node-' + $node.Substring(0,16) + '.part')
    if (Test-Path -LiteralPath $part) {
      CheckPath $part
      $item = Get-Item -LiteralPath $part -Force
      if ($item.PSIsContainer -or $item.Length -gt 128MB) { throw 'DSH_CONFLICT' }
      $resume = ' ' + $item.Length + ' ' + (FileHash $part)
    }
  }
  Write-Output "DSH_PLAN $cpu $mode $missing$resume"
} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
}

`.replaceAll('\n', '\r\n')
}

// Keep one SSH stream on a healthy connection. The partial is never executed.
// Recheck its length and SHA-256 under an exclusive lock before appending.
function nodeCommand(path, digest, size, offset, prefix) {
  return command(`
${guard}
$dir = ${directoryExpr(path)}
$file = Join-Path $dir 'node.exe'
$part = Join-Path $dir '.dsh-node-${digest.slice(0,16)}.part'
try {
  CheckPath $dir
  [void][IO.Directory]::CreateDirectory($dir)
  CheckPath $part
  $out = [IO.File]::Open($part,'${prefix ? 'Open' : 'CreateNew'}','ReadWrite','None')
  try {
    ${prefix ? `if ($out.Length -ne ${offset} -or (StreamHash $out) -ne '${prefix}') { throw 'DSH_CONFLICT' }` : ''}
    $stream = [IO.Compression.GZipStream]::new([Console]::OpenStandardInput(),[IO.Compression.CompressionMode]::Decompress)
    $buf = [byte[]]::new(65536)
    $next = $out.Position
    try {
      while (($n = $stream.Read($buf,0,$buf.Length)) -gt 0) {
        if ($out.Position + $n -gt ${size}) { throw 'DSH_HASH' }
        $out.Write($buf,0,$n)
        if ($out.Position -ge $next -or $out.Position -eq ${size}) {
          $out.Flush()
          [Console]::WriteLine("DSH_BYTES " + $out.Position)
          [Console]::Out.Flush()
          $next = $out.Position + 256KB
        }
      }
    } finally { $stream.Dispose() }
    if ($out.Length -lt ${size}) { throw 'DSH_INCOMPLETE' }
    $out.Position = 0
    if ((StreamHash $out) -ne '${digest}') { throw 'DSH_HASH' }
  } finally { $out.Dispose() }
  [IO.File]::Move($part,$file)
  Write-Output 'DSH_INSTALLED'
} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
`)
}

// Publish a verified file with a same-directory non-replacing move.
// If a concurrent install wins, accept only the same bytes.
function installCommand(path, name, digest) {
  return command(`
${guard}
$dir = ${directoryExpr(path)}
$file = Join-Path $dir '${name}'
$tmp = Join-Path $dir ('.dsh-' + [guid]::NewGuid() + '.tmp')
$owned = $false
try {
  CheckPath $dir
  [void][IO.Directory]::CreateDirectory($dir)
  CheckPath $dir
  $out = [IO.File]::Open($tmp,'CreateNew','Write','None')
  $owned = $true
  try {
    $stream = [IO.Compression.GZipStream]::new([Console]::OpenStandardInput(),[IO.Compression.CompressionMode]::Decompress)
    try { $stream.CopyTo($out) } finally { $stream.Dispose() }
  } finally { $out.Dispose() }
  if ((FileHash $tmp) -ne '${digest}') { throw 'DSH_HASH' }
  try { [IO.File]::Move($tmp,$file); $owned = $false }
  catch {
    CheckPath $file
    if (!(Test-Path -LiteralPath $file -PathType Leaf) -or
        (FileHash $file) -ne '${digest}') { throw }
  }
  Write-Output 'DSH_INSTALLED'
} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
finally { if ($owned) { [IO.File]::Delete($tmp) } }
`)
}

// Inherit raw SSH handles. A PowerShell pipeline would transcode binary files.
function launch(path) {
  return command(`
$ErrorActionPreference = 'Stop'
$dir = ${directoryExpr(path)}
$start = [Diagnostics.ProcessStartInfo]::new()
$start.UseShellExecute = $false
$start.FileName = Join-Path $dir 'node.exe'
$start.Arguments = '"' + (Join-Path $dir 'runner.mjs') + '"'
$start.WorkingDirectory = $dir
$child = [Diagnostics.Process]::Start($start)
$child.WaitForExit()
exit $child.ExitCode
`)
}

function describeStep(err, label) {
  err.diagnostic = '[阶段] ' + label + (err.diagnostic ? '\n' + err.diagnostic : '')
  if (err.sshInterrupted || err.sshSession) err.message = label + (/\w$/.test(label) ? ' 时，' : '时，') + err.message
  return err
}

// SSH can split a progress line between chunks or combine multiple lines.
// The complete stdout is still validated separately before accepting success.
function observeLines(visit) {
  let pending = ''
  return chunk => {
    const lines = (pending + chunk.toString('utf8')).split('\n')
    pending = lines.pop()
    for (const line of lines) visit(line.replace(/\r$/, ''))
  }
}

async function step(run, t, stage, cmd, input, signal, total, onOutput) {
  const label = stage === 'probe' ? '检查 Windows 运行器' : '上传 ' + stage
  try {
    const result = await run(t, cmd, input, signal, stage === 'probe' ? 60000 : 300000, 65536, onOutput)
    return result.stdout.toString('utf8').trim()
  } catch (err) {
    signal.throwIfAborted()
    if (stage === 'node.exe' && err.received > 0 && err.received <= total)
      err.diagnostic += '\n[进度] Windows 已报告写入 ' + err.received + ' / ' + total + ' 字节（解压后）'
    if (!err.remoteCommand) {
      // Never retry host-key or login challenges. This function only runs
      // the read-only probe and the fixed, verified installation steps.
      if (err.sshInterrupted && err.sshSession) err.recheck = true
      throw describeStep(err, label)
    }
    const detail = err.diagnostic || ''
    const message = detail.includes('DSH_ARCH') ? '自动部署仅支持 Windows x64 和 ARM64。'
      : detail.includes('DSH_LINK') ? '运行器目录含链接或重解析点，已停止自动部署。'
      : detail.includes('DSH_CONFLICT') ? '运行器目录存在不匹配的文件，已保留原文件。请选择其他空目录。'
      : detail.includes('DSH_INCOMPLETE') ? '上传 node.exe 时传输中断，重新连接可继续传输。'
      : detail.includes('DSH_HASH') ? '运行器文件传输校验失败，请检查 SSH 通道后重连。'
      : err.remoteExit === 255 ? label + (stage === 'probe' ? '时，' : ' 时，') + 'Windows 命令返回了 255。'
      : stage === 'probe' ? '无法检查 Windows 运行器目录，请检查 PowerShell 和目录读取权限。'
      : '自动部署 ' + stage + ' 失败，请检查运行器目录写入权限和磁盘空间。'
    const failure = errorWithDiagnostic(message, '[deploy] ' + stage + '\n' + detail)
    failure.remoteCommand = true
    if (stage === 'node.exe' && detail.includes('DSH_INCOMPLETE')) failure.recheck = true
    throw describeStep(failure, label)
  }
}

export function createTransport(home, { run = runSSH, getRuntime = runtime } = {}) {
  async function deploy(target, signal, report) {
    const custom = runnerDirectory(target.runnerDir)
    const scripts = await Promise.all(files.slice(1).map(name => readFile(new URL(name, import.meta.url))))
    const plan = await step(run, target, 'probe', ps + '-Command -', probeScript(custom, scripts), signal, undefined,
      observeLines(line => { if (line === 'DSH_CHECKING') report?.('probe') }))
    const match = /^(?:DSH_CHECKING\r?\n)?DSH_PLAN (x64|arm64) (legacy|user|custom) ([01]{3})(?: ([0-9]{1,9}) ([a-fA-F0-9]{64}))?$/.exec(plan)
    if (!match || (match[2] === 'custom') !== !!custom || (match[2] === 'legacy' && match[3] !== '000')
        || (match[5] && match[3][0] !== '1'))
      throw new Error('Windows 运行器检测结果异常，已停止自动部署。')
    const [, arch, mode, missing, count, hash] = match
    const path = custom || (mode === 'legacy' ? legacy : userPath)
    for (let i = 0; i < files.length; i++) {
      if (missing[i] !== '1') continue
      signal.throwIfAborted()
      if (i === 0) report?.('cache')
      const bytes = i === 0 ? await getRuntime(home, arch, signal, undefined, report) : scripts[i - 1]
      const offset = i === 0 ? Number(count ?? 0) : 0
      const prefix = i === 0 ? hash?.toLowerCase() : undefined
      if (prefix && (offset > bytes.length || sha256(bytes.subarray(0, offset)) !== prefix))
        throw new Error('运行器目录中的 node.exe 续传文件校验失败，原文件已保留。请更换空目录。')
      const file = files[i]
      if (i === 0) report?.('compress', { file, offset, total: bytes.length })
      const payload = await compress(bytes.subarray(offset), { level: 1 })
      signal.throwIfAborted()
      const cmd = i === 0 ? nodeCommand(path, sha256(bytes), bytes.length, offset, prefix)
        : installCommand(path, files[i], sha256(bytes))
      const total = bytes.length
      let written = offset
      const update = () => report?.(written === total ? 'verify' : 'upload', { file, bytes: written, total, offset })
      update()
      const progress = i === 0 ? observeLines(line => {
        const count = Number(/^DSH_BYTES ([0-9]{1,9})$/.exec(line)?.[1])
        if (count > written && count <= total) {
          written = count
          update()
        }
      }) : undefined
      const reply = await step(run, target, file, cmd, payload, signal, total, progress)
      const installed = i === 0 ? /^(?:DSH_BYTES [0-9]{1,9}\r?\n)*DSH_INSTALLED$/.test(reply) : reply === 'DSH_INSTALLED'
      if (!installed) throw new Error('未确认运行器文件写入结果，请重新连接。')
    }
    return { path, installed: missing !== '000' }
  }

  return async (target, meta, data, signal, runner, report) => {
    if (meta.op === 'open') {
      try { runner = await deploy(target, signal, report) }
      catch (first) {
        signal.throwIfAborted()
        if (!first.recheck) throw first
        // One fresh authenticated probe, never a blind replay. This also
        // handles a completed transfer whose acknowledgement was lost.
        report?.('retry')
        try { runner = await deploy(target, signal, report) }
        catch (last) {
          signal.throwIfAborted()
          last.diagnostic = '[首次尝试]\n' + first.diagnostic.slice(0, 1500) + '\n[重新检查]\n' + (last.diagnostic || last.message)
          throw last
        }
      }
    }
    if (!runner) throw new Error('未验证 Windows 运行器，请重新连接。')
    if (meta.op === 'open') report?.('launch')
    try {
      const result = await request(target, meta, data, signal, launch(runner.path), run)
      return { ...result, runner }
    } catch (err) {
      signal.throwIfAborted()
      throw describeStep(err, meta.op === 'open' ? '启动 Windows 运行器' : '执行 vm_' + meta.op)
    }
  }
}
