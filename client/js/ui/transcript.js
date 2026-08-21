// Transcript — right-side subtitle column with fading history + full log drawer.
// Shows chat from every source (typed here, voice via the server pipeline,
// another device) because the server forwards chat.* to all clients.
import { JBus } from "../core/bus.js";

const column = document.getElementById("transcript");
const drawer = document.getElementById("log-drawer");
const logBody = document.getElementById("log-body");
const tierChip = document.getElementById("tier-chip");

const MAX_SUBS = 6;
const MAX_LOG = 200;
let thinkingEl = null;
let lastUserText = "";

function sub(kind, who, text, tier) {
  const el = document.createElement("div");
  el.className = `sub ${kind}`;
  el.innerHTML = `<span class="who">${who}${tier ? `<span class="tier">${tier.toUpperCase()}</span>` : ""}</span>${escapeHtml(text)}`;
  column.appendChild(el);
  while (column.children.length > MAX_SUBS) column.firstChild.remove();
  return el;
}

function logMsg(kind, who, text, tier) {
  const el = document.createElement("div");
  el.className = `log-msg ${kind}`;
  el.innerHTML = `<span class="who">${who}${tier ? ` · ${tier.toUpperCase()}` : ""}</span>${escapeHtml(text)}`;
  logBody.appendChild(el);
  while (logBody.children.length > MAX_LOG) logBody.firstChild.remove();
  logBody.scrollTop = logBody.scrollHeight;
}

function escapeHtml(s) {
  const d = document.createElement("div");
  d.textContent = s ?? "";
  return d.innerHTML;
}

function clearThinking() {
  if (thinkingEl) { thinkingEl.remove(); thinkingEl = null; }
}

export function addUser(text) {
  if (text === lastUserText) return; // our own send echoed back by the server
  lastUserText = text;
  sub("user", "NEEL", text);
  logMsg("user", "NEEL", text);
}

JBus.on("chat.user", (d) => addUser(d.text || ""));
JBus.on("voice.transcript", (d) => {
  lastUserText = d.text || ""; // chat.user for this follows; don't double-render
  sub("user", "NEEL · VOICE", d.text || "");
  logMsg("user", "NEEL · VOICE", d.text || "");
});

JBus.on("chat.thinking", (d) => {
  clearThinking();
  thinkingEl = sub("jarvis thinking", "JARVIS", "");
  thinkingEl.insertAdjacentHTML("beforeend", '<span class="dots"></span>');
  tierChip.classList.toggle("deep", d?.path === "deep");
});

JBus.on("chat.ack", (d) => {
  clearThinking();
  sub("jarvis", "JARVIS", d.text || "", "ack");
  thinkingEl = sub("jarvis thinking", "JARVIS", "");
  thinkingEl.insertAdjacentHTML("beforeend", '<span class="dots"></span>');
});

// A streamed sentence: land it in the transcript the moment it is spoken, so
// the text keeps pace with the voice instead of appearing all at once at the
// end. The first one also clears the thinking dots.
let streamedThisTurn = false;
JBus.on("chat.say", (d) => {
  if (!d?.text) return;
  clearThinking();
  // A holding line is PACING, not content. Counting it as streamed output
  // would make the closing chat.reply suppress itself, so a turn that stalled
  // and then answered in one piece would show "One moment, sir." and nothing
  // else. It is also not written to the conversation log.
  if (!d.filler) streamedThisTurn = true;
  sub(d.filler ? "jarvis filler" : "jarvis", "JARVIS", d.text, d.tier);
});

JBus.on("chat.reply", (d) => {
  clearThinking();
  // Already rendered sentence by sentence — adding the full text here would
  // print the whole answer a second time under the streamed one.
  if (!d.spoken || !streamedThisTurn) sub("jarvis", "JARVIS", d.text || "", d.tier);
  streamedThisTurn = false;
  logMsg("jarvis", "JARVIS", d.text || "", d.tier);
  if (d.tier) {
    tierChip.textContent = d.tier.toUpperCase();
    tierChip.classList.remove("warn", "deep");
    if (d.tier === "offline") tierChip.classList.add("warn");
    if (d.tier === "grok") tierChip.classList.add("deep");
  }
});

document.getElementById("log-btn").onclick = () => drawer.classList.toggle("hidden");

// Typing anywhere (except inputs) focuses the command line — the shell feels alive.
export function initTranscript() {}
