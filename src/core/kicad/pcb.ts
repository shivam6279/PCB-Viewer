// .kicad_pcb (KiCad 6 and later) -> the PCB scene and board data the views read. Lengths in the file
// are mm with y pointing down; the scene is mils with y up, so every point is (x, -y) scaled. Layers
// get the scene's keys for what they are (F.Cu -> TOP, In1.Cu -> MID-LAYER1, F.SilkS -> TOPOVERLAY,
// F.Mask -> TOPSOLDER, F.Paste -> TOPPASTE); the rest keep KiCad's own names as their keys.
import type { PcbComponent, PcbData } from "../parse/extract-pcb"
import type { PcbLayer, LayerGroup } from "../pcb/layers"
import { bezierSteps } from "../pcb/curves"
import { fitPartBox, primsBox, rectPoly, type ContourSeg, type PcbObject, type PcbScene, type PcbSceneComponent, type Prim } from "../pcb/scene"
import type { StackupLayer } from "../pcb/stackup"
import { arcPoints, arcThrough, circleRing, layoutStrokeText, MILS_PER_MM, type TextLayout } from "./geometry"
import { atom, atoms, child, children, field, flag, nodes, num, parseSexpr, type SNode } from "./sexpr"
import { labelName } from "./schematic"

const K = MILS_PER_MM
type Box = [number, number, number, number]

export function isKicadPcb(bytes: Uint8Array): boolean {
	const head = new TextDecoder().decode(bytes.subarray(0, 64)).trimStart()
	return head.startsWith("(kicad_pcb")
}

export function parseKicadPcb(bytes: Uint8Array): SNode {
	const root = parseSexpr(new TextDecoder().decode(bytes))
	if (root.name !== "kicad_pcb") throw new Error("Not a KiCad board")
	const version = num(child(root, "version"))
	if (version > 0 && version < 20210000) throw new Error("KiCad 5 boards are not supported; open and save it in KiCad 6 or later")
	return root
}

// ---- layers ----

const MID = /^In(\d+)\.Cu$/
const FIXED_KEYS: Record<string, string> = {
	"F.Cu": "TOP",
	"B.Cu": "BOTTOM",
	"F.SilkS": "TOPOVERLAY",
	"B.SilkS": "BOTTOMOVERLAY",
	"F.Mask": "TOPSOLDER",
	"B.Mask": "BOTTOMSOLDER",
	"F.Paste": "TOPPASTE",
	"B.Paste": "BOTTOMPASTE",
}

export function layerKey(name: string): string {
	const fixed = FIXED_KEYS[name]
	if (fixed) return fixed
	const mid = MID.exec(name)
	return mid ? `MID-LAYER${mid[1]}` : name
}

const MID_COLORS = ["#bc8e00", "#70dbfa", "#00cc66", "#9933ff", "#00ffff", "#800080", "#ff00ff", "#808000", "#ffff00", "#808080", "#ffffff", "#800000", "#008000", "#00ff00", "#000080"]
const FIXED_LAYERS: Record<string, { color: string; group: LayerGroup; side: PcbLayer["side"] }> = {
	TOP: { color: "#ff0000", group: "copper", side: "top" },
	BOTTOM: { color: "#0000ff", group: "copper", side: "bottom" },
	TOPOVERLAY: { color: "#ffff00", group: "silk", side: "top" },
	BOTTOMOVERLAY: { color: "#808000", group: "silk", side: "bottom" },
	TOPPASTE: { color: "#808080", group: "paste", side: "top" },
	BOTTOMPASTE: { color: "#800000", group: "paste", side: "bottom" },
	TOPSOLDER: { color: "#800080", group: "mask", side: "top" },
	BOTTOMSOLDER: { color: "#ff00ff", group: "mask", side: "bottom" },
	MULTILAYER: { color: "#c0c0c0", group: "other", side: "none" },
}
// KiCad's other layers: drawings, outlines and documentation.
const OTHER_LAYERS: Record<string, { color: string; side: PcbLayer["side"] }> = {
	"Edge.Cuts": { color: "#d0d2cd", side: "none" },
	"Margin": { color: "#ff26e2", side: "none" },
	"F.CrtYd": { color: "#ff26e2", side: "top" },
	"B.CrtYd": { color: "#26e9ff", side: "bottom" },
	"F.Fab": { color: "#afafaf", side: "top" },
	"B.Fab": { color: "#585d84", side: "bottom" },
	"F.Adhes": { color: "#8400ff", side: "top" },
	"B.Adhes": { color: "#0000ff", side: "bottom" },
	"Dwgs.User": { color: "#c2c2c2", side: "none" },
	"Cmts.User": { color: "#5994dc", side: "none" },
	"Eco1.User": { color: "#b4dbd2", side: "none" },
	"Eco2.User": { color: "#d8c852", side: "none" },
}

interface BoardLayers {
	copper: string[] // copper layer names, top to bottom
	userName: Map<string, string> // canonical -> the board's name for it
}

function boardLayers(root: SNode): BoardLayers {
	const userName = new Map<string, string>()
	const copper: { name: string; order: number }[] = []
	for (const l of nodes(child(root, "layers"))) {
		const [canonical, type, user] = atoms(l)
		if (!canonical) continue
		if (user) userName.set(canonical, user)
		if (/\.Cu$/.test(canonical) || type === "signal" || type === "power" || type === "mixed" || type === "jumper") {
			if (!/\.Cu$/.test(canonical)) continue
			const order = canonical === "F.Cu" ? 0 : canonical === "B.Cu" ? 10_000 : Number(MID.exec(canonical)?.[1] ?? 5000)
			copper.push({ name: canonical, order })
		}
	}
	copper.sort((a, b) => a.order - b.order)
	return { copper: copper.map(c => c.name), userName }
}

