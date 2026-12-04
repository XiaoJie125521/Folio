/**
 * Shared pieces of Folio's optical effects (the PDF lens, the welcome page's dot field and reeded
 * glass). The shaders that use these follow continuity-craft's optics demos (MIT, see
 * THIRD_PARTY_NOTICES.md): a rounded-box distance field, a bevel that bends the view, and red and
 * blue bent a little more and less than green.
 */

/** A full-canvas quad; `v_uv` runs 0..1 from the bottom-left corner. */
export const QUAD_VS = `#version 300 es
layout(location = 0) in vec2 a_pos;
out vec2 v_uv;
void main() { v_uv = a_pos * 0.5 + 0.5; gl_Position = vec4(a_pos, 0.0, 1.0); }`;

/** GLSL: distance from `p` to a box of half-size `b` with corner radius `r` (negative inside). */
export const SD_ROUND_BOX = `
float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}`;

/** Compiles and links a program and readies the quad; returns null when the driver refuses. */
export function createQuadProgram(gl, fragmentSource) {
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn('Folio optics: shader', gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  };
  const vs = compile(gl.VERTEX_SHADER, QUAD_VS);
  const fs = compile(gl.FRAGMENT_SHADER, fragmentSource);
  if (!vs || !fs) return null;
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('Folio optics: link', gl.getProgramInfoLog(program));
    return null;
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const uniforms = {};
  const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const name = gl.getActiveUniform(program, i).name;
    uniforms[name] = gl.getUniformLocation(program, name);
  }
  return { program, uniforms };
}

const root = () => document.documentElement;

/** 'full' | 'subtle' | 'off': the 特效与光效 setting. */
export const effectsLevel = () => root().dataset.effects || 'full';

/** Whether things may move on their own: effects at 完整 and neither Folio nor the system asks for less motion. */
export function motionAllowed() {
  return effectsLevel() === 'full'
    && root().dataset.reduceMotion !== '1'
    && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

let probe = null;
/** A colour token of the current palette as [r, g, b] in 0..1. */
export function tokenRgb(name, fallback = [0.5, 0.5, 0.5]) {
  if (!probe) {
    probe = document.createElement('i');
    probe.style.cssText = 'position:absolute;width:0;height:0;visibility:hidden;pointer-events:none';
    document.body.append(probe);
  }
  probe.style.color = `var(${name})`;
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(getComputedStyle(probe).color);
  if (m) return [m[1] / 255, m[2] / 255, m[3] / 255];
  // color(srgb r g b) is what color-mix() computes to
  const c = /color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(getComputedStyle(probe).color);
  return c ? [Number(c[1]), Number(c[2]), Number(c[3])] : fallback;
}
