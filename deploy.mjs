import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { desktopKit, kitVersion } from './desktop-kit.mjs'
import { helperBranch, helperFolder, helperFiles, githubSource } from './desktop-helper.mjs'
import { sendSftp, sftpBlockSize } from './sftp.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { gzip, gzipSync } from 'node:zlib'
import { decodeStderr, errorWithDiagnostic } from './diagnostic.mjs'
import { request, runSSH } from './transport.mjs'
import { identifier, partsOf, sha256 } from './wire.mjs'
import { sandboxFiles } from './sandbox.mjs'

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
const blockSize = 32 * 1024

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

const streamGuard = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
function StreamHash($stream) {
  $hash = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-','') }
  finally { $hash.Dispose() }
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

const guard = streamGuard + `
function FileHash($file) {
  $s = [IO.File]::OpenRead($file)
  try { StreamHash $s } finally { $s.Dispose() }
}
`


// Read-only. The optional partial is untrusted until both sides check its prefix.
function probeScript(custom, scripts, direct) {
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
  $old = ''
  for ($i=0; $i -lt 3; $i++) {
    $file = Join-Path $dir $names[$i]
    if (!(Test-Path -LiteralPath $file)) { $missing += '1'; continue }
    CheckPath $file
    $item = Get-Item -LiteralPath $file -Force
    if ($item.PSIsContainer -or $item.Length -gt 128MB) { throw "DSH_CONFLICT $file" }
    $digest = FileHash $file
    if ($i -eq 1 -and $digest -in @('ffee84e77097643c939d6b9bbe5d4f3e365482e23a99bc39c85071304455271f','85a4f1f65658fc0af9ae2e959d387427138b9173480ce83ce10a663d6c50260d')) {
      $old = ' OLD'
    } elseif ($digest -ne $expected[$i]) {
      if ($i -ne 0) { throw "DSH_CONFLICT $file" }
      $sig = Get-AuthenticodeSignature -LiteralPath $file
      if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch '^CN=OpenJS Foundation,' -or
          $item.VersionInfo.ProductMajorPart -notin @(22,24)) { throw "DSH_CONFLICT $file" }
    }
    $missing += '0'
  }
  $resume = ''
  if ($missing[0] -eq '1' -and ${direct ? '$false' : '$true'}) {
    $base = Join-Path $dir ('.dsh-node-' + $node.Substring(0,16))
    foreach ($suffix in @('','.alt')) {
      $part = $base + $suffix + '.part'
      if ($suffix) { $resume = ' ALT' }
      if (!(Test-Path -LiteralPath $part)) { break }
      CheckPath $part
      $item = Get-Item -LiteralPath $part -Force
      if ($item.PSIsContainer -or $item.Length -gt 128MB) { throw 'DSH_CONFLICT' }
      # Older receivers can hold the primary indefinitely. Never take over
      # their handle or invent an unlimited series of new partial files.
      $s = $null
      for ($attempt=0; ; $attempt++) {
        try { $s = [IO.File]::OpenRead($part); break }
        catch {
          if (($_.Exception.GetBaseException().HResult -band 65535) -notin @(32,33)) { throw }
          if ($suffix) { throw 'DSH_BUSY' }
          if ($attempt -ge 10) { break }
          Start-Sleep -Milliseconds 750
          CheckPath $part
        }
      }
      if (!$s) { continue }
      try {
        if ($s.Length -gt 128MB) { throw 'DSH_CONFLICT' }
        $resume += ' ' + $s.Length + ' ' + (StreamHash $s)
      } finally { $s.Dispose() }
      break
    }
  }
  Write-Output "DSH_PLAN $cpu $mode $missing$resume$old"
} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
}

