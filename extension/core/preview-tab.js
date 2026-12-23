export async function openCuisinePreview(api, active = true) {
  const url = api.runtime.getURL('cuisine.html');
  const previous = (await api.tabs.query({})).find(tab => tab.url === url || tab.pendingUrl === url);
  if (!previous) return api.tabs.create({ url, active });
  if (active) {
    await api.tabs.update(previous.id, { active: true });
    await api.windows.update(previous.windowId, { focused: true });
  }
}
