import { spawn, execFile } from 'node:child_process'
import { homedir, hostname, release, arch } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { directory, encode, identifier, loadFile, receive, saveFile, sha256 } from './wire.mjs'

function tail(stream) {
  let buf = Buffer.alloc(0), bytes = 0
  stream.on('data', chunk => {
    bytes += chunk.length
    buf = Buffer.concat([buf, chunk]).subarray(-24 * 1024)
  })
  return () => ({ text: buf.toString('utf8'), totalBytes: bytes, truncated: bytes > buf.length })
}

function powershell(cwd, command, seconds, confined) {
  if (typeof command !== 'string' || !command.trim() || command.length > 6000 || command.includes('\0'))
    throw new Error('Expected 1–6000 PowerShell characters')
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 900) throw new Error('Invalid timeout')
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    '$OutputEncoding = [Console]::OutputEncoding',
    '$global:LASTEXITCODE = 0',
    command,
    'if (-not $?) { if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; exit 1 }',
    'exit 0'
  ].join('\r\n')
  const system = join(process.env.SystemRoot, 'System32')
  return new Promise((resolve, reject) => {
    const shell = join(system, 'WindowsPowerShell/v1.0/powershell.exe')
    const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script]
    if (confined) {
      const acl = process.argv[2]
      if (!acl || dirname(acl) !== dirname(process.argv[1]) || !/\\windows-acl-[a-f0-9]{16}\.mjs$/.test(acl))
        throw new Error('Missing verified Windows ACL runner')
      args.unshift(acl, '--workspace', cwd, '--temp', dirname(acl), '--mode', 'workspace-write', '--', shell)
    }
    const child = spawn(confined ? process.execPath : shell, args,
      { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const stdout = tail(child.stdout), stderr = tail(child.stderr)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      if (child.exitCode === null && child.pid)
        execFile(join(system, 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
          { windowsHide: true, timeout: 5000 }, err => { if (err) child.kill() })
    }, seconds * 1000)
    child.once('error', err => { clearTimeout(timer); reject(err) })
    child.once('close', code => {
      clearTimeout(timer)
      resolve({ state: timedOut ? 'timeout' : 'finished', exitCode: timedOut ? null : code,
        stdout: stdout(), stderr: stderr() })
    })
  })
}

export async function handle({ meta: m, data }, base = homedir()) {
  if (process.platform !== 'win32') throw new Error('This runner requires native Windows')
  const project = identifier(m.project)
  const root = await directory(base, ['DshVM', 'work', project], m.op === 'open')
  const machine = { hostname: hostname(), os: 'Windows', release: release(), arch: arch(), root }
  switch (m.op) {
    case 'open':
      return encode({ ...machine, state: 'ready', node: process.version })
    case 'push':
      await saveFile(root, m.remote, data, m.replace === true)
      return encode({ state: 'uploaded', file: m.remote, fileBytes: data.length, fileSha256: sha256(data) })
    case 'pull':
      return encode({ state: 'downloaded', file: m.remote }, await loadFile(root, m.remote))
    case 'workspaceExec':
    case 'exec':
    case 'status': {
      const job = identifier(m.job)
      const record = '_dsh_results/' + job + '.json'
      if (m.op === 'status') {
        const result = JSON.parse((await loadFile(root, record)).toString('utf8'))
        return encode(result)
      }
      const initial = { ...machine, job, state: 'started', startedAt: new Date().toISOString() }
      // A duplicate job id cannot start a second process in the same workspace.
      await saveFile(root, record, Buffer.from(JSON.stringify(initial)))
      let outcome
      try {
        outcome = await powershell(root, m.command, m.seconds, m.op === 'workspaceExec')
        if (m.op === 'workspaceExec' && outcome.exitCode === 127 && /windows-acl-run:/.test(outcome.stderr.text))
          outcome = { state: 'error', message: 'Windows 工作区沙箱启动失败。' + outcome.stderr.text }
      }
      catch (err) { outcome = { state: 'error', message: err.message } }
      const result = { ...initial, ...outcome, endedAt: new Date().toISOString() }
      await saveFile(root, record, Buffer.from(JSON.stringify(result)), true)
      return encode(result)
    }
    default: throw new Error('Unknown VM operation')
  }
}

export async function serve(base) {
  try { process.stdout.write(await handle(await receive(process.stdin), base)) }
  catch (err) { process.stdout.write(encode({ state: 'error', message: err.message })) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await serve()
