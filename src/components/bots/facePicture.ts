const SIDE_PX = 192;

/**
 * An avatar's drawing as a PNG, for a notification. As an image an SVG has no
 * stylesheet and loads no files, so its colours and pictures are written into it.
 */
export async function facePicture(drawing: SVGSVGElement): Promise<string> {
  const { INLINE_PICTURES } = await import('./plush/inlinePictures');
  const parts = drawing.querySelectorAll('*');
  const copy = drawing.cloneNode(true) as SVGSVGElement;
  copy.querySelectorAll('*').forEach((part, index) => {
    const style = getComputedStyle(parts[index]);
    for (const { name, value } of part.attributes) {
      if (value.includes('var(')) part.setAttribute(name, style.getPropertyValue(name));
    }
    const picture = INLINE_PICTURES.get(part.getAttribute('href') ?? '');
    if (picture) part.setAttribute('href', picture);
  });
  // Only the stylesheet hides it while it says nothing.
  copy.querySelector('.bot-mouth')?.remove();

  // Ears and hats reach past the avatar's own square.
  const { x, y, width, height } = drawing.getBBox();
  const side = Math.max(width, height);
  const box = [x - (side - width) / 2, y - (side - height) / 2, side, side];
  copy.setAttribute('viewBox', box.join(' '));
  copy.setAttribute('width', String(SIDE_PX));
  copy.setAttribute('height', String(SIDE_PX));

  const image = new Image();
  const markup = new XMLSerializer().serializeToString(copy);
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = SIDE_PX;
  canvas.height = SIDE_PX;
  canvas.getContext('2d')?.drawImage(image, 0, 0);
  return canvas.toDataURL('image/png');
}
