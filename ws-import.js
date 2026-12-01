// Wastedology : cartes urbex importées par l'utilisateur (KML, KMZ, GPX, GeoJSON, CSV).
// Rien n'est récupéré automatiquement sur les sites d'urbex : l'utilisateur apporte
// ses propres fichiers (cartes achetées, exports Google My Maps, relevés personnels).
// Les fichiers restent sur cet appareil.
(function () {
  'use strict';
  const WS = window.WS;
  const STORAGE = 'wastedology.imports';

  WS.imports = WS.readJson(STORAGE, []);

  function saveImports() {
    let ok = true;
    try { localStorage.setItem(STORAGE, JSON.stringify(WS.imports)); } catch (err) { ok = false; }
    WS.emit('imports');
    return ok;
  }

  const clean = (text, max) => String(text || '')
    .replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim().slice(0, max);

  const okPos = (lat, lng) => isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);

  function spot(lat, lng, name, desc) {
    return okPos(lat, lng) ? [Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6, clean(name, 120), clean(desc, 300)] : null;
  }

  // Centre d'une liste de coordonnées « lng,lat[,alt] lng,lat … » (KML)
  function kmlCenter(text) {
    const pts = String(text || '').trim().split(/\s+/).map(t => t.split(',').map(Number)).filter(p => p.length >= 2 && okPos(p[1], p[0]));
    if (!pts.length) return null;
    return [pts.reduce((s, p) => s + p[1], 0) / pts.length, pts.reduce((s, p) => s + p[0], 0) / pts.length];
  }

  function parseKml(text) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('fichier KML illisible');
    const out = [];
    doc.querySelectorAll('Placemark').forEach(pm => {
      const child = tag => { for (const c of pm.children) if (c.localName === tag) return c.textContent; return ''; };
      const coords = pm.getElementsByTagName('coordinates')[0];
      const gx = pm.getElementsByTagName('gx:coord')[0];
      let pos = coords ? kmlCenter(coords.textContent) : null;
      if (!pos && gx) { const p = gx.textContent.trim().split(/\s+/).map(Number); pos = [p[1], p[0]]; }
      if (!pos) return;
      const s = spot(pos[0], pos[1], child('name'), child('description'));
      if (s) out.push(s);
    });
    return out;
  }

  function parseGpx(text) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('fichier GPX illisible');
    const out = [];
    doc.querySelectorAll('wpt').forEach(w => {
      const get = tag => { const el = w.getElementsByTagName(tag)[0]; return el ? el.textContent : ''; };
      const s = spot(parseFloat(w.getAttribute('lat')), parseFloat(w.getAttribute('lon')), get('name'), get('desc') || get('cmt'));
      if (s) out.push(s);
    });
    return out;
  }

  function parseGeoJson(text) {
    const data = JSON.parse(text);
    const feats = data.type === 'FeatureCollection' ? data.features : data.type === 'Feature' ? [data] : [];
    const out = [];
    feats.forEach(f => {
      if (!f || !f.geometry) return;
      const flat = [];
      (function walk(c) { if (typeof c[0] === 'number') flat.push(c); else c.forEach(walk); })(f.geometry.coordinates || []);
      if (!flat.length) return;
      const lng = flat.reduce((s, p) => s + p[0], 0) / flat.length, lat = flat.reduce((s, p) => s + p[1], 0) / flat.length;
      const pr = f.properties || {};
      const s = spot(lat, lng, pr.name || pr.nom || pr.title || pr.Name, pr.description || pr.desc || pr.Description);
      if (s) out.push(s);
    });
    return out;
  }

  function splitCsvLine(line, sep) {
    const cells = [];
    let cur = '', quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') quoted = false; else cur += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === sep) { cells.push(cur); cur = ''; } else cur += ch;
    }
    cells.push(cur);
    return cells.map(c => c.trim());
  }

  function parseCsv(text) {
    const lines = text.split(/\r?\n/).filter(l => l.trim());
    if (lines.length < 2) return [];
    const sep = [';', ',', '\t'].sort((a, b) => lines[0].split(b).length - lines[0].split(a).length)[0];
    const head = splitCsvLine(lines[0], sep).map(h => h.toLowerCase());
    const col = re => head.findIndex(h => re.test(h));
    const iLat = col(/^(lat|latitude|y)$/), iLng = col(/^(lon|lng|long|longitude|x)$/);
    const iName = col(/^(name|nom|titre|title|nazwa)$/), iDesc = col(/^(description|desc|notes?|opis)$/);
    const iBoth = col(/^(coord|coords|coordinates|coordonn[ée]es|gps|wsp[óo]łrz[ęe]dne)$/);
    if ((iLat < 0 || iLng < 0) && iBoth < 0) throw new Error('colonnes latitude et longitude introuvables');
    const num = v => parseFloat(String(v || '').replace(',', '.'));
    return lines.slice(1).map(l => {
      const c = splitCsvLine(l, sep);
      let lat, lng;
      if (iLat >= 0 && iLng >= 0) { lat = num(c[iLat]); lng = num(c[iLng]); } else {
        const m = String(c[iBoth] || '').match(/(-?\d+[.,]?\d*)\s*[,; ]\s*(-?\d+[.,]?\d*)/);
        if (m) { lat = num(m[1]); lng = num(m[2]); }
      }
      return spot(lat, lng, iName >= 0 ? c[iName] : '', iDesc >= 0 ? c[iDesc] : '');
    }).filter(Boolean);
  }

  // KMZ = archive ZIP contenant un fichier .kml
  async function unzipKml(buffer) {
    const view = new DataView(buffer);
    let eocd = -1;
    for (let i = buffer.byteLength - 22; i >= Math.max(0, buffer.byteLength - 66000); i--) {
      if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('archive KMZ illisible');
    const count = view.getUint16(eocd + 10, true);
    let p = view.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    for (let n = 0; n < count; n++) {
      if (view.getUint32(p, true) !== 0x02014b50) break;
      const method = view.getUint16(p + 10, true);
      const size = view.getUint32(p + 20, true);
      const nameLen = view.getUint16(p + 28, true), extraLen = view.getUint16(p + 30, true), commentLen = view.getUint16(p + 32, true);
      const local = view.getUint32(p + 42, true);
      const name = dec.decode(new Uint8Array(buffer, p + 46, nameLen));
      p += 46 + nameLen + extraLen + commentLen;
      if (!/\.kml$/i.test(name)) continue;
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = new Uint8Array(buffer, start, size);
      if (method === 0) return dec.decode(data);
      if (method !== 8 || typeof DecompressionStream === 'undefined') throw new Error('compression KMZ non prise en charge');
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return await new Response(stream).text();
    }
    throw new Error('aucun fichier KML dans l\'archive');
  }

  WS.parseMapFile = async function (file) {
    const name = file.name || 'carte';
    const ext = (name.match(/\.([a-z0-9]+)$/i) || [, ''])[1].toLowerCase();
    if (ext === 'kmz') return parseKml(await unzipKml(await file.arrayBuffer()));
    const text = await file.text();
    if (ext === 'kml' || /<kml[\s>]/i.test(text.slice(0, 2000))) return parseKml(text);
    if (ext === 'gpx' || /<gpx[\s>]/i.test(text.slice(0, 2000))) return parseGpx(text);
    if (ext === 'geojson' || ext === 'json' || /^\s*\{/.test(text)) return parseGeoJson(text);
    if (ext === 'csv' || ext === 'txt') return parseCsv(text);
    throw new Error('format non reconnu (KML, KMZ, GPX, GeoJSON ou CSV)');
  };

  WS.importMapFile = async function (file) {
    const spots = await WS.parseMapFile(file);
    if (!spots.length) throw new Error('aucun lieu avec des coordonnées dans ce fichier');
    const entry = { id: WS.newId(), name: (file.name || 'Carte').replace(/\.[a-z0-9]+$/i, ''), date: new Date().toISOString(), spots };
    WS.imports.push(entry);
    if (!saveImports()) {
      WS.imports.pop();
      saveImports();
      throw new Error('fichier trop gros pour la mémoire du navigateur');
    }
    return entry;
  };

  WS.removeImport = function (id) {
    WS.imports = WS.imports.filter(m => m.id !== id);
    saveImports();
  };

  WS.importedSpotCount = () => WS.imports.reduce((n, m) => n + m.spots.length, 0);
})();
