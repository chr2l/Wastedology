# Consignes pour Claude — mapanalyzer (Wastedology)

- Français simple, phrases courtes : l'utilisateur ne code pas. Détail (sources, notation, réglages) : NOTES.md ; y ajouter une ligne au Journal en fin de tâche.
- Page unique sans build : `index.html` + `ws-core.js` (outils, carte, stockage), `ws-sources.js` (moteur et sources), `ws-app.js` (interface), `ws-image.js` (mode image), `ws-import.js`. Leaflet 1.9.3.
- Fichiers gros (ws-app ≈ 1850 lignes, index.html ≈ 1600, ws-sources ≈ 1200) : Grep le symbole puis Read avec offset/limit, jamais en entier.
- Clé ORS : variable secrète `ORS_API_KEY` de Cloudflare Pages, lue par `functions/api/isochrones/[profile].js` ; jamais dans ce dépôt. Pas de synchro : tout reste dans le navigateur.
- Une requête Overpass à la fois (limites de l'API). Sources marquées `france: true` sautées hors de France.
- Branches : `main` = version en ligne, `dev` = modifications en cours (fusion dev → main par le propriétaire). Dépôt public : aucun nom, pseudo ni donnée perso, auteur des commits « elie.place ».

- rtk actif (hook) : sortie Bash compressée auto. Sortie brute : `rtk bypass <cmd>`. Read/Grep/Glob non concernés.