// The copper layers a "*.Cu" / "F&B.Cu" style layer list stands for.
function expandLayers(names: string[], copper: string[]): string[] {
	const out: string[] = []
	for (const n of names) {
		if (n === "*.Cu") out.push(...copper)
		else if (n === "F&B.Cu") out.push("F.Cu", "B.Cu")
		else if (n.startsWith("*.")) out.push(`F.${n.slice(2)}`, `B.${n.slice(2)}`)
		else if (n.startsWith("F&B.")) out.push(`F.${n.slice(4)}`, `B.${n.slice(4)}`)
		else out.push(n)
	}
	return out
}

// ---- the scene ----

interface Frame {
	x: number // footprint position, mils (y up)
	y: number
	rot: number // degrees CCW
}

const pt = (x: number, y: number): [number, number] => [x * K, -y * K]

function xf(f: Frame | null, x: number, y: number): [number, number] {
	const [lx, ly] = pt(x, y)
	if (!f) return [lx, ly]
	const a = (f.rot * Math.PI) / 180
	const c = Math.cos(a), s = Math.sin(a)
	return [f.x + lx * c - ly * s, f.y + lx * s + ly * c]
}

const xy = (n: SNode | undefined): [number, number] => [num(n, 0), num(n, 1)]

function strokeWidth(n: SNode): number {
	const w = child(child(n, "stroke"), "width") ?? child(n, "width")
	return num(w) * K
}

function filled(n: SNode, defaultFill: boolean): boolean {
	const f = child(n, "fill")
	if (!f) return defaultFill
	const v = atom(f) ?? field(f, "type") ?? "yes"
	return v === "solid" || v === "yes" || v === "true"
}

// A polygon's points, with any (arc (start)(mid)(end)) entries followed, as one ring in frame.
function polyRing(pts: SNode | undefined, f: Frame | null): number[] {
	const ring: number[] = []
	for (const p of nodes(pts)) {
		if (p.name === "xy") ring.push(...xf(f, num(p, 0), num(p, 1)))
		else if (p.name === "arc") {
			const s = xf(f, ...xy(child(p, "start"))), m = xf(f, ...xy(child(p, "mid"))), e = xf(f, ...xy(child(p, "end")))
			const arc = arcThrough(...s, ...m, ...e)
			ring.push(...s)
			if (arc) ring.push(...arcPoints(arc.cx, arc.cy, s[0], s[1], (arc.ccw ? 1 : -1) * (arc.a1 - arc.a0)).slice(0, -2))
			ring.push(...e)
		}
	}
	return ring
}

interface GraphicShape {
	kind: PcbObject["kind"]
	prims: Prim[]
	at: [number, number]
	width?: number
	length?: number
	curve?: boolean // one curve, its prims end to end
}

// gr_* / fp_* drawing items (line, arc, circle, rect, poly, curve) as shapes in frame.
function graphic(n: SNode, f: Frame | null): GraphicShape | null {
	const type = n.name.replace(/^(gr|fp)_/, "")
	const w = strokeWidth(n)
	if (type === "line") {
		const [x1, y1] = xf(f, ...xy(child(n, "start")))
		const [x2, y2] = xf(f, ...xy(child(n, "end")))
		return { kind: "track", prims: [{ t: "seg", x1, y1, x2, y2, w }], at: [x1, y1], width: w, length: Math.hypot(x2 - x1, y2 - y1) }
	}
	if (type === "arc") {
		const start = child(n, "start"), mid = child(n, "mid"), end = child(n, "end")
		if (mid) {
			const s = xf(f, ...xy(start)), m = xf(f, ...xy(mid)), e = xf(f, ...xy(end))
			const arc = arcThrough(...s, ...m, ...e)
			if (!arc) return { kind: "track", prims: [{ t: "seg", x1: s[0], y1: s[1], x2: e[0], y2: e[1], w }], at: s, width: w }
			return { kind: "arc", prims: [{ t: "arc", x: arc.cx, y: arc.cy, r: arc.r, a0: arc.a0, a1: arc.a1, w }], at: [arc.cx, arc.cy], width: w, length: (arc.r * (arc.a1 - arc.a0) * Math.PI) / 180 }
		}
		// Older form: (start) is the centre, (end) the arc's start, (angle) its sweep (clockwise on screen).
		const [cx, cy] = xf(f, ...xy(start))
		const [sx, sy] = xf(f, ...xy(end))
		const sweep = num(child(n, "angle"))
		const r = Math.hypot(sx - cx, sy - cy)
		const as = (Math.atan2(sy - cy, sx - cx) * 180) / Math.PI
		// y flips, so a sweep clockwise on screen runs counter-clockwise here.
		const [a0, a1] = sweep >= 0 ? [as, as + sweep] : [as + sweep, as]
		return { kind: "arc", prims: [{ t: "arc", x: cx, y: cy, r, a0, a1, w }], at: [cx, cy], width: w, length: (r * Math.abs(sweep) * Math.PI) / 180 }
	}
	if (type === "circle") {
		const [cx, cy] = xf(f, ...xy(child(n, "center")))
		const [ex, ey] = xf(f, ...xy(child(n, "end")))
		const r = Math.hypot(ex - cx, ey - cy)
		if (filled(n, false)) return { kind: "region", prims: [{ t: "circle", x: cx, y: cy, r: r + w / 2 }], at: [cx, cy] }
		return { kind: "arc", prims: [{ t: "arc", x: cx, y: cy, r, a0: 0, a1: 360, w }], at: [cx, cy], width: w }
	}
	if (type === "rect") {
		const [x0, y0] = xy(child(n, "start"))
		const [x1, y1] = xy(child(n, "end"))
		const corners = [xf(f, x0, y0), xf(f, x1, y0), xf(f, x1, y1), xf(f, x0, y1)]
		if (filled(n, false)) return { kind: "region", prims: [{ t: "poly", rings: [corners.flat()] }, ...(w > 0 ? outlineSegs(corners.flat(), w) : [])], at: corners[0]! }
		return { kind: "track", prims: outlineSegs(corners.flat(), w), at: corners[0]!, width: w }
	}
	if (type === "poly") {
		const ring = polyRing(child(n, "pts"), f)
		if (ring.length < 4) return null
		const at: [number, number] = [ring[0]!, ring[1]!]
		if (filled(n, true)) return { kind: "region", prims: [{ t: "poly", rings: [ring] }, ...(w > 0 ? outlineSegs(ring, w) : [])], at }
		return { kind: "track", prims: outlineSegs(ring, w), at, width: w }
	}
	if (type === "curve") {
		const p = nodes(child(n, "pts")).filter(q => q.name === "xy").map(q => xf(f, num(q, 0), num(q, 1)))
		if (p.length < 4) return null
		const prims: Prim[] = []
		let [px, py] = p[0]!
		const steps = bezierSteps(p)
		for (let k = 1; k <= steps; k++) {
			const t = k / steps, u = 1 - t
			const x = u * u * u * p[0]![0] + 3 * u * u * t * p[1]![0] + 3 * u * t * t * p[2]![0] + t * t * t * p[3]![0]
			const y = u * u * u * p[0]![1] + 3 * u * u * t * p[1]![1] + 3 * u * t * t * p[2]![1] + t * t * t * p[3]![1]
			prims.push({ t: "seg", x1: px, y1: py, x2: x, y2: y, w })
			;[px, py] = [x, y]
		}
		return { kind: "track", prims, at: p[0]!, width: w, curve: true }
	}
	return null
}

