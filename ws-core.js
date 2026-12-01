// ---------------------------------------------------------------
// Wastedology : socle commun
// Outils, carte, lieux enregistrés, photos du carnet, zones
// surveillées et synchronisation avec le serveur (api/sync/).
// Tout est rangé dans l'objet global WS, utilisé par les autres scripts.
// ---------------------------------------------------------------
(function () {
  const WS = window.WS = {};
  const DAY = 24 * 3600 * 1000;
  WS.DAY = DAY;

  // -------------------------------------------------------------
  // Outils
  // -------------------------------------------------------------
  WS.$ = id => document.getElementById(id);

  WS.esc = function (value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  };

  WS.sleep = ms => new Promise(r => setTimeout(r, ms));

  WS.distanceM = function (a, b) {
    const rad = Math.PI / 180;
    const x = (b[1] - a[1]) * rad * Math.cos((a[0] + b[0]) / 2 * rad);
    const y = (b[0] - a[0]) * rad;
    return Math.sqrt(x * x + y * y) * 6371000;
  };

  WS.newId = function () {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
  };

  WS.readJson = function (key, fallback) {
    try {
      const v = JSON.parse(localStorage.getItem(key));
      return v === null || v === undefined ? fallback : v;
    } catch (err) {
      return fallback;
    }
  };

  WS.writeJson = function (key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      // Stockage indisponible (navigation privée) : les données restent pour la session
    }
  };

  WS.getJson = async function (url, options) {
    const res = await fetch(url, options);
    if (!res.ok) throw new Error('réponse ' + res.status);
    return res.json();
  };

  WS.fmtDist = function (m) {
    if (m < 1000) return Math.round(m / 10) * 10 + ' m';
    return (m / 1000).toFixed(m < 10000 ? 1 : 0).replace('.', ',') + ' km';
  };

  WS.fmtNote = n => n.toFixed(1).replace('.', ',');

  WS.frDate = iso => {
    const d = new Date(iso);
    return isFinite(d.getTime()) ? d.toLocaleDateString('fr-FR') : '';
  };

  WS.yearsSince = function (iso) {
    const t = new Date(iso).getTime();
    return isFinite(t) ? (Date.now() - t) / (365.25 * DAY) : null;
  };

  // Petit bus d'événements : 'pins', 'zones', 'sync'
  WS.bus = new EventTarget();
  WS.emit = (name, detail) => WS.bus.dispatchEvent(new CustomEvent(name, { detail }));
  WS.on = (name, fn) => WS.bus.addEventListener(name, e => fn(e.detail));

  let toastTimer = null;
  WS.toast = function (message, duration) {
    const el = WS.$('toast');
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), duration || 3500);
  };

  WS.downloadFile = function (filename, content, type) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // Rectangle englobant un cercle : { s, w, n, e }
  WS.circleBounds = function (center, radius) {
    const dLat = radius / 111320;
    const dLng = radius / (111320 * Math.cos(center[0] * Math.PI / 180));
    return { s: center[0] - dLat, w: center[1] - dLng, n: center[0] + dLat, e: center[1] + dLng };
  };

  // France métropolitaine et outre-mer (approximatif) : couverture des photos IGN
  WS.inFrance = function (lat, lng) {
    const boxes = [[41.2, -5.5, 51.3, 9.8], [15.8, -61.9, 16.6, -61.0], [14.3, -61.3, 14.9, -60.8],
      [2.0, -54.7, 5.9, -51.5], [-21.5, 55.1, -20.8, 55.9], [-13.1, 44.9, -12.6, 45.4]];
    return boxes.some(b => lat >= b[0] && lat <= b[2] && lng >= b[1] && lng <= b[3]);
  };

  // Pologne (cadre large : orthophotos du Geoportal, libres pour tout usage depuis 2020)
  WS.PL_BOUNDS = [[49.0, 14.1], [54.9, 24.2]];
  WS.inPoland = function (lat, lng) {
    return lat >= 49.0 && lat <= 54.9 && lng >= 14.1 && lng <= 24.2 && !WS.inFrance(lat, lng);
  };
  WS.PL_ORTHO_WMS = 'https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMS/StandardResolution';

  // -------------------------------------------------------------
  // Overpass (OpenStreetMap) : une requête à la fois, deux serveurs
  // -------------------------------------------------------------
  const OVERPASS_URLS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.private.coffee/api/interpreter'
  ];
  let overpassQueue = Promise.resolve();

  WS.overpass = function (query, signal) {
    const run = async () => {
      let lastError = null;
      for (const url of OVERPASS_URLS) {
        if (signal && signal.aborted) throw new DOMException('Annulé', 'AbortError');
        try {
          const res = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(query), signal });
          if (!res.ok) throw new Error('Overpass a répondu ' + res.status);
          return await res.json();
        } catch (err) {
          if (err.name === 'AbortError') throw err;
          lastError = err;
        }
      }
      throw lastError;
    };
    const job = overpassQueue.then(run, run);
    overpassQueue = job.catch(() => {});
    return job;
  };

  // -------------------------------------------------------------
  // Images : vue aérienne centrée sur un point (WMS IGN, Geoportal en Pologne, Esri ailleurs)
  // -------------------------------------------------------------
  function mercator(lat, lng) {
    const x = lng * 20037508.34 / 180;
    const y = Math.log(Math.tan((90 + lat) * Math.PI / 360)) / (Math.PI / 180) * 20037508.34 / 180;
    return [x, y];
  }

  WS.aerialCredit = (lat, lng) => WS.inFrance(lat, lng) ? 'Photo aérienne IGN récente'
    : WS.inPoland(lat, lng) ? 'Orthophoto Geoportal (GUGiK)' : 'Satellite Esri';

  // span : largeur couverte au sol, en mètres

  WS.aerialUrl = function (lat, lng, opts) {
    const o = Object.assign({ w: 480, h: 300, span: 220, year: 'now' }, opts);
    const [x, y] = mercator(lat, lng);
    // Les mètres Web Mercator s'étirent avec la latitude
    const half = o.span / 2 / Math.cos(lat * Math.PI / 180);
    const halfH = half * o.h / o.w;
    const bbox = [x - half, y - halfH, x + half, y + halfH].map(v => v.toFixed(1)).join(',');
    if (WS.inPoland(lat, lng)) {
      if (o.year !== 'now') return null;
      return WS.PL_ORTHO_WMS + '?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=Raster&STYLES=' +
        `&CRS=EPSG:3857&BBOX=${bbox}&WIDTH=${o.w}&HEIGHT=${o.h}&FORMAT=image/jpeg`;
    }
    if (!WS.inFrance(lat, lng)) {
      if (o.year !== 'now') return null;
      return 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export' +
        `?bbox=${bbox}&bboxSR=3857&imageSR=3857&size=${o.w},${o.h}&format=jpg&f=image`;
    }
    const layer = {
      now: 'ORTHOIMAGERY.ORTHOPHOTOS',
      1950: 'ORTHOIMAGERY.ORTHOPHOTOS.1950-1965',
      2000: 'ORTHOIMAGERY.ORTHOPHOTOS2000-2005'
    }[o.year];
    return 'https://data.geopf.fr/wms-r/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap' +
      `&LAYERS=${layer}&STYLES=&CRS=EPSG:3857&BBOX=${bbox}&WIDTH=${o.w}&HEIGHT=${o.h}&FORMAT=image/jpeg`;
  };

  // -------------------------------------------------------------
  // Carte
  // -------------------------------------------------------------
  function geopfWmts(layer, style, format, opts) {
    return L.tileLayer(
      'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0' +
      '&LAYER=' + layer + '&STYLE=' + encodeURIComponent(style) +
      '&TILEMATRIXSET=PM&FORMAT=' + format +
      '&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}',
      Object.assign({ attribution: '© IGN' }, opts)
    );
  }
  WS.geopfWmts = geopfWmts;

  WS.baseLayers = {
    satellite: L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 20, maxNativeZoom: 19, attribution: 'Images © Esri' }),
    // Photo IGN en France, orthophoto du Geoportal (GUGiK) en Pologne
    ign: L.featureGroup([
      geopfWmts('ORTHOIMAGERY.ORTHOPHOTOS', 'normal', 'image/jpeg', { maxZoom: 20, maxNativeZoom: 19 }),
      L.tileLayer.wms(WS.PL_ORTHO_WMS, { layers: 'Raster', format: 'image/jpeg', version: '1.3.0', maxZoom: 20,
        bounds: WS.PL_BOUNDS, attribution: '© GUGiK (geoportal.gov.pl)' })
    ]),
    plan: L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
      { maxZoom: 19, attribution: '© OpenStreetMap' })
  };
  WS.cadastre = geopfWmts('CADASTRALPARCELS.PARCELLAIRE_EXPRESS', 'PCI vecteur', 'image/png',
    { maxZoom: 20, maxNativeZoom: 19, attribution: '© IGN - Cadastre' });

  WS.map = L.map('map', {
    center: [46.603, 1.888],
    zoom: 6,
    layers: [WS.baseLayers.satellite],
    zoomControl: false,
    attributionControl: true
  });
  L.control.zoom({ position: 'bottomright' }).addTo(WS.map);
  L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(WS.map);

  // -------------------------------------------------------------
  // Lieux enregistrés (localStorage « wastedology.pins »)
  // -------------------------------------------------------------
  const PIN_STORAGE = 'wastedology.pins';
  const DELETED_STORAGE = 'wastedology.deleted';

  WS.PIN_STATUSES = {
    avoir: { label: 'À visiter', short: 'À visiter' },
    confirme: { label: 'Confirmé abandonné', short: 'Confirmé' },
    faux: { label: 'Faux positif', short: 'Faux positif' }
  };

  WS.SOURCES_INFO = {
    friche: { label: 'Friche officielle (Cerema)', short: 'Cartofriches', color: '#e5484d' },
    arrete: { label: 'Arrêté (parcelle)', short: 'Arrêté', color: '#b71c1c' },
    osm: { label: 'Tagué abandonné (OpenStreetMap)', short: 'OSM', color: '#ff7a33' },
    rail: { label: 'Voie ferrée fermée', short: 'Rail', color: '#a1785c' },
    wikimapia: { label: 'Wikimapia', short: 'Wikimapia', color: '#3e8ef7' },
    georisques: { label: 'Ancien site industriel (Géorisques)', short: 'Géorisques', color: '#2fb5d2' },
    monument: { label: 'Monument historique désaffecté ou menacé', short: 'Monument', color: '#c2410c' },
    wikidata: { label: 'Noté en ruine ou abandonné (Wikidata)', short: 'Wikidata', color: '#339966' },
    similaire: { label: 'Vue aérienne retrouvée', short: 'Image', color: '#14b8a6' },
    ruine: { label: 'Bâtiment en ruine (IGN)', short: 'IGN', color: '#d6409f' },
    sirene: { label: 'Établissement fermé (Sirene)', short: 'Sirene', color: '#f59e0b' },
    nom: { label: 'Nom retrouvé', short: 'Nom', color: '#8e4ec6' },
    import: { label: 'Carte urbex importée', short: 'Ma carte', color: '#22c55e' },
    manuel: { label: 'Placé à la main', short: 'Manuel', color: '#8b8d98' }
  };

  WS.pins = [];
  let deleted = WS.readJson(DELETED_STORAGE, {});
  let snapshot = new Map();

  function loadPins() {
    const list = WS.readJson(PIN_STORAGE, []);
    WS.pins = Array.isArray(list) ? list : [];
    WS.pins.forEach(p => {
      if (!WS.PIN_STATUSES[p.status]) p.status = 'avoir';
      if (!WS.SOURCES_INFO[p.source]) p.source = 'manuel';
    });
  }

  function pinKey(p) {
    const copy = Object.assign({}, p);
    delete copy.modified;
    return JSON.stringify(copy);
  }

  // Identifiant et date de modification de chaque lieu, pour la synchro
  function stampPins() {
    const now = new Date().toISOString();
    const ids = new Set();
    WS.pins.forEach(p => {
      if (!p.id) p.id = WS.newId();
      ids.add(p.id);
      const key = pinKey(p);
      if (snapshot.get(p.id) !== key) {
        if (snapshot.has(p.id) || !p.modified) p.modified = now;
        snapshot.set(p.id, key);
      }
    });
    // Un lieu disparu de la liste a été supprimé : on le note pour les autres appareils
    let changed = false;
    snapshot.forEach((_, id) => {
      if (!ids.has(id)) {
        deleted[id] = now;
        snapshot.delete(id);
        changed = true;
      }
    });
    if (changed) WS.writeJson(DELETED_STORAGE, deleted);
  }

  function writePins() {
    WS.writeJson(PIN_STORAGE, WS.pins);
  }

  WS.savePins = function () {
    stampPins();
    writePins();
    WS.emit('pins');
    scheduleSync();
  };

  // Un lieu enregistré à moins de 30 m est considéré comme le même endroit
  WS.findPin = function (lat, lng) {
    const tol = 30 / 111320;
    return WS.pins.find(p => Math.abs(p.lat - lat) < tol &&
      Math.abs(p.lng - lng) < tol / Math.cos(lat * Math.PI / 180));
  };

  WS.pinById = id => WS.pins.find(p => p.id === id);

  WS.addPin = function (data) {
    const existing = WS.findPin(data.lat, data.lng);
    if (existing) return existing;
    const pin = Object.assign({}, data, {
      name: data.name || `Lieu ${WS.pins.length + 1}`,
      source: WS.SOURCES_INFO[data.source] ? data.source : 'manuel',
      status: WS.PIN_STATUSES[data.status] ? data.status : 'avoir',
      added: new Date().toISOString()
    });
    WS.pins.push(pin);
    WS.savePins();
    return pin;
  };

  WS.setPinStatus = function (pin, status) {
    if (!pin || !WS.PIN_STATUSES[status]) return;
    pin.status = status;
    pin.statusDate = new Date().toISOString();
    WS.savePins();
  };

  WS.removePin = function (pin) {
    const i = WS.pins.indexOf(pin);
    if (i < 0) return;
    WS.pins.splice(i, 1);
    WS.savePins();
  };

  // Fiabilité de chaque méthode d'après les sorties (confirmés / faux positifs)
  WS.sourceReliability = function () {
    const bySource = {};
    WS.pins.forEach(p => {
      if (p.status === 'avoir' || p.source === 'manuel') return;
      const s = bySource[p.source] = bySource[p.source] || { confirme: 0, faux: 0 };
      s[p.status]++;
    });
    Object.values(bySource).forEach(s => {
      s.total = s.confirme + s.faux;
      s.pct = Math.round(100 * s.confirme / s.total);
    });
    return bySource;
  };

  loadPins();
  stampPins();
  writePins();

  // -------------------------------------------------------------
  // Photos du carnet (IndexedDB, trop lourdes pour localStorage)
  // -------------------------------------------------------------
  let dbPromise = null;

  function photoDb() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open('wastedology', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('photos');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }

  async function photoStore(mode, fn) {
    const db = await photoDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('photos', mode);
      const req = fn(tx.objectStore('photos'));
      tx.oncomplete = () => resolve(req && req.result);
      tx.onerror = () => reject(tx.error);
    });
  }

  WS.putPhoto = (id, blob) => photoStore('readwrite', s => s.put(blob, id));
  WS.delPhoto = id => photoStore('readwrite', s => s.delete(id));

  WS.getPhoto = async function (id) {
    let blob = null;
    try {
      blob = await photoStore('readonly', s => s.get(id));
    } catch (err) {
      blob = null;
    }
    if (blob || !WS.syncEnabled()) return blob;
    // Photo prise sur un autre appareil : on la récupère sur le serveur
    try {
      const res = await fetch(`${SYNC_URL}photos/${id}.jpg`);
      if (!res.ok) return null;
      blob = await res.blob();
      await WS.putPhoto(id, blob);
      markPhotoSynced(id);
      return blob;
    } catch (err) {
      return null;
    }
  };

  // Réduit la photo à 1280 px de côté en JPEG pour limiter la place prise
  WS.shrinkPhoto = function (file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const scale = Math.min(1, 1280 / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        canvas.toBlob(b => b ? resolve(b) : reject(new Error('photo illisible')), 'image/jpeg', 0.75);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('photo illisible'));
      };
      img.src = url;
    });
  };

  // -------------------------------------------------------------
  // Zones surveillées (localStorage « wastedology.watch »)
  // -------------------------------------------------------------
  const WATCH_STORAGE = 'wastedology.watch';
  WS.zones = WS.readJson(WATCH_STORAGE, []);

  WS.saveZones = function () {
    WS.writeJson(WATCH_STORAGE, WS.zones);
    WS.emit('zones');
    scheduleSync();
  };

  // -------------------------------------------------------------
  // Synchronisation avec le serveur (api/sync/, stockage WebDAV de nginx)
  // -------------------------------------------------------------
  // Un seul fichier pins.json pour les lieux, les suppressions et les zones,
  // plus un fichier par photo. À chaque synchro : lecture, fusion, écriture.
  const SYNC_URL = 'api/sync/';
  const SYNC_TOGGLE_STORAGE = 'wastedology.sync';
  const SYNCED_PHOTOS_STORAGE = 'wastedology.syncedPhotos';
  let syncedPhotos = new Set(WS.readJson(SYNCED_PHOTOS_STORAGE, []));
  let syncTimer = null;
  let syncing = false;
  let syncAgain = false;
  let syncUnavailable = false;

  WS.sync = { wanted: WS.readJson(SYNC_TOGGLE_STORAGE, true) !== false, state: 'idle', message: '' };

  function setSyncState(state, message) {
    WS.sync.state = state;
    WS.sync.message = message;
    WS.emit('sync', WS.sync);
  }

  WS.syncEnabled = function () {
    return WS.sync.wanted && !syncUnavailable && location.protocol !== 'file:';
  };

  WS.setSyncWanted = function (on) {
    WS.sync.wanted = on;
    WS.writeJson(SYNC_TOGGLE_STORAGE, on);
    syncUnavailable = false;
    if (on) WS.syncNow();
    else setSyncState('off', 'Les lieux restent uniquement sur cet appareil.');
  };

  function markPhotoSynced(id) {
    syncedPhotos.add(id);
    WS.writeJson(SYNCED_PHOTOS_STORAGE, Array.from(syncedPhotos));
  }

  WS.deletePhotoRemote = function (id) {
    if (!WS.syncEnabled()) return;
    fetch(`${SYNC_URL}photos/${id}.jpg`, { method: 'DELETE' }).catch(() => {});
    syncedPhotos.delete(id);
    WS.writeJson(SYNCED_PHOTOS_STORAGE, Array.from(syncedPhotos));
  };

  function scheduleSync() {
    if (!WS.syncEnabled()) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(WS.syncNow, 2000);
  }

  const newer = (a, b) => (a || '') > (b || '');

  function mergePins(local, remote, tombstones) {
    const byId = new Map();
    local.concat(remote).forEach(p => {
      if (!p || !p.id || !isFinite(p.lat) || !isFinite(p.lng)) return;
      const cur = byId.get(p.id);
      if (!cur || newer(p.modified, cur.modified)) byId.set(p.id, p);
    });
    return Array.from(byId.values())
      .filter(p => !tombstones[p.id] || newer(p.modified, tombstones[p.id]))
      .sort((a, b) => (a.added || '').localeCompare(b.added || ''));
  }

  function mergeZones(local, remote) {
    const byId = new Map();
    local.concat(remote).forEach(z => {
      if (!z || !z.id) return;
      const cur = byId.get(z.id);
      if (!cur || newer(z.lastCheck, cur.lastCheck)) byId.set(z.id, z);
    });
    return Array.from(byId.values());
  }

  async function uploadPhotos() {
    const ids = [];
    WS.pins.forEach(p => (p.visits || []).forEach(v => (v.photos || []).forEach(id => ids.push(id))));
    for (const id of ids) {
      if (syncedPhotos.has(id)) continue;
      let blob = null;
      try {
        blob = await photoStore('readonly', s => s.get(id));
      } catch (err) {
        blob = null;
      }
      if (!blob) continue; // photo d'un autre appareil, téléchargée à la demande
      const res = await fetch(`${SYNC_URL}photos/${id}.jpg`, { method: 'PUT', body: blob, headers: { 'Content-Type': 'image/jpeg' } });
      if (!res.ok) throw new Error('photo refusée (' + res.status + ')');
      markPhotoSynced(id);
    }
  }

  WS.syncNow = async function () {
    if (!WS.syncEnabled()) return;
    if (syncing) {
      syncAgain = true;
      return;
    }
    syncing = true;
    setSyncState('syncing', 'Synchronisation…');
    try {
      const res = await fetch(SYNC_URL + 'pins.json', { cache: 'no-store' });
      let remote = { pins: [], deleted: {}, zones: [] };
      if (res.ok) {
        remote = await res.json();
      } else if (res.status !== 404) {
        throw new Error('lecture refusée (' + res.status + ')');
      }

      const tombstones = Object.assign({}, remote.deleted || {});
      Object.keys(deleted).forEach(id => {
        if (newer(deleted[id], tombstones[id])) tombstones[id] = deleted[id];
      });
      // Les suppressions de plus de 6 mois sont oubliées
      const limit = new Date(Date.now() - 180 * DAY).toISOString();
      Object.keys(tombstones).forEach(id => { if (tombstones[id] < limit) delete tombstones[id]; });

      const merged = mergePins(WS.pins, remote.pins || [], tombstones);
      WS.zones.splice(0, WS.zones.length, ...mergeZones(WS.zones, remote.zones || []));
      deleted = tombstones;
      WS.writeJson(DELETED_STORAGE, deleted);
      WS.writeJson(WATCH_STORAGE, WS.zones);

      WS.pins.splice(0, WS.pins.length, ...merged);
      snapshot = new Map(WS.pins.map(p => [p.id, pinKey(p)]));
      writePins();
      WS.emit('pins');
      WS.emit('zones');

      await uploadPhotos();
      const body = JSON.stringify({ version: 1, updated: new Date().toISOString(), pins: WS.pins, deleted, zones: WS.zones });
      const put = await fetch(SYNC_URL + 'pins.json', { method: 'PUT', body, headers: { 'Content-Type': 'application/json' } });
      if (put.status === 404 || put.status === 405) {
        syncUnavailable = true;
        setSyncState('unavailable', 'La synchronisation n\'est pas activée sur ce serveur.');
        return;
      }
      if (!put.ok) throw new Error('écriture refusée (' + put.status + ')');
      const time = new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
      setSyncState('ok', `À jour à ${time} · ${WS.pins.length} lieu(x)`);
    } catch (err) {
      console.error(err);
      setSyncState('error', 'Serveur injoignable : les changements restent sur cet appareil et partiront à la prochaine synchro.');
    } finally {
      syncing = false;
      if (syncAgain) {
        syncAgain = false;
        scheduleSync();
      }
    }
  };

  WS.retrySync = function () {
    syncUnavailable = false;
    if (!WS.sync.wanted) WS.setSyncWanted(true);
    else WS.syncNow();
  };

  window.addEventListener('focus', () => scheduleSync());
  if (!WS.sync.wanted) WS.sync.state = 'off';
})();
