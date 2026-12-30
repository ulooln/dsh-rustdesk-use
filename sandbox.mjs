import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile, lstat, rename, unlink, link, realpath } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join, relative } from 'node:path'
import { loadFile, sha256 } from './wire.mjs'

const hashes = {
  x64: {
    archive: 'b0be9b6a916b9f5de5b97fb5de844efe1121f7ed44cafb481a1479c7c90aec9b',
    native: 'eb0587c804bb76262968bf83028528da4dc2d4322f558845cce205c709e2ba20'
  },
  arm64: {
    archive: '256b73aca4ae6aee64cdfab6ce88498986b87cb3c76ac3a0552dac4bcd4faab9',
    native: '06d55ea790a472878a99eb33d50e15a90527d3db7c22e83acc4e0784b41a7720'
  }
}


const aclDigest = 'ed8a775ed6f36afbce563c010c11b2e6cea50fc3a858441573f94c145567de3a'
const aclName = 'windows-acl-' + aclDigest.slice(0,16) + '.mjs'

// Desktop execution trusts only locally provisioned components beside the
// helper. The paired client cannot supply their paths, bytes or digests.
export async function desktopSandbox(dir, arch = process.arch) {
  if (!Object.hasOwn(hashes, arch)) return
  const acl = aclName
  const native = 'koffi-3.1.1-' + arch + '.node'
  try {
    if (sha256(await loadFile(dir,acl)) !== aclDigest ||
        sha256(await loadFile(dir,native)) !== hashes[arch].native) return
    return join(dir,acl)
  } catch { return undefined }
}

// Only expose known system codes. Exceptions can contain user-specific paths,
// proxy details, the command line or text from an untrusted HTTP endpoint.
function failureCode(err) {
  const code=err?.cause?.code ?? err?.code
  if (err?.name==='TimeoutError' || err?.cause?.name==='TimeoutError' || err?.cause?.killed ||
      code==='ETIMEDOUT' || code==='UND_ERR_CONNECT_TIMEOUT') return '（超时）'
  if (['EACCES','ENOENT','EPERM','EBUSY','ENOSPC','EEXIST','EIO','EROFS','ENOTFOUND','EAI_AGAIN',
       'ECONNREFUSED','ECONNRESET','CERT_HAS_EXPIRED','UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(code))
    return '（'+code+'）'
  return ''
}

// Run locally on startup or a desktop user's explicit retry before pairing.
// No paired request can choose a component, server, path or expected digest.
export async function prepareDesktopSandbox(dir, {arch=process.arch, signal, download=fetch, report=()=>{}}={}) {
  signal?.throwIfAborted()
  report('安装目录')
  if (!Object.hasOwn(hashes,arch)) return '写入沙箱仅支持 Windows x64 和 ARM64。'
  try {
    if (!(await lstat(dir)).isDirectory() || relative(await realpath(dir),dir)!=='')
      return '助手目录校验失败，请使用本地普通目录。'
  } catch(err) { return '无法读取助手目录'+failureCode(err)+'，请核对安装位置和访问权限。' }
  report('沙箱脚本校验')
  try {
    if (sha256(await loadFile(dir,aclName))!==aclDigest)
      return '写入沙箱脚本 SHA-256 校验失败，请重新安装桌面助手。'
  } catch(err) { return '无法读取 '+aclName+failureCode(err)+'，请核对助手安装目录。' }
  const file = 'koffi-3.1.1-' + arch + '.node'
  const path = join(dir,file)
  report('本地 Koffi 校验')
  let exists=true
  try {
    await lstat(path)
  } catch (err) {
    if (err.code!=='ENOENT') return '无法读取 '+file+failureCode(err)+'，请检查助手目录权限。'
    exists=false
  }
  if (exists) {
    try {
      if (sha256(await loadFile(dir,file))!==hashes[arch].native)
        return file+' SHA-256 校验失败，已保留原文件。请核对安装来源。'
    } catch(err) {
      return '无法安全读取 '+file+failureCode(err)+'，已保留原文件。请核对文件类型及权限。'
    }
    return
  }
  signal?.throwIfAborted()
  let data
  let stage
  try {
    // Do not search PATH for the Windows extractor.
    const tar = process.platform==='win32' ? join(process.env.SystemRoot,'System32','tar.exe') : 'tar'
    data = await fetchNative(arch,signal ?? new AbortController().signal,download,tar,name=>{stage=name; report(name)})
  } catch (err) {
    signal?.throwIfAborted()
    if (stage==='Koffi 解压') return '解压失败'+failureCode(err)+'，请核对 Windows 自带的 tar.exe。'
    if (stage==='压缩包校验' || stage==='原生库校验') return 'Koffi SHA-256 校验失败，未安装。请核对下载来源。'
    if (err.code==='KOFFI_SIZE') return 'Koffi 压缩包超过大小限制，已停止下载。'
    const reason=Number.isInteger(err.status) ? '（HTTP '+err.status+'）' : failureCode(err)
    return '无法从 registry.npmjs.org 下载 Koffi'+reason+'，请检查 Windows 网络或离线安装。'
  }
  signal?.throwIfAborted()
  report('Koffi 安装')
  // Publish only the already verified bytes. A competing writer cannot be
  // replaced, and a partial download cannot become the live library.
  const tmp = join(dir,'.koffi-'+randomUUID()+'.tmp')
  try {
    await writeFile(tmp,data,{flag:'wx',mode:0o600})
    try { await link(tmp,path) }
    finally { await unlink(tmp) }
  } catch(err) {
    if (await desktopSandbox(dir,arch)) return
    return '无法安装 Koffi'+failureCode(err)+'。请检查助手目录写权限、文件冲突和磁盘空间。'
  }
  report('安装后复核')
  if (!await desktopSandbox(dir,arch)) return 'Koffi 安装后校验失败，已禁用写入沙箱。'
}

// Only unpack one known member to stdout, after verifying the entire archive.
// Neither npm nor an installation script is run on either machine.
async function fetchNative(arch,signal,download,tarCommand,report=()=>{}) {
  const expected = hashes[arch]
  const name = 'koffi-win32-' + arch
  const url = 'https://registry.npmjs.org/@koromix/' + name + '/-/' + name + '-3.1.1.tgz'
  let response
  report('Koffi 下载')
  try {
    response = await download(url, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]) })
  } catch (err) {
    signal.throwIfAborted()
    throw new Error('请检查 dsh 主机访问 registry.npmjs.org 的网络，或预置 Koffi 缓存。'+failureCode(err),{cause:err.cause??err})
  }
  if (!response.ok) throw Object.assign(new Error('下载 Windows 沙箱组件失败，HTTP ' + response.status),{status:response.status})
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    if ((size += chunk.length) > 1_000_000) throw Object.assign(new Error('沙箱组件压缩包过大。'),{code:'KOFFI_SIZE'})
    chunks.push(chunk)
  }
  report('压缩包校验')
  const archive = Buffer.concat(chunks)
  if (sha256(archive) !== expected.archive) throw new Error('沙箱组件压缩包校验失败。')
  report('Koffi 解压')
  const data = await new Promise((resolve, reject) => {
    const tar = execFile(tarCommand, ['-xOzf', '-', 'package/win32_' + arch + '/koffi.node'],
      { windowsHide: true, encoding: 'buffer', signal, timeout: 15000, maxBuffer: 2_000_000 },
      (err, stdout) => err ? reject(new Error('解压沙箱组件失败，请检查本机的 tar。',{cause:err})) : resolve(stdout))
    tar.stdin.on('error', () => {})
    tar.stdin.end(archive)
  })
  report('原生库校验')
  if (sha256(data) !== expected.native) throw new Error('沙箱原生组件校验失败。')
  return data
}

