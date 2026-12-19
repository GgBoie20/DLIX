/**
 * Resolve a static public/ asset path against Vite's configured BASE_URL
 * (e.g. '/DLIX/' on GitHub Pages) so icons and logos load on subpath hosts.
 */
export function assetUrl(path: string): string {
  if (!path) return '';
  if (/^https?:\/\//i.test(path) || path.startsWith('data:')) return path;
  const base = import.meta.env.BASE_URL || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const cleanPath = path.replace(/^\/+/, '');
  return `${normalizedBase}${cleanPath}`;
}
