// Relais OpenRouteService (temps de trajet) pour Cloudflare Pages.
// La clé reste chez Cloudflare (variable secrète ORS_API_KEY), jamais dans le dépôt.
const PROFILS = new Set(['driving-car', 'cycling-regular', 'foot-walking']);

export async function onRequestPost({ params, request, env }) {
  const profil = String(params.profile || '');
  if (!PROFILS.has(profil)) return new Response('Profil inconnu', { status: 400 });
  if (!env.ORS_API_KEY) return new Response('Temps de trajet non configuré', { status: 503 });

  const corps = await request.text();
  if (corps.length > 2000) return new Response('Demande trop grande', { status: 413 });
  let demande;
  try {
    demande = JSON.parse(corps);
  } catch {
    return new Response('JSON invalide', { status: 400 });
  }
  // Un seul point, au plus 60 minutes : de quoi servir la page, pas plus.
  const ok = Array.isArray(demande.locations) && demande.locations.length === 1 &&
    Array.isArray(demande.range) && demande.range.length === 1 &&
    Number(demande.range[0]) > 0 && Number(demande.range[0]) <= 3600;
  if (!ok) return new Response('Demande refusée', { status: 400 });

  const rep = await fetch(`https://api.openrouteservice.org/v2/isochrones/${profil}`, {
    method: 'POST',
    headers: {
      'Authorization': env.ORS_API_KEY,
      'Content-Type': 'application/json',
      'Accept': 'application/geo+json, application/json'
    },
    body: JSON.stringify({ locations: demande.locations, range: demande.range, range_type: 'time' })
  });
  return new Response(rep.body, {
    status: rep.status,
    headers: { 'Content-Type': rep.headers.get('Content-Type') || 'application/json', 'Cache-Control': 'no-store' }
  });
}
