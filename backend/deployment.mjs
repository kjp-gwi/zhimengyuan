// The default deployment needs no external services.
export const remoteMount = "";
export function heartbeat(doc) {
  return doc.remoteHeartbeat || doc.probeState?.remoteHeartbeat || null;
}
export function normalizeSummary(input) {
  return input;
}
