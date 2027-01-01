// The board as real 3D geometry, built from the PCB scene (worker side, pure): every copper layer at
// its depth in the stack with the drill holes cut out of it, the dielectric between them (banded by
// layer, so the board's edge shows the stack), the solder masks with their openings, the silkscreen,
// and a plated barrel in every plated hole. Polygons are unioned and cut with Clipper2, then
// triangulated with earcut. (clipper-lib, the JS port of Clipper 6: clipper2-js returned wrong
// differences and an empty polygon tree.) Meshes are split by layer and object type, so the Objects panel can hide
// a type without a rebuild. Output: plain typed arrays in world mm (board-centred, z = 0 at the top
// surface, the board extending to -thickness).
import * as ClipperNs from "clipper-lib"
import earcut from "earcut"
import { arcSteps, CURVE_TOLERANCE } from "../pcb/curves"
import { primsBox, type PcbObject, type PcbScene, type Prim } from "../pcb/scene"
import type { Board3d, StackLayer } from "./board3d"
import { ARTWORK_CELL, ARTWORK_DRILLS, ARTWORK_OUTLINE } from "../diff/artwork-keys"

export const MM = 0.0254
export const SCALE = 100 // clipper units per mil
const SILK_LIFT = 0.006 // mm above the mask
const TILE_HOLES = 48 // holes per triangulation tile (see capTiled)

export type GeoRole = "copper" | "dielectric" | "mask" | "silk" | "barrel" | "paint" // paint: colour on the board's face (the export's painted pads and board colour)

export interface GeoMesh {
	role: GeoRole
	layer: string // stack key (TOP, MID-LAYER3, DIELECTRIC10, TOPSOLDER, TOPOVERLAY…)
	kind: string // Objects-panel kind (track, pad, via, polygon…) or "" for the board itself
	core?: boolean // dielectric: core (else prepreg)
	// A serialised three-mesh-bvh tree for ray tests (built in the 3D worker), all its fields kept (the
	// format version matters) except the index, which is the mesh's own.
	bvh?: { roots: ArrayBuffer[]; [field: string]: unknown }
	positions: Float32Array
	normals: Float32Array
	index: Uint32Array
	exposed?: boolean // highlight copper: only what the solder mask leaves open on an outer layer, its outer face
	edges?: Float32Array // highlight copper: its outline on both faces (exposed: the outer one), as line segments (x, y, z pairs)
}

export interface BoardGeometry {
	meshes: GeoMesh[]
}

// The Objects-panel kind an object belongs to (Polygons = poured regions).
export function kindOf(obj: PcbObject): string {
	if (obj.kind === "region" && obj.pour) return "polygon"
	return obj.kind
}

// clipper-lib is CommonJS: Node hands it over as the default export, bundlers as the namespace.
const ClipperLib = ((ClipperNs as unknown as { default?: typeof ClipperNs }).default ?? ClipperNs) as typeof ClipperNs
type Path64 = ClipperNs.Path
type Paths64 = ClipperNs.Paths
type PolyTree64 = ClipperNs.PolyTree
type PolyPathBase = ClipperNs.PolyNode
const NONZERO = ClipperLib.PolyFillType.pftNonZero
const isPositive = (p: Path64) => ClipperLib.Clipper.Orientation(p)

function run(type: ClipperNs.ClipType, subject: Paths64, clip?: Paths64): Paths64 {
	const c = new ClipperLib.Clipper()
	c.AddPaths(subject, ClipperLib.PolyType.ptSubject, true)
	if (clip?.length) c.AddPaths(clip, ClipperLib.PolyType.ptClip, true)
	const out: Paths64 = []
	c.Execute(type, out, NONZERO, NONZERO)
	return out
}

export function inflate(paths: Paths64, delta: number, miter: boolean): Paths64 {
	const o = new ClipperLib.ClipperOffset(4, tolerance * SCALE)
	o.AddPaths(paths, miter ? ClipperLib.JoinType.jtMiter : ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon)
	const out: Paths64 = []
	o.Execute(out, delta)
	return out
}

// --- prims -> clipper paths ------------------------------------------------------------------------

// Curves are cut so no chord strays more than CURVE_TOLERANCE from the true arc (a 0.45 mm via ring:
// ~48 sides; see pcb/curves.ts), so holes and rings read as circles even zoomed right in.
// Inner copper is mostly hidden in the board, and there is the most of it: a little coarser, still round when
// its layer is shown alone.
const INNER_TOLERANCE = 0.05
let tolerance = CURVE_TOLERANCE
function withTolerance<T>(t: number, run: () => T): T {
	const before = tolerance
	tolerance = t
	try {
		return run()
	} finally {
		tolerance = before
	}
}
const segs = (r: number, sweep = Math.PI * 2) => Math.max(8, arcSteps(r, sweep, tolerance))
const pt = (x: number, y: number) => ({ X: Math.round(x * SCALE), Y: Math.round(y * SCALE) })

// A circle as a polygon whose sides touch it from outside (circlePath's corners lie on it).
function circleAround(x: number, y: number, r: number): Path64 {
	const n = Math.max(16, segs(r))
	const R = r / Math.cos(Math.PI / n)
	return Array.from({ length: n }, (_, i) => pt(x + R * Math.cos((i / n) * Math.PI * 2), y + R * Math.sin((i / n) * Math.PI * 2)))
}

function circlePath(x: number, y: number, r: number): Path64 {
	const n = Math.max(16, segs(r))
	const p = ([] as Path64)
	for (let i = 0; i < n; i++) {
		const a = (i / n) * Math.PI * 2
		p.push(pt(x + r * Math.cos(a), y + r * Math.sin(a)))
	}
	return p
}

function capsulePath(x1: number, y1: number, x2: number, y2: number, r: number): Path64 {
	const len = Math.hypot(x2 - x1, y2 - y1)
	if (len < 1e-6) return circlePath(x1, y1, r)
	const a = Math.atan2(y2 - y1, x2 - x1)
	const n = Math.max(6, Math.ceil(segs(r) / 2))
	const p = ([] as Path64)
	for (let i = 0; i <= n; i++) {
		const t = a - Math.PI / 2 + (i / n) * Math.PI
		p.push(pt(x2 + r * Math.cos(t), y2 + r * Math.sin(t)))
	}
	for (let i = 0; i <= n; i++) {
		const t = a + Math.PI / 2 + (i / n) * Math.PI
		p.push(pt(x1 + r * Math.cos(t), y1 + r * Math.sin(t)))
	}
	return p
}

function arcStrokePath(cx: number, cy: number, r: number, a0deg: number, a1deg: number, w: number): Path64 {
	const a0 = (a0deg * Math.PI) / 180, a1 = (a1deg * Math.PI) / 180
	const hw = w / 2
	const n = segs(r + hw, a1 - a0)
	const p = ([] as Path64)
	for (let i = 0; i <= n; i++) {
		const a = a0 + ((a1 - a0) * i) / n
		p.push(pt(cx + (r + hw) * Math.cos(a), cy + (r + hw) * Math.sin(a)))
	}
	const capN = Math.max(4, Math.ceil(segs(hw) / 2))
	const ex = cx + r * Math.cos(a1), ey = cy + r * Math.sin(a1)
	for (let i = 1; i < capN; i++) {
		const t = a1 + (i / capN) * Math.PI
		p.push(pt(ex + hw * Math.cos(t), ey + hw * Math.sin(t)))
	}
	const ri = Math.max(r - hw, 0)
	for (let i = n; i >= 0; i--) {
		const a = a0 + ((a1 - a0) * i) / n
		p.push(pt(cx + ri * Math.cos(a), cy + ri * Math.sin(a)))
	}
	const sx = cx + r * Math.cos(a0), sy = cy + r * Math.sin(a0)
	for (let i = 1; i < capN; i++) {
		const t = a0 + Math.PI + (i / capN) * Math.PI
		p.push(pt(sx + hw * Math.cos(t), sy + hw * Math.sin(t)))
	}
	return p
}

function ringPath(ring: number[]): Path64 {
	const p = ([] as Path64)
	for (let k = 0; k + 1 < ring.length; k += 2) p.push(pt(ring[k]!, ring[k + 1]!))
	return p
}

// A prim's filled area as paths wound for a NonZero union: outlines positive, holes negative.
export function primPaths(p: Prim, out: Paths64) {
	const add = (path: Path64, hole = false) => {
		if (path.length < 3) return
		if (isPositive(path) === hole) path.reverse()
		out.push(path)
	}
	switch (p.t) {
		case "circle":
			add(circlePath(p.x, p.y, p.r))
			break
		case "seg":
			add(capsulePath(p.x1, p.y1, p.x2, p.y2, p.w / 2))
			break
		case "arc":
			if (p.w > 0) add(arcStrokePath(p.x, p.y, p.r, p.a0, p.a1, p.w))
			break
		case "poly":
			p.rings.forEach((ring, i) => add(ringPath(ring), i > 0))
			break
		case "text":
			break // TrueType text: not drawn in 3D yet
	}
}

export const union = (paths: Paths64) => run(ClipperLib.ClipType.ctUnion, paths)

function difference(subject: Paths64, clip: Paths64): PolyTree64 {
	const c = new ClipperLib.Clipper()
	c.AddPaths(subject, ClipperLib.PolyType.ptSubject, true)
	if (clip.length) c.AddPaths(clip, ClipperLib.PolyType.ptClip, true)
	const tree = new ClipperLib.PolyTree()
	c.Execute(ClipperLib.ClipType.ctDifference, tree, NONZERO, NONZERO)
	return tree
}

// A copper pour: an area (a ring, mils) less everything in keepouts grown by the clearance, as the
// rings of an even-odd filled polygon (outlines and their holes).
export function pourRings(area: number[], keepouts: Prim[], clearance: number): number[][] {
	const avoid = ([] as Paths64)
	for (const p of keepouts) primPaths(p, avoid)
	const ring = ringPath(area)
	if (!isPositive(ring)) ring.reverse()
	return run(ClipperLib.ClipType.ctDifference, [ring], inflate(union(avoid), clearance * SCALE, false)).map(p => p.flatMap(q => [q.X / SCALE, q.Y / SCALE]))
}

function treeOf(paths: Paths64): PolyTree64 {
	return difference(paths, ([] as Paths64))
}

// --- triangulation ---------------------------------------------------------------------------------

class MeshBuilder {
	positions: number[] = []
	normals: number[] = []
	index: number[] = []

	constructor(readonly cx: number, readonly cy: number) {}

	private xy(p: { X: number; Y: number }): [number, number] {
		return [(p.X / SCALE - this.cx) * MM, (p.Y / SCALE - this.cy) * MM]
	}

	// Flat faces of a polygon set at height z, facing up (+z) or down.
	cap(tree: PolyTree64, z: number, up: boolean) {
		const visit = (node: PolyPathBase) => {
			for (const child of node.Childs()) {
				if (child.IsHole()) continue
				if (child.Childs().length > TILE_HOLES) this.capTiled(child, z, up)
				else this.capPolygon(child, z, up)
				for (const hole of child.Childs()) visit(hole)
			}
		}
		visit(tree)
	}

	// Both faces of a slab: triangulated once, the lower face the upper one turned over.
	caps(tree: PolyTree64, top: number, bottom: number) {
		const v0 = this.positions.length / 3, i0 = this.index.length
		this.cap(tree, top, true)
		const v1 = this.positions.length / 3, i1 = this.index.length
		for (let v = v0; v < v1; v++) {
			this.positions.push(this.positions[v * 3]!, this.positions[v * 3 + 1]!, bottom)
			this.normals.push(0, 0, -1)
		}
		const d = v1 - v0
		for (let i = i0; i < i1; i += 3) this.index.push(this.index[i]! + d, this.index[i + 2]! + d, this.index[i + 1]! + d)
	}

