import { createVerify } from 'node:crypto';

const CATEGORIES = new Set(['restaurant', 'cafe', 'attraction', 'shop', 'hotel', 'other']);
let firebaseCertCache = { certs: null, expiresAt: 0 };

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
  const text = String(value).replace(/\s+/g, ' ').trim();
  if (text.length < 12) return false;
  if (/^(view this post on instagram|see this post on instagram|instagram photos and videos|log in to instagram|sign up to see photos and videos)\.?$/i.test(text)) return false;
  if (/view this post on instagram/i.test(text) && text.length < 80) return false;
  return true;
}

export function safeInstagramUrl(raw) {
  let url;
  try { url = new URL(String(raw)); } catch { throw new Error('Please use a valid Instagram Reel, post or video URL.'); }
  const hosts = new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com', 'instagr.am', 'www.instagr.am']);
  if (url.protocol !== 'https:' || !hosts.has(url.hostname.toLowerCase()) || !/^\/(reel|p|tv)\//i.test(url.pathname)) {
    throw new Error('Please use a public Instagram Reel, post or video URL.');
  }
  url.search = '';
  url.hash = '';
  return url.toString();
}

async function getFirebaseCerts() {
  if (firebaseCertCache.certs && firebaseCertCache.expiresAt > Date.now()) return firebaseCertCache.certs;
  const response = await fetch('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com');
  if (!response.ok) throw new Error('Could not verify Firebase sign-in. Please try again.');
  const certs = await response.json();
  const cacheControl = response.headers.get('cache-control') || '';
  const maxAge = Number(cacheControl.match(/max-age=(\d+)/i)?.[1] || 1800);
  firebaseCertCache = { certs, expiresAt: Date.now() + Math.max(60, maxAge) * 1000 };
  return certs;
}

export async function requireFirebaseUser(event, env = process.env) {
  const header = event.headers?.authorization || event.headers?.Authorization || '';
  const token = /^Bearer\s+(.+)$/i.exec(header)?.[1];
  if (!token) throw new Error('Sign in with Google before using automatic Reel analysis.');

  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Your sign-in session is invalid. Sign in again.');

  let jwtHeader;
  let payload;
  try {
    jwtHeader = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    throw new Error('Your sign-in session is invalid. Sign in again.');
  }
  const projectId = env.FIREBASE_PROJECT_ID || 'my-wandermap';
  const now = Math.floor(Date.now() / 1000);
  if (jwtHeader.alg !== 'RS256' || !jwtHeader.kid || payload.aud !== projectId || payload.iss !== `https://securetoken.google.com/${projectId}` || !payload.sub || !Number.isFinite(Number(payload.exp)) || !Number.isFinite(Number(payload.iat)) || Number(payload.exp) <= now || Number(payload.iat) > now + 60) {
    throw new Error('Your sign-in session has expired or belongs to a different Firebase project. Sign in again.');
  }

  const certs = await getFirebaseCerts();
  const cert = certs[jwtHeader.kid];
  if (!cert) throw new Error('Firebase signing key was not recognised. Please try again.');
  const verifier = createVerify('RSA-SHA256');
  verifier.update(`${parts[0]}.${parts[1]}`);
  verifier.end();
  if (!verifier.verify(cert, parts[2], 'base64url')) throw new Error('Your sign-in session could not be verified. Sign in again.');
  return payload;
}

export function normalizePlaces(parsed) {
  const source = Array.isArray(parsed?.places) ? parsed.places : [];
  const seen = new Set();
  return source.filter(item => item && typeof item.name === 'string' && item.name.trim())
    .map(item => ({
      name: item.name.trim().slice(0, 120),
      city: typeof item.city === 'string' ? item.city.trim().slice(0, 100) : '',
      category: CATEGORIES.has(item.category) ? item.category : 'other',
      context: typeof item.context === 'string' ? item.context.trim().slice(0, 180) : ''
    }))
    .filter(item => {
      const key = item.name.toLowerCase().replace(/\s+/g, ' ');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 15);
}

const responseSchema = {
  type: 'OBJECT',
  properties: {
    places: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING' },
          city: { type: 'STRING' },
          category: { type: 'STRING', enum: ['restaurant', 'cafe', 'attraction', 'shop', 'hotel', 'other'] },
          context: { type: 'STRING' }
        },
        required: ['name', 'category']
      }
    }
  },
  required: ['places']
};

