// High-impact procedural live wallpapers with WebGL GLSL shaders & 2D Canvas presets
// Still lightweight: 30fps cap, adaptive DPR, auto-pauses when tab is hidden

import {
  isWebGLPreset,
  ensureDynamicShadersLoaded,
  activateWebGLPreset,
  hideWebGLCanvas,
  resizeWebGLCanvas,
  renderWebGLFrame,
} from "./webgl-shaders.js?v=v2.8.96";

const HTML_WALLPAPERS = {
  "html-abyssal-garden": {
    src: "/zhimengyuan/wallpapers/abyssal-garden.html?wallpaper=1&v=v2.8.96",
    fallback: "gl-caustics",
    requiresWebGPU: true,
  },
};

const IS_MOBILE_DEVICE = () =>
  window.matchMedia("(max-width: 768px)").matches || window.matchMedia("(pointer: coarse)").matches;
const PREFERS_REDUCED_MOTION = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const DESKTOP_FPS = 18;
const MOBILE_FPS = 12;
const DESKTOP_IDLE_MS = 15_000;
const MOBILE_IDLE_MS = 8_000;

let layerEl = null;
let canvasEl = null;
let iframeEl = null;
let ctx = null;
let glowEl = null;
let activePreset = "";
let useWebGL = false;
let useIframe = false;
let rafId = 0;
let lastFrameTs = 0;
let width = 0;
let height = 0;
let particles = [];
let bursts = [];
let meteors = [];
let bolts = [];
let mouse = { x: 0.5, y: 0.5, active: false, tx: 0.5, ty: 0.5 };
let glPulse = { x: 0.5, y: 0.5, strength: 0 };
let listenersBound = false;
let isScrolling = false;
let scrollIdleTimer = 0;
let isWindowFocused = typeof document !== "undefined" ? document.hasFocus() : true;
let lastActivityTs = Date.now();
let renderedInitialFrame = false;
let iframeSuspended = false;
let iframeBlurTimer = 0;

const PRESET_GLOW_COLORS = {
  "html-abyssal-garden": "rgba(20, 184, 166, 0.22)",
  "gl-blackhole": "rgba(251, 146, 60, 0.28)",
  "gl-synthwave": "rgba(244, 63, 94, 0.26)",
  "gl-caustics": "rgba(56, 189, 248, 0.26)",
  "gl-plasma": "rgba(192, 132, 252, 0.26)",
  "gl-matrix": "rgba(34, 197, 94, 0.24)",
  "gl-fractal": "rgba(168, 85, 247, 0.26)",
  "gl-fluid": "rgba(56, 189, 248, 0.24)",
  "gl-silk": "rgba(232, 121, 249, 0.22)",
  "gl-mist": "rgba(251, 146, 60, 0.22)",
  "gl-waves": "rgba(56, 189, 248, 0.24)",
  "gl-halo": "rgba(192, 132, 252, 0.26)",
  "gl-aurora": "rgba(52, 211, 153, 0.24)",
  "gl-nebula": "rgba(244, 114, 182, 0.24)",
  "gl-chrome": "rgba(203, 213, 225, 0.20)",
  "mac-drift": "rgba(56, 189, 248, 0.24)",
  "mac-monterey": "rgba(192, 38, 211, 0.24)",
  "mac-ventura": "rgba(251, 146, 60, 0.24)",
  "mac-bigsur": "rgba(244, 63, 94, 0.24)",
  "mac-hello": "rgba(168, 85, 247, 0.26)",
  "mac-pro": "rgba(203, 213, 225, 0.16)",
  "warp-drive": "rgba(56, 189, 248, 0.28)",
  "cyber-silk": "rgba(232, 121, 249, 0.28)",
  "galaxy-hole": "rgba(251, 146, 60, 0.28)",
  "neon-storm": "rgba(96, 165, 250, 0.30)",
  "quantum-vortex": "rgba(34, 211, 238, 0.28)",
  aurora: "rgba(52, 211, 153, 0.26)",
};

function ensureLayer() {
  if (layerEl) return;
  layerEl = document.createElement("div");
  layerEl.id = "live-wallpaper-layer";
  layerEl.className = "live-wallpaper-layer";
  layerEl.setAttribute("aria-hidden", "true");

  canvasEl = document.createElement("canvas");
  canvasEl.className = "live-wallpaper-canvas";
  layerEl.appendChild(canvasEl);

  glowEl = document.createElement("div");
  glowEl.className = "live-wallpaper-cursor-glow";
  layerEl.appendChild(glowEl);

  document.body.prepend(layerEl);
  ctx = canvasEl.getContext("2d", { alpha: false });
}

