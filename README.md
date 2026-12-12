# WebDICOM Viewer — packaging & distribution

A complete DICOM viewer that ships as **one HTML file**. There is no server-side code,
no database and no external assets: JavaScript, CSS and the demo study generator are all
inlined into `dist/index.html`.

---

## 0. Download the ready-made app (no build needed)

**`WebDICOM-Viewer.html`** in the project root is the already-built application.
Download that one file and open it in any browser — nothing to install, no Node.js
required, works offline.

If your download gives you the project as a ZIP, unzip it and open
`WebDICOM-Viewer.html` (ignore everything else — `src/`, `node_modules/` and
`dist/` are only needed to modify or rebuild the app).

`dist/index.html` is the same bytes produced by the build; the root-level copy exists
only so the file is easy to find and download.

## 1. Build the package

Only needed if you change the source:

```bash
npm install      # first time only
npm run build
cp dist/index.html WebDICOM-Viewer.html   # refresh the download copy
cp dist/index.html WebDICOM-Viewer         # refresh the extensionless legacy copy
```

Output:

```
dist/index.html          2.18 MB  (613 KB gzipped)   ← build output
WebDICOM-Viewer.html     2.18 MB                     ← identical copy for download
```

Or run `./build-package.sh`, which builds, refreshes the root copy and re-creates
`webdicom-viewer.zip`.

`vite.config.ts` uses `vite-plugin-singlefile`, so the build already produces a single
self-contained file. Nothing else has to be configured. Verified properties:

| check | result |
| --- | --- |
| external `<script src>` / `<link href>` | none — both inlined |
| external network requests at runtime | **0** |
| works when double-clicked (`file://`) | yes |
| works served from a domain root | yes |
| works served from a sub-path (`/a/b/index.html`) | yes |
| runtime errors on boot | none |

## 2. Open it

**Option A — just open the file.** Copy `dist/index.html` anywhere (USB stick, desktop,
email attachment) and double-click it. No install, no internet connection needed.

**Option B — serve it** (recommended, see §4 for why):

```bash
python3 -m http.server 8000          # then http://localhost:8000/
npx serve dist                        # or any static file server
```

nginx / Docker example:

```nginx
location / { root /var/www/webdicom; try_files $uri /index.html; }
```

```bash
docker run --rm -p 8080:80 -v "$PWD/dist:/usr/share/nginx/html:ro" nginx:alpine
```

## 3. Distribute it

* **Single file** — rename it, e.g. `WebDICOM-Viewer-1.0.html`, and send it.
* **Archive** — `webdicom-viewer.zip` in this folder contains the viewer plus the
  optional DIMSE bridge (`server/`) and this README.
* **Intranet share / USB** — put the HTML on a file share; it runs from anywhere.
* Rebuild after any source change; the file is deterministic (no CDN, no hash in the name).

Optional desktop wrapper: point **Electron** or **Tauri** at `dist/index.html` as the
renderer entry to get a windowed app with a native file dialog. Everything else in this
README still applies.

## 4. When you must serve it instead of double-clicking

| feature | `file://` (double-click) | served over `http://` |
| --- | --- | --- |
| viewing local DICOM, measurements, MPR, export PNG | works | works |
| settings persistence (localStorage) | may be cleared on reload (opaque origin) | persists |
| copy to clipboard | often denied by the browser | works |
| Query / Send (DICOMweb) | server must allow `Origin: null` → `Access-Control-Allow-Origin: *` | normal CORS |
| HTTPS page → HTTP PACS | blocked as mixed content | n/a |

So: double-click for offline reading, serve over `http://localhost` when you use
**Query / Retrieve / Send** or want settings to stick.

DICOMweb details, CORS headers and the DIMSE bridge are documented in
[`server/README.md`](server/README.md).

## Toolbar layout

The toolbar is a row of seven **collapsible groups**. Each group shows its buttons when open
and collapses to a single label — `File`, `Tools`, `Image`, `Transform`, `Series`,
`3D · Compare`, `App` — when closed; click the label to expand it and the chevron at the end
of an open group to collapse it again. The old caption row is gone.

