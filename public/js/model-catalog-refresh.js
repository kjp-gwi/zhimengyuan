export function createModelCatalogRefresh({ state, readCatalogs, isHidden, render }) {
  let inFlight = false;

  return async function refreshUnavailableModelCatalogs() {
    if (isHidden() || inFlight) return;
    // An account can recover before the estimated reset shown in the composer.
    if (state.providers.length && state.providers.every(provider => provider.models.length)) return;

    inFlight = true;
    try {
      const { providers } = await readCatalogs();
      if (!Array.isArray(providers) || !providers.length) return;
      if (JSON.stringify(providers) === JSON.stringify(state.providers)) return;
      state.providers = providers;
      render();
    } catch {
      // Retain the last catalog until the next visible poll can refresh it.
    } finally {
      inFlight = false;
    }
  };
}
