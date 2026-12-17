export function resolveEffort(providerMeta, modelId, requestedEffort, fallbackEffort) {
  const detail = (providerMeta?.modelDetails || []).find((m) => m.id === modelId);
  const allowed = (detail?.efforts || []).map((e) => e.value);
  if (allowed.length === 0) return { effort: null, invalid: false };
  if (requestedEffort && !allowed.includes(requestedEffort)) return { effort: null, invalid: true };
  if (requestedEffort) return { effort: requestedEffort, invalid: false };
  if (fallbackEffort && allowed.includes(fallbackEffort)) return { effort: fallbackEffort, invalid: false };
  if (detail?.defaultEffort && allowed.includes(detail.defaultEffort)) return { effort: detail.defaultEffort, invalid: false };
  return { effort: allowed[0], invalid: false };
}

// Only offer a tier the executor advertises for this exact provider and model.
export function modelServiceTiers(provider, model) {
  if (provider !== "codex" && provider !== "claude") return [];
  const tiers = model.serviceTiers ?? model.additionalSpeedTiers;
  const fast = Array.isArray(tiers) && tiers.some(t => (t?.id ?? t) === "priority");
  return fast ? ["default", "priority"] : [];
}

export function validServiceTier(provider, model, tier) {
  if (tier == null) return true;
  const detail = provider?.modelDetails?.find(m => m.id === model);
  return detail?.serviceTiers?.includes(tier) === true;
}