| Group | Buttons |
| --- | --- |
| **File** | Open ▾ (files, folder, sample, close) · Study ▾ (query & retrieve, send, edit patient identity) · Export ▾ (PNG, JPEG, clipboard, video) |
| **Tools** | Window · Scroll · Zoom · Pan · Magnify · **│** · Length · Angle ▾ (angle, Cobb) · ROI ▾ (ellipse, rectangle, polygon, pencil) · Annotate ▾ (probe, text, arrow) · Clear · **│** · Mouse ▾ (assign buttons / wheel) |
| **Image** | Presets ▾ · Invert · Color ▾ · **│** · Overlay ▾ (text overlay, ruler, markers) · Tags |
| **Transform** | Rotate (drag tool) · Transform ▾ (flip H/V, rotate 90° left/right, 180°, reset) · Reset |
| **Series** | Cine ▾ · Sync ▾ |
| **3D · Compare** | **MPR** (four-plane MPR workspace, `M`) · **VRT** (3D volume rendering, `Shift+V`) · **Vessels** (vessel analysis, Shift+V) · **DSA ▾** (click = on / off; arrow = mask choice and pixel shift) · Compare ▾ (PET-CT fusion, pre/post-contrast subtraction) |
| **App** | Browser · Layout ▾ · Full screen · Settings · Help |

A small **triangle at the far right of the bar** folds the entire toolbar away, leaving a
20 px strip with the same chevron — click anywhere on the strip (or focus it and press
Enter) to bring the bar back. The image area gains the freed space, and the choice is
remembered.

Mouse tools and measurement tools share one **Tools** group (the dividers separate the two
families); the former **View** group was absorbed — *Overlay* and *Tags* belong to **Image**,
while *Browser*, *Layout* and *Full screen* belong to **App**.

Split buttons (▾ next to a tool) activate the last-used tool of the family on click; the arrow
opens the rest. Right-click any tool to bind it to the right mouse button.

### Responsive behaviour

* **Defaults** — every group starts open on screens ≥ 1250 px and collapsed to labels below
  that, so a phone opens on a tidy row of names. The choice is stored per browser.
* **Labels vs icons** — when the open groups do not fit, the buttons drop to icon-only form
  (tooltips keep the names) and return to labelled form as soon as there is room: labelled
  from ~1600 px up, icon-only below that.
* **Wrapping, never scrolling** — the bar wraps onto extra rows instead of scrolling sideways,
  so every control stays reachable at any width.
* **Phone widths (< 900 px)** — opening one group closes the others (accordion), which keeps
  the bar to one group at a time; all controls are at least 40 px tall, `touch-action`
  manipulation avoids tap delays, and the study browser starts hidden so the image gets the
  full width (show it again with **Browser**).

## DSA — digital subtraction angiography

**DSA** is a primary button of the *3D · Compare* group (also `Shift+D`): one click subtracts the mask image from every
image of the series and windows the result around 0 (`WC 0 / WW 300`); click again to switch it off. The arrow beside
the button opens the DSA menu:

* **Enable DSA** — the same switch as the button.
* **Mask image** — *Use current image as mask* (the pre-contrast frame you are looking at) or *Use first image as mask*.
* **Pixel shift** — registers the mask against the live image to cancel patient motion between the two runs.
  Use the **arrow pad** (hold Shift for 5 px), the **X / Y sliders** (±64 px) or **Centre / Reset shift**. The arrows move
  the *mask*: right = mask content moves right, down = it moves down. Pixels that would come from outside the
  image repeat the nearest edge pixel, so no black border enters the subtraction. The menu stays open while you
  nudge, the image updates live, a yellow dot on the DSA button shows that a shift is active and the overlay reads
  *"DSA mask Im 29 · shift +4, +2 px"*. The shift is reset whenever you pick another mask or switch DSA off.

Only the DSA switch lives on the button; PET-CT fusion and pre/post-contrast subtraction (a second series) stay in **Compare**.

### PET-CT fusion

PET and SPECT series are **detected automatically** — by modality (`PT` / `PET` / `NM` / `SPECT`), by
SOP class, or by a rescale type that only nuclear medicine writes (`BQML`, `CNTS`, `SUVbw`…). They are
marked with a **◆** and sorted to the top of the second-series list, and the default choice when a CT is
on screen. The **Compare** button is labelled *PET* / *SPECT* while a fusion is active.

