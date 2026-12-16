// Shared, bounded Warm Editorial Prism feedback; no framework or persistent animation loop.
const motion = () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const fine = () => window.matchMedia('(hover: hover) and (pointer: fine)').matches;
const controls = 'button:not(:disabled), [role="button"]:not([aria-disabled="true"]), [role="tab"], .rail-btn, .filebtn, .qnav a';
const surfaces = `${controls}, .composer-card, .quota-card, .quota-item, .thread-item, .wd-card, .quick-start-card, .quick-start-chip, .template-card, .zmy-card, .cards > *, .focusbox`;
let initialized = false, active = null, pending = null, frame = 0, layer;
const particles = new Set();
const presses = new Set();

export function burstNeon(x, y, count = 8) {
  if (!motion() || document.hidden || particles.size >= 48) return;
  if (!layer) {
    layer = document.createElement('div');
    layer.className = 'hud-particle-layer';
    layer.setAttribute('aria-hidden', 'true');
    layer.dataset.i18nIgnore = '';
    layer.setAttribute('popover', 'manual');
    document.body.append(layer);
  }
  if (typeof layer.showPopover === 'function' && !layer.matches(':popover-open')) layer.showPopover();
  const palette = document.documentElement.dataset.theme === 'light'
    ? ['#c4623f', '#d97757', '#e6b89c']
    : ['#d97757', '#e8a87c', '#f5e6d3'];
  const available = Math.min(count, 48 - particles.size);
  for (let i = 0; i < available; i++) {
    const star = document.createElement('i');
    star.className = 'hud-star';
    star.style.left = `${x}px`; star.style.top = `${y}px`;
    star.style.background = palette[i % palette.length];
    star.style.color = palette[i % palette.length];
    layer.append(star); particles.add(star);
    const angle = Math.PI * 2 * i / count, distance = 20 + Math.random() * 28;
    const animation = star.animate([
      { transform: 'translate(-50%, -50%) scale(.4)', opacity: 0 },
      { opacity: 1, offset: .15 },
      { transform: `translate(${Math.cos(angle) * distance}px, ${Math.sin(angle) * distance}px) scale(0) rotate(120deg)`, opacity: 0 },
    ], { duration: 480 + Math.random() * 160, easing: 'cubic-bezier(.16,1,.3,1)' });
    const clean = () => {
      star.remove(); particles.delete(star);
      if (!particles.size && typeof layer.hidePopover === 'function' && layer.matches(':popover-open')) layer.hidePopover();
    };
    animation.finished.then(clean, clean);
  }
}
function clear() {
  active?.classList.remove('is-hud-hover'); active = null;
  pending = null; cancelAnimationFrame(frame); frame = 0;
}
export function initPointerFx() {
  if (initialized) return;
  initialized = true;
  window.addEventListener('pointermove', e => {
    if (!fine() || !motion() || e.pointerType === 'touch') return;
    pending = e;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const event = pending; pending = null;
      const el = event.target.closest?.(surfaces);
      if (active !== el) { active?.classList.remove('is-hud-hover'); active = el; }
      if (!el) return;
      if (!el.querySelector(':scope > .hud-edge')) {
        if (getComputedStyle(el).position === 'static') el.classList.add('hud-anchor');
        const edge = document.createElement('span');
        edge.className = 'hud-edge'; edge.setAttribute('aria-hidden', 'true'); edge.dataset.i18nIgnore = '';
        el.append(edge);
      }
      const r = el.getBoundingClientRect();
      el.style.setProperty('--spot-x', `${event.clientX - r.left}px`);
      el.style.setProperty('--spot-y', `${event.clientY - r.top}px`);
      el.classList.add('is-hud-hover');
    });
  }, { passive: true });
  document.addEventListener('click', e => {
    const el = e.target.closest?.(controls);
    if (!el || !motion()) return;
    const r = el.getBoundingClientRect();
    burstNeon(e.detail ? e.clientX : r.left + r.width / 2, e.detail ? e.clientY : r.top + r.height / 2, 6);
    const press = el.animate([{ scale: '1' }, { scale: '.94', offset: .25 }, { scale: '1.035', offset: .65 }, { scale: '1' }], { duration: 320, easing: 'ease-out' });
    presses.add(press);
    const clean = () => presses.delete(press);
    press.finished.then(clean, clean);
  });
  window.addEventListener('blur', clear);
  document.documentElement.addEventListener('pointerleave', clear);
  window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => {
    clear();
    if (!motion()) {
      for (const star of particles) for (const a of star.getAnimations()) a.cancel();
      for (const press of presses) press.cancel();
    }
  });
}
