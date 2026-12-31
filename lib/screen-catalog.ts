import { z } from 'zod';

/** The most ids a screen or hotspot catalog holds; the tracker sends at most this many. */
export const MAX_CATALOG_IDS = 100;
const catalogIds = z.array(z.string().min(1).max(80).regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/)).max(MAX_CATALOG_IDS);

export const screenCatalogSchema = z.object({
  type: z.literal('screen_catalog'),
  screens: catalogIds,
  hotspots: catalogIds.optional(),
}).strict();

export function mergeScreens(catalog: string[], observed: string[]) {
  return [...new Set([...catalog, ...observed])].sort();
}

export function screenName(id: string) {
  const name = id.replace(/[-_]+/g, ' ');
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function suggestedScreen(screens: string[], title: string, instructions: string) {
  const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const text = ` ${normalize(`${title} ${instructions}`)} `;
  const matches = screens.filter(screen => {
    const name = normalize(screen);
    return name.length >= 4 && text.includes(` ${name} `);
  });
  return matches.length === 1 ? matches[0] : null;
}
