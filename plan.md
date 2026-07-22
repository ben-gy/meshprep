# Tool Plan: Meshprep

## Overview
- **Name:** Meshprep
- **Repo name:** meshprep
- **Tagline:** Check a 3D model before you print it — size, volume, holes and non-manifold edges — without uploading the file.

## Problem It Solves
Someone has an STL they downloaded from a Patreon creator, exported from Fusion 360, or got
from a client under NDA. Before committing four hours and 90 grams of filament they want to
know: how big is it actually (the file has no units, so is that 40mm or 40 inches?), how much
material will it use, and — the one that ruins prints — **is it watertight?** A mesh with holes
or non-manifold edges makes slicers produce garbage: missing walls, phantom infill, a model
that slices to nothing.

Today the answer is either install Meshmixer/MeshLab/Blender (heavy, a learning curve for one
question), or upload the file to an "online STL analyser". Uploading is exactly the problem:
these files are frequently paid models with licence terms, client work under NDA, or an
unreleased product design. Meshprep answers all of those questions in the browser, and shows
the holes highlighted in red directly on the 3D model, so you can see *where* it's broken.

## Why This Must Be Client-Side
- **Sensitive-data handling** — commercial models, NDA'd client CAD, unreleased product
  geometry. A 3D model *is* the intellectual property; uploading it is the leak.
- **Large-file handling** — hobby STLs routinely run 50–300MB. Upload/download round-trips are
  slow and pointless when the analysis is pure local computation.
- **Speed / offline** — inspection is instant on-device, and works in a workshop with no wifi.
- **No-account friction** — no signup, no "3 free files per day", no watermarked export.

## Browser APIs / Libraries Used
| API / Library | What it does for us | Fallback if unsupported |
|---------------|----------------------|-------------------------|
| WebGL2 (first-party renderer, no three.js) | Renders the mesh, the build plate, the wireframe, and the red boundary-edge overlay | Analysis still works; viewport shows an explanatory notice |
| Web Workers (dedicated) | Parsing + topology analysis + export encoding, off the main thread | N/A — hard requirement for 300MB files |
| Transferable ArrayBuffer | Move geometry between worker and main thread with zero copies | N/A |
| First-party format parsers (STL bin/ascii, OBJ, PLY ascii/binary, 3MF) | No DOMParser in workers, so 3MF XML and every other format is hand-parsed | N/A |
| fflate | Inflate the 3MF ZIP container; deflate it on export | 3MF disabled, other formats unaffected |
| File System Access API | "Save as…" straight to disk for big exports | Anchor download fallback |
| Drag and Drop + File API | Drop zone | Tap-to-pick input |
| Web Share API (level 2, files) | Share the converted file on mobile | Button hidden |
| Clipboard API | Copy the analysis report as text | Button hidden |
| Pointer Events | Orbit / pan / pinch-zoom camera | N/A |
| Service Worker (vite-plugin-pwa) | Offline after first load | Online-only |

## Workflow (input → process → output)
1. User drops an STL / OBJ / PLY / 3MF (or taps to pick).
2. Worker parses it into a triangle soup, welds vertices, builds the edge topology, and
   computes: triangle + vertex count, bounding box, volume, surface area, shell count,
   boundary (hole) edges, non-manifold edges, flipped-neighbour edges, degenerate and
   duplicate triangles, and whether the normals point inward.
3. The viewport shows the model on a build plate with **open edges drawn in red**; the report
   panel shows a pass/fail printability verdict, dimensions, and an estimated material weight
   and cost for a chosen filament.
4. User optionally fixes up scale/orientation (mm↔inch, scale to a target dimension, centre,
   drop to the plate, Z-up↔Y-up) and exports to STL (binary or ASCII), OBJ, PLY or 3MF.

## Non-Goals
- **No mesh repair.** Meshprep diagnoses and reports; it does not hole-fill or remesh. Honest
  diagnosis is the product — a bad automatic repair is worse than none.