function outlineSegs(ring: number[], w: number): Prim[] {
	const out: Prim[] = []
	const n = ring.length / 2
	if (w <= 0) return out
	for (let k = 0; k < n; k++) {
		const j = (k + 1) % n
		out.push({ t: "seg", x1: ring[2 * k]!, y1: ring[2 * k + 1]!, x2: ring[2 * j]!, y2: ring[2 * j + 1]!, w })
	}
	return out
}

function isHidden(n: SNode): boolean {
	return flag(n, "hide") || flag(child(n, "effects"), "hide")
}

function textLayout(n: SNode, rot: number): TextLayout {
	const effects = child(n, "effects")
	const font = child(effects, "font")
	const size = child(font, "size")
	const justify = atoms(child(effects, "justify"))
	return {
		size: num(size, 0, 1) * K,
		width: num(size, 1, num(size, 0, 1)) * K,
		thickness: (num(child(font, "thickness"), 0, 0) || num(size, 0, 1) * 0.15) * K,
		rot,
		h: justify.includes("left") ? "left" : justify.includes("right") ? "right" : "center",
		v: justify.includes("top") ? "top" : justify.includes("bottom") ? "bottom" : "center",
		mirror: justify.includes("mirror"),
	}
}

// Footprint text is drawn readable: turned into (-90, 90].
const upright = (deg: number) => {
	let a = ((deg % 360) + 360) % 360
	if (a > 90 && a <= 270) a -= 180
	if (a > 180) a -= 360
	return a
}

function substitute(text: string, vars: Record<string, string>): string {
	return text.replace(/\$\{([^}]+)\}/g, (m, name: string) => vars[name.toUpperCase()] ?? m).replace(/%R/g, vars.REFERENCE ?? "%R").replace(/%V/g, vars.VALUE ?? "%V")
}

interface Ctx {
	root: SNode
	layers: BoardLayers
	netNames: Map<string, string>
	setup: SNode | undefined
}

function netOf(ctx: Ctx, n: SNode): string | null {
	const net = child(n, "net")
	const a = atoms(net)
	let name: string | undefined
	if (a.length >= 2) name = a[1]
	else if (a.length === 1) name = /^\d+$/.test(a[0]!) ? ctx.netNames.get(a[0]!) : a[0]
	const named = field(n, "net_name")
	if (named !== undefined && !name) name = named
	return name ? labelName(name) : null
}

const uuidOf = (n: SNode) => field(n, "uuid") ?? field(n, "tstamp")

// What each item of a board's file gives the scene, kept for the next version of the board: an edit makes only its own
// items anew (the others' prims stay the same arrays, which the 3D geometry knows its own work by).
export type SceneParts = Map<SNode, { objects: Omit<PcbObject, "id">[]; edges: GraphicShape[] }>

