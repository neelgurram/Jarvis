# Custom Hologram Models (free 3D-asset pipeline)

The hologram viewer's 15 built-in objects are procedural. This pipeline adds a
16th, 17th, ... from any `.glb` file you drop in a folder — no code, no build
step, no cost. JARVIS "hologramizes" the asset automatically: every mesh is
re-shaded with the holographic look, sized to the pedestal, given explode
vectors, selectable parts, and the blueprint schematic frame.

## Add a model in three steps

1. **Get a `.glb` file.** Any glTF-binary model works. Free sources:
   - [Sketchfab](https://sketchfab.com) — filter by *Downloadable* and a CC
     license, choose the **glTF** download (contains a `.glb` or convertible files)
   - [Poly Haven](https://polyhaven.com/models) — CC0, no account
   - [Smithsonian 3D](https://3d.si.edu) — open-access scans
   - Anything you export from Blender (`File → Export → glTF 2.0`, format *glTF Binary*)

   Use plain (non-Draco-compressed) GLBs — Draco needs a decoder we do not
   vendor. If a Sketchfab download is Draco-compressed, re-export it once
   through Blender.

2. **Drop it in** `client/assets/models/custom/`, e.g. `katana.glb`.

3. **Add one line to** `client/assets/models/custom/index.json`:

   ```json
   {
     "models": [
       { "id": "katana", "name": "Katana", "file": "katana.glb" }
     ]
   }
   ```

   Refresh the browser. The model appears in the HOLOGRAM panel dropdown and
   in the swipe/cycle rotation. That's it.

### Entry fields

| Field   | Required | Meaning                                                       |
| ------- | -------- | ------------------------------------------------------------- |
| `id`    | yes      | Unique key (letters/digits/underscores). Must not collide with a built-in id (`pc`, `gpu`, `arc_reactor`, ...). |
| `file`  | yes      | Filename inside `custom/`, e.g. `"katana.glb"`.               |
| `name`  | no       | Display name for the panel, tag and toasts. Defaults to a humanized `id`. |
| `scale` | no       | Fine-tune multiplier on the automatic fit (try `0.5`–`2`). Default `1`. |

## Voice control ("show me the katana")

The panel dropdown and gesture cycling work immediately. **Voice** routing is
decided server-side by `server/intent.py`, which only knows the objects listed
in its `OBJECT_LIBRARY`. To summon your model by voice, add one line there with
the aliases you want to speak:

```python
    "katana": ["katana", "the sword", "samurai sword"],
```

(The key must equal the `id` from `index.json`.) Restart the server after
editing — then *"Jarvis, show me the katana"* projects it, and part
highlighting ("highlight the blade") works like on any built-in model.

## What the hologramizer does

- **Lazy load** — the GLB (and the GLTFLoader itself) is only fetched the
  first time you view the model. While it streams in, a schematic placeholder
  reads `NAME — RESOLVING`; the finished hologram swaps in automatically.
- **Normalization** — the whole model is fitted into a 2.6-unit sphere,
  centered on the pedestal axis with its feet on the emitter ring, so a
  building-sized scan and a coin both project correctly.
- **Parts** — each named mesh becomes a selectable part (hover boost, click
  for the callout, "highlight the ..." by voice). Mesh names are humanized:
  `blade_edge.001` → *Blade Edge*. Meshes under 1% of the model's volume are
  merged into their nearest big part as decoration; at most the 40 largest
  meshes become individually selectable.
- **Explode** — parts fly radially outward from the model's center (open-palm
  gesture scrubs it, fist reassembles, EXPLODE button toggles).
- **Schematic layer** — datum rings, axis line and a name tag sized from the
  model's bounding box, matching the built-in blueprints.
- **Materials are discarded** — everything is re-shaded with the additive holo
  shader, so textureless CAD dumps and photoscans look equally "projected".

## Troubleshooting

- **Nothing appears / no dropdown entry** — `index.json` must be valid JSON
  (trailing commas break it). A missing or invalid index is silently ignored
  by design; check the browser console for a fetch error.
- **Toast: "Couldn't load ..."** — the GLB is corrupt, Draco-compressed, or
  references external files that aren't there. Re-export as *glTF Binary*
  with textures embedded (or none — they're discarded anyway).
- **Model replaced but looks unchanged** — `/assets/` is HTTP-cached for a
  week. Hard-refresh (`Ctrl+Shift+R`) or give the new file a new name.
- **Everything is one giant part** — the GLB is a single merged mesh. Split
  it in Blender (`Edit Mode → P → By Loose Parts`) and re-export if you want
  per-part selection and a good explode.

## Images to holograms (drop or paste a photo)

No `.glb` needed: **drag any image onto the JARVIS window** (or press
`Ctrl+V` with an image on the clipboard). JARVIS removes the background
locally with [rembg](https://github.com/danielgatis/rembg), crops to the
subject, and projects the cutout as a layered holographic plane — cyan-tinted,
with ghost copies behind it for depth, the schematic frame, and a name tag.
The projection appears on every connected display at once.

- **Enable background removal once:** `pip install -r requirements-image.txt`.
  The first image downloads the u2net model (~170 MB) to `~/.u2net`; later
  images take a few seconds each. Without rembg the feature still works — the
  raw image projects un-cut and the toast says so.
- Processed PNGs land in `client/assets/models/images/` and are listed in
  `index.json` there; each registers as model id `img:<slug>` and shows up in
  the HOLOGRAM panel dropdown under the image's name. Re-dropping a file with
  the same name replaces its hologram.
- Everything stays on your machine — the image never leaves the host.