`.replaceAll('\n', '\r\n')
}

// Direct downloads are opt-in. The URL and expected hash are pinned here,
// never supplied by a host profile, SSH output, redirect or download header.
function downloadScript(path, arch) {
  return `& {
${guard}
$dir = ${directoryExpr(path)}
$file = Join-Path $dir 'node.exe'
$tmp = Join-Path $dir '.dsh-download-${digests[arch].slice(0,16)}.part'
$hash = '${digests[arch]}'
function ProgressLine($line) {
  [Console]::WriteLine($line)
  [Console]::Out.Flush()
}
function FetchRange($out) {
  $start = $out.Length
  $req = [Net.HttpWebRequest]::Create('https://nodejs.org/dist/v${version}/win-${arch}/node.exe')
  $req.AllowAutoRedirect = $false
  $req.Timeout = 20000
  $req.ReadWriteTimeout = 30000
  if ($start) { $req.AddRange([long]$start) }
  try { $res = $req.GetResponse() }
  catch [Net.WebException] {
    $status = [int]$_.Exception.Response.StatusCode
    if ($status -eq 416) { throw 'DSH_RANGE' }
    if ($status -in @(408,429,500,502,503,504) -or
        $_.Exception.Status -in @('Timeout','ConnectionClosed','ReceiveFailure','ConnectFailure')) {
      throw ('DSH_NETWORK ' + $_.Exception.Message)
    }
    throw
  }
  try {
    $length = $res.ContentLength
    $total = $length
    if ([int]$res.StatusCode -eq 206 -and $start) {
      if ($res.Headers['Content-Range'] -notmatch '^bytes ([0-9]{1,9})-([0-9]{1,9})/([0-9]{1,9})$') { throw 'DSH_RANGE' }
      $total = [long]$Matches[3]
      if ([long]$Matches[1] -ne $start -or [long]$Matches[2] -ne $total-1 -or
          $total -le $start -or ($length -ge 0 -and $length -ne $total-$start)) { throw 'DSH_RANGE' }
      $out.Position = $start
    } elseif ([int]$res.StatusCode -eq 200) {
      # A proxy may ignore Range. Compare the existing prefix before appending.
      if ($length -ge 0 -and $length -lt $start) { throw 'DSH_RANGE' }
      $out.Position = 0
      if ($start) { ProgressLine 'DSH_FULL' }
    } else { throw 'DSH_HTTP' }
    if ($total -gt 128MB -or $total -eq 0) { throw 'DSH_HTTP' }
    ProgressLine "DSH_TOTAL $total"
    $source = $res.GetResponseStream()
    $buf = [byte[]]::new(65536)
    $old = [byte[]]::new($buf.Length)
    $next = $start
    while ($true) {
      $size = $buf.Length
      if ($out.Position -lt $start) { $size = [Math]::Min([long]$size,$start-$out.Position) }
      try { $n = $source.Read($buf,0,$size) }
      catch {
        ProgressLine ("DSH_BYTES " + $out.Length)
        throw ('DSH_READ ' + $_.Exception.GetBaseException().Message)
      }
      if (!$n) { break }
      if ($out.Position -lt $start) {
        if ($out.Read($old,0,$n) -ne $n -or
            [Convert]::ToBase64String($old,0,$n) -cne [Convert]::ToBase64String($buf,0,$n)) { throw 'DSH_HASH' }
        continue
      }
      if ($out.Position + $n -gt 128MB -or ($total -gt 0 -and $out.Position + $n -gt $total)) { throw 'DSH_HTTP' }
      $out.Write($buf,0,$n)
      if ($out.Position -ge $next) {
        ProgressLine ("DSH_BYTES " + $out.Position)
        $next = $out.Position + 256KB
      }
    }
    ProgressLine ("DSH_BYTES " + $out.Length)
    if ($out.Position -lt $start -or ($total -gt 0 -and $out.Position -lt $total)) { throw 'DSH_INCOMPLETE' }
  } finally { $res.Dispose() }
}
try {
  CheckPath $dir
  [void][IO.Directory]::CreateDirectory($dir)
  CheckPath $tmp
  try { $out = [IO.File]::Open($tmp,'OpenOrCreate','ReadWrite','None') }
  catch {
    if (($_.Exception.GetBaseException().HResult -band 65535) -in @(32,33)) { throw 'DSH_DOWNLOAD_BUSY' }
    throw
  }
  try {
    if ($out.Length -gt 128MB) { throw 'DSH_CONFLICT' }
    if ($out.Length) { ProgressLine ("DSH_RESUME " + $out.Length) }
    if ($out.Length -and (StreamHash $out) -eq $hash) {
      ProgressLine ("DSH_TOTAL " + $out.Length)
      ProgressLine ("DSH_BYTES " + $out.Length)
      ProgressLine 'DSH_VERIFY'
    } else {
      FetchRange $out
      ProgressLine 'DSH_VERIFY'
      $out.Position = 0
      if ((StreamHash $out) -ne $hash) { throw 'DSH_HASH' }
    }
  } finally { $out.Dispose() }
  [IO.File]::Move($tmp,$file)
  Write-Output 'DSH_INSTALLED'
} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
}

`.replaceAll('\n', '\r\n')
}

const downloadRetries = 3
async function downloadOnWindows(run, target, path, arch, signal, report) {
  const file = 'node.exe'
  let bytes = 0, total
  for (let attempt = 0; ; attempt++) {
    let offset = 0, full = false
    const update = () => report?.('windowsDownload', { file, bytes, total, offset, attempt, full })
    update()
    if (attempt) await delay(1000 * 2 ** (attempt - 1), undefined, { signal })
    const observe = observeLines(line => {
      if (line === 'DSH_VERIFY') return report?.('verify', { file, bytes, total })
      if (line === 'DSH_FULL') { full = true; return update() }
      const marker = /^DSH_(RESUME|TOTAL|BYTES) (-1|[0-9]{1,9})$/.exec(line)
      if (!marker) return
      const value = Number(marker[2])
      if (value > maxNode) return
      if (marker[1] === 'RESUME' && value > 0) bytes = offset = value
      else if (marker[1] === 'TOTAL') total = value > 0 ? value : undefined
      else if (marker[1] === 'BYTES' && value > bytes && value <= (total ?? maxNode)) bytes = value
      else return
      update()
    })
    try {
      const reply = await step(run, target, 'windowsDownload', ps + '-Command -',
        downloadScript(path, arch), signal, undefined, observe)
      if (!/^(?:DSH_RESUME \d{1,9}\r?\n(?:DSH_FULL\r?\n)?)?DSH_TOTAL (?:-1|\d{1,9})\r?\n(?:DSH_BYTES \d{1,9}\r?\n)+DSH_VERIFY\r?\nDSH_INSTALLED$/.test(reply)
          || !bytes || (total && bytes !== total))
        throw new Error('Windows 直接下载未返回完整校验结果，请重新连接。')
      return
    } catch (err) {
      signal.throwIfAborted()
      if (err.retryDownload && attempt < downloadRetries) continue
      if (err.diagnostic) err.diagnostic += '\n[进度] Windows 已下载 ' + bytes +
        (total ? ' / ' + total : '') + ' 字节，已自动重试 ' + attempt + ' 次'
      throw err
    }
  }
}

// Keep one SSH stream on a healthy connection. The partial is never executed.
// Check the prefix under an exclusive lock. Close the handle before waiting
// for each new frame, then check the length again before appending.
function nodeCommand(path, digest, size, offset, prefix, alternate) {
  return command(`
