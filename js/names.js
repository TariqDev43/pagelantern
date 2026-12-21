// Gutenberg-style author names -> plain "First Last". Drops "active 6th century B.C." and life dates, flips "Last, First" only when there is a comma.
export function cleanAuthor(raw) {
  if (!raw || typeof raw !== 'string') return raw || '';
  const one = (s) => {
    let t = s;
    t = t.replace(/\b(?:active|fl\.?|flourished)\s+(?:c\.?\s*)?(?:\d{1,4}(?:st|nd|rd|th)?(?:\s*[-–]\s*\d{1,4})?)(?:\s+century)?(?:\s*(?:B\.?\s?C\.?(?:E\.?)?|A\.?\s?D\.?|C\.?E\.?))?\.?/gi, ' ');
    t = t.replace(/\(?\b(?:b\.|d\.|born|died)?\s*(?:ca?\.\s*)?\d{3,4}\??\s*(?:B\.?\s?C\.?(?:E\.?)?)?\s*[-–]\s*(?:ca?\.\s*)?(?:\d{3,4})?\??\s*(?:B\.?\s?C\.?(?:E\.?)?)?\)?/gi, ' ');
    t = t.replace(/\(\s*\)/g, ' ').replace(/\s+/g, ' ').replace(/^[\s,;.\-–]+|[\s,;\-–]+$/g, '');
    const m = /^([^,]+),\s*([^,]+)$/.exec(t);
    if (m && !/\bof\b/i.test(m[2]) && m[2].trim().split(' ').length <= 4) t = `${m[2].trim()} ${m[1].trim()}`;
    return t.replace(/\s+/g, ' ').trim();
  };
  const out = raw.split(/\s*;\s*/).map(one).filter(Boolean);
  return out.join(', ') || raw.trim();
}
