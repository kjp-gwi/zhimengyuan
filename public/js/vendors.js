export function vendorLogoSvg(providerId) {
  if (providerId === "claude") {
    return `<span class="vendor-live-logo claude" role="img" aria-label="Claude 执行中" data-tooltip="Claude 执行中"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 1.5l1.9 6.6 6.1-3.1-3.1 6.1 6.6 1.9-6.6 1.9 3.1 6.1-6.1-3.1L12 22.5l-1.9-6.6-6.1 3.1 3.1-6.1L.5 12l6.6-1.9-3.1-6.1 6.1 3.1z"/></svg></span>`;
  }
  if (providerId === "codex") {
    return `<span class="vendor-live-logo codex" role="img" aria-label="Codex 执行中" data-tooltip="Codex 执行中"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2.5a4.5 4.5 0 0 1 4.5 4.5v5"/><path d="M20.2 7.2a4.5 4.5 0 0 1-1.6 6.1l-4.3 2.5"/><path d="M20.2 16.8a4.5 4.5 0 0 1-6.1 1.6L9.8 16"/><path d="M12 21.5a4.5 4.5 0 0 1-4.5-4.5v-5"/><path d="M3.8 16.8a4.5 4.5 0 0 1 1.6-6.1l4.3-2.5"/><path d="M3.8 7.2a4.5 4.5 0 0 1 6.1-1.6L14.2 8"/></svg></span>`;
  }
  if (providerId !== "agy" && providerId !== "antigravity") {
    return '<span class="vendor-live-logo" role="img" aria-label="执行中" data-tooltip="执行中">●</span>';
  }
  return `<span class="vendor-live-logo agy" role="img" aria-label="Antigravity 执行中" data-tooltip="Antigravity 执行中"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2c.7 5.2 4.8 9.3 10 10-5.2.7-9.3 4.8-10 10-.7-5.2-4.8-9.3-10-10 5.2-.7 9.3-4.8 10-10z"/></svg></span>`;
}

export function vendorBadge3dSvg(providerId) {
  if (providerId === "claude") {
    return `<span class="vendor-ios-icon claude" aria-hidden="true"><svg viewBox="0 0 24 24" fill="#FFFFFF"><path d="M17.304 3.541l-3.672 6.898 5.297-3.443a.85.85 0 0 1 1.175.252.85.85 0 0 1-.252 1.175l-5.647 3.67 6.942-.67a.85.85 0 0 1 .928.764.85.85 0 0 1-.764.928l-6.643.64 5.915 2.752a.85.85 0 0 1 .412 1.13.85.85 0 0 1-1.13.412l-6.256-2.91 3.505 5.47a.85.85 0 0 1-.258 1.174.85.85 0 0 1-1.174-.258l-3.683-5.747-.83 6.82a.85.85 0 0 1-.946.74.85.85 0 0 1-.74-.946l.857-7.04-5.174 4.19a.85.85 0 0 1-1.196-.126.85.85 0 0 1 .126-1.196l5.357-4.339-6.912.92a.85.85 0 0 1-.955-.731.85.85 0 0 1 .731-.955l6.87-.914-5.94-3.13a.85.85 0 0 1-.357-1.148.85.85 0 0 1 1.148-.357l6.068 3.197-3.164-6.066a.85.85 0 0 1 .36-1.147.85.85 0 0 1 1.147.36l3.236 6.205 1.144-6.918a.85.85 0 0 1 .978-.7.85.85 0 0 1 .7.978l-1.116 6.748 3.694-6.94a.85.85 0 0 1 1.15-.35.85.85 0 0 1 .35 1.15z"/></svg></span>`;
  }
  if (providerId === "codex") {
    return `<span class="vendor-ios-icon codex" aria-hidden="true"><svg viewBox="0 0 24 24" fill="#FFFFFF"><path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023l-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365l2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5z"/></svg></span>`;
  }
  if (providerId !== "agy" && providerId !== "antigravity") {
    return '<span class="vendor-ios-icon" aria-hidden="true">↻</span>';
  }
  return `<span class="vendor-ios-icon agy" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><defs><linearGradient id="ios-gemini-grad" x1="2" y1="22" x2="22" y2="2" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#4285F4"/><stop offset="36%" stop-color="#5B86E5"/><stop offset="68%" stop-color="#9B72CB"/><stop offset="100%" stop-color="#D96570"/></linearGradient></defs><path d="M12 1.8c.55 5.45 4.75 9.65 10.2 10.2-5.45.55-9.65 4.75-10.2 10.2-.55-5.45-4.75-9.65-10.2-10.2 5.45-.55 9.65-4.75 10.2-10.2z" fill="url(#ios-gemini-grad)"/></svg></span>`;
}