// before: of the version edited (a tree with the same nodes but the edited ones), whose layers, nets and setup are this one's.
export function kicadScene(root: SNode, before?: SceneParts, kept: SceneParts = new Map()): PcbScene {
	const layers = boardLayers(root)
	const netNames = new Map<string, string>()
	for (const n of children(root, "net")) {
		const [id, name] = atoms(n)
		if (id !== undefined && name !== undefined) netNames.set(id, name)
	}
	const setup = child(root, "setup")
	const ctx: Ctx = { root, layers, netNames, setup }
	const origin = auxOrigin(setup)

	const objects: PcbObject[] = []
	const components: PcbSceneComponent[] = []
	const layerKeys = new Set<string>()
	const add = (o: Omit<PcbObject, "id" | "bbox" | "holes"> & { holes?: Prim[] }) => {
		if (o.prims.length === 0) return
		const obj = { ...o, holes: o.holes ?? [], bbox: primsBox([...o.prims, ...(o.holes ?? [])]) }
		if (Number.isFinite(obj.bbox[0])) making.objects.push(obj)
	}
	let making: { objects: Omit<PcbObject, "id">[]; edges: GraphicShape[] } = { objects: [], edges: [] }
	// One item of the file: what it was before, or made now. A part's are those of the last component.
	const item = (n: SNode, make: () => void) => {
		const known = before?.get(n)
		making = known ?? { objects: [], edges: [] }
		if (!known) make()
		kept.set(n, making)
		edges.push(...making.edges)
		for (const o of making.objects) {
			const obj: PcbObject = { ...o, id: objects.length, component: o.component === null ? null : components.length - 1 }
			objects.push(obj)
			layerKeys.add(obj.layer)
			if (obj.component === null) continue
			const c = components[obj.component]!
			c.objects.push(obj.id)
			if (obj.kind !== "text") c.bbox = unionBox(c.bbox, obj.bbox)
		}
	}

	// Board drawings and text.
	const edges: GraphicShape[] = []
	for (const n of nodes(root)) if (n.name.startsWith("gr_")) item(n, () => {
		if (/^gr_(line|arc|circle|rect|poly|curve)$/.test(n.name)) {
			const layer = field(n, "layer") ?? ""
			const g = graphic(n, null)
			if (!g) return
			if (layer === "Edge.Cuts") making.edges.push(g)
			add({ ...g, layer: layerKey(layer), net: netOf(ctx, n), component: null, uuid: uuidOf(n) })
		} else if (n.name === "gr_text" || n.name === "gr_text_box") {
			if (isHidden(n)) return
			const layer = field(n, "layer") ?? ""
			const text = atom(n) ?? ""
			const at = child(n, "at") ?? child(n, "start")
			const [x, y] = xf(null, num(at, 0), num(at, 1))
			add({ kind: "text", layer: layerKey(layer), net: null, component: null, prims: layoutStrokeText(text, x, y, textLayout(n, num(at, 2))), at: [x, y], uuid: uuidOf(n) })
		}
	})

	// Tracks, arcs, vias.
	for (const n of children(root, "segment")) item(n, () => {
		const [x1, y1] = xf(null, ...xy(child(n, "start")))
		const [x2, y2] = xf(null, ...xy(child(n, "end")))
		const w = num(child(n, "width")) * K
		add({ kind: "track", layer: layerKey(field(n, "layer") ?? ""), net: netOf(ctx, n), component: null, prims: [{ t: "seg", x1, y1, x2, y2, w }], at: [x1, y1], width: w, length: Math.hypot(x2 - x1, y2 - y1), uuid: uuidOf(n) })
	})
	for (const n of children(root, "arc")) item(n, () => {
		const s = xf(null, ...xy(child(n, "start"))), m = xf(null, ...xy(child(n, "mid"))), e = xf(null, ...xy(child(n, "end")))
		const w = num(child(n, "width")) * K
		const arc = arcThrough(...s, ...m, ...e)
		const layer = layerKey(field(n, "layer") ?? "")
		if (!arc) add({ kind: "track", layer, net: netOf(ctx, n), component: null, prims: [{ t: "seg", x1: s[0], y1: s[1], x2: e[0], y2: e[1], w }], at: s, width: w, length: Math.hypot(e[0] - s[0], e[1] - s[1]), uuid: uuidOf(n) })
		else add({ kind: "arc", layer, net: netOf(ctx, n), component: null, prims: [{ t: "arc", x: arc.cx, y: arc.cy, r: arc.r, a0: arc.a0, a1: arc.a1, w }], at: [arc.cx, arc.cy], width: w, length: (arc.r * (arc.a1 - arc.a0) * Math.PI) / 180, uuid: uuidOf(n) })
	})
	const tented = viaTenting(setup)
	for (const n of children(root, "via")) item(n, () => {
		const [x, y] = xf(null, ...xy(child(n, "at")))
		const dia = num(child(n, "size")) * K
		const hole = num(child(n, "drill")) * K
		const viaLayers = atoms(child(n, "layers"))
		const span: [string, string] = [layerKey(viaLayers[0] ?? "F.Cu"), layerKey(viaLayers[viaLayers.length - 1] ?? "B.Cu")]
		const own = child(n, "tenting")
		const tent = (side: "front" | "back") => {
			const o = atom(child(own, side)) // yes, no, or none: as the board has it
			return o === "yes" || (o !== "no" && tented[side])
		}
		add({
			kind: "via", layer: "MULTILAYER", span, net: netOf(ctx, n), component: null, uuid: uuidOf(n),
			prims: [{ t: "circle", x, y, r: dia / 2 }], holes: [{ t: "circle", x, y, r: hole / 2 }], at: [x, y], width: dia,
			pad: { name: "", plated: true, smd: false, holeSize: hole, shape: "Round", sizeX: dia, sizeY: dia, rotation: 0 },
			mask: { top: tent("front") ? null : 0, bottom: tent("back") ? null : 0 },
		})
	})

	// Zones: their filled areas, per layer.
	for (const n of children(root, "zone")) item(n, () => addZone(n, null))

	// Footprints.
	for (const fp of [...children(root, "footprint"), ...children(root, "module")]) {
		const at = child(fp, "at")
		const [fx, fy] = pt(num(at, 0), num(at, 1))
		const rot = num(at, 2)
		const f: Frame = { x: fx, y: fy, rot }
		const side: "top" | "bottom" = field(fp, "layer") === "B.Cu" ? "bottom" : "top"
		const props = footprintProperties(fp)
		const reference = props.Reference ?? ""
		const value = props.Value ?? ""
		const index = components.length
		components.push({
			designator: reference,
			logicalDesignator: reference,
			uuid: uuidOf(fp),
			dnp: atoms(child(fp, "attr")).includes("dnp"),
			// "/<sheet uuid>/<symbol uuid>": the compile's source path is the same, "\\"-joined.
			sourceUniqueId: (field(fp, "path") ?? "").replaceAll("/", "\\"),
			footprint: footprintName(atom(fp) ?? ""),
			footprintDescription: field(fp, "descr") ?? "",
			comment: value,
			x: fx,
			y: fy,
			rotation: ((rot % 360) + 360) % 360,
			side,
			objects: [],
			bbox: [Infinity, Infinity, -Infinity, -Infinity],
			box: [],
			outline: [Infinity, Infinity, -Infinity, -Infinity],
		})
		const vars: Record<string, string> = { REFERENCE: reference, VALUE: value }
		for (const [k, v] of Object.entries(props)) vars[k.toUpperCase()] ??= v
		const maskMargin = child(fp, "solder_mask_margin")
		const pasteMargin = child(fp, "solder_paste_margin")
		const pasteRatio = child(fp, "solder_paste_margin_ratio") ?? child(fp, "solder_paste_ratio")

		item(fp, () => {
			for (const n of nodes(fp)) {
				if (/^fp_(line|arc|circle|rect|poly|curve)$/.test(n.name)) {
					const g = graphic(n, f)
					if (!g) continue
					// A footprint can carry part of the board shape (slots, a connector's cut-out).
					if (field(n, "layer") === "Edge.Cuts") making.edges.push(g)
					add({ ...g, layer: layerKey(field(n, "layer") ?? ""), net: null, component: index })
				} else if (n.name === "property" || n.name === "fp_text") {
					if (isHidden(n)) continue
					const layer = field(n, "layer")
					if (!layer) continue // properties without a layer are fields, not drawn
					const text = n.name === "property" ? (atoms(n)[1] ?? "") : substitute(atoms(n)[1] ?? "", vars)
					if (!text) continue
					const tat = child(n, "at")
					const [x, y] = xf(f, num(tat, 0), num(tat, 1))
					add({ kind: "text", layer: layerKey(layer), net: null, component: index, prims: layoutStrokeText(substitute(text, vars), x, y, textLayout(n, upright(num(tat, 2)))), at: [x, y] })
				} else if (n.name === "pad") addPad(n, f, index, { maskMargin, pasteMargin, pasteRatio })
				else if (n.name === "zone") addZone(n, index)
			}
		})
	}

	// Board shape from Edge.Cuts.
	const loops = edgeLoops(edges)
	let outline: number[] = []
	let outlinePath: ContourSeg[] | undefined
	const cutouts: number[][] = []
	const cutoutPaths: ContourSeg[][] = []
	if (loops.length) {
		loops.sort((a, b) => Math.abs(ringArea(b.ring)) - Math.abs(ringArea(a.ring)))
		outline = loops[0]!.ring
		outlinePath = loops[0]!.path
		for (const l of loops.slice(1)) {
			cutouts.push(l.ring)
			cutoutPaths.push(l.path)
		}
	}
	let bounds = primsBox(outline.length ? [{ t: "poly", rings: [outline] }] : [])
	if (!Number.isFinite(bounds[0])) bounds = objects.reduce<Box>((b, o) => unionBox(b, o.bbox), [Infinity, Infinity, -Infinity, -Infinity])
	if (!Number.isFinite(bounds[0])) bounds = [0, 0, 1000, 1000]
	for (const c of components) fitPartBox(c, objects)
	return { origin, bounds, outline, cutouts, outlinePath, cutoutPaths, layers: sceneLayers(layers, layerKeys, setup), objects, components }

	function addZone(n: SNode, component: number | null) {
		if (child(n, "keepout")) return
		const net = netOf(ctx, n)
		for (const fpoly of children(n, "filled_polygon")) {
			const ring = polyRing(child(fpoly, "pts"), null)
			if (ring.length < 6) continue
			add({ kind: "region", layer: layerKey(field(fpoly, "layer") ?? field(n, "layer") ?? ""), net, component, prims: [{ t: "poly", rings: [ring] }], at: [ring[0]!, ring[1]!], pour: true, uuid: uuidOf(n) })
		}
	}

	function addPad(n: SNode, f: Frame, component: number, fpMargins: { maskMargin?: SNode; pasteMargin?: SNode; pasteRatio?: SNode }) {
		const [name = "", type = "smd", shape = "rect"] = atoms(n)
		const at = child(n, "at")
		const [x, y] = xf(f, num(at, 0), num(at, 1))
		const rot = num(at, 2)
		const size = child(n, "size")
		const w = num(size, 0) * K, h = num(size, 1, num(size, 0)) * K
		const padLayers = expandLayers(atoms(child(n, "layers")), layers.copper)
		const copper = padLayers.filter(l => /\.Cu$/.test(l))
		const through = type === "thru_hole" || type === "np_thru_hole"
		const layer = through ? "MULTILAYER" : copper.length ? layerKey(copper[0]!) : layerKey(padLayers[0] ?? "F.Cu")
		// A pad's frame: its centre, turned by its own (absolute) angle.
		const pf: Frame = { x, y, rot }
		const drill = child(n, "drill")
		const offset = child(drill, "offset")
		const [cx, cy] = offset ? xf(pf, num(offset, 0), num(offset, 1)) : [x, y]
		const holes: Prim[] = []
		let holeSize = 0
		if (drill) {
			const d = atoms(drill)
			if (d[0] === "oval") {
				const dw = num(drill, 1) * K, dh = num(drill, 2, num(drill, 1)) * K
				holeSize = Math.min(dw, dh)
				const long = Math.abs(dw - dh) / 2
				const a = (rot * Math.PI) / 180
				const [ux, uy] = dw > dh ? [Math.cos(a), Math.sin(a)] : [-Math.sin(a), Math.cos(a)]
				if (long > 0) holes.push({ t: "seg", x1: x - ux * long, y1: y - uy * long, x2: x + ux * long, y2: y + uy * long, w: holeSize })
				else holes.push({ t: "circle", x, y, r: holeSize / 2 })
			} else {
				holeSize = num(drill, 0) * K
				if (holeSize > 0) holes.push({ t: "circle", x, y, r: holeSize / 2 })
			}
		}
		const prims = padShape(n, shape, cx, cy, w, h, rot)
		const onMask = (side: "F" | "B") => padLayers.includes(`${side}.Mask`)
		const onPaste = (side: "F" | "B") => padLayers.includes(`${side}.Paste`)
		const maskMargin = num(child(n, "solder_mask_margin") ?? fpMargins.maskMargin ?? child(setup, "pad_to_mask_clearance"), 0, 0) * K
		const pasteMargin = num(child(n, "solder_paste_margin") ?? fpMargins.pasteMargin ?? child(setup, "pad_to_paste_clearance"), 0, 0) * K
		const pasteRatio = num(child(n, "solder_paste_margin_ratio") ?? child(n, "solder_paste_ratio") ?? fpMargins.pasteRatio ?? child(setup, "pad_to_paste_clearance_ratio"), 0, 0)
		const paste = pasteMargin + pasteRatio * Math.min(w, h)
		const smd = !through
		const box = primsBox(prims)
		add({
			kind: "pad",
			layer,
			span: through && copper.length ? [layerKey(copper[0]!), layerKey(copper[copper.length - 1]!)] : undefined,
			net: netOf(ctx, n),
			component,
			uuid: uuidOf(n),
			prims,
			holes,
			at: [x, y],
			mask: { top: onMask("F") ? maskMargin : null, bottom: onMask("B") ? maskMargin : null },
			paste: smd && (layer === "TOP" || layer === "BOTTOM") ? { top: onPaste("F") && 2 * paste + Math.min(w, h) > 0.5 ? paste : null, bottom: onPaste("B") && 2 * paste + Math.min(w, h) > 0.5 ? paste : null } : undefined,
			pad: {
				name,
				plated: type !== "np_thru_hole",
				smd,
				holeSize,
				shape: shape === "circle" ? "Round" : shape === "oval" ? "Oval" : shape === "rect" ? (child(n, "chamfer") ? "Chamfered Rectangle" : "Rectangular") : shape === "roundrect" ? "Rounded Rectangle" : shape === "trapezoid" ? "Trapezoid" : "Custom",
				sizeX: shape === "custom" ? box[2] - box[0] : w,
				sizeY: shape === "custom" ? box[3] - box[1] : h,
				rotation: ((rot % 360) + 360) % 360,
			},
		})
	}
}

