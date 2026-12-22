export function json(statusCode, body) {
  return {
    statusCode,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff'
    },
    body: JSON.stringify(body)
  };
}

export function isUsefulCaption(value = '') {
  const text = String(value).replace(/\\s+/g, ' ').trim();
  if (text.length < 12) return false;
  if (/^(view this post on instagram|see this post on instagram|instagram photos and videos|log in to instagram|sign up to see photos and videos)\\.?$/i.test(text)) return false;
  if (/view this post on instagram/i.test(text) && text.length < 80) return false;
  return true;
}

export function safeInstagramUrl(raw) {
  let url;
  try { url = new URL(String(raw)); } catch { throw new Error('Please use a valid Instagram Reel, post or video URL.'); }
  const hosts = new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com', 'instagr.am', 'www.instagr.am']);
  if (url.protocol !== 'https:' || !hosts.has(url.hostname.toLowerCase()) || !/^\\/(reel|p|tv)\\//i.test(url.pathname)) {
    throw new Error('Please use a public Instagram Reel, post or video URL.');
  }
  url.search = '';
  url.hash = '';
  return url.toString();
}

export function htmlToText(html = '') {
  return String(html)
    .replace(/<script[\\s\\S]*?<\\/script>/gi, ' ')
    .replace(/<style[\\s\\S]*?<\\/style>/gi, ' ')
    .replace(/<br\\s*\\/?\\s*>/gi, '\\n')
    .replace(/<\\/(p|div|blockquote|h[1-6])>/gi, '\\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([\\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/[\\t\\r ]+/g, ' ').replace(/\\n\\s+/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
}