${streamGuard}
$dir = ${directoryExpr(path)}
$file = Join-Path $dir 'node.exe'
$part = Join-Path $dir '.dsh-node-${digest.slice(0,16)}${alternate ? '.alt' : ''}.part'
try {
  CheckPath $dir
  [void][IO.Directory]::CreateDirectory($dir)
  $pos=[long]${offset}
  $size=[long]${size}
  function OpenPart {
    CheckPath $part
    $f=[IO.File]::Open($part,'Open','ReadWrite','None')
    if ($f.Length -ne $pos) { $f.Dispose(); throw 'DSH_CONFLICT' }
    $f
  }
  ${prefix ? `$f=OpenPart
  try { if ((StreamHash $f) -ne '${prefix}') { throw 'DSH_CONFLICT' } }
  finally { $f.Dispose() }` : `CheckPath $part
  [IO.File]::Open($part,'CreateNew').Dispose()`}
  $r=[IO.BinaryReader]::new([Console]::OpenStandardInput())
  [Console]::WriteLine('DSH_READY')
  [Console]::Out.Flush()
  while ($pos -lt $size) {
    try { $n=$r.ReadInt32() } catch { throw 'DSH_INCOMPLETE' }
    if ($n -lt 1 -or $n -gt 65536) { throw 'DSH_HASH' }
    $b=$r.ReadBytes($n)
    if ($b.Length -ne $n) { throw 'DSH_INCOMPLETE' }
    $z=[IO.Compression.GZipStream]::new([IO.MemoryStream]::new($b),[IO.Compression.CompressionMode]::Decompress)
    $m=[IO.MemoryStream]::new()
    try {
      $z.CopyTo($m)
      if ($m.Length -ne [Math]::Min([long]${blockSize},$size-$pos)) { throw 'DSH_HASH' }
      $f=OpenPart
      try {
        $f.Position=$pos
        $m.WriteTo($f)
        $pos=$f.Position
      } finally { $f.Dispose() }
    } finally { $z.Dispose(); $m.Dispose() }
    [Console]::WriteLine("DSH_BYTES $pos")
    [Console]::Out.Flush()
  }
  $f=OpenPart
  try { if ((StreamHash $f) -ne '${digest}') { throw 'DSH_HASH' } }
  finally { $f.Dispose() }
  [IO.File]::Move($part,$file)
  Write-Output 'DSH_INSTALLED'
} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
`)
}

// Use a fixed diagnostic vocabulary. Raw PowerShell messages can contain
// Windows paths and SSH stderr can contain usernames and command text.
const kitCatch = `
  $cause = $_.Exception.GetBaseException()
  $reason = [string]$cause.Message
  if ($reason -notmatch '^(KIT_CONFLICT|KIT_DIRECTORY|DSH_LINK|DSH_HASH|DSH_CONFLICT|DSH_INCOMPLETE)$') { $reason = 'IO' }
  [Console]::Error.WriteLine(('DSH_KIT_ERROR {0} {1} 0x{2:X8} {3}' -f $phase,$reason,$cause.HResult,$_.InvocationInfo.ScriptLineNumber))
  exit 1
`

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

// This hint belongs to the SSH user only. Do not enumerate profiles, follow
// redirected locations or send paths from the desktop user's settings.
const kitLocalVersion = `
function ReadLocalKit {
  try {
    $local = Join-Path $env:USERPROFILE 'AppData\\Local'
    if ($local -ne $env:LOCALAPPDATA) { return }
    $app = Join-Path $local 'DshDesktop'
    $pkg = Join-Path $app 'package.json'
    $entry = Join-Path $app 'desktop-helper.mjs'
    CheckPath $pkg
    if (!(Test-Path -LiteralPath $pkg -PathType Leaf) -or (Get-Item -LiteralPath $pkg -Force).Length -gt 4096) { return }
    CheckPath $entry
    if (!(Test-Path -LiteralPath $entry -PathType Leaf)) { return }
    $info = [IO.File]::ReadAllText($pkg) | ConvertFrom-Json
    if ($info.name -ne 'dsh-rustdesk-use' -or $info.version -notmatch '^\\d{1,6}\\.\\d{1,6}\\.\\d{1,6}(-beta\\.\\d{1,6})?$') { return }
    $record = Join-Path $app 'update-source.txt'
    $mode = 'manual'
    CheckPath $record
    if (Test-Path -LiteralPath $record -PathType Leaf) {
      if ((Get-Item -LiteralPath $record -Force).Length -gt 4096) { return }
      $saved = [IO.File]::ReadAllText($record).Trim()
      if ($saved) { $mode = if ($saved -eq $dir) { 'same' } else { 'other' } }
    }
    Write-Output ('DSH_KIT_LOCAL ' + $info.version + ' ' + $mode)
  } catch { return }
}
ReadLocalKit
`

const kitStages = {
  build:'生成助手安装包', probe:'检查运行器目录', upload:'SFTP 上传助手 ZIP', https:'Windows HTTPS 下载助手',
  checksum:'校验 ZIP 摘要', publish:'保存助手 ZIP', extract:'解压助手 ZIP',
  verify:'校验助手文件', ready:'核对安装入口'
}

function kitIssue(error, phase, timeout) {
  const detail = error.diagnostic || ''
  const marker = /DSH_KIT_ERROR (probe|upload|checksum|publish|extract|verify|ready) (KIT_CONFLICT|KIT_DIRECTORY|DSH_LINK|DSH_HASH|DSH_CONFLICT|DSH_INCOMPLETE|IO) (0x[\da-f]{8}) (\d{1,6})/i.exec(detail || error.message)
  const exit = /\[SSH\] exit code=(-?\d{1,4}|SIGTERM)\b/.exec(detail)?.[1]
  const code = marker?.[2] || /\b(KIT_CONFLICT|KIT_DIRECTORY|DSH_LINK|DSH_HASH|DSH_CONFLICT|DSH_INCOMPLETE)\b/.exec(detail)?.[1]
  const hr = marker?.[3].toLowerCase()
  const facts = []
  if (marker) {
    phase = marker[1].toLowerCase()
    facts.push('[Windows] ' + code + ' · ' + hr + ' · 脚本第 ' + marker[4] + ' 行')
  }
  if (exit) facts.push('[SSH] exit code=' + exit)
  let reason, retry = false
  if (timeout) reason = '本次准备已超时。请重新检查已传输的文件。'
  else if (phase === 'build') {
    reason = '无法生成安装包，请核对 dsh 插件文件是否完整、可读。'
    if (error.kitFile) facts.push('[组件] ' + error.kitFile)
    if (['ENOENT','EACCES','EPERM','EISDIR'].includes(error.code)) facts.push('[本机] ' + error.code)
  } else if (code === 'DSH_LINK') reason = '目录含链接或重解析点，请改用普通本地目录。'
  else if (error.online) {
    facts.push('[HTTPS] ' + error.online)
    reason = /MANIFEST|VERSION|INDEX|SIZE/.test(error.online) ? '下载的文件与插件版本或摘要不符，未安装。'
      : /PATH|CONFLICT|IO/.test(error.online) ? '助手目录或文件冲突，请核对运行器目录和写入权限。'
      : 'Windows 下载未完成，请检查 raw.githubusercontent.com 的网络连接。'
  } else if (code === 'DSH_CONFLICT' || error.kitConflict) {
    reason = '助手 ZIP 续传文件长度或摘要不符，已保留原文件。请核对运行器目录中的 .zip.part 文件。'
  } else if (code === 'KIT_DIRECTORY') reason = '未找到运行器目录，请重新连接 SSH。'
  else if (code === 'KIT_CONFLICT') reason = '文件与配套版本校验值不符，已保留原文件。请检查目录或改用新目录。'
  else if (code === 'DSH_HASH') reason = '上传内容与 ZIP 校验值不符，已停止写入。请检查传输后重试。'
  else if (error.loginMethods || error.unknownKey || /Permission denied \(|Host key verification failed/i.test(detail))
    reason = 'SSH 身份或主机密钥验证失败，请核对后重新连接。'
  else if (hr === '0x80070005' || /拒绝访问|access (?:is )?denied|EACCES/i.test(detail))
    reason = 'Windows 拒绝访问，请核对 SSH 账户对运行器目录的读写权限。'
  else if (hr === '0x80070070' || hr === '0x80070027') reason = 'Windows 磁盘空间不足。'
  else if (hr === '0x80070002' || hr === '0x80070003') reason = 'Windows 找不到所需文件或目录，请核对安装包是否完整。'
  else if (hr === '0x80070020' || hr === '0x80070021') {
    reason = 'Windows 文件暂被占用，请稍后重试。'
    retry = true
  } else if (error.sshInterrupted || exit === 'SIGTERM') {
    reason = 'SSH 中断或等待响应超时，未能确认远端结果。'
    retry = error.sshSession || exit === 'SIGTERM' || /connection (?:reset|timed out|refused)|broken pipe/i.test(detail)
  } else if (error.kitReceipt) {
    reason = '未收到有效的 Windows 完成回执。'
    retry = true
  } else if (error.message === 'Windows 运行器目录太长。') reason = 'Windows 命令过长，请改用较短的运行器目录。'
  else if (phase === 'ready') reason = '安装入口不符合预期，请检查运行器路径及长度。'
  else if (phase === 'extract') reason = 'Windows 解压失败，请检查目录写入权限和磁盘空间。'
  else reason = 'Windows 未能完成操作，请检查 PowerShell 和运行器目录权限。'
  return {phase,reason,facts,retry}
}

function kitReceipt(stderr) {
  return Object.assign(new Error('Invalid helper response'),
    {kitReceipt:true,diagnostic:stderr ? decodeStderr(stderr) : ''})
}

// Run a fixed plugin module over the existing SSH channel. File management
// also checks that the Windows login token matches the connected account.
function moduleCommand(runner,checkToken=false) {
  return command(`