**SUV.** A PET series stored in Bq/ml is converted to **SUV body weight** using the radiopharmaceutical
information sequence: injected dose, patient weight and the decay correction from injection to the scan
start (a `Real World Value Mapping` / `Standardized Uptake Value` sequence is used when present). The
conversion factor is shown in the dialog together with the dose, weight and uptake time, so the number can
be checked. When the header has no dose or no weight the viewer says so and shows **relative uptake** —
it never invents a factor. A PET stack opens on the clinical **SUV 2.5 / 5.0** window with the
*PET · SUV* palette instead of raw becquerel.

* **Colour scale (LUT bar)** — a short vertical bar on the left of the viewport draws the exact palette ramp
  that was blended into the pixels, with tick values in SUV (or counts) and a marker at the window centre.
  It is **exactly as tall as the millimetre ruler** on the right edge and is painted *under* the images'
  labels, so it never covers a corner annotation, a measurement or the orientation letters. Drag it to move
  the window, drag the ends to widen or narrow it. **Compare ▾** can switch it off. The bar stays put while
  you scroll the fused stack: it is drawn from the live fusion window rather than from the last painted
  frame, so it neither disappears nor flickers while the next PET slice is being decoded.
* **SUV in the ROI tool** — draw an ellipse, rectangle or freehand polygon on the fusion (or on the PET
  series itself) and the label reports **SUVmean / SUVmax / SUVpeak**, where SUVpeak is the mean of the
  hottest pixels that fit in a 1 cm² disc (the standard ROI peak). The probe tool reports the CT value and
  the PET value under the same pixel.
* **Live WC / WW link** — windowing the opened PET series updates every viewport that fuses it, in the
  same units. Windowing the CT never touches the PET overlay, and the follow link can be switched off.

Fusion is a 2-D overlay: it applies to plain series viewports (not MPR planes), and the fused series is
mapped onto the displayed grid in patient space, so different matrix sizes and slice counts are handled.

## 3D views: MPR and VRT

MPR and VRT are **separate workspaces**. The MPR workspace has four panes in a 2 × 2 grid:
axial, coronal, sagittal, and a curved reformat traced from the axial pane. The VRT workspace
is a separate 3D volume-rendering view. Open them with **3D · Compare → MPR** (`M`) and
**VRT** (`Shift+V`); each workspace builds the volume it needs.

### MPR panes

* **Maximise a pane** — double-click axial, coronal, sagittal, or curved MPR to give it the whole
  area; double-click again (or **Restore layout** in the bar) to get the four-pane layout back.
* **Crosshair on / off** — the **Crosshair** button in the MPR bar (or `C`) shows or hides the
  crosshair lines. While it is off the planes are independent: clicking no longer moves the other
  planes (each still scrolls with the wheel), and the left button is handed to *Windowing* until
  the crosshair comes back, when the crosshair tool is restored — unless you picked another tool
  in between. Choosing the **Crosshair** tool in the toolbar switches it back on.
* **Oblique MPR** — press **Oblique** in the MPR bar (it also turns the crosshair on and makes it the left tool).
  The crosshair lines then carry round **grab handles**: drag a line to rotate the *other two* planes around the
  normal of the plane you are dragging in, so that plane's own image stays put while the others tilt. The three planes
  always remain mutually perpendicular and keep passing through the crosshair; hold **Shift** for 5° steps. A drag that
  starts within ~16 px of the crosshair centre still moves the crosshair, and clicking elsewhere in a tilted pane
  places the crosshair at that point. Each overlay shows the tilt (*"Coronal (oblique 27.6°)"*), the orientation letters
  follow the tilted planes, and **Reset oblique** restores the axial / coronal / sagittal planes. Scrolling a tilted plane
  moves the crosshair along that plane's own normal (one voxel pitch per wheel step, stopping at the volume border),
  the slab (average / MIP / MinIP) works on tilted planes, measurements are stored per tilted plane, and
  tilted planes can be maximised like any other. Oblique slices are resampled with trilinear interpolation (about
  20 ms for 512 × 512); pixels outside the volume show its minimum. Video export still uses the orthogonal stacks
  (the export dialog says so while the planes are tilted).