function padShape(n: SNode, shape: string, x: number, y: number, w: number, h: number, rot: number): Prim[] {
	if (shape === "circle") return [{ t: "circle", x, y, r: w / 2 }]
	if (shape === "oval") {
		if (Math.abs(w - h) < 1e-6) return [{ t: "circle", x, y, r: w / 2 }]
		const a = (rot * Math.PI) / 180
		const long = Math.abs(w - h) / 2
		const [ux, uy] = w > h ? [Math.cos(a), Math.sin(a)] : [-Math.sin(a), Math.cos(a)]
		return [{ t: "seg", x1: x - ux * long, y1: y - uy * long, x2: x + ux * long, y2: y + uy * long, w: Math.min(w, h) }]
	}
	const chamfer = atoms(child(n, "chamfer"))
	if ((shape === "rect" || shape === "roundrect") && chamfer.length) {
		const c = num(child(n, "chamfer_ratio"), 0, 0.2) * Math.min(w, h)
		const hw = w / 2, hh = h / 2
		// Corners in y-up pad space; KiCad's "top" is screen-up, which is +y here.
		const has = (k: string) => chamfer.includes(k)
		const pts: [number, number][] = []
		const corner = (cxn: number, cyn: number, on: boolean, from: [number, number], to: [number, number]) => (on ? pts.push(from, to) : pts.push([cxn, cyn]))
		corner(-hw, hh, has("top_left"), [-hw, hh - c], [-hw + c, hh])
		corner(hw, hh, has("top_right"), [hw - c, hh], [hw, hh - c])
		corner(hw, -hh, has("bottom_right"), [hw, -hh + c], [hw - c, -hh])
		corner(-hw, -hh, has("bottom_left"), [-hw + c, -hh], [-hw, -hh + c])
		return [{ t: "poly", rings: [turn(pts, x, y, rot)] }]
	}
	if (shape === "rect") return [rectPoly(x, y, w, h, rot, 0)]
	if (shape === "roundrect") return [rectPoly(x, y, w, h, rot, num(child(n, "roundrect_rratio"), 0, 0.25) * Math.min(w, h))]
	if (shape === "trapezoid") {
		const delta = child(n, "rect_delta")
		const dx = (num(delta, 0) * K) / 2, dy = (num(delta, 1) * K) / 2
		const hw = w / 2, hh = h / 2
		// KiCad's corners (screen y down), then y flipped.
		const pts: [number, number][] = [
			[-hw - dy, hh + dx],
			[-hw + dy, -hh - dx],
			[hw - dy, -hh + dx],
			[hw + dy, hh - dx],
		].map(([px, py]) => [px!, -py!])
		return [{ t: "poly", rings: [turn(pts, x, y, rot)] }]
	}
	if (shape === "custom") {
		const anchor = field(child(n, "options"), "anchor") ?? "circle"
		const out: Prim[] = [anchor === "rect" ? rectPoly(x, y, w, h, rot, 0) : { t: "circle", x, y, r: w / 2 }]
		const prims = child(n, "primitives")
		for (const p of nodes(prims)) {
			const g = graphic(p, { x, y, rot })
			if (!g) continue
			out.push(...g.prims)
		}
		return out
	}
	return [rectPoly(x, y, w, h, rot, 0)]
}

