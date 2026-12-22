const MAX_DIAGNOSTIC = 6000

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