	// earcut bridges holes in quadratic time: a board face with thousands of drills (LedFlex: 3321)
	// is cut into tiles of a few dozen holes each and triangulated tile by tile.
	private capTiled(node: PolyPathBase, z: number, up: boolean) {
		const holes = node.Childs().map(h => {
			const ring = h.Contour()
			let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity
			for (const p of ring) {
				a = Math.min(a, p.X)
				b = Math.min(b, p.Y)
				c = Math.max(c, p.X)
				d = Math.max(d, p.Y)
			}
			return { ring, box: [a, b, c, d] as const }
		})
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
		for (const p of node.Contour()) {
			x0 = Math.min(x0, p.X)
			y0 = Math.min(y0, p.Y)
			x1 = Math.max(x1, p.X)
			y1 = Math.max(y1, p.Y)
		}
		const n = Math.ceil(Math.sqrt(node.Childs().length / TILE_HOLES))
		const sx = (x1 - x0) / n, sy = (y1 - y0) / n
		for (let i = 0; i < n; i++)
			for (let j = 0; j < n; j++) {
				const ax = Math.floor(x0 + i * sx), bx = i === n - 1 ? x1 : Math.floor(x0 + (i + 1) * sx)
				const ay = Math.floor(y0 + j * sy), by = j === n - 1 ? y1 : Math.floor(y0 + (j + 1) * sy)
				const cell: Path64 = [{ X: ax, Y: ay }, { X: bx, Y: ay }, { X: bx, Y: by }, { X: ax, Y: by }]
				const c = new ClipperLib.Clipper()
				c.AddPath(node.Contour(), ClipperLib.PolyType.ptSubject, true)
				for (const h of holes) if (h.box[2] >= ax && h.box[0] <= bx && h.box[3] >= ay && h.box[1] <= by) c.AddPath(h.ring, ClipperLib.PolyType.ptSubject, true)
				c.AddPath(cell, ClipperLib.PolyType.ptClip, true)
				const tile = new ClipperLib.PolyTree()
				c.Execute(ClipperLib.ClipType.ctIntersection, tile, ClipperLib.PolyFillType.pftEvenOdd, NONZERO)
				for (const part of tile.Childs()) if (!part.IsHole()) this.capPolygon(part, z, up)
			}
	}

	private capPolygon(node: PolyPathBase, z: number, up: boolean) {
		// Triangulated on the exact integer coordinates, after dropping near-duplicate and collinear
		// points (they left hairline cracks along earcut's hole bridges).
		const flat: number[] = []
		const holes: number[] = []
		const pushRing = (ring: Path64) => {
			for (const p of ClipperLib.Clipper.CleanPolygon(ring, 1.5)) flat.push(p.X, p.Y)
		}
		pushRing(node.Contour())
		for (const h of node.Childs()) {
			const before = flat.length
			holes.push(before / 2)
			pushRing(h.Contour())
			if (flat.length - before < 6) {
				flat.length = before
				holes.pop()
			}
		}
		if (flat.length < 6) return
		const tris = earcut(flat, holes, 2)
		const base = this.positions.length / 3
		for (let i = 0; i < flat.length; i += 2) {
			const [x, y] = this.xy({ X: flat[i]!, Y: flat[i + 1]! })
			this.positions.push(x, y, z)
			this.normals.push(0, 0, up ? 1 : -1)
		}
		for (let i = 0; i < tris.length; i += 3) {
			// earcut winds as the input; make every triangle face its normal.
			const a = base + tris[i]!, b = base + tris[i + 1]!, c = base + tris[i + 2]!
			const ax = this.positions[a * 3]!, ay = this.positions[a * 3 + 1]!
			const cross = (this.positions[b * 3]! - ax) * (this.positions[c * 3 + 1]! - ay) - (this.positions[b * 3 + 1]! - ay) * (this.positions[c * 3]! - ax)
			if (cross > 0 === up) this.index.push(a, b, c)
			else this.index.push(a, c, b)
		}
	}

	// Side walls of every contour of a polygon set between z0 (top) and z1, facing out of the material
	// (or into it, for barrels seen from inside a hole: inward = true).
	// skip: leaves out an edge (from, to; clipper units), e.g. one lining a drilled hole.
	walls(tree: PolyTree64, z0: number, z1: number, inward = false, skip?: (a: ClipperNs.IntPoint, b: ClipperNs.IntPoint) => boolean) {
		const visit = (node: PolyPathBase) => {
			for (const child of node.Childs()) {
				this.wallRing(child.Contour(), child.IsHole(), z0, z1, inward, skip)
				visit(child)
			}
		}
		visit(tree)
	}

	wallRing(ring: Path64, hole: boolean, z0: number, z1: number, inward = false, skip?: (a: ClipperNs.IntPoint, b: ClipperNs.IntPoint) => boolean) {
		const n = ring.length
		if (n < 3) return
		const pts = ring.map(p => this.xy(p))
		// Material lies left of a CCW outline and right of a CW hole: outward is (dy, -dx) for both
		// when outlines run CCW and holes CW.
		const ccw = signedArea(pts) > 0
		const flip = (hole ? !ccw : ccw) ? 1 : -1
		const sign = inward ? -flip : flip
		// Smooth normals across shallow corners (round holes, arcs), sharp at real corners.
		const edgeN: [number, number][] = []
		for (let i = 0; i < n; i++) {
			const [x0, y0] = pts[i]!, [x1, y1] = pts[(i + 1) % n]!
			const dx = x1 - x0, dy = y1 - y0
			const l = Math.hypot(dx, dy) || 1
			edgeN.push([(sign * dy) / l, (-sign * dx) / l])
		}
		for (let i = 0; i < n; i++) {
			if (skip?.(ring[i]!, ring[(i + 1) % n]!)) continue
			const [x0, y0] = pts[i]!, [x1, y1] = pts[(i + 1) % n]!
			const ne = edgeN[i]!
			const smooth = (j: number) => {
				const other = edgeN[(j + n) % n]!
				if (ne[0] * other[0] + ne[1] * other[1] < Math.cos((40 * Math.PI) / 180)) return ne
				const sx = ne[0] + other[0], sy = ne[1] + other[1]
				const l = Math.hypot(sx, sy) || 1
				return [sx / l, sy / l] as [number, number]
			}
			const n0 = smooth(i - 1), n1 = smooth(i + 1)
			const base = this.positions.length / 3
			this.positions.push(x0, y0, z0, x1, y1, z0, x1, y1, z1, x0, y0, z1)
			this.normals.push(n0[0], n0[1], 0, n1[0], n1[1], 0, n1[0], n1[1], 0, n0[0], n0[1], 0)
			// Front face towards the normal.
			const ex = x1 - x0, ey = y1 - y0
			const faces = ne[0] * ey - ne[1] * ex < 0 // normal on the right of the edge, seen from above
			if (faces) this.index.push(base, base + 1, base + 2, base, base + 2, base + 3)
			else this.index.push(base, base + 2, base + 1, base, base + 3, base + 2)
		}
	}

	get empty() {
		return this.index.length === 0
	}

	mesh(role: GeoRole, layer: string, kind: string, extra: Partial<GeoMesh> = {}): GeoMesh {
		return { role, layer, kind, ...extra, positions: new Float32Array(this.positions), normals: new Float32Array(this.normals), index: new Uint32Array(this.index) }
	}
}

function signedArea(pts: [number, number][]) {
	let a = 0
	for (let i = 0; i < pts.length; i++) {
		const [x0, y0] = pts[i]!, [x1, y1] = pts[(i + 1) % pts.length]!
		a += x0 * y1 - x1 * y0
	}
	return a / 2
}

// --- the board -------------------------------------------------------------------------------------

interface Drill {
	kind: string // the owner's Objects-panel kind (via, pad)
	path: Path64
	// For inner layers, whose hole edges hide behind the barrel: a coarser polygon drawn just outside
	// the hole (never inside the barrel).
	coarse: Path64
	from: number // stack index of the first copper layer it passes
	to: number
	plated: boolean
	tentTop: boolean // a tented via: the mask stays closed over it
	tentBottom: boolean
	circle?: { x: number; y: number; r: number } // a round hole (mils)
}

interface Context {
	scene: PcbScene
	board: Board3d
	cx: number
	cy: number
	copper: StackLayer[] // copper layers, top to bottom
	keys: string[] // their keys
	z: (depthMils: number) => number
}

function context(scene: PcbScene, board: Board3d): Context {
	const [x0, y0, x1, y1] = scene.bounds
	const copper = board.stack.filter(l => l.kind === "copper")
	return { scene, board, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, copper, keys: copper.map(l => l.key), z: d => -d * MM }
}

// The copper layers an object is on: its own, or every layer of a via / through-hole pad's span.
function layersOf(ctx: Context, obj: PcbObject): string[] {
	if (!obj.span) return [obj.layer]
	const keys = ctx.keys
	const a = keys.indexOf(obj.span[0]), b = keys.indexOf(obj.span[1])
	if (a < 0 || b < 0) return keys
	return keys.slice(Math.min(a, b), Math.max(a, b) + 1)
}

// An object's drills, by its holes (an edited board keeps the arrays of what was not edited, see kicadScene).
const drillsKnown = new WeakMap<Prim[], { tolerance: number; stack: string; span: PcbObject["span"]; mask: PcbObject["mask"]; pad: PcbObject["pad"]; drills: Drill[] }>()
function drillsOf(ctx: Context): Drill[] {
	const keys = ctx.keys
	const all: Drill[] = [], stack = keys.join()
	for (const o of ctx.scene.objects) {
		if (!o.holes.length) continue
		const known = drillsKnown.get(o.holes)
		if (known?.tolerance === tolerance && known.stack === stack && known.span === o.span && known.mask === o.mask && known.pad === o.pad) {
			all.push(...known.drills)
			continue
		}
		const out: Drill[] = []
		drillsKnown.set(o.holes, { tolerance, stack, span: o.span, mask: o.mask, pad: o.pad, drills: out })
		for (const h of o.holes) {
			const paths = ([] as Paths64)
			primPaths(h, paths)
			if (!paths[0]) continue
			let from = 0, to = keys.length - 1
			if (o.kind === "via" && o.span) {
				const a = keys.indexOf(o.span[0]), b = keys.indexOf(o.span[1])
				if (a >= 0 && b >= 0) [from, to] = [Math.min(a, b), Math.max(a, b)]
			}
			let coarse = paths[0]
			if (h.t === "circle") {
				const n = arcSteps(h.r, 2 * Math.PI, INNER_TOLERANCE), R = h.r / Math.cos(Math.PI / n)
				coarse = Array.from({ length: n }, (_, i) => pt(h.x + R * Math.cos((i / n) * Math.PI * 2), h.y + R * Math.sin((i / n) * Math.PI * 2)))
			}
			out.push({ kind: kindOf(o), path: paths[0], coarse, from, to, plated: o.pad?.plated !== false, tentTop: o.kind === "via" && o.mask?.top === null, tentBottom: o.kind === "via" && o.mask?.bottom === null, circle: h.t === "circle" ? { x: h.x, y: h.y, r: h.r } : undefined })
		}
		all.push(...out)
	}
	return all
}

