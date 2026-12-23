import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSearchText, photonFeatureToResult, rankPlaceResults } from '../lib/place-search.mjs';

test('normalisation preserves Chinese and Japanese characters', () => {
  assert.equal(normalizeSearchText('繁體中文 京都 東京'), '繁體中文 京都 東京');
  assert.equal(normalizeSearchText('Café de Paris'), 'cafe de paris');
});

test('ranking favours the requested business in the supplied city', () => {
  const results = [
    { name: 'Sakura Cafe', display_name: 'Sakura Cafe, Osaka, Japan', lat: 34.7, lon: 135.5, class: 'amenity', type: 'cafe' },
    { name: 'Sakura Cafe', display_name: 'Sakura Cafe, Seoul, South Korea', lat: 37.5, lon: 127.0, class: 'amenity', type: 'cafe' }
  ];
  const ranked = rankPlaceResults(results, 'Sakura Cafe', 'Osaka, Japan', 'cafe');
  assert.equal(ranked[0].display_name.includes('Osaka'), true);
});

test('ranking rewards a category match and penalises non-business features', () => {
  const results = [
    { name: 'Blue Bottle', display_name: 'Blue Bottle, Tokyo, Japan', lat: 35.6, lon: 139.7, class: 'amenity', type: 'cafe' },
    { name: 'Blue Bottle Street', display_name: 'Blue Bottle Street, Tokyo, Japan', lat: 35.6, lon: 139.8, class: 'highway', type: 'residential' }
  ];
  const ranked = rankPlaceResults(results, 'Blue Bottle', 'Tokyo, Japan', 'cafe');
  assert.equal(ranked[0].type, 'cafe');
});

test('Photon features are converted to the app geocoder result shape', () => {
  const result = photonFeatureToResult({
    geometry: { type: 'Point', coordinates: [139.7, 35.6] },
    properties: { name: 'Nishiki Market', osm_key: 'amenity', osm_value: 'marketplace', city: 'Kyoto', country: 'Japan' }
  });
  assert.equal(result.name, 'Nishiki Market');
  assert.equal(result.lat, 35.6);
  assert.equal(result.lon, 139.7);
  assert.match(result.display_name, /Kyoto, Japan/);
  assert.equal(result.photon, true);
});

test('Photon feature without valid coordinates is ignored', () => {
  assert.equal(photonFeatureToResult({ properties: { name: 'Unknown' }, geometry: { coordinates: [] } }), null);
});
