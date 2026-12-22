import test from 'node:test';
import assert from 'node:assert/strict';
import { isUsefulCaption, safeInstagramUrl, htmlToText } from '../lib/reel-utils.mjs';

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

test('HTML embed placeholder text is extracted and still rejected as a caption', () => {
  const value = htmlToText('<blockquote>View this post on Instagram</blockquote>');
  assert.equal(value, 'View this post on Instagram');
  assert.equal(isUsefulCaption(value), false);
});

test('HTML entity decoding and block boundaries work', () => {
  assert.equal(htmlToText('<p>Tokyo &amp; Osaka</p><p>Food spots</p>'), 'Tokyo & Osaka\nFood spots');
});
