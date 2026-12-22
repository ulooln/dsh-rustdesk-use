import { isUtf8 } from 'node:buffer'

const MAX_DIAGNOSTIC = 6000

// OpenSSH can mix its own UTF-8 warnings with the Windows shell's CP936
// diagnostic on the next line. Never transcode the runner's binary stdout.
export function decodeStderr(bytes) {
  if (isUtf8(bytes)) return bytes.toString('utf8')
  let decoder
  try { decoder = new TextDecoder('gb18030', { fatal: true }) }
  catch { return bytes.toString('utf8') }
  const lines = []
  let start = 0
  while (start < bytes.length) {
    const end = bytes.indexOf(10, start)
    const line = bytes.subarray(start, end === -1 ? bytes.length : end + 1)
    try { lines.push(isUtf8(line) ? line.toString('utf8') : decoder.decode(line)) }
    catch { lines.push(line.toString('utf8')) }
    start += line.length
  }
  return lines.join('')
}

export function redactDiagnostic(value, secrets = []) {
  let text = typeof value === 'string' ? value : String(value ?? '')
  text = text.replace(/\0/g, '').replace(/\r\n?/g, '\n')
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length) text = text.split(secret).join('[REDACTED]')
  }
  return text.trim().slice(-MAX_DIAGNOSTIC)
}

export function errorWithDiagnostic(message, detail, secrets = []) {
  const error = new Error(message)
  const diagnostic = redactDiagnostic(detail, secrets)
  if (diagnostic) error.diagnostic = diagnostic
  return error
}

export function attachDiagnostic(error, detail, secrets = []) {
  const diagnostic = redactDiagnostic(detail, secrets)
  if (diagnostic) error.diagnostic = diagnostic
  return error
}
