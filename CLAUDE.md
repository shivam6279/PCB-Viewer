# PCB-Viewer

A static, client-side web app for Altium Designer and KiCad projects: schematic, PCB and 3D views with
cross-probing, any commit of the owner's GitHub repo, and side-by-side commit diffs. Personal tool for
the owner; hosted on GitHub Pages, nothing uploaded. Not affiliated with Altium or KiCad.

- **Git: commit only when the owner asks.** Branch `main`. The site is live (both repos public, the deploy
  workflow active): every `git push` to main deploys to Pages — say so before pushing.
- Verify before handing back: run it end to end (unit + browser tests, screenshots) — the owner should
  never be the first to find it broken.

## Commands
Node is not on PATH in the shell tools: prefix `export PATH="/c/Program Files/nodejs:$PATH" &&`.

```bash
npm test                 # unit tests (vitest)
npm run test:corpus      # corpus tests against D:/Projects/PCB (ALTIUM_CORPUS env to override)
npx tsc --noEmit -p .    # typecheck (TS 7)
npm run build            # typecheck + vite build
npm run e2e              # Playwright, real Chrome (channel "chrome"); builds + serves on :4173 itself
npm run dev -- --port 5173 --strictPort   # dev server for the owner
npm run index            # the GitHub index from the local PCB clone, into public/index (gitignored)
```
- Corpus: `D:/Projects/PCB` (44 boards). Main test project: `Cubli/Main Board/STM32` (Cubli.PrjPcb).
- The owner's machine is their workstation: run only the affected specs, one worker, against the running
  dev server (`npx playwright test -c scratch/pw-dev.config.ts <spec>`; scratch/ is gitignored —
  recreate: spread `playwright.config`, `baseURL: "http://localhost:5173"`, `webServer: undefined`,
  `testDir: "../e2e"`, `workers: 1`). Never loop full suites.
- `SHOTS_DIR=scratch/shots` makes the e2e specs save screenshots — look at them.
- GitHub e2e (`e2e/github.spec.ts`) is offline: `e2e/github-fixture.ts` answers `api.github.com`, the raw
  CDN and the site index from the corpus repo with the git CLI. The live check (`e2e/github-live.spec.ts`)
  runs only with `GITHUB_TOKEN` set.
- Dev server gotchas: its file watcher sometimes misses edits and keeps serving the old module — `touch`
  the file (check with `curl localhost:5173/src/...`). A stale vite process can survive on `[::1]:5173`.
- Shell heredocs/sed eat backslashes (`\d`, `\r\n`, `"\\1SYM"`): write files with the Write/Edit tools
  or a node script file, and grep afterwards.

