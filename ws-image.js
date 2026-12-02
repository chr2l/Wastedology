// ---------------------------------------------------------------
// Wastedology : retrouver l'emplacement d'une vue aérienne
// Compare l'image donnée aux orthophotos ouvertes d'une région (France,
// Espagne, Pays-Bas, Autriche) : passe rapide sur des tuiles plus grandes,
// puis vérification des meilleures cases à pleine résolution.
// ---------------------------------------------------------------
(function () {
  const CONCURRENCY = 6;
  const MAX_FULL = 1200;
  const MAX_COARSE = 2500;
  const REFINE = 80;

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx2d = canvas.getContext('2d', { willReadFrequently: true });

  // Coordonnées de tuile (fractionnaires) en Web Mercator
  function lonLatToTile(lng, lat, z) {
    const n = Math.pow(2, z);
    const r = lat * Math.PI / 180;
    return {
      x: (lng + 180) / 360 * n,
      y: (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n
    };
  }

  function tileToLatLng(x, y, z) {
    const n = Math.pow(2, z);
    return [Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI, x / n * 360 - 180];
  }

  WS.tileBounds = (x, y, z) => [tileToLatLng(x, y + 1, z), tileToLatLng(x + 1, y, z)];

  // Orthophotos dont la licence permet l'analyse automatique.
  // Ordre = priorité là où les cadres se chevauchent ; si une tuile manque,
  // on essaie la source suivante qui couvre ce point.
  // (Pologne exclue : le Geoportal interdit la collecte automatique.)
  const inBoxes = (boxes, lat, lng) => boxes.some(b => lat >= b[0] && lat <= b[2] && lng >= b[1] && lng <= b[3]);
  WS.ORTHO_SOURCES = [
    { id: 'nl', tag: 'PDOK', name: 'Pays-Bas', credit: 'Luchtfoto PDOK (Beeldmateriaal Nederland, CC BY 4.0)',
      boxes: [[50.7, 3.3, 53.6, 7.3]],
      url: (z, x, y) => `https://service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0/Actueel_orthoHR/EPSG:3857/${z}/${x}/${y}.jpeg` },
    { id: 'at', tag: 'basemap.at', name: 'Autriche', credit: 'Data source: basemap.at (CC BY 4.0)',
      boxes: [[46.3, 9.5, 49.1, 17.2]],
      url: (z, x, y) => `https://mapsneu.wien.gv.at/basemap/bmaporthofoto30cm/normal/google3857/${z}/${y}/${x}.jpeg` },
    { id: 'es', tag: 'PNOA', name: 'Espagne', credit: 'PNOA CC-BY 4.0 scne.es',
      boxes: [[35.9, -9.4, 43.9, 4.4], [27.6, -18.2, 29.5, -13.4]],
      url: (z, x, y) => 'https://www.ign.es/wmts/pnoa-ma?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0' +
        '&LAYER=OI.OrthoimageCoverage&STYLE=default&TILEMATRIXSET=GoogleMapsCompatible&FORMAT=image/jpeg' +
        `&TILEMATRIX=${z}&TILEROW=${y}&TILECOL=${x}` },
    { id: 'fr', tag: 'IGN', name: 'France', credit: 'Photos aériennes IGN (Licence Ouverte)',
      test: (lat, lng) => WS.inFrance(lat, lng),
      url: (z, x, y) => 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0' +
        '&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&TILEMATRIXSET=PM&FORMAT=image/jpeg' +
        `&TILEMATRIX=${z}&TILEROW=${y}&TILECOL=${x}` }
  ];
  const covers = (src, lat, lng) => src.test ? src.test(lat, lng) : inBoxes(src.boxes, lat, lng);
  WS.orthoSourcesAt = (lat, lng) => WS.ORTHO_SOURCES.filter(src => covers(src, lat, lng));
  WS.orthoSource = id => WS.ORTHO_SOURCES.find(src => src.id === id) || WS.ORTHO_SOURCES[WS.ORTHO_SOURCES.length - 1];

  // src : identifiant de source (sinon la première qui couvre la tuile)
  WS.orthoTileUrl = (z, x, y, src) => {
    if (src) return WS.orthoSource(src).url(z, x, y);
    const c = tileToLatLng(x + 0.5, y + 0.5, z);
    const list = WS.orthoSourcesAt(c[0], c[1]);
    return (list[0] || WS.orthoSource('fr')).url(z, x, y);
  };

  function loadImage(url) {
    return new Promise(resolve => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  // Tuile vide (hors couverture : tout blanc, noir ou transparent)
  const probe = document.createElement('canvas');
  probe.width = probe.height = 8;
  const probeCtx = probe.getContext('2d', { willReadFrequently: true });
  function isBlank(img) {
    probeCtx.clearRect(0, 0, 8, 8);
    probeCtx.drawImage(img, 0, 0, 8, 8);
    const d = probeCtx.getImageData(0, 0, 8, 8).data;
    let min = 255, max = 0, alpha = 0;
    for (let i = 0; i < d.length; i += 4) {
      const v = (d[i] + d[i + 1] + d[i + 2]) / 3;
      min = Math.min(min, v); max = Math.max(max, v); alpha += d[i + 3];
    }
    return alpha < 64 * 128 || max - min < 3;
  }

  // Renvoie { img, src } avec la première source qui fournit une vraie tuile
  async function loadOrthoTile(z, x, y) {
    const c = tileToLatLng(x + 0.5, y + 0.5, z);
    for (const src of WS.orthoSourcesAt(c[0], c[1])) {
      const img = await loadImage(src.url(z, x, y));
      if (img && !isBlank(img)) return { img, src: src.id };
    }
    return null;
  }

  // Signature d'une image 256x256 : couleurs, textures, végétation, ombres
  function imageSignature(ctx) {
    const data = ctx.getImageData(0, 0, 256, 256).data;
    const color = new Float32Array(76);
    const gray = new Float32Array(128 * 128);
    let veg = 0, dark = 0, sum = 0, sumSq = 0;

    for (let py = 0; py < 256; py++) {
      for (let px = 0; px < 256; px++) {
        const i = (py * 256 + px) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        const v = max / 255;
        const sat = max === 0 ? 0 : (max - min) / max;
        if (sat < 0.15) {
          color[72 + Math.min(3, Math.floor(v * 4))]++;
        } else {
          let h;
          if (max === r) h = ((g - b) / (max - min) + 6) % 6;
          else if (max === g) h = (b - r) / (max - min) + 2;
          else h = (r - g) / (max - min) + 4;
          const hb = Math.min(7, Math.floor(h / 6 * 8));
          const sb = Math.min(2, Math.floor((sat - 0.15) / 0.85 * 3));
          const vb = Math.min(2, Math.floor(v * 3));
          color[hb * 9 + sb * 3 + vb]++;
        }
        if (2 * g - r - b > 20 && g > r && g > b) veg++;
        if (v < 0.2) dark++;
        const y = 0.299 * r + 0.587 * g + 0.114 * b;
        sum += y;
        sumSq += y * y;
        gray[(py >> 1) * 128 + (px >> 1)] += y / 4;
      }
    }

    const n = 256 * 256;
    const std = Math.sqrt(Math.max(0, sumSq / n - (sum / n) * (sum / n)));
    // Case uniforme (hors couverture, tuile blanche ou noire) : inutilisable
    if (std < 4) return null;
    for (let k = 0; k < color.length; k++) color[k] /= n;

    // Gradients de Sobel sur l'image réduite
    const magHist = new Float32Array(8);
    const oriHist = new Float32Array(8);
    const magEdges = [4, 8, 16, 32, 64, 128, 256];
    let edges = 0, cells = 0, oriTotal = 0;
    for (let y = 1; y < 127; y++) {
      for (let x = 1; x < 127; x++) {
        const at = (dx, dy) => gray[(y + dy) * 128 + x + dx];
        const gx = at(1, -1) + 2 * at(1, 0) + at(1, 1) - at(-1, -1) - 2 * at(-1, 0) - at(-1, 1);
        const gy = at(-1, 1) + 2 * at(0, 1) + at(1, 1) - at(-1, -1) - 2 * at(0, -1) - at(1, -1);
        const mag = Math.hypot(gx, gy);
        let mb = 0;
        while (mb < magEdges.length && mag >= magEdges[mb]) mb++;
        magHist[mb]++;
        cells++;
        if (mag > 32) {
          edges++;
          const a = (Math.atan2(gy, gx) + Math.PI) % Math.PI;
          oriHist[Math.min(7, Math.floor(a / Math.PI * 8))] += mag;
          oriTotal += mag;
        }
      }
    }
    for (let k = 0; k < 8; k++) magHist[k] /= cells;
    // Orientation indépendante de la rotation : la direction dominante passe en tête
    let top = 0;
    for (let k = 1; k < 8; k++) if (oriHist[k] > oriHist[top]) top = k;
    const ori = new Float32Array(8);
    for (let k = 0; k < 8; k++) ori[k] = oriTotal ? oriHist[(k + top) % 8] / oriTotal : 0;

    return { color, magHist, ori, veg: veg / n, dark: dark / n, edges: edges / cells };
  }

  function signatureSimilarity(a, b) {
    let inter = 0;
    for (let k = 0; k < a.color.length; k++) inter += Math.min(a.color[k], b.color[k]);
    const l1 = (p, q) => { let d = 0; for (let k = 0; k < p.length; k++) d += Math.abs(p[k] - q[k]); return d / 2; };
    const dScalars = Math.min(1, (Math.abs(a.veg - b.veg) + Math.abs(a.dark - b.dark) + Math.abs(a.edges - b.edges)) / 1.5);
    const d = 0.45 * (1 - inter) + 0.2 * l1(a.magHist, b.magHist) + 0.15 * l1(a.ori, b.ori) + 0.2 * dScalars;
    return Math.round(100 * (1 - d));
  }

  // -------------------------------------------------------------
  // Référence : image importée, collée ou déposée, recadrée en carré
  // -------------------------------------------------------------
  WS.imageRef = null;

  WS.setReferenceImage = function (img) {
    ctx2d.fillStyle = '#fff';
    ctx2d.fillRect(0, 0, 256, 256);
    const side = Math.min(img.width, img.height);
    ctx2d.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 256, 256);
    const signature = imageSignature(ctx2d);
    if (!signature) throw new Error('Image trop uniforme pour être comparée');
    WS.imageRef = { signature, dataUrl: canvas.toDataURL('image/jpeg', 0.85) };
    return WS.imageRef;
  };

  WS.loadImageFile = function (file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        try { resolve(WS.setReferenceImage(img)); } catch (err) { reject(err); }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Image illisible'));
      };
      img.src = url;
    });
  };

  // Une image venant d'un autre site n'est lisible que si ce site l'autorise (CORS)
  WS.loadImageUrl = function (url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try { resolve(WS.setReferenceImage(img)); } catch (err) {
          reject(new Error('Ce site ne laisse pas lire son image. Faites clic droit, « Copier l\'image », puis Ctrl+V ici.'));
        }
      };
      img.onerror = () => reject(new Error('Ce site ne laisse pas lire son image. Faites clic droit, « Copier l\'image », puis Ctrl+V ici.'));
      img.src = url;
    });
  };

  // -------------------------------------------------------------
  // Scan d'une région circulaire
  // -------------------------------------------------------------
  async function forEachTile(tiles, z, onImage, onProgress, signal) {
    let next = 0, done = 0, unusable = 0, fatal = null;
    const worker = async () => {
      while (next < tiles.length && !signal.aborted && !fatal) {
        const tile = tiles[next++];
        const got = await loadOrthoTile(z, tile.x, tile.y);
        try {
          if (!got || !onImage(Object.assign({ src: got.src }, tile), got.img)) unusable++;
        } catch (err) {
          fatal = err;
        }
        done++;
        onProgress(done, tiles.length);
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    if (fatal) throw fatal;
    return unusable;
  }

  function tilesInCircle(center, radius, z) {
    const metersPerTile = 40075016.686 * Math.cos(center[0] * Math.PI / 180) / Math.pow(2, z);
    const t = lonLatToTile(center[1], center[0], z);
    const span = Math.ceil(radius / metersPerTile) + 1;
    const tiles = [];
    for (let x = Math.floor(t.x) - span; x <= Math.floor(t.x) + span; x++) {
      for (let y = Math.floor(t.y) - span; y <= Math.floor(t.y) + span; y++) {
        if (WS.distanceM(center, tileToLatLng(x + 0.5, y + 0.5, z)) <= radius) tiles.push({ x, y });
      }
    }
    return tiles;
  }

  function score() {
    const signature = imageSignature(ctx2d);
    return signature ? signatureSimilarity(WS.imageRef.signature, signature) : null;
  }

  // z : 18 (image ≈ 100 m), 17 (≈ 200 m) ou 16 (≈ 400 m)
  // onProgress(phase, done, total) ; renvoie { matches, heat, z, heatZ, scanned }
  WS.scanRegion = async function (center, radius, z, onProgress, signal) {
    if (!WS.imageRef) throw new Error('Ajoutez d\'abord une image');
    const full = tilesInCircle(center, radius, z);
    const out = { z, matches: [], heat: [], heatZ: z, scanned: 0 };
    if (full.length <= MAX_FULL) {
      await forEachTile(full, z, (tile, img) => {
        ctx2d.drawImage(img, 0, 0, 256, 256);
        const s = score();
        if (s === null) return false;
        out.matches.push(Object.assign({ score: s }, tile));
        return true;
      }, (d, t) => onProgress('full', d, t), signal);
      out.heat = out.matches;
      out.scanned = full.length;
    } else {
      // Tuiles 4, 8 puis 16 fois plus grandes, jusqu'à tenir sous MAX_COARSE
      let zc = z - 2, coarse = tilesInCircle(center, radius, zc);
      while (coarse.length > MAX_COARSE && z - zc < 4) coarse = tilesInCircle(center, radius, --zc);
      if (coarse.length > MAX_COARSE) throw new Error('Région trop grande pour cette échelle : réduisez le rayon ou choisissez une image plus large.');
      const k = Math.pow(2, z - zc), cellPx = 256 / k;
      const candidates = [];
      await forEachTile(coarse, zc, (tile, img) => {
        let best = null;
        for (let bx = 0; bx < k; bx++) {
          for (let by = 0; by < k; by++) {
            ctx2d.drawImage(img, bx * cellPx, by * cellPx, cellPx, cellPx, 0, 0, 256, 256);
            const s = score();
            if (s === null) continue;
            const cell = { x: tile.x * k + bx, y: tile.y * k + by, score: s, src: tile.src };
            if (WS.distanceM(center, tileToLatLng(cell.x + 0.5, cell.y + 0.5, z)) <= radius) candidates.push(cell);
            best = Math.max(best === null ? -Infinity : best, s);
          }
        }
        if (best === null) return false;
        out.heat.push(Object.assign({ score: best }, tile));
        return true;
      }, (d, t) => onProgress('coarse', d, t), signal);
      out.heatZ = zc;
      out.scanned = coarse.length * k * k;
      candidates.sort((a, b) => b.score - a.score);
      const shortlist = candidates.slice(0, REFINE);
      const refined = [];
      if (!signal.aborted) {
        await forEachTile(shortlist, z, (tile, img) => {
          ctx2d.drawImage(img, 0, 0, 256, 256);
          const s = score();
          if (s === null) return false;
          refined.push(Object.assign({}, tile, { score: s }));
          return true;
        }, (d, t) => onProgress('refine', d, t), signal);
      }
      out.matches = refined.length ? refined : shortlist;
    }
    out.matches.sort((a, b) => b.score - a.score);
    out.matches.forEach(m => {
      const c = tileToLatLng(m.x + 0.5, m.y + 0.5, z);
      m.lat = c[0];
      m.lng = c[1];
    });
    return out;
  };
})();
