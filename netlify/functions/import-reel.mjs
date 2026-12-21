const ALLOWED_HOSTS = new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com', 'instagr.am', 'www.instagr.am']);
const cors = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

function json(statusCode, body) { return { statusCode, headers: cors, body: JSON.stringify(body) }; }
function decodeEntities(s='') {
  return s.replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#0?39;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Number(n))).replace(/&#x([\da-f]+);/gi,(_,n)=>String.fromCodePoint(parseInt(n,16)));
}
function htmlToText(html='') {
  return decodeEntities(html.replace(/<script[\s\S]*?<\/script>/gi,' ').replace(/<style[\s\S]*?<\/style>/gi,' ').replace(/<br\s*\/?\s*>/gi,'\n').replace(/<\/(p|div|blockquote|h[1-6])>/gi,'\n').replace(/<[^>]+>/g,' ')).replace(/[\t\r ]+/g,' ').replace(/\n\s+/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
}
function safeInstagramUrl(raw) {
  const u = new URL(raw);
  if (!ALLOWED_HOSTS.has(u.hostname.toLowerCase()) || !/^\/(reel|p|tv)\//i.test(u.pathname)) throw new Error('Please use a public Instagram Reel, post or video URL.');
  u.search = ''; u.hash = '';
  return u.toString();
}
async function extractWithAI(text, env) {
  if (!env.OPENAI_API_KEY || !text.trim()) return { places: [], aiEnabled: false };
  const model = env.OPENAI_MODEL || 'gpt-4.1-mini';
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST', headers: { 'authorization': `Bearer ${env.OPENAI_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: 'Extract real-world places explicitly mentioned in the supplied social-media caption. Return JSON only: {"places":[{"name":"...","city":"","category":"restaurant|cafe|attraction|shop|hotel|other"}]}. Do not invent places or infer a business from vague hashtags. Include only names supported by the text. Keep city empty when unknown. Deduplicate.' },
        { role: 'user', content: text.slice(0, 12000) }
      ],
      temperature: 0.1
    })
  });
  if (!response.ok) throw new Error(`AI extraction failed (${response.status}).`);
  const data = await response.json();
  const content = data.choices?.[0]?.message?.content || '{"places":[]}';
  const parsed = JSON.parse(content);
  const places = Array.isArray(parsed.places) ? parsed.places.filter(p => p && typeof p.name === 'string' && p.name.trim()).slice(0, 15).map(p => ({ name: p.name.trim(), city: typeof p.city === 'string' ? p.city.trim() : '', category: ['restaurant','cafe','attraction','shop','hotel','other'].includes(p.category) ? p.category : 'other' })) : [];
  return { places, aiEnabled: true };
}

export const handler = async (event, context) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Use POST.' });
  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON body.' }); }
  let captionText = typeof body.captionText === 'string' ? body.captionText.trim() : '';
  let warning = '';
  let embedAvailable = false;
  if (body.url) {
    let url;
    try { url = safeInstagramUrl(body.url); } catch (e) { return json(400, { error: e.message }); }
    try {
      const endpoint = new URL('https://graph.facebook.com/v27.0/instagram_oembed');
      endpoint.searchParams.set('url', url);
      endpoint.searchParams.set('fields', 'html,provider_name,provider_url,type,version,width');
      const metaResponse = await fetch(endpoint, { headers: { 'accept': 'application/json' } });
      const meta = await metaResponse.json();
      if (!metaResponse.ok || meta.error) throw new Error(meta.error?.message || `Instagram returned ${metaResponse.status}.`);
      embedAvailable = true;
      if (!captionText && meta.html) captionText = htmlToText(meta.html);
    } catch (e) {
      warning = 'Instagram did not make caption text available for this link. Paste the caption or place names below.';
    }
  }
  let ai = { places: [], aiEnabled: Boolean(process.env.OPENAI_API_KEY) };
  const key = process.env.OPENAI_API_KEY;
  if (key && captionText) {
    try { ai = await extractWithAI(captionText, process.env); }
    catch (e) { ai = { places: [], aiEnabled: true, warning: 'Could not extract place names automatically. You can still add them below.' }; }
  }
  return json(200, { captionText, places: ai.places || [], aiEnabled: Boolean(key), embedAvailable, warning: warning || ai.warning || '' });
};
