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