// A solder mask's openings: pads and vias by their mask expansion, shapes drawn on the mask layer
// itself, and every hole a via is not tented over. For the export, which can leave things out: with no
// copper the mask covers everything but the drilled holes (not tented); an undrilled via's hole it
// covers (its pad's opening, untented, stays: the copper shows, solid). exact: pads and untented vias
// open by their copper alone, no expansion (the export's exposed copper: no track leaving a pad, no bare
// board around it, in the margin).
const openingKnown = new WeakMap<Prim[], { by: number; tolerance: number; paths: Paths64 }>() // an object's own, grown by so much
function maskOpenings(ctx: Context, side: "top" | "bottom", layerKey: string, drills: Drill[], { copper = true, viaHoles = true, exact = false } = {}): Paths64 {
	const openings = ([] as Paths64)
	if (!copper) {
		for (const d of drills) if ((viaHoles || d.kind !== "via") && !(side === "top" ? d.tentTop : d.tentBottom)) openings.push(d.path)
		return union(openings)
	}
	for (const o of ctx.scene.objects) {
		const expansion = o.mask?.[side]
		const isOpening = o.layer === layerKey
		if ((expansion === undefined || expansion === null) && !isOpening) continue
		const by = exact ? 0 : (expansion ?? 0)
		let known = openingKnown.get(o.prims)
		if (known?.by !== by || known.tolerance !== tolerance) {
			const paths = ([] as Paths64)
			for (const p of o.prims) primPaths(p, paths)
			known = { by, tolerance, paths: by && paths.length ? inflate(union(paths), by * SCALE, true) : paths }
			openingKnown.set(o.prims, known)
		}
		for (const p of known.paths) openings.push(p)
	}
	for (const d of drills) if (!(side === "top" ? d.tentTop : d.tentBottom) && (viaHoles || d.kind !== "via")) openings.push(d.path)
	return union(openings)
}

function boardOutline(ctx: Context): Paths64 {
	const paths = ([] as Paths64)
	const outline = ringPath(ctx.scene.outline)
	if (!isPositive(outline)) outline.reverse()
	paths.push(outline)
	for (const c of ctx.scene.cutouts) {
		if (c.length < 6) continue
		const p = ringPath(c)
		if (isPositive(p)) p.reverse()
		paths.push(p)
	}
	return union(paths)
}

const pathsOf = (drills: Drill[]) => {
	const p = ([] as Paths64)
	for (const d of drills) p.push(d.path)
	return p
}

// Copper of a set of objects on one copper layer, minus the drills through it.
// A layer's copper, its drills cut out, and which of its edges line a drill: a drilled hole's edge is
// lined by the hole's barrel, so it gets no wall of its own (leaving them out halves the inner layers'
// triangles).
interface CopperTrees {
	drilled: PolyTree64
	inDrill: (a: ClipperNs.IntPoint, b: ClipperNs.IntPoint) => boolean
}

// Whether an edge lies along one of the cut paths: its midpoint within a hair of (or inside) one.
// The paths are looked up by a grid over their boxes (a board has thousands of drills).
function onCuts(cuts: Paths64): (a: ClipperNs.IntPoint, b: ClipperNs.IntPoint) => boolean {
	const CELL = 50 * SCALE
	const grown = inflate(cuts, 2, true)
	const grid = new Map<string, Path64[]>()
	for (const path of grown) {
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
		for (const q of path) (x0 = Math.min(x0, q.X)), (y0 = Math.min(y0, q.Y)), (x1 = Math.max(x1, q.X)), (y1 = Math.max(y1, q.Y))
		for (let gx = Math.floor(x0 / CELL); gx <= Math.floor(x1 / CELL); gx++)
			for (let gy = Math.floor(y0 / CELL); gy <= Math.floor(y1 / CELL); gy++) {
				const k = `${gx},${gy}`
				const list = grid.get(k)
				if (list) list.push(path)
				else grid.set(k, [path])
			}
	}
	return (a, b) => {
		const m = { X: Math.round((a.X + b.X) / 2), Y: Math.round((a.Y + b.Y) / 2) }
		const near = grid.get(`${Math.floor(m.X / CELL)},${Math.floor(m.Y / CELL)}`)
		return !!near?.some(path => ClipperLib.Clipper.PointInPolygon(m, path) !== 0)
	}
}

// The drills through each copper layer, as cut out of it, kept per board: every selection cuts them again.
interface LayerCuts {
	cuts: { path: Path64; box: Box }[] // by their left edge
	widest: number
	inDrill: CopperTrees["inDrill"]
}
type Box = [number, number, number, number]
const boardCuts = new WeakMap<PcbScene, { drills: Drill[]; layers: Map<number, LayerCuts>; openings: Map<string, Paths64>; bare: Map<string, Paths64> }>()

function boxOf(path: Path64): Box {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
	for (const q of path) (x0 = Math.min(x0, q.X)), (y0 = Math.min(y0, q.Y)), (x1 = Math.max(x1, q.X)), (y1 = Math.max(y1, q.Y))
	return [x0, y0, x1, y1]
}

function cutsOf(ctx: Context) {
	let known = boardCuts.get(ctx.scene)
	if (!known) boardCuts.set(ctx.scene, (known = { drills: drillsOf(ctx), layers: new Map(), openings: new Map(), bare: new Map() }))
	return known
}

// The last board's: an edit that leaves the drills of a layer as they were has the same cuts.
const lastCuts = new Map<number, { inner: boolean; drills: Drill[]; cuts: LayerCuts }>()
function layerCuts(ctx: Context, layerIndex: number): LayerCuts {
	const { drills, layers } = cutsOf(ctx)
	let known = layers.get(layerIndex)
	if (!known) {
		const inner = layerIndex > 0 && layerIndex < ctx.copper.length - 1
		const through = drills.filter(d => d.from <= layerIndex && d.to >= layerIndex)
		const last = lastCuts.get(layerIndex)
		if (last && last.inner === inner && last.drills.length === through.length && last.drills.every((d, i) => d === through[i])) {
			layers.set(layerIndex, last.cuts)
			return last.cuts
		}
		const paths = through.map(d => (inner ? d.coarse : d.path))
		const cuts = paths.map(path => ({ path, box: boxOf(path) })).sort((a, b) => a.box[0] - b.box[0])
		known = { cuts, widest: cuts.reduce((w, c) => Math.max(w, c.box[2] - c.box[0]), 0), inDrill: onCuts(paths) }
		layers.set(layerIndex, known)
		lastCuts.set(layerIndex, { inner, drills: through, cuts: known })
	}
	return known
}

// A solder mask's openings, kept per board too; null: no mask on that side.
function openingsOf(ctx: Context, side: "top" | "bottom"): Paths64 | null {
	const key = side === "top" ? "TOPSOLDER" : "BOTTOMSOLDER"
	if (!ctx.board.stack.some(l => l.kind === "mask" && l.key === key)) return null
	const { drills, openings } = cutsOf(ctx)
	let known = openings.get(side)
	if (!known) openings.set(side, (known = maskOpenings(ctx, side, key, drills)))
	return known
}

// Where no silkscreen is printed: the copper the solder mask leaves bare on a side, and so much round it. None
// without a mask on that side (all its copper is bare then, and is printed on).
export const SILK_CLEARANCE = 0.15 // mm, unless the board's says otherwise
function noSilk(ctx: Context, side: "top" | "bottom"): Paths64 {
	const known = cutsOf(ctx).bare, clearance = ctx.board.silkClearance ?? SILK_CLEARANCE, key = `${side} ${clearance}`
	let bare = known.get(key)
	if (!bare) {
		const { objects, beside } = nearSilk(ctx, side)
		const paths = ([] as Paths64)
		for (const o of objects) for (const p of o.prims) primPaths(p, paths)
		// (Clipping slows with the square of the number of shapes: only those beside some silkscreen.)
		const near = (paths: Paths64) => paths.filter(p => beside(boxOfPath(p)))
		bare = paths.length ? near(run(ClipperLib.ClipType.ctIntersection, near(paths), near(openingsOf(ctx, side)!))) : paths
		if (clearance > 0 && bare.length) bare = inflate(bare, (clearance / MM) * SCALE, false)
		known.set(key, bare)
	}
	return bare
}

// The copper on a side that may be bare with silkscreen on it or closer than the clearance, and whether a box (mils)
// comes that close to any.
function nearSilk(ctx: Context, side: "top" | "bottom"): { objects: PcbObject[]; beside: (box: readonly number[]) => boolean } {
	const CELL = 20 // mils
	const [mask, silk, layer] = side === "top" ? ["TOPSOLDER", "TOPOVERLAY", ctx.copper[0]] as const : ["BOTTOMSOLDER", "BOTTOMOVERLAY", ctx.copper[ctx.copper.length - 1]] as const
	const printed = new Set<string>(), both = new Set<string>()
	// The grid cells a box reaches into, until one is found.
	const some = ([x0, y0, x1, y1]: readonly number[], by: number, found: (cell: string) => boolean): boolean => {
		for (let x = Math.floor((x0! - by) / CELL); x <= Math.floor((x1! + by) / CELL); x++) for (let y = Math.floor((y0! - by) / CELL); y <= Math.floor((y1! + by) / CELL); y++) if (found(`${x},${y}`)) return true
		return false
	}
	const beside = (box: readonly number[]) => some(box, 0, cell => printed.has(cell))
	if (!layer || !ctx.board.stack.some(l => l.kind === "mask" && l.key === mask)) return { objects: [], beside }
	const by = (ctx.board.silkClearance ?? SILK_CLEARANCE) / MM + 1
	for (const o of ctx.scene.objects) if (o.layer === silk) for (const p of o.prims) some(primsBox([p]), by, cell => !printed.add(cell))
	if (!printed.size) return { objects: [], beside }
	for (const o of ctx.scene.objects) {
		const by = o.layer === mask ? 0 : o.mask?.[side]
		if (by !== null && by !== undefined) some(o.bbox, Math.max(by, 0), cell => printed.has(cell) && !both.add(cell))
	}
	return { objects: ctx.scene.objects.filter(o => layersOf(ctx, o).includes(layer.key) && some(o.bbox, 0, cell => both.has(cell))), beside }
}

// Objects' copper on an outer layer that the solder mask leaves open: its outer face alone.
function exposedMesh(ctx: Context, objects: PcbObject[], layerIndex: number, side: "top" | "bottom"): GeoMesh | null {
	const paths = ([] as Paths64)
	for (const o of objects) for (const p of o.prims) primPaths(p, paths)
	const openings = openingsOf(ctx, side)
	const open = openings ? run(ClipperLib.ClipType.ctIntersection, union(paths), openings) : union(paths)
	if (!open.length) return null
	const layer = ctx.copper[layerIndex]!
	const m = new MeshBuilder(ctx.cx, ctx.cy)
	const tree = difference(open, cutsNear(layerCuts(ctx, layerIndex), open)), z = ctx.z(side === "top" ? layer.top : layer.bottom)
	m.cap(tree, z, side === "top")
	return m.empty ? null : { ...m.mesh("copper", layer.key, "", { exposed: true }), edges: outlineEdges(ctx, tree, [z]) }
}

