const VERT_SRC = `
attribute vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const COMMON_GLSL = `
precision mediump float;
uniform vec2 u_res;
uniform float u_time;
uniform vec2 u_mouse;
uniform vec3 u_pulse;
`;

// Each preset chooses a phase field. A second displaced contour gives the
// luminous edge a soft shadow without a texture or a second render pass.
const fields = {
  "gl-blackhole": "12.0*length(p*vec2(0.7,1.6))-t+sin(3.0*a)",
  "gl-synthwave": "14.0/(0.22+abs(y))+3.0*t+cos(22.0*x)",
  "gl-caustics": "4.0*sin(7.0*x+t)+4.0*cos(8.0*y-t)+sin(12.0*a)",
  "gl-plasma": "6.0*sin(3.0*x+t)+3.0*cos(6.0*y+t)+r",
  "gl-matrix": "17.0*y+6.0*t+17.0*sin(floor(x*36.0))",
  "gl-fractal": "8.0*cos(6.0*a)+4.0*sin(r*12.0-t)",
  "gl-fluid": "4.0*sin(3.0*y+sin(x*4.0+t))+x+t",
  "gl-silk": "4.0*x+3.0*y+cos(x*3.0+t)",
  "gl-mist": "2.0*sin(2.0*x+t)+cos(3.0*y-t)+r",
  "gl-waves": "18.0*y+4.0*cos(x*3.0+t)+sin(7.0*x-t)",
  "gl-halo": "10.0*r-2.0*t+cos(a*4.0+t)",
  "gl-aurora": "5.0*x+sin(6.0*x+2.0*y+t)+cos(3.0*y-t)",
  "gl-nebula": "sin(5.0*a+r*6.0+t)+7.0*r",
  "gl-chrome": "9.0*cos(3.0*x+sin(y+t))+5.0*y"
};
const FRAG_SHADERS = Object.fromEntries(Object.entries(fields).map(([key, field], index) => [
  key, `${COMMON_GLSL}
  void main() {
    vec2 p = (2.0*gl_FragCoord.xy-u_res)/max(1.0,u_res.y);
    float x=p.x, y=p.y, r=length(p), a=atan(y,x+0.0001), t=u_time*0.32;
    float phase = ${field};
    float glow = pow(0.5+0.5*cos(phase), 5.0);
    vec3 ink = 0.52+0.38*cos(vec3(1.1,3.2,4.6)+${index}.0+0.48*sin(phase+0.6));
    gl_FragColor=vec4(vec3(0.025,0.04,0.085)+ink*(0.12+0.42*glow)/(1.0+r*r),1.0);
  }`
]));

export const WEBGL_PRESETS = new Set(Object.keys(FRAG_SHADERS));

let dynamicLoaded = false;
let dynamicLoadPromise = null;

export function registerDynamicShader(id, fragBody) {
  if (!id || !fragBody || typeof fragBody !== "string") return;
  const fullSrc = fragBody.includes("precision ") ? fragBody : `${COMMON_GLSL}\n${fragBody}`;
  FRAG_SHADERS[id] = fullSrc;
  WEBGL_PRESETS.add(id);
  programCache.delete(id);
}

export async function ensureDynamicShadersLoaded(force = false) {
  if (dynamicLoaded && !force) return;
  if (dynamicLoadPromise && !force) return dynamicLoadPromise;
  dynamicLoadPromise = fetch("/api/wallpaper/shaders", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (data && Array.isArray(data.items)) {
        data.items.forEach((item) => {
          if (item && item.id && item.frag) registerDynamicShader(item.id, item.frag);
        });
      }
      dynamicLoaded = true;
    })
    .catch(() => {})
    .finally(() => {
      dynamicLoadPromise = null;
    });
  return dynamicLoadPromise;
}

let glCanvas = null;
let gl = null;
let quadBuf = null;
const programCache = new Map();
let activeProgram = null;
let activeUniforms = null;
let glFailed = false;

function compileShader(context, type, src) {
  const sh = context.createShader(type);
  if (!sh) return null;
  context.shaderSource(sh, src);
  context.compileShader(sh);
  if (!context.getShaderParameter(sh, context.COMPILE_STATUS)) {
    context.deleteShader(sh);
    return null;
  }
  return sh;
}

function getProgram(preset) {
  if (!gl) return null;
  if (programCache.has(preset)) return programCache.get(preset);
  const fragSrc = FRAG_SHADERS[preset];
  if (!fragSrc) return null;

  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  const entry = {
    prog,
    aPos: gl.getAttribLocation(prog, "a_pos"),
    uRes: gl.getUniformLocation(prog, "u_res"),
    uTime: gl.getUniformLocation(prog, "u_time"),
    uMouse: gl.getUniformLocation(prog, "u_mouse"),
    uPulse: gl.getUniformLocation(prog, "u_pulse"),
  };
  programCache.set(preset, entry);
  return entry;
}

export function isWebGLPreset(preset) {
  return WEBGL_PRESETS.has(preset);
}

export function ensureWebGLCanvas(layerEl) {
  if (glFailed) return false;
  if (!glCanvas) {
    glCanvas = document.createElement("canvas");
    glCanvas.className = "live-wallpaper-canvas live-wallpaper-gl";
    glCanvas.style.display = "none";
    layerEl.prepend(glCanvas);
    try {
      gl = glCanvas.getContext("webgl", {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
        powerPreference: "low-power",
      }) || glCanvas.getContext("experimental-webgl");
    } catch {
      gl = null;
    }
    if (!gl) {
      glFailed = true;
      return false;
    }
    quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  }
  return Boolean(gl);
}

export function resizeWebGLCanvas() {
  if (!gl || !glCanvas) return;
  const isTouch = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
  const maxDpr = isTouch ? 0.75 : 1.0;
  const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
  glCanvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
  glCanvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
  gl.viewport(0, 0, glCanvas.width, glCanvas.height);
}

export function activateWebGLPreset(layerEl, preset) {
  if (!ensureWebGLCanvas(layerEl)) return false;
  const entry = getProgram(preset);
  if (!entry) return false;
  activeProgram = entry.prog;
  activeUniforms = entry;
  glCanvas.style.display = "block";
  resizeWebGLCanvas();
  return true;
}

export function hideWebGLCanvas() {
  if (glCanvas) glCanvas.style.display = "none";
  activeProgram = null;
  activeUniforms = null;
}

export function renderWebGLFrame(t, mouseX, mouseY, pulseX, pulseY, pulseStrength) {
  if (!gl || !activeProgram || !activeUniforms) return;
  gl.useProgram(activeProgram);
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
  gl.enableVertexAttribArray(activeUniforms.aPos);
  gl.vertexAttribPointer(activeUniforms.aPos, 2, gl.FLOAT, false, 0, 0);
  gl.uniform2f(activeUniforms.uRes, glCanvas.width, glCanvas.height);
  gl.uniform1f(activeUniforms.uTime, t);
  gl.uniform2f(activeUniforms.uMouse, mouseX, 1.0 - mouseY);
  gl.uniform3f(activeUniforms.uPulse, pulseX, 1.0 - pulseY, pulseStrength);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}
