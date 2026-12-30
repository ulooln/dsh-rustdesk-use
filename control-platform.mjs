import { existsSync } from 'node:fs'
import { win32 } from 'node:path'
import { spawn } from 'node:child_process'

// Resolve tools on the DSH host, never from the browser's user agent.
export const hostOS = ({ linux:'Linux', darwin:'macOS', win32:'Windows' })[process.platform] ?? process.platform

export function openSSH(name, platform=process.platform, env=process.env, exists=existsSync) {
  if (platform==='win32' && env.SystemRoot) {
    const path=win32.join(env.SystemRoot,'System32','OpenSSH',name+'.exe')
    if (exists(path)) return path
  }
  return name
}

export function spawnSSH(name,args,opts) {
  return spawn(openSSH(name),args,opts)
}

export function rustdeskApp(platform=process.platform, env=process.env, exists=existsSync) {
  const candidates = platform==='win32'
    ? [env.ProgramW6432,env.ProgramFiles,env['ProgramFiles(x86)']].filter(Boolean)
        .map(root=>win32.join(root,'RustDesk','RustDesk.exe'))
    : platform==='darwin' ? ['/Applications/RustDesk.app/Contents/MacOS/RustDesk'] : []
  return candidates.find(path=>exists(path)) ?? 'rustdesk'
}

export function managedEnv(platform=process.platform, env=process.env) {
  const names=platform==='win32'
    ? ['SystemRoot','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP']
    : ['XDG_CONFIG_HOME','TMPDIR']
  return Object.fromEntries(names.filter(k=>env[k]).map(k=>[k,env[k]]))
}