* **Curved MPR** — turn on **Trace curve**, then click at least two points along the anatomy in
  the axial pane. The curved pane builds a smoothed, uniformly sampled reformat along the trace
  through the complete slice stack. **Undo** removes the last point; **Clear** removes the path.

### VRT workspace

A standalone WebGL2 ray-marcher with a compact control bar for **Rotate / Scissor / Brush**,
**Bone removal**, **Spin**, **Reset view**, **PNG**, and **Undo / Reset cuts**. The sliders and
segmentation settings are in the **VRT settings** side panel.

**Scissor** removes structures (ribs, table, skin…) so what lies behind them can be seen:

* draw a **lasso** outline or a **rectangle** on the 3D view;
* **Cut inside** deletes everything under the region; **Keep inside** deletes everything outside it;
* **Depth** limits a *Cut inside* to the front part of the volume (measured from the viewer), so
  a rib can be removed without also cutting the structures behind it — 100 % cuts all the way through;
* cuts are baked into the volume (every voxel is projected through the camera), so they stay put
  when you rotate; **Undo** removes the latest cut and **Reset cuts** restores everything.
  Up to 255 cuts can be stacked.

Mouse: drag = rotate (or draw, with the scissors — **right / middle-button drag always rotates**), wheel = zoom;
**Reset view** resets the camera. The volume follows the cursor ("inverted" camera orbit).
Touch: one finger rotates / draws, two fingers pinch to zoom.

### Smart bone segmentation

In the **VRT** module, **Remove bone** segments the CT and removes the skeleton on its first use; the VRT settings panel
also offers **Segment bone / Re-segment bone** when you want to build or refresh the mask without applying the removal.
The workflow keeps contrast-filled vessels where possible. A plain HU threshold cannot do this — a bright vessel and a rib
are both "bright", and a fixed threshold always leaves a grey rind of partial-volume voxels at the bone margin — so the
volume is **edge-segmented** instead:

1. **Seed** — voxels at or above the **threshold** are cortical bone. Connected dense regions smaller than **min size**
   (default 100 mm³) are kept (calcifications, stents, clips). A morphological **opening** of **Vessel** radius
   (default 2 mm) then removes bright structures too thin to be bone — contrast-filled vessels, which are bright like
   cortical bone but tubular, while thick bone survives intact.
2. **Grow** — the seed is grown through the band (100 HU … threshold) but only across voxels whose local gradient
   magnitude passes an **Edge** sensitivity test. The bone/soft-tissue interface is one of the sharpest edges in a CT,
   so the growth stops at the gradient ridge — the anatomical bone margin — instead of a fixed offset. **Edge** 0 → only
   the ridge; 1 → the whole partial-volume shell.
3. **Close** — a morphological closing (dilate then erode, unioned with the grown set so a thin cortex is never eaten
   away) fills pinholes and the gutters between adjacent bones (ribs, vertebrae) so the removed shell is contiguous.
4. **Leak guard** — band-grown regions not connected to real bone (partial-volume shell bleeding into a vessel or the
   table) are severed by a flood-fill from the seed; the seed itself is always preserved.
5. **Seal** — before hole-filling, a morphological **closing** (dilate then erode, **not** constrained by the HU band,
   **Seal** default 6 mm) bridges the gaps in the cortex ring. Real foramina, vascular channels and air pockets sit
   *below* the band, so a band-constrained dilation cannot cross them and the hole-fill's border flood leaks through
   into the marrow cavity, marking it "outside". The closing bridges gaps smaller than the radius regardless of their
   HU (the erode restores the boundary, so soft tissue is not eaten), making the marrow truly enclosed.
6. **Fill holes** — the marrow cavity (and any enclosed trabecular bone) inside the sealed cortex is low HU (below the
   band), so the growth never reaches it. A flood-fill from the volume borders through the non-mask voxels marks
   everything outside; any non-mask voxel not reached is enclosed by bone and is filled. This captures the **whole
   bone — cortex shell plus marrow** — not just the shell, so the inner cavity is removed too.

**Margin** (default 2 mm) is a hard cap on how far the growth may reach past the seed. The removed voxels are replaced by
soft-tissue density, so surfaces stay closed. The mask is applied to the VRT as a single *Bone removal* cut and is
**replaced** (not stacked) whenever it changes, so the 3D view always reflects the current segmentation.