function turn(pts: [number, number][], cx: number, cy: number, rot: number): number[] {
	const a = (rot * Math.PI) / 180
	const c = Math.cos(a), s = Math.sin(a)
	return pts.flatMap(([px, py]) => [cx + px * c - py * s, cy + px * s + py * c])
}

const properties = new WeakMap<SNode, Record<string, string>>()
function footprintProperties(fp: SNode): Record<string, string> {
	const known = properties.get(fp)
	if (known) return known
	const out: Record<string, string> = {}
	properties.set(fp, out)
	for (const p of children(fp, "property")) {
		const [k, v] = atoms(p)
		if (k !== undefined) out[k] = v ?? ""
	}
	// KiCad 6/7: reference and value are fp_text items.
	for (const t of children(fp, "fp_text")) {
		const [kind, text] = atoms(t)
		if (kind === "reference") out.Reference ??= text ?? ""
		if (kind === "value") out.Value ??= text ?? ""
	}
	return out
}

const footprintName = (libId: string) => libId.slice(libId.indexOf(":") + 1)

// Written (tenting front back), or since KiCad 10 (tenting (front yes) (back no)).
export function viaTenting(setup: SNode | undefined): { front: boolean; back: boolean } {
	const t = child(setup, "tenting")
	if (!t) return { front: true, back: true } // vias are tented unless the board says otherwise
	const a = atoms(t)
	const on = (side: string) => a.includes(side) || atom(child(t, side)) === "yes"
	return { front: on("front"), back: on("back") }
}