${streamGuard}
${checkToken ? tokenGuard(runner.tokenStamp) : ''}
$dir = ${literalDirectory(runner.path)}
$node = Join-Path $dir 'node.exe'
CheckPath $node
$start = [Diagnostics.ProcessStartInfo]::new()
$start.UseShellExecute = $false
$start.FileName = $node
$start.Arguments = '--input-type=module -'
$start.WorkingDirectory = $dir
$child = [Diagnostics.Process]::Start($start)
$child.WaitForExit()
exit $child.ExitCode
`)
}

export function archiveCommand(runner) {
  if(!runner?.tokenStamp)throw new Error('请重新连接以核验 Windows 运行器和 SSH 账户。')
  return moduleCommand(runner,true)
}

async function fetchOnWindows(run,target,runner,kit,signal,report,note) {
  const pin=JSON.parse(await readFile(new URL('./windows-update.json',import.meta.url),'utf8'))
  const failed=online=>Object.assign(new Error('Windows HTTPS'),{online})
  if(pin.version!==kit.version||pin.manifestHash!==kit.manifestHash||!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(pin.commit))
    throw failed('INDEX')
  const cmd=moduleCommand(runner)
  const source=`${helperBranch}
${helperFolder}
${helperFiles}
${githubSource}
try {
  await githubSource(${JSON.stringify({version:kit.version,commit:pin.commit,manifestHash:kit.manifestHash})},
    process.cwd(),AbortSignal.timeout(50000),(count,size)=>console.log('DSH_FETCH',count,size),fetch,${JSON.stringify(kit.version)})
  console.log('DSH_FETCH_OK')
} catch(e) {
  console.log('DSH_FETCH_FAILED',/^(INDEX|HTTP|MANIFEST|VERSION|SIZE|PATH|CONFLICT)$/.test(e.message)
    ? e.message : ['EACCES','EPERM','ENOSPC','EEXIST'].includes(e.code)?'IO':e.name==='TimeoutError'?'TIMEOUT':'NETWORK')
}
`
  note('[HTTPS] raw.githubusercontent.com · '+pin.commit.slice(0,12)+' · 等待 Windows 下载并核对清单。')
  const observe=observeLines(line=>{
    const m=/^DSH_FETCH (\d{1,2}) (\d{1,8})$/.exec(line)
    if(!m)return
    note('[HTTPS] 已下载 '+m[1]+' 个文件，共 '+m[2]+' 字节。')
    report?.('helperDownload',{files:+m[1],bytes:+m[2]})
  })
  const {stdout,stderr}=await run(target,cmd,source,signal,62000,65536,observe)
  const last=stdout.toString().trim().split(/\r?\n/).at(-1)
  const error=/^DSH_FETCH_FAILED (INDEX|HTTP|MANIFEST|VERSION|SIZE|PATH|CONFLICT|IO|TIMEOUT|NETWORK)$/.exec(last)
  if(error)throw failed(error[1])
  if(last!=='DSH_FETCH_OK')throw kitReceipt(stderr)
  note('[HTTPS] Windows 已确认文件与配套清单一致。')
}

// Prepare only the matching helper distribution under the already verified
// runner directory. Nothing here runs the installer or changes Windows ACLs.
export async function prepareDesktopKit(target, runner, signal, report, run = runSSH, upload = sendSftp) {
  const started = performance.now()
  const log = ['[目标版本] ' + kitVersion]
  const note = text => log.push('[' + ((performance.now()-started)/1000).toFixed(1) + ' 秒] ' + text)
  let phase = 'build', kit, leaf, archive, sshInstall
  function localVersion(line) {
    const hint = /^DSH_KIT_LOCAL (\d{1,6}\.\d{1,6}\.\d{1,6}(?:-beta\.\d{1,6})?) (same|manual|other)$/.exec(line)
    if (!hint) return false
    sshInstall = {version:hint[1],source:hint[2]}
    return true
  }
  function begin(next, progress, fields) {
    phase = next
    note('[阶段] ' + kitStages[next])
    report?.(progress,fields)
  }
  const validDir = dir => win32.normalize(dir) === dir && !/[\x00-\x1f"<>|&%`$!^]/.test(dir) &&
    (runner.path === userPath ? /^[a-z]:\\.+\\DshVM\\runtime$/i.test(dir) : win32.relative(runner.path,dir)==='')
  const inspect = async () => {
    signal.throwIfAborted()
    const source = `& {
${guard}
$phase = 'probe'
try {
  $dir = ${directoryExpr(runner.path)}
  ${phase === 'probe' ? kitLocalVersion : ''}
  CheckPath $dir
  if (!(Test-Path -LiteralPath $dir -PathType Container)) { throw 'KIT_DIRECTORY' }
  $zip = Join-Path $dir '${archive}'
  $cache = Join-Path $dir '${leaf}'
  CheckPath $cache
  function VerifyKit($folder) {
    $file = Join-Path $folder 'desktop-manifest.json'
    CheckPath $file
    if ((FileHash $file) -ne '${kit.manifestHash}') { throw 'KIT_CONFLICT' }
    $manifest = [IO.File]::ReadAllText($file) | ConvertFrom-Json
    $props = @($manifest.hashes.PSObject.Properties)
    if ($manifest.version -ne '${kit.version}' -or @(Get-ChildItem -LiteralPath $folder -Force).Count -ne ($props.Count + 1)) { throw 'KIT_CONFLICT' }
    foreach ($prop in $props) {
      $file = Join-Path $folder $prop.Name
      CheckPath $file
      if ((FileHash $file) -ne $prop.Value) { throw 'KIT_CONFLICT' }
    }
  }
  if (!(Test-Path -LiteralPath $cache)) {
    CheckPath $zip
    if (!(Test-Path -LiteralPath $zip)) {
      $part = $zip + '.part'
      CheckPath $part
      $base = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($dir))
      if (!(Test-Path -LiteralPath $part)) { Write-Output "DSH_KIT_MISSING $base"; return }
      $item = Get-Item -LiteralPath $part -Force
      if ($item.PSIsContainer -or $item.Length -gt ${kit.bytes.length}) { throw 'DSH_CONFLICT' }
      $stream = [IO.File]::OpenRead($part)
      try {
        $size = $stream.Length
        $prefix = StreamHash $stream
      } finally { $stream.Dispose() }
      if ($size -lt ${kit.bytes.length}) { Write-Output "DSH_KIT_PART $size $prefix $base"; return }
      if ($size -ne ${kit.bytes.length} -or $prefix -ne '${kit.sha256}') { throw 'DSH_CONFLICT' }
      $phase = 'publish'
      [IO.File]::Move($part,$zip)
    }
    $tmp = Join-Path $dir ('desktop-part-' + [guid]::NewGuid().ToString('N'))
    $phase = 'checksum'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $stream = [IO.File]::Open($zip,'Open','Read','Read')
    try {
      if ((StreamHash $stream) -ne '${kit.sha256}') { throw 'KIT_CONFLICT' }
      $phase = 'extract'
      [IO.Compression.ZipFile]::ExtractToDirectory($zip,$tmp)
      $phase = 'verify'
      VerifyKit $tmp
      $phase = 'publish'
      try { [IO.Directory]::Move($tmp,$cache) }
      catch { if (!(Test-Path -LiteralPath $cache -PathType Container)) { throw } }
    } finally { $stream.Dispose() }
  }
  $phase = 'verify'
  CheckPath $cache
  VerifyKit $cache
  $phase = 'ready'
  $entry = Join-Path $cache 'Install-Desktop.cmd'
  Write-Output ('DSH_KIT_READY ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($entry)))
} catch { ${kitCatch} }
}

`.replaceAll('\n','\r\n')
    const {stdout,stderr} = await run(target,ps+'-Command -',source,signal,40000,65536,observeLines(localVersion))
    const lines = stdout.toString().trim().split(/\r?\n/)
    if (localVersion(lines[0])) lines.shift()
    const response = lines.join('\n')
    const part = /^DSH_KIT_(?:MISSING|PART (\d{1,9}) ([0-9a-fA-F]{64})) ([a-zA-Z0-9+/]+=*)$/.exec(response)
    if (part) {
      const dir=Buffer.from(part[3],'base64').toString('utf8')
      if (!validDir(dir) || win32.join(dir,leaf,'Install-Desktop.cmd').length>255)
        throw new Error('Invalid helper path')
      const offset=Number(part[1]??0), prefix=part[2]?.toLowerCase()
      if(prefix) {
        note('[复核] 找到续传文件 ' + offset + ' / ' + kit.bytes.length + ' 字节。')
        if (offset >= kit.bytes.length || sha256(kit.bytes.subarray(0,offset)) !== prefix)
          throw Object.assign(new Error('Invalid ZIP prefix'), {kitConflict:true})
      }
      return {offset,prefix,dir}
    }
    const match = /^DSH_KIT_READY ([a-zA-Z0-9+/]+=*)$/.exec(response)
    if (!match) throw kitReceipt(stderr)
    phase = 'ready'
    const path = Buffer.from(match[1],'base64').toString('utf8')
    const parent = win32.dirname(win32.dirname(path))
    if (path.length>255 || /[\x00-\x1f"<>|&%`$!^]/.test(path) || win32.normalize(path)!==path ||
        !validDir(parent) ||
        path !== win32.join(parent,leaf,'Install-Desktop.cmd')) throw new Error('Invalid helper path')
    return {path}
  }

  let usedSftp=false,usedHttps=false
  for (let attempt = 1; ; attempt++) {
    try {
      signal.throwIfAborted()
      if (!kit) {
        begin('build','helperBuild')
        kit = await desktopKit()
        leaf = helperFolder(kit.version,kit.manifestHash)
        archive = leaf + '.zip'
        note('ZIP ' + kit.bytes.length + ' 字节 · SHA-256 ' + kit.sha256)
        note('[续传文件] ' + archive + '.part')
      }
      begin('probe','helperProbe')
      let plan = await inspect()
      let path = plan.path
      if (!path && !usedSftp) {
        signal.throwIfAborted()
        const {offset,prefix,dir}=plan
        const total=kit.bytes.length
        const blocks=Math.ceil((total-offset)/sftpBlockSize)
        note(prefix ? '[续传] 前 '+offset+' 字节 SHA-256 一致。' : '未找到配套文件。')
        const progress=bytes=>({file:archive,bytes,total,offset,blocks,block:Math.ceil((bytes-offset)/sftpBlockSize)})
        begin('upload','helperTransfer',progress(offset))
        usedSftp=true
        let confirmed=offset
        try {
          await upload(target,win32.join(dir,archive+'.part'),kit.bytes,offset,!!prefix,signal,bytes=>{
            confirmed=bytes
            const state=progress(bytes)
            report?.('helperTransfer',state)
            note('[SFTP] 第 '+state.block+'/'+blocks+' 块，Windows 已确认 '+bytes+' / '+total+' 字节。')
          })
          begin('checksum','helperChecksum',progress(total))
        } catch(err) {
          signal.throwIfAborted()
          if(err.loginMethods||err.unknownKey)throw err
          note('[SFTP] '+(err.sftpReason||'传输失败')+'，已确认 '+confirmed+' / '+total+' 字节。复查后决定是否切换。')
          begin('probe','helperProbe')
        }
        plan=await inspect()
        path=plan.path
      }
      if (!path && !usedHttps) {
        signal.throwIfAborted()
        note('[自动切换] SFTP 未完成，保留断点，改由 Windows 直接下载。')
        begin('https','helperDownload')
        usedHttps=true
        await fetchOnWindows(run,target,runner,kit,signal,report,note)
        begin('verify','helperVerify')
        path=(await inspect()).path
      }
      if (!path) throw kitReceipt()
      signal.throwIfAborted()
      note('助手文件和安装入口校验通过。')
      return {state:'ready',path,version:kit.version,reused:!usedSftp&&!usedHttps,sshInstall,diagnostic:log.join('\n')}
    } catch (err) {
      if (signal.aborted && signal.reason?.name !== 'TimeoutError') signal.throwIfAborted()
      const issue = kitIssue(err,phase,signal.aborted)
      const stage = kitStages[issue.phase]
      note('[失败阶段] ' + stage)
      log.push(...issue.facts,'[原因] ' + issue.reason)
      // The previous command may have completed. Always re-probe before
      // considering another upload. Never retry a key, permission or hash error.
      if (attempt === 1 && issue.retry && !signal.aborted) {
        note('[自动重试] 复查远端文件，校验后只补传缺失内容。')
        report?.('helperRetry')
        try {
          await delay(750,undefined,{signal})
          continue
        } catch (stop) {
          if (!signal.aborted) throw stop
          if (signal.reason?.name !== 'TimeoutError') signal.throwIfAborted()
          issue.reason = '等待复查时已超时，请重新检查助手。'
          note(issue.reason)
        }
      }
      err.kitFailure = {state:'error',stage,sshInstall,message:stage + '失败。' + issue.reason,
        diagnostic:log.join('\n')}
      throw err
    }
  }
}

