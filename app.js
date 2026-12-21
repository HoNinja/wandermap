/* WanderMap — client-side placebook. Places are stored locally in this browser. */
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
let map = null;
let markerLayer = null;
let mapReady = false;
let lastToastTimer;

function loadJson(key, fallback) { try { const v = JSON.parse(localStorage.getItem(key)); return v ?? fallback; } catch { return fallback; } }
function saveState() { localStorage.setItem(STORE_KEY, JSON.stringify(places)); localStorage.setItem(COLLECTION_KEY, JSON.stringify(collections)); }
function esc(s='') { return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function norm(s='') { return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,' ').trim(); }
function toast(msg) { const el=document.getElementById('toast'); el.textContent=msg; el.classList.add('show'); clearTimeout(lastToastTimer); lastToastTimer=setTimeout(()=>el.classList.remove('show'),2800); }
function openModal(id) { const el=document.getElementById(id); el.classList.add('open'); el.setAttribute('aria-hidden','false'); document.body.style.overflow='hidden'; }
function closeModal(id) { const el=document.getElementById(id); el.classList.remove('open'); el.setAttribute('aria-hidden','true'); if(!document.querySelector('.modal-backdrop.open')) document.body.style.overflow=''; }
function showScreen(id) { document.querySelectorAll('.screen').forEach(s=>s.classList.toggle('active',s.id===id)); document.querySelectorAll('.nav-item[data-screen]').forEach(b=>b.classList.toggle('active',b.dataset.screen===id)); if(id==='mapScreen') setTimeout(()=>{if(map)map.invalidateSize();},100); if(id==='savedScreen') renderSaved(); if(id==='collectionsScreen') renderCollections(); }

