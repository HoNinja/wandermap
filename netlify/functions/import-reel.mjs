import { json, isUsefulCaption, safeInstagramUrl, htmlToText } from '../../lib/reel-utils.mjs';

export const handler = async event => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Use POST.' });
  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON body.' }); }

  if (!body.url) {
    const captionText = typeof body.captionText === 'string' ? body.captionText.trim().slice(0, 12000) : '';
    return json(200, {
      status: 'complete',
      captionText,
      places: [],
      aiEnabled: false,
      extractionSource: 'text',
      warning: 'Text is ready for local place suggestions.'
    });
  }

  let reelUrl;
  try { reelUrl = safeInstagramUrl(body.url); }
  catch (error) { return json(400, { error: error.message }); }

  let captionText = typeof body.captionText === 'string' ? body.captionText.trim().slice(0, 12000) : '';
  try {
    const endpoint = new URL('https://graph.facebook.com/v27.0/instagram_oembed');
    endpoint.searchParams.set('url', reelUrl);
    endpoint.searchParams.set('fields', 'html,provider_name,provider_url,type,version,width');
    const response = await fetch(endpoint, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(8000)
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok && !data.error && !captionText && data.html) captionText = htmlToText(data.html);
  } catch (error) {
    console.info('Public Instagram embed metadata was unavailable:', error.message);
  }

  const usefulCaption = isUsefulCaption(captionText) ? captionText : '';
  return json(200, {
    status: 'complete',
    captionText: usefulCaption,
    places: [],
    aiEnabled: false,
    extractionSource: usefulCaption ? 'public-embed' : 'link',
    warning: usefulCaption
      ? 'Public caption information was found. Use Find places or select a video file for deeper on-device analysis.'
      : 'Instagram did not expose a usable caption or video through its public embed response. Choose a video file already on your device for local analysis.'
  });
};
