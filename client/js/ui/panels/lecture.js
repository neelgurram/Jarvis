// CLASS — the live lecture assistant.
//
// Audio is transcribed continuously on the host by local Whisper (it never
// leaves the machine). This panel adds the second half: pointing a camera at
// the board so JARVIS can READ it, plus a live view of the notes as they are
// understood and a study summary at the end.
//
// Recording is explicit and visible: nothing captures until you press RECORD,
// a red indicator stays up the whole time, and stopping is one click (or
// "stop taking notes" by voice, which is handled server-side so it works when
// your hands are busy).
//
// The camera is separate from recording and off by default — audio alone works
// fine. Turn it on only when there is something written worth reading.

import { Panels } from "../shell.js";
import { JBus } from "../../core/bus.js";

/* ---------------- scoped styles ---------------- */
(function injectCss() {
  if (document.getElementById("css-panel-lecture")) return;
  const st = document.createElement("style");
  st.id = "css-panel-lecture";
  st.textContent = `
  .lec-wrap { padding: 12px 14px 14px; display: flex; flex-direction: column; gap: 9px; height: 100%; }
  .lec-head { display: flex; align-items: center; gap: 9px; border-bottom: 1px solid rgba(77,232,255,0.14);
    padding-bottom: 7px; }
  .lec-btn { font-family: var(--f-display); font-size: 8.5px; letter-spacing: 2px; cursor: pointer;
    border-radius: 3px; padding: 4px 10px; background: var(--a-faint);
    border: 1px solid rgba(77,232,255,0.3); color: var(--cyan-300); transition: all .2s; }
  .lec-btn:hover { background: rgba(77,232,255,0.14); }
  .lec-btn.rec { color: var(--red); border-color: rgba(255,93,108,0.45); background: rgba(255,93,108,0.08); }
  .lec-btn.on { background: rgba(255,93,108,0.22); color: #fff; }
  .lec-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--red);
    animation: lec-pulse 1.2s ease-in-out infinite; flex: 0 0 auto; }
  @keyframes lec-pulse { 50% { opacity: .25; } }
  .lec-meta { font-family: var(--f-mono); font-size: 9.5px; letter-spacing: 1px; color: var(--text-dim);
    margin-left: auto; text-align: right; }
  .lec-body { flex: 1; min-height: 0; display: flex; gap: 10px; }
  .lec-notes { flex: 1; min-width: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; }
  .lec-sec { border-left: 2px solid rgba(77,232,255,0.34); padding-left: 8px; }
  .lec-topic { font-family: var(--f-display); font-size: 9px; letter-spacing: 2px; color: var(--cyan-400);
    margin-bottom: 3px; }
  .lec-pt { font-size: 11px; color: var(--text); line-height: 1.45; margin: 1px 0; }
  .lec-pt::before { content: "— "; color: var(--text-dim); }
  .lec-term { font-size: 10.5px; color: var(--cyan-200); line-height: 1.4; }
  .lec-todo { font-size: 11px; color: var(--amber); line-height: 1.45; }
  .lec-todo::before { content: "! "; }
  .lec-side { flex: 0 0 172px; display: flex; flex-direction: column; gap: 7px; }
  .lec-cam { width: 100%; aspect-ratio: 4/3; border-radius: 4px; background: #04101f;
    border: 1px solid rgba(77,232,255,0.2); object-fit: cover; }
  .lec-cam.hidden { display: none; }
  .lec-board { font-size: 9.5px; color: var(--text-dim); line-height: 1.4; overflow-y: auto;
    max-height: 130px; white-space: pre-wrap; border-top: 1px solid rgba(77,232,255,0.12);
    padding-top: 5px; }
  .lec-empty { font-size: 10.5px; color: var(--text-dim); line-height: 1.5; padding: 12px 2px; }
  `;
  document.head.appendChild(st);
})();

let body = null;
let state = { recording: false, title: "", elapsed_s: 0, words: 0, notes: [], board: [] };
let camStream = null, camTimer = null, video = null;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const mmss = (s) => {
  const m = Math.floor((s || 0) / 60), sec = Math.floor((s || 0) % 60);
  return `${m}:${String(sec).padStart(2, "0")}`;
};