## Code map
- `src/core/` is the engine: reading the files, drawing the schematic, PCB and 3D views, comparing. Everything else is the
  site's front end around it (React, stores, GitHub, remembered settings). The core takes settings as arguments and imports no
  React, no `zustand` but `zustand/vanilla`, no icons, no localStorage and nothing of `src/` outside itself
  (`core/boundary.test.ts`). A page with more to go by than the files hooks in from outside: `boardService(hooks)`
  (`3d/board-service.ts`: its own board bytes, model places and stamps) and `parseService(hooks)` on its own workers
  (`load3d`'s `boardWorker`, `separateWorkerParser`), `load3d`'s `next` (an edited board on the same worker: only the meshes
  that changed are built, `MeshCache`) and `readMesh`, `EngineEvents.press` (a press it keeps from the view). Another project
  using the core gets a change only when it takes a newer commit of this one.
- `src/github/` GitHub source: `config.ts` (OWNER, REPOS — the site reads only these; keep the deploy
  workflow's repo list in step), `client.ts` (fetch wrapper: ETags, paging, rate limits, ≤6 in flight,
  in-memory reuse when anonymous), `static-index.ts` (the index the deploy publishes: commits, branches,
  per-commit file lists — consulted before the API), `object-cache.ts` (IndexedDB by git sha, LRU 1 GB),
  `commit-source.ts` (`GitCommitSource`: one repo at one commit, rooted at the repo root; files from the
  raw CDN when anonymous), `discovery.ts`, `history.ts` (multi-folder commit merge), `route.ts` (hash
  URLs), `session.ts` (anonymous by default; optional pasted token), `project-tree.ts` (folders >
  projects; a folder holding just one project folds into it).
- `tools/build-index.mjs`: the index, from plain git on a blobless clone (no API). Run by
  `.github/workflows/pages.yml` on push, by hand, on a `pcb-push` repository_dispatch, and every 2 hours.
  Locally, `public/index` is refreshed only by `npm run index` (after pulling the PCB clone).
- Screens: `src/app/Home.tsx` (start: top bar + search, project tree, drop zone or the selected
  project's `ProjectDetails.tsx` history; a viewer left for it is parked in `store.parked` and offered
  back), `CommitSwitcher.tsx` (commit pickers + Compare); URL ↔ screen in `src/app/github-open.ts`.
  "Not the latest" (`newer-commits.ts`: newer commits that changed the project, on the default branch):
  an amber button by the viewer's commit picker (opens the newest) and a "N newer" badge on GitHub recents.
- Compare: `?vs=<sha>` on a commit URL. `src/app/compare.ts` loads the second commit on its own parse
  worker into `store.compare`; `src/core/diff/diff.ts` (pure) finds changed files by blob sha and changed PCB
  objects / SCH record groups by fingerprint. Views read their project through `src/app/pane.ts`
  (`PaneContext`: data, diff flag, red/green mark, viewport `ViewLink`s), so `src/shell/DiffArea.tsx`
  shows two side by side (mode "Both") with one shared layers panel. Marks (`src/core/diff/deltas.ts`, run by `src/app/use-deltas.ts` in
  Viewer) go on the commit SHOWN, against the other: Primary and Both mark A, Secondary marks B; green =
  only in it, red = only in the other (drawn where the other has it). Doc bar (`DeltaBar.tsx`, always
  there while comparing): status / "N changes" list, No deltas / Deltas / Deltas only (`store.deltas`).
  Part outlines follow the layer view by side. PCB compares ARTWORK, not objects (`src/core/diff/artwork.ts`, on `artwork.worker.ts`;
  Clipper side `artworkDifference` in `board-geometry.ts`): per layer the merged copper minus drills,
  mask openings, silk/paste/mech, drills, board shape; regions under 1 mil mean width dropped. A part
  moved/added/removed (matched by source id) is its outline, its own objects left out. Copper layers are
  paired by NAME (a restack renumbers keys; same key + other name = another layer unless most objects
  match); a layer in one board only is one change. Pieces gathered within 25 mil into areas no larger
  than 300 mil (`ARTWORK_CELL`; big pieces split by grid cell); "N changes" lists them, zooms both.
  Changed objects only say where to look; re-poured pours only where the poured copper differs.
  Blocks moved together (`src/core/diff/moves.ts`, pure): items in one commit only, keyed by shape relative to
  their own position, vote for their offset; the biggest offset first, split by place, >= 3 items (>= 8 with
  no part: via grids line up by chance). PCB: matched LAYER BY LAYER (a block is on one layer, shown only
  with it): loose objects + shifted parts (same turn/side, on their side copper layer); vias on Multi-Layer.
  Drawn as one box here, dashed box there, arrow. SCH: record markup made position-relative by `sch-moves.ts`.
- `src/core/kicad/` KiCad 6+ projects, read into the same shapes as Altium's (no altiumts): `sexpr.ts` (the
  S-expression reader), `pcb.ts` (.kicad_pcb -> PcbScene/PcbData; mm y-down -> mils y-up; layers get the
  scene's keys F.Cu->TOP, In1.Cu->MID-LAYER1, F.SilkS->TOPOVERLAY..., the rest keep KiCad names),
  `board3d.ts` (stackup, colours, models placed by a whole matrix `Board3dBody.place`: embedded
  kicad-embed:// (zstd), project files, else `library-models.ts`: KiCad's standard models from the
  kicad-packages3D GitLab API at the release of the board's KiCad version, cached in IndexedDB),
  `schematic.ts` (.kicad_sch -> SheetData: local labels = net labels, global labels and power = power,
  hierarchical labels = ports, sheet pins = entries; per-instance references; bus aliases),
  `render-sheet.ts` (SVG with the same data-i/k/o tags, so the view, PDF and diff work unchanged),
  `project.ts` (.kicad_pro; sheets found from the root sheet). Format chosen by the bytes:
  `src/core/parse/board.ts`, `src/core/parse/sheet.ts`. Compile: `naming.kicad` gives KiCad's net names
  ("/Sheet/NAME", "Net-(R1-Pad2)"), bus members joined by name, scope always hierarchical. Checked
  against netlists KiCad itself exports (`tests/corpus/kicad-compile.test.ts`, KiCad demos at
  `D:/Projects/KiCad-demos`, netlists by `kicad-cli sch export netlist` into scratch/kicad-ref).
- This repo is the viewer site. Pages for the owner's KiCad build (its 3D view, its compare window) live in that project, which has its
  own copy of what they need: never add code for it here.
- `src/source/` project sources (folder, dropped entries, zip; their shared types in `src/core/source/`). `src/core/model/` hierarchy, project load,
  per-sheet connectivity, project net compile (`compile.ts`). `src/core/parse/` altiumts wrappers, the parse
  worker (`parse.worker.ts` via Comlink) and `project-data.ts` (sheets + compile + board, built once).
- `src/core/sch/` (its React parts and `pdf/` in `src/sch/`) schematic view: vendored altiumts SVG renderer (`render/`, MIT, heavily extended),
  click/hover (`interaction.ts`, `sheet-scene.ts`), popups (`PortMenu.tsx`: `SchPopup` + the sheets a
  net reaches, on a click on a net/port/entry; `PartCard.tsx`: right-click on a part), per-instance
  texts and net colours written into the SVG (`sheet-text.ts`, shared with the PDF). Net labels are
  moved last in `prepare-svg.ts` (drawn over wires/buses). `pdf/`: Export PDF (doc bar, SCH tab;
  `SchPdfDialog.tsx` settings in `options.ts`: net colours (remembered), physical ("pages", always the
  default) or logical ("grouped"); jsPDF + svg2pdf, lazy): physical = one page per sheet instance in
  hierarchy order; logical = one page per schematic DOCUMENT (placed by REPEAT or by several sheet
  symbols alike): designators and net labels written as what the instances share + an orange italic *
  (`writeWildcardNames`, `wildcard` in `channel-note.ts`: R1_CAN0/1/2 -> R1_CAN*), under a band saying
  what * is per instance; links and parts/nets of a shared page go to its first instance's. Text in
  styled pieces is laid out piece by piece (`layOutPieces`); reset jsPDF's font before svg2pdf (it
  inherits whatever font measuring left, e.g. italic). The sheets' own fonts embedded
  from this computer (`local-fonts.ts`, `queryLocalFonts` asked straight from the click), else standard
  PDF fonts (`svg-for-pdf.ts`: baselines, overlines, CP1252); links port↔entry↔symbol (`links.ts`,
  corpus-checked). A click on a part / wire run / label / power port runs PDF JavaScript
  (`click-menus.ts`; link order: parts, nets, then ports on top): app.popUpMenu of the part's details
  (`part-facts.ts`, shared with the card) or of the sheets a net is on, each a named /FitR destination
  (catalog /Dests) zoomed to the net. Acrobat and Reader only; Chrome's viewer ignores JavaScript link
  actions (tested: also Altium's own PDFs). jsPDF writes no JavaScript links: placeholder URI links are
  rewritten in the finished file at equal length. No parts/nets list pages (the owner did not want them). Blankets (record 225, in the
  Additional stream like harnesses) are drawn by `render-harness.ts`. Title-block expressions (=Copy(DocumentName, 1, ...), 'Sheet ' + SheetNumber) are
  evaluated in `render/special-string-expression.ts`; the app supplies =VariantName and the commit.
- `src/core/pcb/` (its React parts in `src/pcb/`) PCB view: `scene.ts` (board → shapes per layer, worker side), `layers.ts` (layer
  names/colours/order), `draw.ts` (Canvas2D renderer), `labels.ts` (net labels), `hit.ts`,
  `selection.ts` (selection ↔ board objects), `nets.ts` (routed length, layers used), `PcbView.tsx`,
  `LayersPanel.tsx` (flip, layer mode, object types), `LayerLegend.tsx` (layers on the board:
  eye, current layer, mode/side chips), `layer-state.ts` (LayerState: visible, current, mode all/highlight/only,
  flip; pure + tested), `stackup.ts` (the V9 stack records -> layer table; `PcbData.stackup`) + `StackupDialog.tsx`
  (doc-bar Stackup: cross-section bands + layer table, a modal portalled to body), `stroke-font.ts` (generated by `tools/gen-stroke-font.mjs`).
- `src/core/3d/` (its React parts, `options.ts`, `look.ts` and `step-settings.ts` in `src/3d/`) 3D view (three.js, lazy-loaded). Data side, in its own worker (`board.worker.ts` over `board-service.ts`, one per side
  of a comparison, never the parse worker): `board3d.ts` (stack with depths, the board's saved 3D colours,
  component bodies + placement), `board-geometry.ts` (the layered board: copper per layer and object type
  with drills cut out, dielectric bands, masks with openings, silk, plated barrels — clipper-lib + earcut;
  big many-hole faces are triangulated in tiles), STEP files. `prefetch.ts` loads it all (plus STEP
  meshes: `step.worker.ts` pool, IndexedDB cache by hash, `step-styles.ts` colours) in the background
  when a project opens. View side: `board-layers.ts`, `materials.ts` (the selection dimmer),
  `components.ts`, `engine.ts` (camera, lights, mouse, picking), `orbit.ts` (pivot maths), `View3d.tsx`,
  `ObjectsPanel.tsx`.
- Solder (`solder.ts`, Solder in the View card; off at first, built when first shown): every soldered pad gets a flat layer over
  its bare copper, and a joint where the part's own model reaches it. Bare copper (`wettedCopper`): the pad and its net's
  other copper showing in its mask opening (10 mil round it if the opening is a wide one). Through-hole: the pin cut across at
  the joint's height. Surface mount: a height over a grid of that copper, falling away from the metal down at it (undersides
  and walls; metal or plastic by `metal.ts`: by colour, share of the part, its other colours, kind of part; pure), as high as each wall's own metal goes; not up a wall that runs over several
  pins' pads (a body drawn without terminals) or stands on another metal (a lens). No part is named; no model: flat only.
- Bare copper, in every 3D view and the STEP export: the silkscreen is cut away from it with a clearance (`noSilk` in
  `board-geometry.ts`; 0.15 mm, `silkClearance` in `options.ts`, set in the doc bar's gear (`Preferences` in `Hotkeys.tsx`), remembered in the
  browser; a change rebuilds only the silkscreen meshes). A tented via partly on a bare pad, even its ring alone, or with its hole
  partly in a mask opening, is open on that side (`exposed-vias.ts`, applied to the scene by the 3D side only: a commit comparison
  must see the vias as the files have them).
- View card (`ViewCard.tsx`, top left, folds and drags like the PCB Layers card): projection, look, solder, selected copper; under it the
  Realistic look's settings. The settings: `core/3d/look-state.ts`; remembered by `src/3d/look.ts` (localStorage `view3d.look`).
- Realistic look (`src/core/3d/realistic/`, off by default, a dynamic import from View3d: nothing of it may load while off). `realistic.ts` is the
  controller: it draws in place of the engine's own picture (`BoardEngine.painter`), a coarse frame while the view moves, passes until clean at rest,
  a new picture when what is shown changes (`content`). `trace.ts` the path tracer (WebGL2 fragment shaders, `*.glsl`; in main.glsl's long lines
  `//` swallows the rest: use `/* */`; MASK, COPPER, FILL, BARREL are filled in by `program()`), `tree.worker.ts`/`part.worker.ts` its tree,
  `shapes.worker.ts` masks with openings of the pads' own size + `joints.ts` the solder (its own, finer than `solder.ts`; remade as fine as it is seen),
  `lamps.ts` the lights as studio lamps while a slider is held. For looking only (`looking` in View3d): nothing picked, hovered or measured, the
  selection put aside until the other look or view. KiCad's "do not populate" parts are left out. One board only: not side by side, not while the
  STEP export panel is open. Snapshot (doc bar, `SnapshotTool.tsx`): 4K/6K/8K PNG, traced in tiles.
- STEP faces the converter loses (`step-repair.ts`, pure): occt's mesher drops the middle of a long thin tube (a bond wire swept as one
  B-spline face), at any fineness. A face with slivers is matched to a B-spline surface of the file by where its corners lie and cut again
  over the whole surface; only faces bounded by a seam and two ends.
