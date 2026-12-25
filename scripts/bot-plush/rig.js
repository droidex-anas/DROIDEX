// The anatomy: turns a look and a pose into the numbers the shader needs.
// World units are the app's 48-unit SVG grid, centred on the body, y up, z to the viewer.
import { palette } from './colour.js';

export const CAMERA_ELEVATION = 7;
const RAD = Math.PI / 180;
const PI = Math.PI;

// r0 + a1 cos(n1 t + p1) + a2 cos(n2 t + p2), and the depth of the body.
export const SHAPES = {
  bloom: { r0: 19.2, a: [1.5, 6, 0], b: [0, 0, 0], depth: 16.6 },
  orb: { r0: 20, a: [0, 0, 0], b: [0, 0, 0], depth: 18.6 },
  clover: { r0: 18.4, a: [2.4, 4, PI], b: [0, 0, 0], depth: 15.6 },
  peak: { r0: 18.4, a: [2.2, 3, 1.5 * PI], b: [0, 0, 0], depth: 16.2 },
  cloud: { r0: 19, a: [1.7, 5, PI / 2], b: [0, 0, 0], depth: 16.4 },
  pebble: { r0: 18.6, a: [2.3, 2, -0.6], b: [0.7, 3, 0], depth: 16.4 },
};
// The pile stands proud of the skin, so the skin sits this far inside the silhouette.
const PILE = 0.5;

// Half-width, half-height, and how high the eye sits above the eye line.
const EYES = {
  bean: { x: 4.5, r: [2.1, 3.7], y: 0, lid: 0 },
  dot: { x: 4.5, r: [2.15, 2.15], y: -0.5, lid: 0 },
  round: { x: 4.5, r: [3.3, 3.35], y: 0, lid: 0 },
  sleepy: { x: 4.5, r: [2.9, 3.1], y: -0.4, lid: 0.45 },
  wide: { x: 6.5, r: [2.3, 3.4], y: 0, lid: 0 },
};
const EYE_LINE = 1;

export const HEADS = [
  null,
  'bunny-ears',
  'cat-ears',
  'beanie',
  'cap',
  'headphones',
  'antenna',
  'sprout',
  'santa-hat',
];
export const FACES = [null, 'round-glasses', 'square-glasses', 'blush'];

/** Every number a pose can carry, at rest. Angles are degrees, distances grid units. */
export const REST = {
  yaw: 0, // + turns to the viewer's right
  pitch: 0, // + looks up
  roll: 0, // + leans to the viewer's right
  x: 0,
  y: 0, // height off the ground: a hop
  gazeX: 0, // -1..1, + looks to the viewer's right
  gazeY: 0, // -1..1, + looks up
  open: 1, // 0 shut, 1 open
  openLeft: 1, // multiplies open, for a wink
  openRight: 1,
  happy: 0, // 0..1, turns shut eyes into smile arcs
  lid: 0, // 0..1, a felt lid drawn down over the bead
  squash: 0, // + squashes down and out, - stretches up
  earBack: 0, // 0..1, folds the ears back
  earSpread: 0, // degrees outward, both ears
  earBendLeft: 0, // -1..1, the tip of one ear flops outward
  earBendRight: 0,
  stalkX: 0, // -1..1, antenna or sprout bends sideways
  stalkZ: 0, // -1..1, and to the viewer
  hatLift: 0, // units off the head
  hatTilt: 0, // degrees, + to the viewer's right
  mouth: 0, // 0..1
  worry: 0, // 0..1, brows raised in the middle
};

function bodyRadius(shape, x, y) {
  const s = SHAPES[shape];
  const t = Math.atan2(-y, x);
  return (
    s.r0 - PILE + s.a[0] * Math.cos(s.a[1] * t + s.a[2]) + s.b[0] * Math.cos(s.b[1] * t + s.b[2])
  );
}

/** Lobes are full at the rim and melt into a smooth dome at the front. Mirrors bodyDistance() in the shader. */
function lobedRadius(shape, x, y) {
  const r0 = SHAPES[shape].r0 - PILE;
  const rim = Math.min(1, Math.hypot(x, y) / (0.92 * r0));
  return r0 + (bodyRadius(shape, x, y) - r0) * rim ** 1.45;
}

function surfaceZ(shape, x, y) {
  const k = Math.hypot(x, y) / lobedRadius(shape, x, y);
  const depth =
    SHAPES[shape].depth * (0.55 + (0.45 * lobedRadius(shape, x, y)) / (SHAPES[shape].r0 - PILE));
  return depth * Math.sqrt(Math.max(0, 1 - k * k));
}

function headTop(shape) {
  let top = 0;
  for (let x = -14; x <= 14; x += 0.5) {
    for (let y = top; y < 24 && Math.hypot(x, y) < lobedRadius(shape, x, y); y += 0.05) top = y;
  }
  return top;
}