function resizeCanvas() {
  if (!canvasEl || !ctx) return;
  const maxDpr = IS_MOBILE_DEVICE() ? 1.0 : 1.25;
  const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
  width = window.innerWidth;
  height = window.innerHeight;
  canvasEl.width = Math.max(1, Math.floor(width * dpr));
  canvasEl.height = Math.max(1, Math.floor(height * dpr));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#04060e";
  ctx.fillRect(0, 0, width, height);
}

function spawnBurst(x, y) {
  const palette = ["#38bdf8", "#c084fc", "#f472b6", "#34d399", "#fbbf24"];
  const color = palette[Math.floor(Math.random() * palette.length)];
  const sparks = [];
  for (let i = 0; i < 16; i += 1) {
    const a = (Math.PI * 2 * i) / 16 + Math.random() * 0.25;
    const spd = 2.2 + Math.random() * 4.5;
    sparks.push({ x, y, vx: Math.cos(a) * spd, vy: Math.sin(a) * spd, life: 1 });
  }
  bursts.push({ x, y, r: 8, life: 1, color, sparks });
  if (bursts.length > 6) bursts.shift();
}

function drawBursts() {
  if (!bursts.length) return;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (let i = bursts.length - 1; i >= 0; i -= 1) {
    const b = bursts[i];
    b.r += 7.5;
    b.life -= 0.04;
    if (b.life <= 0) {
      bursts.splice(i, 1);
      continue;
    }
    ctx.strokeStyle = b.color;
    ctx.globalAlpha = b.life * 0.65;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
    ctx.stroke();

    b.sparks.forEach((s) => {
      s.x += s.vx;
      s.y += s.vy;
      s.vx *= 0.94;
      s.vy *= 0.94;
      ctx.fillStyle = b.color;
      ctx.globalAlpha = b.life * 0.9;
      ctx.beginPath();
      ctx.arc(s.x, s.y, 1.8 * b.life + 0.6, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  ctx.restore();
}

function initParticles(preset) {
  particles = [];
  meteors = [];
  bolts = [];
  if (preset === "mac-drift") {
    const colors = ["#38bdf8", "#818cf8", "#e879f9", "#fb7185", "#fbbf24", "#2dd4bf"];
    for (let i = 0; i < 95; i += 1) {
      particles.push({
        x: Math.random() * width,
        y: Math.random() * height,
        speed: 1.1 + Math.random() * 1.4,
        r: 1.2 + Math.random() * 1.8,
        color: colors[i % colors.length],
        offset: Math.random() * Math.PI * 2,
      });
    }
  } else if (preset === "warp-drive") {
    for (let i = 0; i < 150; i += 1) {
      particles.push({
        x: (Math.random() - 0.5) * 2,
        y: (Math.random() - 0.5) * 2,
        z: Math.random(),
        hue: i % 3 === 0 ? "#38bdf8" : i % 3 === 1 ? "#c084fc" : "#e0f2fe",
      });
    }
  } else if (preset === "galaxy-hole") {
    for (let i = 0; i < 140; i += 1) {
      const isInner = i < 95;
      particles.push({
        angle: Math.random() * Math.PI * 2,
        radius: isInner ? 0.08 + Math.random() * 0.28 : 0.36 + Math.random() * 0.32,
        speed: isInner ? 0.45 + Math.random() * 0.75 : 0.08 + Math.random() * 0.16,
        r: isInner ? 1.1 + Math.random() * 2.0 : 0.8 + Math.random() * 1.4,
        color: isInner
          ? (i % 3 === 0 ? "#fb923c" : i % 3 === 1 ? "#fde047" : "#f472b6")
          : (i % 2 === 0 ? "#38bdf8" : "#c084fc"),
        tilt: isInner ? 0.34 : 0.65,
      });
    }
  } else if (preset === "quantum-vortex") {
    const colors = ["#22d3ee", "#818cf8", "#e879f9", "#34d399", "#38bdf8"];
    for (let i = 0; i < 120; i += 1) {
      particles.push({
        x: Math.random() * width,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * 2,
        vy: (Math.random() - 0.5) * 2,
        r: 1.4 + Math.random() * 2.2,
        color: colors[i % colors.length],
      });
    }
  } else if (preset === "aurora") {
    for (let i = 0; i < 85; i += 1) {
      particles.push({
        x: Math.random() * width,
        y: Math.random() * height * 0.75,
        r: 0.7 + Math.random() * 1.5,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }
}

function drawWarpDrive() {
  ctx.fillStyle = "rgba(4, 6, 16, 0.26)";
  ctx.fillRect(0, 0, width, height);

  const cx = width * (0.5 + (mouse.x - 0.5) * 0.22);
  const cy = height * (0.5 + (mouse.y - 0.5) * 0.22);
  const speed = mouse.active ? 0.026 : 0.017;

  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  particles.forEach((p) => {
    const prevZ = p.z;
    p.z -= speed;
    if (p.z <= 0.02) {
      p.x = (Math.random() - 0.5) * 2;
      p.y = (Math.random() - 0.5) * 2;
      p.z = 1;
      return;
    }
    const sx = cx + (p.x / p.z) * width * 0.48;
    const sy = cy + (p.y / p.z) * height * 0.48;
    const px = cx + (p.x / prevZ) * width * 0.48;
    const py = cy + (p.y / prevZ) * height * 0.48;
    const depth = 1 - p.z;
    ctx.strokeStyle = p.hue;
    ctx.globalAlpha = Math.min(1, depth * 1.2);
    ctx.lineWidth = 0.8 + depth * 2.4;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(sx, sy);
    ctx.stroke();
  });
  ctx.restore();
}

function drawCyberSilk(t) {
  ctx.fillStyle = "rgba(6, 5, 16, 0.16)";
  ctx.fillRect(0, 0, width, height);

  const cx = width * 0.5 + (mouse.x - 0.5) * 140;
  const cy = height * 0.5 + (mouse.y - 0.5) * 110;
  const ribbons = [
    { color: "#38bdf8", fx: 0.7, fy: 1.1, phase: 0, ampX: 0.38, ampY: 0.26 },
    { color: "#c084fc", fx: 0.9, fy: 0.6, phase: 1.7, ampX: 0.42, ampY: 0.30 },
    { color: "#f472b6", fx: 0.55, fy: 0.85, phase: 3.1, ampX: 0.35, ampY: 0.34 },
    { color: "#34d399", fx: 1.15, fy: 0.75, phase: 4.4, ampX: 0.30, ampY: 0.24 },
  ];

  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ribbons.forEach((r) => {
    ctx.strokeStyle = r.color;
    ctx.globalAlpha = 0.42;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    for (let i = 0; i <= 48; i += 1) {
      const k = i / 48;
      const a = t * 0.8 + k * Math.PI * 2 + r.phase;
      const x = cx + Math.sin(a * r.fx) * width * r.ampX * Math.cos(k * Math.PI - 0.5);
      const y = cy + Math.cos(a * r.fy) * height * r.ampY * Math.sin(k * Math.PI + t * 0.2);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  });
  ctx.restore();
}

function drawGalaxyHole(t) {
  ctx.fillStyle = "rgba(3, 4, 12, 0.22)";
  ctx.fillRect(0, 0, width, height);

  const cx = width * (0.5 + (mouse.x - 0.5) * 0.12);
  const cy = height * (0.5 + (mouse.y - 0.5) * 0.12);
  const scale = Math.min(width, height);

  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const halo = ctx.createRadialGradient(cx, cy, scale * 0.06, cx, cy, scale * 0.46);
  halo.addColorStop(0, "rgba(251, 146, 60, 0.42)");
  halo.addColorStop(0.24, "rgba(244, 114, 182, 0.22)");
  halo.addColorStop(0.55, "rgba(56, 189, 248, 0.10)");
  halo.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, width, height);

  particles.forEach((p) => {
    const a = p.angle + t * p.speed * (0.24 / Math.max(0.08, p.radius));
    const rx = p.radius * scale;
    const ry = rx * p.tilt;
    const x = cx + Math.cos(a) * rx;
    const y = cy + Math.sin(a) * ry;
    ctx.fillStyle = p.color;
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.arc(x, y, p.r, 0, Math.PI * 2);
    ctx.fill();
  });
  ctx.restore();

  ctx.fillStyle = "#010206";
  ctx.beginPath();
  ctx.arc(cx, cy, scale * 0.068, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(253, 224, 71, 0.85)";
  ctx.lineWidth = 2;
  ctx.stroke();
}

function createBolt(x0, y0, x1, y1) {
  const pts = [{ x: x0, y: y0 }];
  const steps = 10;
  for (let i = 1; i < steps; i += 1) {
    const k = i / steps;
    pts.push({
      x: x0 + (x1 - x0) * k + (Math.random() - 0.5) * 48,
      y: y0 + (y1 - y0) * k + (Math.random() - 0.5) * 32,
    });
  }
  pts.push({ x: x1, y: y1 });
  return { pts, life: 1, color: Math.random() > 0.45 ? "#38bdf8" : "#e879f9" };
}

function drawNeonStorm() {
  ctx.fillStyle = "rgba(5, 7, 18, 0.24)";
  ctx.fillRect(0, 0, width, height);

  if (Math.random() < 0.14) {
    const sx = Math.random() * width;
    const tx = mouse.active ? mouse.x * width : sx + (Math.random() - 0.5) * 260;
    const ty = mouse.active ? mouse.y * height : height * (0.55 + Math.random() * 0.4);
    bolts.push(createBolt(sx, 0, tx, ty));
  }

  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (let i = bolts.length - 1; i >= 0; i -= 1) {
    const b = bolts[i];
    b.life -= 0.075;
    if (b.life <= 0) {
      bolts.splice(i, 1);
      continue;
    }
    ctx.strokeStyle = b.color;
    ctx.globalAlpha = b.life * 0.9;
    ctx.lineWidth = 2.4 * b.life + 0.6;
    ctx.beginPath();
    b.pts.forEach((pt, idx) => {
      if (idx === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    });
    ctx.stroke();
  }
  ctx.restore();
}

function drawQuantumVortex(t) {
  ctx.fillStyle = "rgba(4, 7, 18, 0.18)";
  ctx.fillRect(0, 0, width, height);

  const cx = mouse.active ? mouse.x * width : width * (0.5 + Math.sin(t * 0.4) * 0.12);
  const cy = mouse.active ? mouse.y * height : height * (0.5 + Math.cos(t * 0.35) * 0.12);

  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  particles.forEach((p) => {
    const dx = cx - p.x;
    const dy = cy - p.y;
    const dist = Math.max(28, Math.hypot(dx, dy));
    // Tangential swirl + gentle pull
    p.vx += (-dy / dist) * 0.22 + (dx / dist) * 0.08;
    p.vy += (dx / dist) * 0.22 + (dy / dist) * 0.08;
    p.vx *= 0.96;
    p.vy *= 0.96;
    const ox = p.x;
    const oy = p.y;
    p.x += p.vx;
    p.y += p.vy;
    if (p.x < -20 || p.x > width + 20 || p.y < -20 || p.y > height + 20) {
      p.x = Math.random() * width;
      p.y = Math.random() * height;
      return;
    }
    ctx.strokeStyle = p.color;
    ctx.globalAlpha = 0.72;
    ctx.lineWidth = p.r;
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
  });
  ctx.restore();
}

function drawAurora(t) {
  const bg = ctx.createLinearGradient(0, 0, 0, height);
  bg.addColorStop(0, "#030712");
  bg.addColorStop(0.55, "#071326");
  bg.addColorStop(1, "#040814");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // Twinkling stars
  particles.forEach((s) => {
    const a = 0.25 + 0.65 * (0.5 + 0.5 * Math.sin(t * 2.2 + s.phase));
    ctx.fillStyle = `rgba(224, 242, 254, ${a})`;
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
    ctx.fill();
  });

  // Vivid aurora curtains
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const curtains = [
    { y0: 0.24, c0: "rgba(16, 185, 129, 0.34)", c1: "rgba(56, 189, 248, 0)", speed: 0.65, shift: 0 },
    { y0: 0.34, c0: "rgba(56, 189, 248, 0.28)", c1: "rgba(129, 140, 248, 0)", speed: -0.5, shift: 2.1 },
    { y0: 0.42, c0: "rgba(192, 132, 252, 0.24)", c1: "rgba(244, 114, 182, 0)", speed: 0.4, shift: 4.0 },
  ];
  const mx = (mouse.x - 0.5) * 90;
  curtains.forEach((c) => {
    for (let x = 0; x <= width; x += 36) {
      const waveY = height * c.y0 + Math.sin(x * 0.0045 + t * c.speed + c.shift) * 55 + (mouse.y - 0.5) * 35;
      const h = 150 + Math.cos(x * 0.008 + t + c.shift) * 55;
      const g = ctx.createLinearGradient(x + mx * 0.3, waveY - h * 0.4, x + mx * 0.3, waveY + h);
      g.addColorStop(0, "rgba(0,0,0,0)");
      g.addColorStop(0.35, c.c0);
      g.addColorStop(1, c.c1);
      ctx.fillStyle = g;
      ctx.fillRect(x - 18, waveY - h * 0.4, 42, h * 1.4);
    }
  });

  // Occasional shooting meteors
  if (Math.random() < 0.035 && meteors.length < 3) {
    meteors.push({ x: Math.random() * width, y: Math.random() * height * 0.35, vx: 11, vy: 5.5, life: 1 });
  }
  for (let i = meteors.length - 1; i >= 0; i -= 1) {
    const m = meteors[i];
    m.x += m.vx;
    m.y += m.vy;
    m.life -= 0.04;
    if (m.life <= 0) {
      meteors.splice(i, 1);
      continue;
    }
    ctx.strokeStyle = `rgba(224, 242, 254, ${m.life})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(m.x, m.y);
    ctx.lineTo(m.x - m.vx * 3.5, m.y - m.vy * 3.5);
    ctx.stroke();
  }
  ctx.restore();
}

function drawMacDrift(t) {
  ctx.fillStyle = "rgba(5, 8, 20, 0.14)";
  ctx.fillRect(0, 0, width, height);

  const windX = (mouse.x - 0.5) * 1.4;
  const windY = (mouse.y - 0.5) * 1.0;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  particles.forEach((p) => {
    const ox = p.x;
    const oy = p.y;
    const angle = Math.sin(p.x * 0.0035 + t * 0.45) * 1.4 + Math.cos(p.y * 0.0035 - t * 0.35) * 1.2 + p.offset * 0.15;
    p.x += Math.cos(angle) * p.speed + windX;
    p.y += Math.sin(angle) * p.speed + windY;
    if (p.x < -10 || p.x > width + 10 || p.y < -10 || p.y > height + 10) {
      p.x = Math.random() * width;
      p.y = Math.random() * height;
      return;
    }
    ctx.strokeStyle = p.color;
    ctx.globalAlpha = 0.65;
    ctx.lineWidth = p.r;
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
  });
  ctx.restore();
}

function drawMacMonterey(t) {
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, "#12062b");
  bg.addColorStop(0.5, "#230b4a");
  bg.addColorStop(1, "#0c0720");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  const waves = [
    { y: 0.32, amp: 52, freq: 0.0022, sp: 0.45, c0: "rgba(124, 58, 237, 0.48)", edge: "rgba(196, 181, 253, 0.45)" },
    { y: 0.44, amp: 60, freq: 0.0019, sp: -0.38, c0: "rgba(192, 38, 211, 0.45)", edge: "rgba(245, 208, 254, 0.45)" },
    { y: 0.56, amp: 54, freq: 0.0025, sp: 0.52, c0: "rgba(236, 72, 153, 0.38)", edge: "rgba(251, 207, 232, 0.40)" },
    { y: 0.68, amp: 46, freq: 0.0021, sp: -0.42, c0: "rgba(79, 70, 229, 0.42)", edge: "rgba(165, 180, 252, 0.35)" },
  ];
  const my = (mouse.y - 0.5) * 45;
  waves.forEach((w, idx) => {
    ctx.beginPath();
    const baseY = height * w.y + my * (0.3 + idx * 0.18);
    ctx.moveTo(0, height);
    for (let x = 0; x <= width; x += 24) {
      const y = baseY + Math.sin(x * w.freq + t * w.sp + idx * 1.4) * w.amp + Math.cos(x * w.freq * 0.5 - t * 0.25) * 20;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(width, height);
    ctx.closePath();
    ctx.fillStyle = w.c0;
    ctx.fill();
    ctx.strokeStyle = w.edge;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  });
}

function drawMacVentura(t) {
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, "#051436");
  bg.addColorStop(0.55, "#0a2257");
  bg.addColorStop(1, "#07112b");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  const petals = [
    { cx: 0.52, cy: 0.46, r: 0.46, c0: "rgba(251, 146, 60, 0.46)", c1: "rgba(249, 115, 22, 0)", sp: 0.35, ph: 0 },
    { cx: 0.42, cy: 0.54, r: 0.42, c0: "rgba(245, 158, 11, 0.38)", c1: "rgba(245, 158, 11, 0)", sp: -0.28, ph: 1.4 },
    { cx: 0.62, cy: 0.38, r: 0.48, c0: "rgba(37, 99, 235, 0.52)", c1: "rgba(37, 99, 235, 0)", sp: 0.32, ph: 2.8 },
    { cx: 0.34, cy: 0.36, r: 0.40, c0: "rgba(56, 189, 248, 0.38)", c1: "rgba(56, 189, 248, 0)", sp: -0.36, ph: 4.1 },
  ];
  const mx = (mouse.x - 0.5) * 70;
  const my = (mouse.y - 0.5) * 55;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  petals.forEach((p, idx) => {
    const x = width * p.cx + Math.sin(t * p.sp + p.ph) * width * 0.08 + mx * (0.35 + idx * 0.1);
    const y = height * p.cy + Math.cos(t * p.sp * 0.9 + p.ph) * height * 0.07 + my * 0.4;
    const rad = Math.max(width, height) * p.r;
    const g = ctx.createRadialGradient(x, y, rad * 0.05, x, y, rad);
    g.addColorStop(0, p.c0);
    g.addColorStop(1, p.c1);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, width, height);
  });
  ctx.restore();
}

function drawMacBigSur(t) {
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, "#0f172a");
  bg.addColorStop(1, "#1e1b4b");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  const blobs = [
    { x: 0.22, y: 0.30, c: "rgba(244, 63, 94, 0.42)", sp: 0.38, ph: 0 },
    { x: 0.72, y: 0.28, c: "rgba(251, 146, 60, 0.40)", sp: -0.32, ph: 1.2 },
    { x: 0.50, y: 0.55, c: "rgba(139, 92, 246, 0.44)", sp: 0.29, ph: 2.4 },
    { x: 0.28, y: 0.72, c: "rgba(56, 189, 248, 0.42)", sp: -0.35, ph: 3.6 },
    { x: 0.78, y: 0.70, c: "rgba(250, 204, 21, 0.30)", sp: 0.33, ph: 4.8 },
  ];
  const mx = (mouse.x - 0.5) * 80;
  const my = (mouse.y - 0.5) * 60;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  blobs.forEach((b, idx) => {
    const x = width * b.x + Math.sin(t * b.sp + b.ph) * width * 0.12 + mx * (0.25 + idx * 0.08);
    const y = height * b.y + Math.cos(t * b.sp * 0.85 + b.ph) * height * 0.10 + my * 0.35;
    const rad = Math.max(width, height) * 0.38;
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    g.addColorStop(0, b.c);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, width, height);
  });
  ctx.restore();
}

function drawMacHello(t) {
  ctx.fillStyle = "rgba(6, 7, 13, 0.16)";
  ctx.fillRect(0, 0, width, height);

  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, "#60a5fa");
  grad.addColorStop(0.35, "#c084fc");
  grad.addColorStop(0.68, "#f472b6");
  grad.addColorStop(1, "#fb923c");

  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.strokeStyle = grad;
  for (let k = 0; k < 3; k += 1) {
    ctx.globalAlpha = 0.52 - k * 0.12;
    ctx.lineWidth = 4 - k * 0.9;
    ctx.beginPath();
    for (let i = 0; i <= 60; i += 1) {
      const p = i / 60;
      const x = width * (0.08 + p * 0.84);
      const y = height * 0.5
        + Math.sin(p * Math.PI * 3 + t * 1.1 + k * 0.7) * height * 0.18
        + Math.cos(p * Math.PI * 2 - t * 0.7) * height * 0.08
        + (mouse.y - 0.5) * 90 * Math.sin(p * Math.PI);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function drawMacPro(t) {
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, "#08090d");
  bg.addColorStop(0.5, "#11131a");
  bg.addColorStop(1, "#07080c");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  const bands = [
    { x: 0.35, y: 0.42, c: "rgba(203, 213, 225, 0.14)", sp: 0.22, ph: 0 },
    { x: 0.65, y: 0.52, c: "rgba(148, 163, 184, 0.13)", sp: -0.18, ph: 1.8 },
    { x: 0.50, y: 0.35, c: "rgba(217, 185, 145, 0.11)", sp: 0.16, ph: 3.4 },
  ];
  const mx = (mouse.x - 0.5) * 90;
  const my = (mouse.y - 0.5) * 60;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  bands.forEach((b, idx) => {
    const x = width * b.x + Math.sin(t * b.sp + b.ph) * width * 0.14 + mx * (0.3 + idx * 0.12);
    const y = height * b.y + Math.cos(t * b.sp * 0.8 + b.ph) * height * 0.10 + my * 0.35;
    const rad = Math.max(width, height) * 0.45;
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    g.addColorStop(0, b.c);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, width, height);
  });
  ctx.restore();
}

function renderFrame(ts) {
  if (!activePreset) return;
  rafId = window.requestAnimationFrame(renderFrame);
  if (document.hidden || isScrolling) return;
  const mobile = IS_MOBILE_DEVICE();
  const idleLimit = mobile ? MOBILE_IDLE_MS : DESKTOP_IDLE_MS;
  const isIdle = Date.now() - lastActivityTs > idleLimit;
  // Smart Power-Saving: always paint the first frame, then freeze on idle / blur / reduced-motion (0% GPU)
  if (renderedInitialFrame && (mobile || PREFERS_REDUCED_MOTION() || !isWindowFocused || isIdle)) {
    return;
  }
  const frameInterval = 1000 / (mobile ? MOBILE_FPS : DESKTOP_FPS);
  if (renderedInitialFrame && ts - lastFrameTs < frameInterval) return;
  lastFrameTs = ts;
  renderedInitialFrame = true;

  mouse.x += (mouse.tx - mouse.x) * 0.1;
  mouse.y += (mouse.ty - mouse.y) * 0.1;

  if (glowEl && mouse.active) {
    glowEl.style.transform = `translate3d(${Math.round(mouse.x * width)}px, ${Math.round(mouse.y * height)}px, 0) translate(-50%, -50%)`;
  }

  const t = ts * 0.001;
  if (useWebGL) {
    glPulse.strength *= 0.92;
    if (glPulse.strength < 0.005) glPulse.strength = 0;
    renderWebGLFrame(t, mouse.x, mouse.y, glPulse.x, glPulse.y, glPulse.strength);
    return;
  }

  if (!ctx) return;
  if (activePreset === "mac-drift") drawMacDrift(t);
  else if (activePreset === "mac-monterey") drawMacMonterey(t);
  else if (activePreset === "mac-ventura") drawMacVentura(t);
  else if (activePreset === "mac-bigsur") drawMacBigSur(t);
  else if (activePreset === "mac-hello") drawMacHello(t);
  else if (activePreset === "mac-pro") drawMacPro(t);
  else if (activePreset === "warp-drive") drawWarpDrive();
  else if (activePreset === "cyber-silk") drawCyberSilk(t);
  else if (activePreset === "galaxy-hole") drawGalaxyHole(t);
  else if (activePreset === "neon-storm") drawNeonStorm();
  else if (activePreset === "quantum-vortex") drawQuantumVortex(t);
  else drawAurora(t);

  drawBursts();
}

function bindListeners() {
  if (listenersBound) return;
  listenersBound = true;
  const markActivity = () => {
    lastActivityTs = Date.now();
    setIframePaused(false);
    if (iframeSuspended && activePreset && HTML_WALLPAPERS[activePreset] && !IS_MOBILE_DEVICE()) {
      iframeSuspended = false;
      startLiveWallpaper(activePreset);
    }
  };
  const scheduleIframeSuspend = () => {
    if (!useIframe || !iframeEl) return;
    if (iframeBlurTimer) window.clearTimeout(iframeBlurTimer);
    iframeBlurTimer = window.setTimeout(() => {
      // Freeze on the current frame instead of unmounting: avoids black flash + WebGPU re-init on return
      if (useIframe && iframeEl && (!isWindowFocused || document.hidden)) {
        setIframePaused(true);
      }
    }, 1500);
  };
  window.addEventListener("focus", () => {
    isWindowFocused = true;
    if (iframeBlurTimer) { window.clearTimeout(iframeBlurTimer); iframeBlurTimer = 0; }
    markActivity();
  }, { passive: true });
  window.addEventListener("blur", () => {
    isWindowFocused = false;
    scheduleIframeSuspend();
  }, { passive: true });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      scheduleIframeSuspend();
    } else {
      if (iframeBlurTimer) { window.clearTimeout(iframeBlurTimer); iframeBlurTimer = 0; }
      markActivity();
    }
  });
  window.addEventListener("keydown", markActivity, { passive: true });
  window.addEventListener("wheel", markActivity, { passive: true });
  // Pause wallpaper repaints during active scroll so GPU backdrop-filter stays locked at 60/120fps
  window.addEventListener("scroll", () => {
    lastActivityTs = Date.now();
    isScrolling = true;
    if (scrollIdleTimer) window.clearTimeout(scrollIdleTimer);
    scrollIdleTimer = window.setTimeout(() => {
      isScrolling = false;
      scrollIdleTimer = 0;
    }, 180);
  }, { capture: true, passive: true });
  window.addEventListener("resize", () => {
    if (!activePreset) return;
    width = window.innerWidth;
    height = window.innerHeight;
    if (useWebGL) {
      resizeWebGLCanvas();
    } else {
      resizeCanvas();
      initParticles(activePreset);
    }
  }, { passive: true });
  const updatePointer = (clientX, clientY) => {
    lastActivityTs = Date.now();
    if (!activePreset || !width || !height) return;
    mouse.tx = clientX / width;
    mouse.ty = clientY / height;
    mouse.active = true;
    if (glowEl) glowEl.style.opacity = "1";
  };
  const triggerPulse = (clientX, clientY) => {
    if (useWebGL && width && height) {
      glPulse.x = clientX / width;
      glPulse.y = clientY / height;
      glPulse.strength = 0.65;
    }
  };
  window.addEventListener("pointermove", (e) => updatePointer(e.clientX, e.clientY), { passive: true });
  window.addEventListener("pointerdown", (e) => {
    if (!activePreset) return;
    updatePointer(e.clientX, e.clientY);
    triggerPulse(e.clientX, e.clientY);
  }, { passive: true });
  window.addEventListener("pointerleave", () => {
    mouse.active = false;
    if (glowEl) glowEl.style.opacity = "0";
  }, { passive: true });
  window.addEventListener("touchstart", (e) => {
    const t = e.touches && e.touches[0];
    if (!t || !activePreset) return;
    updatePointer(t.clientX, t.clientY);
    triggerPulse(t.clientX, t.clientY);
  }, { passive: true });
  window.addEventListener("touchmove", (e) => {
    const t = e.touches && e.touches[0];
    if (t) updatePointer(t.clientX, t.clientY);
  }, { passive: true });
  window.addEventListener("touchend", () => {
    mouse.active = false;
    if (glowEl) glowEl.style.opacity = "0";
  }, { passive: true });
  window.addEventListener("message", (e) => {
    if (!useIframe || !e?.data || e.data.type !== "zmy-wallpaper-fallback") return;
    const fb = typeof e.data.fallback === "string" ? e.data.fallback : "gl-caustics";
    startLiveWallpaper(fb);
  });
}

let iframePaused = false;
let iframeIdleTimer = 0;
function setIframePaused(paused) {
  if (!useIframe || !iframeEl || !iframeEl.contentWindow) return;
  if (paused === iframePaused) return;
  iframePaused = paused;
  try {
    iframeEl.contentWindow.postMessage({ type: "zmy-wallpaper-power", paused, fps: DESKTOP_FPS }, "*");
  } catch {}
}
function ensureIframeIdleWatch() {
  if (iframeIdleTimer) return;
  iframeIdleTimer = window.setInterval(() => {
    if (!useIframe) return;
    if (PREFERS_REDUCED_MOTION() || Date.now() - lastActivityTs > DESKTOP_IDLE_MS) setIframePaused(true);
  }, 2000);
}

function unmountIframe() {
  iframePaused = false;
  useIframe = false;
  if (iframeEl) {
    iframeEl.src = "about:blank";
    iframeEl.remove();
    iframeEl = null;
  }
}

export function startLiveWallpaper(preset) {
  ensureLayer();
  bindListeners();
  const mobile = IS_MOBILE_DEVICE();
  // Smart Power-Saving on mobile: auto-downgrade heavy WebGPU 3D & WebGL shaders to calm 2D gradient
  if (mobile && (HTML_WALLPAPERS[preset] || (preset && preset.startsWith("gl-")))) {
    preset = "mac-drift";
  }
  activePreset = preset;
  width = window.innerWidth;
  height = window.innerHeight;
  useWebGL = false;
  renderedInitialFrame = false;
  iframeSuspended = false;
  lastActivityTs = Date.now();
  unmountIframe();

  const htmlSpec = HTML_WALLPAPERS[preset];
  if (htmlSpec) {
    if (htmlSpec.requiresWebGPU && !navigator.gpu) {
      startLiveWallpaper(htmlSpec.fallback || "gl-caustics");
      return;
    }
    hideWebGLCanvas();
    if (canvasEl) canvasEl.style.display = "none";
    iframeEl = document.createElement("iframe");
    iframeEl.className = "live-wallpaper-iframe";
    iframeEl.setAttribute("aria-hidden", "true");
    iframeEl.setAttribute("tabindex", "-1");
    iframeEl.setAttribute("sandbox", "allow-scripts allow-same-origin");
    iframeEl.src = htmlSpec.src;
    iframeEl.addEventListener("load", () => {
      iframePaused = null;
      setIframePaused(false);
    }, { once: true });
    ensureIframeIdleWatch();
    layerEl.prepend(iframeEl);
    useIframe = true;
    layerEl.style.display = "block";
    window.requestAnimationFrame(() => {
      if (layerEl && activePreset) layerEl.classList.add("is-visible");
    });
    if (glowEl) glowEl.style.opacity = "0";
    document.body.classList.add("has-wallpaper", "has-live-wallpaper");
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    return;
  }

  if (preset && preset.startsWith("gl-") && !isWebGLPreset(preset)) {
    void ensureDynamicShadersLoaded(true).then(() => {
      if (activePreset === preset) startLiveWallpaper(preset);
    });
    return;
  }
  if (isWebGLPreset(preset) && activateWebGLPreset(layerEl, preset)) {
    useWebGL = true;
    if (canvasEl) canvasEl.style.display = "none";
  } else {
    hideWebGLCanvas();
    if (canvasEl) canvasEl.style.display = "block";
    if (isWebGLPreset(preset)) activePreset = "mac-drift";
    resizeCanvas();
    initParticles(activePreset);
  }
  layerEl.style.display = "block";
  window.requestAnimationFrame(() => {
    if (layerEl && activePreset) layerEl.classList.add("is-visible");
  });
  if (glowEl) {
    glowEl.style.setProperty("--live-glow-color", PRESET_GLOW_COLORS[preset] || PRESET_GLOW_COLORS["warp-drive"]);
    glowEl.style.opacity = mouse.active ? "1" : "0";
  }
  document.body.classList.add("has-wallpaper", "has-live-wallpaper");
  if (rafId) window.cancelAnimationFrame(rafId);
  lastFrameTs = 0;
  rafId = window.requestAnimationFrame(renderFrame);
}

export function stopLiveWallpaper() {
  activePreset = "";
  useWebGL = false;
  unmountIframe();
  bursts = [];
  hideWebGLCanvas();
  if (rafId) {
    window.cancelAnimationFrame(rafId);
    rafId = 0;
  }
  if (layerEl) {
    layerEl.classList.remove("is-visible");
    layerEl.style.display = "none";
  }
  document.body.classList.remove("has-live-wallpaper");
}