- See-through parts: the body's own opacity (Altium, KiCad) times what the STEP file gives a solid or face (`step-styles.ts`; a
  transparency of exactly 1 means not set: exporters write it on solid black diodes). In `StepMesh.colors` the alpha is the opacity (0: no
  colour). `clearSplit` (`components.ts`) draws a model's own see-through faces as a second mesh (`userData.clear`). Realistic: material
  `clear` in `trace.ts`/`main.glsl`: refracts (1.5), tints with depth, milky and frosted (blurred) by its opacity, lets the lamps' light by (no shadow); a model's
  metal stays metal under a whole-body opacity. No LED lens is guessed.
- STEP export (`src/core/3d/step-export/`, `exportStep` in the 3D worker): doc-bar Export STEP opens
  `StepExportPanel.tsx` docked on the right of the 3D view (settings in `store.stepDraft`, null = closed).
  While open the view shows the export itself: `exportPreview` (the same `outerLayers` and heights as the
  file, built on a second board worker so it never waits behind the size estimate; ~1-2 s on Cubli,
  cached per setting) in place of the board's layers (`engine.setExportPreview`), and the parts the file
  writes — ALL bodies, variant not-fitted and hand-hidden ones too, as the export does. "Leave out small
  parts": surface-mount parts whose model's largest side is under the size (`small-parts.ts`, worked
  out on the page from the converted meshes, passed to the export as component indexes).
  Copper as solid layers or painted pads, the mask as solid layers or board colour (`stepStyle`: board colour
  never under solid copper; painted pads take it): one board solid whose top/bottom faces are split into
  coloured faces (`StepWriter.splitPrism`, rings from `paintTree`, kept 1 mil off the edge and holes; every
  edge shared by exactly two faces, checked on every corpus board).