// What solder on a pad wets, on an outer side of the board: the pad, and whatever else of its net shows round it
// in its solder mask opening (a pour or a track running in), other pads aside. An opening far larger than the
// pad (a pour bared for heat or current) it wets only near the pad.
const WIDE_OPENING = 3 // times the pad's area
const WETS_ROUND = 10 // mils
export function wettedCopper(scene: PcbScene, board: Board3d, pad: PcbObject, side: "top" | "bottom"): Paths64 {
	const ctx = context(scene, board)
	const drawn = ([] as Paths64)
	for (const p of pad.prims) primPaths(p, drawn)
	const own = union(drawn)
	const openings = openingsOf(ctx, side)
	if (!openings) return own
	const near = cutsNear(boxed(openings), own)
	const bare = run(ClipperLib.ClipType.ctIntersection, own, near)
	if (pad.net === null || !bare.length) return bare
	const areaOf = (paths: Paths64) => Math.abs(paths.reduce((a, p) => a + ClipperLib.Clipper.Area(p), 0))
	const limit = areaOf(own) * WIDE_OPENING
	const touched = near.filter(p => isPositive(p) && run(ClipperLib.ClipType.ctIntersection, own, [p]).length > 0)
	const wide = touched.filter(p => areaOf([p]) > limit)
	const opening = touched.filter(p => !wide.includes(p))
	if (wide.length) for (const p of run(ClipperLib.ClipType.ctIntersection, inflate(own, WETS_ROUND * SCALE, true), wide)) opening.push(p)
	const box: Box = [Infinity, Infinity, -Infinity, -Infinity]
	for (const p of opening) {
		const b = boxOf(p)
		box[0] = Math.min(box[0], b[0]), box[1] = Math.min(box[1], b[1]), box[2] = Math.max(box[2], b[2]), box[3] = Math.max(box[3], b[3])
	}
	const copper = ([] as Paths64), others = ([] as Paths64)
	for (const c of netCopper(ctx, side === "top" ? 0 : ctx.copper.length - 1).get(pad.net) ?? []) {
		if (c.of === pad || c.box[0] > box[2] || c.box[2] < box[0] || c.box[1] > box[3] || c.box[3] < box[1]) continue
		for (const p of c.paths()) {
			const cut = clipToBox(p, box)
			if (cut.length > 2) (c.of.kind === "pad" ? others : copper).push(cut)
		}
	}
	if (!copper.length) return bare
	let round = run(ClipperLib.ClipType.ctIntersection, union(copper), union(opening))
	if (others.length) round = run(ClipperLib.ClipType.ctDifference, round, union(others))
	const all = run(ClipperLib.ClipType.ctIntersection, union([...own, ...round]), near)
	// (what does not touch the pad is not its solder's)
	return all.filter(p => !isPositive(p) || run(ClipperLib.ClipType.ctIntersection, own, [p]).length > 0)
}

// The same area as outlines without holes in them: cut across at each hole.
export function withoutHoles(paths: Paths64): Paths64 {
	const hole = paths.find(p => !isPositive(p))
	if (!hole) return paths
	const b = boxOf(hole), at = Math.round((b[0] + b[2]) / 2), far = 1e9
	const half = (x0: number, x1: number): Paths64 => [[{ X: x0, Y: -far }, { X: x1, Y: -far }, { X: x1, Y: far }, { X: x0, Y: far }]]
	return [half(-far, at), half(at, far)].flatMap(h => withoutHoles(run(ClipperLib.ClipType.ctIntersection, paths, h)))
}

// Bare copper (wettedCopper, of any number of pads), drills cut out, as a flat face `lift` mm over it (the
// view's world, mm). null: none.
export function copperFace(scene: PcbScene, board: Board3d, wetted: Paths64, side: "top" | "bottom", lift: number): { positions: number[]; index: number[] } | null {
	const ctx = context(scene, board)
	if (!ctx.copper.length || !wetted.length) return null
	const li = side === "top" ? 0 : ctx.copper.length - 1
	const open = union(wetted)
	const m = new MeshBuilder(ctx.cx, ctx.cy)
	const z = side === "top" ? ctx.z(ctx.copper[li]!.top) + lift : ctx.z(ctx.copper[li]!.bottom) - lift
	m.cap(difference(open, cutsNear(layerCuts(ctx, li), open)), z, side === "top")
	return m.empty ? null : { positions: m.positions, index: m.index }
}

// The copper of each net on a layer, piece by piece with its box (clipper units), kept per board.
interface NetPiece {
	of: PcbObject
	box: Box
	paths: () => Paths64
}
const netPieces = new WeakMap<PcbScene, Map<number, Map<string, NetPiece[]>>>()
function netCopper(ctx: Context, layerIndex: number): Map<string, NetPiece[]> {
	let layers = netPieces.get(ctx.scene)
	if (!layers) netPieces.set(ctx.scene, (layers = new Map()))
	let nets = layers.get(layerIndex)
	if (nets) return nets
	layers.set(layerIndex, (nets = new Map()))
	const key = ctx.keys[layerIndex]!
	for (const o of ctx.scene.objects) {
		if (o.net === null || !layersOf(ctx, o).includes(key)) continue
		let made: Paths64 | null = null
		const piece: NetPiece = {
			of: o,
			box: o.bbox.map(v => v * SCALE) as Box,
			paths: () => {
				if (!made) {
					made = ([] as Paths64)
					for (const p of o.prims) primPaths(p, made)
				}
				return made
			},
		}
		const list = nets.get(o.net)
		if (list) list.push(piece)
		else nets.set(o.net, [piece])
	}
	return nets
}

// A ring cut to a box (Sutherland-Hodgman), its direction kept: a whole pour is far too much for clipper
// at every pad. Pieces of it stay joined along the box's edge.
function clipToBox(ring: Path64, box: Box): Path64 {
	// First without the runs of corners all beyond one side of the box: most of a pour.
	const beyond = (p: ClipperNs.IntPoint) => (p.X < box[0] ? 1 : 0) | (p.Y < box[1] ? 2 : 0) | (p.X > box[2] ? 4 : 0) | (p.Y > box[3] ? 8 : 0)
	let pts: Path64 = []
	const n = ring.length
	let kept = 0, now = beyond(ring[0]!)
	for (let i = 0; i < n; i++) {
		const after = beyond(ring[i + 1 < n ? i + 1 : 0]!)
		// (from the last one kept: past two in a row the line would cut across the box)
		if (!(kept & now & after)) pts.push(ring[i]!), (kept = now)
		now = after
	}
	for (let side = 0; side < 4; side++) {
		const axis = side % 2 === 0 ? "X" : "Y", other = axis === "X" ? "Y" : "X"
		const at = box[side]!, sign = side < 2 ? 1 : -1
		const out: Path64 = []
		for (let i = 0; i < pts.length; i++) {
			const p = pts[i]!, q = pts[(i + 1) % pts.length]!
			const pIn = (p[axis] - at) * sign >= 0, qIn = (q[axis] - at) * sign >= 0
			if (pIn) out.push(p)
			if (pIn !== qIn) {
				const t = (at - p[axis]) / (q[axis] - p[axis])
				const o = Math.round(p[other] + (q[other] - p[other]) * t)
				out.push(axis === "X" ? pt(at / SCALE, o / SCALE) : pt(o / SCALE, at / SCALE))
			}
		}
		pts = out
		if (!pts.length) break
	}
	return pts
}

// Paths with their boxes, by their left edge (see cutsNear), kept for each list of paths.
const boxes = new WeakMap<Paths64, Pick<LayerCuts, "cuts" | "widest">>()
function boxed(paths: Paths64) {
	let known = boxes.get(paths)
	if (!known) {
		const cuts = paths.map(path => ({ path, box: boxOf(path) })).sort((a, b) => a.box[0] - b.box[0])
		boxes.set(paths, (known = { cuts, widest: cuts.reduce((w, c) => Math.max(w, c.box[2] - c.box[0]), 0) }))
	}
	return known
}

// The cuts whose boxes meet one of the paths' boxes: the only ones that can cut them.
function cutsNear({ cuts, widest }: Pick<LayerCuts, "cuts" | "widest">, paths: Paths64): Paths64 {
	const near = new Set<number>()
	for (const path of paths) {
		const [x0, y0, x1, y1] = boxOf(path)
		let lo = 0, hi = cuts.length
		while (lo < hi) {
			const mid = (lo + hi) >> 1
			if (cuts[mid]!.box[0] < x0 - widest) lo = mid + 1
			else hi = mid
		}
		for (let i = lo; i < cuts.length && cuts[i]!.box[0] <= x1; i++) {
			const b = cuts[i]!.box
			if (b[2] >= x0 && b[1] <= y1 && b[3] >= y0) near.add(i)
		}
	}
	return [...near].map(i => cuts[i]!.path)
}

function copperTree(ctx: Context, objects: PcbObject[], layerIndex: number): CopperTrees | null {
	const paths = ([] as Paths64)
	for (const o of objects) for (const p of o.prims) primPaths(p, paths)
	if (paths.length === 0) return null
	const cuts = layerCuts(ctx, layerIndex)
	return { drilled: difference(union(paths), cutsNear(cuts, paths)), inDrill: cuts.inDrill }
}

// Copper as a solid slab of its stackup thickness, on every layer: both faces and its edges, so it has
// real volume seen at an angle through the board's edge or from its inner side (a sheet with no
// underside read as paper).
function copperMesh(ctx: Context, trees: CopperTrees, layer: StackLayer, kind: string): GeoMesh | null {
	const m = new MeshBuilder(ctx.cx, ctx.cy)
	const z0 = ctx.z(layer.top), z1 = ctx.z(layer.bottom)
	m.caps(trees.drilled, z0, z1)
	m.walls(trees.drilled, z0, z1, false, trees.inDrill)
	return m.empty ? null : m.mesh("copper", layer.key, kind)
}

// A layer's copper of one kind, joined group by group: objects whose boxes do not meet can not touch, so each group is
// joined, cut and triangulated on its own, and one the last version had is taken as it was.
function copperOfGroups(ctx: Context, objects: PcbObject[], layerIndex: number, layer: StackLayer, kind: string, cache: MeshCache): GeoMesh | null {
	const name = `${layer.key} ${kind}`
	const before = cache.group(name), pieces = new Map<string, GeoMesh | null>()
	const cuts = layerCuts(ctx, layerIndex)
	for (const group of groupsOf(objects)) {
		const paths = ([] as Paths64)
		const sum = new Sum().num(ctx.cx, ctx.cy, layer.top, layer.bottom, tolerance)
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
		for (const o of group) {
			sum.prims(o.prims)
			x0 = Math.min(x0, o.bbox[0]), y0 = Math.min(y0, o.bbox[1]), x1 = Math.max(x1, o.bbox[2]), y1 = Math.max(y1, o.bbox[3])
		}
		for (const path of cutsNear(cuts, [[pt(x0 - GROUP_GAP, y0 - GROUP_GAP), pt(x1 + GROUP_GAP, y1 + GROUP_GAP)]])) sum.path(path)
		const key = sum.text()
		let mesh = pieces.get(key) ?? before?.get(key)
		if (mesh === undefined) {
			for (const o of group) for (const p of o.prims) primPaths(p, paths)
			mesh = paths.length ? copperMesh(ctx, { drilled: difference(union(paths), cutsNear(cuts, paths)), inDrill: cuts.inDrill }, layer, kind) : null
		}
		pieces.set(key, mesh)
	}
	cache.setGroups(name, pieces)
	return joined([...pieces.values()].filter(m => m !== null))
}

const GROUP_GAP = 0.1 // mils: the joining's own rounding is a tenth of that

