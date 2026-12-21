import {
  json, requireFirebaseUser, extractWithGemini, extractWithOpenAI, downloadReelVideo
} from '../../lib/reel-utils.mjs';

export const handler = async event => {
  if (event.httpMethod !== 'GET') return json(405, { error: 'Use GET.' });
  try { await requireFirebaseUser(event, process.env); }
  catch (error) { return json(401, { error: error.message }); }

  const runId = event.queryStringParameters?.runId || '';
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(runId)) return json(400, { error: 'Invalid Reel import job.' });
  const env = process.env;
  if (!env.APIFY_API_TOKEN) return json(503, { error: 'Apify is not configured on this site.' });

  try {
    const actorResponse = await fetch(`https://api.apify.com/v2/actor-runs/${encodeURIComponent(runId)}?token=${encodeURIComponent(env.APIFY_API_TOKEN)}`, {
      headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10000)
    });
    const actorData = await actorResponse.json().catch(() => ({}));
    if (!actorResponse.ok) return json(502, { error: 'Could not check the Reel retrieval job.' });
    const run = actorData.data || {};
    if (!['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT'].includes(run.status)) {
      return json(200, { status: 'processing', message: 'Retrieving the Reel video and transcript…' });
    }
    if (run.status !== 'SUCCEEDED' || !run.defaultDatasetId) {
      return json(200, { status: 'failed', error: 'The Reel could not be retrieved. It may be private, deleted, region-restricted or temporarily unavailable.' });
    }

    const dataResponse = await fetch(`https://api.apify.com/v2/datasets/${encodeURIComponent(run.defaultDatasetId)}/items?format=json&clean=true&limit=1&token=${encodeURIComponent(env.APIFY_API_TOKEN)}`, {
      headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10000)
    });
    const items = await dataResponse.json().catch(() => []);
    if (!dataResponse.ok || !Array.isArray(items) || !items.length) {
      return json(200, { status: 'failed', error: 'The extractor finished but did not return any Reel information.' });
    }

    const item = items[0] || {};
    const caption = String(item.caption || item.captionText || item.text || '').trim();
    const transcript = String(item.transcript || item.audioTranscript || '').trim();
    const taggedLocation = String(item.locationName || item.location_name || '').trim();
    const hashtags = Array.isArray(item.hashtags) ? item.hashtags.map(tag => String(tag).replace(/^#/, '')).filter(Boolean).slice(0, 40).join(', ') : '';
    const mentions = Array.isArray(item.mentions) ? item.mentions.map(value => String(value).replace(/^@/, '')).filter(Boolean).slice(0, 25).join(', ') : '';
    const altText = String(item.alt || item.accessibilityCaption || '').trim();
    const creator = String(item.ownerFullName || item.ownerUsername || '').trim();
    const textForAnalysis = [
      caption ? `Caption:\n${caption}` : '',
      transcript ? `Spoken audio transcript:\n${transcript}` : '',
      taggedLocation ? `Instagram tagged location: ${taggedLocation}` : '',
      creator ? `Reel creator: ${creator}` : '',
      hashtags ? `Hashtags: ${hashtags}` : '',
      mentions ? `Tagged or mentioned accounts: ${mentions}` : '',
      altText ? `Video or image accessibility text: ${altText}` : ''
    ].filter(Boolean).join('\n\n');

    const rawVideoUrl = typeof item.downloadedVideo === 'string' && item.downloadedVideo
      ? item.downloadedVideo
      : (typeof item.videoUrl === 'string' ? item.videoUrl : '');
    let videoUrl = rawVideoUrl;
    if (videoUrl) {
      try {
        const candidateUrl = new URL(videoUrl);
        if (candidateUrl.hostname.toLowerCase() === 'api.apify.com' && !candidateUrl.searchParams.has('token')) {
          candidateUrl.searchParams.set('token', env.APIFY_API_TOKEN);
          videoUrl = candidateUrl.toString();
        }
      } catch { videoUrl = ''; }
    }

    let videoBuffer = null;
    let mimeType = 'video/mp4';
    let videoWarning = '';
    if (videoUrl && env.GEMINI_API_KEY) {
      try {
        const downloaded = await downloadReelVideo(videoUrl);
        videoBuffer = downloaded.buffer;
        mimeType = downloaded.mimeType;
      } catch (error) {
        videoWarning = error.message;
      }
    }

    let places = [];
    let extractionError = '';
    if (env.GEMINI_API_KEY && (videoBuffer || textForAnalysis)) {
      try {
        places = await extractWithGemini({
          apiKey: env.GEMINI_API_KEY,
          model: env.GEMINI_MODEL || 'gemini-4-hydrogen',
          text: textForAnalysis,
          videoBuffer,
          mimeType
        });
      } catch (error) { extractionError = error.message; }
    }
    if (!places.length && env.OPENAI_API_KEY && textForAnalysis) {
      try { places = await extractWithOpenAI(textForAnalysis, env); }
      catch (error) { extractionError = extractionError || error.message; }
    }

    const displayText = caption || (transcript ? `Transcript:\n${transcript}` : '');
    let warning = '';
    if (!videoBuffer && videoWarning) warning = `${videoWarning} `;
    if (!env.GEMINI_API_KEY) warning += 'Add GEMINI_API_KEY in Netlify to enable video and transcript analysis. ';
    if (!places.length) warning += extractionError ? `AI analysis could not complete: ${extractionError}` : 'No clear place names were identified. You can paste a caption or add places manually.';

    return json(200, {
      status: 'complete', captionText: displayText, transcriptText: transcript,
      places, aiEnabled: Boolean(env.GEMINI_API_KEY || env.OPENAI_API_KEY),
      videoRetrieved: Boolean(videoUrl), videoAnalyzed: Boolean(videoBuffer && env.GEMINI_API_KEY),
      transcriptAvailable: Boolean(transcript), extractionSource: videoBuffer ? 'video' : (transcript ? 'transcript' : 'caption'),
      taggedLocation, warning: warning.trim()
    });
  } catch (error) {
    console.error('Reel import status failed:', error);
    return json(502, { error: 'The Reel could not be analysed. Please try again or paste its caption manually.' });
  }
};
