/* WanderMap — cloud-synced placebook with shared maps and role-based access. */
import { firebaseConfigured, auth, db, fb } from './firebase.js';
import { analyzeVideoFile, analyzeImageFiles } from './video-analysis.js?v=20261222-trad-ocr';
import { normalizeSearchText, rankPlaceResults, photonFeatureToResult } from './lib/place-search.mjs?v=20261223-smart-search';

const STORE_KEY = 'wandermap_places_v1';
const COLLECTION_KEY = 'wandermap_collections_v1';
const DEFAULT_COLLECTIONS = ['Unsorted', 'Japan', 'Korea', 'Taiwan', 'Europe'];
const CATEGORY = {
  restaurant: { label: 'Restaurant', icon: '🍜' }, cafe: { label: 'Café', icon: '☕' },
  attraction: { label: 'Attraction', icon: '✦' }, shop: { label: 'Shop', icon: '⌑' },
  hotel: { label: 'Hotel', icon: '⌂' }, other: { label: 'Other', icon: '⌖' }
};

let places = loadJson(STORE_KEY, []);
let collections = loadJson(COLLECTION_KEY, DEFAULT_COLLECTIONS);
let activeFilter = 'all';
let selectedPlaceId = null;
let editingPlaceId = null;
let map = null;
let markerLayer = null;
let mapReady = false;
let lastToastTimer;
let user = null;
let maps = [];
let activeMapId = null;
let activeMapName = 'My places';
let activeRole = 'local';
let membershipUnsubscribe = null;
let placeUnsubscribe = null;
let collectionUnsubscribe = null;
let membersUnsubscribe = null;
let membersCache = [];
let currentReelUrl = '';
let geocodeQueue = Promise.resolve();
let pendingInvite = null;
let authUserBeingHandled = '';

