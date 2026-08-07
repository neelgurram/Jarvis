// JBus — WebSocket bridge to the JARVIS event bus (salvaged, proven protocol).
// on(pattern, fn): exact topic or prefix wildcard "hologram.*" or "*".
// send(topic, data): publish into the server bus (allowlisted server-side).
// emitLocal(topic, data): client-only events (gestures, face pose, fft).

const listeners = [];
let ws = null;
let queue = [];
let reconnectDelay = 500;

function match(pattern, topic) {
  if (pattern === topic || pattern === "*") return true;
  if (pattern.endsWith(".*")) return topic.startsWith(pattern.slice(0, -1));
  return false;
}

function dispatch(topic, data) {
  for (const { pattern, fn } of listeners) {
    if (match(pattern, topic)) {
      try { fn(data, topic); } catch (e) { console.error(`[JBus] handler ${pattern}`, e); }
    }
  }
}

function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/ws`);

  ws.onopen = () => {
    reconnectDelay = 500;
    dispatch("_link", { up: true });
    // Access code first — the server ignores everything else until authed.
    const pin = sessionStorage.getItem("jarvis.pin");
    if (pin) ws.send(JSON.stringify({ topic: "auth", data: { pin } }));
  };
  ws.onmessage = (ev) => {
    try {
      const { topic, data } = JSON.parse(ev.data);
      if (topic === "auth.result") {
        if (data.ok) {
          queue.forEach((m) => ws.send(m));
          queue = [];
          JBus.send("client.hello", { ua: navigator.userAgent });
        } else {
          sessionStorage.removeItem("jarvis.pin");
        }
      }
      if (topic === "auth.required" && !sessionStorage.getItem("jarvis.pin")) {
        dispatch("_lock", {}); // no stored code — raise the lock screen
      }
      dispatch(topic, data);
    } catch (e) { console.error("[JBus] bad message", e); }
  };
  ws.onclose = () => {
    dispatch("_link", { up: false });
    setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 8000);
  };
  ws.onerror = () => ws.close();
}

// Waking from sleep on iPad: nudge a reconnect immediately.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && ws && ws.readyState === WebSocket.CLOSED) connect();
});

export const JBus = {
  on(pattern, fn) {
    listeners.push({ pattern, fn });
    return () => {
      const i = listeners.findIndex((l) => l.fn === fn);
      if (i >= 0) listeners.splice(i, 1);
    };
  },
  send(topic, data = {}) {
    const msg = JSON.stringify({ topic, data });
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(msg);
    else queue.push(msg);
  },
  tryPin(pin) {
    sessionStorage.setItem("jarvis.pin", pin);
    if (ws && ws.readyState === WebSocket.OPEN)
      ws.send(JSON.stringify({ topic: "auth", data: { pin } }));
  },
  emitLocal: dispatch,
  connect,
};

window.JBus = JBus; // debugging convenience
