// Plain text abbreviations avoid shipping third-party marks.
function providerIdentity(id) {
  if (id === "claude") return ["claude", "Claude", "CL"];
  if (id === "codex") return ["codex", "Codex", "CX"];
  return ["agy", "Antigravity", "AG"];
}

export function vendorLogoSvg(providerId) {
  const [style, name, tag] = providerIdentity(providerId);
  return `<span class="vendor-live-logo ${style}" role="img" aria-label="${name} 执行中" data-tooltip="${name} 执行中">${tag}</span>`;
}

export function vendorBadge3dSvg(providerId) {
  const [style, , tag] = providerIdentity(providerId);
  return `<span class="vendor-ios-icon ${style}" aria-hidden="true">${tag}</span>`;
}
