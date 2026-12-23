export function normalizeSearchText(value = '') {
  return String(value)
    .normalize('NFKC')
    .toLocaleLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function tokenSimilarity(left, right) {
  const a = new Set(normalizeSearchText(left).split(/\s+/).filter(Boolean));
  const b = new Set(normalizeSearchText(right).split(/\s+/).filter(Boolean));
  if (!a.size || !b.size) return 0;
  let overlap = 0;
  for (const token of a) if (b.has(token)) overlap++;
  return (2 * overlap) / (a.size + b.size);
}

function resultCategory(result) {
  const text = [
    result.class, result.type, result.category,
    result.osm_key, result.osm_value
  ].filter(Boolean).join(' ').toLowerCase();
  if (/cafe|coffee|tea/.test(text)) return 'cafe';
  if (/restaurant|fast_food|food|bar|pub|biergarten/.test(text)) return 'restaurant';
  if (/hotel|hostel|guest_house|motel|resort|camp_site/.test(text)) return 'hotel';
  if (/shop|supermarket|mall|department_store|clothes|gift/.test(text)) return 'shop';
  if (/tourism|attraction|museum|gallery|historic|monument|castle|viewpoint|theme_park|zoo|aquarium|park|beach/.test(text)) return 'attraction';
  return 'other';
}

function nameScore(requestedName, resultName) {
  const query = normalizeSearchText(requestedName);
  const name = normalizeSearchText(resultName);
  if (!query || !name) return 0;
  if (query === name) return 62;
  if (name.startsWith(query) || query.startsWith(name)) return 50;
  if (name.includes(query) || query.includes(name)) return 44;
  return Math.round(tokenSimilarity(query, name) * 42);
}

export function rankPlaceResults(results, requestedName, locationContext = '', expectedCategory = 'other') {
  const context = normalizeSearchText(locationContext);
  const contextTokens = context.split(/\s+/).filter(token => token.length > 1);
  const ranked = (Array.isArray(results) ? results : []).map(result => {
    const name = result.name || result.display_name?.split(',')[0] || '';
    const display = [result.display_name, result.city, result.state, result.country, result.address]
      .filter(Boolean).join(' ');
    let score = nameScore(requestedName, name);
    if (contextTokens.length) {
      const addressText = normalizeSearchText(display);
      const matched = contextTokens.filter(token => addressText.includes(token)).length;
      score += Math.round((matched / contextTokens.length) * 18);
    }
    const category = resultCategory(result);
    if (expectedCategory && expectedCategory !== 'other') {
      if (category === expectedCategory) score += 14;
      else if (category !== 'other') score -= 15;
    }
    const typeText = [result.class, result.type, result.osm_key, result.osm_value].filter(Boolean).join(' ').toLowerCase();
    if (/highway|street|postcode|administrative|boundary/.test(typeText)) score -= 24;
    if (/place.*(city|town|village|state|country)/.test(typeText)) score -= 22;
    if (Number.isFinite(Number(result.importance))) score += Math.min(3, Number(result.importance) * 3);
    return { ...result, name, matchScore: Math.max(0, Math.min(100, Math.round(score))), matchCategory: category };
  }).filter(result => result.name && Number.isFinite(Number(result.lat)) && Number.isFinite(Number(result.lon)) && result.matchScore >= 16);

  const unique = new Map();
  for (const result of ranked) {
    const key = normalizeSearchText(result.name) + ':' +
      Math.round(Number(result.lat) * 1000) + ':' + Math.round(Number(result.lon) * 1000);
    const previous = unique.get(key);
    if (!previous || result.matchScore > previous.matchScore) unique.set(key, result);
  }
  return [...unique.values()].sort((a, b) => b.matchScore - a.matchScore);
}

export function photonFeatureToResult(feature) {
  const properties = feature?.properties || {};
  const coordinates = feature?.geometry?.coordinates || [];
  const lon = Number(coordinates[0]);
  const lat = Number(coordinates[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const locality = properties.city || properties.town || properties.village || properties.locality || properties.district;
  const addressParts = [
    properties.housenumber && properties.street
      ? properties.housenumber + ' ' + properties.street
      : properties.street,
    locality,
    properties.state,
    properties.postcode,
    properties.country
  ].filter(Boolean);
  const name = properties.name || addressParts[0] || locality || '';
  const displayName = [name, ...addressParts.filter(part => normalizeSearchText(part) !== normalizeSearchText(name))]
    .filter(Boolean).join(', ');
  return {
    name,
    display_name: displayName,
    lat,
    lon,
    class: properties.osm_key || '',
    type: properties.osm_value || properties.type || '',
    osm_key: properties.osm_key || '',
    osm_value: properties.osm_value || '',
    osm_type: properties.osm_type || '',
    osm_id: properties.osm_id || null,
    city: locality || '',
    state: properties.state || '',
    country: properties.country || '',
    photon: true
  };
}
