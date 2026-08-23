// Dropzone (Phase 25) — drag any image onto the window, or paste one (Ctrl+V),
// and JARVIS hologramizes it: the server strips the background locally and
// pushes "hologram.load" over the bus, so the cutout projects on every screen.
// Pure additive UI: no other module depends on this file.

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

/* ---------- overlay ---------- */
let style = document.getElementById("dropzone-style");
if (!style) {
  style = document.createElement("style");
  style.id = "dropzone-style";
  style.textContent = `
  #dropzone-overlay {
    position: fixed; inset: 0; z-index: 400; display: none;
    align-items: center; justify-content: center; pointer-events: none;
    background: rgba(2, 6, 16, 0.72); backdrop-filter: var(--glass-blur);
  }
  #dropzone-overlay.show { display: flex; }
  #dropzone-overlay .dz-frame {
    border: 1px dashed var(--cyan-400); border-radius: 12px;
    padding: 52px 72px; text-align: center; background: var(--a-faint);
    box-shadow: 0 0 46px var(--a-glow), inset 0 0 26px var(--a-fill);
    animation: dz-pulse 1.6s ease-in-out infinite;
  }
  #dropzone-overlay .dz-title {
    font-family: var(--f-display); font-size: 26px; letter-spacing: 9px;
    color: var(--cyan-200); text-shadow: 0 0 20px var(--a-glow);
  }
  #dropzone-overlay .dz-sub {
    margin-top: 14px; font-family: var(--f-mono); font-size: 11px;
    letter-spacing: 3px; color: var(--text-dim);
  }
  @keyframes dz-pulse {
    0%, 100% { box-shadow: 0 0 46px var(--a-glow), inset 0 0 26px var(--a-fill); }
    50% { box-shadow: 0 0 20px var(--a-border), inset 0 0 10px var(--a-faint); }
  }`;
  document.head.appendChild(style);
}

const overlay = document.createElement("div");
overlay.id = "dropzone-overlay";
overlay.innerHTML = `
  <div class="dz-frame">
    <div class="dz-title">RELEASE TO HOLOGRAMIZE</div>
    <div class="dz-sub">IMAGE &nbsp;&rarr;&nbsp; BACKGROUND REMOVAL &nbsp;&rarr;&nbsp; PROJECTION</div>
  </div>`;
document.body.appendChild(overlay);

/* ---------- drag and drop ---------- */
// dragenter/dragleave fire for every child element crossed — track depth so
// the overlay doesn't flicker, and reset it hard on drop or window blur.
let dragDepth = 0;

function dragHasFiles(e) {
  const types = e.dataTransfer?.types;
  if (!types) return false;
  return Array.prototype.includes.call(types, "Files");
}

function hideOverlay() {
  dragDepth = 0;
  overlay.classList.remove("show");
}

addEventListener("dragenter", (e) => {
  if (!dragHasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  overlay.classList.add("show");
});
addEventListener("dragover", (e) => {
  if (dragHasFiles(e)) e.preventDefault(); // required, or the browser navigates
});
addEventListener("dragleave", (e) => {
  if (!dragHasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) overlay.classList.remove("show");
});
addEventListener("drop", (e) => {
  if (!dragHasFiles(e)) return;
  e.preventDefault();
  hideOverlay();
  const file = pickImageFile(e.dataTransfer?.files);
  if (file) upload(file);
  else window.toast?.("warn", "That drop had no image file in it.");
});
addEventListener("blur", hideOverlay);

function pickImageFile(files) {
  for (const f of files || []) {
    if (f && (f.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name || ""))) {
      return f;
    }
  }
  return null;
}

/* ---------- paste (Ctrl+V a screenshot or copied image) ---------- */
addEventListener("paste", (e) => {
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) {
        e.preventDefault();
        upload(file, file.name || "pasted image");
        return;
      }
    }
  }
});

/* ---------- upload ---------- */
let busy = false;

function toBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result || "");
      const i = url.indexOf(",");
      if (i >= 0) resolve(url.slice(i + 1));
      else reject(new Error("unreadable file"));
    };
    reader.onerror = () => reject(reader.error || new Error("read failed"));
    reader.readAsDataURL(file);
  });
}

async function upload(file, fallbackName) {
  if (!file) return;
  if (busy) {
    window.toast?.("warn", "Still hologramizing the previous image — one moment.");
    return;
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    window.toast?.("warn", "Image too large to hologramize (20 MB max).");
    return;
  }
  const name = file.name || fallbackName || "image";
  busy = true;
  window.toast?.("info", `Hologramizing ${name} — removing background…`, 9000);
  try {
    const data = await toBase64(file);
    const res = await fetch("/api/image2holo", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-jarvis-pin": sessionStorage.getItem("jarvis.pin") || "",
      },
      body: JSON.stringify({ name, data }),
    });
    let body = null;
    try { body = await res.json(); } catch { /* non-JSON error page */ }
    if (!res.ok) {
      window.toast?.("error", body?.error
        ? `Hologramize failed: ${body.error}`
        : `Hologramize failed (HTTP ${res.status}).`);
      return;
    }
    // Success path is server-driven: it publishes hologram.load on the bus,
    // which projects the cutout here and on every other connected display.
    if (body && body.bg_removed === false) {
      window.toast?.("warn", "Background removal is offline — projected the raw image.");
    }
  } catch (err) {
    console.error("[dropzone] upload failed", err);
    window.toast?.("error", "Couldn't reach JARVIS to hologramize that image.");
  } finally {
    busy = false;
  }
}
