/** Whether a canvas colour, `#rrggbb` as every theme stores it, is a light or a dark one. */
export function appColorScheme(color: string): 'light' | 'dark' {
  const rgb = Number.parseInt(color.slice(1), 16);
  const luma = (rgb >> 16) * 0.299 + ((rgb >> 8) & 255) * 0.587 + (rgb & 255) * 0.114;
  return luma < 128 ? 'dark' : 'light';
}
