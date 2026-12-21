import test from 'node:test';
import assert from 'node:assert/strict';
import { isUsefulCaption, safeInstagramUrl, normalizePlaces, extractWithGemini } from '../lib/reel-utils.mjs';

test('Instagram embed placeholder is not treated as a caption', () => {
  assert.equal(isUsefulCaption('View this post on Instagram'), false);
  assert.equal(isUsefulCaption('Instagram photos and videos'), false);
});

test('real captions remain eligible for caption-first extraction', () => {
  assert.equal(isUsefulCaption('Best ramen in Tokyo: try these three shops!'), true);
});

test('safeInstagramUrl accepts Reel links and removes tracking parameters', () => {
  assert.equal(
    safeInstagramUrl('https://www.instagram.com/reel/AbCdEf123/?igsh=abc#comments'),
    'https://www.instagram.com/reel/AbCdEf123/'
  );
});

test('safeInstagramUrl rejects non-Instagram and non-HTTPS URLs', () => {
  assert.throws(() => safeInstagramUrl('https://instagram.com.evil.example/reel/abc/'));
  assert.throws(() => safeInstagramUrl('http://www.instagram.com/reel/abc/'));
});

test('normalizePlaces deduplicates results and limits categories', () => {
  const result = normalizePlaces({ places: [
    { name: 'Cafe A', city: 'Osaka', category: 'cafe' },
    { name: ' cafe   a ', city: 'Osaka', category: 'cafe' },
    { name: 'Castle B', category: 'unknown' }
  ] });
  assert.equal(result.length, 2);
  assert.equal(result[1].category, 'other');
});

test('Gemini receives video using camelCase inlineData and a header API key', async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedOptions = null;
  globalThis.fetch = async (url, options) => {
    capturedUrl = String(url);
    capturedOptions = options;
    return new Response(JSON.stringify({
      candidates: [
        { content: { parts: [
          { text: JSON.stringify({ places: [{ name: 'Test Cafe', city: 'Tokyo', category: 'cafe', context: 'sign visible' }] }) }
        ] } }
      ]
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const places = await extractWithGemini({
      apiKey: 'test-secret',
      model: 'gemini-4-hydrogen',
      text: 'caption text',
      videoBuffer: Buffer.from('fake-video'),
      mimeType: 'video/mp4'
    });
    assert.equal(places[0].name, 'Test Cafe');
    assert.match(capturedUrl, /:generateContent$/);
    assert.equal(capturedOptions.headers['x-goog-api-key'], 'test-secret');
    const body = JSON.parse(capturedOptions.body);
    const videoPart = body.contents[0].parts.find(part => part.inlineData);
    assert.equal(videoPart.inlineData.mimeType, 'video/mp4');
    assert.ok(videoPart.inlineData.data);
    assert.equal(videoPart.inline_data, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
