// Plush bots: a WebGL2 raymarcher. createPlush() gives a renderer; see draw() for the options.
import { rig, REST, CAMERA_ELEVATION } from './rig.js';
import { VERTEX, FRAGMENT, SHADOW_FRAGMENT, RESOLVE_FRAGMENT } from './shader.js';

export { REST };

/** What the camera sees: a centre and a height, in grid units (the body is about 40 across). */
export const FRAME = { x: 0, y: 5, height: 64 };

/**
 * What draw() can draw: the whole bot, or one layer of it. `bare` is the body
 * with no face and nothing on; the rest are what it wears, with the shadow they
 * leave on it. The order is the shader's.
 */
const PARTS = ['whole', 'bare', 'worn', 'band', 'left-cup', 'right-cup'];

function program(gl, fragment) {
  const made = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, fragment],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(made, shader);
  }
  gl.linkProgram(made);
  if (!gl.getProgramParameter(made, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(made));
  const uniforms = new Map();
  for (let i = 0; i < gl.getProgramParameter(made, gl.ACTIVE_UNIFORMS); i += 1) {
    const { name, type } = gl.getActiveUniform(made, i);
    uniforms.set(name.replace('[0]', ''), { at: gl.getUniformLocation(made, name), type });
  }
  return { made, uniforms };
}

function setUniforms(gl, { uniforms }, values) {
  for (const [name, { at, type }] of uniforms) {
    const value = values[name];
    if (value === undefined) throw new Error(`Missing uniform ${name}`);
    const list = typeof value === 'number' ? [value] : value;
    if (type === gl.FLOAT) gl.uniform1fv(at, list);
    else if (type === gl.FLOAT_VEC2) gl.uniform2fv(at, list);
    else if (type === gl.FLOAT_VEC3) gl.uniform3fv(at, list);
    else if (type === gl.FLOAT_VEC4) gl.uniform4fv(at, list);
    else if (type === gl.FLOAT_MAT3) gl.uniformMatrix3fv(at, false, list);
    else gl.uniform1iv(at, list);
  }
}

/** A tiling block of random numbers; the GPU's own filtering turns it into smooth noise. */
function noiseTexture(gl) {
  const size = 64;
  const data = new Uint8Array(size ** 3 * 4);
  let state = 0x9e3779b9;
  for (let i = 0; i < data.length; i += 1) {
    state = (state + 0x6d2b79f5) >>> 0;
    let m = Math.imul(state ^ (state >>> 15), 1 | state);
    m = (m + Math.imul(m ^ (m >>> 7), 61 | m)) ^ m;
    data[i] = (m ^ (m >>> 14)) >>> 24;
  }
  gl.bindTexture(gl.TEXTURE_3D, gl.createTexture());
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, size, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
}

/** Sample offsets inside a pixel (R2 sequence), spread by a tent so edges stay soft. */
function jitter(i) {
  const tent = (u) => (u < 0.5 ? Math.sqrt(2 * u) - 1 : 1 - Math.sqrt(2 - 2 * u));
  return [0.7548776662, 0.569840291].map((g) => 0.8 * tent((0.5 + g * (i + 1)) % 1));
}

export function createPlush(canvas) {
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    premultipliedAlpha: true,
    preserveDrawingBuffer: true,
    antialias: false,
  });
  if (!gl) throw new Error('WebGL2 is not available');
  if (!gl.getExtension('EXT_color_buffer_float'))
    throw new Error('Float targets are not available');
  const character = program(gl, FRAGMENT);
  const floor = program(gl, SHADOW_FRAGMENT);
  const resolve = program(gl, RESOLVE_FRAGMENT);
  const sum = gl.createTexture();
  const target = gl.createFramebuffer();
  let sized = '';
  gl.bindVertexArray(gl.createVertexArray());
  gl.activeTexture(gl.TEXTURE0);
  noiseTexture(gl);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, sum);

  function resize(width, height) {
    if (sized === `${width}x${height}`) return;
    sized = `${width}x${height}`;
    canvas.width = width;
    canvas.height = height;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sum, 0);
  }

  /**
   * Draws one bot onto the canvas, over transparency, premultiplied.
   *   look    a BotLook; set head or face to null to drop that part
   *   pose    any of REST's numbers; the rest stay at rest
   *   width, height   pixels
   *   frame   { x, y, height } in grid units
   *   samples rays per pixel
   *   layer   'character' or 'shadow'
   *   part    one of PARTS, for the character layer
   */
  function draw({
    look,
    pose,
    width,
    height,
    frame = FRAME,
    samples = 16,
    layer = 'character',
    part = 'whole',
  }) {
    resize(width, height);
    const unit = frame.height / height;
    const view = {
      uResolution: [width, height],
      uFrame: [frame.x, frame.y, unit],
      uElevation: (CAMERA_ELEVATION * Math.PI) / 180,
    };
    const values = { ...rig(look, pose, 1 / unit), ...view };
    gl.viewport(0, 0, width, height);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);

    if (layer === 'shadow') {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(floor.made);
      setUniforms(gl, floor, { ...values, uTint: [0.024, 0.014, 0.009] });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(character.made);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    setUniforms(gl, character, {
      ...values,
      uNoise: 0,
      uPile: 1,
      uJitter: [0, 0],
      uSample: 0,
      uPart: PARTS.indexOf(part),
    });
    for (let i = 0; i < samples; i += 1) {
      gl.uniform2fv(character.uniforms.get('uJitter').at, jitter(i));
      gl.uniform1f(character.uniforms.get('uSample').at, i);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.flush();
    }
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(resolve.made);
    setUniforms(gl, resolve, { uSum: 1, uCount: samples });
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Blocks until the GPU is done; for timing. */
  const finish = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));

  return { draw, finish, canvas };
}
