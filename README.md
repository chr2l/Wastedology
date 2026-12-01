# Wastedology

Donnez un lieu et un rayon : Wastedology croise les données publiques et classe les lieux abandonnés du plus au moins probable.

Site statique (aucune étape de construction), servi par Cloudflare Pages. Le seul code côté serveur est le relais des temps de trajet : `functions/api/isochrones/[profile].js` (clé OpenRouteService dans la variable secrète `ORS_API_KEY` du projet Pages).

Contact : contact@elie.place

## Licence

Copyright (C) 2026 elie.place

Ce programme est un logiciel libre, publié sous licence GNU Affero General Public License version 3 (voir `LICENSE`).
Leaflet (BSD-2-Clause), Inter et Space Grotesk (SIL Open Font License 1.1) gardent leur propre licence, dans `vendor/`.