// Objects in groups whose boxes do not meet, in the order of their first objects.
function groupsOf(objects: PcbObject[]): PcbObject[][] {
	const root = objects.map((_, i) => i)
	const find = (i: number): number => {
		while (root[i] !== i) i = root[i] = root[root[i]!]!
		return i
	}
	const order = objects.map((_, i) => i).sort((a, b) => objects[a]!.bbox[0] - objects[b]!.bbox[0])
	let open: number[] = []
	for (const i of order) {
		const b = objects[i]!.bbox
		open = open.filter(j => objects[j]!.bbox[2] + GROUP_GAP >= b[0])
		for (const j of open) {
			const o = objects[j]!.bbox
			if (o[1] - GROUP_GAP > b[3] || o[3] + GROUP_GAP < b[1]) continue
			const p = find(i), q = find(j)
			root[Math.max(p, q)] = Math.min(p, q)
		}
		open.push(i)
	}
	const groups = new Map<number, PcbObject[]>()
	objects.forEach((o, i) => {
		const r = find(i), g = groups.get(r)
		if (g) g.push(o)
		else groups.set(r, [o])
	})
	return [...groups.values()]
}

function joined(parts: GeoMesh[]): GeoMesh | null {
	if (!parts.length) return null
	const sum = (of: (m: GeoMesh) => number) => parts.reduce((n, m) => n + of(m), 0)
	const positions = new Float32Array(sum(m => m.positions.length)), normals = new Float32Array(positions.length)
	const index = new Uint32Array(sum(m => m.index.length))
	let v = 0, i = 0
	for (const m of parts) {
		positions.set(m.positions, v)
		normals.set(m.normals, v)
		for (const k of m.index) index[i++] = k + v / 3
		v += m.positions.length
	}
	return { role: parts[0]!.role, layer: parts[0]!.layer, kind: parts[0]!.kind, positions, normals, index }
}

export function buildBoardGeometry(scene: PcbScene, board: Board3d): BoardGeometry {
	return { meshes: buildBoardMeshes(scene, board, new MeshCache()).map(b => b.mesh!) }
}

// A mesh of the board, and its number: the same one as long as nothing it is made of changes. mesh null: as it
// was built for an earlier version of the board (the cache keeps no meshes, whoever took them does).
export interface BuiltMesh {
	id: number
	mesh: GeoMesh | null
}

// What the last version of a board was built from: an edit rebuilds only the meshes it touches (a silkscreen
// text: that one mesh of thirty).
export class MeshCache {
	private made = new Map<string, { sum: string; id: number | null }>() // id null: nothing to draw
	private making = new Map<string, { sum: string; id: number | null }>()
	private ids = 0
	private pieces = new Map<string, Map<string, GeoMesh | null>>() // a mesh's groups (copperOfGroups), as last built
	edited = false // the board has had a next version: the groups are worth their memory

	group(mesh: string) {
		return this.pieces.get(mesh)
	}

	setGroups(mesh: string, pieces: Map<string, GeoMesh | null>) {
		if (this.edited) this.pieces.set(mesh, pieces)
	}

	add(out: BuiltMesh[], name: string, sum: Sum, build: () => GeoMesh | null) {
		const text = sum.text()
		const known = this.made.get(name)
		if (known?.sum === text) {
			this.making.set(name, known)
			if (known.id !== null) out.push({ id: known.id, mesh: null })
			return
		}
		const mesh = build()
		const id = mesh ? ++this.ids : null
		this.making.set(name, { sum: text, id })
		if (mesh) out.push({ id: id!, mesh })
	}

	// The version just built is the one the next is compared with.
	keep() {
		this.made = this.making
		this.making = new Map()
	}

	// (a build that failed half-way)
	drop() {
		this.making = new Map()
	}
}

// A checksum of numbers and names (two 32-bit lanes).
class Sum {
	private a = 0x811c9dc5
	private b = 0x01000193
	private static readonly f = new Float64Array(1)
	private static readonly u = new Uint32Array(Sum.f.buffer)

	num(...values: number[]): this {
		for (const v of values) {
			Sum.f[0] = v
			for (const u of Sum.u) {
				this.a = Math.imul(this.a ^ u, 0x01000193)
				this.a ^= this.a >>> 15
				this.b = Math.imul(this.b ^ u, 0x5bd1e995)
				this.b ^= this.b >>> 13
			}
		}
		return this
	}

	str(s: string): this {
		this.num(s.length)
		for (let i = 0; i < s.length; i++) this.num(s.charCodeAt(i))
		return this
	}

	list(values: number[]): this {
		this.num(values.length)
		for (const v of values) this.num(v)
		return this
	}

	// Of the same array the same (kept): a scene's prims are never changed in place.
	private static readonly known = new WeakMap<object, [number, number]>()
	private of(what: object, count: (s: Sum) => void): this {
		let sum = Sum.known.get(what)
		if (!sum) {
			const s = new Sum()
			count(s)
			Sum.known.set(what, (sum = [s.a, s.b]))
		}
		return this.num(sum[0], sum[1])
	}

	prims(prims: Prim[]): this {
		return this.of(prims, s => s.allPrims(prims))
	}

	private allPrims(prims: Prim[]) {
		this.num(prims.length)
		for (const p of prims) {
			if (p.t === "poly") {
				this.num(1, p.rings.length)
				for (const r of p.rings) this.list(r)
			} else if (p.t === "seg") this.num(2, p.x1, p.y1, p.x2, p.y2, p.w)
			else if (p.t === "arc") this.num(3, p.x, p.y, p.r, p.a0, p.a1, p.w)
			else if (p.t === "circle") this.num(4, p.x, p.y, p.r)
			// (true type text: not drawn in 3D)
		}
	}

	drills(drills: Drill[]): this {
		this.num(drills.length)
		for (const d of drills) {
			this.of(d, s => {
				s.num(d.from, d.to, d.plated ? 1 : 0, d.tentTop ? 1 : 0, d.tentBottom ? 1 : 0, d.path.length)
				for (const p of d.path) s.num(p.X, p.Y)
			})
		}
		return this
	}

	path(path: Path64): this {
		return this.of(path, s => {
			for (const p of path) s.num(p.X, p.Y)
		})
	}

	text() {
		return `${(this.a >>> 0).toString(36)}.${(this.b >>> 0).toString(36)}`
	}
}

export function buildBoardMeshes(scene: PcbScene, board: Board3d, cache: MeshCache): BuiltMesh[] {
	try {
		const meshes = boardMeshes(scene, board, cache)
		cache.keep()
		return meshes
	} finally {
		cache.drop()
	}
}

function boardMeshes(scene: PcbScene, board: Board3d, cache: MeshCache): BuiltMesh[] {
	const ctx = context(scene, board)
	const meshes: BuiltMesh[] = []
	const { drills } = cutsOf(ctx)
	let shape: Paths64 | null = null
	const outline = () => (shape ??= boardOutline(ctx))
	const start = () => new Sum().num(ctx.cx, ctx.cy)
	const withOutline = () => {
		const s = start().list(scene.outline).num(scene.cutouts.length)
		for (const c of scene.cutouts) s.list(c)
		return s
	}

	// Copper, per layer and object type.
	ctx.copper.forEach((layer, li) => {
		const byKind = new Map<string, PcbObject[]>()
		for (const o of scene.objects) {
			if (!layersOf(ctx, o).includes(layer.key)) continue
			const k = kindOf(o)
			let list = byKind.get(k)
			if (!list) byKind.set(k, (list = []))
			list.push(o)
		}
		const inner = li > 0 && li < ctx.copper.length - 1
		for (const [kind, objects] of byKind) {
			const sum = start().num(inner ? 1 : 0, layer.top, layer.bottom).drills(drills.filter(d => d.from <= li && d.to >= li))
			for (const o of objects) sum.prims(o.prims)
			cache.add(meshes, `copper ${layer.key} ${kind}`, sum, () => {
				// (pads and tracks: only the groups an edit touches)
				if (kind !== "region" && kind !== "via")
					return withTolerance(inner ? INNER_TOLERANCE : CURVE_TOLERANCE, () => copperOfGroups(ctx, objects, li, layer, kind, cache))
				const tree = withTolerance(inner ? INNER_TOLERANCE : CURVE_TOLERANCE, () => copperTree(ctx, objects, li))
				return tree && copperMesh(ctx, tree, layer, kind)
			})
		}
	})

	// Dielectric: one block from under the top copper to over the bottom copper, its edge banded by
	// layer (copper bands take the resin colour of the dielectric above them).
	const first = board.stack.findIndex(l => l.kind === "copper")
	const last = board.stack.length - 1 - [...board.stack].reverse().findIndex(l => l.kind === "copper")
	const inner = board.stack.slice(first + 1, last)
	if (inner.length) {
		let solid: PolyTree64 | null = null
		let edge: PolyTree64 | null = null
		const top = ctx.z(inner[0]!.top), bottom = ctx.z(inner[inner.length - 1]!.bottom)
		let colourOf: StackLayer = inner[0]!
		// Its top and bottom faces: the bare board, seen in mask openings and through the mask.
		for (const side of ["top", "bottom"] as const) {
			const key = side === "top" ? "SURFACE-TOP" : "SURFACE-BOTTOM"
			cache.add(meshes, key, withOutline().num(side === "top" ? top : bottom).drills(drills), () => {
				const m = new MeshBuilder(ctx.cx, ctx.cy)
				m.cap((solid ??= difference(outline(), pathsOf(drills))), side === "top" ? top : bottom, side === "top")
				return m.empty ? null : m.mesh("dielectric", key, "")
			})
		}
		inner.forEach((l, i) => {
			if (l.kind === "dielectric") colourOf = l
			const { key, core } = colourOf
			cache.add(meshes, `edge ${i}`, withOutline().num(l.top, l.bottom, core ? 1 : 0).str(key), () => {
				const m = new MeshBuilder(ctx.cx, ctx.cy)
				m.walls((edge ??= treeOf(outline())), ctx.z(l.top), ctx.z(l.bottom))
				return m.empty ? null : m.mesh("dielectric", key, "", { core })
			})
		})
		// Unplated holes show the bare board inside (plated ones are lined by their barrel).
		const bare = drills.filter(d => !d.plated)
		cache.add(meshes, "NPTH", start().num(top, bottom).drills(bare), () => {
			const m = new MeshBuilder(ctx.cx, ctx.cy)
			for (const d of bare) m.wallRing(d.path, true, top, bottom)
			return m.empty ? null : m.mesh("dielectric", "NPTH", "", { core: true })
		})
	}

	// Masks: the board minus openings (pads by their expansion, mask-layer shapes) and holes.
	for (const side of ["top", "bottom"] as const) {
		const layer = board.stack.find(l => l.kind === "mask" && l.key === (side === "top" ? "TOPSOLDER" : "BOTTOMSOLDER"))
		const copperLayer = side === "top" ? board.stack[first]! : board.stack[last]!
		if (!layer) continue
		const sum = withOutline().num(layer.top, layer.bottom, copperLayer.top, copperLayer.bottom).drills(drills)
		for (const o of scene.objects) {
			const expansion = o.mask?.[side] ?? null
			if (expansion !== null || o.layer === layer.key) sum.num(expansion ?? -1e9).prims(o.prims)
		}
		cache.add(meshes, layer.key, sum, () => {
			const tree = difference(outline(), openingsOf(ctx, side)!)
			const m = new MeshBuilder(ctx.cx, ctx.cy)
			// The mask fills from its surface down to the dielectric, around the outer copper.
			const surface = side === "top" ? ctx.z(layer.top) : ctx.z(layer.bottom)
			const inside = side === "top" ? ctx.z(copperLayer.bottom) : ctx.z(copperLayer.top)
			m.cap(tree, surface, side === "top")
			if (side === "top") m.walls(tree, surface, inside)
			else m.walls(tree, inside, surface)
			return m.empty ? null : m.mesh("mask", layer.key, "")
		})
	}

	// Silkscreen, per object type, just above the mask.
	for (const side of ["top", "bottom"] as const) {
		const key = side === "top" ? "TOPOVERLAY" : "BOTTOMOVERLAY"
		const z = side === "top" ? SILK_LIFT : ctx.z(board.thickness) - SILK_LIFT
		const byKind = new Map<string, PcbObject[]>()
		for (const o of scene.objects) {
			if (o.layer !== key) continue
			const k = kindOf(o)
			const list = byKind.get(k)
			if (list) list.push(o)
			else byKind.set(k, [o])
		}
		const maskKey = side === "top" ? "TOPSOLDER" : "BOTTOMSOLDER"
		const bare = byKind.size ? nearSilk(ctx, side).objects : []
		let kept: Paths64 | null = null
		for (const [kind, objects] of byKind) {
			const sum = withOutline().num(z, board.silkClearance ?? SILK_CLEARANCE)
			for (const o of objects) sum.prims(o.prims)
			for (const o of bare) sum.num(o.mask?.[side] ?? -1e9).prims(o.prims)
			for (const o of scene.objects) if (o.layer === maskKey) sum.num(o.mask?.[side] ?? 0).prims(o.prims)
			cache.add(meshes, `silk ${key} ${kind}`, sum, () => {
				const paths = ([] as Paths64)
				for (const o of objects) for (const p of o.prims) primPaths(p, paths)
				const tree = difference(run(ClipperLib.ClipType.ctIntersection, union(paths), outline()), (kept ??= noSilk(ctx, side)))
				const m = new MeshBuilder(ctx.cx, ctx.cy)
				m.cap(tree, z, side === "top")
				return m.empty ? null : m.mesh("silk", key, kind)
			})
		}
	}

	// Plated barrels: a copper tube inside each plated hole, through the layers it spans.
	const plated = drills.filter(d => d.plated)
	for (const kind of new Set(plated.map(d => d.kind))) {
		const own = plated.filter(d => d.kind === kind)
		const sum = start().drills(own)
		for (const l of ctx.copper) sum.num(l.top, l.bottom)
		cache.add(meshes, `barrel ${kind}`, sum, () => barrels(ctx, own)[0] ?? null)
	}
	return meshes
}