/** The lowest point, and how wide the body is just above it: where it meets the floor. */
function foot(shape) {
  let y = 0;
  for (let x = -14; x <= 14; x += 0.5) {
    while (Math.hypot(x, y) < lobedRadius(shape, x, y)) y -= 0.05;
  }
  return [y - PILE, halfWidthAt(shape, y + 1.6).half];
}

const crownAt = (shape) => bodyRadius(shape, 0, 1);

function halfWidthAt(shape, y) {
  let left = 0;
  let right = 0;
  while (Math.hypot(right, y) < lobedRadius(shape, right, y)) right += 0.05;
  while (Math.hypot(left, y) < lobedRadius(shape, left, y)) left -= 0.05;
  return { half: (right - left) / 2, centre: (right + left) / 2 };
}

/** Slides a hat of this half-width down the head until the head fills it. */
function seatHat(shape, half) {
  let y = headTop(shape);
  while (y > 7 && halfWidthAt(shape, y).half < half - 0.9) y -= 0.05;
  const { centre } = halfWidthAt(shape, y);
  // On a flat-topped head the hat still settles in a little, and stays round.
  y = Math.min(y, headTop(shape) - 2.4);
  return [centre, y];
}

/**
 * The headband, as a radius for each of 17 angles from the right side over the
 * top to the left: the silhouette's hull, eased round, with room for the pile.
 */
function headband(shape) {
  const rim = Array.from({ length: 180 }, (_, i) => {
    const t = (i / 180) * 2 * PI;
    const r = bodyRadius(shape, Math.cos(t), Math.sin(t));
    return [r * Math.cos(t), r * Math.sin(t)];
  });
  const reach = (t) => Math.max(...rim.map(([x, y]) => x * Math.cos(t) + y * Math.sin(t)));
  const hull = (t) => {
    let r = Infinity;
    for (let u = t - 1.4; u <= t + 1.4; u += 0.05) r = Math.min(r, reach(u) / Math.cos(u - t));
    return r;
  };
  return Array.from({ length: 17 }, (_, i) => {
    let sum = 0;
    for (let k = -3; k <= 3; k += 1) sum += hull((i / 16) * PI + k * 0.09);
    return sum / 7 + 0.45;
  });
}

const normalize = (v) => {
  const l = Math.hypot(...v);
  return v.map((c) => c / l);
};
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** A frame on the skin at a flat (x, y) as the camera sees it: position, then right/up/out. */
function onSkin(shape, x, flatY, spin) {
  const sin = Math.sin(CAMERA_ELEVATION * RAD);
  const cos = Math.cos(CAMERA_ELEVATION * RAD);
  let y = flatY;
  // The camera looks down a little, so lift the point until it lands where the flat art has it.
  for (let i = 0; i < 6; i += 1) y = (flatY + surfaceZ(shape, x, y) * sin) / cos;
  const z = surfaceZ(shape, x, y);
  const e = 0.6;
  const dx = (surfaceZ(shape, x + e, y) - surfaceZ(shape, x - e, y)) / (2 * e);
  const dy = (surfaceZ(shape, x, y + e) - surfaceZ(shape, x, y - e)) / (2 * e);
  const out = normalize([-dx * 0.8, -dy * 0.8, 1]);
  const right = normalize(cross([-Math.sin(spin), Math.cos(spin), 0], out));
  return { at: [x, y, z], basis: [...right, ...cross(out, right), ...out] };
}

const HAT_SIZE = {
  beanie: [13.6, 10.6, 13],
  cap: [12.6, 9, 12.2],
  'santa-hat': [13.6, 10.6, 13],
};

/**
 * Where a shape wears things, as the app needs it: how far each part moves from
 * its place on the orb, in grid units with y down, and the head's own top.
 */
export function seats(shape) {
  const flat = Math.cos(CAMERA_ELEVATION * RAD);
  const move = (x, y) => [x, -y * flat].map((v) => Math.round(v * 100) / 100);
  const hat = (name) => {
    const [x, y] = seatHat(shape, HAT_SIZE[name][0]);
    const [orbX, orbY] = seatHat('orb', HAT_SIZE[name][0]);
    return move(x - orbX, y - orbY);
  };
  // Cat ears stand wide, so on a pointed head they sit lower, where it is broad enough for them.
  const shoulder = (name) => {
    const drop = [-10, 10].map((x) => {
      let y = 0;
      while (Math.hypot(x, y) < lobedRadius(name, x, y)) y += 0.05;
      return crownAt(name) - y;
    });
    return (drop[0] + drop[1]) / 2;
  };
  const slope = Math.max(0, shoulder(shape) - shoulder('orb'));
  return {
    top: Math.round((24 - crownAt(shape) - PILE) * 100) / 100,
    crown: move(0, crownAt(shape) - crownAt('orb')),
    'cat-ears': move(0, crownAt(shape) - crownAt('orb') - slope),
    beanie: hat('beanie'),
    cap: hat('cap'),
    'santa-hat': hat('santa-hat'),
    'left-cup': move(bodyRadius('orb', -1, 0) - bodyRadius(shape, -1, 0), 0),
    'right-cup': move(bodyRadius(shape, 1, 0) - bodyRadius('orb', 1, 0), 0),
  };
}

