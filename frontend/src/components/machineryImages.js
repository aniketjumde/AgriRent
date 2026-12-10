// Type-level illustrative photos, not representations of individual assets.
// See /images/demo/CREDITS.txt for sources and licences.
const placeholders = {
  tractor: '/images/demo/tractor.jpg',
  harvester: '/images/demo/harvester.jpg',
  rotavator: '/images/demo/tiller.jpg',
  seeder: '/images/demo/seed-drill.jpg',
  sprayer: '/images/demo/sprayer.jpg',
  'crop protection equipment': '/images/demo/sprayer.jpg',
};
const neutral = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="480" height="320"%3E%3Crect width="100%25" height="100%25" fill="%23e2e8f0"/%3E%3Ctext x="50%25" y="50%25" text-anchor="middle" fill="%23475569" font-family="sans-serif"%3EImage unavailable%3C/text%3E%3C/svg%3E';
export const getFallbackImage = category => placeholders[String(category || '').trim().toLowerCase()] || neutral;
export const handleImageError = (event, category) => {
  const image = event.currentTarget;
  const fallback = getFallbackImage(category);
  if (image.dataset.fallbackTried) { image.onerror = null; image.src = neutral; return; }
  image.dataset.fallbackTried = 'true';
  image.src = fallback;
};