function render() {
  if (!body) return;
  const rec = body.querySelector('[data-f="rec"]');
  const dot = body.querySelector('[data-f="dot"]');
  const meta = body.querySelector('[data-f="meta"]');
  const notes = body.querySelector('[data-f="notes"]');
  const board = body.querySelector('[data-f="board"]');
  if (!rec) return;

  rec.textContent = state.recording ? "STOP" : "RECORD";
  rec.classList.toggle("on", !!state.recording);
  dot.style.display = state.recording ? "" : "none";
  meta.textContent = state.recording || state.words
    ? `${esc(state.title || "")}  ${mmss(state.elapsed_s)}  ${state.words} words`
    : "";

  if (!state.notes?.length) {
    notes.innerHTML = `<div class="lec-empty">Press RECORD when class starts, or say
      "take notes". Speech is transcribed on this machine by the local model.<br><br>
      Turn on CAMERA and point it at the board when something is written up —
      JARVIS reads it and folds it into the notes.<br><br>
      Say "mark that" to flag a moment, and "stop taking notes" at the end for a
      study summary.</div>`;
  } else {
    notes.innerHTML = state.notes.map((n) => `
      <div class="lec-sec">
        ${n.topic ? `<div class="lec-topic">${esc(n.topic).toUpperCase()}</div>` : ""}
        ${(n.points || []).map((p) => `<div class="lec-pt">${esc(p)}</div>`).join("")}
        ${(n.terms || []).map((t) => `<div class="lec-term"><b>${esc(t.term)}</b> — ${esc(t.definition)}</div>`).join("")}
        ${(n.formulas || []).map((f) => `<div class="lec-term mono">${esc(f)}</div>`).join("")}
        ${(n.todo || []).map((t) => `<div class="lec-todo">${esc(t)}</div>`).join("")}
      </div>`).join("");
    notes.scrollTop = notes.scrollHeight;
  }
  board.textContent = (state.board || []).slice(-1)[0] || "";
}

/* ---------------- camera: read the board ---------------- */
async function startCam() {
  if (camStream) return true;
  try {
    camStream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 960 }, facingMode: "environment" },
      audio: false,
    });
  } catch (e) {
    window.toast?.("warn", "Camera unavailable: " + (e?.message || e));
    return false;
  }
  video.srcObject = camStream;
  video.classList.remove("hidden");
  await video.play().catch(() => {});
  // A board changes slowly; one read a minute is plenty and keeps the free
  // vision quota for the rest of the day.
  camTimer = setInterval(sendFrame, 60000);
  setTimeout(sendFrame, 2500);
  return true;
}

function stopCam() {
  if (camTimer) { clearInterval(camTimer); camTimer = null; }
  if (camStream) { camStream.getTracks().forEach((t) => t.stop()); camStream = null; }
  if (video) { video.srcObject = null; video.classList.add("hidden"); }
}

function sendFrame() {
  if (!camStream || !video?.videoWidth || !state.recording) return;
  const c = document.createElement("canvas");
  const w = 1024;
  c.width = w;
  c.height = Math.round(video.videoHeight * (w / video.videoWidth));
  c.getContext("2d").drawImage(video, 0, 0, c.width, c.height);
  const b64 = c.toDataURL("image/jpeg", 0.72).split(",")[1];
  if (b64) JBus.send("lecture.frame", { jpeg_b64: b64 });
}

/* ---------------- bus ---------------- */
JBus.on("lecture.state", (d) => {
  if (!d || typeof d !== "object") return;
  state = { ...state, ...d };
  if (!state.recording) stopCam();
  render();
});
JBus.on("lecture.saved", (d) => {
  window.toast?.("info", "Notes saved: " + (d?.path || "").split(/[\\/]/).pop());
});

/* ---------------- panel ---------------- */
Panels.register({
  id: "lecture",
  title: "CLASS",
  icon: "▤",
  order: 9,
  size: [660, 470],
  mount(el) {
    body = el;
    el.innerHTML = `
    <div class="lec-wrap">
      <div class="lec-head">
        <span class="lec-dot" data-f="dot" style="display:none"></span>
        <button class="lec-btn rec" data-f="rec">RECORD</button>
        <button class="lec-btn" data-f="cam">CAMERA</button>
        <button class="lec-btn" data-f="mark">MARK</button>
        <button class="lec-btn" data-f="sum">SUMMARY</button>
        <span class="lec-meta mono" data-f="meta"></span>
      </div>
      <div class="lec-body">
        <div class="lec-notes" data-f="notes"></div>
        <div class="lec-side">
          <video class="lec-cam hidden" data-f="video" muted playsinline></video>
          <div class="lec-board mono" data-f="board"></div>
        </div>
      </div>
    </div>`;

    video = el.querySelector('[data-f="video"]');
    el.querySelector('[data-f="rec"]').onclick = () => {
      JBus.send("lecture.command", { action: state.recording ? "stop" : "start" });
    };
    el.querySelector('[data-f="cam"]').onclick = async (e) => {
      if (camStream) { stopCam(); e.target.classList.remove("on"); return; }
      if (!state.recording) {
        window.toast?.("warn", "Start recording first, sir.");
        return;
      }
      if (await startCam()) e.target.classList.add("on");
    };
    el.querySelector('[data-f="mark"]').onclick = () =>
      JBus.send("lecture.command", { action: "mark" });
    el.querySelector('[data-f="sum"]').onclick = () =>
      JBus.send("lecture.command", { action: "summary" });
    render();
  },
  onOpen() { JBus.send("lecture.command", { action: "state" }); },
  onClose() { body = null; },   // camera keeps running: closing the panel must
                                 // not silently stop capturing a live class
});