function initMap() {
  if (!window.L) { document.getElementById('map').innerHTML='<div class="empty-state">The map library could not load. Check your internet connection.</div>'; return; }
  map=L.map('map',{zoomControl:false,scrollWheelZoom:true}).setView([27,8],2);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'}).addTo(map);
  L.control.zoom({position:'bottomright'}).addTo(map);
  markerLayer=L.layerGroup().addTo(map); mapReady=true; renderMap();
}
function markerIcon(cat) { const symbol=CATEGORY[cat]?.icon||'⌖'; return L.divIcon({className:'',html:`<div class="custom-marker ${cat}"><span>${symbol}</span></div>`,iconSize:[34,34],iconAnchor:[17,30],popupAnchor:[0,-28]}); }
function renderMap() {
  const filtered=places.filter(p=>activeFilter==='all'||p.category===activeFilter);
  document.getElementById('allCount').textContent=places.length;
  document.getElementById('sideCount').textContent=places.length;
  document.getElementById('mapPlaceCount').textContent=places.length;
  document.getElementById('mapEmpty').classList.toggle('hidden',places.length>0);
  if(!mapReady)return;
  markerLayer.clearLayers();
  filtered.forEach(p=>{ if(typeof p.lat!=='number'||typeof p.lng!=='number')return; const marker=L.marker([p.lat,p.lng],{icon:markerIcon(p.category)}); marker.on('click',()=>showPlaceDetail(p.id)); marker.addTo(markerLayer); });
  if(places.length && !map._didFit){ fitPlaces(); map._didFit=true; }
  renderMapList();
}
function fitPlaces() { const valid=places.filter(p=>typeof p.lat==='number'&&typeof p.lng==='number'); if(!map||!valid.length)return; if(valid.length===1)map.setView([valid[0].lat,valid[0].lng],13); else map.fitBounds(L.latLngBounds(valid.map(p=>[p.lat,p.lng])).pad(.18),{maxZoom:12}); }
function renderMapList() {
  const q=norm(document.getElementById('mapSearch').value); const list=places.filter(p=>!q||norm(p.name+' '+p.address+' '+p.collection).includes(q)).slice(0,12);
  document.getElementById('mapPlaceList').innerHTML=list.length?list.map(placeRowHtml).join(''):'<div class="empty-list">No saved places yet.<br>Import a Reel to start collecting.</div>';
  document.querySelectorAll('#mapPlaceList [data-place-id]').forEach(el=>el.addEventListener('click',()=>{const p=places.find(x=>x.id===el.dataset.placeId); if(p&&map){map.setView([p.lat,p.lng],15);showPlaceDetail(p.id);}}));
}
function placeRowHtml(p) {const c=CATEGORY[p.category]||CATEGORY.other;return `<div class="place-row" data-place-id="${esc(p.id)}"><div class="place-icon ${esc(p.category)}">${c.icon}</div><div class="place-row-main"><strong>${esc(p.name)}</strong><small>${esc(p.address||p.collection||c.label)}</small></div><span class="place-arrow">↗</span></div>`;}
function renderSaved() {
  const q=norm(document.getElementById('savedSearch').value), cat=document.getElementById('savedCategory').value;
  const filtered=places.filter(p=>(cat==='all'||p.category===cat)&&(!q||norm(p.name+' '+p.address+' '+p.notes+' '+p.collection).includes(q)));
  document.getElementById('savedGrid').innerHTML=filtered.length?filtered.map(p=>{const c=CATEGORY[p.category]||CATEGORY.other;return `<article class="saved-card" data-place-id="${esc(p.id)}"><div class="saved-card-top"><div class="place-icon ${esc(p.category)}">${c.icon}</div><span class="category-label">${esc(c.label)}</span></div><h3>${esc(p.name)}</h3><p>${esc(p.address||'Location saved')}</p><p style="margin-top:8px;color:#7b887e">${esc(p.collection||'Unsorted')}</p></article>`;}).join(''):'<div class="empty-state">No places found. Import a Reel or add a place to your map.</div>';
  document.querySelectorAll('#savedGrid [data-place-id]').forEach(el=>el.addEventListener('click',()=>showPlaceDetail(el.dataset.placeId)));
}
function renderCollections() {
  const counts=Object.fromEntries(collections.map(c=>[c,places.filter(p=>p.collection===c).length]));
  document.getElementById('collectionsGrid').innerHTML=collections.map((c,i)=>`<article class="collection-card"><div><span class="collection-symbol">${['✳','◈','✦','⌁','◇'][i%5]}</span><h3>${esc(c)}</h3><p>${counts[c]||0} saved ${(counts[c]||0)===1?'place':'places'}</p></div><button data-collection="${esc(c)}">View places →</button></article>`).join('')+`<article class="collection-card"><div><span class="collection-symbol">＋</span><h3>Make a new list</h3><p>Organise your next adventure.</p></div><button id="collectionCardAdd">Create collection →</button></article>`;
  document.querySelectorAll('[data-collection]').forEach(el=>el.addEventListener('click',()=>{showScreen('savedScreen'); document.getElementById('savedSearch').value=el.dataset.collection; renderSaved();}));
  document.getElementById('collectionCardAdd')?.addEventListener('click',()=>openModal('collectionModal'));
}
function refreshCollectionSelect() {const el=document.getElementById('placeCollection'); el.innerHTML=collections.map(c=>`<option value="${esc(c)}">${esc(c)}</option>`).join('');}
function showPlaceDetail(id) {
  const p=places.find(x=>x.id===id); if(!p)return; selectedPlaceId=id;
  document.getElementById('detailTitle').textContent=p.name; document.getElementById('detailCategory').textContent=(CATEGORY[p.category]||CATEGORY.other).label.toUpperCase();
  document.getElementById('detailAddress').textContent=p.address||''; document.getElementById('detailNotes').textContent=p.notes||'No notes yet.';
  document.getElementById('detailCollection').textContent='Collection · '+(p.collection||'Unsorted');
  document.getElementById('directionsLink').href=`https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}`;
  const src=document.getElementById('sourceLink'); if(/^https?:\/\//i.test(p.sourceUrl||'')){src.href=p.sourceUrl;src.style.display='inline-flex';}else{src.style.display='none';}
  openModal('detailModal');
}
function makePlace(data,geo) {return {id:crypto.randomUUID?crypto.randomUUID():String(Date.now()+Math.random()),name:data.name.trim(),category:data.category||'other',address:geo.display_name||[data.city].filter(Boolean).join(''),lat:Number(geo.lat),lng:Number(geo.lon),collection:data.collection||'Unsorted',notes:data.notes||'',sourceUrl:data.sourceUrl||'',createdAt:new Date().toISOString()};}
function isDuplicate(candidate) {const n=norm(candidate.name);return places.find(p=>norm(p.name)===n && (Math.abs(p.lat-candidate.lat)<.002 && Math.abs(p.lng-candidate.lng)<.002 || norm(p.address)===norm(candidate.address)));}
function savePlace(candidate) {
  const dupe=isDuplicate(candidate); if(dupe){toast(`Already saved: ${dupe.name}`);return dupe;}
  places.unshift(candidate);saveState();renderMap();renderMapList();renderSaved();renderCollections();toast(`Saved ${candidate.name} to your map`);return candidate;
}
async function geocode(query) {
  const url='https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q='+encodeURIComponent(query);
  const r=await fetch(url,{headers:{'Accept-Language':navigator.language||'en'}}); if(!r.ok)throw new Error('Map search is temporarily unavailable.'); return await r.json();
}
let geocodeQueue=Promise.resolve();
function geocodeThrottled(query) { const run=geocodeQueue.then(()=>geocode(query)); geocodeQueue=run.catch(()=>{}).then(()=>new Promise(r=>setTimeout(r,1100))); return run; }
function renderGeoOptions(container,results,data,keepImporterOpen=false) {
  container.innerHTML='';
  if(!results.length){container.innerHTML='<div class="empty-list">No exact match found. Try adding a city or a nearby landmark.</div>';return;}
  results.forEach(g=>{const b=document.createElement('button');b.type='button';b.className='result-option';b.innerHTML=`<span><strong>${esc(g.name||g.display_name.split(',')[0])}</strong><small>${esc(g.display_name)}</small></span><span>＋</span>`;b.addEventListener('click',()=>{const place=makePlace(data,g);savePlace(place);if(keepImporterOpen){container.innerHTML=`<div class="import-status">✓ ${esc(place.name)} saved to your map. You can find another place from this Reel.</div>`;}else{closeModal('placeModal');document.getElementById('manualResults').innerHTML='';} if(map){map.setView([place.lat,place.lng],15);map._didFit=true;} });container.appendChild(b);});
}

// Manual place search
let manualDraft=null;
document.getElementById('placeForm').addEventListener('submit',async e=>{
  e.preventDefault(); const data={name:document.getElementById('placeName').value,city:document.getElementById('placeCity').value,category:document.getElementById('placeCategory').value,collection:document.getElementById('placeCollection').value,notes:document.getElementById('placeNotes').value,sourceUrl:document.getElementById('placeSource').value};
  manualDraft=data; const resultsBox=document.getElementById('manualResults');resultsBox.innerHTML='<div class="import-status">Finding matching map locations…</div>';
  try{const r=await geocodeThrottled([data.name,data.city].filter(Boolean).join(', '));renderGeoOptions(resultsBox,r,data);}catch(err){resultsBox.innerHTML=`<div class="import-status error">${esc(err.message)}</div>`;}
});
function openAddPlace(prefill={}) {refreshCollectionSelect();document.getElementById('placeForm').reset();document.getElementById('manualResults').innerHTML='';document.getElementById('placeCollection').value=collections.includes(prefill.collection)?prefill.collection:'Unsorted';for(const [k,id] of Object.entries({name:'placeName',city:'placeCity',category:'placeCategory',collection:'placeCollection',notes:'placeNotes',sourceUrl:'placeSource'})){if(prefill[k])document.getElementById(id).value=prefill[k];}openModal('placeModal');}

// Reel import backend; works best when deployed with the Netlify Function in this project.
let currentReelUrl='';
function isInstagramUrl(v){try{const u=new URL(v);return ['instagram.com','www.instagram.com','m.instagram.com','instagr.am','www.instagr.am'].includes(u.hostname.toLowerCase()) && /\/(reel|p|tv)\//i.test(u.pathname);}catch{return false;}}
function openImport(){document.getElementById('importForm').reset();document.getElementById('captionArea').hidden=true;document.getElementById('captionText').value='';document.getElementById('candidateList').innerHTML='';document.getElementById('importStatus').textContent='';currentReelUrl='';openModal('importModal');}
document.getElementById('pasteBtn').addEventListener('click',async()=>{try{document.getElementById('reelUrl').value=await navigator.clipboard.readText();}catch{document.getElementById('reelUrl').focus();toast('Tap and hold the box, then choose Paste.');}});
document.getElementById('importForm').addEventListener('submit',async e=>{
  e.preventDefault();const url=document.getElementById('reelUrl').value.trim();const status=document.getElementById('importStatus');const btn=document.getElementById('readReelBtn');
  if(!isInstagramUrl(url)){status.textContent='Please paste a valid public Instagram Reel, post or video link.';status.className='import-status error';return;}
  currentReelUrl=url;btn.disabled=true;btn.textContent='Reading public Reel info…';status.className='import-status';status.textContent='Checking whether Instagram makes a caption available…';
  try{const r=await fetch('/api/import-reel',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url})});if(!r.ok)throw new Error('Reel reader is not configured on this host yet.');const data=await r.json();
    document.getElementById('captionArea').hidden=false;document.getElementById('captionText').value=data.captionText||'';
    if(data.captionText){status.textContent='Caption text found. Check it below, then find the places mentioned.';}else{status.textContent=data.warning||'Instagram did not provide caption text for this link. Paste the Reel caption or place names below.';}
    if(data.places?.length){renderCandidates(data.places,url);status.textContent=`Found ${data.places.length} possible place${data.places.length===1?'':'s'}. Check each map match before saving.`;}
    if(!data.aiEnabled){document.getElementById('aiHint').textContent='Automatic name extraction is not enabled on this site yet. You can paste place names below, one per line.';}
  }catch(err){document.getElementById('captionArea').hidden=false;status.className='import-status error';status.textContent='Could not read the public caption automatically. Paste the Reel caption or place names below; you can still save the places.';document.getElementById('aiHint').textContent='The importer is available once the Netlify function is deployed. You can still add places manually.';}
  finally{btn.disabled=false;btn.innerHTML='✦ Read this Reel';}
});
function fallbackCandidates(text) {
  return text.split(/\n|[,;•|]+/).map(x=>x.replace(/^\s*[-–—#•]+\s*/, '').replace(/https?:\/\/\S+/g,'').trim()).filter(x=>x.length>=3&&x.length<=75&&!/^(@|follow|subscribe|save this|like and)/i.test(x)).slice(0,12).map(x=>({name:x,city:'',category:guessCategory(x)}));
}
function guessCategory(s){const x=s.toLowerCase();if(/cafe|coffee|bakery|tea|boba/.test(x))return'cafe';if(/restaurant|ramen|sushi|pizza|bar|noodle|food|brunch|dessert/.test(x))return'restaurant';if(/museum|temple|park|beach|palace|castle|viewpoint|tower|garden|attraction/.test(x))return'attraction';return'other';}
document.getElementById('extractPlacesBtn').addEventListener('click',async()=>{
  const text=document.getElementById('captionText').value.trim();if(!text){toast('Paste the caption or place names first.');return;}
  const status=document.getElementById('importStatus');status.className='import-status';status.textContent='Looking for place names…';
  try{const r=await fetch('/api/import-reel',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({captionText:text})});if(r.ok){const d=await r.json();if(d.places?.length){renderCandidates(d.places,currentReelUrl);status.textContent=`Found ${d.places.length} possible places. Choose the correct map match for each.`;return;}}}catch{}
  const candidates=fallbackCandidates(text);if(!candidates.length){status.textContent='No obvious place names found. Add a place by name instead.';return;}renderCandidates(candidates,currentReelUrl);status.textContent='Possible names are shown below. These are text suggestions, not verified places — check each one.';
});
function renderCandidates(candidates,sourceUrl){
  const host=document.getElementById('candidateList');host.innerHTML='';
  candidates.forEach((c,i)=>{const card=document.createElement('div');card.className='candidate-card';card.innerHTML=`<div class="candidate-head"><div><strong>${esc(c.name||c.title||'Possible place')}</strong><small>${esc(c.city||c.context||'Check the location before saving')}</small></div><button type="button" class="outline-button find-candidate">Find map match →</button></div><div class="geocode-results"></div>`;
    const btn=card.querySelector('.find-candidate'),results=card.querySelector('.geocode-results');btn.addEventListener('click',async()=>{btn.disabled=true;btn.textContent='Searching…';try{const q=[c.name||c.title,c.city].filter(Boolean).join(', ');const found=await geocodeThrottled(q);const data={name:c.name||c.title,category:CATEGORY[c.category]?c.category:guessCategory(c.name||c.title),collection:document.getElementById('placeCollection').value||'Unsorted',notes:'',sourceUrl};renderGeoOptions(results,found,data,true);}catch(err){results.innerHTML=`<div class="import-status error">${esc(err.message)}</div>`;}finally{btn.disabled=false;btn.textContent='Find map match →';}});host.appendChild(card);
  });
}

// Collections, backup and utility controls
document.getElementById('collectionForm').addEventListener('submit',e=>{e.preventDefault();const name=document.getElementById('collectionName').value.trim();if(!name)return;if(collections.some(c=>norm(c)===norm(name))){toast('That collection already exists.');return;}collections.push(name);saveState();refreshCollectionSelect();renderCollections();closeModal('collectionModal');document.getElementById('collectionForm').reset();toast(`Created ${name}`);});
function exportBackup(){const blob=new Blob([JSON.stringify({version:1,exportedAt:new Date().toISOString(),places,collections},null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='wandermap-backup.json';a.click();URL.revokeObjectURL(a.href);toast('Backup exported.');}
document.getElementById('exportBtn').addEventListener('click',exportBackup);document.getElementById('settingsExportBtn').addEventListener('click',exportBackup);
document.getElementById('backupInput').addEventListener('change',async e=>{const f=e.target.files?.[0];if(!f)return;try{const d=JSON.parse(await f.text());if(!Array.isArray(d.places)||!Array.isArray(d.collections))throw new Error('That file is not a WanderMap backup.');const ids=new Set(places.map(p=>p.id));d.places.forEach(p=>{if(p&&p.name&&Number.isFinite(Number(p.lat))&&Number.isFinite(Number(p.lng))&&!ids.has(p.id)){places.push({...p,lat:Number(p.lat),lng:Number(p.lng)});ids.add(p.id);}});collections=[...new Set([...collections,...d.collections])];saveState();refreshCollectionSelect();renderMap();renderSaved();renderCollections();toast('Backup imported.');closeModal('settingsModal');}catch(err){toast(err.message||'Could not import that file.');}e.target.value='';});
document.getElementById('settingsBtn').addEventListener('click',()=>openModal('settingsModal'));
document.getElementById('deletePlaceBtn').addEventListener('click',()=>{if(!selectedPlaceId)return;places=places.filter(p=>p.id!==selectedPlaceId);saveState();renderMap();renderSaved();renderCollections();closeModal('detailModal');toast('Place removed from your map.');});

// Navigation + buttons
document.querySelectorAll('.nav-item[data-screen]').forEach(b=>b.addEventListener('click',()=>showScreen(b.dataset.screen)));
['openImportBtn','navImportBtn'].forEach(id=>document.getElementById(id).addEventListener('click',openImport));
['emptyAddBtn','savedAddBtn'].forEach(id=>document.getElementById(id).addEventListener('click',()=>openAddPlace()));
document.getElementById('newCollectionBtn').addEventListener('click',()=>openModal('collectionModal'));
document.getElementById('viewAllBtn').addEventListener('click',()=>showScreen('savedScreen'));
document.getElementById('mapSearch').addEventListener('input',renderMapList);
document.getElementById('savedSearch').addEventListener('input',renderSaved);
document.getElementById('savedCategory').addEventListener('change',renderSaved);
document.getElementById('mapFilters').addEventListener('click',e=>{const b=e.target.closest('[data-filter]');if(!b)return;activeFilter=b.dataset.filter;document.querySelectorAll('.filter-chip').forEach(x=>x.classList.toggle('selected',x===b));renderMap();});
document.querySelectorAll('[data-close]').forEach(b=>b.addEventListener('click',()=>closeModal(b.dataset.close)));
document.querySelectorAll('.modal-backdrop').forEach(back=>back.addEventListener('click',e=>{if(e.target===back)closeModal(back.id);}));
document.addEventListener('keydown',e=>{if(e.key==='Escape'){const active=document.querySelector('.modal-backdrop.open');if(active)closeModal(active.id);}});

// Android PWA share target: incoming Reel link is passed into the importer.
function handleSharedLink(){const p=new URLSearchParams(location.search);const shared=p.get('url')||p.get('text')||'';if(shared){const match=shared.match(/https?:\/\/[^\s]+/);document.getElementById('reelUrl').value=match?match[0]:shared;openModal('importModal');history.replaceState({},'',location.pathname);}}

refreshCollectionSelect();initMap();renderMapList();renderSaved();renderCollections();handleSharedLink();
if('serviceWorker' in navigator){window.addEventListener('load',()=>navigator.serviceWorker.register('/sw.js').catch(()=>{}));}
