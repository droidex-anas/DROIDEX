/* global $, ObjC */
// Run by `osascript`, because AppKit draws Xcode's PDF artwork sharp at any size.
ObjC.import('AppKit');

const SCALE = 2;
// How far, in points, the whole drawing may be from this device's size.
const CLOSE = 4;

function picture(width, height, paint) {
  const bitmap =
    $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
      null,
      width * SCALE,
      height * SCALE,
      8,
      4,
      true,
      false,
      $.NSCalibratedRGBColorSpace,
      0,
      0,
    );
  bitmap.size = $.NSMakeSize(width, height);
  $.NSGraphicsContext.setCurrentContext(
    $.NSGraphicsContext.graphicsContextWithBitmapImageRep(bitmap),
  );
  paint();
  const png = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $());
  return `data:image/png;base64,${png.base64EncodedStringWithOptions(0).js}`;
}

/** Draws a device from its `.devicechrome`, and says where its screen goes. */
// eslint-disable-next-line no-unused-vars -- osascript calls it.
function run([folder, screenWidth, screenHeight, shape]) {
  const { images, inputs = [] } = JSON.parse(
    $.NSString.stringWithContentsOfFileEncodingError(`${folder}/chrome.json`, 4, null).js,
  );
  const { sizing, devicePadding: margin } = images;
  const glass = { width: Number(screenWidth), height: Number(screenHeight) };
  const piece = (name) => {
    const image = $.NSImage.alloc.initWithContentsOfFile(`${folder}/${name}.pdf`);
    return { image, width: image.size.width, height: image.size.height };
  };
  const fitted = {
    width: sizing.leftWidth + glass.width + sizing.rightWidth,
    height: sizing.topHeight + glass.height + sizing.bottomHeight,
  };
  // Devices of several sizes share one drawing, and its pieces make up the other
  // sizes. A device that has it to itself may come with placeholders for pieces.
  const whole = images.composite && piece(images.composite);
  const isWhole =
    whole &&
    Math.abs(whole.width - fitted.width) <= CLOSE &&
    Math.abs(whole.height - fitted.height) <= CLOSE;
  const body = isWhole ? whole : fitted;
  const width = margin.left + body.width + margin.right;
  const height = margin.top + body.height + margin.bottom;

  // Placed from the body's top left corner, as the artwork is. AppKit counts from the bottom.
  const draw = (part, x, y, w = part.width, h = part.height) => {
    const fromBottom = height - margin.top - y - h;
    part.image.drawInRect($.NSMakeRect(margin.left + x, fromBottom, w, h));
  };
  // At rest a button stands as far inside its normal place as it comes out under the pointer.
  const drawButton = ({ image, anchor, align, offsets: { normal, rollover } }) => {
    const button = piece(image);
    const { width: w, height: h } = button;
    const x = 2 * normal.x - rollover.x;
    const y = 2 * normal.y - rollover.y;
    const along = { leading: x, center: (body.width - w) / 2 + x, trailing: body.width + x - w };
    const [left, top] = {
      left: [x - w, y],
      right: [body.width + x, y],
      top: [along[align], y - h],
      bottom: [along[align], body.height + y],
    }[anchor];
    draw(button, left, top);
  };

  const drawPieces = () => {
    const [topLeft, top, topRight, right] = ['topLeft', 'top', 'topRight', 'right'].map((name) =>
      piece(images[name]),
    );
    const [bottomRight, bottom, bottomLeft, left] = [
      'bottomRight',
      'bottom',
      'bottomLeft',
      'left',
    ].map((name) => piece(images[name]));
    const across = body.width - topLeft.width - topRight.width;
    const down = body.height - topLeft.height - bottomLeft.height;
    draw(topLeft, 0, 0);
    draw(topRight, body.width - topRight.width, 0);
    draw(bottomLeft, 0, body.height - bottomLeft.height);
    draw(bottomRight, body.width - bottomRight.width, body.height - bottomRight.height);
    draw(top, topLeft.width, 0, across);
    draw(bottom, bottomLeft.width, body.height - bottom.height, across);
    draw(left, 0, topLeft.height, undefined, down);
    draw(right, body.width - right.width, topRight.height, undefined, down);
  };

  const image = picture(width, height, () => {
    inputs.filter(({ onTop }) => !onTop).forEach(drawButton);
    if (isWhole) draw(whole, 0, 0);
    else drawPieces();
    inputs.filter(({ onTop }) => onTop).forEach(drawButton);
  });
  const mask =
    shape &&
    picture(glass.width, glass.height, () => {
      $.NSImage.alloc
        .initWithContentsOfFile(shape)
        .drawInRect($.NSMakeRect(0, 0, glass.width, glass.height));
    });
  return JSON.stringify({
    image,
    width,
    height,
    screen: {
      x: margin.left + sizing.leftWidth + (body.width - fitted.width) / 2,
      y: margin.top + sizing.topHeight + (body.height - fitted.height) / 2,
      ...glass,
      ...(mask ? { mask } : {}),
    },
  });
}
