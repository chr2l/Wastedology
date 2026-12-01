// ---------------------------------------------------------------
// Wastedology : retrouver l'emplacement d'une vue aérienne
// Compare l'image donnée aux orthophotos IGN (Licence Ouverte) d'une
// région : passe rapide sur des tuiles 4 fois plus grandes, puis
// vérification des meilleures cases à pleine résolution.
// ---------------------------------------------------------------
(function () {
  const CONCURRENCY = 6;
  const MAX_FULL = 1200;
  const MAX_COARSE = 2500;
  const REFINE = 60;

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

  // Orthophotos IGN en France, Geoportal (GUGiK, libre pour tout usage) en Pologne
  WS.orthoTileUrl = (z, x, y) => {
    const [sw, ne] = WS.tileBounds(x, y, z);
    if (WS.inPoland((sw[0] + ne[0]) / 2, (sw[1] + ne[1]) / 2)) {
      const size = 40075016.686 / Math.pow(2, z), o = 20037508.343;
      const bbox = [x * size - o, o - (y + 1) * size, (x + 1) * size - o, o - y * size].map(v => v.toFixed(2)).join(',');
      return WS.PL_ORTHO_WMS + '?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=Raster&STYLES=' +
        `&CRS=EPSG:3857&BBOX=${bbox}&WIDTH=256&HEIGHT=256&FORMAT=image/jpeg`;
    }
    return 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0' +
      '&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&TILEMATRIXSET=PM&FORMAT=image/jpeg' +
      `&TILEMATRIX=${z}&TILEROW=${y}&TILECOL=${x}`;
  };

  function loadOrthoTile(z, x, y) {
    return new Promise(resolve => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = WS.orthoTileUrl(z, x, y);
    });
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
        const img = await loadOrthoTile(z, tile.x, tile.y);
        try {
          if (!img || !onImage(tile, img)) unusable++;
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
      const zc = z - 2;
      const coarse = tilesInCircle(center, radius, zc);
      if (coarse.length > MAX_COARSE) throw new Error('Région trop grande pour cette échelle : réduisez le rayon ou choisissez une image plus large.');
      const candidates = [];
      await forEachTile(coarse, zc, (tile, img) => {
        let best = null;
        for (let bx = 0; bx < 4; bx++) {
          for (let by = 0; by < 4; by++) {
            ctx2d.drawImage(img, bx * 64, by * 64, 64, 64, 0, 0, 256, 256);
            const s = score();
            if (s === null) continue;
            const cell = { x: tile.x * 4 + bx, y: tile.y * 4 + by, score: s };
            if (WS.distanceM(center, tileToLatLng(cell.x + 0.5, cell.y + 0.5, z)) <= radius) candidates.push(cell);
            best = Math.max(best === null ? -Infinity : best, s);
          }
        }
        if (best === null) return false;
        out.heat.push(Object.assign({ score: best }, tile));
        return true;
      }, (d, t) => onProgress('coarse', d, t), signal);
      out.heatZ = zc;
      out.scanned = coarse.length * 16;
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
