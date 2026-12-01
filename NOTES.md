# NOTES — mapanalyzer

Contexte à relire en début de session. À tenir à jour.

## En bref
Page HTML unique (index.html), Leaflet 1.9.3, sans build. Interface « grand public » depuis le 2026-10-08 :
on donne un lieu et un rayon, la page interroge toutes les méthodes, regroupe ce qui désigne le même endroit
(moins de 120 m) et rend une liste de fiches notées de 1 à 10 (chances d'être encore abandonné), de la meilleure à la moins bonne.
Second mode (bouton en haut du panneau) : une image + une région pour retrouver l'emplacement d'une vue aérienne.

Fichiers :
- `ws-core.js` : outils, carte, lieux enregistrés (localStorage `wastedology.pins`), photos du carnet (IndexedDB `wastedology`), zones surveillées (`wastedology.watch`), synchro `api/sync/`.
- `ws-sources.js` : le moteur. Méthodes interrogées : vos cartes urbex importées, Cartofriches (Cerema), OSM (Overpass, une requête à la fois), BD TOPO ruines (WFS IGN), monuments historiques désaffectés / en mauvais état / menacés (Mérimée via tabular-api.data.gouv.fr, par département), Wikidata (SPARQL, états « ruine / abandonné / désaffecté », France et Pologne), voies ferrées fermées (SNCF + OSM), Sirene fermés (recherche-entreprises), Géorisques CASIAS / sites pollués, Wikimapia (si clé dans les réglages). Les sources marquées `france: true` sont sautées hors de France (« France seulement ») ; `available(ctx)` donne une autre raison de sauter une source. Regroupement, note, types de lieux, affinage des 60 meilleurs (lieu rouvert : établissement OSM actif qui contient le point ou annuaire de l'Éducation nationale « OUVERT » à 80 m ; activité à 40 m ; chantier à 60 m ; requêtes Overpass par lots de 30), commune via geo.api.gouv.fr, discrétion à la demande, isochrone ORS, relevé des zones surveillées.
- `ws-image.js` : retrouver une vue aérienne (signature couleurs / textures / végétation, orthophotos IGN WMTS ; passe rapide z-2 puis vérification des 60 meilleures cases si la région dépasse 1200 cases).
- `ws-import.js` : cartes urbex importées par l'utilisateur (KML, KMZ dézippé dans le navigateur, GPX, GeoJSON, CSV), source « Mes cartes urbex » (75 %).
- `ws-app.js` : l'interface (recherche, suggestions d'adresses via data.geopf.fr/geocodage puis api-adresse puis Nominatim, modificateurs, liste, fiche, carte, Mes lieux, carnet, tournée, exports, réglages, thème clair/sombre, lien direct `#lat,lng,rayon_km`).

Note d'un lieu : point de départ selon la méthode la plus parlante (ex. friche sans projet 80 %, ruine IGN 65 %, OSM abandonné 70 %), +10 par autre source (max +20), fraîcheur de la fiche, photos Wikimapia, activité ou chantier à côté (-25 / -20), lieu rouvert (note plafonnée à 1), corrigé par la fiabilité de la méthode dans vos sorties (à partir de 3 lieux confirmés ou écartés). Confirmé = 9,7 ; faux positif = 1. Note = pourcentage / 10.
Modificateurs (gardés dans `wastedology.mods`) : types de lieux, note minimale, bâtiments debout, recoupés, discrets, avec photo, cacher mes lieux, temps de trajet (ORS, clé du visiteur), ancienneté de fermeture Sirene, sources.
Images des fiches : vraie photo si OSM (Wikimedia Commons, lien image) ou Wikimapia en fournit, sinon vue du ciel IGN (WMS `data.geopf.fr/wms-r`, Esri hors de France) ; la fiche propose aussi la photo IGN 1950-1965.
Zones surveillées : le format change un peu (champ `v: 2`) ; une zone créée avant est relevée de nouveau sans alerte à la première vérification.
Retirés de l'interface (récupérables dans l'historique Git, commit b8d833f) : recherche de lieux par nom, placement de parcelles d'arrêtés, cases à cocher par catégorie, filtre « fiche non revue depuis N ans ».

## Déploiement
Cloudflare Pages (site statique, sans construction). Temps de trajet : chaque visiteur met sa propre clé OpenRouteService dans les réglages (conditions ORS : un compte par personne), appel direct depuis le navigateur. Polices et Leaflet servis par le site (`vendor/`).

## Branches
- `main` : version stable / déployée.
- `dev` : travail en cours. Merge `dev` → `main` quand c'est testé.

