// LAB — Robotics digital-twin panel (client face of server/lab.py).
// Top-down canvas map driven by "lab.telemetry" / "lab.state": room, obstacles,
// rover with fading trail, pulsing goal ring and dashed intercept line during a
// mission. Clicking the map dispatches the rover. Defensive: no telemetry yet
// draws the empty room with an AWAITING LINK line — the panel never blanks.

import { Panels } from "../shell.js";
import { JBus } from "../../core/bus.js";

/* ---------------- scoped styles ---------------- */
(function injectCss() {
  if (document.getElementById("css-panel-lab")) return;
  const st = document.createElement("style");
  st.id = "css-panel-lab";
  st.textContent = `
  .lab-wrap { display: flex; flex-direction: column; height: 100%; padding: 10px 12px 12px; gap: 8px; }
  .lab-map { position: relative; flex: 1; min-height: 200px; border: 1px solid rgba(77,232,255,0.18);
    border-radius: 6px; overflow: hidden; background: rgba(2,10,20,0.45); cursor: crosshair; }
  .lab-map canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  .lab-hint { position: absolute; right: 8px; bottom: 6px; pointer-events: none;
    font-size: 8px; letter-spacing: 2px; color: var(--text-dim); opacity: 0.75; }
  .lab-controls { display: flex; align-items: center; gap: 8px; }
  .lab-controls .holo-btn { padding: 4px 12px; font-size: 9.5px; }
  .lab-mission { margin-left: auto; font-size: 9.5px; letter-spacing: 1.5px; color: var(--cyan-300);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 55%; }
  .lab-strip { display: flex; gap: 16px; align-items: center; flex-wrap: wrap;
    padding: 7px 10px; border: 1px solid rgba(77,232,255,0.14); border-radius: 5px;
    background: var(--a-faint); }
  .lab-cell { display: flex; align-items: center; gap: 6px; }
  .lab-k { font-family: var(--f-mono); font-size: 8.5px; letter-spacing: 2px; color: var(--text-dim); }
  .lab-v { font-size: 10.5px; color: var(--cyan-300); letter-spacing: 1px; }
  .lab-bar { position: relative; width: 68px; height: 5px; border-radius: 3px;
    background: rgba(77,232,255,0.12); overflow: hidden; }
  .lab-bar-fill { position: absolute; left: 0; top: 0; bottom: 0; width: 0%;
    background: var(--green); box-shadow: 0 0 6px rgba(88,255,177,0.5);
    transition: width 0.25s, background 0.25s; }
  .lab-bar-fill.prog { background: var(--cyan-400); box-shadow: 0 0 6px rgba(77,232,255,0.5); }
  .lab-log { height: 92px; overflow-y: auto; font-size: 9.5px; line-height: 1.55;
    letter-spacing: 0.5px; color: var(--text-dim); padding: 6px 9px;
    border: 1px solid rgba(77,232,255,0.12); border-radius: 5px; background: rgba(2,10,20,0.4); }
  .lab-log .ln { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .lab-log .ln:last-child { color: var(--cyan-300); }
  `;
  document.head.appendChild(st);
})();

/* ---------------- helpers / state ---------------- */
const num = (v, d) => (typeof v === "number" && isFinite(v) ? v : d);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const rootCss = getComputedStyle(document.documentElement);
const tok = (name, fb) => (rootCss.getPropertyValue(name) || "").trim() || fb;
const COL = {
  cyan: tok("--cyan-400", "#4de8ff"),
  cyan3: tok("--cyan-300", "#7cebff"),
  green: tok("--green", "#58ffb1"),
  dim: tok("--text-dim", "#7fb4c9"),
};

let body = null;
let canvas = null;
let ctx = null;
let raf = 0;
let tele = null;          // last telemetry payload
const trail = [];         // last 60 rover positions, room coords

function send(cmd) { JBus.send("lab.command", cmd); }
const q = (sel) => (body ? body.querySelector(sel) : null);
function setF(key, txt) {
  const el = q(`[data-f="${key}"]`);
  if (el && el.textContent !== txt) el.textContent = txt;
}

