// ---------------------------------------------------------------
// Wastedology : l'interface
// Recherche (lieu + rayon ou image + région), modificateurs, liste
// notée, fiches, carte, Mes lieux, carnet, tournée, surveillance.
// ---------------------------------------------------------------
(function () {
  const { $, esc, map, toast, distanceM, fmtDist, fmtNote, readJson, writeJson, SOURCES_INFO, PIN_STATUSES } = WS;
  const PAGE = 30;
  const icon = (id, cls) => `<svg class="icon${cls ? ' ' + cls : ''}"><use href="#${id}"/></svg>`;
  const isMobile = () => window.matchMedia('(max-width: 760px)').matches;

  // -------------------------------------------------------------
  // Préférences : modificateurs et réglages
  // -------------------------------------------------------------
  const MODS_STORAGE = 'wastedology.mods';
  const SETTINGS_STORAGE = 'wastedology.settings';
  const DEFAULT_MODS = {
    types: [], minNote: 1, standing: true, crossed: false, discreet: false, photo: false,
    hideSaved: false, travel: 0, travelProfile: 'driving-car', closedYears: 2, sources: {}
  };
  let mods = Object.assign({}, DEFAULT_MODS, readJson(MODS_STORAGE, {}));
  const settings = Object.assign({ theme: 'dark', wikimapiaKey: '' }, readJson(SETTINGS_STORAGE, {}));
  // Clé Wikimapia saisie avec l'ancienne version de la page
  try {
    if (!settings.wikimapiaKey) settings.wikimapiaKey = localStorage.getItem('wastedology.wikimapiaKey') || '';
  } catch (err) { /* stockage indisponible */ }

  function saveSettings() {
    writeJson(SETTINGS_STORAGE, settings);
    try { localStorage.setItem('wastedology.wikimapiaKey', settings.wikimapiaKey); } catch (err) { /* stockage indisponible */ }
  }

  function applyTheme() {
    const dark = settings.theme === 'dark' ||
      (settings.theme === 'auto' && !window.matchMedia('(prefers-color-scheme: light)').matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    document.querySelector('meta[name=theme-color]').setAttribute('content', dark ? '#0e0f11' : '#f4f3f0');
  }
  applyTheme();
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyTheme);

  // -------------------------------------------------------------
  // Petits composants
  // -------------------------------------------------------------
  function radioGroup(el, attr, onChange) {
    el.addEventListener('click', e => {
      const btn = e.target.closest('[role=radio]');
      if (!btn) return;
      el.querySelectorAll('[role=radio]').forEach(b => b.setAttribute('aria-checked', String(b === btn)));
      onChange(btn.getAttribute(attr), btn);
    });
  }

  function setRadio(el, attr, value) {
    el.querySelectorAll('[role=radio]').forEach(b => b.setAttribute('aria-checked', String(b.getAttribute(attr) === String(value))));
  }

  function rangeFill(input) {
    const pct = (input.value - input.min) / (input.max - input.min) * 100;
    input.style.setProperty('--fill', pct + '%');
  }

  function askText(title, value) {
    return new Promise(resolve => {
      const dlg = $('askDialog');
      $('askTitle').textContent = title;
      $('askInput').value = value || '';
      dlg.returnValue = '';
      dlg.showModal();
      $('askInput').select();
      dlg.addEventListener('close', () => {
        resolve(dlg.returnValue === 'ok' && $('askInput').value.trim() ? $('askInput').value.trim() : null);
      }, { once: true });
    });
  }

  function currentPosition() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error('géolocalisation indisponible'));
      navigator.geolocation.getCurrentPosition(
        p => resolve([p.coords.latitude, p.coords.longitude]),
        reject,
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
    });
  }

  // Images de secours : une photo qui ne charge pas laisse place à la vue du ciel
  document.addEventListener('error', e => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    const next = img.getAttribute('data-fallback');
    if (next) {
      img.removeAttribute('data-fallback');
      img.src = next;
      const tag = img.parentElement && img.parentElement.querySelector('.thumb-tag');
      if (tag) tag.textContent = 'Vue du ciel';
    } else if (img.hasAttribute('data-hide-broken')) {
      img.style.visibility = 'hidden';
    }
  }, true);

  // -------------------------------------------------------------
  // Recherche d'un lieu (adresse, ville, coordonnées, position)
  // -------------------------------------------------------------
  function parseCoords(text) {
    const m = text.trim().match(/^(-?\d+(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d+(?:[.,]\d+)?)$/);
    if (!m) return null;
    const lat = parseFloat(m[1].replace(',', '.')), lng = parseFloat(m[2].replace(',', '.'));
    return lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 ? [lat, lng] : null;
  }

  async function geocode(q, autocomplete) {
    const params = `q=${encodeURIComponent(q)}&limit=6` + (autocomplete ? '&autocomplete=1' : '');
    const toItems = data => (data.features || []).map(f => ({
      label: f.properties.label || f.properties.name,
      detail: f.properties.context || '',
      kind: f.properties.type,
      center: [f.geometry.coordinates[1], f.geometry.coordinates[0]]
    }));
    let french = [];
    for (const base of ['https://data.geopf.fr/geocodage/search?', 'https://api-adresse.data.gouv.fr/search/?']) {
      try {
        const data = await WS.getJson(base + params);
        french = toItems(data);
        // Score faible : sans doute un lieu hors de France (Pologne…), on demande aussi à OpenStreetMap
        const best = Math.max(0, ...(data.features || []).map(f => f.properties.score || 0));
        if (french.length && best >= 0.6) return french;
        break;
      } catch (err) { /* service suivant */ }
    }
    if (autocomplete) {
      // Suggestions hors de France : Photon (OpenStreetMap), fait pour la saisie au fil de l'eau
      try {
        const data = await WS.getJson('https://photon.komoot.io/api/?limit=5&q=' + encodeURIComponent(q));
        const osm = (data.features || []).map(f => {
          const p = f.properties || {};
          return {
            label: [p.name, p.city && p.city !== p.name ? p.city : ''].filter(Boolean).join(', '),
            detail: [p.county || p.state, p.country].filter(Boolean).join(', '),
            kind: /^(city|town|village)$/.test(p.type || p.osm_value) ? 'municipality' : p.type,
            center: [f.geometry.coordinates[1], f.geometry.coordinates[0]]
          };
        }).filter(it => it.label);
        return osm.concat(french).slice(0, 6);
      } catch (err) {
        return french;
      }
    }
    try {
      const osm = await nominatim(q);
      if (osm.length) return osm.concat(french).slice(0, 6);
    } catch (err) {
      if (french.length) return french;
      throw err;
    }
    return french;
  }

  async function nominatim(q) {
    // Hors de France ou lieu-dit : recherche OpenStreetMap
    const data = await WS.getJson('https://nominatim.openstreetmap.org/search?format=json&limit=5&q=' + encodeURIComponent(q));
    return data.map(r => ({ label: r.display_name.split(',').slice(0, 2).join(','), detail: r.display_name, center: [+r.lat, +r.lon] }));
  }

  function placeInput(inputId, listId, locateId) {
    const input = $(inputId), list = $(listId);
    const state = { loc: null, items: [], active: -1 };
    let timer = null, seq = 0;

    function close() { list.hidden = true; state.active = -1; }

    function pick(item) {
      state.loc = { label: item.label, center: item.center };
      input.value = item.label;
      close();
    }

    function render() {
      list.innerHTML = state.items.map((it, i) => `
        <button type="button" role="option" data-i="${i}" class="${i === state.active ? 'is-active' : ''}">
          ${icon(it.kind === 'municipality' ? 'i-map' : 'i-pin')}
          <span class="grow">${esc(it.label)}${it.detail ? `<small>${esc(it.detail)}</small>` : ''}</span>
        </button>`).join('');
      list.hidden = !state.items.length;
    }

    input.addEventListener('input', () => {
      state.loc = null;
      clearTimeout(timer);
      const q = input.value.trim();
      const coords = parseCoords(q);
      if (coords) {
        state.loc = { label: coords.map(v => v.toFixed(5)).join(', '), center: coords };
        state.items = [];
        close();
        return;
      }
      if (q.length < 3) { state.items = []; close(); return; }
      timer = setTimeout(async () => {
        const my = ++seq;
        const items = await geocode(q, true).catch(() => []);
        if (my !== seq) return;
        state.items = items;
        state.active = -1;
        render();
      }, 250);
    });

    input.addEventListener('keydown', e => {
      if (list.hidden) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = state.items.length;
        state.active = (state.active + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
        render();
      } else if (e.key === 'Enter' && state.active >= 0) {
        e.preventDefault();
        pick(state.items[state.active]);
      } else if (e.key === 'Escape') {
        close();
      }
    });

    list.addEventListener('mousedown', e => e.preventDefault());
    list.addEventListener('click', e => {
      const b = e.target.closest('[data-i]');
      if (b) pick(state.items[+b.dataset.i]);
    });
    input.addEventListener('blur', () => setTimeout(close, 150));

    $(locateId).addEventListener('click', async () => {
      input.value = 'Recherche de votre position…';
      try {
        const c = await currentPosition();
        state.loc = { label: 'Ma position', center: c };
        input.value = 'Ma position';
      } catch (err) {
        input.value = '';
        toast('Position indisponible : autorisez la localisation ou tapez une adresse');
      }
    });

    // Lieu tapé sans choisir de suggestion : on prend le premier résultat
    state.resolve = async () => {
      if (state.loc) return state.loc;
      const q = input.value.trim();
      if (!q) {
        const c = map.getCenter();
        if (map.getZoom() >= 9) return (state.loc = { label: 'Centre de la carte', center: [c.lat, c.lng] });
        return null;
      }
      const items = state.items.length ? state.items : await geocode(q, false).catch(() => []);
      if (!items.length) return null;
      pick(items[0]);
      return state.loc;
    };
    state.set = loc => { state.loc = loc; input.value = loc.label; };
    return state;
  }

  const zonePlace = placeInput('zoneInput', 'zoneSuggest', 'zoneLocate');
  const imgPlace = placeInput('imgInput', 'imgSuggest', 'imgLocate');

  ['zoneRadius', 'imgRadius'].forEach(id => {
    const input = $(id);
    const update = () => { $(id + 'Out').textContent = input.value + ' km'; rangeFill(input); };
    input.addEventListener('input', update);
    update();
  });

  // -------------------------------------------------------------
  // Onglets, mode, vue carte sur téléphone
  // -------------------------------------------------------------
  function showTab(name) {
    $('tabExplore').setAttribute('aria-selected', String(name === 'explore'));
    $('tabSaved').setAttribute('aria-selected', String(name === 'saved'));
    $('viewExplore').hidden = name !== 'explore';
    $('viewSaved').hidden = name !== 'saved';
    if (name === 'saved') renderSaved();
  }
  $('tabExplore').addEventListener('click', () => showTab('explore'));
  $('tabSaved').addEventListener('click', () => showTab('saved'));

  let mode = 'zone';
  function setMode(m) {
    mode = m;
    setRadio(document.querySelector('[aria-label="Mode de recherche"]'), 'data-mode', m);
    $('zoneForm').hidden = m !== 'zone';
    $('imageForm').hidden = m !== 'image';
    if (m === 'image' && !imgPlace.loc && zonePlace.loc) imgPlace.set(zonePlace.loc);
    if (m === 'zone' && !zonePlace.loc && imgPlace.loc) zonePlace.set(imgPlace.loc);
  }
  radioGroup(document.querySelector('[aria-label="Mode de recherche"]'), 'data-mode', m => {
    setMode(m);
    $('searchArea').classList.remove('is-collapsed');
  });

  function setMapView(on) {
    document.body.classList.toggle('show-map', on);
    $('viewToggle').innerHTML = on ? `${icon('i-list', 'sm')}<span>Liste</span>` : `${icon('i-map', 'sm')}<span>Carte</span>`;
    setTimeout(() => { map.invalidateSize(); updateCompareClip(); }, 50);
  }
  $('viewToggle').addEventListener('click', () => setMapView(!document.body.classList.contains('show-map')));

  // -------------------------------------------------------------
  // Modificateurs
  // -------------------------------------------------------------
  const FETCH_MODS = ['standing', 'travel', 'travelProfile', 'closedYears', 'discreet', 'sources', 'types'];

  function buildModsDialog() {
    $('modTypes').innerHTML = WS.TYPES.map(t =>
      `<button type="button" class="chip" data-type="${t.id}" aria-pressed="${mods.types.includes(t.id)}">${icon('t-' + t.icon)}${esc(t.label)}</button>`).join('');
    $('modMin').value = mods.minNote;
    updateMinOut();
    $('modStanding').checked = mods.standing;
    $('modCrossed').checked = mods.crossed;
    $('modDiscreet').checked = mods.discreet;
    $('modPhoto').checked = mods.photo;
    $('modHideSaved').checked = mods.hideSaved;
    $('modTravel').value = String(mods.travel);
    $('modProfile').value = mods.travelProfile;
    setRadio($('modClosed'), 'data-v', mods.closedYears);
    $('modSources').innerHTML = WS.SEARCH_SOURCES.map(s => {
      const locked = s.needsKey && !settings.wikimapiaKey;
      return `<div class="switch-row">
        <div class="grow"><strong>${esc(s.label)}</strong><span>${esc(s.hint)}${locked ? ' · ajoutez la clé dans les réglages' : ''}</span></div>
        <label class="switch"><input type="checkbox" data-source="${s.id}" ${mods.sources[s.id] !== false && !locked ? 'checked' : ''} ${locked ? 'disabled' : ''}><span></span></label>
      </div>`;
    }).join('');
  }

  function updateMinOut() {
    const v = parseFloat($('modMin').value);
    $('modMinOut').textContent = v <= 1 ? 'toutes' : `${fmtNote(v)} / 10 et plus`;
    rangeFill($('modMin'));
  }

  $('modMin').addEventListener('input', updateMinOut);
  $('modTypes').addEventListener('click', e => {
    const chip = e.target.closest('.chip');
    if (chip) chip.setAttribute('aria-pressed', String(chip.getAttribute('aria-pressed') !== 'true'));
  });
  radioGroup($('modClosed'), 'data-v', () => {});

  function readModsDialog() {
    const sources = {};
    $('modSources').querySelectorAll('[data-source]').forEach(i => { if (!i.checked && !i.disabled) sources[i.dataset.source] = false; });
    return {
      types: Array.from($('modTypes').querySelectorAll('[aria-pressed=true]')).map(c => c.dataset.type),
      minNote: parseFloat($('modMin').value),
      standing: $('modStanding').checked,
      crossed: $('modCrossed').checked,
      discreet: $('modDiscreet').checked,
      photo: $('modPhoto').checked,
      hideSaved: $('modHideSaved').checked,
      travel: parseInt($('modTravel').value, 10),
      travelProfile: $('modProfile').value,
      closedYears: parseFloat($('modClosed').querySelector('[aria-checked=true]').dataset.v),
      sources
    };
  }

  function activeMods(m) {
    const out = [];
    if (m.types.length) out.push(m.types.length === 1 ? WS.typeInfo(m.types[0]).label : `${m.types.length} types de lieux`);
    if (m.minNote > 1) out.push(`note ≥ ${fmtNote(m.minNote)}`);
    if (m.crossed) out.push('recoupés');
    if (m.discreet) out.push('discrets');
    if (m.photo) out.push('avec photo');
    if (m.hideSaved) out.push('sans mes lieux');
    if (m.travel) out.push(`≤ ${m.travel} min ${({ 'driving-car': 'en voiture', 'cycling-regular': 'à vélo', 'foot-walking': 'à pied' })[m.travelProfile]}`);
    const off = WS.SEARCH_SOURCES.filter(s => m.sources[s.id] === false).length;
    if (off) out.push(`${off} source${off > 1 ? 's' : ''} coupée${off > 1 ? 's' : ''}`);
    return out;
  }

  function renderModsSummary() {
    const list = activeMods(mods);
    $('modsSummary').textContent = list.length ? list.join(' · ') : 'Tous les lieux, toutes les sources';
    $('modsCount').hidden = !list.length;
    $('modsCount').textContent = list.length;
    $('modsCount').classList.toggle('hot', list.length > 0);
    $('modsCount2').hidden = !list.length;
    $('modsCount2').textContent = list.length;
  }

  function openMods() {
    buildModsDialog();
    $('modsDialog').returnValue = '';
    $('modsDialog').showModal();
  }
  $('modsBtn').addEventListener('click', openMods);
  $('modsBtn2').addEventListener('click', openMods);

  $('modsReset').addEventListener('click', () => {
    const keep = mods;
    mods = Object.assign({}, DEFAULT_MODS, { sources: {} });
    buildModsDialog();
    mods = keep;
  });

  $('modsDialog').addEventListener('close', () => {
    if ($('modsDialog').returnValue !== 'ok') return;
    const before = mods;
    mods = readModsDialog();
    writeJson(MODS_STORAGE, mods);
    renderModsSummary();
    if (!lastResult || lastResult.kind !== 'zone') return;
    const refetch = FETCH_MODS.some(k => JSON.stringify(before[k]) !== JSON.stringify(mods[k]));
    if (refetch) runZoneSearch(lastResult.search);
    else renderResults();
  });

  renderModsSummary();

  // -------------------------------------------------------------
  // Carte : calques des résultats
  // -------------------------------------------------------------
  const areaLayer = L.featureGroup().addTo(map);
  const placeLayer = L.featureGroup().addTo(map);
  const pinLayer = L.featureGroup().addTo(map);
  const matchLayer = L.featureGroup().addTo(map);
  const extraLayer = L.featureGroup().addTo(map);
  const markers = new Map();

  function placeMarker(place) {
    const saved = place.pin && place.pin.status !== 'faux';
    const html = `<div class="mk ${WS.noteClass(place.score.note)}${place.sources.size > 1 ? ' cross' : ''}" data-id="${esc(place.id)}">${saved ? '★ ' : ''}${fmtNote(place.score.note)}</div>`;
    const m = L.marker([place.lat, place.lng], {
      icon: L.divIcon({ className: 'mk-wrap', html, iconSize: [0, 0] }),
      title: place.name,
      riseOnHover: true,
      zIndexOffset: Math.round(place.score.value * 10)
    });
    m.on('click', () => openPlace(place.id, true));
    m.on('mouseover', () => highlightCard(place.id, true));
    m.on('mouseout', () => highlightCard(place.id, false));
    return m;
  }

  function highlightCard(id, on) {
    const card = document.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
    if (card) card.classList.toggle('is-hover', on);
  }

  function highlightMarker(id, on) {
    const el = document.querySelector(`.mk[data-id="${CSS.escape(id)}"]`);
    if (el) el.classList.toggle('is-active', on);
  }

  function renderPinMarkers() {
    pinLayer.clearLayers();
    const shown = lastResult && lastResult.kind === 'zone' ? lastResult.visible : [];
    WS.pins.forEach(pin => {
      if (shown.some(p => p.pin === pin)) return;
      const m = L.marker([pin.lat, pin.lng], {
        icon: L.divIcon({ className: 'mk-wrap', html: `<div class="mk-saved ${pin.status}" title="${esc(pin.name)}"><svg><use href="#${pin.status === 'faux' ? 'i-x' : pin.status === 'confirme' ? 'i-check' : 'i-star'}"/></svg></div>`, iconSize: [0, 0] }),
        title: pin.name
      });
      m.on('click', () => openPin(pin, true));
      m.addTo(pinLayer);
    });
  }

  // -------------------------------------------------------------
  // Recherche lieu + rayon
  // -------------------------------------------------------------
  let lastResult = null;
  let running = null;
  let renderLimit = PAGE;

  const STEP_LABELS = {
    travel: 'Zone atteignable en voiture, vélo ou à pied',
    activity: 'Lieux rouverts ou activité autour',
    discretion: 'Discrétion des meilleurs lieux'
  };

  function buildSteps(list) {
    $('steps').innerHTML = list.map(s => `
      <li data-step="${s.id}"><span class="step-icon">${icon('i-clock', 'sm')}</span><span class="grow">${esc(s.label)}</span><small></small></li>`).join('');
    updateProgressBar();
  }

  function setStep(id, state, info) {
    const li = $('steps').querySelector(`[data-step="${id}"]`);
    if (!li) return;
    li.className = 'is-' + state;
    const iconEl = li.querySelector('.step-icon');
    iconEl.innerHTML = state === 'running' ? '<span class="spinner"></span>'
      : state === 'done' ? icon('i-check', 'sm')
      : state === 'error' ? icon('i-alert', 'sm')
      : state === 'skipped' ? '–' : icon('i-clock', 'sm');
    let text = '';
    if (state === 'done') text = typeof info === 'number' ? `${info} trouvé${info > 1 ? 's' : ''}` : (info || '');
    else if (state === 'error' || state === 'skipped') text = info || '';
    else if (state === 'running' && info) text = info;
    if (id === 'discretion' && state === 'done') text = `${info} lieux mesurés`;
    li.querySelector('small').textContent = text;
    updateProgressBar();
  }

  function updateProgressBar() {
    const all = $('steps').querySelectorAll('li');
    const done = $('steps').querySelectorAll('li.is-done, li.is-error, li.is-skipped');
    $('progressBar').style.width = (all.length ? 100 * done.length / all.length : 0) + '%';
  }

  function startRunning(title) {
    if (running) running.abort();
    running = new AbortController();
    $('progress').hidden = false;
    $('progressTitle').textContent = title;
    $('progressSpin').hidden = false;
    $('zoneGo').disabled = $('imgGo').disabled = true;
    return running.signal;
  }

  function stopRunning(signal) {
    if (running && running.signal !== signal) return; // une autre recherche a pris le relais
    running = null;
    $('progress').hidden = true;
    $('zoneGo').disabled = $('imgGo').disabled = false;
  }

  $('cancelBtn').addEventListener('click', () => {
    if (running) running.abort();
  });

  $('zoneForm').addEventListener('submit', async e => {
    e.preventDefault();
    const loc = await zonePlace.resolve();
    if (!loc) {
      toast('Lieu introuvable : essayez une ville, une adresse ou des coordonnées');
      $('zoneInput').focus();
      return;
    }
    runZoneSearch({ label: loc.label, center: loc.center, radius: parseInt($('zoneRadius').value, 10) * 1000 });
  });

  function collapseForm(on) {
    $('searchArea').classList.toggle('is-collapsed', on);
  }

  async function runZoneSearch(search) {
    const signal = startRunning('Recherche en cours');
    collapseForm(true);
    closeDetail();
    showTab('explore');
    $('emptyState').hidden = true;
    $('results').hidden = true;
    matchLayer.clearLayers();
    extraLayer.clearLayers();
    areaLayer.clearLayers();
    L.circle(search.center, { radius: search.radius, color: '#ff6b2c', weight: 2, fill: true, fillOpacity: 0.04, dashArray: '6 6', interactive: false }).addTo(areaLayer);
    map.fitBounds(areaLayer.getBounds(), { padding: [20, 20] });
    try { history.replaceState(null, '', `#${search.center[0].toFixed(5)},${search.center[1].toFixed(5)},${search.radius / 1000}`); } catch (err) { /* sans importance */ }

    const steps = WS.SEARCH_SOURCES.map(s => ({ id: s.id, label: s.label }));
    if (mods.travel) steps.unshift({ id: 'travel', label: STEP_LABELS.travel });
    steps.push({ id: 'activity', label: STEP_LABELS.activity });
    if (mods.discreet) steps.push({ id: 'discretion', label: STEP_LABELS.discretion });
    buildSteps(steps);

    lastResult = { kind: 'zone', search, places: [], visible: [], failures: [] };
    renderLimit = PAGE;
    const ctx = { center: search.center, radius: search.radius, mods, settings, signal };
    try {
      await WS.runSearch(ctx, {
        onSource: (...args) => { if (!signal.aborted) setStep(...args); },
        onPlaces: (result, phase) => {
          if (signal.aborted) return;
          lastResult.places = result.places;
          lastResult.failures = result.failures;
          lastResult.isochrone = result.isochrone;
          if (!lastResult.drawnExtras) {
            lastResult.drawnExtras = true;
            if (result.isochrone) {
              L.geoJSON(result.isochrone, { style: { color: '#3e8ef7', weight: 2, fillOpacity: 0.06 }, interactive: false }).addTo(areaLayer);
            }
          }
          if (result.railLines && !lastResult.railDrawn) {
            lastResult.railDrawn = true;
            L.geoJSON(result.railLines, { style: { color: SOURCES_INFO.rail.color, weight: 3, dashArray: '8 6', opacity: 0.8 }, interactive: false }).addTo(extraLayer);
          }
          renderResults();
        }
      });
      $('progress').hidden = true;
    } catch (err) {
      if (signal.aborted) {
        if (running && running.signal === signal) toast('Recherche annulée');
      } else { console.error(err); toast('La recherche a échoué, réessayez'); }
    } finally {
      stopRunning(signal);
      if (!signal.aborted || !running) renderResults();
    }
  }

  function filterPlaces(places) {
    const hidden = { count: 0 };
    const visible = places.filter(p => {
      let keep = true;
      if (p.pin && p.pin.status === 'faux') keep = false;
      else if (mods.types.length && !mods.types.includes(p.type)) keep = false;
      else if (p.score.note < mods.minNote) keep = false;
      else if (mods.crossed && p.sources.size < 2) keep = false;
      else if (mods.photo && !p.images.length) keep = false;
      else if (mods.hideSaved && p.pin) keep = false;
      else if (lastResult.isochrone && !WS.inGeoJson(lastResult.isochrone, p.lat, p.lng)) keep = false;
      else if (mods.discreet && p.discretion && p.discretion.score < 40) keep = false;
      if (!keep) hidden.count++;
      return keep;
    });
    const sort = $('sortSelect').value;
    visible.sort((a, b) => {
      if (sort === 'distance') return a.distance - b.distance;
      if (sort === 'sources') return b.sources.size - a.sources.size || b.score.value - a.score.value;
      return b.score.value - a.score.value || b.sources.size - a.sources.size || a.distance - b.distance;
    });
    return { visible, hidden: hidden.count };
  }

  function thumbHtml(place, size) {
    const aerial = WS.aerialUrl(place.lat, place.lng, { w: size, h: size, span: 160 });
    const photo = place.images[0];
    if (photo) {
      return `<img src="${esc(photo.url)}" alt="" loading="lazy" referrerpolicy="no-referrer" ${aerial ? `data-fallback="${esc(aerial)}"` : 'data-hide-broken'}><span class="thumb-tag">Photo</span>`;
    }
    return aerial ? `<img src="${esc(aerial)}" alt="" loading="lazy" data-hide-broken><span class="thumb-tag">Vue du ciel</span>` : '';
  }

  function placeSubtitle(p) {
    return [WS.typeInfo(p.type).label, p.commune, fmtDist(p.distance)].filter(Boolean).join(' · ');
  }

  function cardHtml(p, rank) {
    const saved = p.pin && p.pin.status !== 'faux';
    const sourcesTags = Array.from(p.sources).slice(0, 3).map(s => `<span class="tag">${esc(SOURCES_INFO[s].short)}</span>`).join('');
    return `
      <li>
        <div class="card" role="button" tabindex="0" data-id="${esc(p.id)}" aria-label="${esc(p.name)}, note ${fmtNote(p.score.note)} sur 10">
          <div class="thumb">${thumbHtml(p, 240)}<span class="rank">#${rank}</span></div>
          <div class="card-body">
            <div class="card-top">
              <div class="card-title"><strong>${esc(p.name)}</strong><span>${esc(placeSubtitle(p))}</span></div>
              <div class="note ${WS.noteClass(p.score.note)}" title="${WS.noteLabel(p.score.note)}">${fmtNote(p.score.note)}<small>/10</small></div>
            </div>
            <div class="card-meta">
              ${p.sources.size > 1 ? `<span class="tag accent">${icon('i-shield-check')}${p.sources.size} sources</span>` : ''}
              ${sourcesTags}
              ${p.check && p.check.here && p.check.here.length ? `<span class="tag bad">${icon('i-alert')}rouvert</span>`
                : p.check && (p.check.active.length || p.check.works) ? `<span class="tag bad">${icon('i-alert')}activité proche</span>` : ''}
              ${p.discretion ? `<span class="tag ${p.discretion.score >= 70 ? 'ok' : p.discretion.score < 40 ? 'bad' : ''}">${icon('i-eye')}${WS.discretionLabel(p.discretion)}</span>` : ''}
            </div>
          </div>
          <button type="button" class="save-btn${saved ? ' is-on' : ''}" data-save="${esc(p.id)}" aria-label="${saved ? 'Retirer de mes lieux' : 'Enregistrer dans mes lieux'}" title="${saved ? 'Dans mes lieux' : 'Enregistrer'}">${icon('i-star', 'sm')}</button>
        </div>
      </li>`;
  }

  function renderResults() {
    if (!lastResult) return;
    if (lastResult.kind === 'image') return renderMatches();
    const { visible, hidden } = filterPlaces(lastResult.places);
    lastResult.visible = visible;
    const search = lastResult.search;
    $('results').hidden = false;
    $('emptyState').hidden = true;
    $('legend').hidden = false;
    $('watchZoneBtn').hidden = false;
    $('sortSelect').hidden = false;
    $('modsBtn2').hidden = false;
    $('resultsTitle').textContent = visible.length
      ? `${visible.length} lieu${visible.length > 1 ? 'x' : ''} trouvé${visible.length > 1 ? 's' : ''}`
      : running ? 'Recherche en cours…' : 'Aucun lieu trouvé';
    $('resultsSub').textContent = `Autour de ${search.label} · ${search.radius / 1000} km` +
      (hidden ? ` · ${hidden} masqué${hidden > 1 ? 's' : ''} par vos modificateurs` : '');

    const notices = [];
    if (lastResult.failures.length) {
      notices.push(`<div class="notice">${icon('i-alert')}<span>Indisponible pour le moment : ${lastResult.failures.map(id => esc(WS.SEARCH_SOURCES.find(s => s.id === id).label)).join(', ')}. Les autres sources ont répondu.</span></div>`);
    }
    if (!visible.length && !running) {
      notices.push(`<div class="notice">${icon('i-info')}<span>${hidden ? 'Des lieux existent mais vos modificateurs les masquent. Allégez-les ou agrandissez le rayon.' : 'Rien dans ce rayon. Agrandissez-le ou essayez une zone plus rurale ou plus industrielle.'}</span></div>`);
    }
    $('resultsNotice').innerHTML = notices.join('');

    $('cards').innerHTML = visible.slice(0, renderLimit).map((p, i) => cardHtml(p, i + 1)).join('');
    $('moreBtn').hidden = visible.length <= renderLimit;
    $('moreBtn').textContent = `Afficher plus de lieux (${visible.length - renderLimit} de plus)`;

    placeLayer.clearLayers();
    markers.clear();
    visible.slice(0, 400).forEach(p => {
      const m = placeMarker(p);
      m.addTo(placeLayer);
      markers.set(p.id, m);
    });
    renderPinMarkers();
  }

  $('sortSelect').addEventListener('change', () => { renderLimit = PAGE; renderResults(); });
  $('moreBtn').addEventListener('click', () => { renderLimit += PAGE; renderResults(); });
  $('newSearchBtn').addEventListener('click', () => {
    collapseForm(false);
    $('viewExplore').scrollTo({ top: 0, behavior: 'smooth' });
    (mode === 'zone' ? $('zoneInput') : $('imgInput')).focus();
  });

  $('cards').addEventListener('click', e => {
    const save = e.target.closest('[data-save]');
    if (save) {
      e.stopPropagation();
      toggleSave(findPlace(save.dataset.save));
      return;
    }
    const card = e.target.closest('.card');
    if (card) openPlace(card.dataset.id);
  });
  $('cards').addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('card')) {
      e.preventDefault();
      openPlace(e.target.dataset.id);
    }
  });
  $('cards').addEventListener('mouseover', e => {
    const card = e.target.closest('.card');
    if (card) highlightMarker(card.dataset.id, true);
  });
  $('cards').addEventListener('mouseout', e => {
    const card = e.target.closest('.card');
    if (card && !card.contains(e.relatedTarget)) highlightMarker(card.dataset.id, false);
  });

  function findPlace(id) {
    if (!lastResult) return null;
    if (lastResult.kind === 'image') return lastResult.matches.find(m => m.id === id);
    return lastResult.places.find(p => p.id === id);
  }

  // -------------------------------------------------------------
  // Enregistrer un lieu
  // -------------------------------------------------------------
  function toggleSave(place) {
    if (!place) return;
    const pin = WS.findPin(place.lat, place.lng);
    if (pin) {
      WS.removePin(pin);
      toast('Retiré de Mes lieux');
    } else {
      const realPhoto = (place.images || []).find(i => i.url);
      WS.addPin({
        lat: place.lat, lng: place.lng,
        name: place.realName || place.name,
        source: place.score ? place.score.main : (place.source || 'manuel'),
        type: place.type, note: place.score ? Math.round(place.score.note * 10) / 10 : undefined,
        commune: place.commune || undefined,
        photo: realPhoto ? realPhoto.url : undefined,
        sources: place.sources ? Array.from(place.sources) : undefined
      });
      toast('Ajouté à Mes lieux · À visiter');
    }
  }

  WS.on('pins', () => {
    $('savedCount').textContent = WS.pins.filter(p => p.status !== 'faux').length;
    if (lastResult && lastResult.kind === 'zone') {
      const rel = WS.sourceReliability();
      lastResult.places.forEach(p => WS.scorePlace(p, rel));
      renderResults();
    } else {
      renderPinMarkers();
    }
    if (!$('viewSaved').hidden) renderSaved();
    if (detailRef) refreshDetail();
  });

  // -------------------------------------------------------------
  // Fiche détaillée
  // -------------------------------------------------------------
  let detailRef = null; // { kind: 'place' | 'pin' | 'match', id }

  function openPlace(id, fromMap) {
    const place = findPlace(id);
    if (!place) return;
    detailRef = { kind: lastResult.kind === 'image' ? 'match' : 'place', id };
    renderDetail();
    if (fromMap && isMobile()) setMapView(false);
    if (!fromMap) map.setView([place.lat, place.lng], Math.max(map.getZoom(), 16), { animate: true });
    document.querySelectorAll('.card.is-active').forEach(c => c.classList.remove('is-active'));
    document.querySelectorAll('.mk.is-active').forEach(c => c.classList.remove('is-active'));
    highlightMarker(id, true);
  }

  function openPin(pin, fromMap) {
    if (lastResult && lastResult.kind === 'zone') {
      const place = lastResult.places.find(p => p.pin === pin);
      if (place) return openPlace(place.id, fromMap);
    }
    detailRef = { kind: 'pin', id: pin.id };
    renderDetail();
    if (fromMap && isMobile()) setMapView(false);
    if (!fromMap) map.setView([pin.lat, pin.lng], Math.max(map.getZoom(), 16));
  }

  function closeDetail() {
    detailRef = null;
    $('detail').classList.remove('is-open');
    document.querySelectorAll('.mk.is-active').forEach(c => c.classList.remove('is-active'));
  }

  $('detailBack').addEventListener('click', closeDetail);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && detailRef && !document.querySelector('dialog[open]')) closeDetail();
  });

  function refreshDetail() {
    if (!detailRef) return;
    const scroll = $('detailScroll').scrollTop;
    renderDetail();
    $('detailScroll').scrollTop = scroll;
  }

  // Lieu d'une recherche, lieu enregistré ou correspondance d'image : même fiche
  function detailModel() {
    if (!detailRef) return null;
    if (detailRef.kind === 'pin') {
      const pin = WS.pinById(detailRef.id);
      if (!pin) return null;
      return {
        lat: pin.lat, lng: pin.lng, name: pin.name, type: pin.type || 'autre', pin,
        note: pin.status === 'confirme' ? 9.7 : pin.status === 'faux' ? 1 : pin.note,
        subtitle: [WS.typeInfo(pin.type || 'autre').label, pin.commune, SOURCES_INFO[pin.source].label].filter(Boolean).join(' · '),
        images: pin.photo ? [{ url: pin.photo, credit: 'Photo' }] : [],
        sources: pin.sources || [pin.source]
      };
    }
    const place = findPlace(detailRef.id);
    if (!place) return null;
    if (detailRef.kind === 'match') {
      return {
        lat: place.lat, lng: place.lng, name: place.name, type: 'autre', match: place,
        pin: WS.findPin(place.lat, place.lng), note: place.score / 10,
        subtitle: [place.commune, fmtDist(place.distance) + ' du centre'].filter(Boolean).join(' · '),
        images: []
      };
    }
    return {
      lat: place.lat, lng: place.lng, name: place.name, type: place.type, place,
      pin: place.pin, note: place.score.note, subtitle: placeSubtitle(place),
      images: place.images, sources: Array.from(place.sources), discretion: place.discretion
    };
  }

  function heroImages(d) {
    const list = (d.images || []).map(i => ({ url: i.url, credit: i.credit, page: i.page }));
    const now = WS.aerialUrl(d.lat, d.lng, { w: 880, h: 550, span: 240 });
    if (now) list.push({ url: now, credit: WS.aerialCredit(d.lat, d.lng) });
    const old = WS.aerialUrl(d.lat, d.lng, { w: 880, h: 550, span: 240, year: 1950 });
    if (old) list.push({ url: old, credit: 'Photo aérienne IGN 1950-1965' });
    return list;
  }

  let heroIndex = 0;
  let lastDetailKey = '';

  function renderDetail() {
    const d = detailModel();
    if (!d) return closeDetail();
    const key = detailRef.kind + detailRef.id;
    if (key !== lastDetailKey) { heroIndex = 0; lastDetailKey = key; }
    const pin = d.pin && WS.pins.includes(d.pin) ? d.pin : WS.findPin(d.lat, d.lng);
    const saved = !!pin;
    const ll = `${d.lat.toFixed(6)},${d.lng.toFixed(6)}`;
    const images = heroImages(d);
    heroIndex = Math.min(heroIndex, images.length - 1);
    const hero = images[heroIndex];
    const place = d.place;

    let why = '';
    if (place) {
      why = `<div class="section">
        <h3>Pourquoi ${fmtNote(d.note)} / 10 ?</h3>
        <div class="meter"><span class="${WS.noteClass(d.note)}" style="width:${d.note * 10}%"></span></div>
        <ul class="why">${place.score.reasons.map(r => `<li><span>${esc(r.text)}</span>${r.delta === null
          ? (r.base !== undefined ? `<span class="delta base">${r.base} %</span>` : '')
          : `<span class="delta ${r.delta > 0 ? 'plus' : 'minus'}">${r.delta > 0 ? '+' : ''}${r.delta}</span>`}</li>`).join('')}</ul>
        <p class="muted small-text" style="margin:8px 0 0">Note = chances estimées d'être encore abandonné (${place.score.value} %). Une estimation, à vérifier sur la photo récente et sur place.</p>
      </div>`;
    } else if (d.match) {
      why = `<div class="section">
        <h3>Comparaison</h3>
        <div class="compare-pair">
          <figure><img src="${WS.imageRef ? WS.imageRef.dataUrl : ''}" alt="Votre image"><figcaption>Votre image</figcaption></figure>
          <figure><img src="${esc(WS.orthoTileUrl(d.match.z, d.match.x, d.match.y))}" alt="Photo IGN"><figcaption>Photo IGN · ressemblance ${d.match.score} %</figcaption></figure>
        </div>
        <p class="muted small-text" style="margin:8px 0 0">La ressemblance compare couleurs, textures et végétation. Elle oriente l'œil : comparez les formes des bâtiments.</p>
      </div>`;
    }

    const disc = (pin && pin.discretion) || d.discretion;
    const discHtml = `<div class="section">
      <h3>Discrétion</h3>
      ${disc ? `<div class="disc"><b>${disc.score}</b><div class="grow"><strong>${WS.discretionLabel(disc)}</strong><br><span>${[
        disc.house !== null ? `maison la plus proche à ${disc.house} m` : 'aucune maison à 250 m',
        disc.road !== null ? `route à ${disc.road} m` : 'aucune route à 250 m',
        disc.cameras ? `${disc.cameras} caméra(s) signalée(s)` : 'aucune caméra signalée'].join(' · ')}</span></div></div>`
      : `<button type="button" class="btn small" data-act="discretion">${icon('i-eye', 'sm')}Mesurer la discrétion</button>
         <p class="muted small-text" style="margin:6px 0 0">Distance aux maisons et aux routes, caméras signalées dans OpenStreetMap.</p>`}
    </div>`;

    let sourcesHtml = '';
    if (place) {
      sourcesHtml = `<div class="section"><h3>Trouvé par</h3><div class="source-list">${place.members.slice(0, 8).map(m => `
        <div class="source-item">
          <header><i style="background:${SOURCES_INFO[m.source].color}"></i>${esc(SOURCES_INFO[m.source].label)}
            ${m.links[0] ? `<a href="${esc(m.links[0].url)}" target="_blank" rel="noopener">${esc(m.links[0].label)}${icon('i-ext', 'sm')}</a>` : ''}</header>
          ${m.name && m.name !== place.name ? `<div class="small-text" style="margin-top:4px">${esc(m.name)}</div>` : ''}
          ${m.facts.length ? `<ul>${m.facts.map(f => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}
        </div>`).join('')}${place.members.length > 8 ? `<p class="muted small-text">et ${place.members.length - 8} autre(s) fiche(s) au même endroit.</p>` : ''}</div></div>`;
    } else if (d.sources) {
      sourcesHtml = `<div class="section"><h3>Trouvé par</h3><div class="chips">${d.sources.filter(s => SOURCES_INFO[s]).map(s => `<span class="chip static"><i style="width:8px;height:8px;border-radius:50%;background:${SOURCES_INFO[s].color}"></i>${esc(SOURCES_INFO[s].label)}</span>`).join('')}</div></div>`;
    }

    const visits = pin ? (pin.visits || []).length : 0;
    const statusHtml = pin ? `<div class="section">
      <h3>Mon suivi</h3>
      <div class="status-row">${Object.keys(PIN_STATUSES).map(k => `<button type="button" data-status="${k}" aria-pressed="${pin.status === k}">${PIN_STATUSES[k].short}</button>`).join('')}</div>
      <div class="row wrap" style="margin-top:10px">
        <button type="button" class="btn small" data-act="journal">${icon('i-book', 'sm')}Carnet de visite${visits ? ` (${visits})` : ''}</button>
        <button type="button" class="btn small ghost" data-act="rename">${icon('i-edit', 'sm')}Renommer</button>
        <span class="grow"></span>
        <button type="button" class="btn small ghost danger" data-act="remove">${icon('i-trash', 'sm')}Retirer</button>
      </div>
    </div>` : '';

    $('detailBarTitle').textContent = d.name;
    $('detailScroll').innerHTML = `
      <div class="hero">
        ${hero ? `<img src="${esc(hero.url)}" alt="${esc(d.name)}" referrerpolicy="no-referrer" data-hide-broken>` : ''}
        ${hero ? (hero.page ? `<a class="hero-credit" href="${esc(hero.page)}" target="_blank" rel="noopener">${esc(hero.credit)}</a>` : `<span class="hero-credit">${esc(hero.credit)}</span>`) : ''}
      </div>
      ${images.length > 1 ? `<div class="hero-strip">${images.map((im, i) => `<button type="button" data-hero="${i}" aria-pressed="${i === heroIndex}" title="${esc(im.credit)}"><img src="${esc(im.url)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-hide-broken></button>`).join('')}</div>` : ''}
      <div class="detail-body">
        <div class="detail-title">
          <div class="grow">
            <h2 id="detailName">${esc(d.name)}</h2>
            <p>${esc(d.subtitle)}</p>
          </div>
          ${d.note ? `<div class="note ${WS.noteClass(d.note)}" title="${d.match ? 'Ressemblance' : WS.noteLabel(d.note)}">${fmtNote(d.note)}<small>${d.match ? 'ressemb.' : '/10'}</small></div>` : ''}
        </div>
        ${place ? `<div class="chips"><span class="chip static">${icon('t-' + WS.typeInfo(d.type).icon)}${esc(WS.typeInfo(d.type).label)}</span><span class="chip static">${esc(WS.noteLabel(d.note))}</span>${place.sources.size > 1 ? `<span class="chip static">${icon('i-shield-check')}Recoupé par ${place.sources.size} sources</span>` : ''}</div>` : ''}
        <div class="actions">
          <button type="button" class="action${saved ? ' is-on' : ''}" data-act="save">${icon('i-star')}${saved ? 'Enregistré' : 'Enregistrer'}</button>
          <a class="action" href="https://www.google.com/maps/dir/?api=1&destination=${ll}" target="_blank" rel="noopener">${icon('i-nav')}Itinéraire</a>
          <a class="action" href="https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${ll}" target="_blank" rel="noopener">${icon('i-streetview')}Street View</a>
          <button type="button" class="action" data-act="compare">${icon('i-clock')}Avant / après</button>
        </div>
        ${d.match ? `<button type="button" class="btn primary" data-act="searchHere">${icon('i-search', 'sm')}Chercher les lieux abandonnés ici</button>` : ''}
        ${statusHtml}
        ${why}
        ${detailRef.kind !== 'match' ? discHtml : ''}
        ${sourcesHtml}
        <div class="section">
          <h3>Position</h3>
          <div class="coords"><span>${ll}</span><button type="button" data-act="copy">${icon('i-copy', 'sm')} Copier</button></div>
          <div class="row wrap" style="margin-top:8px">
            <a class="btn small" href="https://remonterletemps.ign.fr/comparer/basic?x=${d.lng.toFixed(6)}&y=${d.lat.toFixed(6)}&z=17" target="_blank" rel="noopener">Remonter le temps (IGN)${icon('i-ext', 'sm')}</a>
            <a class="btn small" href="https://www.google.com/maps/search/?api=1&query=${ll}" target="_blank" rel="noopener">Google Maps${icon('i-ext', 'sm')}</a>
            <button type="button" class="btn small" data-act="showmap">${icon('i-map', 'sm')}Voir sur la carte</button>
          </div>
        </div>
        <div class="notice" style="margin:0">${icon('i-alert')}<span>Propriété privée dans presque tous les cas. Entrer sans autorisation est interdit ; ne forcez rien et méfiez-vous de l'amiante, des planchers et des sols pollués.</span></div>
      </div>`;
    $('detail').classList.add('is-open');
  }

  $('detailScroll').addEventListener('click', async e => {
    const heroBtn = e.target.closest('[data-hero]');
    if (heroBtn) { heroIndex = +heroBtn.dataset.hero; refreshDetail(); return; }
    const statusBtn = e.target.closest('[data-status]');
    const d = detailModel();
    if (!d) return;
    const pin = WS.findPin(d.lat, d.lng);
    if (statusBtn && pin) { WS.setPinStatus(pin, statusBtn.dataset.status); return; }
    const act = e.target.closest('[data-act]');
    if (!act) return;
    switch (act.dataset.act) {
      case 'save':
        if (d.place || d.match) toggleSave(d.place || matchAsPlace(d.match));
        else if (pin) { WS.removePin(pin); closeDetail(); toast('Retiré de Mes lieux'); }
        break;
      case 'remove':
        if (pin && confirm(`Retirer « ${pin.name} » de vos lieux ? Son carnet de visite sera perdu.`)) {
          WS.removePin(pin);
          if (detailRef.kind === 'pin') closeDetail();
          toast('Retiré de Mes lieux');
        }
        break;
      case 'rename': {
        const name = await askText('Renommer le lieu', pin.name);
        if (name) { pin.name = name; WS.savePins(); }
        break;
      }
      case 'journal':
        openJournal(pin.id);
        break;
      case 'discretion':
        act.disabled = true;
        act.innerHTML = '<span class="spinner"></span> Mesure en cours…';
        try {
          const disc = await WS.computeDiscretion(d.lat, d.lng);
          if (d.place) d.place.discretion = disc;
          if (pin) { pin.discretion = disc; WS.savePins(); }
          refreshDetail();
          if (d.place) renderResults();
        } catch (err) {
          toast('OpenStreetMap ne répond pas, réessayez plus tard');
          act.disabled = false;
          act.innerHTML = `${icon('i-eye', 'sm')}Mesurer la discrétion`;
        }
        break;
      case 'compare':
        map.setView([d.lat, d.lng], 18);
        setCompare(true);
        if (isMobile()) setMapView(true);
        break;
      case 'showmap':
        map.setView([d.lat, d.lng], 18);
        if (isMobile()) setMapView(true);
        break;
      case 'copy':
        try {
          await navigator.clipboard.writeText(`${d.lat.toFixed(6)}, ${d.lng.toFixed(6)}`);
          toast('Coordonnées copiées');
        } catch (err) {
          toast(`${d.lat.toFixed(6)}, ${d.lng.toFixed(6)}`);
        }
        break;
      case 'searchHere':
        setMode('zone');
        zonePlace.set({ label: d.subtitle.split(' · ')[0] || 'Correspondance', center: [d.lat, d.lng] });
        $('zoneRadius').value = 1;
        $('zoneRadius').dispatchEvent(new Event('input'));
        runZoneSearch({ label: zonePlace.loc.label, center: [d.lat, d.lng], radius: 1000 });
        break;
    }
  });

  function matchAsPlace(m) {
    return { lat: m.lat, lng: m.lng, name: m.name, realName: m.commune ? `Vue retrouvée près de ${m.commune.replace(/ \(.+\)$/, '')}` : 'Vue aérienne retrouvée',
      source: 'similaire', type: 'autre', commune: m.commune, images: [] };
  }

  // -------------------------------------------------------------
  // Mode image + région
  // -------------------------------------------------------------
  let scanZ = 18;
  radioGroup($('imgScale'), 'data-z', v => { scanZ = parseInt(v, 10); });

  function showReference(ref) {
    $('dropEmpty').hidden = !!ref;
    $('dropFilled').hidden = !ref;
    $('dropzone').classList.toggle('has-image', !!ref);
    if (ref) $('refPreview').src = ref.dataUrl;
  }

  async function takeImage(job) {
    try {
      showReference(await job);
      if (mode !== 'image') setMode('image');
      showTab('explore');
      toast('Image prête : choisissez la région puis lancez');
    } catch (err) {
      toast(err.message || 'Image illisible', 5000);
    }
  }

  $('dropzone').addEventListener('click', e => {
    if (e.target.closest('button') || WS.imageRef) return;
    $('refFile').click();
  });
  $('dropzone').addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && !WS.imageRef) { e.preventDefault(); $('refFile').click(); }
  });
  $('refChange').addEventListener('click', () => $('refFile').click());
  $('refClear').addEventListener('click', () => { WS.imageRef = null; showReference(null); });
  $('refFile').addEventListener('change', function () {
    if (this.files[0]) takeImage(WS.loadImageFile(this.files[0]));
    this.value = '';
  });

  document.addEventListener('paste', e => {
    if (/^(INPUT|TEXTAREA)$/.test(document.activeElement && document.activeElement.tagName)) return;
    const item = [...(e.clipboardData ? e.clipboardData.items : [])].find(i => i.type.startsWith('image/'));
    if (!item) return;
    e.preventDefault();
    takeImage(WS.loadImageFile(item.getAsFile()));
  });

  document.addEventListener('dragover', e => {
    const types = [...e.dataTransfer.types];
    if (types.includes('Files') || types.includes('text/uri-list')) {
      e.preventDefault();
      $('dropzone').classList.add('is-over');
    }
  });
  document.addEventListener('dragleave', e => {
    if (!e.relatedTarget) $('dropzone').classList.remove('is-over');
  });
  document.addEventListener('drop', e => {
    $('dropzone').classList.remove('is-over');
    const file = [...e.dataTransfer.files].find(f => f.type.startsWith('image/'));
    const url = (e.dataTransfer.getData('text/uri-list') || '').split('\n')[0].trim();
    if (!file && !url) return;
    e.preventDefault();
    takeImage(file ? WS.loadImageFile(file) : WS.loadImageUrl(url));
  });

  $('imageForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (!WS.imageRef) {
      toast('Ajoutez d\'abord une image : glissez-la, collez-la ou choisissez-la');
      $('dropzone').focus();
      return;
    }
    const loc = await imgPlace.resolve();
    if (!loc) {
      toast('Région introuvable : essayez une ville ou des coordonnées');
      $('imgInput').focus();
      return;
    }
    if (!WS.inFrance(loc.center[0], loc.center[1])) {
      // Seules les photos IGN autorisent l'analyse automatique de milliers d'images
      toast(WS.inPoland(loc.center[0], loc.center[1])
        ? 'Image + région marche en France seulement : les photos aériennes polonaises interdisent la collecte automatique. Utilisez « Lieu + rayon ».'
        : 'Image + région marche en France seulement (photos IGN).', 7000);
      return;
    }
    runImageSearch({ label: loc.label, center: loc.center, radius: parseInt($('imgRadius').value, 10) * 1000, z: scanZ });
  });

  async function runImageSearch(search) {
    const signal = startRunning('Comparaison des photos aériennes');
    collapseForm(true);
    closeDetail();
    $('emptyState').hidden = true;
    $('results').hidden = true;
    placeLayer.clearLayers();
    extraLayer.clearLayers();
    matchLayer.clearLayers();
    areaLayer.clearLayers();
    markers.clear();
    L.circle(search.center, { radius: search.radius, color: '#14b8a6', weight: 2, fill: false, dashArray: '6 6', interactive: false }).addTo(areaLayer);
    map.fitBounds(areaLayer.getBounds(), { padding: [20, 20] });
    buildSteps([
      { id: 'coarse', label: 'Passe rapide sur toute la région' },
      { id: 'refine', label: 'Vérification des meilleures cases' }
    ]);
    lastResult = { kind: 'image', search, matches: [] };
    try {
      const out = await WS.scanRegion(search.center, search.radius, search.z, (phase, done, total) => {
        if (phase === 'full') {
          setStep('coarse', done === total ? 'done' : 'running', `${done} / ${total} cases`);
          setStep('refine', 'skipped', 'pas nécessaire');
        } else if (phase === 'coarse') {
          setStep('coarse', done === total ? 'done' : 'running', `${done} / ${total} tuiles`);
        } else {
          setStep('refine', done === total ? 'done' : 'running', `${done} / ${total} cases`);
        }
      }, signal);
      if (signal.aborted) throw new DOMException('Annulé', 'AbortError');
      if (!out.matches.length) {
        toast('Aucune photo aérienne exploitable ici (France et Pologne seulement)', 5000);
      }
      lastResult.matches = out.matches.slice(0, 15).map((m, i) => Object.assign(m, {
        id: 'match:' + m.z + '/' + m.x + '/' + m.y,
        z: out.z,
        name: `Correspondance n°${i + 1}`,
        distance: distanceM(search.center, [m.lat, m.lng])
      }));
      drawHeat(out);
      renderMatches();
      Promise.all(lastResult.matches.map(async m => { m.commune = await WS.communeOf(m.lat, m.lng); })).then(() => {
        if (lastResult && lastResult.kind === 'image') renderMatches();
      });
    } catch (err) {
      if (err.name === 'AbortError' || signal.aborted) {
        if (!running || running.signal === signal) toast('Recherche annulée');
      } else toast(err.message || 'La comparaison a échoué', 6000);
    } finally {
      stopRunning(signal);
      if ($('results').hidden && !running) collapseForm(false);
    }
  }

  function drawHeat(out) {
    if (!out.heat.length) return;
    const scores = out.heat.map(c => c.score);
    const worst = Math.min(...scores);
    const range = Math.max(1, Math.max(...scores) - worst);
    out.heat.forEach(c => {
      const norm = (c.score - worst) / range;
      L.rectangle(WS.tileBounds(c.x, c.y, out.heatZ), {
        weight: 0, interactive: false,
        fillColor: `hsl(${Math.round(170 - 170 * norm)}, 90%, 50%)`,
        fillOpacity: 0.02 + 0.32 * norm * norm
      }).addTo(matchLayer);
    });
  }

  function renderMatches() {
    const list = lastResult.matches;
    $('results').hidden = false;
    $('legend').hidden = true;
    $('watchZoneBtn').hidden = true;
    $('sortSelect').hidden = true;
    $('modsBtn2').hidden = true;
    $('resultsTitle').textContent = list.length ? `${list.length} correspondances` : 'Aucune correspondance';
    $('resultsSub').textContent = `Autour de ${lastResult.search.label} · ${lastResult.search.radius / 1000} km · de la plus ressemblante à la moins`;
    $('resultsNotice').innerHTML = list.length ? `<div class="notice">${icon('i-info')}<span>Comparez la forme des bâtiments et des chemins : la ressemblance des couleurs ne suffit pas.</span></div>` : '';
    $('moreBtn').hidden = true;
    $('cards').innerHTML = list.map((m, i) => {
      const saved = WS.findPin(m.lat, m.lng);
      const note = m.score / 10;
      return `<li><div class="card" role="button" tabindex="0" data-id="${esc(m.id)}">
        <div class="thumb"><img src="${esc(WS.orthoTileUrl(m.z, m.x, m.y))}" alt="" loading="lazy" data-hide-broken><span class="rank">#${i + 1}</span><span class="thumb-tag">IGN</span></div>
        <div class="card-body">
          <div class="card-top">
            <div class="card-title"><strong>${esc(m.commune ? 'Près de ' + m.commune : m.name)}</strong><span>${fmtDist(m.distance)} du centre</span></div>
            <div class="note ${WS.noteClass(note)}" title="Ressemblance">${fmtNote(note)}<small>/10</small></div>
          </div>
          <div class="card-meta"><span class="tag accent">${icon('i-image')}ressemblance ${m.score} %</span></div>
        </div>
        <button type="button" class="save-btn${saved ? ' is-on' : ''}" data-save="${esc(m.id)}" aria-label="Enregistrer">${icon('i-star', 'sm')}</button>
      </div></li>`;
    }).join('');
    // Marqueurs numérotés des meilleures correspondances
    matchLayer.eachLayer(l => { if (l instanceof L.Marker) matchLayer.removeLayer(l); });
    list.forEach((m, i) => {
      const mk = L.marker([m.lat, m.lng], { icon: L.divIcon({ className: 'mk-wrap', html: `<div class="mk-match">${i + 1}</div>`, iconSize: [0, 0] }) });
      mk.on('click', () => openPlace(m.id, true));
      mk.addTo(matchLayer);
    });
    renderPinMarkers();
  }

  // Les boutons d'enregistrement des correspondances passent par toggleSave
  const baseFindPlace = findPlace;
  $('cards').addEventListener('click', e => {
    const save = e.target.closest('[data-save]');
    if (save && lastResult && lastResult.kind === 'image') {
      e.stopImmediatePropagation();
      const m = baseFindPlace(save.dataset.save);
      if (m) toggleSave(matchAsPlace(m));
      renderMatches();
    }
  }, true);

  // -------------------------------------------------------------
  // Surveiller la zone de la recherche
  // -------------------------------------------------------------
  $('watchZoneBtn').addEventListener('click', async () => {
    if (!lastResult || lastResult.kind !== 'zone') return;
    const s = lastResult.search;
    const name = await askText('Nom de la zone surveillée', `${s.label} · ${s.radius / 1000} km`);
    if (!name) return;
    const b = WS.circleBounds(s.center, s.radius);
    const z = { id: WS.newId(), name, bounds: [b.s, b.w, b.n, b.e], seen: [], fresh: [], lastCheck: null, v: 2 };
    WS.zones.push(z);
    WS.saveZones();
    toast('Zone surveillée : premier relevé en cours…');
    try {
      const r = await WS.checkZone(z);
      WS.saveZones();
      toast(`${r.count} lieu(x) relevé(s). Vous serez prévenu des nouveaux.` + (r.errors.length ? ` Sources injoignables : ${r.errors.join(', ')}.` : ''), 5000);
    } catch (err) {
      toast('Premier relevé impossible, il sera refait à la prochaine ouverture');
    }
  });

  let watchRunning = false;
  async function checkZones(onlyDue) {
    if (watchRunning) return;
    watchRunning = true;
    let fresh = 0, checked = 0;
    const errors = new Set();
    try {
      for (const z of WS.zones) {
        if (onlyDue && z.lastCheck && Date.now() - new Date(z.lastCheck).getTime() < WS.DAY) continue;
        const before = (z.fresh || []).length;
        const r = await WS.checkZone(z);
        r.errors.forEach(e => errors.add(e));
        fresh += (z.fresh || []).length - before;
        checked++;
        WS.saveZones();
      }
    } finally {
      watchRunning = false;
    }
    if (!checked) {
      if (!onlyDue) toast('Toutes les zones sont à jour');
      return;
    }
    if (fresh) toast(`${fresh} nouveau(x) lieu(x) dans vos zones surveillées`, 6000);
    else if (!onlyDue) toast('Rien de nouveau dans vos zones' + (errors.size ? ` (injoignable : ${Array.from(errors).join(', ')})` : ''));
  }

  $('watchCheckBtn').addEventListener('click', () => checkZones(false));

  // -------------------------------------------------------------
  // Mes lieux
  // -------------------------------------------------------------
  let savedFilter = 'all';
  radioGroup($('savedFilter'), 'data-status', v => { savedFilter = v; renderSaved(); });

  function renderSaved() {
    const list = WS.pins.filter(p => savedFilter === 'all' || p.status === savedFilter)
      .slice().sort((a, b) => (b.modified || b.added || '').localeCompare(a.modified || a.added || ''));
    $('savedEmpty').hidden = WS.pins.length > 0;
    $('savedList').innerHTML = list.map(p => {
      const thumb = p.photo || WS.aerialUrl(p.lat, p.lng, { w: 112, h: 112, span: 140 }) || '';
      const note = p.status === 'confirme' ? null : p.note;
      const visits = (p.visits || []).length;
      return `<li><button type="button" class="saved-item" data-pin="${esc(p.id)}">
        <img src="${esc(thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-hide-broken>
        <span class="grow"><strong>${esc(p.name)}</strong><small>${esc([PIN_STATUSES[p.status].short, p.commune, visits ? `${visits} visite${visits > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · '))}</small></span>
        ${note ? `<span class="note ${WS.noteClass(note)}">${fmtNote(note)}</span>` : p.status === 'confirme' ? `<span class="tag ok">${icon('i-check')}Confirmé</span>` : ''}
      </button></li>`;
    }).join('');
    if (WS.pins.length && !list.length) $('savedList').innerHTML = '<li class="muted small-text" style="padding:8px 2px">Aucun lieu dans cette catégorie.</li>';

    const zones = WS.zones;
    $('watchHint').hidden = zones.length > 0;
    $('zoneList').innerHTML = zones.map((z, i) => `
      <div class="zone-item">
        <div class="grow" data-zone-show="${i}" title="Afficher la zone">
          <strong>${esc(z.name)}</strong> ${(z.fresh || []).length ? `<span class="count-badge hot">${z.fresh.length} nouveau${z.fresh.length > 1 ? 'x' : ''}</span>` : ''}
          <small>${z.lastCheck ? 'Vérifiée le ' + new Date(z.lastCheck).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : 'Pas encore vérifiée'}</small>
        </div>
        <button type="button" class="icon-btn" data-zone-search="${i}" title="Rechercher dans cette zone" aria-label="Rechercher dans cette zone">${icon('i-search', 'sm')}</button>
        <button type="button" class="icon-btn" data-zone-del="${i}" title="Ne plus surveiller" aria-label="Ne plus surveiller">${icon('i-trash', 'sm')}</button>
      </div>`).join('');

    const rel = WS.sourceReliability();
    const rows = Object.keys(rel).filter(s => SOURCES_INFO[s]);
    $('statsBlock').hidden = !rows.length;
    $('statsList').innerHTML = rows.map(s => `<li><i style="background:${SOURCES_INFO[s].color}"></i>${esc(SOURCES_INFO[s].label)}<b>${rel[s].pct} %</b><span class="muted small-text">(${rel[s].confirme} sur ${rel[s].total})</span></li>`).join('');
  }

  $('savedList').addEventListener('click', e => {
    const b = e.target.closest('[data-pin]');
    if (b) openPin(WS.pinById(b.dataset.pin));
  });

  $('zoneList').addEventListener('click', e => {
    const t = e.target.closest('[data-zone-show],[data-zone-del],[data-zone-search]');
    if (!t) return;
    if (t.dataset.zoneDel !== undefined) {
      const z = WS.zones[+t.dataset.zoneDel];
      if (!confirm(`Ne plus surveiller « ${z.name} » ?`)) return;
      WS.zones.splice(+t.dataset.zoneDel, 1);
      extraLayer.clearLayers();
      WS.saveZones();
      return;
    }
    const z = WS.zones[+(t.dataset.zoneShow !== undefined ? t.dataset.zoneShow : t.dataset.zoneSearch)];
    const [s, w, n, ea] = z.bounds;
    if (t.dataset.zoneSearch !== undefined) {
      const center = [(s + n) / 2, (w + ea) / 2];
      const radius = Math.min(25000, Math.round(distanceM(center, [n, center[1]]) / 1000) * 1000 || 1000);
      zonePlace.set({ label: z.name, center });
      setMode('zone');
      runZoneSearch({ label: z.name, center, radius });
      return;
    }
    showZone(z);
  });

  function showZone(z) {
    extraLayer.clearLayers();
    const [s, w, n, e] = z.bounds;
    L.rectangle([[s, w], [n, e]], { color: '#8b95a1', weight: 2, fill: false, dashArray: '4 4', interactive: false }).addTo(extraLayer);
    (z.fresh || []).forEach(f => {
      const info = SOURCES_INFO[f.source] || SOURCES_INFO.osm;
      L.circleMarker(f.pos, { radius: 9, color: '#fff', weight: 3, fillColor: info.color, fillOpacity: 1 }).addTo(extraLayer)
        .bindPopup(`<strong>${esc(f.name)}</strong><br>Nouveau · ${esc(info.label)}<br>Repéré le ${WS.frDate(f.since)}<br>` +
          `<a href="https://www.google.com/maps/search/?api=1&query=${f.pos[0]},${f.pos[1]}" target="_blank" rel="noopener">Google Maps</a>`);
    });
    map.fitBounds([[s, w], [n, e]]);
    if (isMobile()) setMapView(true);
    if ((z.fresh || []).length) {
      toast(`${z.fresh.length} nouveauté(s) affichée(s) en gros points`, 5000);
      z.fresh = [];
      WS.saveZones();
    } else {
      toast('Aucune nouveauté dans cette zone');
    }
  }

  WS.on('zones', () => { if (!$('viewSaved').hidden) renderSaved(); updateZoneBadge(); });

  function updateZoneBadge() {
    const fresh = WS.zones.reduce((s, z) => s + (z.fresh || []).length, 0);
    $('savedCount').classList.toggle('hot', fresh > 0);
    $('savedCount').title = fresh ? `${fresh} nouveauté(s) dans vos zones` : '';
  }

  // Exports
  $('exportBtn').addEventListener('click', e => {
    e.stopPropagation();
    $('exportMenu').hidden = !$('exportMenu').hidden;
  });
  document.addEventListener('click', e => {
    if (!e.target.closest('#exportMenu')) $('exportMenu').hidden = true;
    if (!e.target.closest('#layersMenu') && !e.target.closest('#layersBtn')) $('layersMenu').hidden = true;
  });

  function exportablePins() {
    const list = WS.pins.filter(p => p.status === 'avoir' || p.status === 'confirme');
    if (!list.length) toast('Aucun lieu « À visiter » ou « Confirmé » à exporter');
    return list;
  }

  $('exportMenu').addEventListener('click', e => {
    const b = e.target.closest('[data-export]');
    if (!b) return;
    $('exportMenu').hidden = true;
    const kind = b.dataset.export;
    if (kind === 'backup') {
      WS.downloadFile('wastedology-sauvegarde.json', JSON.stringify(WS.pins, null, 2), 'application/json');
      return;
    }
    const list = exportablePins();
    if (!list.length) return;
    if (kind === 'kml') {
      // Un dossier par statut, que Google My Maps transforme en calques
      const folders = ['avoir', 'confirme'].map(status => {
        const items = list.filter(p => p.status === status);
        if (!items.length) return '';
        return `    <Folder>\n      <name>${PIN_STATUSES[status].label}</name>\n` + items.map(p => `      <Placemark>
        <name>${esc(p.name)}</name>
        <description>${esc([SOURCES_INFO[p.source].label, p.note ? `note ${fmtNote(p.note)}/10` : ''].filter(Boolean).join(' · '))}</description>
        <Point><coordinates>${p.lng.toFixed(6)},${p.lat.toFixed(6)},0</coordinates></Point>
      </Placemark>`).join('\n') + '\n    </Folder>';
      }).filter(Boolean).join('\n');
      WS.downloadFile('wastedology-lieux.kml', '<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n  <Document>\n' +
        `    <name>Wastedology ${new Date().toLocaleDateString('fr-FR')}</name>\n${folders}\n  </Document>\n</kml>\n`, 'application/vnd.google-earth.kml+xml');
      toast('Fichier KML prêt : sur google.com/mymaps, « Créer une carte » puis « Importer »', 6000);
    } else if (kind === 'gpx') {
      WS.downloadFile('wastedology-lieux.gpx', '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Wastedology" xmlns="http://www.topografix.com/GPX/1/1">\n' +
        list.map(p => `  <wpt lat="${p.lat}" lon="${p.lng}"><name>${esc(p.name)}</name></wpt>`).join('\n') + '\n</gpx>\n', 'application/gpx+xml');
    } else if (kind === 'csv') {
      const q = v => '"' + String(v === undefined ? '' : v).replace(/"/g, '""') + '"';
      const rows = ['Nom,Latitude,Longitude,Statut,Méthode,Note'].concat(list.map(p =>
        [q(p.name), p.lat.toFixed(6), p.lng.toFixed(6), q(PIN_STATUSES[p.status].label), q(SOURCES_INFO[p.source].label), q(p.note ? fmtNote(p.note) : '')].join(',')));
      WS.downloadFile('wastedology-lieux.csv', '﻿' + rows.join('\n') + '\n', 'text/csv');
    }
  });

  $('restoreInput').addEventListener('change', e => {
    const file = e.target.files[0];
    if (!file) return;
    $('exportMenu').hidden = true;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        let added = 0;
        (Array.isArray(data) ? data : []).forEach(p => {
          if (!isFinite(p.lat) || !isFinite(p.lng)) return;
          const existing = WS.findPin(p.lat, p.lng);
          if (existing) {
            if (PIN_STATUSES[p.status]) existing.status = p.status;
            return;
          }
          WS.pins.push(Object.assign({}, p, {
            lat: +p.lat, lng: +p.lng, name: String(p.name || 'Lieu'),
            source: SOURCES_INFO[p.source] ? p.source : 'manuel',
            status: PIN_STATUSES[p.status] ? p.status : 'avoir',
            added: p.added || new Date().toISOString()
          }));
          added++;
        });
        WS.savePins();
        toast(`${added} lieu(x) restauré(s)`);
      } catch (err) {
        toast('Fichier de sauvegarde illisible');
      }
      e.target.value = '';
    };
    reader.readAsText(file);
  });

  // -------------------------------------------------------------
  // Tournée : plus proche voisin puis amélioration 2-opt (vol d'oiseau)
  // -------------------------------------------------------------
  const TOUR_MAX = 25;
  let tour = null;

  function routeLength(points, order, closed) {
    let total = 0;
    for (let i = 0; i + 1 < order.length; i++) total += distanceM(points[order[i]], points[order[i + 1]]);
    if (closed) total += distanceM(points[order[order.length - 1]], points[order[0]]);
    return total;
  }

  function solveTour(points, closed) {
    const n = points.length;
    const order = [0];
    const left = new Set(points.map((_, i) => i).slice(1));
    while (left.size) {
      const last = points[order[order.length - 1]];
      let best = null, bestD = Infinity;
      left.forEach(i => {
        const d = distanceM(last, points[i]);
        if (d < bestD) { bestD = d; best = i; }
      });
      order.push(best);
      left.delete(best);
    }
    let improved = true, guard = 0;
    while (improved && guard++ < 200) {
      improved = false;
      for (let i = 1; i < n - 1; i++) {
        for (let k = i + 1; k < n; k++) {
          const candidate = order.slice(0, i).concat(order.slice(i, k + 1).reverse(), order.slice(k + 1));
          if (routeLength(points, candidate, closed) + 0.5 < routeLength(points, order, closed)) {
            order.splice(0, n, ...candidate);
            improved = true;
          }
        }
      }
    }
    return order;
  }

  $('tourBtn').addEventListener('click', async () => {
    let list = WS.pins.filter(p => p.status === 'avoir');
    if (!list.length) { toast('Aucun lieu « À visiter » pour une tournée'); return; }
    $('tourBtn').disabled = true;
    let start, fromGps = true;
    try {
      start = await currentPosition();
    } catch (err) {
      fromGps = false;
      const c = lastResult && lastResult.search ? lastResult.search.center : [map.getCenter().lat, map.getCenter().lng];
      start = c;
    }
    $('tourBtn').disabled = false;
    let trimmed = 0;
    if (list.length > TOUR_MAX) {
      list = list.slice().sort((a, b) => distanceM(start, [a.lat, a.lng]) - distanceM(start, [b.lat, b.lng]));
      trimmed = list.length - TOUR_MAX;
      list = list.slice(0, TOUR_MAX);
    }
    const points = [start].concat(list.map(p => [p.lat, p.lng]));
    const order = solveTour(points, true);
    const stops = order.slice(1).map(i => list[i - 1]);
    const total = routeLength(points, order, true);
    tour = { start, stops };
    extraLayer.clearLayers();
    L.polyline(order.map(i => points[i]).concat([start]), { color: '#ff6b2c', weight: 3, opacity: 0.9, dashArray: '8 6', interactive: false }).addTo(extraLayer);
    L.circleMarker(start, { radius: 8, color: '#fff', weight: 3, fillColor: '#3e8ef7', fillOpacity: 1 }).addTo(extraLayer);
    stops.forEach((p, i) => L.marker([p.lat, p.lng], {
      icon: L.divIcon({ className: 'mk-wrap', html: `<div class="mk-tour">${i + 1}</div>`, iconSize: [0, 0] }), interactive: false
    }).addTo(extraLayer));
    map.fitBounds(extraLayer.getBounds().pad(0.1));
    $('tourOut').hidden = false;
    $('tourList').innerHTML = stops.map((p, i) => `<li data-stop="${i}">${esc(p.name)}</li>`).join('');
    $('tourSummary').textContent = `${stops.length} lieu(x), environ ${fmtDist(total)} à vol d'oiseau aller-retour, au départ ${fromGps ? 'de votre position' : 'du centre de la recherche'}.` +
      (trimmed ? ` Les ${trimmed} plus éloignés sont laissés de côté.` : '') +
      (stops.length > 9 ? ' Google Maps prend les 9 premières étapes.' : '');
  });

  $('tourList').addEventListener('click', e => {
    const li = e.target.closest('[data-stop]');
    if (li && tour) openPin(tour.stops[+li.dataset.stop]);
  });

  $('tourGmaps').addEventListener('click', () => {
    if (!tour) return;
    const ll = p => `${p[0].toFixed(6)},${p[1].toFixed(6)}`;
    const stops = tour.stops.slice(0, 9).map(p => [p.lat, p.lng]);
    window.open('https://www.google.com/maps/dir/?api=1&travelmode=driving' +
      `&origin=${ll(tour.start)}&destination=${ll(tour.start)}` +
      '&waypoints=' + encodeURIComponent(stops.map(ll).join('|')), '_blank', 'noopener');
  });

  $('tourGpx').addEventListener('click', () => {
    if (!tour) return;
    const pts = [{ lat: tour.start[0], lng: tour.start[1], name: 'Départ' }].concat(tour.stops, [{ lat: tour.start[0], lng: tour.start[1], name: 'Retour' }]);
    WS.downloadFile('wastedology-tournee.gpx', '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Wastedology" xmlns="http://www.topografix.com/GPX/1/1">\n' +
      '  <rte>\n    <name>Tournée Wastedology</name>\n' +
      pts.map(p => `    <rtept lat="${p.lat}" lon="${p.lng}"><name>${esc(p.name)}</name></rtept>`).join('\n') + '\n  </rte>\n</gpx>\n', 'application/gpx+xml');
  });

  $('tourClear').addEventListener('click', () => {
    tour = null;
    extraLayer.clearLayers();
    $('tourOut').hidden = true;
  });

  // -------------------------------------------------------------
  // Carnet de visite
  // -------------------------------------------------------------
  const ETATS = {
    abandonne: { label: 'Encore abandonné', status: 'confirme' },
    travaux: { label: 'En travaux', status: 'faux' },
    occupe: { label: 'Habité ou utilisé', status: 'faux' },
    demoli: { label: 'Démoli', status: 'faux' },
    inaccessible: { label: 'Pas pu entrer', status: null }
  };
  const DANGERS = ['Chiens', 'Gardien', 'Alarme', 'Caméras', 'Plancher fragile', 'Amiante', 'Squat', 'Voisins attentifs'];
  $('jDangers').innerHTML = DANGERS.map((d, i) => `<button type="button" class="chip" data-danger="${i}" aria-pressed="false">${esc(d)}</button>`).join('');
  $('jDangers').addEventListener('click', e => {
    const c = e.target.closest('.chip');
    if (c) c.setAttribute('aria-pressed', String(c.getAttribute('aria-pressed') !== 'true'));
  });

  let journalPinId = null;
  let pendingPhotos = [];
  let objectUrls = [];

  function freeUrls() {
    objectUrls.forEach(u => URL.revokeObjectURL(u));
    objectUrls = [];
  }

  async function photoThumbs(ids) {
    const parts = await Promise.all(ids.map(async id => {
      const blob = await WS.getPhoto(id);
      if (!blob) return '';
      const url = URL.createObjectURL(blob);
      objectUrls.push(url);
      return `<img src="${url}" alt="" data-photo-url="${url}">`;
    }));
    return parts.join('');
  }

  async function renderJournal() {
    const pin = WS.pinById(journalPinId);
    if (!pin) return closeJournal();
    freeUrls();
    $('journalTitle').textContent = 'Carnet · ' + pin.name;
    const visits = (pin.visits || []).slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    if (!visits.length) {
      $('journalVisits').innerHTML = '<li class="meta">Aucune visite notée pour ce lieu.</li>';
      return;
    }
    const items = await Promise.all(visits.map(async v => `
      <li>
        <div class="row"><strong class="grow">${v.date ? WS.frDate(v.date) : 'Sans date'} · ${esc((ETATS[v.etat] || {}).label || '')}</strong>
          <button type="button" class="icon-btn" data-visit-del="${esc(v.id)}" title="Supprimer cette visite" aria-label="Supprimer cette visite">${icon('i-trash', 'sm')}</button></div>
        ${v.acces ? `<div><span class="meta">Accès :</span> ${esc(v.acces)}</div>` : ''}
        ${v.dangers && v.dangers.length ? `<div><span class="meta">Dangers :</span> ${v.dangers.map(esc).join(', ')}</div>` : ''}
        ${v.notes ? `<div>${esc(v.notes).replace(/\n/g, '<br>')}</div>` : ''}
        ${v.photos && v.photos.length ? `<div class="journal-photos">${await photoThumbs(v.photos)}</div>` : ''}
      </li>`));
    $('journalVisits').innerHTML = items.join('');
  }

  function resetJournalForm() {
    $('jDate').value = new Date().toISOString().slice(0, 10);
    $('jEtat').value = 'abandonne';
    $('jAcces').value = '';
    $('jNotes').value = '';
    $('jDangers').querySelectorAll('.chip').forEach(c => c.setAttribute('aria-pressed', 'false'));
    pendingPhotos.forEach(p => URL.revokeObjectURL(p.url));
    pendingPhotos = [];
    $('jPhotoPreview').innerHTML = '';
  }

  function openJournal(pinId) {
    journalPinId = pinId;
    resetJournalForm();
    const pin = WS.pinById(pinId);
    // Reprend l'accès noté à la dernière visite
    const last = (pin.visits || []).slice(-1)[0];
    if (last && last.acces) $('jAcces').value = last.acces;
    $('journalDialog').showModal();
    renderJournal();
  }

  function closeJournal() {
    if ($('journalDialog').open) $('journalDialog').close();
  }

  $('journalDialog').addEventListener('close', () => {
    journalPinId = null;
    freeUrls();
    resetJournalForm();
  });
  $('journalClose').addEventListener('click', closeJournal);
  $('journalDialog').addEventListener('click', e => {
    const url = e.target.getAttribute && e.target.getAttribute('data-photo-url');
    if (url) window.open(url, '_blank');
  });

  $('jPhotos').addEventListener('change', async e => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    for (const file of files) {
      try {
        const blob = await WS.shrinkPhoto(file);
        const url = URL.createObjectURL(blob);
        pendingPhotos.push({ blob, url });
        $('jPhotoPreview').insertAdjacentHTML('beforeend', `<img src="${url}" alt="">`);
      } catch (err) {
        toast('Photo illisible : ' + file.name);
      }
    }
  });

  $('jSave').addEventListener('click', async () => {
    const pin = WS.pinById(journalPinId);
    if (!pin) return;
    const photoIds = [];
    try {
      for (const p of pendingPhotos) {
        const id = WS.newId();
        await WS.putPhoto(id, p.blob);
        photoIds.push(id);
      }
    } catch (err) {
      toast('Impossible de garder les photos dans ce navigateur');
    }
    const visit = {
      id: WS.newId(),
      date: $('jDate').value,
      etat: $('jEtat').value,
      acces: $('jAcces').value.trim(),
      dangers: Array.from($('jDangers').querySelectorAll('[aria-pressed=true]')).map(c => DANGERS[+c.dataset.danger]),
      notes: $('jNotes').value.trim(),
      photos: photoIds
    };
    pin.visits = (pin.visits || []).concat(visit);
    const status = ETATS[visit.etat].status;
    if (status && pin.status !== status) {
      pin.status = status;
      pin.statusDate = new Date().toISOString();
    }
    WS.savePins();
    resetJournalForm();
    toast('Visite enregistrée');
    renderJournal();
  });

  $('journalVisits').addEventListener('click', e => {
    const b = e.target.closest('[data-visit-del]');
    if (!b || !confirm('Supprimer cette visite et ses photos ?')) return;
    const pin = WS.pinById(journalPinId);
    const visit = (pin.visits || []).find(v => v.id === b.dataset.visitDel);
    pin.visits = pin.visits.filter(v => v !== visit);
    (visit.photos || []).forEach(pid => {
      WS.delPhoto(pid).catch(() => {});
      WS.deletePhotoRemote(pid);
    });
    WS.savePins();
    renderJournal();
  });

  // -------------------------------------------------------------
  // Fond de carte et curseur avant / après
  // -------------------------------------------------------------
  let currentBase = 'satellite';
  $('layersBtn').addEventListener('click', e => {
    e.stopPropagation();
    $('layersMenu').hidden = !$('layersMenu').hidden;
    $('layersMenu').querySelectorAll('[data-layer]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.layer === currentBase)));
    $('layersMenu').querySelector('[data-overlay]').setAttribute('aria-checked', String(map.hasLayer(WS.cadastre)));
  });
  $('layersMenu').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.layer) {
      map.removeLayer(WS.baseLayers[currentBase]);
      currentBase = b.dataset.layer;
      WS.baseLayers[currentBase].addTo(map);
      WS.baseLayers[currentBase].bringToBack();
    } else if (b.dataset.overlay) {
      if (map.hasLayer(WS.cadastre)) map.removeLayer(WS.cadastre); else WS.cadastre.addTo(map);
    }
    $('layersMenu').hidden = true;
  });
  $('layersMenu').querySelectorAll('button').forEach(b => {
    b.insertAdjacentHTML('afterbegin', '<svg class="icon sm" style="opacity:0"><use href="#i-check"/></svg>');
  });
  const syncLayerChecks = () => $('layersMenu').querySelectorAll('button').forEach(b => {
    const on = b.dataset.layer ? b.dataset.layer === currentBase : map.hasLayer(WS.cadastre);
    b.querySelector('svg').style.opacity = on ? 1 : 0;
  });
  $('layersBtn').addEventListener('click', syncLayerChecks);

  map.createPane('historyPane');
  map.getPane('historyPane').style.zIndex = 250;
  const HISTORY_LAYERS = {
    'ign-1950': ['ORTHOIMAGERY.ORTHOPHOTOS.1950-1965', 'BDORTHOHISTORIQUE', 'image/png', '1950-1965'],
    'ign-2000': ['ORTHOIMAGERY.ORTHOPHOTOS2000-2005', 'normal', 'image/jpeg', '2000-2005'],
    'ign-2006': ['ORTHOIMAGERY.ORTHOPHOTOS2006-2010', 'normal', 'image/jpeg', '2006-2010'],
    'ign-2011': ['ORTHOIMAGERY.ORTHOPHOTOS2011-2015', 'normal', 'image/jpeg', '2011-2015']
  };

  function historyLayer(value) {
    const ign = HISTORY_LAYERS[value];
    if (ign) return WS.geopfWmts(ign[0], ign[1], ign[2], { maxZoom: 20, maxNativeZoom: 18, pane: 'historyPane', attribution: '© IGN - Photos ' + ign[3] });
    // Esri World Imagery Wayback : une version d'archive de l'imagerie satellite
    return L.tileLayer('https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/' +
      value.replace(/^wb-/, '') + '/{z}/{y}/{x}', { maxZoom: 20, maxNativeZoom: 19, pane: 'historyPane', attribution: '© Esri World Imagery Wayback' });
  }

  let historique = historyLayer('ign-1950');
  let compareRatio = 0.5;
  let waybackLoaded = false;

  async function loadWaybackDates() {
    if (waybackLoaded) return;
    waybackLoaded = true;
    try {
      const config = await WS.getJson('https://s3-us-west-2.amazonaws.com/config.maptiles.arcgis.com/waybackconfig.json');
      const byYear = {};
      Object.keys(config).forEach(release => {
        const m = /(\d{4})-\d{2}-\d{2}/.exec(config[release].itemTitle || '');
        if (m && (!byYear[m[1]] || m[0] > byYear[m[1]].date)) byYear[m[1]] = { release, date: m[0] };
      });
      const group = document.createElement('optgroup');
      group.label = 'Satellite (archives Esri)';
      Object.keys(byYear).sort().reverse().forEach(year => {
        const opt = document.createElement('option');
        opt.value = 'wb-' + byYear[year].release;
        opt.textContent = 'Satellite ' + WS.frDate(byYear[year].date);
        group.appendChild(opt);
      });
      $('compareDate').appendChild(group);
    } catch (err) { /* seules les photos IGN restent proposées */ }
  }

  function updateCompareClip() {
    if (!map.hasLayer(historique)) return;
    const size = map.getSize();
    const x = Math.round(size.x * compareRatio);
    const nw = map.containerPointToLayerPoint([0, 0]);
    const se = map.containerPointToLayerPoint(size);
    map.getPane('historyPane').style.clip = `rect(${nw.y}px, ${nw.x + x}px, ${se.y}px, ${nw.x}px)`;
    $('compareDivider').style.left = x + 'px';
  }

  function setCompare(on) {
    $('compareBtn').setAttribute('aria-pressed', String(on));
    $('compareDivider').hidden = !on;
    $('compareDate').hidden = !on;
    if (on) {
      loadWaybackDates();
      historique.addTo(map);
      updateCompareClip();
      if (map.getZoom() < 14) toast('Zoomez sur un bâtiment pour bien voir la différence');
    } else {
      map.removeLayer(historique);
      map.getPane('historyPane').style.clip = '';
    }
  }

  $('compareBtn').addEventListener('click', () => setCompare($('compareBtn').getAttribute('aria-pressed') !== 'true'));
  $('compareDate').addEventListener('change', e => {
    const wasOn = map.hasLayer(historique);
    if (wasOn) map.removeLayer(historique);
    historique = historyLayer(e.target.value);
    $('compareLabelLeft').textContent = e.target.options[e.target.selectedIndex].textContent;
    if (wasOn) { historique.addTo(map); updateCompareClip(); }
  });
  map.on('move zoom resize', updateCompareClip);

  (function enableDividerDrag() {
    const handle = $('compareHandle');
    let dragging = false;
    handle.addEventListener('pointerdown', e => {
      dragging = true;
      handle.setPointerCapture(e.pointerId);
      e.preventDefault();
      e.stopPropagation();
    });
    handle.addEventListener('pointermove', e => {
      if (!dragging) return;
      const rect = map.getContainer().getBoundingClientRect();
      compareRatio = Math.min(0.98, Math.max(0.02, (e.clientX - rect.left) / rect.width));
      updateCompareClip();
    });
    const stop = () => { dragging = false; };
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  })();

  // -------------------------------------------------------------
  // Réglages et synchronisation
  // -------------------------------------------------------------
  function renderImports() {
    $('importList').innerHTML = WS.imports.map(m => `
      <li><span class="grow"><strong>${esc(m.name)}</strong><span>${m.spots.length} lieu${m.spots.length > 1 ? 'x' : ''} · importée le ${WS.frDate(m.date)}</span></span>
        <button type="button" class="icon-btn" data-remove-import="${esc(m.id)}" aria-label="Retirer la carte ${esc(m.name)}" title="Retirer">${icon('i-trash', 'sm')}</button></li>`).join('');
  }

  $('importInput').addEventListener('change', async e => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    for (const file of files) {
      try {
        const map = await WS.importMapFile(file);
        WS.toast(`« ${map.name} » importée : ${map.spots.length} lieu${map.spots.length > 1 ? 'x' : ''}. Relancez la recherche pour les voir.`);
      } catch (err) {
        WS.toast(`${file.name} : ${err.message}`, 6000);
      }
    }
  });
  $('importList').addEventListener('click', e => {
    const btn = e.target.closest('[data-remove-import]');
    if (btn) WS.removeImport(btn.dataset.removeImport);
  });
  WS.on('imports', renderImports);

  function openSettings() {
    renderImports();
    $('syncToggle').checked = WS.sync.wanted;
    $('wikimapiaKey').value = settings.wikimapiaKey;
    setRadio($('themeChoice'), 'data-theme', settings.theme);
    renderSyncState();
    $('settingsDialog').showModal();
  }

  $('settingsBtn').addEventListener('click', openSettings);
  $('syncBtn').addEventListener('click', openSettings);
  radioGroup($('themeChoice'), 'data-theme', v => {
    settings.theme = v;
    saveSettings();
    applyTheme();
  });
  $('wikimapiaKey').addEventListener('change', () => {
    settings.wikimapiaKey = $('wikimapiaKey').value.trim();
    saveSettings();
  });
  $('syncToggle').addEventListener('change', () => WS.setSyncWanted($('syncToggle').checked));
  $('syncNowBtn').addEventListener('click', () => {
    $('syncToggle').checked = true;
    WS.retrySync();
  });

  function renderSyncState() {
    const s = WS.sync;
    const labels = {
      idle: 'En attente', off: 'Désactivée : les lieux restent sur cet appareil',
      syncing: 'Synchronisation…', ok: s.message, error: s.message, unavailable: s.message
    };
    $('syncState').textContent = labels[s.state] || s.message || '';
    $('syncDot').className = 'dot-state ' + s.state;
    $('syncBtn').title = 'Synchronisation : ' + ($('syncState').textContent || '');
  }
  WS.on('sync', renderSyncState);

  // -------------------------------------------------------------
  // Démarrage
  // -------------------------------------------------------------
  $('savedCount').textContent = WS.pins.filter(p => p.status !== 'faux').length;
  renderPinMarkers();
  renderSyncState();
  updateZoneBadge();

  // Lien direct : #lat,lng,rayon_km lance la recherche
  function searchFromHash() {
    const hash = decodeURIComponent(location.hash.slice(1)).match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,(\d+(?:\.\d+)?))?$/);
    if (!hash) return false;
    const center = [parseFloat(hash[1]), parseFloat(hash[2])];
    const radiusKm = Math.max(1, Math.min(25, Math.round(parseFloat(hash[3] || 5))));
    const s = lastResult && lastResult.search;
    if (s && s.center[0].toFixed(5) === center[0].toFixed(5) && s.center[1].toFixed(5) === center[1].toFixed(5) && s.radius === radiusKm * 1000) return true;
    $('zoneRadius').value = radiusKm;
    $('zoneRadius').dispatchEvent(new Event('input'));
    setMode('zone');
    zonePlace.set({ label: center.map(v => v.toFixed(5)).join(', '), center });
    runZoneSearch({ label: zonePlace.loc.label, center, radius: radiusKm * 1000 });
    return true;
  }
  window.addEventListener('hashchange', searchFromHash);
  if (searchFromHash()) {
    // recherche lancée depuis le lien
  } else if (WS.pins.length) {
    map.fitBounds(L.latLngBounds(WS.pins.map(p => [p.lat, p.lng])).pad(0.2), { maxZoom: 12 });
  }

  // Synchro, puis vérification quotidienne des zones surveillées
  (async () => {
    if (WS.syncEnabled()) await WS.syncNow();
    if (WS.zones.length) checkZones(true);
  })();

  WS.app = { runZoneSearch, runImageSearch, setMode, openPlace, getResult: () => lastResult, getMods: () => mods };
})();