function barrels(ctx: Context, drills: Drill[], only?: string): GeoMesh[] {
	const out: GeoMesh[] = []
	const byKind = new Map<string, MeshBuilder>()
	for (const d of drills) {
		// Exactly the drill's contour (Altium's hole size is the finished hole): the barrel meets the
		// rings cut by the same contour edge to edge. (Inset by a plating thickness, it left a visible
		// gap between ring and barrel.)
		const ring = d.path
		const top = ctx.copper[d.from]!, bottom = ctx.copper[d.to]!
		const kind = only ?? d.kind
		let m = byKind.get(kind)
		if (!m) byKind.set(kind, (m = new MeshBuilder(ctx.cx, ctx.cy)))
		m.wallRing(ring, true, ctx.z(top.top), ctx.z(bottom.bottom), false)
	}
	for (const [k, m] of byKind) if (!m.empty) out.push(m.mesh("barrel", "MULTILAYER", k))
	return out
}

// Every contour of a polygon set (outlines and holes) at each height, as line segments: the outline
// the Shift-hover draws round a net's copper, straight from the polygons (no edge search on the mesh).
function outlineEdges(ctx: Context, tree: PolyTree64, zs: number[]): Float32Array {
	const out: number[] = []
	const visit = (node: PolyPathBase) => {
		for (const child of node.Childs()) {
			const ring = child.Contour()
			for (let i = 0; i < ring.length; i++) {
				const a = ring[i]!, b = ring[(i + 1) % ring.length]!
				const ax = (a.X / SCALE - ctx.cx) * MM, ay = (a.Y / SCALE - ctx.cy) * MM
				const bx = (b.X / SCALE - ctx.cx) * MM, by = (b.Y / SCALE - ctx.cy) * MM
				for (const z of zs) out.push(ax, ay, z, bx, by, z)
			}
			visit(child)
		}
	}
	visit(tree)
	return new Float32Array(out)
}

// The copper of some objects (a net, a part's pads, one via…) on every layer they are on, with the
// drills cut out, plus the barrels of their own plated holes: drawn in the highlight colour. And once
// more, on its own, what of it the solder mask leaves open (exposed).
export const buildHighlightGeometry = (scene: PcbScene, board: Board3d, ids: number[]): GeoMesh[] => [...highlightSteps(scene, board, ids)].flat()

// The same a layer at a time: a ground net's takes a while, and what is not needed yet lets others in between.
export function* highlightSteps(scene: PcbScene, board: Board3d, ids: number[]): Generator<GeoMesh[]> {
	const ctx = context(scene, board)
	const objects = ids.map(i => scene.objects[i]).filter((o): o is PcbObject => o !== undefined)
	for (const [li, layer] of ctx.copper.entries()) {
		const meshes: GeoMesh[] = []
		const on = objects.filter(o => layersOf(ctx, o).includes(layer.key))
		if (!on.length) continue
		const tree = copperTree(ctx, on, li)
		const mesh = tree && copperMesh(ctx, tree, layer, "")
		if (!mesh) continue
		mesh.edges = outlineEdges(ctx, tree.drilled, [ctx.z(layer.top), ctx.z(layer.bottom)])
		meshes.push(mesh)
		for (const side of ["top", "bottom"] as const) {
			if (li !== (side === "top" ? 0 : ctx.copper.length - 1)) continue
			const open = exposedMesh(ctx, on, li, side)
			if (open) meshes.push(open)
		}
		yield meshes
	}
	const own = new Set(objects)
	const ownDrills: Drill[] = []
	const all = drillsOf({ ...ctx, scene: { ...scene, objects: [...own] } })
	for (const d of all) if (d.plated) ownDrills.push(d)
	yield barrels(ctx, ownDrills, "")
}

// --- outlines for export ---------------------------------------------------------------------------

// One region of a layer's outline, in board mils: its outer ring (counter-clockwise) and its holes
// (clockwise), each a flat x,y list.
export interface LayerRegion {
	outer: number[]
	holes: number[][]
}

export interface OuterLayers {
	copper: { top: LayerRegion[]; bottom: LayerRegion[] }
	mask: { top: LayerRegion[]; bottom: LayerRegion[] } // the mask itself: the board minus its openings
	silk: { top: LayerRegion[]; bottom: LayerRegion[] }
	// Plated holes that are drilled (via holes only when asked), board mils: each gets a copper barrel.
	barrels: { x: number; y: number; r: number }[]
}

// Curves for export: coarser than on screen (a file, not a close-up), so a board's copper stays a few
// megabytes. 0.2 mil = 5 µm from the true arc.
const EXPORT_TOLERANCE = 0.2

// The outer copper layers (pads, tracks, pours, minus their holes; via holes only when asked), the
// solder masks (the board minus their openings) and the silkscreen (clipped to the board), as
// outlines with holes; and the plated holes that get a barrel.
// exposedOnly: the copper only where the solder mask leaves it open (all the copper a board with a
// mask shows), its pours and tracks under the mask left out; pads and untented vias open by their
// copper alone (see maskOpenings), shapes drawn on the mask layer as drawn.
// wholeMask: each solder mask one face, not cut into tiles (see TILE_POINTS).
export function outerLayers(
	scene: PcbScene,
	board: Board3d,
	{ viaHoles, exposedOnly, copper: withCopper = true, tolerance = EXPORT_TOLERANCE, wholeMask = true }: { viaHoles: boolean; exposedOnly: boolean; copper?: boolean; tolerance?: number; wholeMask?: boolean },
): OuterLayers {
	return withTolerance(tolerance, () => {
		const ctx = context(scene, board)
		// Round holes are cut as polygons around the circle, not inside it: a hole's barrel (a true
		// cylinder in the export) then shows whole, never behind a chord of the copper or mask.
		const outside = (d: Drill): Drill => (d.circle ? { ...d, path: circleAround(d.circle.x, d.circle.y, d.circle.r) } : d)
		const all = drillsOf(ctx).map(outside)
		const drills = all.filter(d => viaHoles || d.kind !== "via")
		const outline = boardOutline(ctx)
		const maskKey = (side: "top" | "bottom") => {
			const key = side === "top" ? "TOPSOLDER" : "BOTTOMSOLDER"
			return board.stack.some(l => l.kind === "mask" && l.key === key) ? key : null
		}
		const copperOf = (li: number, side: "top" | "bottom"): LayerRegion[] => {
			const layer = ctx.copper[li]!
			const paths = ([] as Paths64)
			for (const o of scene.objects) if (layersOf(ctx, o).includes(layer.key)) for (const p of o.prims) primPaths(p, paths)
			if (!paths.length) return []
			const key = maskKey(side)
			// Never past the board's edge (a track's round end run off it, say).
			const onBoard = run(ClipperLib.ClipType.ctIntersection, union(paths), outline)
			const copper = exposedOnly && key ? run(ClipperLib.ClipType.ctIntersection, onBoard, maskOpenings(ctx, side, key, all, { copper: withCopper, viaHoles, exact: true })) : onBoard
			const through = drills.filter(d => d.from <= li && d.to >= li)
			return regionsOf(difference(copper, pathsOf(through)))
		}
		const silkOf = (key: string): LayerRegion[] => {
			const paths = ([] as Paths64)
			for (const o of scene.objects) if (o.layer === key) for (const p of o.prims) primPaths(p, paths)
			if (!paths.length) return []
			return regionsOf(difference(run(ClipperLib.ClipType.ctIntersection, union(paths), outline), noSilk(ctx, key === "TOPOVERLAY" ? "top" : "bottom")))
		}
		const maskOf = (side: "top" | "bottom"): LayerRegion[] => {
			const key = maskKey(side)
			if (!key) return []
			// Openings over what the export leaves out are closed: no copper, no openings but the holes;
			// a via left solid is covered.
			return regionsOf(difference(outline, maskOpenings(ctx, side, key, all, { copper: withCopper, viaHoles, exact: exposedOnly })), wholeMask)
		}
		const barrels: OuterLayers["barrels"] = []
		for (const o of scene.objects) {
			if (!o.pad?.plated || (o.kind === "via" && !viaHoles)) continue
			for (const h of o.holes) if (h.t === "circle" && h.r > 0) barrels.push({ x: h.x, y: h.y, r: h.r })
		}
		const last = ctx.copper.length - 1
		return {
			// (No copper asked for: none built.)
			copper: { top: withCopper && last >= 0 ? copperOf(0, "top") : [], bottom: withCopper && last > 0 ? copperOf(last, "bottom") : [] },
			mask: { top: maskOf("top"), bottom: maskOf("bottom") },
			silk: { top: silkOf("TOPOVERLAY"), bottom: silkOf("BOTTOMOVERLAY") },
			barrels,
		}
	})
}

// --- the export, as the 3D view shows it ------------------------------------------------------------

// Solids of the export (see exportPreview), as meshes in the view's world (centred on the board's
// bounds; z given in world mm, top above bottom).

// Regions (outerLayers') as one slab: both faces and every edge.
export function regionSlab(scene: PcbScene, board: Board3d, regions: LayerRegion[], top: number, bottom: number, role: GeoRole, layer: string): GeoMesh | null {
	if (!regions.length || top <= bottom) return null
	const ctx = context(scene, board)
	const paths = ([] as Paths64)
	for (const r of regions) for (const ring of [r.outer, ...r.holes]) paths.push(ringPath(ring))
	const tree = treeOf(paths)
	const m = new MeshBuilder(ctx.cx, ctx.cy)
	m.cap(tree, top, true)
	m.cap(tree, bottom, false)
	m.walls(tree, top, bottom)
	return m.empty ? null : m.mesh(role, layer, "")
}