## Imagerie
- Analyse d'images (scan de zone) : orthophotos IGN via data.geopf.fr (Licence Ouverte, sans clé, WMTS non limité). France uniquement.
- Esri World Imagery : affichage seulement (leurs conditions interdisent l'extraction en masse).
- Pas de récupération automatique d'images sur les sites qui vendent des spots (conditions d'utilisation, droits sur les images) : la référence vient d'un point de la carte ou d'une image importée à la main.

## Pologne
- Marche : OSM, Wikidata, Wikimapia, voies fermées (partie OSM). Les bases françaises sont sautées.
- Images : orthophotos du Geoportal (GUGiK, WMS `mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMS/StandardResolution`, couche `Raster`, EPSG:3857), libres pour tout usage depuis 2020. Utilisées pour le fond « Photo aérienne récente », les vignettes et le mode image (CORS non vérifié).
- Registre NID des monuments (CC BY 4.0) : l'API publique n'a pas de coordonnées, on passe par Wikidata qui l'a importé.
- Adresses : Photon (suggestions) et Nominatim quand la Géoplateforme répond mal (score < 0,6).

## Sites d'urbex
Non utilisés : sites qui vendent des spots (MapUrbex, Guide Urbex, Urbex Session…), forums et blogs (droits réservés, pas d'API), Polska Niezwykła, Fotopolska. Otwarte Zabytki : licence non confirmée.

## Ne jamais commiter
Aucune clé API dans la page. La clé OpenRouteService n'est jamais dans le dépôt : elle reste côté hébergeur (variable `ORS_API_KEY`).

## Journal
- 2026-10-08 : refonte UI + méthodes OSM / Géorisques / photos 1950, retrait de l'analyse bâtiments isolés.
- 2026-10-08 : passage sur Git, audit sécurité OK, .gitignore.
- 2026-10-08 : clé OpenRouteService retirée de la page (relais nginx côté serveur). Clé conservée (dépôt et site privés) ; elle reste dans l'historique Git du dépôt.
- 2026-10-08 : méthode 4 « Lieux similaires » (ressemblance d'orthophotos IGN).
- 2026-10-08 : méthodes Cartofriches/arrêtés, voies ferrées, Wikimapia, dates Esri Wayback, statuts des lieux et export Google Maps ; « Lieux similaires » devient la méthode 7 (complément). API externes testées seulement avec des réponses simulées (réseau bloqué en dev).
- 2026-10-08 : méthode 7, retrouver une vue aérienne (collage Ctrl+V, recherche large sur la zone visible, échelle 400 m). Toujours pas de récupération automatique sur les sites qui vendent des spots.
- 2026-10-08 : probabilité « encore abandonné » et recherche de lieux par nom.
- 2026-10-08 : méthodes 8 (ruines BD TOPO) et 9 (établissements fermés Sirene), carnet de visite, score de discrétion, tournée, surveillance de zones, synchro des lieux via le serveur. API externes testées avec des réponses simulées ; synchro testée avec un vrai nginx.
- 2026-10-08 : refonte grand public : un lieu + un rayon, toutes les méthodes, liste notée sur 10 avec fiches et images, modificateurs, mode image + région, thème clair/sombre, version téléphone. API externes testées avec des réponses simulées.
- 2026-12-01 : dépôt neuf public (licence AGPL, auteur « elie.place »). Passage sur Cloudflare Pages : `Wastedology.html` devient `index.html`, synchro retirée (tout reste dans le navigateur, choix du propriétaire), temps de trajet avec la clé ORS du visiteur (attribution HeiGIT/OSM affichée), polices et Leaflet servis en local, page `mentions.html` (mentions légales et données personnelles) liée en bas du panneau ; le lien vers le code source est seulement dans les mentions (choix du propriétaire : pas affiché partout).
- 2026-12-01 : mode image : rayon jusqu'à 25 km (passe rapide sur des tuiles 4, 8 ou 16 fois plus grandes selon la taille, 80 cases revérifiées) et nouvelles photos aériennes ouvertes : Espagne (PNOA, CC-BY 4.0 scne.es), Pays-Bas (PDOK, CC BY 4.0), Autriche (basemap.at, CC BY 4.0), en plus de la France (IGN). Sources dans `WS.ORTHO_SOURCES` (ws-image.js) ; si une tuile manque ou est vide, la source suivante qui couvre le point est essayée. Pologne toujours exclue (collecte automatique interdite), Suisse non ajoutée (usage raisonnable limité par swisstopo). CORS des nouvelles sources non vérifié depuis l'environnement de Claude : à tester en ligne.