- Views stay mounted once opened and are switched by OPACITY on their own compositor layers (`.view-pane`),
  never display:none: a display:none pane came back at 0x0 and resized + redrew its whole canvas/SVG at
  device resolution on every switch. PCB and 3D are built ahead, hidden, in idle time; hidden views defer
  redraws to idle (`src/core/util/idle.ts`). Popups portal to `document.body` (a pane is a stacking context).
- `src/core/bom/` BOM tab: `bom.ts` (pure) groups parts into lines: parts from the board (compiled designators,
  schematic parameters joined by source path), else the compiled schematics; a `.BomDoc` has no designators,
  only catalog items keyed `<library>[/<table>]\<item>` with part choices, matched to parts by that key
  (`libraryItem`). Built in the parse worker (`ProjectData.bom`); `BomView.tsx` is the table.
- `src/shell/` top bar, tree (M/A/D badges when comparing), doc bar (mode bar), Inspector, ViewArea.
  Doc bar: the SCH/PCB/3D/BOM tabs always show whole; what does not fit beside them goes, one item at a time (`foldOrder`
  in `DocBar.tsx`, room worked out in `docbar-fit.ts`), into the More menu at its right end. A new tool is one entry in `tools`.
- `src/app/store.ts` zustand: screen, parked viewer, compare, project data, `selection`, focus/jump.