### Bone-mask fine-tuning

The mask and its segmentation settings live in the **VRT settings** panel. When the mask is shared with MPR, it is also
shown as a translucent **amber overlay** on the MPR planes.

* **3D brush** — activate **Brush** in the VRT bar or settings panel, choose **Add / Subtract**, and drag over the
  rendered surface. The picker ray-marches into the volume and paints a physical-mm sphere into the full-resolution mask;
  Add is limited to voxels at or above 100 HU. Each stroke updates the active VRT removal cut immediately.
* **MPR brush** — if you prefer a slice view, assign **Bone brush** to a mouse button and drag in an MPR pane. The same
  mask, brush size and Add / Subtract mode are used; the overlay and VRT cut update together.
* **Threshold / Edge / Margin / Vessel** settings can be adjusted in VRT. If a mask already exists, changing segmentation
  settings re-segments it; **Re-segment bone** is also available explicitly. **Vessel** controls the thin-structure
  rejection radius — raise it if vessels leak through, lower it if thin bone is being dropped.

It needs a CT series in Hounsfield units (the controls are disabled for MR / PET) and takes about 2 s for a 512 × 512 × 57
volume; volumes above 48 million voxels are analysed on a decimated grid and expanded back to full resolution.

Raise the threshold if bright vessels disappear (a contrast-filled vessel above the threshold is bone to the algorithm); lower
it if bone is left behind. Lower **Edge** if the segmentation eats into soft tissue; raise it if bone at the margin is
missed. Use the brush to subtract residual bone or add missed cortex. Known limits: vessels inside
a bone canal (skull base, vertebral arteries) are enclosed by bone and go with it; the **CT table** is not bone and stays;
very thin cortex may be missed by the auto-seed (paint it in with the brush).

### VRT rendering settings

| Section | What you can adjust |
| --- | --- |
| **Look-up table (LUT)** | A drop-down listing the 12 presets with their colour / opacity swatches — **Vascular**, Vascular + bone, **Bone**, Skeleton, Muscle + bone, **Lung**, **Liver**, Soft tissue, Skin, X-ray, Range · gray, Range · hot. The *Range* presets scale to the volume's own value range and are chosen automatically for MR and PET. |
| **Opacity curve** | Editable colour + opacity curve over a histogram of the volume: drag a handle, double-click empty space to add a point, double-click a handle to remove it, pick a point's colour; **Reset curve** returns to the preset. The axis is labelled in real values. |
| **Window / opacity** | **Level / Width** shift and stretch the whole LUT (or the brightness window in MIP mode), **Opacity** scales its alpha curve; **Reset window**. |
| **Shading** | on / off, **Ambient, Diffuse, Specular, Specular power** (Blinn-Phong, head-light). Lighting is applied only on real surfaces, so noise in homogeneous tissue stays smooth. |
| **Rendering** | **Volume / MIP** (maximum intensity projection), **Perspective / Parallel** projection, **Quality** (128 – 512 samples), background colour (also used in saved PNGs). |
| **Bone removal** | **Remove bone** (segments and removes on first use, then toggles remove / restore), **Segment / Re-segment bone**, automatic or manual **Threshold**, **Edge**, **Margin**, **Vessel**, **Keep small**, and advanced bridge / close / seal settings. |
| **Fine-tuning brush** | Activate the 3D brush, choose **Add / Subtract**, and set a physical brush size in millimetres. |
| **Mouse** | **Invert mouse direction** (on by default) for rotation. |

All of these are remembered between sessions; **Reset rendering settings** restores the defaults. Edits to
the curve and window apply to the current series only. The scissors work in both projections and cuts
stay in the volume when you change the preset.

## 4b. Vessel analysis (3mensio-style)

The **Vessels** button in the *3D · Compare* cluster (or **Shift+V**) opens a vessel-analysis workspace in the main
window. It is a self-contained module (`src/vessel/`) with its own store and renderer, so the rest of the viewer is
untouched; the workspace reads the series through a small bridge and stands MPR / VRT down while it is open.

The workflow is fully automated — press the buttons, no manual contouring:

