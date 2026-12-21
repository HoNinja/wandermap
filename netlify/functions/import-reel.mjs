import {
  json, isUsefulCaption, safeInstagramUrl, requireFirebaseUser,
  extractWithGemini, extractWithOpenAI
} from '../../lib/reel-utils.mjs';

function decodeEntities(value = '') {
  return String(value)
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}
function htmlToText(html = '') {
  return decodeEntities(String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<\/(p|div|blockquote|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[\t\r ]+/g, ' ').replace(/\n\s+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function tryCaptionExtraction(captionText, env) {
  if (!isUsefulCaption(captionText)) return [];
  if (env.GEMINI_API_KEY) {
    try { return await extractWithGemini({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL || 'gemini-4-hydrogen', text: captionText }); }
    catch (error) { console.warn('Gemini caption extraction failed:', error.message); }
  }
  if (env.OPENAI_API_KEY) {
    try { return await extractWithOpenAI(captionText, env); }
    catch (error) { console.warn('OpenAI caption extraction failed:', error.message); }
  }
  return [];
}

export const handler = async event => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Use POST.' });
  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON body.' }); }

  try { await requireFirebaseUser(event, process.env); }
  catch (error) { return json(401, { error: error.message }); }

  const env = process.env;
  let captionText = typeof body.captionText === 'string' ? body.captionText.trim() : '';

  // Manual caption/text extraction path.
  if (!body.url) {
    if (!captionText) return json(400, { error: 'Paste a caption or an Instagram link first.' });
    try {
      const places = env.GEMINI_API_KEY
        ? await extractWithGemini({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL || 'gemini-4-hydrogen', text: captionText })
        : await extractWithOpenAI(captionText, env);
      return json(200, { status: 'complete', captionText, places, aiEnabled: Boolean(env.GEMINI_API_KEY || env.OPENAI_API_KEY), extractionSource: 'text' });
    } catch (error) {
      return json(502, { error: `Could not analyse that text: ${error.message}` });
    }
  }

  let reelUrl;
  try { reelUrl = safeInstagramUrl(body.url); }
  catch (error) { return json(400, { error: error.message }); }

  // First try Meta's official embed endpoint. It frequently returns only an embed placeholder,
  // which is deliberately not treated as a real caption.
  try {
    const endpoint = new URL('https://graph.facebook.com/v27.0/instagram_oembed');
    endpoint.searchParams.set('url', reelUrl);
    endpoint.searchParams.set('fields', 'html,provider_name,provider_url,type,version,width');
    const metaResponse = await fetch(endpoint, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    const meta = await metaResponse.json().catch(() => ({}));
    if (metaResponse.ok && !meta.error && !captionText && meta.html) captionText = htmlToText(meta.html);
  } catch (error) {
    console.info('Meta oEmbed did not return usable metadata:', error.message);
  }

  // If the caption itself identifies places, finish without launching a video job.
  if (isUsefulCaption(captionText)) {
    const places = await tryCaptionExtraction(captionText, env);
    if (places.length) {
      return json(200, { status: 'complete', captionText, places, aiEnabled: true, extractionSource: 'caption', videoAnalyzed: false });
    }
  }

  if (env.ENABLE_APIFY_REEL_EXTRACTION !== 'true' || !env.APIFY_API_TOKEN) {
    return json(200, {
      status: 'complete', captionText: isUsefulCaption(captionText) ? captionText : '', places: [], aiEnabled: Boolean(env.GEMINI_API_KEY || env.OPENAI_API_KEY),
      warning: 'The caption did not identify any places. To enable the optional third-party public-Reel fallback, set ENABLE_APIFY_REEL_EXTRACTION=true and add APIFY_API_TOKEN in Netlify.'
    });
  }

  // Start an asynchronous Apify job; the browser polls the status endpoint so a long scrape
  // does not exceed Netlify's synchronous function time limit.
  try {
    const actorId = (env.APIFY_ACTOR_ID || 'apify~instagram-reel-scraper').replace('/', '~');
    const startResponse = await fetch(`https://api.apify.com/v2/acts/${encodeURIComponent(actorId)}/runs?token=${encodeURIComponent(env.APIFY_API_TOKEN)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: [reelUrl], includeTranscript: true, includeDownloadedVideo: true }),
      signal: AbortSignal.timeout(12000)
    });
    const startData = await startResponse.json().catch(() => ({}));
    const runId = startData.data?.id;
    if (!startResponse.ok || !runId) {
      const detail = startData.error?.message || startData.message || `Apify returned ${startResponse.status}`;
      return json(502, { error: `The Reel extractor could not start: ${detail}` });
    }
    return json(202, {
      status: 'processing', runId,
      captionText: isUsefulCaption(captionText) ? captionText : '',
      aiEnabled: Boolean(env.GEMINI_API_KEY || env.OPENAI_API_KEY),
      message: 'Caption was not enough. Retrieving the publicly accessible Reel video and transcript…'
    });
  } catch (error) {
    console.error('Apify job start failed:', error);
    return json(502, { error: 'Could not start the third-party Reel retrieval. Check the Apify token and try again.' });
  }
};
