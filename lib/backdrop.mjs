export function buildDailyBackdropSvg(dateStr) {
  let seed = 0;
  for (let i = 0; i < dateStr.length; i++) seed = (seed * 31 + dateStr.charCodeAt(i)) >>> 0;
  const palettes = [
    ["#38bdf8", "#818cf8", "#0ea5e9"], // Ocean Cyan
    ["#f97316", "#fb7185", "#f59e0b"], // Warm Sunset
    ["#34d399", "#2dd4bf", "#38bdf8"], // Emerald Mint
    ["#a78bfa", "#60a5fa", "#c084fc"], // Deep Violet
    ["#60a5fa", "#34d399", "#818cf8"], // Aurora
    ["#f59e0b", "#38bdf8", "#a855f7"], // Triad Studio
    ["#22d3ee", "#6366f1", "#ec4899"], // Cyber Pastel
  ];
  const [c1, c2, c3] = palettes[seed % palettes.length];
  const variant = (seed >>> 3) % 4;
  let pattern = "";
  if (variant === 0) {
    pattern = `
      <path d="M-80 260 Q 280 140 640 280 T 1480 240" fill="none" stroke="${c1}" stroke-width="1.2" opacity="0.55"/>
      <path d="M-80 340 Q 320 210 700 350 T 1480 320" fill="none" stroke="${c2}" stroke-width="1.1" opacity="0.45"/>
      <path d="M-80 430 Q 360 290 740 440 T 1480 410" fill="none" stroke="${c3}" stroke-width="1" opacity="0.35"/>
      <path d="M-80 620 Q 420 500 840 650 T 1480 590" fill="none" stroke="${c1}" stroke-width="1.1" opacity="0.4"/>
      <path d="M-80 720 Q 460 610 880 750 T 1480 700" fill="none" stroke="${c2}" stroke-width="1" opacity="0.3"/>`;
  } else if (variant === 1) {
    pattern = `
      <defs><pattern id="dots" width="36" height="36" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.1" fill="${c1}" opacity="0.45"/></pattern></defs>
      <rect width="1440" height="900" fill="url(#dots)"/>
      <circle cx="1180" cy="180" r="240" fill="none" stroke="${c2}" stroke-width="1.2" opacity="0.35"/>
      <circle cx="1180" cy="180" r="340" fill="none" stroke="${c3}" stroke-width="0.9" opacity="0.22"/>
      <circle cx="220" cy="740" r="220" fill="none" stroke="${c1}" stroke-width="1.1" opacity="0.28"/>`;
  } else if (variant === 2) {
    pattern = `
      <defs><pattern id="grid" width="48" height="48" patternUnits="userSpaceOnUse"><path d="M 48 0 L 0 0 0 48" fill="none" stroke="${c1}" stroke-width="0.6" opacity="0.28"/></pattern></defs>
      <rect width="1440" height="900" fill="url(#grid)"/>
      <line x1="0" y1="820" x2="920" y2="0" stroke="${c2}" stroke-width="1.2" opacity="0.28"/>
      <line x1="420" y1="900" x2="1360" y2="0" stroke="${c3}" stroke-width="1" opacity="0.22"/>`;
  } else {
    pattern = `
      <g stroke="${c1}" stroke-width="0.9" opacity="0.32" fill="none">
        <polyline points="140,180 340,260 560,150 820,290 1120,170 1320,280"/>
        <polyline points="220,660 480,540 760,680 1040,560 1280,690"/>
        <line x1="340" y1="260" x2="480" y2="540"/>
        <line x1="820" y1="290" x2="760" y2="680"/>
        <line x1="1120" y1="170" x2="1040" y2="560"/>
      </g>
      <g fill="${c2}" opacity="0.55">
        <circle cx="140" cy="180" r="3"/><circle cx="340" cy="260" r="3.5"/><circle cx="560" cy="150" r="2.8"/>
        <circle cx="820" cy="290" r="3.5"/><circle cx="1120" cy="170" r="3"/><circle cx="1320" cy="280" r="2.8"/>
        <circle cx="480" cy="540" r="3"/><circle cx="760" cy="680" r="3.2"/><circle cx="1040" cy="560" r="3"/>
      </g>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice">
  <defs>
    <radialGradient id="g1" cx="18%" cy="16%" r="55%"><stop offset="0%" stop-color="${c1}" stop-opacity="0.36"/><stop offset="100%" stop-color="${c1}" stop-opacity="0"/></radialGradient>
    <radialGradient id="g2" cx="84%" cy="82%" r="52%"><stop offset="0%" stop-color="${c2}" stop-opacity="0.32"/><stop offset="100%" stop-color="${c2}" stop-opacity="0"/></radialGradient>
    <radialGradient id="g3" cx="62%" cy="22%" r="42%"><stop offset="0%" stop-color="${c3}" stop-opacity="0.22"/><stop offset="100%" stop-color="${c3}" stop-opacity="0"/></radialGradient>
  </defs>
  <rect width="1440" height="900" fill="url(#g1)"/>
  <rect width="1440" height="900" fill="url(#g2)"/>
  <rect width="1440" height="900" fill="url(#g3)"/>
  ${pattern}
</svg>`;
}
