// JBus — WebSocket bridge to the JARVIS event bus. Global: window.JBus
// JBus.on(topic, fn) supports exact topics or prefix wildcards ("hologram.*").
// JBus.send(topic, data) publishes into the server-side bus.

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
    queue.forEach((m) => ws.send(m));
    queue = [];
    JBus.send("client.hello", { ua: navigator.userAgent });
  };
  ws.onmessage = (ev) => {
    try {
      const { topic, data } = JSON.parse(ev.data);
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
  emitLocal: dispatch, // client-side-only events (gestures -> panels)
};

window.JBus = JBus;
connect();