| Step | Tab | What it does |
| --- | --- | --- |
| **Segment** | Segmentation | Gaussian pre-smoothing → Otsu threshold with a contrast-peak guard (manual override) → 6-connected components (largest / all / at seed) → gap closing for plaque → wall ring (thrombus, calcium) grown from the lumen → exact Euclidean distance transform. The wall ring is what makes *outer* diameters — the ones stent sizing uses — measurable. |
| **Centreline** | Centreline | Seeded Dijkstra on a distance-weighted cost with automatic end-point seeds, recentring on the lumen's centre of mass, 2 mm resampling, tangents and orthonormal frames. Tortuosity = path ÷ straight distance, plus the worst local angulation. |
| **Branches** | Centreline | Ring lobes are linked across stations, the ostium is refined from the lobe flanks, a probe follows the branch, and the clock position is re-measured at the ostium. Branches are named heuristically (renal / SMA / coeliac / IMA / iliac) and every name is editable. |
| **Analyse** | Analysis | Straight-line CPR of the whole vessel, cross-section perpendicular to the centreline (lumen + outer contour + clock marker), diameter profile, landing zones from the branches with calcium / thrombus grading, bifurcation angle, C-arm (LAO/RAO + CRA/CAU) angulation. |
| **Plan** | Stent plan | Main body and iliac limbs from manufacturer-flavoured ladders with 10–20 % oversizing, measured-vs-needed table, editable overrides, to-scale diagram, and warnings when a device does not exist for the measured size. |
| **Report** | Report | Interactive HTML report with inline SVG diameter / clock charts, JSON export, and binary STL of the lumen or the outer surface (largest component). |

The centreline is always oriented **proximal → distal** (the more superior end comes first, whichever seed was clicked),
so heights, zones and clocks read the way a vascular surgeon expects. Branch clocks follow the vascular convention:
seen from the feet, 12 = anterior, 3 = patient left, 6 = posterior. The main centreline reaches only one iliac — use
**Trace into a branch** (3D toolbar / Centreline tab) and click the far end of the other iliac: its own centreline is
traced from the aortic line, added to the branch list and planned as the second limb. If you do not, the plan lists
the missing limb instead of inventing one.

**Try it without a study**: *Synthetic CTA* generates a 200 × 200 × 172 abdominal CTA phantom (aorto-iliac aneurysm,
renal / SMA / IMA branches, spine, ribs, liver, kidneys) in the browser, so the whole workflow runs offline.

**Limits**: this is a research / demonstration tool, not a medical device — verify every measurement. WebGL2 is needed
for the 3D view (the 2-D CPR, profile and reports work without it). CPU only: a 512 × 512 × 600 CTA decimates
automatically and runs in a few seconds.

Code: `src/vessel/` (`segmentation.ts`, `centerline.ts`, `branches.ts`, `section.ts`, `analysis.ts`, `stent`/`stl.ts`,
`report.ts`, `scene.ts`, `VesselWorkspace.tsx`, `panels/`), tests in `tests/vessel.test.mjs`.

## 5. Development

```bash
npm run dev      # hot-reload dev server
npm run build    # package for distribution
npm run preview  # serve the built file locally

node tests/viewer-algorithms.test.mjs # curved MPR, physical brush, VRT mask replacement and ray-picking
node tests/vrt.test.mjs              # VRT feature tests against dist/ (needs Playwright)
node tests/dsa-oblique.test.mjs      # DSA, pixel shift and oblique MPR tests
node tests/bone.test.mjs             # smart bone removal: synthetic volumes + UI on the demo CT
node tests/vessel.test.mjs           # vessel analysis: segmentation → centreline → branches → plan → report/STL
```

Append `?debug` to the URL to expose `window.__store`, `window.__getFrame`, and the active VRT renderer
(`window.__vrt`) in the console; append `?empty` to skip the built-in sample study.

The browser suites also need Playwright's Chromium binary (`npx playwright install chromium`). They default to the
built `dist/index.html?debug`; set `APP_URL` to target a running debug-enabled app instead.

## 6. Scope

Not a medical device, not for diagnostic use. The built-in sample is a synthetic
phantom, and the viewer keeps every image in the browser — nothing is uploaded unless
you explicitly use Query or Send.
