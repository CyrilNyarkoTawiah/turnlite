/* IndexedDB stores: corpus (your past papers) + scans (history). Per-device. */
const DB_NAME = "turnlite";
const DB_VERSION = 1;

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("corpus"))
        db.createObjectStore("corpus", { keyPath: "id", autoIncrement: true });
      if (!db.objectStoreNames.contains("scans"))
        db.createObjectStore("scans", { keyPath: "id", autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const out = fn(t.objectStore(store));
    t.oncomplete = () => { db.close(); resolve(out?.result !== undefined ? out.result : out); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}

export const db = {
  async addCorpus(name, text, tokens) {
    return tx("corpus", "readwrite", s => s.add({ name, text, tokens, added_at: Date.now() }));
  },
  async listCorpus() {
    const rows = await tx("corpus", "readonly", s => s.getAll());
    return rows || [];
  },
  async deleteCorpus(id) { return tx("corpus", "readwrite", s => s.delete(id)); },

  async saveScan(scan) { return tx("scans", "readwrite", s => s.add(scan)); },
  async listScans() {
    const rows = (await tx("scans", "readonly", s => s.getAll())) || [];
    return rows.sort((a, b) => b.created_at - a.created_at);
  },
  async getScan(id) { return tx("scans", "readonly", s => s.get(id)); },
  async deleteScan(id) { return tx("scans", "readwrite", s => s.delete(id)); },
};
