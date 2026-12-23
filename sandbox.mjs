import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile, lstat, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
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


// Desktop execution trusts only locally provisioned components beside the
// helper. The paired client cannot supply their paths, bytes or digests.
export async function desktopSandbox(dir, arch = process.arch) {
  if (!Object.hasOwn(hashes, arch)) return
  const digest = 'ed8a775ed6f36afbce563c010c11b2e6cea50fc3a858441573f94c145567de3a'
  const acl = 'windows-acl-' + digest.slice(0,16) + '.mjs'
  const native = 'koffi-3.1.1-' + arch + '.node'
  try {
    if (sha256(await loadFile(dir,acl)) !== digest ||
        sha256(await loadFile(dir,native)) !== hashes[arch].native) return
    return join(dir,acl)
  } catch { return undefined }
}

// Only unpack one known member to stdout, after verifying the entire archive.
// Neither npm nor an installation script is run on either machine.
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

  const name = 'koffi-win32-' + arch
  const url = 'https://registry.npmjs.org/@koromix/' + name + '/-/' + name + '-3.1.1.tgz'
  let response
  try {
    response = await download(url, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]) })
  } catch (err) {
    signal.throwIfAborted()
    throw new Error('请检查 dsh 主机访问 registry.npmjs.org 的网络，或预置 Koffi 缓存。' + err.message)
  }
  if (!response.ok) throw new Error('下载 Windows 沙箱组件失败，HTTP ' + response.status)
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    if ((size += chunk.length) > 1_000_000) throw new Error('沙箱组件压缩包过大。')
    chunks.push(chunk)
  }
  const archive = Buffer.concat(chunks)
  if (sha256(archive) !== expected.archive) throw new Error('沙箱组件压缩包校验失败。')
  const data = await new Promise((resolve, reject) => {
    const tar = execFile('tar', ['-xOzf', '-', 'package/win32_' + arch + '/koffi.node'],
      { windowsHide: true, encoding: 'buffer', signal, timeout: 15000, maxBuffer: 2_000_000 },
      (err, stdout) => err ? reject(new Error('解压沙箱组件失败，请检查 dsh 主机的 tar。')) : resolve(stdout))
    tar.stdin.on('error', () => {})
    tar.stdin.end(archive)
  })
  if (sha256(data) !== expected.native) throw new Error('沙箱原生组件校验失败。')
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
