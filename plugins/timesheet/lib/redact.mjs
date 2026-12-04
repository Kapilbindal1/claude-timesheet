const RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted]'],
  [/(https?:\/\/)[^\s/:@]+:[^\s/@]+@/gi, '$1[redacted]@'],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, '[redacted]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[redacted]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[redacted]'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[redacted]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '[redacted]'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, '[redacted]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[redacted]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]'],
  [/\b((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret|auth)\s*[:=]\s*)["']?[^\s"',;]*[^\s"',;.]/gi, '$1[redacted]'],
];

const OPAQUE = /[A-Za-z0-9+_=-]{32,}/g;

export function redact(text) {
  let out = String(text ?? '');
  for (const [re, rep] of RULES) out = out.replace(re, rep);
  return out.replace(OPAQUE, (m) => (/[0-9]/.test(m) && /[A-Za-z]/.test(m) ? '[redacted]' : m));
}

function clean(text) {
  return redact(text)
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/`/g, '')
    .replace(/[<>{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanTitle(text) {
  const words = clean(text).replace(/[.。]+$/, '').split(' ').filter(Boolean).slice(0, 8);
  const title = words.join(' ');
  return title.length > 80 ? title.slice(0, 79) + '…' : title;
}

// The title of a day's small-tasks entry: several short task names separated by commas.
export function cleanListTitle(text) {
  const title = clean(text).replace(/[.。]+$/, '').split(' ').filter(Boolean).slice(0, 18).join(' ');
  return title.length > 120 ? title.slice(0, 119) + '…' : title;
}

export function cleanDescription(text) {
  const sentences = clean(text).match(/[^.!?]+[.!?]*/g) || [];
  const desc = sentences.slice(0, 2).join('').trim();
  return desc.length > 300 ? desc.slice(0, 299) + '…' : desc;
}