// Only the fixed program and the validated project identifier appear in
// this script. PowerShell source for the task stays in the binary SSH frame.
function aclChecks(files, probe) {
  return `
function CheckComponent($name,$digest) {
  $f = Join-Path $dir $name
  CheckPath $f
  if (!(Test-Path -LiteralPath $f -PathType Leaf)) { ${probe ? "Write-Output '1'" : "throw 'DSH_MISSING'"} }
  elseif ((FileHash $f) -ne $digest) { throw 'DSH_CONFLICT' }
  ${probe ? "else { Write-Output '0' }" : ''}
}
${files.map(({file,digest}) => "CheckComponent '" + file + "' '" + digest + "'").join('\n')}
`
}

// SSH invocations may have different tokens. Compare the user SID, session, mandatory
// label and effective Administrators membership in the very process launching
// Node. Nothing here changes the token or requests elevation.
function tokenGuard(stamp) {
  if (stamp && !/^S-1-[0-9-]{1,160} \d{1,10} \d{1,5} [01]$/.test(stamp)) throw new Error('SSH 令牌记录无效。')
  return String.raw`
try {
$i=[Security.Principal.WindowsIdentity]::GetCurrent()
$a=[int][Security.Principal.WindowsPrincipal]::new($i).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$g=& "$env:SystemRoot\System32\whoami.exe" /groups /fo csv /nh
if($LASTEXITCODE -or !(($g -join ' ') -match '"S-1-16-(\d{1,5})"')){throw}
$t="$($i.User.Value) $([Diagnostics.Process]::GetCurrentProcess().SessionId) $($Matches[1]) $a"
${stamp ? "if($t -cne '"+stamp+"'){throw}" : '[Console]::WriteLine("DSH_TOKEN $t")'}
} catch {[Console]::WriteLine('DSH_TOKEN_CHANGED');exit 0}
`
}