/* ---------------- coordinate transform ---------------- */
function roomDims() {
  const room = tele && Array.isArray(tele.room) ? tele.room : null;
  const rw = room && num(+room[0], 0) > 0 ? +room[0] : 20;
  const rh = room && num(+room[1], 0) > 0 ? +room[1] : 20;
  return [rw, rh];
}

function view(W, H) {
  const [rw, rh] = roomDims();
  const pad = 16;
  const s = Math.max(0.001, Math.min((W - pad * 2) / rw, (H - pad * 2) / rh));
  const ox = (W - rw * s) / 2;
  const oy = (H - rh * s) / 2;
  return {
    s, rw, rh,
    x: (mx) => ox + mx * s,
    y: (my) => H - oy - my * s,     // room y-up -> canvas y-down
    invX: (px) => (px - ox) / s,
    invY: (py) => (H - oy - py) / s,
  };
}

/* ---------------- drawing ---------------- */
function draw(t) {
  if (!ctx || !canvas || !canvas.isConnected) return;
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth || 2;
  const H = canvas.clientHeight || 2;
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.shadowBlur = 0;
  const v = view(W, H);

  // metre grid (2 m pitch) + room boundary
  ctx.strokeStyle = COL.cyan;
  ctx.lineWidth = 1;
  ctx.globalAlpha = 0.05;
  ctx.beginPath();
  for (let gx = 0; gx <= v.rw; gx += 2) {
    ctx.moveTo(v.x(gx), v.y(0));
    ctx.lineTo(v.x(gx), v.y(v.rh));
  }
  for (let gy = 0; gy <= v.rh; gy += 2) {
    ctx.moveTo(v.x(0), v.y(gy));
    ctx.lineTo(v.x(v.rw), v.y(gy));
  }
  ctx.stroke();
  ctx.globalAlpha = 0.4;
  ctx.strokeRect(v.x(0), v.y(v.rh), v.rw * v.s, v.rh * v.s);

  // obstacles — dim cyan blocks
  const obstacles = tele && Array.isArray(tele.obstacles) ? tele.obstacles : [];
  for (const o of obstacles) {
    if (!Array.isArray(o) || o.length < 4) continue;
    const r = o.map(Number);
    if (!r.every(isFinite)) continue;
    const X = v.x(r[0]);
    const Y = v.y(r[1] + r[3]);
    const Wp = r[2] * v.s;
    const Hp = r[3] * v.s;
    ctx.globalAlpha = 0.1;
    ctx.fillStyle = COL.cyan;
    ctx.fillRect(X, Y, Wp, Hp);
    ctx.globalAlpha = 0.3;
    ctx.strokeRect(X, Y, Wp, Hp);
  }

  // fading trail
  if (trail.length > 1) {
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = COL.cyan3;
    for (let i = 1; i < trail.length; i++) {
      ctx.globalAlpha = 0.55 * (i / trail.length);
      ctx.beginPath();
      ctx.moveTo(v.x(trail[i - 1][0]), v.y(trail[i - 1][1]));
      ctx.lineTo(v.x(trail[i][0]), v.y(trail[i][1]));
      ctx.stroke();
    }
  }

  const rover = tele && tele.rover && typeof tele.rover === "object" ? tele.rover : null;
  const pos = rover && Array.isArray(rover.pos) && rover.pos.length >= 2 ? rover.pos : null;
  const mission = rover && rover.mission && typeof rover.mission === "object" ? rover.mission : null;
  const active = !!(mission && mission.status === "active" &&
    Array.isArray(mission.goal) && mission.goal.length >= 2);

  // mission overlay: dashed intercept line + pulsing goal ring
  if (active) {
    const gX = v.x(num(+mission.goal[0], 0));
    const gY = v.y(num(+mission.goal[1], 0));
    if (pos) {
      ctx.save();
      ctx.setLineDash([5, 5]);
      ctx.lineDashOffset = -(t / 40) % 10;
      ctx.globalAlpha = 0.45;
      ctx.strokeStyle = COL.cyan;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(v.x(num(+pos[0], 0)), v.y(num(+pos[1], 0)));
      ctx.lineTo(gX, gY);
      ctx.stroke();
      ctx.restore();
    }
    const pulse = 7 + Math.sin(t / 260) * 2.5;
    ctx.strokeStyle = COL.green;
    ctx.lineWidth = 1.4;
    ctx.globalAlpha = 0.8;
    ctx.beginPath();
    ctx.arc(gX, gY, pulse, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 0.22;
    ctx.beginPath();
    ctx.arc(gX, gY, pulse + 5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = COL.green;
    ctx.beginPath();
    ctx.arc(gX, gY, 1.6, 0, Math.PI * 2);
    ctx.fill();
  }

  // rover — glowing dart oriented to heading
  if (pos) {
    const rx = v.x(num(+pos[0], 0));
    const ry = v.y(num(+pos[1], 0));
    const hdg = (num(+rover.heading, 0) * Math.PI) / 180;
    ctx.save();
    ctx.translate(rx, ry);
    ctx.rotate(-hdg); // y is flipped on canvas, so headings rotate the other way
    ctx.shadowColor = COL.cyan;
    ctx.shadowBlur = 13;
    ctx.globalAlpha = 0.95;
    ctx.fillStyle = COL.cyan;
    ctx.beginPath();
    ctx.moveTo(8, 0);
    ctx.lineTo(-5.5, 4.8);
    ctx.lineTo(-3, 0);
    ctx.lineTo(-5.5, -4.8);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // empty state — room outline is already up; add the link line
  if (!tele) {
    ctx.globalAlpha = 0.8;
    ctx.fillStyle = COL.dim;
    ctx.font = '10px "Share Tech Mono", monospace';
    ctx.textAlign = "center";
    ctx.fillText("AWAITING LINK — click to dispatch rover", W / 2, H / 2);
    ctx.textAlign = "left";
  }
  ctx.globalAlpha = 1;
}

function loop(t) {
  raf = requestAnimationFrame(loop);
  try { draw(t || performance.now()); }
  catch (e) { console.error("[lab] draw failed", e); }
}

/* ---------------- telemetry strip ---------------- */
function fmtGoal(g) {
  if (!Array.isArray(g) || g.length < 2) return "?, ?";
  return `${num(+g[0], 0).toFixed(1)}, ${num(+g[1], 0).toFixed(1)}`;
}

function updateStrip() {
  if (!body || !body.isConnected) return;
  const rover = tele && tele.rover && typeof tele.rover === "object" ? tele.rover : {};

  const bat = num(rover.battery, null);
  setF("batPct", bat == null ? "--%" : `${Math.round(bat)}%`);
  const batFill = q('[data-f="bat"]');
  if (batFill) {
    const p = bat == null ? 0 : clamp(bat, 0, 100);
    batFill.style.width = `${p}%`;
    batFill.style.background =
      p > 30 ? "var(--green)" : p > 12 ? "var(--amber)" : "var(--red)";
  }

  setF("speed", `${num(rover.speed, 0).toFixed(2)} m/s`);
  setF("heading", `${String(Math.round(num(rover.heading, 0)) % 360).padStart(3, "0")}°`);

  const m = rover.mission && typeof rover.mission === "object" ? rover.mission : null;
  let mtxt = "NO MISSION";
  let prog = 0;
  if (m) {
    const status = String(m.status || "").toUpperCase() || "UNKNOWN";
    prog = clamp(num(m.progress, 0), 0, 100);
    mtxt = status === "ACTIVE" ? `ACTIVE → (${fmtGoal(m.goal)})` : status;
  }
  setF("mission", mtxt);
  setF("progPct", m ? `${Math.round(prog)}%` : "--");
  const progFill = q('[data-f="prog"]');
  if (progFill) {
    progFill.style.width = `${m ? prog : 0}%`;
    progFill.style.background =
      m && m.status === "complete" ? "var(--green)"
      : m && m.status === "aborted" ? "var(--red)"
      : "var(--cyan-400)";
  }

  const logEl = q('[data-f="log"]');
  if (logEl) {
    const lines = Array.isArray(rover.log) ? rover.log.slice(-8) : [];
    logEl.innerHTML = lines.length
      ? lines.map((l) => `<div class="ln">${esc(String(l))}</div>`).join("")
      : '<div class="ln">— telemetry log empty —</div>';
    logEl.scrollTop = logEl.scrollHeight;
  }
}

/* ---------------- bus ---------------- */
function onTele(d) {
  if (!d || typeof d !== "object") return;
  tele = d;
  const p = d.rover && Array.isArray(d.rover.pos) ? d.rover.pos : null;
  if (p && p.length >= 2 && isFinite(+p[0]) && isFinite(+p[1])) {
    const x = +p[0];
    const y = +p[1];
    const last = trail[trail.length - 1];
    const dist = last ? Math.hypot(x - last[0], y - last[1]) : Infinity;
    if (dist > 3) trail.length = 0; // teleport (reset) — old breadcrumbs are noise
    if (!trail.length || dist > 0.02) {
      trail.push([x, y]);
      if (trail.length > 60) trail.shift();
    }
  }
  updateStrip();
}
JBus.on("lab.telemetry", onTele);
JBus.on("lab.state", onTele);

/* ---------------- panel registration ---------------- */
Panels.register({
  id: "lab",
  title: "LAB",
  icon: "⬢",
  order: 5,
  size: [660, 560],
  mount(el) {
    body = el;
    el.innerHTML = `
    <div class="lab-wrap">
      <div class="lab-map">
        <canvas></canvas>
        <div class="lab-hint mono">CLICK MAP TO SET GOAL</div>
      </div>
      <div class="lab-controls">
        <button class="holo-btn danger" data-f="stop">STOP</button>
        <button class="holo-btn" data-f="reset">RESET</button>
        <button class="holo-btn" data-f="ping">PING</button>
        <span class="lab-mission mono" data-f="mission">NO MISSION</span>
      </div>
      <div class="lab-strip">
        <span class="lab-cell"><span class="lab-k">BATT</span>
          <span class="lab-bar"><span class="lab-bar-fill" data-f="bat"></span></span>
          <span class="mono lab-v" data-f="batPct">--%</span></span>
        <span class="lab-cell"><span class="lab-k">SPEED</span>
          <span class="mono lab-v" data-f="speed">0.00 m/s</span></span>
        <span class="lab-cell"><span class="lab-k">HDG</span>
          <span class="mono lab-v" data-f="heading">000°</span></span>
        <span class="lab-cell"><span class="lab-k">PROG</span>
          <span class="lab-bar"><span class="lab-bar-fill prog" data-f="prog"></span></span>
          <span class="mono lab-v" data-f="progPct">--</span></span>
      </div>
      <div class="lab-log mono" data-f="log"><div class="ln">— telemetry log empty —</div></div>
    </div>`;

    canvas = el.querySelector("canvas");
    ctx = canvas.getContext("2d");

    canvas.addEventListener("click", (e) => {
      const rect = canvas.getBoundingClientRect();
      const v = view(rect.width || 2, rect.height || 2);
      const gx = clamp(v.invX(e.clientX - rect.left), 0, v.rw);
      const gy = clamp(v.invY(e.clientY - rect.top), 0, v.rh);
      send({
        action: "start_mission",
        goal: [Math.round(gx * 100) / 100, Math.round(gy * 100) / 100],
      });
    });

    const stopBtn = q('[data-f="stop"]');
    if (stopBtn) stopBtn.addEventListener("click", () => send({ action: "stop" }));
    const resetBtn = q('[data-f="reset"]');
    if (resetBtn) resetBtn.addEventListener("click", () => {
      trail.length = 0;
      send({ action: "reset" });
    });
    const pingBtn = q('[data-f="ping"]');
    if (pingBtn) pingBtn.addEventListener("click", () => send({ action: "telemetry" }));

    updateStrip();
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(loop);
  },
  onOpen() { send({ action: "telemetry" }); },
  onClose() {
    cancelAnimationFrame(raf);
    raf = 0;
    body = canvas = ctx = null;
  },
  onResize() { /* canvas re-fits itself on the next animation frame */ },
});