## Must-know facts (each cost real debugging)
- Net names / connectivity: see the `compile.ts` header. Verified exact on Cubli: every PCB net's pads ↔
  one compiled net, all 286 names. Components link to the board by their source path
  (`\1OCQKBGNW\SRADDCIC\BHDUXFNR`, channel index prefixed for REPEAT). **Show physical designators everywhere** (R5_ESC_2,
  TVS1_CAN0); the logical one (R5_ESC, TVS1) only as an aside in the inspector. A PCB part record holds
  only the logical SOURCEDESIGNATOR (repeats across channels); the physical one is the text of its
  designator string (`physicalDesignators` in extract-pcb.ts). With a board, compile takes those by
  source path (the channel format misses sheets placed by several sheet symbols, and boards annotated on
  their own); the schematic view writes each instance's onto its designator texts.
- PCB layer colours are not in the file: the default scheme keyed by the layer's V7 identity (GND 1 is
  Mid-Layer 3 → green). Stack order from the V9 stack. See `layers.ts`.
- Custom-shaped pads: the pad record is a 1 mil placeholder; the copper is a region whose PADINDEX is the
  pad's position in the pad list counted from 1 (checked by net on every corpus board). `scene.ts` makes
  that region the pad's shape (owned by the part), not loose copper.
- Footprint pictures (inspector, `pcb/footprint-svg.ts`) are per FOOTPRINT, not per placement: drawn once
  from one placement (0° on top if any), turned back and un-mirrored, every layer as its top-side
  counterpart, courtyard/origin greyed. The frame is computed from the turned geometry: an SVG `getBBox`
  of a transformed group is the box of the turned box and made every rotation frame differently.