function literalDirectory(path) {
  // This command already travels as UTF-16. A literal here-string keeps
  // long non-ASCII directories inside cmd's limit. Reject every line break.
  if (/[\r\n\u0085\u2028\u2029]/.test(path)) throw new Error('Windows 运行器目录无效。')
  return path === userPath ? directoryExpr(path) : "@'\n" + runnerDirectory(path) + "\n'@"
}

function sandboxLaunch(path, files, project, stamp) {
  const dir = literalDirectory(path)
  return command(`
${guard}
$dir = ${dir}
${tokenGuard(stamp)}
${aclChecks(files, false)}
$root = Join-Path $env:USERPROFILE 'DshVM\\work\\${identifier(project)}'
CheckPath $root
if ($dir.StartsWith($root+'\\',[StringComparison]::OrdinalIgnoreCase) -or $dir -eq $root) { throw 'DSH_OVERLAP' }
$node = Join-Path $dir 'node.exe'
$runner = Join-Path $dir '${files[2].file}'
$acl = Join-Path $dir '${files[0].file}'
$start = [Diagnostics.ProcessStartInfo]::new()
$start.UseShellExecute = $false
$start.FileName = $node
$start.Arguments = '"' + $runner + '" "' + $acl + '"'
$start.WorkingDirectory = $dir
$child = [Diagnostics.Process]::Start($start)
$child.WaitForExit()
exit $child.ExitCode
`)
}