function loadJson(key, fallback) { try { const value = JSON.parse(localStorage.getItem(key)); return value ?? fallback; } catch { return fallback; } }
function saveState() {
  // Keep the device-only workspace separate from signed-in cloud maps. This prevents one
  // account's cloud map from being shown or migrated into another account after sign-out.
  if (isCloudActive()) return;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(places));
    localStorage.setItem(COLLECTION_KEY, JSON.stringify(collections));
  } catch (error) { console.warn('Local cache could not be updated:', error); }
}
function esc(value = '') { return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function norm(value = '') { return normalizeSearchText(value); }
function uid() { return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`; }
function toast(message) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(lastToastTimer);
  lastToastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}
function explainError(error) {
  const code = error?.code || '';
  if (code.includes('permission-denied')) return 'Firebase blocked this action. Check that the WanderMap Firestore rules have been published.';
  if (code.includes('unauthorized-domain')) return 'This website domain is not authorised in Firebase Authentication. Add your Netlify domain in Firebase settings.';
  if (code.includes('popup-blocked')) return 'The sign-in pop-up was blocked. Try the sign-in button again.';
  if (code.includes('network-request-failed')) return 'Network connection failed. Check your connection and try again.';
  return error?.message || 'Something went wrong. Please try again.';
}
function openModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.add('open'); el.setAttribute('aria-hidden','false'); document.body.style.overflow='hidden';
}
function closeModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('open'); el.setAttribute('aria-hidden','true');
  if (id === 'shareModal' && membersUnsubscribe) { membersUnsubscribe(); membersUnsubscribe = null; }
  if (!document.querySelector('.modal-backdrop.open')) document.body.style.overflow='';
}
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(screen => screen.classList.toggle('active', screen.id === id));
  document.querySelectorAll('.nav-item[data-screen]').forEach(button => button.classList.toggle('active', button.dataset.screen === id));
  if (id === 'mapScreen') setTimeout(() => { if (map) map.invalidateSize(); }, 100);
  if (id === 'savedScreen') renderSaved();
  if (id === 'collectionsScreen') renderCollections();
}
function isCloudActive() { return Boolean(firebaseConfigured && db && user && activeMapId); }
function canEdit() {
  if (firebaseConfigured && user && !activeMapId) return false;
  return !isCloudActive() || activeRole === 'owner' || activeRole === 'editor';
}
function isOwner() { return isCloudActive() && activeRole === 'owner'; }

// ---------- Map and place rendering ----------
function initMap() {
  if (!window.L) {
    document.getElementById('map').innerHTML = '<div class="empty-state">The map library could not load. Check your internet connection.</div>';
    return;
  }
  map = L.map('map', { zoomControl: false, scrollWheelZoom: true }).setView([27,8],2);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
  }).addTo(map);
  L.control.zoom({position:'bottomright'}).addTo(map);
  markerLayer = L.layerGroup().addTo(map); mapReady = true; renderMap();
}
function markerIcon(category) {
  const symbol = CATEGORY[category]?.icon || '⌖';
  return L.divIcon({ className:'', html:`<div class="custom-marker ${esc(category)}"><span>${symbol}</span></div>`, iconSize:[34,34], iconAnchor:[17,30], popupAnchor:[0,-28] });
}
function renderMap() {
  const filtered = places.filter(place => activeFilter === 'all' || place.category === activeFilter);
  document.getElementById('allCount').textContent = places.length;
  document.getElementById('sideCount').textContent = places.length;
  document.getElementById('mapPlaceCount').textContent = places.length;
  document.getElementById('mapEmpty').classList.toggle('hidden', places.length > 0);
  if (!mapReady) return;
  markerLayer.clearLayers();
  filtered.forEach(place => {
    if (typeof place.lat !== 'number' || typeof place.lng !== 'number') return;
    const marker = L.marker([place.lat,place.lng], {icon:markerIcon(place.category)});
    marker.on('click', () => showPlaceDetail(place.id)); marker.addTo(markerLayer);
  });
  if (places.length && !map._didFit) { fitPlaces(); map._didFit = true; }
  renderMapList();
}
function fitPlaces() {
  const valid = places.filter(place => typeof place.lat === 'number' && typeof place.lng === 'number');
  if (!map || !valid.length) return;
  if (valid.length === 1) map.setView([valid[0].lat,valid[0].lng],13);
  else map.fitBounds(L.latLngBounds(valid.map(place => [place.lat,place.lng])).pad(.18), {maxZoom:12});
}
function renderMapList() {
  const queryText = norm(document.getElementById('mapSearch').value);
  const list = places.filter(place => !queryText || norm(`${place.name} ${place.address} ${place.collection}`).includes(queryText)).slice(0,12);
  document.getElementById('mapPlaceList').innerHTML = list.length ? list.map(placeRowHtml).join('') : '<div class="empty-list">No saved places yet.<br>Import a Reel to start collecting.</div>';
  document.querySelectorAll('#mapPlaceList [data-place-id]').forEach(el => el.addEventListener('click', () => {
    const place = places.find(item => item.id === el.dataset.placeId);
    if (place && map) { map.setView([place.lat,place.lng],15); showPlaceDetail(place.id); }
  }));
}
function placeRowHtml(place) {
  const category = CATEGORY[place.category] || CATEGORY.other;
  return `<div class="place-row" data-place-id="${esc(place.id)}"><div class="place-icon ${esc(place.category)}">${category.icon}</div><div class="place-row-main"><strong>${esc(place.name)}</strong><small>${esc(place.address || place.collection || category.label)}</small></div><span class="place-arrow">↗</span></div>`;
}
function renderSaved() {
  const search = norm(document.getElementById('savedSearch').value), category = document.getElementById('savedCategory').value;
  const filtered = places.filter(place => (category === 'all' || place.category === category) && (!search || norm(`${place.name} ${place.address} ${place.notes} ${place.collection}`).includes(search)));
  document.getElementById('savedGrid').innerHTML = filtered.length ? filtered.map(place => {
    const categoryInfo = CATEGORY[place.category] || CATEGORY.other;
    return `<article class="saved-card" data-place-id="${esc(place.id)}"><div class="saved-card-top"><div class="place-icon ${esc(place.category)}">${categoryInfo.icon}</div><span class="category-label">${esc(categoryInfo.label)}</span></div><h3>${esc(place.name)}</h3><p>${esc(place.address || 'Location saved')}</p><p class="saved-card-collection">${esc(place.collection || 'Unsorted')}</p></article>`;
  }).join('') : '<div class="empty-state">No places found. Import a Reel or add a place to your map.</div>';
  document.querySelectorAll('#savedGrid [data-place-id]').forEach(el => el.addEventListener('click', () => showPlaceDetail(el.dataset.placeId)));
}
function renderCollections() {
  const counts = Object.fromEntries(collections.map(name => [name, places.filter(place => place.collection === name).length]));
  document.getElementById('collectionsGrid').innerHTML = collections.map((name,index) =>
    `<article class="collection-card"><div><span class="collection-symbol">${['✳','◈','✦','⌁','◇'][index%5]}</span><h3>${esc(name)}</h3><p>${counts[name]||0} saved ${(counts[name]||0)===1?'place':'places'}</p></div><button data-collection="${esc(name)}">View places →</button></article>`
  ).join('') + (canEdit() ? '<article class="collection-card"><div><span class="collection-symbol">＋</span><h3>Make a new list</h3><p>Organise your next adventure.</p></div><button id="collectionCardAdd">Create collection →</button></article>' : '');
  document.querySelectorAll('[data-collection]').forEach(el => el.addEventListener('click', () => {
    showScreen('savedScreen'); document.getElementById('savedSearch').value = el.dataset.collection; renderSaved();
  }));
  document.getElementById('collectionCardAdd')?.addEventListener('click', () => openModal('collectionModal'));
  document.getElementById('newCollectionBtn').disabled = !canEdit();
}
function refreshCollectionSelect() {
  const select = document.getElementById('placeCollection');
  select.innerHTML = collections.map(name => `<option value="${esc(name)}">${esc(name)}</option>`).join('');
}
function showPlaceDetail(id) {
  const place = places.find(item => item.id === id); if (!place) return;
  selectedPlaceId = id;
  document.getElementById('detailTitle').textContent = place.name;
  document.getElementById('detailCategory').textContent = (CATEGORY[place.category] || CATEGORY.other).label.toUpperCase();
  document.getElementById('detailAddress').textContent = place.address || '';
  document.getElementById('detailNotes').textContent = place.notes || 'No notes yet.';
  document.getElementById('detailCollection').textContent = `Collection · ${place.collection || 'Unsorted'} · ${activeRole === 'local' ? 'Saved on this device' : `${activeRole} access`}`;
  document.getElementById('directionsLink').href = `https://www.google.com/maps/dir/?api=1&destination=${place.lat},${place.lng}`;
  const source = document.getElementById('sourceLink');
  if (/^https?:\/\//i.test(place.sourceUrl || '')) { source.href = place.sourceUrl; source.style.display = 'inline-flex'; }
  else source.style.display = 'none';
  document.getElementById('editPlaceBtn').hidden = !canEdit();
  document.getElementById('deletePlaceBtn').hidden = !canEdit();
  openModal('detailModal');
}
function makePlace(data, geo) {
  return {
    id: uid(), name: String(geo.name || data.name).trim(), category: data.category || 'other',
    address: geo.display_name || [data.city].filter(Boolean).join(''),
    lat: Number(geo.lat), lng: Number(geo.lon), collection: data.collection || 'Unsorted',
    notes: data.notes || '', sourceUrl: data.sourceUrl || '', createdAt: new Date().toISOString()
  };
}
function isDuplicate(candidate) {
  const candidateName = norm(candidate.name);
  return places.find(place => norm(place.name) === candidateName && (
    (Math.abs(Number(place.lat)-Number(candidate.lat)) < .002 && Math.abs(Number(place.lng)-Number(candidate.lng)) < .002) ||
    norm(place.address) === norm(candidate.address)
  ));
}
async function writePlaceCloud(place) {
  if (!isCloudActive()) return;
  await fb.setDoc(fb.doc(db,'maps',activeMapId,'places',place.id), place);
}
async function savePlace(candidate) {
  if (!canEdit()) { toast('This is a view-only map. Ask its owner for edit access.'); return null; }
  const duplicate = isDuplicate(candidate);
  if (duplicate) { toast(`Already saved: ${duplicate.name}`); return duplicate; }
  places.unshift(candidate); saveState(); renderMap(); renderSaved(); renderCollections();
  try {
    await writePlaceCloud(candidate);
    toast(`Saved ${candidate.name} to ${activeMapName}`);
    return candidate;
  } catch (error) {
    places = places.filter(place => place.id !== candidate.id); saveState(); renderMap(); renderSaved(); renderCollections();
    toast(explainError(error)); return null;
  }
}
async function deleteSelectedPlace() {
  if (!selectedPlaceId || !canEdit()) return;
  const id = selectedPlaceId;
  const removed = places.find(place => place.id === id);
  places = places.filter(place => place.id !== id); saveState(); renderMap(); renderSaved(); renderCollections(); closeModal('detailModal');
  try {
    if (isCloudActive()) await fb.deleteDoc(fb.doc(db,'maps',activeMapId,'places',id));
    toast('Place removed from your map.');
  } catch (error) {
    if (removed) places.unshift(removed);
    saveState(); renderMap(); renderSaved(); renderCollections();
    toast(explainError(error));
  }
}
const GEOCODE_CACHE_KEY = 'wandermap_geocode_cache_v2';
const GEOCODE_CACHE_TTL = 30 * 24 * 60 * 60 * 1000;
const GEOCODE_CACHE_LIMIT = 80;

function readGeocodeCache() {
  try { return JSON.parse(localStorage.getItem(GEOCODE_CACHE_KEY) || '{}') || {}; }
  catch { return {}; }
}
function getGeocodeCache(provider, query) {
  const cache = readGeocodeCache();
  const entry = cache[provider + ':' + norm(query)];
  if (!entry || Date.now() - entry.savedAt > GEOCODE_CACHE_TTL) return null;
  return entry.results;
}
function setGeocodeCache(provider, query, results) {
  try {
    const cache = readGeocodeCache();
    cache[provider + ':' + norm(query)] = { savedAt: Date.now(), results };
    const recent = Object.entries(cache).sort((a, b) => b[1].savedAt - a[1].savedAt).slice(0, GEOCODE_CACHE_LIMIT);
    localStorage.setItem(GEOCODE_CACHE_KEY, JSON.stringify(Object.fromEntries(recent)));
  } catch (error) { console.warn('Place-search cache could not be saved:', error); }
}
async function fetchNominatim(queryText) {
  const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=8&q=' + encodeURIComponent(queryText);
  const response = await fetch(url, { headers: { 'Accept-Language': navigator.language || 'en' } });
  if (!response.ok) throw new Error('OpenStreetMap search is temporarily unavailable.');
  return response.json();
}
async function fetchPhoton(queryText) {
  const language = (navigator.language || 'en').split('-')[0];
  const url = 'https://photon.komoot.io/api/?limit=8&lang=' + encodeURIComponent(language) + '&q=' + encodeURIComponent(queryText);
  const response = await fetch(url);
  if (!response.ok) throw new Error('The alternative place search is temporarily unavailable.');
  const data = await response.json();
  return (data.features || []).map(photonFeatureToResult).filter(Boolean);
}
function geocodeThrottled(provider, queryText) {
  const cached = getGeocodeCache(provider, queryText);
  if (cached) return Promise.resolve(cached);
  const run = geocodeQueue.then(async () => {
    const again = getGeocodeCache(provider, queryText);
    if (again) return again;
    const results = provider === 'photon' ? await fetchPhoton(queryText) : await fetchNominatim(queryText);
    setGeocodeCache(provider, queryText, results);
    return results;
  });
  // Both public services are shared infrastructure. Keep requests serial and
  // at least 1.1 seconds apart, and let the cache satisfy repeat searches.
  geocodeQueue = run.catch(() => {}).then(() => new Promise(resolve => setTimeout(resolve, 1100)));
  return run;
}
async function searchPlaceMatches(name, locationContext = '', category = 'other') {
  const query = [name, locationContext].filter(Boolean).join(', ');
  let primary = [];
  let primaryError = null;
  try { primary = await geocodeThrottled('nominatim', query); }
  catch (error) { primaryError = error; }

  let ranked = rankPlaceResults(primary, name, locationContext, category);
  // Photon is an occasional fallback: use it only when Nominatim has no
  // plausible result or its best result scores weakly.
  if (!ranked.length || ranked[0].matchScore < 55) {
    try {
      const alternative = await geocodeThrottled('photon', query);
      ranked = rankPlaceResults([...primary, ...alternative], name, locationContext, category);
    } catch (error) {
      if (!ranked.length && primaryError) throw primaryError;
      if (!ranked.length) throw error;
    }
  }
  return ranked.slice(0, 8);
}
function googleMapsSearchUrl(name, address = '') {
  const query = [name, address].filter(Boolean).join(', ');
  return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(query);
}
function renderGeoOptions(container, results, data, keepImporterOpen = false) {
  container.innerHTML = '';
  if (!results.length) {
    container.innerHTML = '<div class="empty-list">No likely match found. Add a city or country to narrow the search, or compare the name in Google Maps.</div>';
    const link = document.createElement('a');
    link.className = 'google-maps-compare';
    link.href = googleMapsSearchUrl(data.name, data.searchContext || data.city || '');
    link.target = '_blank'; link.rel = 'noopener noreferrer';
    link.textContent = 'Search this name in Google Maps ↗';
    container.appendChild(link);
    return;
  }
  results.forEach(geo => {
    const item = document.createElement('div');
    item.className = 'result-option-item';
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'result-option';
    const confidence = geo.matchScore >= 72 ? 'Strong name and location match' : geo.matchScore >= 48 ? 'Possible match · check the address' : 'Weak match · verify carefully';
    button.innerHTML = '<span><strong>' + esc(geo.name || geo.display_name.split(',')[0]) + '</strong><small>' + esc(geo.display_name) + '</small><small class="match-confidence">' + esc(confidence) + (geo.photon ? ' · Photon fallback' : ' · OpenStreetMap') + '</small></span><span>＋</span>';
    button.addEventListener('click', async () => {
      const place = makePlace(data, geo);
      const saved = await savePlace(place);
      if (saved && keepImporterOpen) container.innerHTML = '<div class="import-status">✓ ' + esc(saved.name) + ' saved to your map. You can find another place from this Reel.</div>';
      else if (saved) { closeModal('placeModal'); document.getElementById('manualResults').innerHTML = ''; }
      if (saved && map) { map.setView([saved.lat, saved.lng], 15); map._didFit = true; }
    });
    const compare = document.createElement('a');
    compare.className = 'google-maps-compare';
    compare.href = googleMapsSearchUrl(geo.name || data.name, geo.display_name);
    compare.target = '_blank'; compare.rel = 'noopener noreferrer';
    compare.textContent = 'Compare in Google Maps ↗';
    item.append(button, compare);
    container.appendChild(item);
  });
}

// ---------- Manual add and edit ----------
document.getElementById('placeForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (!canEdit()) { toast('You only have view access to this map.'); return; }
  const data = {
    name: document.getElementById('placeName').value.trim(),
    city: document.getElementById('placeCity').value.trim(),
    category: document.getElementById('placeCategory').value,
    collection: document.getElementById('placeCollection').value,
    notes: document.getElementById('placeNotes').value,
    sourceUrl: document.getElementById('placeSource').value
  };
  if (editingPlaceId) {
    const existing = places.find(place => place.id === editingPlaceId);
    if (!existing) return;
    const updated = {...existing, name:data.name, category:data.category, collection:data.collection, notes:data.notes, sourceUrl:data.sourceUrl, updatedAt:new Date().toISOString()};
    const previous = existing;
    places = places.map(place => place.id === editingPlaceId ? updated : place); saveState(); renderMap(); renderSaved(); renderCollections();
    try {
      if (isCloudActive()) await fb.setDoc(fb.doc(db,'maps',activeMapId,'places',editingPlaceId),updated);
      closeModal('placeModal'); toast('Place details updated.');
    } catch (error) {
      places = places.map(place => place.id === previous.id ? previous : place); saveState(); renderMap(); renderSaved(); renderCollections(); toast(explainError(error));
    }
    editingPlaceId = null; return;
  }
  const resultBox = document.getElementById('manualResults');
  resultBox.innerHTML = '<div class="import-status">Finding matching map locations…</div>';
  try {
    const results = await searchPlaceMatches(data.name, data.city, data.category);
    renderGeoOptions(resultBox,results,data);
  } catch (error) { resultBox.innerHTML = `<div class="import-status error">${esc(error.message)}</div>`; }
});
function openAddPlace(prefill = {}) {
  if (!canEdit()) { toast('This map is view-only.'); return; }
  editingPlaceId = null;
  refreshCollectionSelect(); document.getElementById('placeForm').reset(); document.getElementById('manualResults').innerHTML = '';
  document.getElementById('placeModalTitle').textContent = 'Save a place';
  document.getElementById('placeSubmitBtn').textContent = 'Find on map →';
  document.getElementById('placeCity').disabled = false;
  document.getElementById('placeCollection').value = collections.includes(prefill.collection) ? prefill.collection : 'Unsorted';
  for (const [key,id] of Object.entries({name:'placeName',city:'placeCity',category:'placeCategory',collection:'placeCollection',notes:'placeNotes',sourceUrl:'placeSource'})) {
    if (prefill[key]) document.getElementById(id).value = prefill[key];
  }
  openModal('placeModal');
}
function startEditPlace() {
  const place = places.find(item => item.id === selectedPlaceId); if (!place || !canEdit()) return;
  editingPlaceId = place.id; refreshCollectionSelect();
  document.getElementById('placeForm').reset(); document.getElementById('manualResults').innerHTML = '';
  document.getElementById('placeName').value = place.name;
  document.getElementById('placeCategory').value = place.category;
  document.getElementById('placeCollection').value = place.collection || 'Unsorted';
  document.getElementById('placeNotes').value = place.notes || '';
  document.getElementById('placeSource').value = place.sourceUrl || '';
  document.getElementById('placeCity').value = place.address || '';
  document.getElementById('placeCity').disabled = true;
  document.getElementById('placeModalTitle').textContent = 'Edit place details';
  document.getElementById('placeSubmitBtn').textContent = 'Save changes';
  closeModal('detailModal'); openModal('placeModal');
}

// ---------- Instagram Reel import ----------
function isInstagramUrl(value) {
  try { const url = new URL(value); return ['instagram.com','www.instagram.com','m.instagram.com','instagr.am','www.instagr.am'].includes(url.hostname.toLowerCase()) && /\/(reel|p|tv)\//i.test(url.pathname); }
  catch { return false; }
}
function openImport() {
  if (!canEdit()) { toast('You have view-only access to this map.'); return; }
  document.getElementById('importForm').reset(); document.getElementById('captionArea').hidden = false;
  document.getElementById('captionText').value = ''; document.getElementById('candidateList').innerHTML = '';
  document.getElementById('importStatus').textContent = ''; currentReelUrl = '';
  document.getElementById('reelLocationHint').value = '';
  document.getElementById('reelScreenshotFiles').value = '';
  document.getElementById('imageProgressTrack').hidden = true;
  document.getElementById('imageProgressBar').style.width = '0%';
  document.getElementById('imageAnalysisStatus').textContent = 'Select a screenshot to start on-device text recognition.';
  document.getElementById('videoAnalysisPanel').hidden = false;
  document.getElementById('reelVideoFile').value = '';
  document.getElementById('analyseVideoBtn').disabled = true;
  document.getElementById('videoAnalysisStatus').textContent = 'First use downloads OCR and speech-recognition models. Processing speed depends on your device.';
  document.getElementById('videoProgressTrack').hidden = true;
  document.getElementById('videoProgressBar').style.width = '0%';
  openModal('importModal');
}
document.getElementById('pasteBtn').addEventListener('click', async () => {
  try { document.getElementById('reelUrl').value = await navigator.clipboard.readText(); }
  catch { document.getElementById('reelUrl').focus(); toast('Tap and hold the box, then choose Paste.'); }
});
function inferLocationContext(text = '') {
  const source = String(text || '');
  const patterns = [
    /(?:\bin|near|around|filmed in|located in|visiting|travel(?:l?ing)? to)\s+([\p{Lu}][\p{L}'’.-]*(?:\s+[\p{Lu}][\p{L}'’.-]*){0,2})/gu,
    /(?:在|位於|位于|前往|來到|来到)\s*([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2,12})/gu
  ];
  const ignored = new Set(['the', 'this', 'that', 'my', 'our', 'one', 'here', 'there', 'downtown']);
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const value = String(match[1] || '').trim();
      if (value && !ignored.has(value.toLowerCase())) return value;
    }
  }
  return '';
}
function getReelLocationContext() {
  const supplied = document.getElementById('reelLocationHint')?.value.trim();
  return supplied || inferLocationContext(document.getElementById('captionText')?.value || '');
}
function fillLocationHintFromText(text) {
  const input = document.getElementById('reelLocationHint');
  if (input && !input.value.trim()) {
    const inferred = inferLocationContext(text);
    if (inferred) input.value = inferred;
  }
}
document.getElementById('reelScreenshotFiles').addEventListener('change', async event => {
  const files = Array.from(event.target.files || []);
  if (!files.length) return;
  const enteredUrl = document.getElementById('reelUrl').value.trim();
  if (enteredUrl && !isInstagramUrl(enteredUrl)) {
    document.getElementById('imageAnalysisStatus').textContent = 'The optional Reel link is not a valid Instagram link. The screenshots can still be analysed.';
  } else if (enteredUrl) {
    currentReelUrl = enteredUrl;
  }
  const status = document.getElementById('imageAnalysisStatus');
  const progressTrack = document.getElementById('imageProgressTrack');
  const progressBar = document.getElementById('imageProgressBar');
  const input = document.getElementById('reelScreenshotFiles');
  progressTrack.hidden = false;
  progressBar.style.width = '3%';
  status.textContent = `Preparing to read ${files.length} screenshot${files.length === 1 ? '' : 's'} on this device…`;
  try {
    const extracted = await analyzeImageFiles(files, {
      ocrLanguage: document.getElementById('ocrLanguage').value,
      onProgress: update => {
        status.textContent = update.message;
        if (update.percent !== null && update.percent !== undefined) {
          progressBar.style.width = `${Math.max(3, Math.min(100, update.percent))}%`;
        }
      }
    });
    if (!extracted.trim()) throw new Error('No readable text was found in these screenshots. Try a clearer image or paste the caption.');
    const textarea = document.getElementById('captionText');
    const combined = [textarea.value.trim(), extracted].filter(Boolean).join('\n\n');
    textarea.value = combined;
    fillLocationHintFromText(combined);
    document.getElementById('captionArea').hidden = false;
    const suggestions = fallbackCandidates(combined);
    if (suggestions.length) {
      renderCandidates(suggestions, currentReelUrl);
      status.textContent = `Read text from ${files.length} screenshot${files.length === 1 ? '' : 's'} and found ${suggestions.length} possible place name${suggestions.length === 1 ? '' : 's'}. Check each map match below.`;
      document.getElementById('importStatus').className = 'import-status';
      document.getElementById('importStatus').textContent = 'Screenshot reading is complete. These are suggestions, not verified locations.';
    } else {
      status.textContent = 'Screenshot reading is complete, but no clear place names were detected. Review or edit the extracted text below, then choose Find places.';
    }
    progressBar.style.width = '100%';
  } catch (error) {
    status.textContent = error.message || 'Could not read these screenshots on this device.';
    progressBar.style.width = '0%';
  } finally {
    // Clearing the picker allows the same screenshot to be selected again after correcting a language choice.
    input.value = '';
  }
});
document.getElementById('captionText').addEventListener('paste', () => {
  // Read after the browser has inserted the clipboard text into the textarea.
  setTimeout(() => {
    const text = document.getElementById('captionText').value.trim();
    if (!text) return;
    fillLocationHintFromText(text);
    const enteredUrl = document.getElementById('reelUrl').value.trim();
    if (enteredUrl && isInstagramUrl(enteredUrl)) currentReelUrl = enteredUrl;
    const candidates = fallbackCandidates(text);
    const status = document.getElementById('importStatus');
    status.className = 'import-status';
    if (!candidates.length) {
      document.getElementById('candidateList').innerHTML = '';
      status.textContent = 'Caption pasted. No obvious place names were detected; review the text or choose Find places after editing.';
      return;
    }
    renderCandidates(candidates, currentReelUrl);
    status.textContent = `Analysed the pasted caption and found ${candidates.length} possible place suggestion${candidates.length === 1 ? '' : 's'}. Verify each map match before saving.`;
  }, 0);
});
document.getElementById('reelVideoFile').addEventListener('change', event => {
  const file = event.target.files?.[0];
  const button = document.getElementById('analyseVideoBtn');
  button.disabled = !file;
  document.getElementById('videoAnalysisStatus').textContent = file
    ? `${file.name} · ${(file.size / (1024 * 1024)).toFixed(1)} MB. Ready for on-device analysis.`
    : 'Choose a video file to begin.';
});
document.getElementById('analyseVideoBtn').addEventListener('click', async () => {
  const file = document.getElementById('reelVideoFile').files?.[0];
  if (!file) { toast('Choose a video file first.'); return; }
  const button = document.getElementById('analyseVideoBtn');
  const status = document.getElementById('videoAnalysisStatus');
  const progressTrack = document.getElementById('videoProgressTrack');
  const progressBar = document.getElementById('videoProgressBar');
  button.disabled = true; button.textContent = 'Analysing on this device…';
  progressTrack.hidden = false; progressBar.style.width = '4%';
  status.textContent = 'Starting local video analysis…';
  try {
    const result = await analyzeVideoFile(file, {
      ocrLanguage: document.getElementById('ocrLanguage').value,
      onProgress: update => {
        status.textContent = update.message;
        if (update.percent !== null && update.percent !== undefined) progressBar.style.width = `${Math.max(4, Math.min(100, update.percent))}%`;
      }
    });
    const textParts = [];
    const caption = document.getElementById('captionText').value.trim();
    if (caption) textParts.push('Caption:\n' + caption);
    if (result.visibleText) textParts.push('ON-SCREEN TEXT (OCR):\n' + result.visibleText);
    if (result.transcript) textParts.push('SPOKEN TRANSCRIPT:\n' + result.transcript);
    const combined = textParts.join('\n\n');
    if (!combined.trim()) throw new Error(result.warning || 'No readable text or speech was found in this video.');
    document.getElementById('captionArea').hidden = false;
    document.getElementById('captionText').value = combined;
    fillLocationHintFromText(combined);
    const suggestions = fallbackCandidates(combined);
    if (suggestions.length) renderCandidates(suggestions, currentReelUrl);
    status.textContent = `Finished local analysis. Read ${result.visibleText ? 'on-screen text' : 'no clear on-screen text'} and ${result.transcript ? 'speech' : 'no clear speech'}.${result.warning ? ' ' + result.warning : ''} Review the extracted text and confirm any map matches below.`;
    progressBar.style.width = '100%';
  } catch (error) {
    status.textContent = error.message || 'Could not analyse this video on this device.';
    toast('Video analysis could not finish.');
  } finally {
    button.disabled = !document.getElementById('reelVideoFile').files?.[0];
    button.textContent = 'Analyse video on this device';
  }
});
async function reelApiHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  if (user && typeof user.getIdToken === 'function') headers.Authorization = `Bearer ${await user.getIdToken()}`;
  return headers;
}
async function requestReelImport(url) {
  const response = await fetch('/api/import-reel', {
    method: 'POST', headers: await reelApiHeaders(), body: JSON.stringify({ url })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Could not check public Reel information.');
  return data;
}
document.getElementById('importForm').addEventListener('submit', async event => {
  event.preventDefault();
  const url = document.getElementById('reelUrl').value.trim();
  const status = document.getElementById('importStatus'), button = document.getElementById('readReelBtn');
  if (!isInstagramUrl(url)) { status.textContent = 'Please paste a valid public Instagram Reel, post or video link.'; status.className = 'import-status error'; return; }
  currentReelUrl = url; button.disabled = true; button.textContent = 'Analysing Reel…';
  status.className = 'import-status'; status.textContent = 'Checking the public caption first…';
  try {
    const data = await requestReelImport(url);
    document.getElementById('captionArea').hidden = false;
    document.getElementById('captionText').value = data.captionText || '';
    fillLocationHintFromText(data.captionText || '');
    if (data.places?.length) {
      renderCandidates(data.places, url);
      status.textContent = `Found ${data.places.length} possible place${data.places.length === 1 ? '' : 's'} from the available public caption. Check each map match before saving.`;
      document.getElementById('videoAnalysisPanel').hidden = true;
    } else {
      status.textContent = data.warning || 'Instagram did not provide enough Reel information. Choose a video file below to analyse its audio and on-screen text on this device.';
      status.className = 'import-status';
      document.getElementById('videoAnalysisPanel').hidden = false;
    }
    document.getElementById('aiHint').textContent = 'Place suggestions are generated from the extracted text on this device. Check each suggested map result before saving.';
  } catch (error) {
    document.getElementById('captionArea').hidden = false;
    status.className = 'import-status error';
    status.textContent = error.message || 'Could not analyse this Reel. Paste its caption or add places manually.';
    document.getElementById('aiHint').textContent = 'You can choose a video file below for local OCR and speech recognition, or paste its caption manually.';
  } finally { button.disabled = false; button.innerHTML = '✦ Read this Reel'; }
});
function fallbackCandidates(text) {
  const source = String(text || '').replace(/https?:\/\/\S+/g, ' ');
  const candidates = [];
  const seen = new Set();
  const add = (value, context = '') => {
    const name = value.replace(/^["'“”‘’#@\s]+|["'“”‘’\s.,!?;:]+$/g, '').replace(/\s+/g, ' ').trim();
    const key = norm(name);
    if (name.length < 3 || name.length > 65 || !key || seen.has(key)) return;
    if (/^(caption|on screen text|spoken transcript|today|today we|follow|subscribe|save this|like and|share this|link in bio|watch till|part \d+)$/i.test(name)) return;
    if (/^(the|this|that|there|here|we|you|i|it|and|but|so|because|for|with|from|about)\b/i.test(name) && name.split(' ').length <= 3) return;
    seen.add(key);
    candidates.push({name,city:'',category:guessCategory(name),context:context.slice(0,160)});
  };
  const patterns = [
    /\b(?:try|visit|visited|explore|check out|checked out|go to|went to|stop by|stopped by|eat at|ate at|dine at|stay at|book at|recommend(?:ed)?|must[- ]visit)\s+(?:the\s+)?([\p{Lu}\p{N}][\p{L}\p{N}&'’.-]*(?:\s+[\p{L}\p{N}&'’.-]+){0,5})/gu,
    /\b(?:restaurant|cafe|café|hotel|market|museum|temple|park|beach|palace|castle|mall|bakery|shop)\s+(?:called\s+|named\s+)?([\p{Lu}\p{N}][\p{L}\p{N}&'’.-]*(?:\s+[\p{L}\p{N}&'’.-]+){0,4})/giu
  ];
  for (const match of source.matchAll(patterns[0])) add(match[1], match[0]);
  for (const match of source.matchAll(patterns[1])) add(match[1], match[0]);
  const lines = source.split(/\n|[•|]+/)
    .filter(line => !/^\s*screenshot\s*:/i.test(line))
    .map(line => line.replace(/^\s*(caption|on-screen text \(ocr\)|spoken transcript)\s*:\s*/i,'').replace(/^\s*[-–—#•]+\s*/,'').trim());
  for (const line of lines) {
    if (line.length >= 3 && line.length <= 65 && !/[.!?]/.test(line)) add(line);
  }
  return candidates.slice(0,15);
}
function guessCategory(value) {
  const text = value.toLowerCase();
  if (/cafe|coffee|bakery|tea|boba/.test(text)) return 'cafe';
  if (/restaurant|ramen|sushi|pizza|bar|noodle|food|brunch|dessert/.test(text)) return 'restaurant';
  if (/museum|temple|park|beach|palace|castle|viewpoint|tower|garden|attraction/.test(text)) return 'attraction';
  return 'other';
}
document.getElementById('extractPlacesBtn').addEventListener('click', () => {
  const text = document.getElementById('captionText').value.trim();
  if (!text) { toast('Paste the caption or upload a screenshot first.'); return; }
  const enteredUrl = document.getElementById('reelUrl').value.trim();
  if (enteredUrl && isInstagramUrl(enteredUrl)) currentReelUrl = enteredUrl;
  const status = document.getElementById('importStatus'); status.className = 'import-status'; status.textContent = 'Finding possible place names from the text…';
  const candidates = fallbackCandidates(text);
  if (!candidates.length) { status.textContent = 'No obvious place names were detected. You can still use Add place to search manually.'; return; }
  renderCandidates(candidates,currentReelUrl); status.textContent = `Found ${candidates.length} text suggestions. These are not verified places; choose the correct map match for each.`;
});
function renderCandidates(candidates,sourceUrl) {
  const host = document.getElementById('candidateList'); host.innerHTML = '';
  candidates.forEach(candidate => {
    const card = document.createElement('div'); card.className = 'candidate-card';
    card.innerHTML = `<div class="candidate-head"><div><strong>${esc(candidate.name || candidate.title || 'Possible place')}</strong><small>${esc(candidate.city || candidate.context || 'Check the location before saving')}</small></div><button type="button" class="outline-button find-candidate">Find map match →</button></div><div class="geocode-results"></div>`;
    const button = card.querySelector('.find-candidate'), results = card.querySelector('.geocode-results');
    button.addEventListener('click', async () => {
      button.disabled = true; button.textContent = 'Searching…';
      try {
        const name = candidate.name || candidate.title;
        const searchContext = [candidate.city, getReelLocationContext()].filter(Boolean).join(', ');
        const found = await searchPlaceMatches(name, searchContext, candidate.category || guessCategory(name));
        const data = {name,city:searchContext,searchContext,category:CATEGORY[candidate.category] ? candidate.category : guessCategory(name),collection:document.getElementById('placeCollection').value || 'Unsorted',notes:'',sourceUrl};
        renderGeoOptions(results,found,data,true);
      } catch (error) { results.innerHTML = `<div class="import-status error">${esc(error.message)}</div>`; }
      finally { button.disabled = false; button.textContent = 'Find map match →'; }
    });
    host.appendChild(card);
  });
}

// ---------- Collections and backups ----------
async function createCollection(name) {
  const trimmed = name.trim(); if (!trimmed) return;
  if (collections.some(existing => norm(existing) === norm(trimmed))) { toast('That collection already exists.'); return; }
  if (!canEdit()) { toast('This map is view-only.'); return; }
  collections.push(trimmed); saveState(); refreshCollectionSelect(); renderCollections();
  try {
    if (isCloudActive()) await fb.addDoc(fb.collection(db,'maps',activeMapId,'collections'),{name:trimmed,createdAt:new Date().toISOString()});
    closeModal('collectionModal'); document.getElementById('collectionForm').reset(); toast(`Created ${trimmed}`);
  } catch (error) { collections = collections.filter(item => item !== trimmed); saveState(); renderCollections(); toast(explainError(error)); }
}
document.getElementById('collectionForm').addEventListener('submit',event => {
  event.preventDefault(); createCollection(document.getElementById('collectionName').value);
});
function exportBackup() {
  const blob = new Blob([JSON.stringify({version:2,exportedAt:new Date().toISOString(),places,collections},null,2)],{type:'application/json'});
  const url = URL.createObjectURL(blob), anchor = document.createElement('a');
  anchor.href = url; anchor.download = 'wandermap-backup.json'; anchor.click(); URL.revokeObjectURL(url); toast('Backup exported.');
}
document.getElementById('exportBtn').addEventListener('click',exportBackup);
document.getElementById('settingsExportBtn').addEventListener('click',exportBackup);
document.getElementById('backupInput').addEventListener('change',async event => {
  const file = event.target.files?.[0]; if (!file) return;
  try {
    if (isCloudActive() && !canEdit()) throw new Error('This map is view-only. You cannot import places into it.');
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data.places) || !Array.isArray(data.collections)) throw new Error('That file is not a WanderMap backup.');
    const knownIds = new Set(places.map(place => place.id));
    for (const incoming of data.places) {
      if (!incoming || !incoming.name || !Number.isFinite(Number(incoming.lat)) || !Number.isFinite(Number(incoming.lng)) || knownIds.has(incoming.id)) continue;
      const place = {...incoming,lat:Number(incoming.lat),lng:Number(incoming.lng)};
      places.push(place); knownIds.add(place.id);
      if (isCloudActive() && canEdit()) await writePlaceCloud(place);
    }
    for (const name of data.collections) {
      if (name && !collections.some(item => norm(item) === norm(name))) {
        collections.push(name);
        if (isCloudActive() && canEdit()) await fb.addDoc(fb.collection(db,'maps',activeMapId,'collections'),{name,createdAt:new Date().toISOString()});
      }
    }
    saveState(); refreshCollectionSelect(); renderMap(); renderSaved(); renderCollections(); toast('Backup imported.'); closeModal('settingsModal');
  } catch (error) { toast(error.message || 'Could not import that file.'); }
  event.target.value = '';
});

// ---------- Firebase account and cloud map setup ----------
function renderAccountState() {
  const status = document.getElementById('accountStatus');
  const signInButton = document.getElementById('signInBtn');
  const signOutButton = document.getElementById('signOutBtn');
  if (!firebaseConfigured) {
    status.textContent = 'Firebase is not configured yet. Add your Firebase web app settings to firebase-config.js, then redeploy.';
    signInButton.hidden = true; signOutButton.hidden = true;
  } else if (!user) {
    status.textContent = 'Not signed in. Your current browser data stays local until you sign in.';
    signInButton.hidden = false; signOutButton.hidden = true;
  } else {
    status.textContent = `Signed in as ${user.displayName || user.email || 'your Google account'}. ${isCloudActive() ? 'Cloud sync is on.' : 'Loading your maps…'}`;
    signInButton.hidden = true; signOutButton.hidden = false;
    document.getElementById('settingsBtn').textContent = (user.displayName || user.email || 'W').trim().charAt(0).toUpperCase();
  }
  if (!user) document.getElementById('settingsBtn').textContent = 'W';
  updateCloudLine(); refreshMapSelect(); updatePermissionControls();
}
function updateCloudLine() {
  const line = document.getElementById('cloudStatus');
  if (!firebaseConfigured) line.textContent = 'Local mode · Connect Firebase to sync your maps between devices.';
  else if (!user) line.textContent = 'Local mode · Sign in with Google in Settings to enable cloud sync and sharing.';
  else if (!activeMapId) line.textContent = 'Connecting to your cloud maps…';
  else line.textContent = `Cloud sync on · ${activeMapName} · ${activeRole === 'owner' ? 'Owner' : activeRole === 'editor' ? 'Can edit' : 'View only'}`;
}
function updatePermissionControls() {
  const editable = canEdit();
  ['openImportBtn','navImportBtn','emptyAddBtn','savedAddBtn'].forEach(id => { const el = document.getElementById(id); if (el) el.disabled = !editable; });
  document.getElementById('newCollectionBtn').disabled = !editable;
  document.getElementById('newMapBtn').disabled = !(firebaseConfigured && user);
  document.getElementById('shareMapBtn').disabled = !isOwner();
}
function refreshMapSelect() {
  const select = document.getElementById('mapSelect');
  if (!select) return;
  const previous = activeMapId || '';
  if (user && maps.length) {
    select.innerHTML = maps.map(item => `<option value="${esc(item.mapId)}">${esc(item.mapName)} · ${esc(item.role)}</option>`).join('');
    select.disabled = false; select.value = maps.some(item => item.mapId === previous) ? previous : maps[0].mapId;
  } else {
    select.innerHTML = `<option value="">${firebaseConfigured && !user ? 'Sign in to sync' : 'This device'}</option>`;
    select.disabled = true;
  }
  document.getElementById('activeMapLabel').textContent = activeMapName;
}
function clearActiveSubscriptions() {
  if (placeUnsubscribe) placeUnsubscribe(); if (collectionUnsubscribe) collectionUnsubscribe(); if (membersUnsubscribe) membersUnsubscribe();
  placeUnsubscribe = collectionUnsubscribe = membersUnsubscribe = null;
}
function setLocalMode() {
  clearActiveSubscriptions(); activeMapId = null; activeMapName = 'My places'; activeRole = firebaseConfigured ? 'local' : 'local';
  places = loadJson(STORE_KEY,[]); collections = loadJson(COLLECTION_KEY,DEFAULT_COLLECTIONS);
  refreshCollectionSelect(); renderMap(); renderSaved(); renderCollections(); renderAccountState();
  if (map) { map._didFit = false; if (places.length) fitPlaces(); }
}
function activateCloudMap(mapInfo) {
  clearActiveSubscriptions();
  activeMapId = mapInfo.mapId; activeMapName = mapInfo.mapName || 'Shared map'; activeRole = mapInfo.role || 'viewer';
  places = []; collections = []; saveState(); refreshCollectionSelect();
  if (map) map._didFit = false;
  renderMap(); renderSaved(); renderCollections(); renderAccountState();
  const mapId = activeMapId;
  placeUnsubscribe = fb.onSnapshot(fb.collection(db,'maps',mapId,'places'), snapshot => {
    if (activeMapId !== mapId) return;
    places = snapshot.docs.map(item => ({...item.data(),id:item.id}));
    places.sort((a,b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    saveState(); renderMap(); renderSaved(); renderCollections();
  }, error => toast(`Could not sync places: ${explainError(error)}`));
  collectionUnsubscribe = fb.onSnapshot(fb.collection(db,'maps',mapId,'collections'), snapshot => {
    if (activeMapId !== mapId) return;
    const names = snapshot.docs.map(item => item.data().name).filter(Boolean);
    collections = names.length ? [...new Set(names)] : [...DEFAULT_COLLECTIONS];
    if (!names.length && activeRole !== 'viewer') seedDefaultCollections(mapId).catch(error => toast(explainError(error)));
    saveState(); refreshCollectionSelect(); renderCollections();
  }, error => toast(`Could not sync collections: ${explainError(error)}`));
}
async function seedDefaultCollections(mapId) {
  const snapshot = await fb.getDocs(fb.collection(db,'maps',mapId,'collections'));
  if (!snapshot.empty) return;
  const batch = fb.writeBatch(db);
  DEFAULT_COLLECTIONS.forEach(name => batch.set(fb.doc(fb.collection(db,'maps',mapId,'collections')),{name,createdAt:new Date().toISOString()}));
  await batch.commit();
}
async function migrateLocalData(mapId, localPlaces, localCollections) {
  const marker = `wandermap_migrated_${user.uid}`;
  if (localStorage.getItem(marker) === 'yes') return;
  // Collections were written in the map-creation batch; migrate the existing local place records here.
  for (let offset=0; offset<localPlaces.length; offset+=400) {
    const batch = fb.writeBatch(db);
    localPlaces.slice(offset,offset+400).forEach(place => {
      const clean = {
        id:String(place.id || uid()), name:String(place.name || 'Saved place'), category:CATEGORY[place.category] ? place.category : 'other',
        address:String(place.address || ''), lat:Number(place.lat), lng:Number(place.lng), collection:String(place.collection || 'Unsorted'),
        notes:String(place.notes || ''), sourceUrl:String(place.sourceUrl || ''), createdAt:String(place.createdAt || new Date().toISOString())
      };
      if (Number.isFinite(clean.lat) && Number.isFinite(clean.lng)) batch.set(fb.doc(db,'maps',mapId,'places',clean.id),clean);
    });
    await batch.commit();
  }
  localStorage.setItem(marker,'yes');
}
async function createCloudMap(name, migrateLocal = false) {
  if (!user || !db) throw new Error('Sign in before creating a cloud map.');
  const localPlaces = migrateLocal ? [...places] : [];
  const localCollections = migrateLocal ? [...collections] : [...DEFAULT_COLLECTIONS];
  const mapId = uid();
  const mapName = name.trim() || 'My travel map';
  const batch = fb.writeBatch(db);
  batch.set(fb.doc(db,'maps',mapId),{mapName,ownerId:user.uid,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
  batch.set(fb.doc(db,'maps',mapId,'members',user.uid),{
    uid:user.uid,email:user.email || '',displayName:user.displayName || '',role:'owner',joinedAt:new Date().toISOString()
  });
  batch.set(fb.doc(db,'users',user.uid,'mapMemberships',mapId),{
    uid:user.uid,mapId,mapName,ownerId:user.uid,role:'owner',updatedAt:new Date().toISOString()
  });
  await batch.commit();
  const collectionBatch = fb.writeBatch(db);
  [...new Set([...localCollections,...DEFAULT_COLLECTIONS])].forEach(collectionName => {
    collectionBatch.set(fb.doc(fb.collection(db,'maps',mapId,'collections')),{name:collectionName,createdAt:new Date().toISOString()});
  });
  await collectionBatch.commit();
  if (migrateLocal && localPlaces.length) await migrateLocalData(mapId,localPlaces,localCollections);
  else if (migrateLocal) localStorage.setItem(`wandermap_migrated_${user.uid}`,'yes');
  const mapInfo = {mapId,mapName,role:'owner',ownerId:user.uid};
  maps = [mapInfo,...maps.filter(item => item.mapId !== mapId)];
  activateCloudMap(mapInfo); refreshMapSelect(); toast(`Created shared-ready map: ${mapName}`);
  return mapInfo;
}
function startMembershipListener() {
  if (membershipUnsubscribe) membershipUnsubscribe();
  membershipUnsubscribe = fb.onSnapshot(fb.collection(db,'users',user.uid,'mapMemberships'),snapshot => {
    maps = snapshot.docs.map(item => ({...item.data(),mapId:item.id})).sort((a,b) => String(a.mapName).localeCompare(String(b.mapName)));
    const activeMeta = maps.find(item => item.mapId === activeMapId);
    if (activeMeta && activeMeta.role !== activeRole) {
      activeRole = activeMeta.role;
      updateCloudLine(); renderCollections();
      if (selectedPlaceId && document.getElementById('detailModal').classList.contains('open')) showPlaceDetail(selectedPlaceId);
    }
    refreshMapSelect(); updatePermissionControls();
    if (!maps.some(item => item.mapId === activeMapId)) {
      if (maps.length) activateCloudMap(maps[0]);
      else if (activeMapId) setLocalMode();
    }
  }, error => toast(`Could not load your maps: ${explainError(error)}`));
}
function inviteFromUrl() {
  const params = new URLSearchParams(location.search);
  const invitation = params.get('invite');
  if (!invitation) return;
  pendingInvite = invitation;
  try { sessionStorage.setItem('wandermap_pending_invite',invitation); } catch {}
  history.replaceState({},'',location.pathname);
}
async function processPendingInvite() {
  let invitation = pendingInvite;
  if (!invitation) { try { invitation = sessionStorage.getItem('wandermap_pending_invite'); } catch {} }
  if (!invitation || !user) return false;
  const separator = invitation.indexOf('.');
  if (separator <= 0) { toast('That sharing link is not valid.'); clearPendingInvite(); return false; }
  const mapId = invitation.slice(0,separator), token = invitation.slice(separator+1);
  try {
    const personalIndex = await fb.getDoc(fb.doc(db,'users',user.uid,'mapMemberships',mapId));
    if (personalIndex.exists()) {
      const data = personalIndex.data();
      const mapInfo = {...data,mapId};
      maps = [mapInfo,...maps.filter(item => item.mapId !== mapId)];
      activateCloudMap(mapInfo); clearPendingInvite(); toast(`You already have access to ${data.mapName || 'this map'}.`); return true;
    }
    const inviteSnapshot = await fb.getDoc(fb.doc(db,'maps',mapId,'invites',token));
    if (!inviteSnapshot.exists()) throw new Error('This invitation link is invalid or has been removed.');
    const invite = inviteSnapshot.data();
    const expiry = invite.expiresAt?.toDate ? invite.expiresAt.toDate() : new Date(invite.expiresAt);
    if (!(expiry instanceof Date) || Number.isNaN(expiry.getTime()) || expiry <= new Date()) throw new Error('This invitation link has expired. Ask the owner for a new one.');
    if (!['editor','viewer'].includes(invite.role)) throw new Error('This invitation does not contain a valid access level.');
    const mapInfo = {mapId,mapName:invite.mapName || 'Shared map',ownerId:invite.ownerId || '',role:invite.role};
    const batch = fb.writeBatch(db);
    batch.set(fb.doc(db,'maps',mapId,'members',user.uid),{
      uid:user.uid,email:user.email || '',displayName:user.displayName || '',role:invite.role,inviteToken:token,joinedAt:new Date().toISOString()
    });
    batch.set(fb.doc(db,'users',user.uid,'mapMemberships',mapId),{
      uid:user.uid,mapId,mapName:mapInfo.mapName,ownerId:mapInfo.ownerId,role:invite.role,updatedAt:new Date().toISOString()
    });
    await batch.commit();
    maps = [mapInfo,...maps.filter(item => item.mapId !== mapId)];
    activateCloudMap(mapInfo); clearPendingInvite(); toast(`Joined ${mapInfo.mapName} as ${invite.role}.`); return true;
  } catch (error) { toast(explainError(error)); clearPendingInvite(); return false; }
}
function clearPendingInvite() {
  pendingInvite = null;
  try { sessionStorage.removeItem('wandermap_pending_invite'); } catch {}
}
async function handleUserChange(currentUser) {
  user = currentUser;
  const currentUid = currentUser?.uid || '';
  renderAccountState();
  if (currentUid === authUserBeingHandled) return;
  authUserBeingHandled = currentUid;
  if (membershipUnsubscribe) { membershipUnsubscribe(); membershipUnsubscribe = null; }
  clearActiveSubscriptions();
  maps = []; activeMapId = null; activeMapName = 'My places'; activeRole = 'local';
  places = loadJson(STORE_KEY,[]); collections = loadJson(COLLECTION_KEY,DEFAULT_COLLECTIONS);
  refreshCollectionSelect(); renderMap(); renderSaved(); renderCollections();
  if (!currentUser) { setLocalMode(); return; }
  try {
    // Accept a pending invite first so a newly invited user doesn't get an unnecessary empty map.
    await processPendingInvite();
    const membershipSnapshot = await fb.getDocs(fb.collection(db,'users',currentUser.uid,'mapMemberships'));
    if (membershipSnapshot.empty) {
      const initialName = `${(currentUser.displayName || 'My').split(' ')[0]}'s travel map`;
      await createCloudMap(initialName,true);
    } else {
      maps = membershipSnapshot.docs.map(item => ({...item.data(),mapId:item.id})).sort((a,b) => String(a.mapName).localeCompare(String(b.mapName)));
      const preferred = maps.find(item => item.mapId === activeMapId) || maps[0];
      activateCloudMap(preferred);
    }
    startMembershipListener(); renderAccountState();
  } catch (error) {
    toast(`Cloud setup could not finish: ${explainError(error)}`);
    renderAccountState();
  }
}
async function signIn() {
  if (!firebaseConfigured || !auth) { toast('Add your Firebase settings first.'); return; }
  try {
    const provider = new fb.GoogleAuthProvider();
    provider.setCustomParameters({prompt:'select_account'});
    await fb.signInWithPopup(auth,provider);
  } catch (error) {
    if (error?.code === 'auth/popup-blocked' || error?.code === 'auth/operation-not-supported-in-this-environment') {
      try { await fb.signInWithRedirect(auth,new fb.GoogleAuthProvider()); return; }
      catch (redirectError) { toast(explainError(redirectError)); return; }
    }
    toast(explainError(error));
  }
}
document.getElementById('signInBtn').addEventListener('click',signIn);
document.getElementById('signOutBtn').addEventListener('click',async() => {
  try { await fb.signOut(auth); closeModal('settingsModal'); toast('Signed out. Cloud data remains saved in Firebase.'); }
  catch (error) { toast(explainError(error)); }
});

// ---------- Shared maps: invite links and member roles ----------
function randomInviteToken() {
  const bytes = new Uint8Array(24); crypto.getRandomValues(bytes);
  return Array.from(bytes,byte => byte.toString(16).padStart(2,'0')).join('');
}
function openShareModal() {
  if (!activeMapId || !user) { toast('Sign in and open a cloud map before sharing.'); return; }
  document.getElementById('shareMapName').textContent = activeMapName;
  document.getElementById('shareRole').disabled = !isOwner();
  document.getElementById('createInviteBtn').disabled = !isOwner();
  document.getElementById('sharePermissionNote').textContent = isOwner()
    ? 'Create a link that lets another signed-in user view or edit this map. The link expires after 7 days.'
    : `You have ${activeRole} access. Only the map owner can create invitations or change member permissions.`;
  document.getElementById('inviteLinkWrap').hidden = true;
  document.getElementById('inviteLink').value = '';
  openModal('shareModal');
  if (membersUnsubscribe) membersUnsubscribe();
  membersUnsubscribe = fb.onSnapshot(fb.collection(db,'maps',activeMapId,'members'),snapshot => {
    membersCache = snapshot.docs.map(item => ({...item.data(),uid:item.id})); renderMembers();
  },error => { document.getElementById('memberList').textContent = explainError(error); });
}
function renderMembers() {
  const host = document.getElementById('memberList');
  if (!membersCache.length) { host.innerHTML = '<p class="empty-list">No members found.</p>'; return; }
  host.innerHTML = membersCache.map(member => {
    const isSelf = member.uid === user?.uid, isMapOwner = member.role === 'owner';
    const label = member.displayName || member.email || 'WanderMap user';
    const roleControl = isOwner() && !isMapOwner
      ? `<select class="member-role" data-member-role="${esc(member.uid)}"><option value="editor" ${member.role==='editor'?'selected':''}>Can edit</option><option value="viewer" ${member.role==='viewer'?'selected':''}>Can view</option></select>`
      : `<span class="member-role-label">${isMapOwner?'Owner':member.role==='editor'?'Can edit':'Can view'}${isSelf?' · You':''}</span>`;
    const removeButton = isOwner() && !isMapOwner ? `<button class="member-remove" data-remove-member="${esc(member.uid)}" type="button" aria-label="Remove ${esc(label)}">Remove</button>` : '';
    return `<div class="member-row"><div class="member-avatar">${esc(label.trim().charAt(0).toUpperCase())}</div><div class="member-name"><strong>${esc(label)}</strong><small>${esc(member.email || '')}</small></div>${roleControl}${removeButton}</div>`;
  }).join('');
  host.querySelectorAll('[data-member-role]').forEach(select => select.addEventListener('change',() => changeMemberRole(select.dataset.memberRole,select.value)));
  host.querySelectorAll('[data-remove-member]').forEach(button => button.addEventListener('click',() => removeMember(button.dataset.removeMember)));
}
async function createInvite() {
  if (!isOwner()) { toast('Only the map owner can invite people.'); return; }
  const role = document.getElementById('shareRole').value;
  const token = randomInviteToken();
  const expiresAt = fb.Timestamp.fromDate(new Date(Date.now()+7*24*60*60*1000));
  const invite = {
    mapId:activeMapId,mapName:activeMapName,ownerId:user.uid,role,
    createdBy:user.uid,createdAt:fb.Timestamp.now(),expiresAt
  };
  try {
    await fb.setDoc(fb.doc(db,'maps',activeMapId,'invites',token),invite);
    const link = `${location.origin}${location.pathname}?invite=${encodeURIComponent(`${activeMapId}.${token}`)}`;
    document.getElementById('inviteLink').value = link;
    document.getElementById('inviteLinkWrap').hidden = false;
    toast(`Invite link created. It expires in 7 days.`);
  } catch (error) { toast(explainError(error)); }
}
async function copyInviteLink() {
  const input = document.getElementById('inviteLink');
  try { await navigator.clipboard.writeText(input.value); toast('Invitation link copied.'); }
  catch { input.focus(); input.select(); toast('Copy the selected invitation link.'); }
}
async function changeMemberRole(memberUid,role) {
  if (!isOwner() || !['editor','viewer'].includes(role)) return;
  const memberRef = fb.doc(db,'maps',activeMapId,'members',memberUid);
  const indexRef = fb.doc(db,'users',memberUid,'mapMemberships',activeMapId);
  try {
    const batch = fb.writeBatch(db);
    batch.update(memberRef,{role,updatedAt:new Date().toISOString()});
    batch.update(indexRef,{role,updatedAt:new Date().toISOString()});
    await batch.commit(); toast('Member permissions updated.');
  } catch (error) { toast(explainError(error)); }
}
async function removeMember(memberUid) {
  if (!isOwner() || memberUid === user.uid) return;
  if (!confirm('Remove this person from the shared map? They will lose access to it.')) return;
  try {
    const batch = fb.writeBatch(db);
    batch.delete(fb.doc(db,'maps',activeMapId,'members',memberUid));
    batch.delete(fb.doc(db,'users',memberUid,'mapMemberships',activeMapId));
    await batch.commit(); toast('Member removed from the map.');
  } catch (error) { toast(explainError(error)); }
}
document.getElementById('createInviteBtn').addEventListener('click',createInvite);
document.getElementById('copyInviteBtn').addEventListener('click',copyInviteLink);

document.getElementById('newMapBtn').addEventListener('click',async() => {
  if (!user) { openModal('settingsModal'); toast('Sign in first to create a cloud map.'); return; }
  const name = prompt('What would you like to call this map?', 'Weekend in Kyoto');
  if (!name || !name.trim()) return;
  try { await createCloudMap(name.trim(),false); }
  catch (error) { toast(explainError(error)); }
});
document.getElementById('mapSelect').addEventListener('change',event => {
  const selected = maps.find(item => item.mapId === event.target.value);
  if (selected) activateCloudMap(selected);
});
document.getElementById('shareMapBtn').addEventListener('click',openShareModal);
document.getElementById('editPlaceBtn').addEventListener('click',startEditPlace);
document.getElementById('deletePlaceBtn').addEventListener('click',deleteSelectedPlace);

// ---------- General controls ----------
document.getElementById('settingsBtn').addEventListener('click',() => { renderAccountState(); openModal('settingsModal'); });
document.querySelectorAll('.nav-item[data-screen]').forEach(button => button.addEventListener('click',() => showScreen(button.dataset.screen)));
['openImportBtn','navImportBtn'].forEach(id => document.getElementById(id).addEventListener('click',openImport));
['emptyAddBtn','savedAddBtn'].forEach(id => document.getElementById(id).addEventListener('click',() => openAddPlace()));
document.getElementById('newCollectionBtn').addEventListener('click',() => { if (canEdit()) openModal('collectionModal'); else toast('This map is view-only.'); });
document.getElementById('viewAllBtn').addEventListener('click',() => showScreen('savedScreen'));
document.getElementById('mapSearch').addEventListener('input',renderMapList);
document.getElementById('savedSearch').addEventListener('input',renderSaved);
document.getElementById('savedCategory').addEventListener('change',renderSaved);
document.getElementById('mapFilters').addEventListener('click',event => {
  const button = event.target.closest('[data-filter]'); if (!button) return;
  activeFilter = button.dataset.filter;
  document.querySelectorAll('.filter-chip').forEach(item => item.classList.toggle('selected',item === button));
  renderMap();
});
document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click',() => closeModal(button.dataset.close)));
document.querySelectorAll('.modal-backdrop').forEach(backdrop => backdrop.addEventListener('click',event => { if (event.target === backdrop) closeModal(backdrop.id); }));
document.addEventListener('keydown',event => { if (event.key === 'Escape') { const active = document.querySelector('.modal-backdrop.open'); if (active) closeModal(active.id); } });

// Android PWA share target: incoming Reel links are passed to the importer.
function handleSharedLink() {
  const params = new URLSearchParams(location.search), shared = params.get('url') || params.get('text') || '';
  if (shared) {
    const match = shared.match(/https?:\/\/[^\s]+/);
    document.getElementById('reelUrl').value = match ? match[0] : shared;
    openImport(); history.replaceState({},'',location.pathname);
  }
}

// ---------- App start ----------
inviteFromUrl();
refreshCollectionSelect(); initMap(); renderMapList(); renderSaved(); renderCollections(); handleSharedLink();
renderAccountState();
if (firebaseConfigured && auth) {
  fb.onAuthStateChanged(auth,currentUser => { handleUserChange(currentUser).catch(error => toast(explainError(error))); });
  if (pendingInvite && !user) { setTimeout(() => { openModal('settingsModal'); toast('Sign in with Google to join the shared map.'); },400); }
} else {
  setLocalMode();
}
if ('serviceWorker' in navigator) {
  window.addEventListener('load',() => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
