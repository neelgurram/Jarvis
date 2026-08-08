// Headless verification for the molecule hologram renderer.
// Launches system Chrome headless, loads the throwaway 8021 client, sets the
// auth pin, injects a synthetic methane (and water) molsim.show payload via
// JBus, and reads back window.MolSim state + any page errors over CDP.
//
// Uses only Node built-ins (global WebSocket in Node 24) + child_process — no
// npm installs (zero-budget). Run: node scripts/verify_molsim.mjs
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9333;
const URL = "http://127.0.0.1:8021/";

const userDir = mkdtempSync(join(tmpdir(), "molsim-verify-"));
const chrome = spawn(CHROME, [
  "--headless=new",
  "--disable-gpu",
  "--use-gl=swiftshader", // software WebGL so shaders/meshes actually build
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${userDir}`,
  "--no-first-run",
  "--no-default-browser-check",
  URL,
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cdp() {
  // discover the page target's ws url
  let list;
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json`);
      list = await res.json();
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(250);
  }
  throw new Error("no CDP page target");
}

function makeClient(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const errors = [];
  const ready = new Promise((res, rej) => {
    ws.onopen = res; ws.onerror = () => rej(new Error("ws error"));
  });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
    // capture runtime exceptions + console errors
    if (msg.method === "Runtime.exceptionThrown") {
      errors.push(msg.params?.exceptionDetails?.exception?.description
        || msg.params?.exceptionDetails?.text || "exception");
    }
    if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
      errors.push((msg.params.args || []).map((a) => a.value ?? a.description ?? "").join(" "));
    }
  };
  const send = (method, params = {}) => new Promise((resolve) => {
    const mid = ++id;
    pending.set(mid, resolve);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  const evalJs = async (expression) => {
    const r = await send("Runtime.evaluate", {
      expression, awaitPromise: true, returnByValue: true,
    });
    if (r.result?.exceptionDetails) {
      throw new Error("eval threw: " + JSON.stringify(r.result.exceptionDetails));
    }
    return r.result?.result?.value;
  };
  return { ready, send, evalJs, errors, close: () => ws.close() };
}

const METHANE = {
  label: "Methane CH4",
  animate: "vibrate",
  atoms: [
    { el: "C", x: 0.000, y: 0.000, z: 0.000 },
    { el: "H", x: 0.629, y: 0.629, z: 0.629 },
    { el: "H", x: -0.629, y: -0.629, z: 0.629 },
    { el: "H", x: -0.629, y: 0.629, z: -0.629 },
    { el: "H", x: 0.629, y: -0.629, z: -0.629 },
  ],
  bonds: [
    { a: 0, b: 1, order: 1 }, { a: 0, b: 2, order: 1 },
    { a: 0, b: 3, order: 1 }, { a: 0, b: 4, order: 1 },
  ],
};

const WATER = {
  label: "Water H2O",
  atoms: [
    { el: "O", x: 0.000, y: 0.000, z: 0.000 },
    { el: "H", x: 0.758, y: 0.587, z: 0.000 },
    { el: "H", x: -0.758, y: 0.587, z: 0.000 },
  ],
  bonds: [{ a: 0, b: 1, order: 1 }, { a: 0, b: 2, order: 1 }],
};

// CO2 with double bonds + assemble frames + a malformed bond to prove defense
const CO2 = {
  label: "CO2 assemble",
  animate: "assemble",
  atoms: [
    { el: "O", x: -1.16, y: 0, z: 0 },
    { el: "C", x: 0.00, y: 0, z: 0 },
    { el: "O", x: 1.16, y: 0, z: 0 },
  ],
  bonds: [
    { a: 0, b: 1, order: 2 }, { a: 1, b: 2, order: 2 },
    { a: 9, b: 9, order: 1 },            // out-of-range -> must be skipped
    { a: 0, b: 0, order: 1 },            // self bond -> must be skipped
    null,                               // junk -> must be skipped
  ],
  frames: [
    { atoms: [{ x: -3, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }] },
    { atoms: [{ x: -1.16, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 1.16, y: 0, z: 0 }] },
  ],
};

(async () => {
  let client;
  try {
    const wsUrl = await cdp();
    client = makeClient(wsUrl);
    await client.ready;
    await client.send("Runtime.enable");
    await client.send("Page.enable");

    // wait for the app + molecule module to boot and register window.MolSim
    let booted = false;
    for (let i = 0; i < 60; i++) {
      const has = await client.evalJs("typeof window.MolSim === 'object' && typeof window.JBus === 'object'");
      if (has) { booted = true; break; }
      await sleep(500);
    }
    if (!booted) throw new Error("MolSim/JBus never appeared (module failed to load)");

    // authenticate (server holds bus until authed; emitLocal bypasses server anyway,
    // but set the pin so nothing is gated)
    await client.evalJs(`sessionStorage.setItem('jarvis.pin','5858'); window.JBus.tryPin('5858'); true`);
    await sleep(400);

    const results = {};

    // ---- methane via the real bus path (emitLocal dispatches to JBus.on) ----
    await client.evalJs(`window.JBus.emitLocal('molsim.show', ${JSON.stringify(METHANE)}); true`);
    await sleep(300);
    results.methane = await client.evalJs("({atoms: window.MolSim.atoms, bonds: window.MolSim.bonds})");

    // ---- water ----
    await client.evalJs(`window.JBus.emitLocal('molsim.show', ${JSON.stringify(WATER)}); true`);
    await sleep(300);
    results.water = await client.evalJs("({atoms: window.MolSim.atoms, bonds: window.MolSim.bonds})");

    // ---- CO2 with double bonds + assemble frames + malformed bonds ----
    await client.evalJs(`window.JBus.emitLocal('molsim.show', ${JSON.stringify(CO2)}); true`);
    await sleep(300);
    results.co2 = await client.evalJs("({atoms: window.MolSim.atoms, bonds: window.MolSim.bonds})");
    // let the assemble animation + bond flashes run a few frames
    await sleep(1200);
    results.co2_after_anim_ok = await client.evalJs("typeof window.MolSim.atoms === 'number'");
    // replay must not throw
    await client.evalJs("window.MolSim.replay(); true");
    await sleep(400);

    // ---- defensive: empty + malformed payloads must NOT throw ----
    await client.evalJs("window.JBus.emitLocal('molsim.show', {}); true");
    await client.evalJs("window.JBus.emitLocal('molsim.show', {atoms: []}); true");
    await client.evalJs("window.JBus.emitLocal('molsim.show', {atoms: [{el:'C'}]}); true"); // no coords
    await client.evalJs("window.JBus.emitLocal('molsim.show', null); true");
    await sleep(300);

    // stress mode
    await client.evalJs(`window.JBus.emitLocal('molsim.show', ${JSON.stringify({ ...METHANE, animate: "stress", label: "stress test" })}); true`);
    await sleep(1000);

    // close
    await client.evalJs("window.MolSim.close(); true");
    await sleep(200);
    results.after_close_atoms = await client.evalJs("window.MolSim.atoms");

    // ignore benign network/link errors from the offline throwaway (voice/ollama etc.)
    const realErrors = client.errors.filter((e) =>
      !/Failed to fetch|NetworkError|favicon|sw\.js|serviceWorker|ollama|11434|_link|WebSocket/i.test(e));

    console.log(JSON.stringify({ ok: true, results, pageErrors: realErrors }, null, 2));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, error: String(e?.message || e), pageErrors: client?.errors || [] }, null, 2));
    process.exitCode = 1;
  } finally {
    client?.close?.();
    chrome.kill();
  }
})();
