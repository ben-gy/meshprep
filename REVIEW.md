# Meshprep — Build Review

This file exists only to create a reviewable PR. All code is already deployed on `main`.

**Merge this PR to acknowledge the build.** Closing without merging is also fine.

## Links

- **GitHub Pages:** https://ben-gy.github.io/meshprep/ *(redirects to the custom domain)*
- **Custom domain:** https://meshprep.benrichardson.dev

## DNS

Already created during the build, in Cloudflare (`benrichardson.dev` zone):

| Type | Name | Target | Proxy |
|------|------|--------|-------|
| CNAME | `meshprep` | `ben-gy.github.io` | DNS only (grey cloud) |

If the TLS certificate has not issued yet, cycle the custom domain:

```bash
gh api repos/ben-gy/meshprep/pages -X PUT -f cname=""
sleep 3
gh api repos/ben-gy/meshprep/pages -X PUT -f cname="meshprep.benrichardson.dev"
```

## What was verified before shipping

- 86 Vitest tests pass; `npm run build` clean.
- Real workflow dry-run in a browser, twice: the generated sample STL (sphere with a deliberate
  hole) and a dropped OBJ cube. Both parsed, analysed, rendered and exported.
- Measurements checked against ground truth: a 20mm OBJ cube reports 20×20×20 mm, 8.00 cm³ and
  24.00 cm² exactly.
- Open/non-manifold edges render in red on the model.
- Modals, event drawer (× and Escape, at 375px), footer attribution and feedback widget all
  present. No console errors, no horizontal overflow on mobile.

## Two bugs found and fixed during verification

1. **The report panel stretched the layout instead of scrolling.** The workspace grid used the
   default `auto` row, so the long panel sized the row rather than scrolling inside it — and the
   canvas, which fills that row, grew to 1505px tall and rendered the model at a wildly wrong
   aspect ratio. Fixed with `grid-template-rows: minmax(0, 1fr)` plus a fixed-height desktop
   shell.
2. **The renderer drew into a 0×0 canvas.** A canvas that has not been laid out yet measures
   zero; clamping to 1×1 and drawing produced a one-pixel image stretched across the element the
   moment it became visible. It now declines to draw until there is a real box, and the
   ResizeObserver asks for the frame again.