/**
 * The inside of each hat as it sits on the orb. The app hides the head there, as
 * underHat() in the shader squeezes it.
 */
export function hatInsides() {
  const inside = (name, rim) => {
    const [x, y] = seatHat('orb', HAT_SIZE[name][0]);
    const half = HAT_SIZE[name][0] - 1;
    const brim = 24 - y * Math.cos(CAMERA_ELEVATION * RAD) + rim;
    return [24 + x - half, 24 + x + half, brim].map((v) => Math.round(v * 100) / 100);
  };
  return {
    beanie: inside('beanie', 0.9),
    cap: inside('cap', -0.9),
    'santa-hat': inside('santa-hat', 0.9),
  };
}

/** pixelsPerUnit lets the face grow bolder when the whole bot is a few pixels wide. */
export function rig(look, givenPose = {}, pixelsPerUnit = 10) {
  const pose = { ...REST, ...givenPose };
  const shape = SHAPES[look.shape];
  const eye = EYES[look.eyes];
  const small = Math.min(1, Math.max(0, (1.5 - pixelsPerUnit) / 0.8));
  const bolder = 1 + (look.face?.endsWith('glasses') ? 0.2 : 0.5) * small;
  const tilt = -look.tilt * RAD;
  const spun = (x, y) => [
    x * Math.cos(tilt) - y * Math.sin(tilt),
    x * Math.sin(tilt) + y * Math.cos(tilt),
  ];
  const onFace = (x, y) => {
    const [sx, sy] = spun(x + pose.gazeX * 4.2, y + pose.gazeY * 3.4);
    return onSkin(look.shape, sx, sy, tilt);
  };
  const eyes = [-1, 1].map((side) => onFace(side * (eye.x + 0.7 * small), EYE_LINE + eye.y));
  const cheeks = [-1, 1].map((side) => onFace(side * (eye.x + 1.9), EYE_LINE - 6));
  const mouth = onFace(0, EYE_LINE - 7.5);
  const lens = Math.max(eye.x, look.face === 'square-glasses' ? 5.75 : 5.5);
  const glasses = onFace(0, EYE_LINE);
  const hatSize = HAT_SIZE[look.head] ?? HAT_SIZE.beanie;
  const colours = palette(look.hue);

  return {
    pose,
    uShapeA: [shape.r0 - PILE, ...shape.a],
    uShapeB: [...shape.b, shape.depth],
    uCrown: crownAt(look.shape),
    uFoot: foot(look.shape),
    uSides: [bodyRadius(look.shape, 1, 0), bodyRadius(look.shape, -1, 0)],
    uBand: headband(look.shape),
    uHead: HEADS.indexOf(look.head),
    uFace: FACES.indexOf(look.face),
    uEyeAt: eyes.flatMap((e) => e.at),
    uEyeBasis: eyes.flatMap((e) => e.basis),
    uEyeSize: eye.r.map((r) => r * bolder),
    uSmall: small,
    uEyeOpen: [pose.open * pose.openLeft, pose.open * pose.openRight],
    uHappy: pose.happy,
    uLid: Math.max(eye.lid, pose.lid),
    uCheekAt: cheeks.flatMap((c) => c.at),
    uCheekBasis: cheeks.flatMap((c) => c.basis),
    uMouthAt: mouth.at,
    uMouthBasis: mouth.basis,
    uMouth: pose.mouth,
    uWorry: pose.worry,
    uGlassesAt: glasses.at,
    uGlassesBasis: glasses.basis,
    uLens: lens,
    uHat: seatHat(look.shape, hatSize[0]),
    uHatSize: hatSize,
    uHatMove: [pose.hatLift, pose.hatTilt * RAD],
    uEars: [pose.earBack, pose.earSpread * RAD, pose.earBendLeft, pose.earBendRight],
    uStalk: [pose.stalkX, pose.stalkZ],
    uSquash: pose.squash,
    uTurn: [pose.yaw * RAD, pose.pitch * RAD, pose.roll * RAD],
    uMove: [pose.x, pose.y],
    uRampBody: colours.body.flat(),
    uRampDeep: colours.deep.flat(),
    uRampVisor: colours.visor.flat(),
    uRampInk: colours.ink.flat(),
    uRampLeaf: colours.leaf.flat(),
    uRampRed: colours.red.flat(),
    uRampSnow: colours.snow.flat(),
    uBlush: colours.blush,
    uBlushStrength: colours.blushStrength,
  };
}
