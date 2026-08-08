# PC Control — JARVIS drives the machine

JARVIS can open the browser, **see** the primary monitor, type on the keyboard,
and move/click the mouse. This is the user's **own** machine and is explicitly
authorized. Anything that changes host state routes through the existing Phase 8
safety layer (on-screen confirmation) before it runs. Screenshots stay **local**
and never leave the box unless `describe_screen` is deliberately invoked.

Owned modules:
- `server/desktop_control.py` — screen feed, typing, mouse, streaming, vision.
- `server/computer_control.py` — apps, folders, files, and the browser tools.
- `client/js/ui/panels/screen.js` — the SCREEN dock panel (what JARVIS sees).
- `/api/screen` route in `server/main.py` — serves the JPEG frame (pin-checked).

---

## Seeing the screen

- **`/api/screen`** (GET, pin-checked) — returns a JPEG of the primary monitor,
  captured via `mss`, downscaled to ~1280 px wide at quality ~60. An `<img>`
  tag can't set headers, so the route also accepts the code as `?pin=<code>`
  (constant-time compare; when no `JARVIS_PIN` is set it's open on the LAN).
  Returns **404** until the first capture has run.

- **`see_screen`** tool `{}` — risk **safe**. Captures a frame and publishes
  `screen.frame {url:"/api/screen?t=<ms>", w, h, ts}` so the SCREEN panel
  refreshes. Local only — the image never leaves the machine.

- **Live stream** — publish the bus command `screen.stream`:
  - `{action:"start", interval?:1.5}` — pushes `screen.frame` every ~1.5 s
    (hard floor 1.0 s; never faster).
  - `{action:"stop"}` — stops the loop.
  - `{action:"once"}` — a single frame (the panel's REFRESH button).
  - Stream state is broadcast as `screen.stream.state {active, interval}`.

- **SCREEN panel** — a dock panel with a live `<img>`, **WATCH** / **STOP**
  (stream), and **REFRESH** (one frame). Opening it grabs a frame immediately;
  closing it stops any active stream (no silent background capture).

---

## Vision (honest, zero-budget)

JARVIS cannot truly *understand* the screen without a vision model.

- **`describe_screen`** tool `{prompt?}` — risk **safe** to invoke, but it is
  the **only** path that sends a screenshot off the machine.
  - If `GEMINI_API_KEY` is set, it POSTs the current frame to Gemini's free
    vision endpoint (`gemini-1.5-flash`) and returns a text description.
  - If **no** key: returns
    `{ok:False, error:"no vision model configured — set GEMINI_API_KEY (free tier) to let JARVIS read the screen"}`.
  - Gemini's free tier is free; the paid-tier case would gate through the budget
    governor (documented; the free tier does not spend).

---

## Input control (all confirmed)

Every input action is registered at risk **system**, so the Phase 8 confirmation
modal fires before the handler runs (routing in `server/tools/__init__.py`).

| Tool | Args | Effect |
|------|------|--------|
| `type_text` | `{text}` | `pyautogui.typewrite` with a small per-char interval |
| `press_keys` | `{keys:[...]}` | `pyautogui.hotkey(*keys)` — e.g. `["ctrl","c"]` |
| `click_at` | `{x,y}` | Click at normalized 0-1 coords (scaled to the screen) |
| `move_mouse` | `{x,y}` | Move to normalized 0-1 coords |

Coordinates are **normalized 0..1** (top-left origin) so they don't depend on
resolution — they scale to the actual screen size at dispatch time.

---

## Browser

In `server/computer_control.py` (safe unless a step submits/purchases):

- **`web_search`** `{query}` — opens a Bing search in a real browser
  (Edge if installed, else the default browser via `os.startfile`).
- **`open_url`** `{url}` / **`browser_open`** `{url}` — open an http/https URL.
- **`browser_search_google`** `{query}` — opens
  `https://www.google.com/search?q=...`.
- **`browser_automate`** `{url, steps}` — **stub**. Deeper in-page automation
  (clicking results, filling forms) is the documented next tier and needs
  Playwright. Until installed it returns
  `{ok:False, error:"Playwright browser automation not yet installed — see docs"}`
  so the capability stays discoverable.

### Next tier: Playwright

To enable real in-page automation later:

```
pip install playwright
python -m playwright install chromium
```

Then flesh out `_browser_automate` to drive a Playwright page (navigate, click
selectors, fill fields). Form submission / purchase steps must be routed through
the safety layer (risk `system` / `purchase`) exactly like the input tools.

---

## Parsing spoken commands

`server/computer_control.py` exports `parse_desktop(text) -> (tool, args, reply)|None`
(pure, never raises). The orchestrator wires it into `conversation.py` later —
this module never edits `conversation.py`. It recognizes:

- "open google" → `browser_open {url:"https://www.google.com"}`
- "search google for X" / "google X" → `browser_search_google {query:"X"}`
- "open `<site>`" (only when it looks like a URL) → `browser_open`
- "take a screenshot" / "what's on my screen" / "look at my screen" → `see_screen`
- "type X" → `type_text {text:"X"}` (confirmed)

The existing `parse_command(text)` still handles apps/folders/file ops.

---

## Safety & kill switch

- **Screenshots are local.** They're held in memory and served only over the
  pin-checked `/api/screen` LAN endpoint. Nothing leaves the machine unless
  `describe_screen` is explicitly used with a key.
- **Input is always confirmed.** `type_text`, `press_keys`, `click_at`,
  `move_mouse` are risk `system` → the confirmation modal fires every time.
- **FAILSAFE kill switch.** `pyautogui.FAILSAFE` is left **on**: slam the mouse
  cursor into any screen corner to instantly abort an in-flight pyautogui
  action (it raises `FailSafeException`, which surfaces as a clean tool error).
- **`desktop_abort`** tool `{}` (and the `desktop.abort` bus command) stop any
  live screen stream and are safe no-ops otherwise.