function extractGeminiText(data) {
  const text = (data?.candidates?.[0]?.content?.parts || []).map(part => part.text || '').join('\n').trim();
  if (!text) throw new Error('The video analysis service returned no place information.');
  const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  return normalizePlaces(JSON.parse(cleaned));
}

export async function extractWithGemini({ apiKey, model = 'gemini-4-hydrogen', text = '', videoBuffer = null, mimeType = 'video/mp4' }) {
  if (!apiKey) return [];
  const prompt = [
    'You are extracting travel destinations from an Instagram travel Reel for a personal bookmark map.',
    'Identify named real-world restaurants, cafes, attractions, shops, hotels, markets, landmarks, and other visitor locations that are actually shown, named on screen, tagged, or discussed in the supplied Reel or text.',
    'Use both speech/audio and visible text in the video. Read signs, subtitles, venue names, and location labels when legible.',
    'Do not invent businesses. Do not guess a city or country unless supported by the content. If a location name is uncertain, omit it.',
    'Return up to 15 unique places, with category from restaurant, cafe, attraction, shop, hotel, other. Put the best supported city/area in city, and a short clue in context.',
    'Return only the JSON structure requested by the response schema.'
  ].join(' ');
  const parts = [{ text: `${prompt}\n\nAvailable caption, transcript and tagged-location information:\n${String(text).slice(0, 20000) || '(none)'}` }];
  if (videoBuffer) parts.push({ inlineData: { mimeType, data: videoBuffer.toString('base64') } });

  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: { responseMimeType: 'application/json', responseSchema, temperature: 0.1, maxOutputTokens: 3000 }
    }),
    signal: AbortSignal.timeout(25000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || `Gemini analysis failed (${response.status}).`);
  return extractGeminiText(data);
}

export async function extractWithOpenAI(text, env = process.env) {
  if (!env.OPENAI_API_KEY || !String(text || '').trim()) return [];
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.OPENAI_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: env.OPENAI_MODEL || 'gpt-4.1-mini',
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: 'Extract real-world places explicitly named or clearly discussed in the supplied travel Reel caption/transcript. Return JSON only: {"places":[{"name":"...","city":"","category":"restaurant|cafe|attraction|shop|hotel|other","context":""}]}. Do not invent places. Deduplicate. Leave unknown city blank.' },
        { role: 'user', content: String(text).slice(0, 20000) }
      ],
      temperature: 0.1
    }),
    signal: AbortSignal.timeout(20000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || `OpenAI extraction failed (${response.status}).`);
  const content = data.choices?.[0]?.message?.content || '{"places":[]}';
  return normalizePlaces(JSON.parse(content));
}

export async function downloadReelVideo(videoUrl) {
  let url;
  try { url = new URL(videoUrl); } catch { throw new Error('The extractor did not return a valid video URL.'); }
  const host = url.hostname.toLowerCase();
  const allowed = host === 'api.apify.com' || host.endsWith('.apifyusercontent.com') || host.endsWith('.cdninstagram.com') || host.endsWith('.fbcdn.net') || host.endsWith('.cdnfacebook.net') || host.endsWith('.cdnfacebook.com');
  if (url.protocol !== 'https:' || !allowed || url.username || url.password) throw new Error('The returned video host is not supported.');

  const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(18000) });
  if (!response.ok) throw new Error(`Could not retrieve the Reel video (${response.status}).`);
  const finalUrl = new URL(response.url);
  const finalHost = finalUrl.hostname.toLowerCase();
  if (!(finalHost === 'api.apify.com' || finalHost.endsWith('.apifyusercontent.com') || finalHost.endsWith('.cdninstagram.com') || finalHost.endsWith('.fbcdn.net') || finalHost.endsWith('.cdnfacebook.net') || finalHost.endsWith('.cdnfacebook.com'))) {
    throw new Error('The video redirected to an unsupported host.');
  }
  const maxBytes = 12 * 1024 * 1024;
  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (declaredLength > maxBytes) throw new Error('The Reel video is too large for direct analysis. Its transcript will still be analysed when available.');

  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    const buffer = Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) throw new Error('The Reel video is too large for direct analysis. Its transcript will still be analysed when available.');
    chunks.push(buffer);
  }
  const mimeType = (response.headers.get('content-type') || 'video/mp4').split(';')[0].trim();
  if (!mimeType.startsWith('video/')) throw new Error('The retrieved Reel file was not a supported video.');
  return { buffer: Buffer.concat(chunks), mimeType };
}
