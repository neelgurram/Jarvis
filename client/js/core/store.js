// Tiny persisted key-value store (panel positions, toggles, quality tier).

const KEY = "jarvis.store.v1";
let data = {};
try { data = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { data = {}; }

let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { /* full/private */ }
  }, 200);
}

export const Store = {
  get(key, fallback = null) {
    return key in data ? data[key] : fallback;
  },
  set(key, value) {
    data[key] = value;
    persist();
  },
};
