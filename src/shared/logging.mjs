export function truncateTail(text, maxChars) {
  const value = String(text ?? '');
  return maxChars > 0 ? value.slice(-maxChars).replace(/^[\uDC00-\uDFFF]/, '') : '';
}

export function sanitizeDiagnosticText(text) {
  return String(text ?? '')
    .replace(/data:[^\s'"]+/gi, '[redacted data URL]')
    .replace(/\bBearer\s+[^\s,;'"]+/gi, 'Bearer [redacted]')
    .replace(/(["']?[\w.-]*(?:token|secret|password|authorization|cookie|api[-_]?key|private[-_]?key|verifying_identity)[\w.-]*["']?\s*[=:]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi, '$1[redacted]')
    .replace(/https?:\/\/[^\s<>"']+/gi, '[redacted URL]')
    .replace(/\\\\\.\\pipe\\[^\s"']+/gi, '[redacted pipe]')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '');
}

export function createLogger(ctx, scope = 'cxu') {
  const logger = ctx?.logger;
  return Object.fromEntries(['debug', 'info', 'warn', 'error'].map(level => [
    level,
    text => logger?.[level]?.(`[${scope}] ${sanitizeDiagnosticText(text)}`),
  ]));
}