function auxOrigin(setup: SNode | undefined): [number, number] {
	const o = child(setup, "aux_axis_origin")
	return o ? pt(num(o, 0), num(o, 1)) : [0, 0]
}

function sceneLayers(layers: BoardLayers, used: Set<string>, setup: SNode | undefined): PcbLayer[] {
	const depths = copperDepths(setup, layers.copper)
	const copperKeys = layers.copper.map(layerKey)
	const all = new Set([...copperKeys, ...used, "TOPSOLDER", "BOTTOMSOLDER", "TOPPASTE", "BOTTOMPASTE", "TOPOVERLAY", "BOTTOMOVERLAY"])
	const canonicalOf = new Map<string, string>([...layers.userName.keys(), ...layers.copper, ...Object.keys(FIXED_KEYS)].map(c => [layerKey(c), c]))
	const out: PcbLayer[] = []
	let userIndex = 0
	for (const key of all) {
		if (!key) continue
		const canonical = canonicalOf.get(key) ?? key
		const name = layers.userName.get(canonical) ?? canonical
		const fixed = FIXED_LAYERS[key]
		const s = copperKeys.indexOf(key)
		if (fixed) {
			out.push({ key, name: key === "MULTILAYER" ? "Multi-Layer" : name, color: fixed.color, group: fixed.group, side: fixed.side, stack: fixed.group === "copper" ? (s >= 0 ? s : copperKeys.length + out.length) : -1, z: depths.get(key) })
			continue
		}
		const mid = /^MID-LAYER(\d+)$/.exec(key)
		if (mid) {
			out.push({ key, name, color: MID_COLORS[(Number(mid[1]) - 1) % MID_COLORS.length]!, group: "copper", side: "inner", stack: s >= 0 ? s : copperKeys.length + out.length, z: depths.get(key) })
			continue
		}
		const other = OTHER_LAYERS[canonical]
		const color = other?.color ?? ["#ff00ff", "#800080", "#008000", "#808000", "#c88cff", "#e8b23b"][userIndex++ % 6]!
		out.push({ key, name, color, group: "mech", side: other?.side ?? "none", stack: -1 })
	}
	return out.sort((a, b) => a.stack - b.stack)
}

// Copper mid-plane depths below the board top, mils, from the board's stackup.
function copperDepths(setup: SNode | undefined, copper: string[]): Map<string, number> {
	const out = new Map<string, number>()
	let z = 0
	for (const l of children(child(setup, "stackup"), "layer")) {
		const name = atom(l) ?? ""
		const t = layerThickness(l) * K
		if (/\.Cu$/.test(name)) out.set(layerKey(name), z + t / 2)
		z += t
	}
	if (out.size === 0 && copper.length) {
		const total = 1.6 * K
		copper.forEach((c, k) => out.set(layerKey(c), copper.length === 1 ? 0 : (total * k) / (copper.length - 1)))
	}
	return out
}

// A stackup layer's thickness, mm: dielectrics may be split into sublayers (addsublayer), each with its own.
export function layerThickness(l: SNode): number {
	let total = 0
	for (const t of children(l, "thickness")) total += num(t)
	return total
}

// ---- the board outline ----

interface Edge {
	a: [number, number]
	b: [number, number]
	arc?: { cx: number; cy: number; r: number; ccw: boolean } // from a to b
	via?: [number, number][] // a curve's points between them
}

interface Loop {
	ring: number[]
	path: ContourSeg[]
}