- **No glTF/GLB/FBX.** This is a print-prep tool, not a game-asset pipeline.
- **No self-intersection detection** in v1 — it is O(n²) without a spatial index and would
  stall on the large meshes this tool is built for.
- **No slicing, no G-code, no supports.** That is a slicer's job.
- **No textures/materials/colour.** Print geometry only.
- **No cloud sync, no accounts, ever.**

## Target Audience
3D-printing hobbyists and makers, plus product designers and engineers doing a sanity check
before a print or before sending geometry to a bureau. Emotional context: someone at a desk at
9pm with a downloaded STL and a printer that takes four hours per attempt — they have been
burned by a model that sliced wrong before, and they want to know *now* whether this one is
sound, without installing Blender or handing a paid model to a random website.

## Style Direction
**Tone:** technical, precise, confident — reads like an instrument, not a marketing page.
**Colour palette:** near-black slate viewport with a warm amber accent (the colour of hot
filament / a heated nozzle), plus a hard green/red pass-fail axis. Dark is correct here for the
same reason every CAD and slicer UI is dark: a light UI around a 3D viewport washes out the
shaded model and fights the geometry for attention.
**UI density:** dense — this is a readout panel next to a viewport.
**Dark/light theme:** dark.
**Reference tools for feel:** PrusaSlicer / OrcaSlicer's model-inspection panel, and Blender's
statistics overlay.

## Technical Architecture
- **Stack:** Vanilla TypeScript + Vite. No React — the app is one viewport plus one readout
  panel; there is no component tree worth the overhead.
- **Key libraries:** `fflate` (3MF ZIP only). Everything else — parsers, topology, volume,
  exporters, and the WebGL2 renderer — is first-party. No three.js: the renderer only needs
  flat-shaded triangles, coloured lines and a grid, which is ~300 lines of WebGL2 and keeps
  the bundle a fraction of the size while making the red open-edge overlay trivial.
- **Worker strategy:** single dedicated module worker owning parse → analyse → export, posting
  determinate progress. Geometry crosses as transferable ArrayBuffers.
- **Storage:** localStorage for preferences only (material choice, infill %, wireframe toggle).
  Never for user geometry.

## Privacy & Trust Model
**Protected**
- The model file never leaves the device. There is no upload endpoint; the tool has no backend.
- Parsing, analysis and export all run locally in a Web Worker.
- No filenames, dimensions, or any geometry-derived value is transmitted anywhere.
- Works fully offline after first load (service worker).

**Not protected**
- The initial page load is served by GitHub Pages, so GitHub sees the request and your IP.
- A file you export and then *choose* to share via the Web Share sheet goes wherever you send it.
- This is not DRM: it does not stop you from breaking a model's licence terms, it just doesn't
  make the licence Ben's problem by copying your file to a server.

**Trust surface**
- The static site bundle served from GitHub Pages, and the TLS chain to it.
- A Cloudflare Web Analytics beacon records anonymous page views — no cookies, no
  fingerprinting, no cross-site tracking; your files/data are never sent to it.
- Feedback you choose to send (and an email address, only if you supply one) is sent to
  feedback.benrichardson.dev. Nothing is sent unless you open the feedback form and press Send;
  your files and data never are.

## UX Required Surfaces
- Drop zone (drag-drop, tap-to-pick), accepted-formats caption
- Determinate progress with a stage readout (parse → weld → topology → shells)
- Event log drawer with in-drawer `×` and Escape-to-close
- How-It-Works modal (what watertight/manifold mean and how they're computed)
- "Privacy" header button → threat-model modal
- About modal with benrichardson.dev + lab.benrichardson.dev attribution
- Output: download, File System Access save-as, Web Share, copy report to clipboard
- Keyboard: Escape, Enter, `W` wireframe, `E` open-edges, `R` reset view
- Sticky footer with attribution + feedback widget