async function native(home, arch, file, signal, download) {
  const dir = join(home, 'bin'), path = join(dir, file)
  const expected = hashes[arch]
  try {
    const stat = await lstat(path)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 2_000_000) throw new Error('沙箱组件缓存异常。')
    const data = await readFile(path, { signal })
    if (sha256(data) !== expected.native) throw new Error('沙箱组件缓存校验失败。')
    return data
  } catch (err) { if (err.code !== 'ENOENT') throw err }

  const data = await fetchNative(arch,signal,download,'tar')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const tmp = path + '.' + randomUUID() + '.tmp'
  await writeFile(tmp, data, { flag: 'wx', mode: 0o600 })
  try { await rename(tmp, path) } catch (err) { await unlink(tmp).catch(() => {}); throw err }
  return data
}

export async function sandboxFiles(home, arch, signal, download = fetch, legacyRunner = false) {
  if (!Object.hasOwn(hashes, arch)) throw new Error('工作区沙箱仅支持 Windows x64 和 ARM64。')
  // A verified beta.15 runner remains usable for ordinary commands. Install
  // a separate versioned file only when it cannot enforce workspaceExec.
  const runner = await readFile(new URL('./runner.mjs', import.meta.url), { signal })
  const runnerHash = sha256(runner)
  const script = await readFile(new URL('./vendor/windows-acl.mjs', import.meta.url), { signal })
  const digest = sha256(script)
  const file = 'koffi-3.1.1-' + arch + '.node'
  return [
    { file: 'windows-acl-' + digest.slice(0,16) + '.mjs', digest, load: async () => script },
    { file, digest: hashes[arch].native, load: () => native(home, arch, file, signal, download) },
    { file: legacyRunner ? 'runner-' + runnerHash.slice(0,16) + '.mjs' : 'runner.mjs', digest: runnerHash, load: async () => runner }
  ]
}