async function installSandbox(run, target, path, files, signal, check) {
  const cmd = command(`
${guard}
$dir = ${directoryExpr(path)}
${aclChecks(files, true)}
`)
  const reply = await step(run, target, 'probe', cmd, undefined, signal)
  if (!/^[01]\r?\n[01]\r?\n[01]$/.test(reply)) throw new Error('沙箱组件检查响应无效。')
  const missing = reply.split(/\r?\n/)
  for (const [i, {file, digest, load}] of files.entries()) {
    if (missing[i] !== '1') continue
    const data = await load()
    const payload = await compress(data)
    await check()
    const result = await step(run, target, file, installCommand(path, file, digest), payload, signal, data.length)
    if (result !== 'DSH_INSTALLED') throw new Error('无法确认沙箱组件安装结果。')
  }
}

// Inherit raw SSH handles. A PowerShell pipeline would transcode binary files.
function launch(path, stamp) {
  return command(`
$ErrorActionPreference = 'Stop'
${tokenGuard(stamp)}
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
  const label = stage === 'probe' ? '检查 Windows 运行器'
    : stage === 'windowsDownload' ? 'Windows 直接下载 node.exe' : '上传 ' + stage
  try {
    // The block sender uses a receipt deadline and the overall session
    // deadline, so a healthy but slow transfer may take more than five minutes.
    const timeout = stage === 'probe' ? 60000 : stage === 'node.exe' || stage === 'windowsDownload' ? 0 : 300000
    const result = await run(t, cmd, input, signal, timeout, 131072, onOutput)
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
    const interruptedDownload = stage === 'windowsDownload' && /\bDSH_(READ|NETWORK|INCOMPLETE)\b/.test(detail)
    const message = detail.includes('DSH_ARCH') ? '自动部署仅支持 Windows x64 和 ARM64。'
      : detail.includes('DSH_LINK') ? '运行器目录含链接或重解析点，已停止自动部署。'
      : detail.includes('DSH_BUSY') ? 'node.exe 续传文件仍被占用，请稍后重连或选择 Windows 直接下载。'
      : detail.includes('DSH_CONFLICT') ? '运行器目录存在不匹配的文件，已保留原文件。请选择其他空目录。'
      : interruptedDownload ? 'Windows 直接下载中断，已保留下载进度。重新连接可继续下载。'
      : detail.includes('DSH_DOWNLOAD_BUSY') ? 'Windows 直接下载仍在使用暂存文件，请稍后重新连接。'
      : detail.includes('DSH_RANGE') ? 'Windows 直接下载收到不匹配的续传范围，已停止写入。'
      : detail.includes('DSH_INCOMPLETE') ? '上传 node.exe 时传输中断，重新连接可继续传输。'
      : stage === 'windowsDownload' ? (detail.includes('DSH_HASH')
        ? 'Windows 直接下载的 node.exe 校验失败，已停止部署。'
        : 'Windows 直接下载失败，请检查测试机访问 nodejs.org 的网络和目录权限。')
      : detail.includes('DSH_HASH') ? '运行器文件传输校验失败，请检查 SSH 通道后重连。'
      : err.remoteExit === 255 ? label + (stage === 'probe' ? '时，' : ' 时，') + 'Windows 命令返回了 255。'
      : stage === 'probe' ? '无法检查 Windows 运行器目录，请检查 PowerShell 和目录读取权限。'
      : '自动部署 ' + stage + ' 失败，请检查运行器目录写入权限和磁盘空间。'
    const failure = errorWithDiagnostic(message, '[deploy] ' + stage + '\n' + detail)
    failure.remoteCommand = true
    if (interruptedDownload) failure.retryDownload = true
    if (stage === 'node.exe' && detail.includes('DSH_INCOMPLETE')) failure.recheck = true
    throw describeStep(failure, label)
  }
}

// A frame consists of a 32-bit little-endian length and one independent
// gzip member. Limit outstanding data by Windows receipts, not pipe capacity.
async function uploadRuntime(run, target, path, bytes, offset, prefix, signal, report, retry, idleMs, alternate) {
  const file = 'node.exe', total = bytes.length
  const cmd = nodeCommand(path, sha256(bytes), total, offset, prefix, alternate)
  const stop = new AbortController()
  const combined = AbortSignal.any([signal, stop.signal])
  let sent = offset, written = offset, stream, timer, ready = false, finished = false
  const update = () => report?.(written === total ? 'verify' : 'upload', { file, bytes: written, total, offset, alternate })
  const watch = (delay = idleMs) => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      const error = errorWithDiagnostic('上传 node.exe 时长时间没有收到写入确认，已暂停传输。',
        '[阶段] 上传 node.exe\n[进度] 等待 ' + delay / 1000 + ' 秒，Windows 已确认 ' +
        written + ' / ' + total + ' 字节，本次交给 SSH ' + (sent - offset) + ' 字节（解压后）')
      error.recheck = ready
      error.sshSession = ready
      stop.abort(error)
    }, delay)
  }
  function pump() {
    if (!stream || combined.aborted || finished || stream.destroyed || stream.writableEnded) return
    const limit = written === offset ? 1 : retry ? 2 : 4
    while (sent < total && sent - written < limit * blockSize) {
      const end = Math.min(sent + blockSize, total)
      const zipped = gzipSync(bytes.subarray(sent, end), { level: 1 })
      const frame = Buffer.allocUnsafe(4 + zipped.length)
      frame.writeUInt32LE(zipped.length)
      zipped.copy(frame, 4)
      sent = end
      stream.write(frame)
    }
    if (sent === total) stream.end()
  }
  const input = stdin => { stream = stdin; pump() }
  const receive = observeLines(line => {
    if (finished || combined.aborted) return
    if (line === 'DSH_READY' && !ready) {
      ready = true
      watch()
      return
    }
    const count = Number(/^DSH_BYTES ([0-9]{1,9})$/.exec(line)?.[1])
    if (count > written && count <= sent && count === Math.min(written + blockSize, total)) {
      written = count
      watch()
      update()
      pump()
    }
  })
  update()
  // Allow the SSH handshake and prefix verification to complete before
  // switching to the shorter inter-block deadline.
  watch(60000)
  try {
    const reply = await step(run, target, file, cmd, input, combined, total, receive)
    combined.throwIfAborted()
    if (written !== total || !ready || !/^DSH_READY\r?\n(?:DSH_BYTES [0-9]{1,9}\r?\n)*DSH_INSTALLED$/.test(reply))
      throw new Error('未确认运行器文件写入结果，请重新连接。')
  } finally {
    finished = true
    clearTimeout(timer)
  }
}

export function createTransport(home, { run = runSSH, getRuntime = runtime, idleMs = 30000, download } = {}) {
  const sandboxReady = new WeakSet()
  async function deploy(target, signal, report, retry = false) {
    const custom = runnerDirectory(target.runnerDir)
    const direct = target.runtimeSource === 'windows'
    const scripts = await Promise.all(files.slice(1).map(name => readFile(new URL(name, import.meta.url))))
    const plan = await step(run, target, 'probe', ps + '-Command -', probeScript(custom, scripts, direct), signal, undefined,
      observeLines(line => { if (line === 'DSH_CHECKING') report?.('probe') }))
    const match = /^(?:DSH_CHECKING\r?\n)?DSH_PLAN (x64|arm64) (legacy|user|custom) ([01]{3})( ALT)?(?: ([0-9]{1,9}) ([a-fA-F0-9]{64}))?( OLD)?$/.exec(plan)
    if (!match || (match[2] === 'custom') !== !!custom || (match[2] === 'legacy' && match[3] !== '000')
        || ((match[4] || match[6]) && (direct || match[3][0] !== '1')))
      throw new Error('Windows 运行器检测结果异常，已停止自动部署。')
    const [, arch, mode, missing, slot, count, hash] = match
    const path = custom || (mode === 'legacy' ? legacy : userPath)
    for (let i = 0; i < files.length; i++) {
      if (missing[i] !== '1') continue
      signal.throwIfAborted()
      if (i === 0) {
        if (direct) {
          await downloadOnWindows(run, target, path, arch, signal, report)
          continue
        }
        report?.('cache')
        const bytes = await getRuntime(home, arch, signal, undefined, report)
        signal.throwIfAborted()
        const offset = Number(count ?? 0), prefix = hash?.toLowerCase()
        if (prefix && (offset > bytes.length || sha256(bytes.subarray(0, offset)) !== prefix))
          throw new Error('运行器目录中的 node.exe 续传文件校验失败，原文件已保留。请更换空目录。')
        await uploadRuntime(run, target, path, bytes, offset, prefix, signal, report, retry, idleMs, !!slot)
        continue
      }
      const file = files[i], bytes = scripts[i - 1]
      const payload = await compress(bytes, { level: 1 })
      signal.throwIfAborted()
      const cmd = installCommand(path, file, sha256(bytes))
      report?.('upload', { file, bytes: 0, total: bytes.length })
      const reply = await step(run, target, file, cmd, payload, signal, bytes.length)
      if (reply !== 'DSH_INSTALLED') throw new Error('未确认运行器文件写入结果，请重新连接。')
    }
    return { path, installed: missing !== '000', ...(match[7] && { legacyRunner: true }) }
  }

  return async (target, meta, data, signal, runner, report, check = () => signal.throwIfAborted()) => {
    if (meta.op === 'open') {
      try { runner = await deploy(target, signal, report) }
      catch (first) {
        signal.throwIfAborted()
        if (!first.recheck) throw first
        // One fresh authenticated probe, never a blind replay. This also
        // handles a completed transfer whose acknowledgement was lost.
        report?.('retry')
        try { runner = await deploy(target, signal, report, true) }
        catch (last) {
          signal.throwIfAborted()
          last.diagnostic = '[首次尝试]\n' + first.diagnostic.slice(0, 1500) + '\n[重新检查]\n' + (last.diagnostic || last.message)
          if (first.diagnostic.includes('上传 node.exe') && last.remoteCommand && last.diagnostic.includes('[deploy] probe'))
            last.message = '运行时上传中断，复查时遇到问题。' + last.message
          throw last
        }
      }
    }
    if (!runner) throw new Error('未验证 Windows 运行器，请重新连接。')
    if (meta.op === 'open') report?.('launch')
    else if (!runner.tokenStamp) throw new Error('SSH 登录令牌未核验，请重新连接。')
    const confined = meta.op === 'workspaceExec'
    let cmd
    if (confined) {
      const { arch, ...task } = meta
      try {
        const files = await sandboxFiles(home, arch, signal, download, runner.legacyRunner)
        if (!sandboxReady.has(runner)) {
          await installSandbox(run, target, runner.path, files, signal, check)
          sandboxReady.add(runner)
        }
        cmd = sandboxLaunch(runner.path, files, task.project, runner.tokenStamp)
        await check()
        meta = task
      } catch (err) {
        signal.throwIfAborted()
        err.beforeLaunch = true
        err.message = '准备 Windows 工作区沙箱失败，命令未执行。' + err.message
        throw err
      }
    } else cmd = launch(runner.path, runner.tokenStamp)
    try {
      const result = await request(target, meta, data, signal, cmd, run)
      if (meta.op === 'open') {
        if (!result.tokenStamp) throw new Error('无法核验 SSH 登录令牌，请检查 Windows whoami 和 PowerShell。')
        // Do not expose the SID in sidebar state or vm_status.
        Object.defineProperty(runner,'tokenStamp',{value:result.tokenStamp})
      }
      return { meta:result.meta, data:result.data, runner }
    } catch (err) {
      signal.throwIfAborted()
      if (confined) {
        sandboxReady.delete(runner)
        err.message = 'Windows 工作区沙箱执行失败，未切换到完全权限。' + err.message
      }
      throw describeStep(err, meta.op === 'open' ? '启动 Windows 运行器' : '执行 vm_' + meta.op)
    }
  }
}
