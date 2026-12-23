const KEY = 'totalmap-collections-v1';
// Keep checkpoints separate from manual diagnostics to prevent whole-state overwrites.
export async function loadCollections() {
  if (globalThis.chrome?.runtime?.id) return (await chrome.storage.local.get(KEY))[KEY] ?? [];
  return [];
}
export async function saveCollection(job) {
  const jobs = await loadCollections();
  const index = jobs.findIndex(value => value.id === job.id);
  if (index === -1) jobs.push(job); else jobs[index] = job;
  await chrome.storage.local.set({ [KEY]: jobs });
}
