// Every material is a three-stop ramp in OKLab: shade, base, light. Light only
// ever moves along the ramp, so the dark side is a deeper version of the hue
// and never grey.

/** The --bot-* hues of src/index.css. */
export const HUES = {
  orange: '#ff8a4f',
  teal: '#57c2a6',
  blue: '#7397ff',
  violet: '#a98bff',
  rose: '#f583a4',
  amber: '#f2b544',
};

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

function oklch(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => toLinear(parseInt(hex.slice(i, i + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    C: Math.hypot(A, B),
    h: Math.atan2(B, A),
  };
}

const lab = ({ L, C, h }) => [L, C * Math.cos(h), C * Math.sin(h)];
const RAD = Math.PI / 180;

// How far each hue turns as it darkens (degrees), toward its richer neighbour:
// amber toward orange instead of olive, orange toward red instead of brown.
const SHADE_TURN = { orange: -9, teal: 8, blue: 3, violet: 2, rose: -4, amber: -20 };

// Pink over green or blue passes through grey, so cooler felt takes more of it.
const BLUSH_STRENGTH = { orange: 0.6, teal: 0.8, blue: 0.72, violet: 0.66, rose: 0.6, amber: 0.62 };

function ramp(base, turn, { shade, light }) {
  return [
    lab({ L: base.L * shade, C: base.C * 1.04, h: base.h + turn * RAD }),
    lab(base),
    lab({ L: Math.min(0.965, base.L + light), C: base.C * 0.93, h: base.h - turn * 0.25 * RAD }),
  ];
}

export function palette(hue) {
  const body = oklch(HUES[hue]);
  const turn = SHADE_TURN[hue];
  const deep = { L: body.L * 0.75, C: body.C * 0.98, h: body.h + turn * 0.8 * RAD };
  const visor = { L: body.L * 0.64, C: body.C * 0.94, h: body.h + turn * RAD };
  const blush = { L: Math.min(0.72, body.L * 0.95), C: 0.185, h: 14 * RAD };
  return {
    body: ramp(body, turn, { shade: 0.64, light: 0.088 }),
    deep: ramp(deep, turn * 0.5, { shade: 0.62, light: 0.1 }),
    visor: ramp(visor, turn * 0.4, { shade: 0.6, light: 0.12 }),
    // Olive, not mint, so it grows out of any of the six.
    leaf: ramp({ L: 0.66, C: 0.118, h: 122 * RAD }, 6, { shade: 0.6, light: 0.13 }),
    red: ramp({ L: 0.55, C: 0.2, h: 26 * RAD }, -4, { shade: 0.58, light: 0.09 }),
    snow: ramp({ L: 0.93, C: 0.012, h: 80 * RAD }, 0, { shade: 0.72, light: 0.05 }),
    ink: [
      [0.15, 0.004, 0.006],
      [0.31, 0.005, 0.009],
      [0.62, 0.006, 0.012],
    ],
    blush: lab(blush),
    blushStrength: BLUSH_STRENGTH[hue],
  };
}