// Edge.Cuts drawings joined end to end into closed outlines.
function edgeLoops(shapes: GraphicShape[]): Loop[] {
	const loops: Loop[] = []
	const open: Edge[] = []
	for (const s of shapes) {
		// (A curve is joined as one edge: its pieces can be shorter than the gap two edges may leave.)
		const pieces = s.curve ? s.prims.filter(p => p.t === "seg") : []
		if (pieces.length) {
			const last = pieces[pieces.length - 1]!
			open.push({ a: [pieces[0]!.x1, pieces[0]!.y1], b: [last.x2, last.y2], via: pieces.slice(1).map(p => [p.x1, p.y1]) })
			continue
		}
		for (const p of s.prims) {
			if (p.t === "seg") open.push({ a: [p.x1, p.y1], b: [p.x2, p.y2] })
			else if (p.t === "arc") {
				const sweep = p.a1 - p.a0
				if (sweep >= 359.999) {
					const ring = circleRing(p.x, p.y, p.r)
					loops.push({ ring, path: [{ x: p.x + p.r, y: p.y, arc: { cx: p.x, cy: p.y, r: p.r, ccw: true } }, { x: p.x - p.r, y: p.y, arc: { cx: p.x, cy: p.y, r: p.r, ccw: true } }] })
					continue
				}
				const at = (deg: number): [number, number] => [p.x + p.r * Math.cos((deg * Math.PI) / 180), p.y + p.r * Math.sin((deg * Math.PI) / 180)]
				open.push({ a: at(p.a0), b: at(p.a1), arc: { cx: p.x, cy: p.y, r: p.r, ccw: true } })
			} else if (p.t === "circle") {
				loops.push({ ring: circleRing(p.x, p.y, p.r), path: [{ x: p.x + p.r, y: p.y, arc: { cx: p.x, cy: p.y, r: p.r, ccw: true } }, { x: p.x - p.r, y: p.y, arc: { cx: p.x, cy: p.y, r: p.r, ccw: true } }] })
			} else if (p.t === "poly") {
				const ring = p.rings[0]!
				const path: ContourSeg[] = []
				for (let k = 0; k + 1 < ring.length; k += 2) path.push({ x: ring[k]!, y: ring[k + 1]! })
				loops.push({ ring, path })
			}
		}
	}
	// Filled rects and polygons on Edge.Cuts carry outline segments too: drop duplicates of loops already taken.
	const TOL = 1 // mil
	const near = (p: [number, number], q: [number, number]) => Math.abs(p[0] - q[0]) <= TOL && Math.abs(p[1] - q[1]) <= TOL
	const used = new Array<boolean>(open.length).fill(false)
	for (let start = 0; start < open.length; start++) {
		if (used[start]) continue
		used[start] = true
		const chain: Edge[] = [open[start]!]
		let end = open[start]!.b
		const first = open[start]!.a
		for (let guard = 0; guard < open.length && !near(end, first); guard++) {
			let found = -1
			for (let k = 0; k < open.length; k++) {
				if (used[k]) continue
				const e = open[k]!
				if (near(e.a, end)) {
					found = k
					chain.push(e)
					break
				}
				if (near(e.b, end)) {
					found = k
					chain.push({ a: e.b, b: e.a, arc: e.arc ? { ...e.arc, ccw: !e.arc.ccw } : undefined, via: e.via && [...e.via].reverse() })
					break
				}
			}
			if (found < 0) break
			used[found] = true
			end = chain[chain.length - 1]!.b
		}
		if (chain.length < 2 || !near(end, first)) continue
		const ring: number[] = []
		const path: ContourSeg[] = []
		for (const e of chain) {
			ring.push(...e.a)
			path.push({ x: e.a[0], y: e.a[1], arc: e.arc })
			for (const [x, y] of e.via ?? []) {
				ring.push(x, y)
				path.push({ x, y })
			}
			if (e.arc) {
				let sweep = ((Math.atan2(e.b[1] - e.arc.cy, e.b[0] - e.arc.cx) - Math.atan2(e.a[1] - e.arc.cy, e.a[0] - e.arc.cx)) * 180) / Math.PI
				if (e.arc.ccw && sweep < 0) sweep += 360
				if (!e.arc.ccw && sweep > 0) sweep -= 360
				ring.push(...arcPoints(e.arc.cx, e.arc.cy, e.a[0], e.a[1], sweep).slice(0, -2))
			}
		}
		loops.push({ ring, path })
	}
	return loops
}

function ringArea(ring: number[]): number {
	let a = 0
	const n = ring.length / 2
	for (let k = 0; k < n; k++) {
		const j = (k + 1) % n
		a += ring[2 * k]! * ring[2 * j + 1]! - ring[2 * j]! * ring[2 * k + 1]!
	}
	return a / 2
}

function unionBox(a: Box, b: Box): Box {
	return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]
}

// ---- board data for the inspectors, the compile and the BOM ----

export function kicadPcbData(root: SNode, scene: PcbScene): PcbData {
	const [ox, oy] = scene.origin
	const MM = 0.0254
	const fps = [...children(root, "footprint"), ...children(root, "module")]
	const components: PcbComponent[] = scene.components.map((c, i) => {
		const fp = fps[i]!
		const props = footprintProperties(fp)
		const skip = new Set(["Reference", "Value", "Footprint", "Datasheet", "Description", "ki_fp_filters", "ki_description", "ki_keywords"])
		return {
			designator: c.designator,
			logicalDesignator: c.logicalDesignator,
			x: (c.x - ox) * MM,
			y: (c.y - oy) * MM,
			rotation: c.rotation,
			layer: c.side === "bottom" ? "Bottom Layer" : "Top Layer",
			footprint: c.footprint,
			sourceUniqueId: c.sourceUniqueId,
			comment: c.comment,
			description: props.Description ?? "",
			kind: excludedFromBom(fp) ? 2 : 0,
			parameters: Object.entries(props)
				.filter(([k]) => !skip.has(k))
				.map(([name, value]) => ({ name, value })),
		}
	})
	const padNets: [string, string][] = []
	for (const o of scene.objects) {
		if (o.kind !== "pad" || o.component === null || !o.net) continue
		const c = scene.components[o.component]!
		padNets.push([`${c.sourceUniqueId}|${o.pad?.name ?? ""}`, o.net])
	}
	return { components, padNets, nets: [], layers: [], stackup: kicadStackup(root) }
}

function excludedFromBom(fp: SNode): boolean {
	const attr = child(fp, "attr")
	return atoms(attr).includes("exclude_from_bom") || atoms(attr).includes("virtual") || flag(fp, "exclude_from_bom")
}

const STACKUP_KIND: Record<string, StackupLayer["kind"]> = {
	"Top Silk Screen": "overlay",
	"Bottom Silk Screen": "overlay",
	"Top Solder Paste": "paste",
	"Bottom Solder Paste": "paste",
	"Top Solder Mask": "mask",
	"Bottom Solder Mask": "mask",
	core: "core",
	prepreg: "prepreg",
}

export function kicadStackup(root: SNode): StackupLayer[] {
	const out: StackupLayer[] = []
	const stack = child(child(root, "setup"), "stackup")
	const userName = boardLayers(root).userName
	for (const l of children(stack, "layer")) {
		const name = atom(l) ?? ""
		const type = field(l, "type") ?? ""
		const t = layerThickness(l) * K
		if (/\.Cu$/.test(name)) {
			out.push({ name: userName.get(name) ?? name, kind: "signal", key: layerKey(name), thickness: t, material: "Copper", dk: null, weight: Math.round((t / 1.378) * 4) / 4 })
			continue
		}
		const kind = STACKUP_KIND[type] ?? (/dielectric/i.test(name) ? "core" : undefined)
		if (!kind) continue
		const dk = Number.parseFloat(field(l, "epsilon_r") ?? "")
		out.push({ name: userName.get(name) ?? name, kind, key: null, thickness: kind === "overlay" || kind === "paste" ? 0 : t, material: field(l, "material") ?? "", dk: Number.isFinite(dk) ? dk : null, weight: null })
	}
	return out
}