// The board solid: its outline drilled with every hole (vias only when asked), plated ones wider by
// the plating (grow, mils). Round holes are true cylinders in the file, whatever its curve quality:
// drawn as finely as the view's own.
export function drilledBoard(scene: PcbScene, board: Board3d, { viaHoles, grow }: { viaHoles: boolean; grow: number }, top: number, bottom: number): GeoMesh | null {
	return withTolerance(CURVE_TOLERANCE, () => {
		const ctx = context(scene, board)
		const tree = difference(boardOutline(ctx), union(boardHoles(scene, viaHoles, grow)))
		const m = new MeshBuilder(ctx.cx, ctx.cy)
		m.cap(tree, top, true)
		m.cap(tree, bottom, false)
		m.walls(tree, top, bottom)
		return m.empty ? null : m.mesh("dielectric", "SURFACE-TOP", "")
	})
}

// The board solid's holes (see drilledBoard), as polygons just outside them.
function boardHoles(scene: PcbScene, viaHoles: boolean, grow: number): Paths64 {
	const holes = ([] as Paths64)
	for (const o of scene.objects)
		for (const h of viaHoles || o.kind !== "via" ? o.holes : []) {
			if (h.t === "circle") {
				const r = h.r + (o.pad?.plated ? grow : 0)
				if (r > 0) holes.push(circleAround(h.x, h.y, r))
				continue
			}
			primPaths(h, holes)
		}
	return holes
}

// One face of the board solid painted (the export's painted pads): the copper on it, as rings (board
// mils, counter-clockwise) and the faces they split the board's face into. Faces of the painted copper
// (paint) and of the rest of the face (outer null: the face's own outline), each with the rings inside
// it as holes; the board's holes are not cut (they are the solid's own: each lies inside one face).
// Copper is kept PAINT_CLEAR from the board's edge and holes, so no painted ring meets the solid's own
// edges: copper reaching a hole (a castellation, a track into a slot) is left off around it.
export interface PaintTree {
	rings: number[][]
	faces: { outer: number | null; holes: number[]; paint: boolean }[]
}
const PAINT_CLEAR = 1 // mils

export function paintTree(
	scene: PcbScene,
	board: Board3d,
	side: "top" | "bottom",
	{ exposedOnly, viaHoles, grow, tolerance }: { exposedOnly: boolean; viaHoles: boolean; grow: number; tolerance: number },
): PaintTree {
	return withTolerance(tolerance, () => {
		const ctx = context(scene, board)
		const out: PaintTree = { rings: [], faces: [{ outer: null, holes: [], paint: false }] }
		const li = side === "top" ? 0 : ctx.copper.length - 1
		const layer = ctx.copper[li]
		if (!layer) return out
		const paths = ([] as Paths64)
		for (const o of scene.objects) if (layersOf(ctx, o).includes(layer.key)) for (const p of o.prims) primPaths(p, paths)
		if (!paths.length) return out
		let paint = run(ClipperLib.ClipType.ctIntersection, union(paths), inflate(boardOutline(ctx), -PAINT_CLEAR * SCALE, false))
		const maskKey = side === "top" ? "TOPSOLDER" : "BOTTOMSOLDER"
		if (exposedOnly && board.stack.some(l => l.kind === "mask" && l.key === maskKey)) {
			const all = drillsOf(ctx).map(d => (d.circle ? { ...d, path: circleAround(d.circle.x, d.circle.y, d.circle.r) } : d))
			paint = run(ClipperLib.ClipType.ctIntersection, paint, maskOpenings(ctx, side, maskKey, all, { copper: true, viaHoles, exact: true }))
		}
		// Holes the copper runs into or out of: the copper left off round them. (Holes wholly inside the
		// copper or clear of it stay inside one face.)
		const box = (p: Path64) => {
			let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
			for (const q of p) (x0 = Math.min(x0, q.X)), (y0 = Math.min(y0, q.Y)), (x1 = Math.max(x1, q.X)), (y1 = Math.max(y1, q.Y))
			return [x0, y0, x1, y1] as const
		}
		const boxes = paint.map(box)
		const crossing = ([] as Paths64)
		for (const hole of inflate(union(boardHoles(scene, viaHoles, grow)), PAINT_CLEAR * SCALE, false)) {
			const [a, b, c, d] = box(hole)
			const near = paint.filter((_, i) => boxes[i]![0] <= c && boxes[i]![2] >= a && boxes[i]![1] <= d && boxes[i]![3] >= b)
			if (!near.length) continue
			if (run(ClipperLib.ClipType.ctIntersection, [hole], near).length && run(ClipperLib.ClipType.ctDifference, [hole], near).length) crossing.push(hole)
		}
		if (crossing.length) paint = run(ClipperLib.ClipType.ctDifference, paint, crossing)
		const ring = (path: Path64): number | null => {
			const clean = ClipperLib.Clipper.CleanPolygon(path, 1.5)
			if (clean.length < 3) return null
			if (!isPositive(clean)) clean.reverse()
			return out.rings.push(clean.flatMap(q => [q.X / SCALE, q.Y / SCALE])) - 1
		}
		const visit = (node: PolyPathBase, around: PaintTree["faces"][number]) => {
			for (const island of node.Childs()) {
				const r = ring(island.Contour())
				if (r === null) continue
				around.holes.push(r)
				const face = { outer: r, holes: [] as number[], paint: true }
				out.faces.push(face)
				for (const h of island.Childs()) {
					const hr = ring(h.Contour())
					if (hr === null) continue
					face.holes.push(hr)
					const rest = { outer: hr, holes: [] as number[], paint: false }
					out.faces.push(rest)
					visit(h, rest)
				}
			}
		}
		visit(treeOf(paint), out.faces[0]!)
		return out
	})
}

// A painted face as the view draws it: the paint's faces (layer: the copper's key) and the rest (layer
// rest, or none: the board's own face shows), at height z facing up or down, the board's holes cut out.
export function paintMeshes(scene: PcbScene, board: Board3d, tree: PaintTree, z: number, up: boolean, { viaHoles, grow }: { viaHoles: boolean; grow: number }, copper: string, rest: string | null): GeoMesh[] {
	return withTolerance(CURVE_TOLERANCE, () => {
		const ctx = context(scene, board)
		const holes = union(boardHoles(scene, viaHoles, grow))
		const filled = ([] as Paths64)
		for (const f of tree.faces) {
			if (!f.paint || f.outer === null) continue
			filled.push(ringPath(tree.rings[f.outer]!))
			for (const h of f.holes) filled.push(ringPath(tree.rings[h]!).reverse())
		}
		const paint = union(filled)
		const out: GeoMesh[] = []
		const cap = (t: PolyTree64, layer: string) => {
			const m = new MeshBuilder(ctx.cx, ctx.cy)
			m.cap(t, z, up)
			if (!m.empty) out.push(m.mesh("paint", layer, ""))
		}
		if (paint.length) cap(difference(paint, holes), copper)
		if (rest) cap(difference(run(ClipperLib.ClipType.ctDifference, boardOutline(ctx), paint), holes), rest)
		return out
	})
}

// The plating of plated holes (true cylinders too): a tube from the finished hole (r, mils) out by the
// plating (grow, mils).
export function platingTubes(scene: PcbScene, board: Board3d, holes: { x: number; y: number; r: number }[], grow: number, top: number, bottom: number): GeoMesh | null {
	if (!holes.length) return null
	return withTolerance(CURVE_TOLERANCE, () => {
		const ctx = context(scene, board)
		const m = new MeshBuilder(ctx.cx, ctx.cy)
		for (const h of holes) {
			const tree = difference([circleAround(h.x, h.y, h.r + grow)], [circleAround(h.x, h.y, h.r)])
			m.cap(tree, top, true)
			m.cap(tree, bottom, false)
			m.walls(tree, top, bottom)
		}
		return m.empty ? null : m.mesh("barrel", "MULTILAYER", "")
	})
}

// A polygon tree as regions (islands inside holes become regions of their own), near-duplicate and
// collinear points dropped. byRing: tiled only for a long ring (see TILE_POINTS), else for its points
// in all.
function regionsOf(tree: PolyTree64, byRing = false): LayerRegion[] {
	const out: LayerRegion[] = []
	const flat = (ring: Path64, outer: boolean) => {
		const clean = ClipperLib.Clipper.CleanPolygon(ring, 1.5)
		if (clean.length < 3) return null
		if (isPositive(clean) !== outer) clean.reverse()
		return clean.flatMap(p => [p.X / SCALE, p.Y / SCALE])
	}
	const add = (node: PolyPathBase) => {
		const outer = flat(node.Contour(), true)
		if (outer) out.push({ outer, holes: node.Childs().map(h => flat(h.Contour(), false)).filter((h): h is number[] => h !== null) })
	}
	const visit = (node: PolyPathBase) => {
		for (const child of node.Childs()) {
			if (child.IsHole()) continue
			const points = byRing ? Math.max(child.Contour().length, ...child.Childs().map(h => h.Contour().length)) : child.Contour().length + child.Childs().reduce((n, h) => n + h.Contour().length, 0)
			if (points > TILE_POINTS) for (const tile of tiles(child, Math.ceil(Math.sqrt(points / TILE_POINTS)))) visit(tile)
			else add(child)
			for (const hole of child.Childs()) visit(hole)
		}
	}
	visit(tree)
	return out
}

// A region bigger than this many points (a ground pour: Cubli's has ~8000; a solder mask, the whole
// board) is cut into tiles for export: CAD kernels check a face's boundary in time that grows much
// faster than its size (reading Cubli's copper took OpenCascade 100 s with its two pours whole). Each
// seam is an edge in CAD, so the tiles are as large as that allows. A solder mask can instead stay one
// face, tiled only for a ring this long (its rings are the board's edge and a small opening per pad):
// no seams drawn across the board, but slower to read (Cubli's board layers: OpenCascade 57 s, 28 s
// tiled).
const TILE_POINTS = 2000

// A polygon (with its holes, not its islands) cut by an n x n grid over its extent: a tree per cell.
function tiles(node: PolyPathBase, n: number): PolyTree64[] {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
	for (const p of node.Contour()) {
		x0 = Math.min(x0, p.X)
		y0 = Math.min(y0, p.Y)
		x1 = Math.max(x1, p.X)
		y1 = Math.max(y1, p.Y)
	}
	const sx = (x1 - x0) / n, sy = (y1 - y0) / n
	const out: PolyTree64[] = []
	for (let i = 0; i < n; i++)
		for (let j = 0; j < n; j++) {
			const ax = Math.floor(x0 + i * sx), bx = i === n - 1 ? x1 : Math.floor(x0 + (i + 1) * sx)
			const ay = Math.floor(y0 + j * sy), by = j === n - 1 ? y1 : Math.floor(y0 + (j + 1) * sy)
			const c = new ClipperLib.Clipper()
			c.AddPath(node.Contour(), ClipperLib.PolyType.ptSubject, true)
			for (const h of node.Childs()) c.AddPath(h.Contour(), ClipperLib.PolyType.ptSubject, true)
			c.AddPath([{ X: ax, Y: ay }, { X: bx, Y: ay }, { X: bx, Y: by }, { X: ax, Y: by }], ClipperLib.PolyType.ptClip, true)
			const tile = new ClipperLib.PolyTree()
			c.Execute(ClipperLib.ClipType.ctIntersection, tile, ClipperLib.PolyFillType.pftEvenOdd, NONZERO)
			out.push(tile)
		}
	return out
}