- PCB rendering: every layer ~85% opaque so layers blend; polygon pours ~25%; vias/through-hole pads are
  copper on every layer they span, silver Multi-Layer on top in the full view; via holes translucent
  brown, pad holes teal; selection = whole board greyscale except the selection.
- Net labels: one size for every label in a view, from the zoom only; drawn live every frame (not into
  the cached bitmap); pads → vias → tracks, never overlapping.
- PCB smoothness: pan/zoom shift a cached bitmap (margin ½ view per side, half-res draft mid-pan, full
  redraw on settle); layer paths are chunked in a 12×12 grid so redraws fill only what is in view.
- Schematic net colours come from the compiled net (`ProjectData.wireColors`), so a colour on 12V also
  colours it where lower sheets call it V_GATE_DRIVE.
- PCB interaction: hover/selection box = extent of the whole footprint except text, 2 px; only objects
  shown in the current layer view can be hovered/picked; click inside a part picks the part, even on its pads:
  a part's pads are picked only once it (or a pad of it) is selected (`openPart`; 3D picks pads first); double-click
  selects the net under the cursor, looking past parts; right-click lists everything there; with
  something selected there is no hover box (a selected pad's part stays outlined) and a click outside the
  selection only clears it (`hitInSelection`); Shift-hover outlines (white, fixed screen width) the copper of the current layer's net under the cursor
  (live view, per layer the merged shape stroked then cut out; eased per net: `drawNetGlow`), starting only when the mouse moves onto
  a net after Shift is pressed (`shiftHover`); the camera + layer state survive tab switches (`savedViews` in PcbView).
- 3D: colours from the board's `3DCONFIGURATION` (KiCad: mask, silkscreen and laminate from the stackup; copper is not in
  the file. What it does not name: `boardColors` in `kicad/board3d.ts`, bare FR4 a pale cream, lighter than the copper or traces
  vanish under a dark mask); the prepreg's own colour is read but not drawn; the bare board is the core (FR4) colour under the
  translucent mask; even lighting fixed to the board, no specular. STEP placement: top
  `T(x,y,dz)·Rz·Ry·Rx`, bottom `T(x,y,-T-dz)·Rx(180°)·Rz·Ry·Rx` (corpus test checks all 441 Cubli bodies).
  occt-import-js returns colours LINEAR and misses/misorders some styles: solid colours come from
  `step-styles.ts`, mapped by solid + face order. Camera state is relative to the board's geometric
  centre (orientation + distance + a screen-plane offset; never a world-space target). A mouse drag turns
  about the point it was grabbed at (part or board; beside the board, the board's centre: `grabbed` in `engine.ts`), the view
  cube about the middle of the screen at the board's mid-plane (`rotationPivot`, `orbit.ts`). Ray tests through three-mesh-bvh trees
  built in the 3D worker (keep ALL serialised fields). A net/object highlight is a second render pass over
  a cleared depth buffer. Bump `CACHE_VERSION` in `step-mesh.ts` whenever mesh/colour output changes.
- Keys: 1-4 switch SCH/PCB/3D/BOM (Viewer, `tabEnabled`); on PCB, Shift+S layer mode, Ctrl+Shift+wheel and
  +/- step the current layer through the visible ones, F mirrors, Esc clears the selection,
  Shift+Tab steps the selection through everything under the last click (`hitsAt`; right-click lists it);
  on 3D, F turns the board over (top <-> bottom): half a turn about the screen's vertical laid flat on the board,
  through the board centre (from the side: the line of sight laid flat), eased (`flip`).
- 3D with copper selected (`copper-view.ts`; Copper in the View card, Shift+S steps): Normal (default: the
  copper drawn in the scene in the board's own copper colour (never another highlight colour), so parts and board cover it), Path view (all of it over a greyed board, the
  overlay pass), Single layer (the layer mode "only", highlight filtered to that layer). No net labels at rest: over highlighted
  copper that shows (`highlightedAt`), its name at the cursor; the selected nets' table (`SelectedNets` in View3d,
  on the canvas under the toggle): over a row, that net's labels and a white border round its copper (`setBorder`); elsewhere on the
  table, every net's labels. Those labels (`net-tags.ts`): only one net selected, a single label beside its copper; several, with room
  beside the board (every spot within `ARROW_PX` of a free place round the hull of what is drawn), up to 2 labels per net off it with
  arrows to up to 8 spots, each stopping short of the copper; else (zoomed in) up to 4 labels beside their copper, no arrows.
  Spots only on copper that shows (`uncovered`, else `copperInView`'s screen grid), where they name the most not named yet.
  White, framed in the board's copper colour.
  Pinned: while the view moves they only follow the board or fade out; new ones are placed once it rests.
  Normal's levels (`COPPER_LEVELS`): copper under the mask at 50% (told apart by the stencil the
  mask material writes), everything else fully desaturated at the same brightness (`Dimmer.mute`). The net's exposed copper
  (`GeoMesh.exposed`: outer copper cut to the mask openings, `exposedMesh`) is drawn in full in the overlay pass, through
  part bodies but not the board (front faces only).
- 3D view cube (`ViewCube.tsx`, top right, see-through, faces depth-sorted with preserve-3d): CSS 3D faces set from
  the camera after every frame (`onRender`); a face click eases the view straight to that side about the
  middle of the screen (`rotationPivot`; `showFace`, faces in `CUBE_FACES`); a drag on it turns the board; hover arrows turn about one
  view axis (`stepTurn` a quarter turn on click, `turnAbout` on drag).
- Browser tab title: `PCBV-<project name>` while a project is open, else `PCBV` (App.tsx).
- Test hooks: `.pcb-canvas.__pcb` = `{ scene, toClient(x,y), camera(), layers(), view(cx,cy,scale), timing(), hover(), padPart(), glow(), pick(x,y), hits(x,y) }`;
  SVG schematic records carry `data-i` (record index), `data-k` (kind), `data-o` (owner).
  `.view3d-canvas.__view3d` = the BoardEngine (`toClient`, `stats()`, `rotationPivot()`, `fitView`, `setView`, `pick`).
