// The small pictures as data, for a drawing that has to carry them with it.
// Only that loads this file: everything on screen shows them from their own.

const urls = import.meta.glob<string>('./small/*.webp', {
  query: '?url&no-inline',
  import: 'default',
  eager: true,
});
const data = import.meta.glob<string>('./small/*.webp', {
  query: '?inline',
  import: 'default',
  eager: true,
});

export const INLINE_PICTURES = new Map(Object.keys(urls).map((file) => [urls[file], data[file]]));
