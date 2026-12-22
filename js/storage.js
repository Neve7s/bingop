/* localStorage persistence. No accounts, no server: everything lives here. */

const KEY = "bingofriends:v1";
const TAB_KEY = "bingofriends-tab";

function uuid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Per-tab identity: a device id (shared across tabs) plus a tab id kept in
 * sessionStorage. Refreshing the same tab keeps the identity; a new tab is a
 * new player, which makes "open the room twice to test" behave sanely.
 */
function tabClientId(deviceId) {
  try {
    let tab = sessionStorage.getItem(TAB_KEY);
    if (!tab) {
      tab = Math.random().toString(36).slice(2, 10);
      sessionStorage.setItem(TAB_KEY, tab);
    }
    return `${deviceId}:${tab}`;
  } catch {
    return deviceId;
  }
}

export function loadStore() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY) || "{}") || {};
  } catch {
    saved = {};
  }
  const store = {
    name: "",
    deviceId: "",
    sound: true,
    hostRoom: null,
    recent: [],
    ...saved,
  };
  if (!store.deviceId) store.deviceId = uuid();
  store.clientId = tabClientId(store.deviceId);
  saveStore(store);
  return store;
}

export function saveStore(store) {
  try {
    // clientId is tab-scoped: never persist it.
    const { clientId, ...persisted } = store;
    localStorage.setItem(KEY, JSON.stringify(persisted));
  } catch {
    /* storage may be disabled or full; the app keeps working in memory */
  }
  return store;
}
