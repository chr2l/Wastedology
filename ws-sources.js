// ---------------------------------------------------------------
// Wastedology : le moteur de recherche
// Interroge toutes les méthodes autour d'un point, regroupe ce qui
// désigne le même endroit, puis note chaque lieu de 1 à 10 selon ses
// chances d'être encore abandonné.
// ---------------------------------------------------------------
(function () {
  const { esc, getJson, distanceM, yearsSince, overpass, DAY, SOURCES_INFO } = WS;
  const CLUSTER_M = 120;

  // -------------------------------------------------------------
  // Types de lieux (pour les filtres et l'affichage)
  // -------------------------------------------------------------
  const TYPES = [
    { id: 'industrie', label: 'Usines & industrie', icon: 'factory' },
    { id: 'chateau', label: 'Châteaux & demeures', icon: 'castle' },
    { id: 'religieux', label: 'Églises & couvents', icon: 'church' },
    { id: 'sante', label: 'Hôpitaux & sanatoriums', icon: 'cross' },
    { id: 'militaire', label: 'Militaire & bunkers', icon: 'shield' },
    { id: 'rail', label: 'Gares & voies ferrées', icon: 'train' },
    { id: 'loisirs', label: 'Hôtels & loisirs', icon: 'ticket' },
    { id: 'ecole', label: 'Écoles & colonies', icon: 'school' },
    { id: 'habitat', label: 'Maisons & fermes', icon: 'home' },
    { id: 'autre', label: 'Autres bâtiments', icon: 'building' }
  ];
  const TYPE_RULES = [
    ['militaire', /bunkier|schron|fortyfik|koszar|bunker|blockhaus|\bfort\b|forteresse|caserne|militaire|military|barracks|batterie|casemate|poudri|ligne maginot/],
    ['rail', /dworzec|stacja kolejowa|\bgare\b|halte ferr|ferroviaire|railway=(station|halt)|railway:(station|halt)|abandoned:railway|disused:railway/],
    ['sante', /szpital|sanatori|prewentori|h[oô]pital|sanatorium|pr[ée]ventorium|clinique|hospice|asile|psychiatr|hospital|clinic|maison de retraite|ehpad|nursing_home|hospitali|sant[ée] humaine/],
    ['religieux', /ko[sś]ci[oó][lł]|kaplic|klasztor|cerkiew|synagog|zb[oó]r\b|[ée]glise|chapelle|abbaye|couvent|monast|prieur|s[ée]minaire|church|chapel|place_of_worship|religi|cathedral|cath[ée]drale|temple/],
    ['chateau', /zamek|zamku|pa[lł]ac|dw[oó]r\b|dworek|dworu|ch[aâ]teau|manoir|castle|manor|demeure|villa\b|palais|mansion|gentilhommi/],
    ['ecole', /szko[lł]|[ée]cole|coll[eè]ge|lyc[ée]e|school|universit|internat|pensionnat|colonie|enseignement|kindergarten/],
    ['loisirs', /\bkino\b|teatr|basen|o[sś]rodek wypoczynk|h[oô]tel|cin[ée]ma|th[ée][aâ]tre|piscine|discoth|dancing|parc d.attraction|camping|restaura|auberge|casino|hotel|cinema|theatre|swimming|nightclub|resort|thermes|stade|bowling|loisir|h[ée]bergement|amusement|sports? centre/],
    ['industrie', /fabryk|zak[lł]ad|huta\b|kopalni|cegieln|browar|gorzelni|elektrowni|magazyn|usine|industri|fabri|manufactur|fonderie|forge|filature|tannerie|scierie|papeterie|sucrerie|brasserie|distillerie|cimenterie|centrale|\bmine\b|mining|carri[eè]re|quarry|entrep[oô]t|warehouse|d[ée]p[oô]t|atelier|factory|works|silo|chaufferie|abattoir|minoterie|tuilerie|briqueterie|garage|station.service|commerce|commercial|retail|bureau|office/],
    ['habitat', /\bdomy?\b|folwark|kamienic|stodo[lł]|m[lł]yn|maison|ferme|house|farm|r[ée]sidenti|habitat|logement|immeuble|apartments|grange|barn|cabane|moulin|mill|detached|bungalow/]
  ];
  const SIRENE_TYPES = { C: 'industrie', I: 'loisirs', Q: 'sante', P: 'ecole', R: 'loisirs' };

  function classify(place) {
    const text = place.members.map(m => m.typeText || '').join(' ').toLowerCase()
      .replace(/ch[aâ]teau d.eau/g, 'reservoir');
    for (const [id, re] of TYPE_RULES) if (re.test(text)) return id;
    for (const m of place.members) {
      if (m.source === 'rail') return 'rail';
      if (m.source === 'sirene' && SIRENE_TYPES[m.info.section]) return SIRENE_TYPES[m.info.section];
      if (m.source === 'georisques') return 'industrie';
      if (m.source === 'monument' && /industriel/.test(m.info.etat || '')) return 'industrie';
    }
    return 'autre';
  }

  const TYPE_FALLBACK_NAMES = {
    industrie: 'Ancien site industriel', chateau: 'Demeure abandonnée', religieux: 'Édifice religieux',
    sante: 'Ancien établissement de santé', militaire: 'Ouvrage militaire', rail: 'Ancienne gare',
    loisirs: 'Ancien lieu de loisirs', ecole: 'Ancienne école', habitat: 'Maison abandonnée', autre: 'Bâtiment abandonné'
  };

  // -------------------------------------------------------------
  // Candidats : ce que chaque méthode a trouvé
  // -------------------------------------------------------------
  function cand(source, id, lat, lng, fields) {
    return Object.assign({
      source, sid: source + ':' + id, lat, lng,
      name: '', info: {}, facts: [], links: [], images: [], typeText: ''
    }, fields);
  }

  function geometryCenter(geom) {
    if (!geom) return null;
    if (geom.type === 'Point') return [geom.coordinates[1], geom.coordinates[0]];
    let sx = 0, sy = 0, n = 0;
    (function walk(c) {
      if (typeof c[0] === 'number') { sx += c[0]; sy += c[1]; n++; return; }
      c.forEach(walk);
    })(geom.coordinates || []);
    return n ? [sy / n, sx / n] : null;
  }

  function bboxString(b) {
    return `${b.s},${b.w},${b.n},${b.e}`;
  }

  // Photos libres signalées dans OSM (Wikimedia Commons ou lien direct)
  function osmImages(tags) {
    const out = [];
    const commons = tags.wikimedia_commons || '';
    if (/^File:/i.test(commons)) {
      out.push({ url: 'https://commons.wikimedia.org/wiki/Special:FilePath/' + encodeURIComponent(commons.slice(5)) + '?width=640',
        credit: 'Wikimedia Commons', page: 'https://commons.wikimedia.org/wiki/' + encodeURIComponent(commons) });
    }
    const image = tags.image || '';
    const m = image.match(/^(?:https?:\/\/commons\.wikimedia\.org\/wiki\/)?(File:.+)$/i);
    if (m && !out.length) {
      out.push({ url: 'https://commons.wikimedia.org/wiki/Special:FilePath/' + encodeURIComponent(decodeURIComponent(m[1].slice(5))) + '?width=640',
        credit: 'Wikimedia Commons', page: 'https://commons.wikimedia.org/wiki/' + m[1] });
    } else if (/^https:\/\/.+\.(jpe?g|png|webp)(\?.*)?$/i.test(image)) {
      out.push({ url: image, credit: 'Photo liée dans OpenStreetMap', page: image });
    }
    return out;
  }

  function osmName(tags) {
    return tags.name || tags.old_name || tags['abandoned:name'] || tags['disused:name'] || tags.alt_name || '';
  }

  function osmTypeLabel(tags) {
    const parts = [];
    for (const [k, v] of Object.entries(tags)) {
      const m = k.match(/^(abandoned|disused):(.+)$/);
      if (m && m[2] !== 'name') parts.push(`${m[2]}=${v} (${m[1] === 'abandoned' ? 'abandonné' : 'désaffecté'})`);
    }
    ['building', 'historic', 'landuse', 'railway', 'military', 'amenity', 'ruins'].forEach(k => {
      if (tags[k] && tags[k] !== 'yes') parts.push(`${k}=${tags[k]}`);
    });
    return parts.slice(0, 3).join(' · ');
  }

  function tagsText(tags) {
    return Object.entries(tags).map(([k, v]) => k + '=' + v).join(' ');
  }

  // --- Méthode : friches officielles (Cartofriches, Cerema) ---
  async function runFriches(ctx) {
    const b = ctx.bounds;
    let url = 'https://apidf-preprod.cerema.fr/cartofriches/geofriches/?in_bbox=' + [b.w, b.s, b.e, b.n].join(',');
    let features = [];
    for (let page = 0; url && page < 10; page++) {
      const data = await getJson(url, { signal: ctx.signal });
      const fc = data.features ? data : (data.results || {});
      features = features.concat(fc.features || []);
      url = data.next || null;
    }
    const out = [];
    features.forEach((f, i) => {
      const pr = f.properties || {};
      const statut = String(pr.site_statut || pr.statut || '');
      if (/reconverti/i.test(statut)) return;
      const pos = geometryCenter(f.geometry);
      if (!pos) return;
      const name = pr.site_nom && !/^friche$/i.test(pr.site_nom) ? pr.site_nom : '';
      out.push(cand('friche', pr.site_id || f.id || i, pos[0], pos[1], {
        name,
        info: { statut },
        typeText: [pr.site_type, pr.activite_libelle, pr.site_nom].join(' '),
        facts: [
          statut && `Statut : ${statut}`,
          pr.site_type && `Type : ${pr.site_type}`,
          pr.activite_libelle && `Ancienne activité : ${pr.activite_libelle}`,
          pr.unite_fonciere_surface && `Surface : ${Math.round(pr.unite_fonciere_surface).toLocaleString('fr-FR')} m²`
        ].filter(Boolean),
        links: [{ label: 'Cartofriches', url: `https://cartofriches.cerema.fr/cartofriches/?lng=${pos[1].toFixed(5)}&lat=${pos[0].toFixed(5)}&zoom=17` }]
      }));
    });
    return out;
  }

  // --- Méthode : lieux tagués abandonnés dans OpenStreetMap ---
  function osmQuery(b) {
    const bbox = `(${bboxString(b)})`;
    return `
      [out:json][timeout:90];
      (
        nwr["abandoned"="yes"]${bbox};
        nwr["disused"="yes"]${bbox};
        nwr["building"~"^(ruins|abandoned|bunker)$"]${bbox};
        nwr["ruins"="yes"]${bbox};
        nwr["historic"="ruins"]${bbox};
        nwr["landuse"="brownfield"]${bbox};
        nwr["military"="bunker"]${bbox};
        nwr["man_made"="bunker"]${bbox};
        nwr[~"^(abandoned|disused):"~"."]${bbox};
        nwr["building:condition"="ruinous"]${bbox};
      );
      out center meta;
    `;
  }

  // Écarte les voies ferrées (traitées à part), les ruines sans bâtiment si demandé
  function keepOsm(el, standingOnly) {
    const tags = el.tags || {};
    const keys = Object.keys(tags);
    if (/^(abandoned|disused)$/.test(tags.railway || '') || keys.some(k => /^(abandoned|disused):(railway|highway)$/.test(k) && el.type === 'way' && !tags.building)) return false;
    if (tags.highway || tags.power || tags.waterway || tags.barrier) return false;
    const ruinsLike = tags.building === 'ruins' || tags.ruins === 'yes' || tags.historic === 'ruins';
    if (standingOnly && ruinsLike) {
      const isBuilding = (tags.building && tags.building !== 'ruins') || tags['abandoned:building'] || tags['disused:building'];
      if (!isBuilding) return false;
    }
    return true;
  }

  function osmPos(el) {
    if (el.type === 'node') return [el.lat, el.lon];
    if (el.center) return [el.center.lat, el.center.lon];
    if (el.bounds) return [(el.bounds.minlat + el.bounds.maxlat) / 2, (el.bounds.minlon + el.bounds.maxlon) / 2];
    return null;
  }

  function osmCandidate(el) {
    const tags = el.tags || {};
    const pos = osmPos(el);
    if (!pos) return null;
    return cand('osm', el.type + el.id, pos[0], pos[1], {
      name: osmName(tags),
      info: { tags, edited: el.timestamp },
      typeText: tagsText(tags),
      facts: [
        osmTypeLabel(tags) && `Étiquettes : ${osmTypeLabel(tags)}`,
        el.timestamp && `Fiche OSM revue le ${WS.frDate(el.timestamp)}`
      ].filter(Boolean),
      links: [{ label: 'OpenStreetMap', url: `https://www.openstreetmap.org/${el.type}/${el.id}` }],
      images: osmImages(tags)
    });
  }

  async function runOsm(ctx) {
    const data = await overpass(osmQuery(ctx.bounds), ctx.signal);
    return (data.elements || []).filter(el => keepOsm(el, ctx.mods.standing)).map(osmCandidate).filter(Boolean);
  }

  // --- Méthode : voies ferrées fermées (SNCF et OSM) ---
  async function runRail(ctx) {
    const b = ctx.bounds;
    const out = [];
    let lines = null;
    try {
      const where = `NOT statut = "Exploitée" AND in_bbox(geo_shape, ${b.s}, ${b.w}, ${b.n}, ${b.e})`;
      lines = await getJson('https://data.sncf.com/api/explore/v2.1/catalog/datasets/lignes-par-statut/exports/geojson?where=' +
        encodeURIComponent(where), { signal: ctx.signal });
    } catch (err) {
      if (err.name === 'AbortError') throw err;
    }
    const data = await overpass(`
      [out:json][timeout:60];
      way["railway"~"^(abandoned|disused|razed)$"](${bboxString(b)})->.voies;
      (
        nwr(around.voies:60)["railway"~"^(station|halt)$"];
        nwr(around.voies:60)["abandoned:railway"~"^(station|halt)$"];
        nwr(around.voies:60)["disused:railway"~"^(station|halt)$"];
        way(around.voies:25)["building"];
      );
      out center meta;`, ctx.signal);
    (data.elements || []).forEach(el => {
      const pos = osmPos(el);
      if (!pos) return;
      const t = el.tags || {};
      const station = /station|halt/.test(t.railway || t['abandoned:railway'] || t['disused:railway'] || '');
      out.push(cand('rail', el.type + el.id, pos[0], pos[1], {
        name: osmName(t) || (station ? 'Ancienne gare' : ''),
        info: { station, tags: t, edited: el.timestamp },
        typeText: (station ? 'gare ' : '') + tagsText(t),
        facts: [station ? 'Gare sur une ligne fermée' : 'Bâtiment à moins de 25 m d\'une voie fermée',
          'Sur l\'image récente : jardin entretenu ou voiture = sans doute habité'],
        links: [{ label: 'OpenStreetMap', url: `https://www.openstreetmap.org/${el.type}/${el.id}` }],
        images: osmImages(t)
      }));
    });
    out.lines = lines;
    return out;
  }

  // --- Méthode : Wikimapia (clé API de l'utilisateur) ---
  function wikimapiaPhoto(ph) {
    if (!ph || typeof ph !== 'object') return null;
    const keys = ['960_url', 'big_url', '1280_url', 'full_url', 'url', '280_url', 'thumbnail_url'];
    for (const k of keys) if (typeof ph[k] === 'string' && /^https?:/.test(ph[k])) return ph[k].replace(/^http:/, 'https:');
    const any = Object.values(ph).find(v => typeof v === 'string' && /^https?:.+\.(jpe?g|png)/i.test(v));
    return any ? any.replace(/^http:/, 'https:') : null;
  }

  async function runWikimapia(ctx) {
    const key = ctx.settings.wikimapiaKey;
    const places = new Map();
    let lastError = null;
    for (const q of ['abandonné', 'abandoned', 'désaffecté', 'ruine']) {
      try {
        const data = await getJson('https://api.wikimapia.org/?' + new URLSearchParams({
          key, function: 'search', q, lat: ctx.center[0], lon: ctx.center[1],
          format: 'json', language: 'fr', count: 100, data_blocks: 'main,photos,edit'
        }), { signal: ctx.signal });
        if (data.debug && data.debug.code) throw new Error(data.debug.message || 'erreur ' + data.debug.code);
        (data.places || data.folder || []).forEach(pl => places.set(pl.id, pl));
      } catch (err) {
        if (err.name === 'AbortError') throw err;
        lastError = err;
      }
    }
    if (!places.size && lastError) throw lastError;
    const out = [];
    places.forEach(pl => {
      const loc = pl.location || {};
      const lat = parseFloat(loc.lat), lng = parseFloat(loc.lon);
      if (!isFinite(lat) || !isFinite(lng)) return;
      const photos = Array.isArray(pl.photos) ? pl.photos : null;
      const edited = pl.edit_info && pl.edit_info.date ? new Date(pl.edit_info.date * 1000).toISOString() : null;
      const url = `https://wikimapia.org/${encodeURIComponent(pl.id)}`;
      out.push(cand('wikimapia', pl.id, lat, lng, {
        name: pl.title || pl.name || '',
        info: { photos: photos ? photos.length : null, edited },
        typeText: (pl.title || '') + ' ' + (pl.description || ''),
        facts: [photos && `${photos.length} photo(s) sur Wikimapia`, edited && `Fiche modifiée le ${WS.frDate(edited)}`].filter(Boolean),
        links: [{ label: 'Wikimapia', url }],
        images: (photos || []).map(wikimapiaPhoto).filter(Boolean).slice(0, 3).map(u => ({ url: u, credit: 'Wikimapia (CC BY-SA)', page: url }))
      }));
    });
    return out;
  }

  // --- Méthode : anciens sites industriels (Géorisques) ---
  function findLatLng(obj, depth) {
    if (!obj || typeof obj !== 'object' || (depth || 0) > 3) return null;
    const ok = (lat, lng) => isFinite(lat) && isFinite(lng) &&
      lat >= -25 && lat <= 52 && lng >= -65 && lng <= 60 && !(lat === 0 && lng === 0);
    if (obj.type === 'Point' && Array.isArray(obj.coordinates)) {
      const [lng, lat] = obj.coordinates.map(Number);
      if (ok(lat, lng)) return [lat, lng];
    }
    const pairs = [['latitude', 'longitude'], ['lat', 'lon'], ['lat', 'lng'], ['y', 'x'], ['y_wgs84', 'x_wgs84']];
    for (const [a, b] of pairs) {
      if (obj[a] !== undefined && obj[b] !== undefined) {
        const lat = parseFloat(obj[a]), lng = parseFloat(obj[b]);
        if (ok(lat, lng)) return [lat, lng];
      }
    }
    for (const value of Object.values(obj)) {
      if (typeof value === 'string') {
        const m = value.match(/POINT\s*\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)/i);
        if (m && ok(parseFloat(m[2]), parseFloat(m[1]))) return [parseFloat(m[2]), parseFloat(m[1])];
      }
    }
    for (const value of Object.values(obj)) {
      if (value && typeof value === 'object') {
        const found = findLatLng(value, (depth || 0) + 1);
        if (found) return found;
      }
    }
    return null;
  }

  async function runGeorisques(ctx) {
    const radius = Math.min(10000, ctx.radius);
    const cats = [['casias', 'ssp/casias'], ['instructions', 'ssp/instructions']];
    const out = [];
    let failures = 0;
    await Promise.all(cats.map(async ([kind, path]) => {
      try {
        for (let page = 1; page <= 10; page++) {
          const json = await getJson(`https://georisques.gouv.fr/api/v1/${path}?latlon=${ctx.center[1].toFixed(5)},${ctx.center[0].toFixed(5)}` +
            `&rayon=${radius}&page=${page}&page_size=100`, { signal: ctx.signal });
          const rows = Array.isArray(json) ? json : (json.data || json.results || []);
          if (!Array.isArray(rows)) break;
          rows.forEach((rec, i) => {
            const pos = findLatLng(rec);
            if (!pos) return;
            const name = rec.nom_etablissement || rec.raison_sociale || rec.nom_site || rec.nom_usuel || rec.nom || '';
            const activity = rec.libelle_activite || rec.activite || rec.code_activite || '';
            out.push(cand('georisques', kind + (rec.identifiant_ssp || rec.identifiant || rec.id || page + '-' + i), pos[0], pos[1], {
              name,
              info: { kind },
              typeText: name + ' ' + activity,
              facts: [kind === 'casias' ? 'Recensé comme ancien site industriel ou de service (CASIAS)' : 'Site pollué suivi par l\'État',
                activity && `Activité : ${activity}`].filter(Boolean),
              links: [{ label: 'Géorisques', url: `https://www.georisques.gouv.fr/mes-risques/connaitre-les-risques-pres-de-chez-moi/rapport2?form-commune=true&codeInsee=&lon=${pos[1]}&lat=${pos[0]}` }]
            }));
          });
          const totalPages = json.total_pages || json.totalPages;
          if (!rows.length || (totalPages ? page >= totalPages : !json.next)) break;
        }
      } catch (err) {
        if (err.name === 'AbortError') throw err;
        failures++;
      }
    }));
    if (failures === cats.length) throw new Error('Géorisques indisponible');
    return out;
  }

  // --- Méthode : bâtiments en ruine de la BD TOPO (IGN) ---
  function ruineUrl(b, lonLatOrder) {
    const box = lonLatOrder ? [b.w, b.s, b.e, b.n] : [b.s, b.w, b.n, b.e];
    const filter = "etat_de_l_objet IN ('En ruine','Désaffecté') AND " +
      `BBOX(geometrie,${box.map(v => v.toFixed(6)).join(',')},'EPSG:4326')`;
    return 'https://data.geopf.fr/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature' +
      '&TYPENAMES=BDTOPO_V3:batiment&OUTPUTFORMAT=application/json&SRSNAME=EPSG:4326&COUNT=1000' +
      '&CQL_FILTER=' + encodeURIComponent(filter);
  }

  async function runRuines(ctx) {
    const b = ctx.bounds;
    const inBox = c => c[0] >= b.s - 0.05 && c[0] <= b.n + 0.05 && c[1] >= b.w - 0.05 && c[1] <= b.e + 0.05;
    let data = await getJson(ruineUrl(b, false), { signal: ctx.signal });
    if (!(data.features || []).length) data = await getJson(ruineUrl(b, true), { signal: ctx.signal });
    const out = [];
    (data.features || []).forEach(f => {
      let c = geometryCenter(f.geometry);
      if (!c) return;
      // Le serveur peut rendre (lat, lon) ou (lon, lat) : on garde l'ordre qui tombe dans la zone
      if (!inBox(c)) c = [c[1], c[0]];
      if (!inBox(c)) return;
      const p = f.properties || {};
      out.push(cand('ruine', String(f.id || p.cleabs || c.join(',')), c[0], c[1], {
        name: '',
        info: { etat: p.etat_de_l_objet, edited: p.date_modification },
        typeText: [p.usage_1, p.usage_2, p.nature].join(' '),
        facts: [
          p.etat_de_l_objet && `État selon l'IGN : ${p.etat_de_l_objet}`,
          p.usage_1 && `Usage : ${p.usage_1}`,
          p.nature && p.nature !== 'Indifférenciée' && `Nature : ${p.nature}`,
          p.hauteur && `Hauteur : ${Math.round(p.hauteur)} m`
        ].filter(Boolean)
      }));
    });
    return out;
  }

  // --- Méthode : monuments historiques désaffectés ou menacés (Mérimée, ministère de la Culture) ---
  // Licence Ouverte 2.0. L'API tabulaire de data.gouv.fr ne filtre pas par distance :
  // on interroge les départements que la zone touche, puis on garde ce qui tombe dans le cercle.
  const MH_RESOURCE = 'https://tabular-api.data.gouv.fr/api/resources/3a52af4a-f9da-4dcc-8110-b07774dfb3bc/data/';
  const MH_STATES = ['désaffect', 'mauvais', 'menac'];
  const MH_COLUMNS = ['Reference', 'Titre_editorial_de_la_notice', 'etat_de_conservation', 'coordonnees_au_format_WGS84',
    'Denomination_de_l_edifice', 'Format_abrege_du_siecle_de_construction', 'Statut_juridique_de_l_edifice',
    'Destination_actuelle_de_l_edifice', 'Commune_forme_editoriale', 'Date_de_la_derniere_mise_a_jour'];

  async function departmentsOf(ctx) {
    const b = ctx.bounds;
    const pts = [];
    for (const lat of [b.s, (b.s + b.n) / 2, b.n]) for (const lng of [b.w, (b.w + b.e) / 2, b.e]) pts.push([lat, lng]);
    const codes = new Set();
    await Promise.all(pts.map(async ([lat, lng]) => {
      try {
        const d = await getJson(`https://geo.api.gouv.fr/communes?lat=${lat.toFixed(5)}&lon=${lng.toFixed(5)}&fields=codeDepartement`, { signal: ctx.signal });
        if (d[0] && d[0].codeDepartement) codes.add(d[0].codeDepartement);
      } catch (err) {
        if (err.name === 'AbortError') throw err;
      }
    }));
    return Array.from(codes);
  }

  function monumentScore(info) {
    const etat = (info.etat || '').toLowerCase();
    if (/industriel d[ée]saffect/.test(etat)) return [65, 'Monument historique : site industriel désaffecté'];
    if (/d[ée]saffect/.test(etat)) return [60, 'Monument historique noté désaffecté'];
    if (/mauvais/.test(etat)) return [45, 'Monument historique en mauvais état'];
    return [40, 'Monument historique menacé (souvent encore occupé)'];
  }

  async function runMonuments(ctx) {
    const depts = await departmentsOf(ctx);
    if (!depts.length) throw new Error('département introuvable');
    const rows = new Map();
    let failures = 0, jobs = 0;
    await Promise.all(depts.flatMap(dep => MH_STATES.map(async term => {
      jobs++;
      try {
        let url = MH_RESOURCE + '?' + new URLSearchParams({
          Departement_format_numerique__exact: dep,
          etat_de_conservation__contains: term,
          columns: MH_COLUMNS.join(','),
          page_size: 50
        });
        for (let page = 0; url && page < 10; page++) {
          const json = await getJson(url, { signal: ctx.signal });
          (json.data || []).forEach(r => { if (r.Reference) rows.set(r.Reference, r); });
          url = json.links && json.links.next ? json.links.next.replace(/^http:/, 'https:') : null;
        }
      } catch (err) {
        if (err.name === 'AbortError') throw err;
        failures++;
      }
    })));
    if (jobs && failures === jobs) throw new Error('base Mérimée indisponible');
    const out = [];
    rows.forEach(r => {
      const m = String(r.coordonnees_au_format_WGS84 || '').match(/(-?[\d.]+)\s*,\s*(-?[\d.]+)/);
      if (!m) return;
      const lat = parseFloat(m[1]), lng = parseFloat(m[2]);
      if (!isFinite(lat) || !isFinite(lng) || distanceM(ctx.center, [lat, lng]) > ctx.radius) return;
      const etat = r.etat_de_conservation || '';
      out.push(cand('monument', r.Reference, lat, lng, {
        name: r.Titre_editorial_de_la_notice || '',
        info: { etat, edited: r.Date_de_la_derniere_mise_a_jour },
        typeText: [r.Titre_editorial_de_la_notice, r.Denomination_de_l_edifice].join(' '),
        facts: [
          `État noté par le ministère de la Culture : ${etat.replace(/;/g, ', ')}`,
          r.Format_abrege_du_siecle_de_construction && `Construit : ${r.Format_abrege_du_siecle_de_construction}`,
          r.Statut_juridique_de_l_edifice && `Propriétaire : ${r.Statut_juridique_de_l_edifice}`,
          r.Destination_actuelle_de_l_edifice && `Usage actuel noté : ${r.Destination_actuelle_de_l_edifice}`,
          'Monument protégé : on regarde, on ne touche à rien'
        ].filter(Boolean),
        links: [{ label: 'Fiche Mérimée (POP)', url: 'https://pop.culture.gouv.fr/notice/merimee/' + encodeURIComponent(r.Reference) }]
      }));
    });
    return out;
  }

  // --- Méthode : Wikidata (CC0) : lieux notés en ruine, abandonnés ou désaffectés ---
  // Couvre la France et la Pologne (le registre des monuments polonais y est importé, avec coordonnées).
  const WD_KEEP = /ruin|abandon|d[ée]saffect|disused|derelict|d[ée]labr|out of use|hors d.usage|mauvais|poor|bad condition|endangered|menac|zrujnow|ruiny|ruina|opuszcz|porzuc|nieu[zż]ytk|nieczynn|zamkni|zagro[zż]|z[lł]y stan/i;
  const WD_DROP = /d[ée]moli|destroyed|d[ée]truit|rozebr|zniszczon|restaur|rekonstru|in use|en usage|w u[zż]yciu|bon [ée]tat|good/i;

  function wdQuery(ctx) {
    const km = Math.max(0.5, Math.min(50, ctx.radius / 1000)).toFixed(2);
    return `SELECT ?item ?itemLabel ?itemDescription ?coord ?image ?stateLabel ?useLabel ?typeLabel ?modified WHERE {
  SERVICE wikibase:around { ?item wdt:P625 ?coord .
    bd:serviceParam wikibase:center "Point(${ctx.center[1].toFixed(5)} ${ctx.center[0].toFixed(5)})"^^geo:wktLiteral .
    bd:serviceParam wikibase:radius "${km}" . }
  { ?item wdt:P5816 ?state . } UNION { ?item wdt:P5817 ?use . } UNION
  { ?item wdt:P31 ?type . ?type rdfs:label ?tl . FILTER(LANG(?tl) = "en" && REGEX(?tl, "ruin|abandoned|derelict|ghost town|disused", "i")) }
  OPTIONAL { ?item wdt:P18 ?image . }
  OPTIONAL { ?item schema:dateModified ?modified . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "fr,pl,en" . }
} LIMIT 3000`;
  }

  function wdScore(info) {
    if (info.use) return [65, 'Noté abandonné ou désaffecté dans Wikidata'];
    if (info.ruin) return [50, 'Noté en ruine dans Wikidata (parfois une ruine visitée)'];
    if (info.type) return [55, 'Classé comme ruine ou lieu abandonné dans Wikidata'];
    return [40, 'Noté en mauvais état dans Wikidata'];
  }

  async function runWikidata(ctx) {
    const data = await getJson('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(wdQuery(ctx)),
      { signal: ctx.signal });
    const items = new Map();
    ((data.results || {}).bindings || []).forEach(row => {
      const v = k => row[k] ? row[k].value : '';
      const id = v('item').split('/').pop();
      const pt = v('coord').match(/Point\((-?[\d.]+) (-?[\d.]+)\)/);
      if (!id || !pt) return;
      if (!items.has(id)) {
        items.set(id, { id, lat: parseFloat(pt[2]), lng: parseFloat(pt[1]), label: v('itemLabel'), desc: v('itemDescription'),
          image: v('image'), modified: v('modified'), states: new Set(), uses: new Set(), types: new Set() });
      }
      const it = items.get(id);
      if (v('stateLabel')) it.states.add(v('stateLabel'));
      if (v('useLabel')) it.uses.add(v('useLabel'));
      if (v('typeLabel')) it.types.add(v('typeLabel'));
      if (!it.image && v('image')) it.image = v('image');
    });
    const out = [];
    items.forEach(it => {
      const states = Array.from(it.states), uses = Array.from(it.uses), types = Array.from(it.types);
      const all = states.concat(uses);
      // Un lieu démoli, restauré ou « en usage » ne nous intéresse pas
      if (all.some(x => WD_DROP.test(x) && !WD_KEEP.test(x))) return;
      const info = {
        use: uses.some(x => WD_KEEP.test(x)),
        ruin: states.some(x => /ruin|ruiny|ruina|zrujnow/i.test(x)),
        type: types.length > 0,
        edited: it.modified
      };
      if (!info.use && !info.type && !states.some(x => WD_KEEP.test(x))) return;
      // Wikidata renvoie l'identifiant Q quand l'élément n'a pas de nom
      const name = /^Q\d+$/.test(it.label) ? '' : it.label;
      const page = 'https://www.wikidata.org/wiki/' + it.id;
      const images = [];
      if (/^https?:\/\/commons\.wikimedia\.org\/wiki\/Special:FilePath\//.test(it.image)) {
        images.push({ url: it.image.replace(/^http:/, 'https:') + '?width=640', credit: 'Wikimedia Commons',
          page: 'https://commons.wikimedia.org/wiki/File:' + it.image.split('/').pop() });
      }
      out.push(cand('wikidata', it.id, it.lat, it.lng, {
        name,
        info,
        typeText: [name, it.desc, types.join(' ')].join(' '),
        facts: [
          it.desc && it.desc.charAt(0).toUpperCase() + it.desc.slice(1),
          all.length && `État noté : ${all.join(', ')}`,
          types.length && `Type : ${types.join(', ')}`
        ].filter(Boolean),
        links: [{ label: 'Wikidata', url: page }],
        images
      }));
    });
    return out;
  }

  // --- Méthode : établissements fermés (Sirene) ---
  async function fetchSirene(lat, lng, radiusKm, sections, minYears, signal) {
    const out = [];
    const seen = new Set();
    for (let page = 1; page <= 8; page++) {
      const data = await getJson('https://recherche-entreprises.api.gouv.fr/near_point' +
        `?lat=${lat.toFixed(5)}&long=${lng.toFixed(5)}&radius=${radiusKm}` +
        `&section_activite_principale=${sections.join(',')}&per_page=25&page=${page}`, { signal });
      (data.results || []).forEach(ul => {
        (ul.matching_etablissements || []).forEach(et => {
          if (et.etat_administratif !== 'F' || seen.has(et.siret)) return;
          const elat = parseFloat(et.latitude), elng = parseFloat(et.longitude);
          if (!isFinite(elat) || !isFinite(elng)) return;
          if (minYears && et.date_fermeture &&
            Date.now() - new Date(et.date_fermeture).getTime() < minYears * 365.25 * DAY) return;
          seen.add(et.siret);
          out.push({
            id: String(et.siret), pos: [elat, elng],
            name: et.nom_commercial || ul.nom_complet || '',
            section: ul.section_activite_principale || (et.activite_principale || '').slice(0, 1),
            closed: et.date_fermeture, address: et.adresse,
            naf: et.libelle_activite_principale || ul.libelle_activite_principale || et.activite_principale
          });
        });
      });
      if (!data.total_pages || page >= data.total_pages) break;
      await WS.sleep(250); // l'API accepte 7 requêtes par seconde
    }
    return out;
  }

  function sireneSections(mods) {
    const wanted = mods.types && mods.types.length ? mods.types : null;
    const all = { C: 'industrie', I: 'loisirs', Q: 'sante', P: 'ecole', R: 'loisirs' };
    const sections = Object.keys(all).filter(s => !wanted || wanted.includes(all[s]));
    return sections.length ? sections : null;
  }

  async function runSirene(ctx) {
    const sections = sireneSections(ctx.mods);
    if (!sections) return [];
    const radiusKm = Math.max(1, Math.min(50, Math.round(ctx.radius / 1000)));
    const list = await fetchSirene(ctx.center[0], ctx.center[1], radiusKm, sections, ctx.mods.closedYears, ctx.signal);
    return list.map(e => {
      const years = e.closed ? yearsSince(e.closed) : null;
      return cand('sirene', e.id, e.pos[0], e.pos[1], {
        name: e.name,
        info: { closed: e.closed, section: e.section },
        typeText: (e.naf || '') + ' ' + e.name,
        facts: [e.naf && `Activité : ${e.naf}`, e.closed && `Fermé le ${WS.frDate(e.closed)}` + (years ? ` (il y a ${Math.floor(years)} an${years >= 2 ? 's' : ''})` : ''),
          e.address && `Adresse : ${e.address}`].filter(Boolean),
        links: [{ label: 'Annuaire des entreprises', url: `https://annuaire-entreprises.data.gouv.fr/etablissement/${encodeURIComponent(e.id)}` }]
      });
    });
  }

  // --- Méthode : vos cartes urbex importées (KML, GPX…) ---
  async function runImports(ctx) {
    const out = [];
    WS.imports.forEach(map => {
      map.spots.forEach(([lat, lng, name, desc], i) => {
        if (lat < ctx.bounds.s || lat > ctx.bounds.n || lng < ctx.bounds.w || lng > ctx.bounds.e) return;
        out.push(cand('import', map.id + ':' + i, lat, lng, {
          name,
          info: { map: map.name },
          typeText: name + ' ' + desc,
          facts: [`Dans votre carte « ${map.name} »`, desc].filter(Boolean)
        }));
      });
    });
    return out;
  }

  WS.SEARCH_SOURCES = [
    { id: 'import', label: 'Mes cartes urbex', hint: 'Les cartes KML, GPX ou CSV que vous avez importées dans les réglages', run: runImports,
      available: () => WS.imports.length ? null : 'importez une carte dans les réglages' },
    { id: 'friche', label: 'Friches officielles', hint: 'Inventaire Cartofriches de l\'État (Cerema)', run: runFriches, france: true },
    { id: 'osm', label: 'OpenStreetMap', hint: 'Lieux tagués abandonnés, en ruine ou désaffectés', run: runOsm },
    { id: 'ruine', label: 'Bâtiments en ruine (IGN)', hint: 'BD TOPO : bâtiments notés en ruine ou désaffectés', run: runRuines, france: true },
    { id: 'monument', label: 'Monuments historiques', hint: 'Mérimée : monuments désaffectés, en mauvais état ou menacés', run: runMonuments, france: true },
    { id: 'wikidata', label: 'Wikidata', hint: 'Lieux notés en ruine ou abandonnés, France et Pologne, avec photos libres', run: runWikidata },
    { id: 'rail', label: 'Voies ferrées fermées', hint: 'Gares et bâtiments le long des lignes fermées', run: runRail },
    { id: 'sirene', label: 'Établissements fermés', hint: 'Usines, hôtels, cliniques fermés (Sirene)', run: runSirene, france: true },
    { id: 'georisques', label: 'Anciens sites industriels', hint: 'Géorisques : CASIAS et sites pollués', run: runGeorisques, france: true },
    { id: 'wikimapia', label: 'Wikimapia', hint: 'Lieux signalés abandonnés, avec photos (clé API)', run: runWikimapia, needsKey: true }
  ];

  // -------------------------------------------------------------
  // Regroupement : ce qui est à moins de 120 m désigne le même lieu
  // -------------------------------------------------------------
  function seedRank(c) {
    return baseScore(c.source, c.info)[0] + (c.name ? 5 : 0);
  }

  function clusterCandidates(cands) {
    const sorted = cands.slice().sort((a, b) => seedRank(b) - seedRank(a));
    const cell = 0.002;
    const grid = new Map();
    const key = (y, x) => y + ':' + x;
    sorted.forEach(c => {
      const k = key(Math.floor(c.lat / cell), Math.floor(c.lng / cell));
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(c);
    });
    const used = new Set();
    const places = [];
    sorted.forEach(seed => {
      if (used.has(seed)) return;
      used.add(seed);
      const members = [seed];
      const gy = Math.floor(seed.lat / cell), gx = Math.floor(seed.lng / cell);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          (grid.get(key(gy + dy, gx + dx)) || []).forEach(o => {
            if (!used.has(o) && distanceM([seed.lat, seed.lng], [o.lat, o.lng]) <= CLUSTER_M) {
              used.add(o);
              members.push(o);
            }
          });
        }
      }
      places.push(makePlace(members));
    });
    return places;
  }

  function bestName(members) {
    const order = ['friche', 'monument', 'wikidata', 'wikimapia', 'osm', 'rail', 'georisques', 'sirene', 'ruine'];
    const named = members.filter(m => m.name && !/^(ancienne gare|sans nom)$/i.test(m.name))
      .sort((a, b) => order.indexOf(a.source) - order.indexOf(b.source));
    if (named.length) return named[0].name;
    const station = members.find(m => m.name);
    return station ? station.name : '';
  }

  // « SCIERIE MARTIN SARL » devient « Scierie Martin »
  const SMALL_WORDS = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'et', 'en', 'sur', 'aux', 'au', 'a', 'à']);
  function prettyName(name) {
    if (!name || name !== name.toUpperCase() || !/[A-Z]{3}/.test(name)) return name;
    return name.replace(/\b(SARL|SAS|SASU|EURL|SA|SCI|SNC|SCOP|GIE)\b\.?/g, '').replace(/\s+/g, ' ').trim()
      .toLowerCase()
      .replace(/(^|[\s'’(-])([a-zà-ÿ])/g, (m, sep, ch) => sep + ch.toUpperCase())
      .replace(/\s(\S+)/g, (m, w) => SMALL_WORDS.has(w.toLowerCase()) ? ' ' + w.toLowerCase() : m)
      .replace(/\s([DL])'/g, (m, l) => ' ' + l.toLowerCase() + "'");
  }

  function makePlace(members) {
    const seed = members[0];
    const sources = new Set(members.map(m => m.source));
    const place = {
      id: seed.sid,
      lat: seed.lat,
      lng: seed.lng,
      members,
      sources,
      images: members.flatMap(m => m.images)
    };
    place.type = classify(place);
    place.realName = prettyName(bestName(members));
    place.name = place.realName || TYPE_FALLBACK_NAMES[place.type];
    return place;
  }

  // -------------------------------------------------------------
  // Note « encore abandonné » : un point de départ selon la méthode et
  // la donnée, puis des bonus et malus. Une estimation, pas une mesure.
  // -------------------------------------------------------------
  function baseScore(source, info) {
    const tags = info.tags || {};
    const keys = Object.keys(tags);
    switch (source) {
      case 'friche': {
        const st = String(info.statut || '').toLowerCase();
        if (/sans projet/.test(st)) return [80, 'Friche officielle sans projet'];
        if (/avec projet/.test(st)) return [50, 'Friche officielle, mais un projet est prévu'];
        if (/reconverti/.test(st)) return [15, 'Friche déjà reconvertie'];
        return [70, 'Friche officielle'];
      }
      case 'osm':
        if (tags.military === 'bunker' || tags.building === 'bunker' || tags.man_made === 'bunker') return [70, 'Bunker'];
        if (tags.abandoned === 'yes' || keys.some(k => /^abandoned:/.test(k))) return [70, 'Tagué abandonné dans OpenStreetMap'];
        if (tags.building === 'ruins' || tags.ruins === 'yes' || tags['building:condition'] === 'ruinous') return [60, 'Tagué en ruine dans OpenStreetMap'];
        if (tags.landuse === 'brownfield') return [60, 'Friche dans OpenStreetMap'];
        if (tags.disused === 'yes' || keys.some(k => /^disused:/.test(k))) return [50, 'Tagué désaffecté dans OpenStreetMap (souvent réutilisé)'];
        return [50, 'Tagué dans OpenStreetMap'];
      case 'rail':
        return info.station ? [50, 'Ancienne gare sur une voie fermée'] : [25, 'Bâtiment au bord d\'une voie fermée (souvent habité)'];
      case 'wikimapia':
        return [45, 'Signalé abandonné sur Wikimapia'];
      case 'georisques':
        return info.kind === 'instructions' ? [25, 'Site pollué suivi (souvent encore exploité)'] : [30, 'Ancien site industriel (souvent réaménagé)'];
      case 'ruine':
        return [65, 'Noté en ruine par l\'IGN'];
      case 'monument':
        return monumentScore(info);
      case 'wikidata':
        return wdScore(info);
      case 'sirene': {
        const closed = info.closed ? yearsSince(info.closed) : null;
        return closed !== null && closed >= 5
          ? [45, `Établissement fermé depuis ${Math.floor(closed)} ans`]
          : [30, 'Établissement fermé (le bâtiment est souvent repris)'];
      }
      case 'similaire':
        return [40, 'Ressemble à la vue aérienne donnée'];
      case 'nom':
        return [50, 'Nom trouvé sur une liste ou une carte'];
      case 'import':
        return [75, `Signalé sur votre carte urbex « ${info.map || 'importée'} »`];
      default:
        return [40, SOURCES_INFO[source] ? SOURCES_INFO[source].label : 'Lieu'];
    }
  }
  WS.baseScore = baseScore;

  // Note du lieu : reasons = [{ text, delta }], delta null pour le point de départ
  WS.scorePlace = function (place, reliability) {
    reliability = reliability || {};
    let best = null;
    place.members.forEach(m => {
      let [base, why] = baseScore(m.source, m.info);
      const rel = reliability[m.source];
      // Vos sorties corrigent la méthode quand elles sont assez nombreuses
      if (rel && rel.total >= 3) {
        const adjusted = Math.round((base + rel.pct) / 2);
        if (adjusted !== base) why += ` (corrigé d'après vos sorties : ${rel.pct} % de lieux confirmés)`;
        base = adjusted;
      }
      if (!best || base > best.base) best = { base, why, m };
    });
    let value = best.base;
    const reasons = [{ text: best.why, delta: null, base: best.base }];
    const others = place.sources.size - 1;
    if (others > 0) {
      const bonus = Math.min(20, 10 * others);
      value += bonus;
      reasons.push({ text: `Recoupé par ${others} autre${others > 1 ? 's' : ''} source${others > 1 ? 's' : ''}`, delta: bonus });
    }
    const ages = place.members
      .filter(m => m.info.edited && /^(osm|wikimapia|rail|wikidata)$/.test(m.source))
      .map(m => yearsSince(m.info.edited)).filter(a => a !== null);
    if (ages.length) {
      const age = Math.min(...ages);
      if (age < 2) { value += 5; reasons.push({ text: 'Fiche revue il y a moins de 2 ans', delta: 5 }); }
      else if (age > 8) { value -= 10; reasons.push({ text: `Fiche pas revue depuis ${Math.floor(age)} ans`, delta: -10 }); }
    }
    if (place.members.some(m => m.source === 'wikimapia' && m.info.photos > 0)) {
      value += 5;
      reasons.push({ text: 'Photos publiées sur Wikimapia', delta: 5 });
    }
    const check = place.check;
    if (check) {
      if (check.active.length) {
        value -= 25;
        reasons.push({ text: `Activité à moins de 40 m (${check.active.slice(0, 3).join(', ')})`, delta: -25 });
      }
      if (check.works) { value -= 20; reasons.push({ text: 'Chantier juste à côté', delta: -20 }); }
      if (!check.active.length && !check.works && !(check.here || []).length) {
        value += 5; reasons.push({ text: 'Aucun commerce, bureau ni chantier actif à côté', delta: 5 });
      }
      // Un établissement ouvert à cet endroit : le lieu a très probablement été repris
      if ((check.here || []).length) {
        const h = check.here[0];
        const capped = Math.min(value, 10);
        reasons.push({
          text: `De nouveau ouvert : ${h.label}${h.since ? ` (depuis ${h.since})` : ''}, selon ${h.src}`,
          delta: capped - value || null
        });
        value = capped;
      }
    }
    value = Math.max(3, Math.min(97, Math.round(value)));
    // Ce que l'utilisateur a vu sur place prime sur l'estimation
    const pin = WS.findPin(place.lat, place.lng);
    if (pin && pin.status === 'confirme') { value = 97; reasons.push({ text: 'Vous l\'avez confirmé sur place', delta: null }); }
    if (pin && pin.status === 'faux') { value = 3; reasons.push({ text: 'Vous l\'avez marqué faux positif', delta: null }); }
    place.score = { value, note: Math.max(1, Math.min(10, value / 10)), reasons, main: best.m.source };
    place.pin = pin || null;
    return place.score;
  };

  WS.noteLabel = function (note) {
    if (note >= 8) return 'Très probable';
    if (note >= 6.5) return 'Probable';
    if (note >= 4) return 'Possible';
    return 'Peu probable';
  };

  WS.noteClass = function (note) {
    if (note >= 8) return 'n-high';
    if (note >= 6.5) return 'n-good';
    if (note >= 4) return 'n-mid';
    return 'n-low';
  };

  WS.TYPES = TYPES;
  WS.typeInfo = id => TYPES.find(t => t.id === id) || TYPES[TYPES.length - 1];

  // -------------------------------------------------------------
  // Affinage : commune, activité autour, discrétion
  // -------------------------------------------------------------
  const communeCache = new Map();

  WS.communeOf = async function (lat, lng) {
    const key = lat.toFixed(3) + ',' + lng.toFixed(3);
    if (communeCache.has(key)) return communeCache.get(key);
    const job = getJson(`https://geo.api.gouv.fr/communes?lat=${lat}&lon=${lng}&fields=nom,codeDepartement`)
      .then(d => d[0] ? d[0].nom + (d[0].codeDepartement ? ` (${d[0].codeDepartement})` : '') : '')
      .catch(() => '');
    communeCache.set(key, job);
    return job;
  };

  const QUIET_AMENITIES = /^(bench|waste_basket|waste_disposal|parking|parking_space|bicycle_parking|recycling|post_box|telephone|drinking_water|shelter|hunting_stand|grave_yard|vending_machine|fountain|toilets|clock|motorcycle_parking)$/;

  const ACTIVE_KEYS = '[~"^(shop|office|craft|amenity|tourism|healthcare)$"~"."]';
  const QUIET_TOURISM = /^(hotel|guest_house|hostel|museum|camp_site|motel|chalet|apartment)$/;

  // Point dans un polygone (pair-impair) : les segments peuvent venir de plusieurs
  // morceaux d'un même contour, le nombre de croisements reste le même
  function insideSegments(pos, segments) {
    const [y, x] = pos;
    let inside = false;
    segments.forEach(([a, b]) => {
      if ((a[0] > y) !== (b[0] > y) && x < (b[1] - a[1]) * (y - a[0]) / (b[0] - a[0]) + a[1]) inside = !inside;
    });
    return inside;
  }

  function osmShape(el) {
    const line = g => (g || []).filter(Boolean).map(n => [n.lat, n.lon]);
    const pairs = pts => pts.slice(1).map((b, i) => [pts[i], b]);
    if (el.type === 'node') return { points: [[el.lat, el.lon]], segments: [], closed: false };
    if (el.type === 'way') {
      const pts = line(el.geometry);
      const closed = pts.length > 3 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1];
      return { points: pts, segments: pairs(pts), closed };
    }
    if (el.type === 'relation') {
      const segs = [];
      (el.members || []).forEach(m => { if (m.type === 'way' && m.role !== 'label') segs.push(...pairs(line(m.geometry))); });
      return { points: segs.map(s => s[0]), segments: segs, closed: segs.length > 2 };
    }
    return null;
  }

  function shapeDistance(pos, shape) {
    let best = Infinity;
    shape.points.forEach(pt => { best = Math.min(best, distanceM(pos, pt)); });
    shape.segments.forEach(([a, b]) => { best = Math.min(best, distanceM(pos, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])); });
    return best;
  }

  function openedYear(value) {
    const m = String(value || '').match(/(1[89]\d\d|20\d\d)/);
    return m ? parseInt(m[1], 10) : null;
  }

  function activeLabel(t) {
    return t.name || t.shop || t.amenity || t.healthcare || t.office || t.craft || t.tourism;
  }

  // Lieux rouverts (OSM) : un établissement actif contient le point ou se trouve dessus ;
  // commerces, services ou chantiers actifs juste à côté
  async function osmActivity(places, signal) {
    const parts = places.map((p, i) => {
      const ll = `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
      return `nwr(around:40,${ll})${ACTIVE_KEYS};` +
        `nwr(around:60,${ll})[~"^(landuse|building)$"~"^construction$"];` +
        `is_in(${ll})->.a${i};way(pivot.a${i})${ACTIVE_KEYS};rel(pivot.a${i})${ACTIVE_KEYS};`;
    }).join('\n');
    const data = await overpass(`[out:json][timeout:90];(\n${parts}\n);out tags geom;`, signal);
    const seen = new Set();
    (data.elements || []).forEach(el => {
      const key = el.type + el.id;
      if (el.type === 'area' || seen.has(key)) return;
      seen.add(key);
      const t = el.tags || {};
      if (t.abandoned === 'yes' || t.disused === 'yes' || t.ruins === 'yes') return;
      const works = t.landuse === 'construction' || t.building === 'construction';
      if (!works) {
        if (t.amenity && QUIET_AMENITIES.test(t.amenity) && !t.shop && !t.office && !t.craft && !t.healthcare) return;
        if (t.tourism && !QUIET_TOURISM.test(t.tourism) && !t.shop && !t.amenity) return;
      }
      const shape = osmShape(el);
      if (!shape || !shape.points.length) return;
      places.forEach(p => {
        // Le lieu lui-même, s'il vient d'OpenStreetMap, ne compte pas
        if (p.members.some(m => m.sid === 'osm:' + key)) return;
        const pos = [p.lat, p.lng];
        const d = shapeDistance(pos, shape);
        const within = shape.closed && insideSegments(pos, shape.segments);
        if (works) { if (within || d <= 60) p.check.works = true; return; }
        const label = activeLabel(t);
        if (within || d <= 15) {
          if (!p.check.here.some(h => h.label === label)) {
            p.check.here.push({ label, since: openedYear(t.start_date || t.opening_date), src: 'OpenStreetMap' });
          }
        } else if (d <= 40 && !p.check.active.includes(label)) {
          p.check.active.push(label);
        }
      });
    });
  }

  // Écoles, collèges et lycées ouverts (annuaire de l'Éducation nationale)
  async function educationActivity(places, signal) {
    const fr = places.filter(p => WS.inFrance(p.lat, p.lng));
    if (!fr.length) return;
    const where = fr.map(p => `within_distance(position, geom'POINT(${p.lng.toFixed(6)} ${p.lat.toFixed(6)})', 80m)`).join(' OR ');
    const data = await getJson('https://data.education.gouv.fr/api/explore/v2.1/catalog/datasets/fr-en-annuaire-education/records' +
      `?select=nom_etablissement,etat,date_ouverture,latitude,longitude&limit=100&where=${encodeURIComponent(where)}`, { signal });
    (data.results || []).forEach(r => {
      if (!/ouvert/i.test(r.etat || '')) return;
      const pos = [parseFloat(r.latitude), parseFloat(r.longitude)];
      if (!isFinite(pos[0]) || !isFinite(pos[1])) return;
      const label = r.nom_etablissement || 'Établissement scolaire';
      fr.forEach(p => {
        if (distanceM([p.lat, p.lng], pos) > 80 || p.check.here.some(h => h.label === label)) return;
        p.check.here.push({ label, since: openedYear(r.date_ouverture), src: 'Éducation nationale' });
      });
    });
  }

  // Le lieu a-t-il rouvert ? Et y a-t-il de l'activité ou un chantier à côté ?
  WS.activityCheck = async function (places, signal) {
    if (!places.length) return { reopened: 0 };
    const fresh = places.map(() => ({ here: [], active: [], works: false }));
    const work = places.map((p, i) => Object.assign({}, p, { check: fresh[i] }));
    const chunks = [];
    for (let i = 0; i < work.length; i += 30) chunks.push(work.slice(i, i + 30));
    let osmOk = false;
    for (const chunk of chunks) {
      try { await osmActivity(chunk, signal); osmOk = true; } catch (err) { if (err.name === 'AbortError') throw err; console.error('activité OSM', err); }
    }
    try { await educationActivity(work, signal); } catch (err) { if (err.name === 'AbortError') throw err; console.error('annuaire éducation', err); }
    if (!osmOk) throw new Error('OpenStreetMap ne répond pas');
    places.forEach((p, i) => {
      const c = fresh[i];
      c.active = c.active.filter(a => !c.here.some(h => h.label === a));
      p.check = c;
    });
    return { reopened: places.filter(p => p.check.here.length).length };
  };

  // Maisons, routes et caméras autour d'un lieu (OSM, 250 m)
  function nearestOnWay(pos, geometry) {
    let best = Infinity;
    for (let i = 0; i < geometry.length; i++) {
      const a = [geometry[i].lat, geometry[i].lon];
      best = Math.min(best, distanceM(pos, a));
      if (i + 1 < geometry.length) {
        const b = [geometry[i + 1].lat, geometry[i + 1].lon];
        best = Math.min(best, distanceM(pos, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]));
      }
    }
    return best;
  }

  WS.computeDiscretion = async function (lat, lng, signal) {
    const pos = [lat, lng];
    const around = `(around:250,${lat.toFixed(6)},${lng.toFixed(6)})`;
    const data = await overpass(`
      [out:json][timeout:25];
      (
        way["building"~"^(yes|house|residential|apartments|detached|semidetached_house|terrace|farm|bungalow)$"]${around};
        way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street)$"]${around};
        node["man_made"="surveillance"]${around};
      );
      out geom;`, signal);
    let house = Infinity, road = Infinity, cameras = 0, housesNear = 0;
    (data.elements || []).forEach(el => {
      const tags = el.tags || {};
      if (el.type === 'node' && tags.man_made === 'surveillance') {
        if (distanceM(pos, [el.lat, el.lon]) <= 150) cameras++;
      } else if (el.type === 'way' && el.geometry && tags.building) {
        const geom = el.geometry.filter(Boolean);
        if (!geom.length) return;
        const c = [geom.reduce((s, p) => s + p.lat, 0) / geom.length, geom.reduce((s, p) => s + p.lon, 0) / geom.length];
        const d = distanceM(pos, c);
        if (d < 40) return; // le bâtiment visé lui-même
        house = Math.min(house, d);
        if (d < 100) housesNear++;
      } else if (el.type === 'way' && el.geometry && tags.highway) {
        road = Math.min(road, nearestOnWay(pos, el.geometry.filter(Boolean)));
      }
    });
    const clamp = v => Math.max(0, Math.min(1, v));
    const score = Math.round(
      45 * clamp((house === Infinity ? 250 : house) / 200) +
      30 * clamp((road === Infinity ? 250 : road) / 150) +
      Math.max(0, 25 - 12.5 * cameras) -
      Math.min(15, Math.max(0, housesNear - 2) * 3));
    return {
      score: Math.max(0, Math.min(100, score)),
      house: house === Infinity ? null : Math.round(house),
      road: road === Infinity ? null : Math.round(road),
      cameras,
      date: new Date().toISOString()
    };
  };

  WS.discretionLabel = d => d.score >= 70 ? 'Discret' : d.score >= 40 ? 'Moyen' : 'Exposé';

  // Zone atteignable en N minutes (OpenRouteService, avec la clé du visiteur)
  WS.isochrone = async function (center, minutes, profile, signal, key) {
    const res = await fetch(`https://api.openrouteservice.org/v2/isochrones/${profile}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': key },
      body: JSON.stringify({ locations: [[center[1], center[0]]], range: [minutes * 60], range_type: 'time' }),
      signal
    });
    if (!res.ok) throw new Error('OpenRouteService a répondu ' + res.status);
    return res.json();
  };

  function inRing(pt, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  WS.inGeoJson = function (geojson, lat, lng) {
    const pt = [lng, lat];
    const polys = [];
    (geojson.features || [geojson]).forEach(f => {
      const g = f.geometry || f;
      if (g.type === 'Polygon') polys.push(g.coordinates);
      if (g.type === 'MultiPolygon') polys.push(...g.coordinates);
    });
    return polys.some(rings => inRing(pt, rings[0]) && !rings.slice(1).some(h => inRing(pt, h)));
  };

  // -------------------------------------------------------------
  // Recherche complète
  // -------------------------------------------------------------
  // hooks : onSource(id, state, info), onPlaces(places, phase)
  WS.runSearch = async function (ctx, hooks) {
    ctx.bounds = WS.circleBounds(ctx.center, ctx.radius);
    // Les bases françaises n'ont rien hors de France (Pologne comprise) : on ne les interroge pas
    const inFrance = WS.inFrance(ctx.center[0], ctx.center[1]);
    const whyNot = s => ctx.mods.sources[s.id] === false ? 'désactivée'
      : s.needsKey && !ctx.settings.wikimapiaKey ? 'clé API à ajouter dans les réglages'
      : s.france && !inFrance ? 'France seulement'
      : s.available ? s.available(ctx) : null;
    const enabled = WS.SEARCH_SOURCES.filter(s => !whyNot(s));
    WS.SEARCH_SOURCES.filter(s => !enabled.includes(s)).forEach(s => hooks.onSource(s.id, 'skipped', whyNot(s)));

    let all = [];
    const result = { places: [], railLines: null, failures: [], isochrone: null };
    const reliability = WS.sourceReliability();

    if (ctx.mods.travel && !ctx.settings.orsKey) {
      hooks.onSource('travel', 'skipped', 'clé OpenRouteService à ajouter dans les réglages');
    } else if (ctx.mods.travel) {
      hooks.onSource('travel', 'running');
      try {
        result.isochrone = await WS.isochrone(ctx.center, ctx.mods.travel, ctx.mods.travelProfile, ctx.signal, ctx.settings.orsKey);
        hooks.onSource('travel', 'done', `${ctx.mods.travel} min`);
      } catch (err) {
        if (err.name === 'AbortError') throw err;
        hooks.onSource('travel', 'error', 'calcul impossible, filtre ignoré');
      }
    }

    const publish = phase => {
      const inside = all.filter(c => distanceM(ctx.center, [c.lat, c.lng]) <= ctx.radius);
      const places = clusterCandidates(inside);
      places.forEach(p => {
        p.distance = distanceM(ctx.center, [p.lat, p.lng]);
        const old = result.byId && result.byId.get(p.id);
        if (old) {
          p.check = old.check;
          p.discretion = old.discretion;
          p.commune = old.commune;
        }
        WS.scorePlace(p, reliability);
      });
      result.places = places;
      result.byId = new Map(places.map(p => [p.id, p]));
      hooks.onPlaces(result, phase);
    };

    await Promise.all(enabled.map(async s => {
      hooks.onSource(s.id, 'running');
      try {
        const found = await s.run(ctx);
        if (s.id === 'rail') result.railLines = found.lines;
        all = all.concat(found);
        hooks.onSource(s.id, 'done', found.length);
        publish('partial');
      } catch (err) {
        if (err.name === 'AbortError') throw err;
        console.error(s.id, err);
        result.failures.push(s.id);
        hooks.onSource(s.id, 'error', 'service indisponible');
      }
    }));

    if (ctx.signal.aborted) throw new DOMException('Annulé', 'AbortError');

    // Affinage des meilleurs lieux : activité alentour, commune, discrétion
    const ranked = result.places.slice().sort((a, b) => b.score.value - a.score.value);
    const top = ranked.slice(0, 60);
    hooks.onSource('activity', 'running');
    try {
      await WS.activityCheck(top.filter(p => !p.check), ctx.signal);
      top.forEach(p => WS.scorePlace(p, reliability));
      const reopened = top.filter(p => p.check && p.check.here.length).length;
      hooks.onSource('activity', 'done', `${top.length} lieux vérifiés` + (reopened ? `, ${reopened} rouvert${reopened > 1 ? 's' : ''}` : ''));
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      hooks.onSource('activity', 'error', 'OpenStreetMap ne répond pas');
    }
    hooks.onPlaces(result, 'refined');

    await Promise.all(ranked.slice(0, 60).map(async p => {
      if (!p.commune) p.commune = await WS.communeOf(p.lat, p.lng);
    }));
    hooks.onPlaces(result, 'communes');

    if (ctx.mods.discreet) {
      hooks.onSource('discretion', 'running');
      const best = result.places.slice().sort((a, b) => b.score.value - a.score.value).slice(0, 12);
      let done = 0;
      for (const p of best) {
        if (ctx.signal.aborted) throw new DOMException('Annulé', 'AbortError');
        try {
          if (!p.discretion) p.discretion = await WS.computeDiscretion(p.lat, p.lng, ctx.signal);
        } catch (err) {
          if (err.name === 'AbortError') throw err;
        }
        hooks.onSource('discretion', 'running', `${++done} / ${best.length}`);
      }
      hooks.onSource('discretion', 'done', best.length);
    }
    hooks.onPlaces(result, 'final');
    return result;
  };

  // -------------------------------------------------------------
  // Surveillance : relevé d'une zone (OSM, IGN, Sirene)
  // Les clés gardent le format des versions précédentes (osm:way123…)
  // -------------------------------------------------------------
  WS.zoneSnapshot = async function (z) {
    const [s, w, n, e] = z.bounds;
    const bounds = { s, w, n, e };
    const center = [(s + n) / 2, (w + e) / 2];
    const radius = distanceM(center, [n, e]);
    const ctx = { center, radius, bounds, mods: { standing: true, types: [], closedYears: 0, sources: {} }, settings: {} };
    const found = {};
    const errors = [];
    const inBox = c => c.lat >= s && c.lat <= n && c.lng >= w && c.lng <= e;
    const take = list => list.forEach(c => {
      if (inBox(c)) found[c.sid] = { pos: [c.lat, c.lng], name: c.name || SOURCES_INFO[c.source].label, source: c.source };
    });
    try { take(await runOsm(ctx)); } catch (err) { errors.push('OSM'); }
    try { take(await runRuines(ctx)); } catch (err) { errors.push('IGN'); }
    try { take(await runSirene(Object.assign({}, ctx, { radius: Math.min(50000, radius) }))); } catch (err) { errors.push('Sirene'); }
    return { found, errors };
  };

  WS.checkZone = async function (z) {
    const { found, errors } = await WS.zoneSnapshot(z);
    const keys = Object.keys(found);
    const seen = new Set(z.seen || []);
    // Une source en panne ne doit pas faire croire que tout est nouveau à la prochaine vérification
    const failedPrefixes = errors.map(e => ({ OSM: 'osm:', IGN: 'ruine:', Sirene: 'sirene:' })[e]);
    // Zone créée avec l'ancienne version (autres filtres) : nouveau relevé de référence, sans alerte
    const firstRun = !z.lastCheck || z.v !== 2;
    z.v = 2;
    if (!firstRun) {
      const fresh = keys.filter(k => !seen.has(k)).map(k => Object.assign({ key: k, since: new Date().toISOString() }, found[k]));
      const known = new Set((z.fresh || []).map(f => f.key));
      z.fresh = (z.fresh || []).concat(fresh.filter(f => !known.has(f.key)));
    }
    const kept = (z.seen || []).filter(k => failedPrefixes.some(p => k.startsWith(p)));
    z.seen = Array.from(new Set(kept.concat(keys))).slice(-3000);
    z.lastCheck = new Date().toISOString();
    z.lastErrors = errors;
    return { firstRun, count: keys.length, errors };
  };

  WS._test = { classify, clusterCandidates, keepOsm, osmImages, prettyName, runWikidata, runMonuments, wdQuery };
})();
