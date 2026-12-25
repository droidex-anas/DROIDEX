export const VERTEX = `#version 300 es
void main() {
  vec2 corner = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

export const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler3D;

uniform sampler3D uNoise;
uniform vec2 uResolution;
uniform vec3 uFrame;      // centre x, centre y, units per pixel
uniform vec2 uJitter;
uniform float uSample;
uniform float uPile;      // pile length, 1 = as designed
uniform float uElevation;

uniform vec4 uShapeA, uShapeB;
uniform float uCrown;
uniform vec2 uFoot;       // height of the lowest point, half-width just above it
uniform vec2 uSides;
uniform float uBand[17];   // the headband's radius, from the right side over the top to the left
uniform int uHead, uFace;
uniform vec3 uEyeAt[2];
uniform mat3 uEyeBasis[2];
uniform vec2 uEyeSize, uEyeOpen;
uniform float uHappy, uLid;
uniform float uSmall;     // 1 at avatar sizes: bolder eyes, quieter highlights
uniform vec3 uCheekAt[2];
uniform mat3 uCheekBasis[2];
uniform vec3 uMouthAt;
uniform mat3 uMouthBasis;
uniform float uMouth;
uniform float uWorry;     // felt brows, raised in the middle
uniform vec3 uGlassesAt;
uniform mat3 uGlassesBasis;
uniform float uLens;
uniform vec2 uHat;        // centre x, seat height
uniform vec3 uHatSize;
uniform vec2 uHatMove;
uniform vec4 uEars;       // back, spread, left bend, right bend
uniform vec2 uStalk;
uniform float uSquash;
uniform vec3 uTurn;
uniform vec2 uMove;
uniform vec3 uRampBody[3], uRampDeep[3], uRampVisor[3], uRampInk[3], uRampLeaf[3], uRampRed[3], uRampSnow[3];
uniform vec3 uBlush;
uniform float uBlushStrength;
uniform int uPart;        // which part to draw, see PARTS in render.js

out vec4 outColour;

const int BUNNY = 1, CAT = 2, BEANIE = 3, CAP = 4, HEADPHONES = 5, ANTENNA = 6, SPROUT = 7, SANTA_HAT = 8;
const int ROUND_GLASSES = 1, SQUARE_GLASSES = 2, BLUSH = 3;

const int WHOLE = 0, BARE = 1, WORN = 2, BAND = 3, LEFT_CUP = 4, RIGHT_CUP = 5;

const int BODY = 0, DEEP = 1, INK = 2, VISOR = 3, BRIM = 4, LEAF = 5, RED = 6, SNOW = 7, BEAD = 8; // BEAD + 1 is the right eye

const float LENS = 260.0;                       // camera distance: a long lens
const vec3 KEY = vec3(-0.500, 0.680, 0.536);

// ---------- small tools

mat2 turn(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
float sat(float x) { return clamp(x, 0.0, 1.0); }

vec4 noise(vec3 p) { return texture(uNoise, p / 64.0); }

float hash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}

float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * k * 0.25;
}
float smax(float a, float b, float k) { return -smin(-a, -b, k); }

float ellipsoid(vec3 p, vec3 r) {
  float k0 = length(p / r), k1 = length(p / (r * r));
  return k0 * (k0 - 1.0) / max(k1, 1e-4);
}
float capsule(vec3 p, vec3 a, vec3 b, float r) {
  vec3 pa = p - a, ba = b - a;
  return length(pa - ba * sat(dot(pa, ba) / dot(ba, ba))) - r;
}
float roundCone(vec3 p, float r1, float r2, float h) {
  float b = (r1 - r2) / h, a = sqrt(1.0 - b * b);
  vec2 q = vec2(length(p.xz), p.y);
  float k = dot(q, vec2(-b, a));
  if (k < 0.0) return length(q) - r1;
  if (k > a * h) return length(q - vec2(0.0, h)) - r2;
  return dot(q, vec2(a, b)) - r1;
}
// A capsule that thins from one end to the other.
float taper(vec3 p, vec3 a, vec3 b, float ra, float rb) {
  vec3 pa = p - a, ba = b - a;
  float h = sat(dot(pa, ba) / dot(ba, ba));
  return length(pa - ba * h) - mix(ra, rb, h);
}
float roundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

// ---------- the character

struct Part {
  float d;     // distance to the skin
  float pile;  // length of the felt standing on it, 0 for hard parts
  int mat;
  vec3 at;     // the point in the part's own space, so the felt moves with it
  float inner; // 0..1, the deeper felt lining an ear
};

void add(inout Part best, float d, float pile, int mat, vec3 at) {
  if (d - pile < best.d - best.pile) best = Part(d, pile, mat, at, 0.0);
}

vec3 turnToBody(vec3 p) {
  p.xy = turn(uTurn.z) * p.xy;
  p.yz = turn(uTurn.y) * p.yz;
  p.xz = turn(uTurn.x) * p.xz;
  return p;
}

vec3 toBody(vec3 p) {
  p.xy -= uMove;
  float tall = 1.0 - uSquash;
  p.y = (p.y - uFoot.x) / tall + uFoot.x;
  // Weight goes to the bottom when it lands.
  p.xz /= 1.0 + uSquash * (0.55 - 0.018 * p.y);
  return turnToBody(p);
}

float bodyDistance(vec3 p) {
  float rho = length(p.xy);
  float t = atan(-p.y, p.x);
  float rim = min(1.0, rho / (0.92 * uShapeA.x));
  float lobes = uShapeA.y * cos(uShapeA.z * t + uShapeA.w) + uShapeB.x * cos(uShapeB.y * t + uShapeB.z);
  float r = uShapeA.x + lobes * pow(rim, 1.45);
  float d = ellipsoid(vec3(rho, 0.0, p.z), vec3(r, 1.0, uShapeB.w * (0.55 + 0.45 * r / uShapeA.x)));
  // Hand-stuffed: never a perfect solid of revolution.
  return d + 0.55 * (noise(p * 0.11 + 7.0).g - 0.5);
}

// How far a point is across an eye, 1 at its edge.
vec3 eyeSpace(int i, vec3 p) { return (p - uEyeAt[i]) * uEyeBasis[i]; }

vec3 eyeRadii(int i) {
  float open = uEyeOpen[i];
  float shut = 1.0 - open;
  return vec3(mix(3.3, uEyeSize.x, open), mix(0.82, uEyeSize.y, open), mix(0.9, 0.55 + 0.62 * uEyeSize.x, open));
}
// Shut eyes are a stitched arc: a U asleep, turned over when happy.
vec3 eyeBend(int i, vec3 q) {
  float shut = 1.0 - uEyeOpen[i];
  float curve = mix(-0.15, 0.25, uHappy) * shut * shut;
  float x = min(abs(q.x), 3.2);
  q.y += curve * (x * x - 4.0);
  return q;
}
// Distance to an eye's outline, along the skin.
float eyeEdge(int i, vec3 e) { return ellipsoid(vec3(e.xy, 0.0), vec3(eyeRadii(i).xy, 1.0)); }

float bead(int i, vec3 e, vec3 r) {
  e.z -= mix(0.45, 0.65, uEyeOpen[i]) - r.z;
  float ball = ellipsoid(e, r) * 0.9;
  float stitch = capsule(e, vec3(-2.4, 0.0, 0.0), vec3(2.4, 0.0, 0.0), r.z);
  return mix(stitch, ball, smoothstep(0.0, 0.45, uEyeOpen[i]));
}

// Curls everything above a height round a circle, so a flopped ear keeps its width.
vec2 curl(vec2 p, float from, float reach, float angle) {
  if (abs(angle) < 0.02) return p;
  float side = sign(angle), radius = reach / abs(angle);
  p.x *= side;
  p.y -= from;
  vec2 c = vec2(radius - p.x, p.y);
  float a = atan(c.y, c.x);
  if (c.y > 0.0 || c.x < 0.0) {
    if (a < 0.0) a += 6.2831853;
    if (a < abs(angle)) p = vec2(radius - length(c), a * radius);
    else {
      c = turn(-abs(angle)) * c;
      p = vec2(radius - c.x, reach + c.y);
    }
  }
  p.y += from;
  p.x *= side;
  return p;
}

// Into an ear's own space: out along x, up its length, front on z.
vec3 earSpace(vec3 q, float side, float lean, float bend, float height) {
  float back = uEars.x;
  q.x *= side;
  q.xy = turn(lean + uEars.y + 0.85 * back) * q.xy;
  q.yz = turn(0.55 * back) * q.yz;
  float s = max(q.y, 0.0);
  q.z += (0.010 + 0.012 * back) * s * s;
  q.xy = curl(q.xy, height * 0.34, height * 0.46, bend * 1.75);
  return q;
}

// Ears are sewn on: one skin with the body, eased at the seam.
void sew(inout Part best, float ear, float inner, float ease, vec3 at) {
  float lining = smoothstep(0.7, 0.1, inner);
  float d = smin(best.d, ear, ease);
  // The two piles meet halfway at the seam, so it never shows as a step.
  float pile = mix(0.62, 0.35, lining) * uPile;
  float near = 0.5 * smoothstep(ease, 0.0, abs(best.d - ear));
  if (ear < best.d) best = Part(d, mix(pile, best.pile, near), BODY, at, lining);
  else { best.d = d; best.pile = mix(best.pile, pile, near); }
}

void bunnyEar(inout Part best, vec3 p, float side) {
  float left = step(side, 0.0);
  vec3 q = earSpace(p - vec3(side * 5.6, uCrown - 4.4, -1.5), side, mix(0.15, 0.25, left), mix(uEars.w, uEars.z, left), 18.0);
  q.x /= 0.84 + 0.02 * clamp(q.y, 0.0, 18.0);
  float ear = ellipsoid(q - vec3(0.0, 9.2, 0.0), vec3(4.3, 10.2, 3.1));
  vec3 scoop = q - vec3(0.0, 9.6, 3.6);
  float inner = ellipsoid(scoop, vec3(2.5, 7.4, 2.6));
  float d = smax(ear, -inner, 0.9) * 0.85;
  sew(best, d, q.z > 0.0 ? inner : 9.0, 1.8, q + side * 31.0);
}

void catEar(inout Part best, vec3 p, float side) {
  float left = step(side, 0.0);
  vec3 q = earSpace(p - vec3(side * 7.4, uCrown - 2.8, -0.5), side, mix(0.22, 0.28, left), mix(uEars.w, uEars.z, left), 13.0);
  vec3 e = q;
  e.z /= 0.62;
  float ear = roundCone(e, 5.7, 1.25, 11.6) * 0.72;
  vec3 h = q - vec3(-0.2, 1.4, 3.1);
  h.z /= 0.6;
  float inner = roundCone(h, 3.9, 0.5, 8.6) * 0.72;
  float d = smax(ear, -inner, 0.8) * 0.85;
  sew(best, d, q.z > 0.0 ? inner : 9.0, 2.2, q + side * 31.0);
}

vec3 hatSpace(vec3 p, float back, float roll) {
  p -= vec3(uHat.x, uHat.y + uHatMove.x, 0.0);
  p.xy = turn(uHatMove.y + roll) * p.xy;
  p.yz = turn(back) * p.yz;
  return p;
}

// A hat squeezes the lobes it sits on; they spring back as it lifts away.
float underHat(float d, vec3 p) {
  vec3 q = p - vec3(uHat.x, uHat.y, 0.0);
  float spare = min(q.y + 1.3, ellipsoid(q, uHatSize - 1.2));
  return smax(d, spare - uHatMove.x * 1.5, 1.6);
}

// A hollow dome, so a hat that hops off shows its inside.
float dome(vec3 q, vec3 r, float wall) {
  float outer = ellipsoid(q, r);
  float hollow = ellipsoid(q, r - wall);
  return smax(max(outer, -q.y - 0.4), -hollow, 0.5);
}

void beanie(inout Part best, vec3 p) {
  vec3 q = hatSpace(p, 0.10, -0.06);
  vec3 r = uHatSize;
  float top = r.y;
  vec3 s = q;
  float slouch = smoothstep(0.0, top, q.y);
  s.x -= 1.5 * slouch * slouch;
  float a = atan(q.x, q.z);
  float knit = 0.5 + 0.5 * cos(a * 30.0);
  add(best, dome(s, r, 1.3) - 0.10 * knit * smoothstep(top, top * 0.5, q.y), 0.28 * uPile, DEEP, s + 61.0);
  float ring = (length(q.xz / r.xz) - 1.0) * min(r.x, r.z);
  float brim = roundBox(vec2(ring - 0.1, q.y - 0.4), vec2(0.95, 2.5), 0.95) - 0.20 * knit;
  add(best, brim * 0.8, 0.16 * uPile, BRIM, q + 61.0);
  add(best, length(s - vec3(1.4, top + 1.5, 0.0)) - 2.7, 1.0 * uPile, DEEP, s + 17.0);
}

void cap(inout Part best, vec3 p) {
  vec3 q = hatSpace(p, 0.06, 0.05);
  vec3 r = uHatSize;
  float a = atan(q.x, q.z) + 0.3;
  float seam = abs(fract(a * 3.0 / 3.14159265) - 0.5);
  float groove = 0.16 * smoothstep(0.045, 0.0, seam) * smoothstep(0.0, 1.5, length(q.xz) - 1.0);
  add(best, dome(q, r, 1.1) + groove, 0.24 * uPile, DEEP, q + 61.0);
  add(best, ellipsoid(q - vec3(0.0, r.y + 0.1, 0.0), vec3(1.5, 0.8, 1.5)), 0.1 * uPile, VISOR, q);
  vec3 v = q;
  v.xz = turn(0.72) * v.xz;
  // A full plate whose back half hides in the crown, so the visor grows out of the rim.
  float reach = mix(r.z, r.x, 0.45);
  v.y += 0.006 * v.x * v.x + 0.27 * max(v.z - reach + 1.0, 0.0) - 0.75;
  float brim = ellipsoid(vec3(v.x, 0.0, v.z - reach + 5.0), vec3(10.6, 1.0, 12.2));
  brim = length(max(vec2(brim + 0.6, abs(v.y) - 0.05), 0.0)) - 0.6;
  add(best, brim * 0.8, 0.16 * uPile, VISOR, q + 61.0);
}

// Soft felt that stands up from a round crown, then flops over under its pompom.
void santaHat(inout Part best, vec3 p) {
  vec3 q = hatSpace(p, 0.10, -0.05);
  vec3 r = uHatSize;
  const vec3 waist = vec3(0.9, 8.2, -0.4), bend = vec3(5.2, 13.8, 0.2), tip = vec3(11.9, 12.6, 1.8);
  float cone = smin(taper(q, vec3(0.0, 1.0, 0.0), waist, 11.2, 7.6), taper(q, waist, bend, 7.6, 4.9), 3.0);
  cone = smin(cone, taper(q, bend, tip, 4.9, 2.4), 1.6);
  float felt = smin(dome(q, r * vec3(0.97, 0.86, 0.97), 1.3), max(cone, -q.y), 3.0);
  add(best, felt * 0.8, 0.42 * uPile, RED, q + 61.0);
  float ring = (length(q.xz / r.xz) - 1.0) * min(r.x, r.z);
  float brim = roundBox(vec2(ring - 0.2, q.y - 0.5), vec2(1.7, 2.6), 1.7);
  add(best, brim * 0.8, 1.15 * uPile, SNOW, q + 61.0);
  add(best, (length(q - tip - vec3(2.4, -1.4, 0.4)) - 3.1) * 0.8, 1.3 * uPile, SNOW, q + 17.0);
}

// The headband follows the head: straight over the hollows, round over the lobes.
float bandRadius(float turned) {
  float at = clamp(turned, 0.0, 1.0) * 16.0;
  int i = int(min(at, 15.0));
  float f = at - float(i);
  float a = uBand[max(i - 1, 0)], b = uBand[i], c = uBand[i + 1], d = uBand[min(i + 2, 16)];
  return b + 0.5 * f * (c - a + f * (2.0 * a - 5.0 * b + 4.0 * c - d + f * (3.0 * (b - c) + d - a)));
}

void headphones(inout Part best, vec3 p) {
  vec3 q = p;
  q.y -= uHatMove.x;
  q.xy = turn(uHatMove.y) * q.xy;
  q.yz = turn(0.08) * q.yz;
  float turned = atan(max(q.y, 0.0), q.x) / 3.14159265;
  float slope = (bandRadius(turned + 0.02) - bandRadius(turned - 0.02)) / (0.04 * 3.14159265 * bandRadius(turned));
  float arch = (length(q.xy) - bandRadius(turned)) / sqrt(1.0 + slope * slope);
  float band = roundBox(vec2(arch - 0.9, q.z), vec2(1.15, 2.3), 1.1);
  if (uPart != LEFT_CUP && uPart != RIGHT_CUP) add(best, max(band, -q.y) * 0.85, 0.0, INK, q);
  if (uPart == BAND) return;
  if ((uPart == LEFT_CUP && q.x > 0.0) || (uPart == RIGHT_CUP && q.x < 0.0)) return;

  // Cups sit a little forward and turn their faces to the viewer, so they read as round.
  float side = q.x > 0.0 ? uSides.x : uSides.y;
  vec3 c = vec3(abs(q.x) - side - 0.5, q.y + 0.6, q.z - 3.6);
  c.xz = turn(-0.62) * c.xz;
  float across = length(c.yz);
  float shell = length(max(vec2(across - 4.2, abs(c.x - 1.0) - 0.4), 0.0)) - 1.7;
  // A stitched ring and a soft button, like the front of a padded cup.
  shell += 0.26 * exp(-pow((across - 3.5) * 2.6, 2.0)) * step(1.0, c.x);
  add(best, shell * 0.9, 0.34 * uPile, DEEP, q + 61.0);
  float cushion = length(vec2(max(across - 4.1, 0.0), max(abs(c.x + 1.5) - 0.5, 0.0))) - 1.5;
  add(best, cushion * 0.9, 0.0, INK, q);
}

vec3 stalkSpace(vec3 p, float reach) {
  vec3 q = p - vec3(0.0, uCrown - 0.6 + uHatMove.x, 0.0);
  float s = clamp(q.y / reach, 0.0, 1.4);
  q.x -= uStalk.x * reach * 0.62 * s * s;
  q.z -= uStalk.y * reach * 0.62 * s * s;
  q.y += 0.22 * reach * dot(uStalk, uStalk) * s * s;
  return q;
}

void antenna(inout Part best, vec3 p) {
  vec3 q = stalkSpace(p, 9.0);
  float d = capsule(q, vec3(0.0, -1.0, 0.0), vec3(0.0, 7.0, 0.0), 0.72);
  add(best, d * 0.85, 0.0, VISOR, q);
  add(best, (length(q - vec3(0.0, 9.0, 0.0)) - 2.6) * 0.85, 0.62 * uPile, DEEP, q + 17.0);
}

float leaf(vec3 q, float size) {
  // Along x from the stem, across y, thin in z: a stitched pad with a point.
  float u = q.x / size;
  q.z += 0.9 * u * u;
  float w = size * 0.40 * pow(sat(1.0 - pow(abs(u * 2.0 - 0.9) / 1.1, 2.0)), 0.75);
  float edge = max(abs(q.y) - w, max(-q.x, q.x - size));
  float puff = 0.55 + 0.35 * sat(-edge / 1.6);
  return (length(max(vec2(edge + 0.4, abs(q.z) - 0.05), 0.0)) - puff + 0.22 * exp(-q.y * q.y * 9.0)) * 0.7;
}

void sprout(inout Part best, vec3 p) {
  vec3 q = stalkSpace(p, 7.0);
  q.x += 0.5 * sin(q.y * 0.5);
  add(best, capsule(q, vec3(0.0, -1.0, 0.0), vec3(0.0, 5.0, 0.0), 0.78) * 0.85, 0.16 * uPile, LEAF, q);
  vec3 a = q - vec3(0.0, 4.3, 0.0);
  a.xy = turn(0.42) * vec2(-a.x, a.y);
  a.xy = turn(-0.84) * a.xy;
  a.yz = turn(-0.45) * a.yz;
  add(best, leaf(a, 8.4), 0.2 * uPile, LEAF, a + 61.0);
  vec3 b = q - vec3(0.0, 4.6, 0.0);
  b.xy = turn(-0.68) * b.xy;
  b.yz = turn(-0.45) * b.yz;
  add(best, leaf(b, 7.4), 0.2 * uPile, LEAF, b + 23.0);
}

const float GLASSES_OUT = 1.35;
float lensShape(vec2 p) {
  p.x = abs(p.x) - uLens;
  return uFace == ROUND_GLASSES ? length(p) - 4.6 : roundBox(p, vec2(4.7, 4.1), 2.0);
}
void glasses(inout Part best, vec3 p) {
  vec3 q = (p - uGlassesAt) * uGlassesBasis;
  float x = abs(q.x);
  float z = q.z - GLASSES_OUT + 0.02 * q.x * q.x;
  float frame = length(vec2(lensShape(q.xy), z)) - 0.68;
  float gap = uLens - 4.5;
  float bridge = length(vec2(q.y - 1.3 + 0.35 * x * x, z)) - 0.62;
  frame = min(frame, max(bridge, x - gap));
  float side = q.x > 0.0 ? uSides.x : uSides.y;
  vec3 hinge = vec3(uLens + 4.5, 0.9, GLASSES_OUT - 0.02 * (uLens + 4.5) * (uLens + 4.5));
  float arm = capsule(vec3(x, q.yz), hinge, vec3(side * 0.93, 1.6, -uShapeB.w), 0.6);
  add(best, min(frame, arm) * 0.9, 0.0, INK, q);
}

float mouthEdge(vec3 q) {
  float tall = 0.35 + 2.1 * uMouth;
  q.y -= 0.8 * uHappy * uMouth;
  return ellipsoid(vec3(q.xy, 0.0), vec3(2.5, q.y > 0.0 ? tall * mix(1.0, 0.28, uHappy) : tall, 1.0));
}

bool ears() { return uHead == BUNNY || uHead == CAT; }
bool hat() { return uHead == BEANIE || uHead == CAP || uHead == SANTA_HAT; }

bool bodyAway = false; // set while a worn part looks for its own shadow on the body

Part map(vec3 world) {
  vec3 p = toBody(world);
  float d = bodyDistance(p);
  if (hat()) d = underHat(d, p);
  float pile = 1.18 * uPile;
  Part best;

  // The face presses into the felt: a dimple and a trimmed pile round each part.
  float beads = 1e3, lids = 1e3, brows = 1e3;
  vec3 beadAt = vec3(0.0);
  int beadEye = 0;
  if (p.z > 0.0 && uPart == WHOLE) {
    for (int i = 0; i < 2; i++) {
      vec3 q = eyeSpace(i, p);
      if (dot(q, q) > 90.0) continue;
      vec3 r = eyeRadii(i);
      vec3 e = eyeBend(i, q);
      // A flat little seat, square to the bead, so no lobe ever covers it.
      float edge = eyeEdge(i, e);
      d = mix(d, q.z + 0.3, smoothstep(1.0, -0.2, edge));
      pile *= mix(0.12, 1.0, smoothstep(0.0, 1.5, edge));
      float ball = bead(i, e, r);
      if (ball < beads) { beads = ball; beadAt = vec3(e.xy, e.z - 0.65 + r.z) / r; beadEye = i; }
      if (uWorry > 0.0) {
        float inward = i == 0 ? 1.0 : -1.0;
        vec3 b = q - vec3(0.0, uEyeSize.y + 2.9, 0.1);
        float brow = capsule(b, vec3(-2.3 * inward, -0.9 * uWorry, 0.0), vec3(2.2 * inward, 0.9 * uWorry, 0.0), 1.05);
        brows = min(brows, brow + 1.4 * (1.0 - uWorry));
      }
      if (uLid > 0.0) {
        float drop = uLid * uEyeOpen[i];
        float shell = ellipsoid(q - vec3(0.0, 0.0, 0.65 - r.z), r + vec3(0.95, 1.0, 1.0));
        float hem = r.y * (1.0 - 2.0 * drop);
        // The lid's lower edge hangs a touch lower at the outer corner.
        float cut = hem - q.y - 0.12 * q.x * (i == 0 ? -1.0 : 1.0) + 0.012 * q.x * q.x;
        lids = min(lids, smax(shell, cut, 0.7) + step(uEyeOpen[i], 0.2) * 100.0);
      }
    }
    if (uMouth > 0.0) {
      float edge = mouthEdge((p - uMouthAt) * uMouthBasis);
      float open = smoothstep(0.0, 0.12, uMouth);
      d += 1.3 * smoothstep(0.25, -0.7, edge) * open;
      pile *= mix(1.0, smoothstep(-0.2, 1.1, edge) + 0.08, open);
    }
  }
  if (bodyAway || (uPart == WORN && ears())) d = 1e3;
  best = Part(d, pile, BODY, p, 0.0);
  if (lids < 9.0) add(best, lids, 0.26 * uPile, BODY, p);
  if (brows < 9.0) add(best, brows, 0.30 * uPile, VISOR, p);

  // Nothing worn on the head reaches below this line, so most of the body can skip it.
  float hem = hat() ? uHat.y + uHatMove.x - 7.0 : uCrown - 11.0;
  if (uPart == BARE) return best;
  if (uHead == HEADPHONES) headphones(best, p);
  else if (hem - p.y > best.d) {}
  else if (uHead == BUNNY) { bunnyEar(best, p, -1.0); bunnyEar(best, p, 1.0); }
  else if (uHead == CAT) { catEar(best, p, -1.0); catEar(best, p, 1.0); }
  else if (uHead == BEANIE) beanie(best, p);
  else if (uHead == CAP) cap(best, p);
  else if (uHead == SANTA_HAT) santaHat(best, p);
  else if (uHead == ANTENNA) antenna(best, p);
  else if (uHead == SPROUT) sprout(best, p);

  if (uPart != WHOLE) return best;
  if (uFace == ROUND_GLASSES || uFace == SQUARE_GLASSES) glasses(best, p);
  add(best, beads, 0.0, BEAD + beadEye, beadAt);
  best.d *= min(1.0, 1.0 - uSquash);
  return best;
}

vec3 normalAt(vec3 p, float e) {
  const vec2 k = vec2(1.0, -1.0);
  return normalize(k.xyy * map(p + k.xyy * e).d + k.yyx * map(p + k.yyx * e).d +
                   k.yxy * map(p + k.yxy * e).d + k.xxx * map(p + k.xxx * e).d);
}

// ---------- felt

// Height of the fibre rooted at a point, 0..1. The root slides with height, so
// the pile lies over in slow swirls instead of standing like a brush.
// Turned off the axes, so the noise grid never lines up with the picture.
const mat3 SKEW = mat3(0.36, 0.48, -0.80, -0.80, 0.60, 0.0, 0.48, 0.64, 0.60);

// At the rim (1 on the outline) the strands are finer and no two rays agree
// where they end, so the edge thins to light instead of breaking into teeth.
float fibre(vec3 root, float h, float rim, out float tint) {
  vec3 swirl = noise(SKEW * root * 0.13).rgb - 0.5;
  vec3 comb = (vec3(0.12, -0.6, 0.0) + swirl * 2.4) * 0.85;
  vec3 q = root - comb * h * sqrt(h);
  vec4 fine = noise(SKEW * q * 8.5);
  vec4 clump = noise(SKEW * q * 1.3 + 11.0);
  tint = 0.65 * fine.g + 0.35 * clump.g;
  float wisp = noise(SKEW * q * 17.0 + 5.0).r;
  float strand = (fine.r - 0.5) * mix(1.5, 0.9, rim) + (wisp - 0.5) * 1.5 * rim;
  return 0.42 + 0.04 * rim + strand + (clump.r - 0.5) * mix(0.45, 0.12, rim);
}

struct Hit { float t; float h; float tint; vec3 n; Part part; };

bool trace(vec3 ro, vec3 rd, float dither, out Hit hit) {
  // Everything lives inside this ball; most of the frame is outside it.
  vec3 c = ro - vec3(uMove.x, uMove.y + 5.0 + uHatMove.x * 0.5, 0.0);
  float reach = 36.0 + uHatMove.x * 0.5;
  float b = dot(c, rd), disc = b * b - dot(c, c) + reach * reach;
  if (disc < 0.0) return false;
  float t = -b - sqrt(disc), far = -b + sqrt(disc);
  bool inside = false;
  // Tips are thinner than a pixel: let some rays slip past them.
  float loose = fract(dither * 57.31);
  vec3 n = vec3(0.0);
  float rim = 0.0;
  float since = 0.0;
  vec3 lastAt = vec3(1e3), nAt = vec3(0.0); // the same normal, in the part's own space
  for (int i = 0; i < 240 && t < far; i++) {
    vec3 p = ro + rd * t;
    Part m = map(p);
    if (m.pile < 0.02) {
      if (m.d < 0.012) { hit = Hit(t, 1.0, 0.5, normalAt(p, 0.03), m); return true; }
      t += max(m.d * 0.9, 0.01);
      inside = false;
      continue;
    }
    float above = m.d - m.pile;
    if (above > 0.02) { t += above * 0.88; inside = false; continue; }
    if (!inside || since > 1.1 || distance(m.at, lastAt) > 2.0) {
      n = normalAt(p, 0.12);
      vec3 step_ = (map(p + n * 0.2).at - m.at) * 5.0;
      nAt = dot(step_, step_) < 4.0 ? step_ : vec3(0.0);
      rim = smoothstep(0.42, 0.10, abs(dot(n, rd)));
      since = 0.0;
    }
    lastAt = m.at;
    float stride = m.pile * 0.085 + 0.012;
    if (!inside) { inside = true; t += stride * dither; since += stride; continue; }
    float h = sat(m.d / m.pile);
    float tint;
    vec3 root = m.at - nAt * m.d;
    if (m.d <= 0.01 || fibre(root, h, rim, tint) + (loose - 0.5) * mix(0.40, 0.80, rim) > h) {
      fibre(root, h, rim, tint);
      hit = Hit(t, h, tint, n, m);
      return true;
    }
    t += stride;
    since += stride;
  }
  return false;
}

// ---------- light

float occlusion(vec3 p, vec3 n) {
  float o = 0.0, w = 1.0;
  float r = 0.55;
  for (int i = 0; i < 5; i++) {
    o += w * max(0.0, r - map(p + n * r).d) / r;
    w *= 0.72;
    r *= 1.75;
  }
  return sat(1.0 - o * 0.42);
}

float shadow(vec3 p, vec3 n, float dither) {
  float t = 1.0 + dither * 0.6, lit = 1.0;
  p += n * 0.5;
  for (int i = 0; i < 16 && t < 26.0; i++) {
    float d = map(p + KEY * t).d;
    lit = min(lit, 0.5 + 0.5 * d / (0.28 * t));
    if (lit < 0.0) break;
    t += clamp(d, 0.7, 3.0);
  }
  lit = sat(lit);
  return lit * lit * (3.0 - 2.0 * lit);
}

vec3 toLinear(vec3 lab) {
  float l = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
  l *= l * l; m *= m * m; s *= s * s;
  return max(vec3(0.0), vec3(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
                             -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
                             -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s));
}

// 0 is the shade stop, 0.6 the hue itself, 1 the light stop.
vec3 alongRamp(vec3 ramp[3], float l) {
  l = l < 0.6 ? max(l, 0.0) : 1.0 - 0.4 * exp((0.6 - l) * 2.5);
  return l < 0.6 ? mix(ramp[0], ramp[1], l / 0.6) : mix(ramp[1], ramp[2], (l - 0.6) / 0.4);
}

vec3 shadeBead(int i, vec3 n, vec3 rd, vec3 at) {
  vec3 r = reflect(rd, n);
  float fresnel = pow(1.0 - sat(-dot(n, rd)), 4.0);
  vec3 col = vec3(0.008, 0.006, 0.005);
  // The felt's own colour comes up from below, the sky a little from above.
  vec3 felt = toLinear(uRampBody[1]);
  float quiet = 1.0 - 0.85 * uSmall;
  col += quiet * felt * (0.10 * smoothstep(0.1, 1.0, -r.y) + 0.22 * fresnel);
  col += quiet * vec3(0.03) * smoothstep(0.2, 1.0, r.y);
  // A soft box up and to the left. It leans toward the bead's own front, so it
  // never slides off the edge when the head turns. Shut eyes are thread, not glass.
  vec3 half_ = normalize(turnToBody(normalize(KEY + vec3(-0.12, 0.0, 0.3)) - rd) * uEyeBasis[i]);
  vec3 aim = normalize(mix(half_, vec3(-0.34, 0.42, 0.85), 0.72));
  float window = smoothstep(0.952, 0.982, dot(normalize(at), aim)) * (1.0 - 0.75 * uSmall);
  return mix(col, vec3(0.94), window * smoothstep(0.25, 0.6, uEyeOpen[i]));
}

// How clear of the beads a point is: 0 touching, 1 a unit away.
float beadGap(vec3 p) {
  p = toBody(p);
  float gap = 1.0;
  for (int i = 0; i < 2; i++) {
    vec3 q = eyeBend(i, eyeSpace(i, p));
    if (q.z > -4.0) gap = min(gap, eyeEdge(i, q) * 1.6);
  }
  return sat(gap);
}

vec3 shade(Hit hit, vec3 p, vec3 rd, float dither) {
  Part m = hit.part;
  vec3 n = hit.n;
  if (m.mat >= BEAD) return shadeBead(m.mat - BEAD, n, rd, m.at);

  float ao = occlusion(p, n);
  float facing = sat(-dot(n, rd));
  float key = sat((dot(n, KEY) + 0.20) / 1.20);
  float lit = key * mix(0.30, 1.0, shadow(p, n, dither));
  float sky = 0.5 + 0.5 * n.y;

  if (m.mat == INK) {
    vec3 h = normalize(KEY - rd);
    float sheen = pow(sat(dot(n, h)), 26.0);
    float l = (uHead == HEADPHONES ? 0.56 : 0.10) + 0.42 * lit * ao + 0.42 * pow(1.0 - facing, 2.0) + 0.8 * sheen;
    return toLinear(alongRamp(uRampInk, l));
  }

  float light = 0.04 + 0.74 * lit + 0.24 * sky;
  light *= mix(0.42, 1.0, ao);
  // The floor is close: the underside sits in its own soft shade.
  light *= mix(0.80, 1.0, smoothstep(uFoot.x, uFoot.x + 15.0, p.y - uMove.y));
  // Fibres: dark at the root, bright at the tip, no two quite alike.
  float hair = m.pile > 0.02 ? (hit.h - 0.42) * 0.11 + (hit.tint - 0.5) * 0.12 : 0.0;
  light *= mix(0.78, 1.0, beadGap(p));
  // Light passes through the pile at the rim.
  float glow = pow(1.0 - facing, 2.2) * smoothstep(0.0, 0.5, m.pile);
  light += 0.40 * max(0.0, 0.85 - light) * glow;

  vec3 lab;
  if (m.mat == DEEP) lab = alongRamp(uRampDeep, light);
  else if (m.mat == BRIM) lab = alongRamp(uRampDeep, light) * vec3(0.90, 0.95, 0.95);
  else if (m.mat == VISOR) lab = alongRamp(uRampVisor, light);
  else if (m.mat == LEAF) lab = alongRamp(uRampLeaf, light);
  else if (m.mat == RED) lab = alongRamp(uRampRed, light);
  else if (m.mat == SNOW) lab = alongRamp(uRampSnow, light);
  else lab = mix(alongRamp(uRampBody, light), alongRamp(uRampDeep, light), 0.6 * m.inner);

  lab.x += hair;
  lab.yz *= 1.0 + 0.13 * glow;

  if (m.mat == BODY) {
    vec3 q = toBody(p);
    if (uFace == BLUSH && q.z > 0.0) {
      for (int i = 0; i < 2; i++) {
        vec3 e = (q - uCheekAt[i]) * uCheekBasis[i];
        // Dyed fibres, not paint: the felt's own light shows through and the edge is a feather.
        float soft = smoothstep(1.45, 0.15, length(e.xy / vec2(3.2, 2.2)) + (hit.tint - 0.5) * 0.12);
        lab = mix(lab, uBlush + vec3((lab.x - uRampBody[1].x) * 0.9, 0.0, 0.0), uBlushStrength * soft);
      }
    }
    if (uMouth > 0.0 && q.z > 0.0) {
      float edge = mouthEdge((q - uMouthAt) * uMouthBasis);
      float in_ = smoothstep(0.12, -0.12, edge) * smoothstep(0.0, 0.12, uMouth);
      lab = mix(lab, vec3(0.24 + 0.05 * light, 0.05, 0.025), in_);
    }
  }
  return toLinear(lab);
}

// Lenses are a breath of white with one soft streak.
vec3 throughGlass(vec3 col, vec3 ro, vec3 rd, float t) {
  vec3 mid = vec3(uMove, 0.0);
  float depth = dot(mid - ro, rd);
  vec3 a = (toBody(ro + rd * (depth - 40.0)) - uGlassesAt) * uGlassesBasis;
  vec3 b = (toBody(ro + rd * (depth + 40.0)) - uGlassesAt) * uGlassesBasis;
  float plane = GLASSES_OUT - 0.02 * uLens * uLens;
  float s = (plane - a.z) / (b.z - a.z);
  if (s < 0.0 || s > 1.0 || a.z < b.z || depth - 40.0 + 80.0 * s > t) return col;
  vec2 q = mix(a.xy, b.xy, s);
  if (lensShape(q) > 0.0) return col;
  vec2 l = vec2(q.x - sign(q.x) * uLens, q.y);
  float streak = dot(l, normalize(vec2(1.0, -0.8)));
  float glint = smoothstep(0.35, 0.0, abs(streak + 2.5) - 0.55) * 0.35;
  return col + (0.03 + glint) * (0.10 + dot(col, vec3(0.33)));
}

void main() {
  vec2 px = gl_FragCoord.xy + uJitter - 0.5 * uResolution;
  float ce = cos(uElevation), se = sin(uElevation);
  vec3 right = vec3(1.0, 0.0, 0.0), up = vec3(0.0, ce, -se), back = vec3(0.0, se, ce);
  vec3 target = right * (px.x * uFrame.z + uFrame.x) + up * (px.y * uFrame.z + uFrame.y);
  vec3 eye = back * LENS + right * uFrame.x + up * uFrame.y;
  vec3 rd = normalize(target - eye);
  float dither = hash(vec3(gl_FragCoord.xy, uSample));

  Hit hit;
  if (!trace(eye, rd, dither, hit)) { outColour = vec4(0.0); return; }
  // A worn part drawn alone still leaves its shadow on the body, for the page to lay over any head.
  if (uPart >= WORN && hit.part.mat == BODY && !ears()) {
    vec3 at = eye + rd * hit.t;
    bodyAway = true;
    float shade_ = 0.42 * (1.0 - occlusion(at, hit.n)) + 0.16 * (1.0 - shadow(at, hit.n, dither)) - 0.05;
    // Another head may fall away sooner than this one, so nothing is left hanging near its edge.
    shade_ *= smoothstep(0.35, 0.75, -dot(hit.n, rd));
    if (shade_ <= 0.0) { outColour = vec4(0.0); return; }
    bool anyHue = uPart == BAND || uHead == SPROUT || uHead == SANTA_HAT;
    outColour = vec4((anyHue ? vec3(0.012, 0.008, 0.006) : 0.5 * toLinear(uRampBody[0])) * shade_, shade_);
    return;
  }
  vec3 col = shade(hit, eye + rd * hit.t, rd, dither);
  if (uFace == ROUND_GLASSES || uFace == SQUARE_GLASSES) col = throughGlass(col, eye, rd, hit.t);
  outColour = vec4(col, 1.0);
}`;

