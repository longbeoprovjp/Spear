// Spear demo: the app keeps its chats and keys in IndexedDB. Every visit gets databases of its own, so a
// reload starts over and two tabs don't get in each other's way. The ones from earlier visits are deleted.
const PREFIX = 'spear-demo-';

export function freshStorage() {
  const visit = `${PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}-`;
  const proto = IDBFactory.prototype;
  const { open, deleteDatabase } = proto;
  window.indexedDB
    .databases?.()
    .then((all) => all.forEach(({ name }) => name?.startsWith(PREFIX) && !name.startsWith(visit) && deleteDatabase.call(window.indexedDB, name)))
    .catch(() => undefined);
  proto.open = function openForVisit(name: string, version?: number) {
    return open.call(this, visit + name, version);
  };
  proto.deleteDatabase = function deleteForVisit(name: string) {
    return deleteDatabase.call(this, visit + name);
  };
}
