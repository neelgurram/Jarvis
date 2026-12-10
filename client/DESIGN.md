# JARVIS client design

The visual language of the JARVIS client. It applies the shared principles in
`Projects/DESIGN_PRINCIPLES.md` inside JARVIS's own identity: holographic,
futuristic, dark, cyan.

**The product is the orb and the command bar.** Everything else is quieter,
solid where you read it, and lights up only for real state.

## Where it lives

| File | Role |
|---|---|
| `css/tokens.css` | Every token: colour ramps, the three text tones, radii, surfaces, shadows, the accent button. The `SOLAR` theme overrides the same names. |
| `css/base.css` | Layout zones, stage chrome, motion vocabulary. Unchanged structure. |
| `css/design.css` | The design layer. It loads after `base.css` and restyles the shell without touching any selector the JS depends on. |
| `js/ui/icons.js` | The one icon set: inline SVG, 24 px grid, 1.6 stroke, `currentColor`. Used by the dock, panel title bars, the lock pad and the confirm dialog. |

Component CSS that JS injects (`hud.js`, `lock.js`, `gesture-key.js`) uses the
same tokens.

## Tokens

### Text: three tones, nothing else

| Token | Value (ICE) | Use |
|---|---|---|
| `--text-1` | `#e8f6fb` | What you read: replies, panel content, active titles |
| `--text-2` | `#9fb9c5` (about 62%) | Your own lines, labels, secondary controls |
| `--text-3` | `#647d89` (about 40%) | Eyebrows, hints, resting chrome |

The legacy names `--text`, `--text-dim` and `--text-mute` point at these, so
inline panel styles fall onto the same ramp.

### Type

| Token | Face | Use |
|---|---|---|
| `--f-text` | Segoe UI Variable / system sans | Anything you read: transcript, log, toasts, panel prose, the input |
| `--f-ui` | Rajdhani 600 | The interface voice: uppercase labels, buttons, titles, chips. Tracking `--track-label` (0.12em) |
| `--f-display` | Orbitron | The wordmark only |
| `--f-mono` | Share Tech Mono | Numbers, the clock, keycaps |

Labels are at least 10.5 px. The old 8 px mono eyebrows are gone.

### Geometry

`--r-control` 10 · `--r-panel` 16 · `--r-card` 24, plus `--r-pill`.
`--r-sm/md/lg` are re-pointed (8/10/16), so inline panel styles soften too.
Controls inside the command bar use the concentric radius (bar 24 minus 8
inset = 16).

### Surfaces

| Token | Use |
|---|---|
| `--surface-1` | Opaque. Panels, log drawer, lock card, confirm dialog, toasts, tooltips: anything you read. |
| `--surface-2` | Raised controls on a surface (inputs, selects). |
| `--surface-tool` / `--surface-tool-soft` | Translucent fill for things that float over the stage: command bar, transcript cards, chips, banner, dock. |
| `--hairline-c` / `--hairline-strong` | The 1 px edges, drawn as inset box-shadows. |
| `--shadow-float` / `--shadow-float-hi` | Diffuse elevation: large blur, low opacity, plus a hairline ring. |

`backdrop-filter` stays **off** (`--glass-blur: none`). The black-box flicker
it causes over the WebGL canvas is documented in `tokens.css` and is enforced
by `scripts/css_audit.py`. "Glass" here means translucent fill plus a hairline,
not blur.

### The accent

`--accent` (cyan-400), with `--accent-hi`, `--accent-lo`, `--accent-ink`,
`--accent-soft` and `--accent-line`. The accent's job is the primary action
and live state. `--btn-accent`, `--btn-glow` and `--btn-glow-press` build the
one tactile button.

## Rules

1. **One hero surface.** The command bar is a single floating object: 780 px,
   24 px radius, tool glass. There is no full-width band behind it. The status
   bar, telemetry and mode readout sit at the edges in `--text-2`/`--text-3`.
2. **Value hierarchy.** Three text tones. Weight 600 for labels, 400 to 500
   for reading text. Glow on text is removed everywhere except the orb.
3. **One accent, spent once per screen.** The armed EXECUTE button is the only
   gradient-and-glow object. At rest it is a soft accent tint, and it lights
   up only when there is something to send. In a dialog, the approve button
   takes that role: red when the action destroys something.
4. **Tactile primary.** The primary button has a radial gradient fill, a 1 px
   top highlight, a soft coloured glow beneath it, and sinks 1 px when pressed.
   Everything secondary (LOG, MUTE, panel buttons, Cancel) is a flat ghost.
5. **Glass only for floating tools.** Panels, drawers and dialogs are solid.
   Only the command bar, transcript cards, chips, banner and dock are
   translucent.
6. **Live, not decorative.** These animations were removed: the projector
   sweep, the spinning status reactor, the dock breathing halo, the infinite
   send pulse, the panel corner brackets and the focus scan. These remain, and
   each one is tied to real state: the orb, the waveform (real audio only),
   the listening edge, the thinking dots, the link-lost red reactor dot, and
   the panel materialize/derez. `prefers-reduced-motion` cuts every animation
   to a single frame.
7. **Keyboard-first.** Shortcuts are shown as `.kbd` keycaps: `/` in the
   resting bar, `↵` on EXECUTE, `H` in the HUD panel, and the digits plus
   Backspace on the lock pad.
8. **Soft geometry.** Radii are 10/16/24, borders are hairlines, shadows are
   diffuse, and spacing sits on 4/8 px steps with 24 px screen margins.
9. **Inline chips.** Status words are pills with a dot: ONLINE (green),
   VOICE (hollow when off, green when the wake word is live), the model tier,
   and the live mode (CONVERSATION). The dot carries the colour, and the word
   stays neutral unless the state needs you (amber warn, red lost).
10. **No emoji icons.** Every icon is drawn in `icons.js`. Panels register a
    glyph as a fallback, which only shows for an id the set does not know.
    Gesture-key glyphs are forced to text presentation.

## Adding something

- A new panel: add its id to `icons.js`. Its title bar and dock button pick up
  the icon automatically.
- A new button: use `.holo-btn` (ghost). Do not add a second accent-filled
  button to a screen that already has one.
- A new floating widget: `--surface-tool` + `--shadow-float`. Anything with
  more than two lines of text uses `--surface-1`.
- Never put `filter` (static or animated) on an element that has
  `backdrop-filter`. Run `python scripts/css_audit.py`.