// The floor shadow, as its own layer: a tight dark contact and a wide soft pool.
export const SHADOW_FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uResolution;
uniform vec3 uFrame;
uniform float uElevation, uSquash;
uniform vec2 uMove, uFoot;
uniform vec3 uTint;
out vec4 outColour;
float pool(vec2 p, vec2 r) { vec2 q = p / r; return exp(-dot(q, q) * 2.2); }
void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * uResolution) * uFrame.z + uFrame.xy;
  p -= vec2(uMove.x, (uFoot.x + 0.5) * cos(uElevation));
  float lift = clamp(uMove.y / 24.0, 0.0, 1.0);
  float wide = 1.0 + uSquash * 0.6;
  float a = 0.34 * (1.0 - lift) * (1.0 - lift) * pool(p, vec2(uFoot.y * wide, 1.7));
  a += mix(0.22, 0.10, lift) * pool(p + vec2(-1.0, 0.7), vec2(mix(uFoot.y + 9.0, 13.0, lift) * wide, mix(4.0, 2.8, lift)));
  outColour = vec4(uTint * a, a);
}`;

export const RESOLVE_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uSum;
uniform float uCount;
out vec4 outColour;
vec3 encode(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  vec4 sum = texelFetch(uSum, ivec2(gl_FragCoord.xy), 0) / uCount;
  vec3 straight = clamp(sum.rgb / max(sum.a, 1e-5), 0.0, 1.0);
  // Pages blend in display space, where a half-covered rim turns to dirt on black. This lifts it to
  // what light would have done.
  float cover = pow(sum.a, 0.62);
  outColour = vec4(encode(straight) * cover, cover);
}`;
