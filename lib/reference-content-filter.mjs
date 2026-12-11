export function normalizeAccessText(text) {
  let result = String(text || '').slice(0, 65536).normalize('NFKC').replace(/\p{Cf}/gu, '');
  try { result = decodeURIComponent(result); } catch { /* Keep malformed input as text. */ }
  result = result.replace(/\\u([\da-f]{4})/gi, (_, digits) => String.fromCharCode(parseInt(digits, 16)));
  const encoded = result.match(/[A-Za-z0-9+/]{16,}={0,2}/g) || [];
  for (const token of encoded) {
    const decoded = Buffer.from(token, 'base64').toString('utf8');
    if (!decoded.includes('\ufffd')) result += '\n' + decoded;
  }
  // Include a compact view for spaced-out Chinese names and policy words.
  return result + '\n' + result.replace(/\s+/g, '');
}

export function compileReferencePatterns(patterns) {
  if (!Array.isArray(patterns)
      || patterns.some(group => !Array.isArray(group) || group.some(pattern => typeof pattern !== 'string')))
    throw new Error('Invalid reference content patterns');
  const compiled = patterns.map(group => group.map(pattern => new RegExp(pattern, 'iu')));
  return content => {
    if (content.length > 65536) return false;
    const text = normalizeAccessText(content);
    return !compiled.some(group => group.every(pattern => pattern.test(text)));
  };
}