// --- artwork, for comparing two commits -------------------------------------------------------------

// What a fab gets: each copper layer's copper with its drills cut out, each solder mask's openings,
// every other drawn layer's shapes (silk, paste, mechanical), the drills. Not the keep-out layer or 3D
// bodies. How the file splits it into objects does not matter: three tracks end to end are one.
// Only the objects given are used.
// A context with no stack (no depths): the copper layers' order from the scene's layers.
function flatContext(scene: PcbScene, objects: PcbObject[]): Context {
	const keys = scene.layers.filter(l => l.group === "copper").sort((a, b) => a.stack - b.stack).map(l => l.key)
	return { scene: { ...scene, objects }, board: null as never, cx: 0, cy: 0, copper: [], keys, z: d => -d * MM }
}

function layerArtwork(scene: PcbScene, objects: PcbObject[]): Map<string, Paths64> {
	const ctx = flatContext(scene, objects)
	const keys = ctx.keys
	const drills = drillsOf(ctx)
	const masks = new Set(scene.layers.filter(l => l.group === "mask").map(l => l.key))
	const drawn = new Map<string, Paths64>()
	for (const o of objects) {
		if (o.kind === "body" || o.layer === "KEEPOUT" || masks.has(o.layer)) continue
		for (const layer of layersOf(ctx, o)) {
			let paths = drawn.get(layer)
			if (!paths) drawn.set(layer, (paths = ([] as Paths64)))
			for (const p of o.prims) primPaths(p, paths)
		}
	}
	const out = new Map<string, Paths64>()
	for (const [layer, paths] of drawn) {
		const li = keys.indexOf(layer)
		out.set(layer, li < 0 ? union(paths) : run(ClipperLib.ClipType.ctDifference, union(paths), pathsOf(drills.filter(d => d.from <= li && d.to >= li))))
	}
	for (const key of masks) out.set(key, maskOpenings(ctx, scene.layers.find(l => l.key === key)!.side === "bottom" ? "bottom" : "top", key, drills))
	out.set(ARTWORK_DRILLS, union(pathsOf(drills)))
	return out
}

// One connected piece of artwork found in only one of the two commits: its outline and holes (flat
// x,y lists, board mils) and its extent. A piece bigger than a cell (ARTWORK_CELL) each way also says
// where it lies in each cell of a grid it reaches into: a pour changed along its whole edge is then a
// change in each place, not one across the board.
export interface ArtworkPiece {
	layer: string
	side: "a" | "b"
	rings: number[][]
	box: [number, number, number, number]
	cells?: [number, number, number, number][]
}

const ARTWORK_TOLERANCE = 0.1 // mils: curves need not be finer to compare
const ARTWORK_THIN = 1 // mils: a difference thinner than this on average is rounding, not a change

const boxOfPath = (path: Path64): [number, number, number, number] => {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
	for (const q of path) (x0 = Math.min(x0, q.X)), (y0 = Math.min(y0, q.Y)), (x1 = Math.max(x1, q.X)), (y1 = Math.max(y1, q.Y))
	return [x0 / SCALE, y0 / SCALE, x1 / SCALE, y1 / SCALE]
}

const perimeter = (path: Path64) => {
	let p = 0
	for (let i = 0; i < path.length; i++) {
		const a = path[i]!, b = path[(i + 1) % path.length]!
		p += Math.hypot(b.X - a.X, b.Y - a.Y)
	}
	return p
}

// The regions of a difference (each outline with its holes; an island in a hole is one of its own),
// hairline slivers dropped: curves cut into chords at other points, a shape nudged by a fraction of a
// mil. A region's mean width is twice its area over its perimeter.
function regionsOfDifference(type: ClipperNs.ClipType, subject: Paths64, clip: Paths64): PolyPathBase[] {
	const c = new ClipperLib.Clipper()
	c.AddPaths(subject, ClipperLib.PolyType.ptSubject, true)
	if (clip.length) c.AddPaths(clip, ClipperLib.PolyType.ptClip, true)
	const tree = new ClipperLib.PolyTree()
	c.Execute(type, tree, NONZERO, NONZERO)
	const out: PolyPathBase[] = []
	const visit = (node: PolyPathBase) => {
		for (const child of node.Childs()) {
			if (!child.IsHole()) {
				const rings = [child.Contour(), ...child.Childs().map(h => h.Contour())]
				const area = Math.abs(ClipperLib.Clipper.Area(rings[0]!)) - rings.slice(1).reduce((n, r) => n + Math.abs(ClipperLib.Clipper.Area(r)), 0)
				const around = rings.reduce((n, r) => n + perimeter(r), 0)
				if (around > 0 && (2 * area) / around >= ARTWORK_THIN * SCALE) out.push(child)
			}
			visit(child)
		}
	}
	visit(tree)
	return out
}

// Where two boards' artwork can differ, as boxes (x0, y0, x1, y1, board mils): around each object
// found in only one of them (changedA, changedB), with its mask opening. Not around a whole polygon
// pour that was poured again (re-pours change every pour on the board, and each spans most of it):
// there, only where the layer's poured copper itself differs.
function changeBoxes(a: PcbScene, b: PcbScene, changedA: PcbObject[], changedB: PcbObject[]): number[][] {
	const boxes: number[][] = []
	const pourLayers = new Set<string>()
	for (const o of [...changedA, ...changedB]) {
		if (o.pour) {
			pourLayers.add(o.layer)
			continue
		}
		const m = Math.max(o.mask?.top ?? 0, o.mask?.bottom ?? 0, 0) + 1
		boxes.push([o.bbox[0] - m, o.bbox[1] - m, o.bbox[2] + m, o.bbox[3] + m])
	}
	const poured = (s: PcbScene, layer: string) => {
		const paths = ([] as Paths64)
		for (const o of s.objects) if (o.pour && o.layer === layer) for (const p of o.prims) primPaths(p, paths)
		return union(paths)
	}
	for (const layer of pourLayers)
		for (const node of regionsOfDifference(ClipperLib.ClipType.ctXor, poured(a, layer), poured(b, layer))) {
			const [x0, y0, x1, y1] = boxOfPath(node.Contour())
			boxes.push([x0 - 1, y0 - 1, x1 + 1, y1 + 1])
		}
	return boxes
}

// Where a big piece lies in each grid cell it reaches into (the extent of its part there).
function cellsOf(node: PolyPathBase, box: [number, number, number, number]): [number, number, number, number][] {
	const out: [number, number, number, number][] = []
	const rings = [node.Contour(), ...node.Childs().map(h => h.Contour())]
	for (let gx = Math.floor(box[0] / ARTWORK_CELL); gx * ARTWORK_CELL <= box[2]; gx++)
		for (let gy = Math.floor(box[1] / ARTWORK_CELL); gy * ARTWORK_CELL <= box[3]; gy++) {
			const x0 = gx * ARTWORK_CELL, y0 = gy * ARTWORK_CELL, x1 = x0 + ARTWORK_CELL, y1 = y0 + ARTWORK_CELL
			const part = run(ClipperLib.ClipType.ctIntersection, rings, [[pt(x0, y0), pt(x1, y0), pt(x1, y1), pt(x0, y1)]])
			if (!part.length) continue
			const b = part.map(boxOfPath)
			out.push([Math.min(...b.map(q => q[0])), Math.min(...b.map(q => q[1])), Math.max(...b.map(q => q[2])), Math.max(...b.map(q => q[3]))])
		}
	return out
}

// The artwork in only one of two boards (changedA, changedB: the objects in only one of them; the
// artwork can differ only near those) and the board's shape, if that changed. copper: B's key for each
// of A's copper layers that B has too (layers are paired by name: a stack rearranged renumbers them);
// a copper layer in only one board is left out (it is one change, the layer). Pieces carry A's keys.
export function artworkDifference(a: PcbScene, b: PcbScene, changedA: PcbObject[], changedB: PcbObject[], copper: Map<string, string>): ArtworkPiece[] {
	return withTolerance(ARTWORK_TOLERANCE, () => {
		const boxes = changeBoxes(a, b, changedA, changedB)
		// The objects that reach into a box (with their mask openings), found through a grid of the boxes.
		const GRID = 200
		const grid = new Map<string, number[][]>()
		for (const box of boxes)
			for (let gx = Math.floor(box[0]! / GRID); gx <= Math.floor(box[2]! / GRID); gx++)
				for (let gy = Math.floor(box[1]! / GRID); gy <= Math.floor(box[3]! / GRID); gy++) {
					const k = `${gx},${gy}`
					const list = grid.get(k)
					if (list) list.push(box)
					else grid.set(k, [box])
				}
		const near = (scene: PcbScene) =>
			scene.objects.filter(o => {
				const m = Math.max(o.mask?.top ?? 0, o.mask?.bottom ?? 0, 0) + 1
				const x0 = o.bbox[0] - m, y0 = o.bbox[1] - m, x1 = o.bbox[2] + m, y1 = o.bbox[3] + m
				for (let gx = Math.floor(x0 / GRID); gx <= Math.floor(x1 / GRID); gx++)
					for (let gy = Math.floor(y0 / GRID); gy <= Math.floor(y1 / GRID); gy++)
						if (grid.get(`${gx},${gy}`)?.some(([bx0, by0, bx1, by1]) => x0 <= bx1! && x1 >= bx0! && y0 <= by1! && y1 >= by0!)) return true
				return false
			})
		const isCopper = (s: PcbScene) => new Set(s.layers.filter(l => l.group === "copper").map(l => l.key))
		const copperA = isCopper(a), copperB = isCopper(b)
		const toA = new Map([...copper].map(([ka, kb]) => [kb, ka]))
		const keep = (art: Map<string, Paths64>, own: Set<string>, rename?: Map<string, string>) => {
			const out = new Map<string, Paths64>()
			for (const [k, p] of art) {
				if (!own.has(k)) out.set(k, p)
				else if (!rename ? copper.has(k) : rename.has(k)) out.set(rename?.get(k) ?? k, p)
			}
			return out
		}
		// Outside the boxes both boards are drawn from the same objects: nothing differs there.
		const artA = keep(layerArtwork(a, near(a)), copperA), artB = keep(layerArtwork(b, near(b)), copperB, toA)
		const shape = (s: PcbScene) => JSON.stringify([s.outline, s.cutouts])
		if (shape(a) !== shape(b)) {
			artA.set(ARTWORK_OUTLINE, boardOutline(flatContext(a, [])))
			artB.set(ARTWORK_OUTLINE, boardOutline(flatContext(b, [])))
		}
		const out: ArtworkPiece[] = []
		const flat = (ring: Path64) => ring.flatMap(q => [q.X / SCALE, q.Y / SCALE])
		for (const layer of new Set([...artA.keys(), ...artB.keys()])) {
			const pa = artA.get(layer) ?? [], pb = artB.get(layer) ?? []
			for (const [side, from, minus] of [["a", pa, pb], ["b", pb, pa]] as const) {
				if (!from.length) continue
				for (const node of regionsOfDifference(ClipperLib.ClipType.ctDifference, from, minus)) {
					const box = boxOfPath(node.Contour())
					const big = box[2] - box[0] > ARTWORK_CELL || box[3] - box[1] > ARTWORK_CELL
					out.push({ layer, side, rings: [flat(node.Contour()), ...node.Childs().map(h => flat(h.Contour()))], box, ...(big ? { cells: cellsOf(node, box) } : {}) })
				}
			}
		}
		return out
	})
}
