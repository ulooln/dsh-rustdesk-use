// Run after committing the Windows sources and before publishing main.
import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { desktopKit } from '../desktop-kit.mjs'
import { helperFiles } from '../desktop-helper.mjs'
import { sha256 } from '../wire.mjs'

const root = new URL('../',import.meta.url)
const git = (...args) => execFileSync('git',args,{cwd:root,maxBuffer:1024*1024})
const commit = git('rev-parse','HEAD').toString().trim()
if(!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(commit))throw Error('Invalid commit')
const {version, manifestHash}=await desktopKit()
const files=await helperFiles(version,path=>git('show',commit+':'+path),sha256)
if(sha256(files.get('desktop-manifest.json'))!==manifestHash)
  throw Error('Commit the matching Windows helper sources first')
const pin={version,commit,manifestHash}
await writeFile(new URL('windows-update.json',root),JSON.stringify(pin,null,2)+'\n')
console.log(pin)
