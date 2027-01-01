// Solder joints, as triangle meshes in the 3D view's world (mm, z = 0 at the board's top surface):
// solder over the whole of every pad a part is soldered to, rising up the pin or termination. A
// through-hole part's pins and an SMD part's terminations (end caps, gull-wing feet, no-lead
// terminals, the metal lining of a crystal's corner notches) are found in the part's own model: whatever of
// it passes through the hole, or the metal of it that is down at the pad.
// Every soldered pad also gets a flat layer of solder over its bare copper, so it has solder's colour
// where no joint can be shaped (no model, a slot, a ball grid, a model that does not reach the board).
// The pins are found in the parts' own models, not named: a through-hole pin is whatever of the part
// passes through the plated hole; metal is told from plastic by metal.ts.
// Pure apart from three.js maths: no DOM.
import earcut from "earcut"
import * as THREE from "three"
import type { PcbObject, PcbScene } from "../../pcb/scene"
import type { Board3d, Board3dBody } from "../board3d"
import { copperFace, SCALE, wettedCopper, withoutHoles } from "../board-geometry"
import { bodyMatrix } from "../components"
import { MM, type BoardFrame } from "../frame"
import { finishes, partKind, type PartColor } from "../metal"
import type { StepMesh } from "../step-mesh"

export interface SolderMesh {
	component: number
	positions: Float32Array
	index: Uint32Array
	normals: Float32Array
}

class Builder {
	positions: number[] = []
	index: number[] = []
	normals: number[] = [] // (0, 0, 0: from the triangles round it)
	vertex(x: number, y: number, z: number, nx = 0, ny = 0, nz = 0) {
		this.positions.push(x, y, z)
		this.normals.push(nx, ny, nz)
		return this.positions.length / 3 - 1
	}
	quad(a: number, b: number, c: number, d: number) {
		this.index.push(a, b, c, a, c, d)
	}
	add(mesh: { positions: number[]; index: number[] }) {
		const first = this.positions.length / 3
		for (const v of mesh.positions) (this.positions.push(v), this.normals.push(0))
		for (const i of mesh.index) this.index.push(first + i)
	}
}

// Every joint keeps its shape as something to be asked at any place, so its mesh can be made again, as fine as it is seen:
// level: how fine at a place on the board (0: as from afar, each one more halves the triangles).
export type LevelAt = (x: number, y: number) => number
type Shape = (m: Builder, level: LevelAt) => void
export const shapes = new Map<number, Shape[]>()
const CELL0 = 0.032 // mm, the triangles' size at level 0
export function meshOf(component: number, level: LevelAt): SolderMesh | null {
	const m = new Builder()
	for (const shape of shapes.get(component) ?? []) shape(m, level)
	return m.index.length ? finished(component, m) : null
}
function finished(component: number, m: Builder): SolderMesh {
	const p = new Float32Array(m.positions),
		index = new Uint32Array(m.index),
		n = new Float32Array(p.length),
		own = m.normals
	for (let t = 0; t < index.length; t += 3) {
		const a = index[t]! * 3,
			b = index[t + 1]! * 3,
			c = index[t + 2]! * 3
		if (own[a + 2] && own[b + 2] && own[c + 2]) continue
		const ux = p[c]! - p[b]!,
			uy = p[c + 1]! - p[b + 1]!,
			uz = p[c + 2]! - p[b + 2]!,
			vx = p[a]! - p[b]!,
			vy = p[a + 1]! - p[b + 1]!,
			vz = p[a + 2]! - p[b + 2]!
		const x = uy * vz - uz * vy,
			y = uz * vx - ux * vz,
			z = ux * vy - uy * vx
		for (const k of [a, b, c]) ((n[k]! += x), (n[k + 1]! += y), (n[k + 2]! += z))
	}
	for (let k = 0; k < n.length; k += 3) {
		if (own[k + 2]) {
			n[k] = own[k]!
			n[k + 1] = own[k + 1]!
			n[k + 2] = own[k + 2]!
			continue
		}
		const l = Math.hypot(n[k]!, n[k + 1]!, n[k + 2]!) || 1
		;((n[k]! /= l), (n[k + 1]! /= l), (n[k + 2]! /= l))
	}
	return { component, positions: p, index, normals: n }
}
// Chance that is the same at the same place whatever the level: smooth between points of a grid, and the sum of it ever finer and fainter
const chance = (i: number, j: number) => {
	let h = Math.imul(i, 374761393) + Math.imul(j, 668265263)
	h = Math.imul(h ^ (h >>> 13), 1274126177)
	return ((h ^ (h >>> 16)) >>> 0) / 4294967295
}
function rough(x: number, y: number): number {
	const i = Math.floor(x),
		j = Math.floor(y),
		u = x - i,
		v = y - j,
		a = u * u * u * (u * (u * 6 - 15) + 10),
		b = v * v * v * (v * (v * 6 - 15) + 10)
	const p = chance(i, j),
		q = chance(i + 1, j),
		r = chance(i, j + 1),
		s = chance(i + 1, j + 1)
	return (p + (q - p) * a + (r - p) * b + (p - q - r + s) * a * b) * 2 - 1
}
function fractal(x: number, y: number, size: number, least: number, gain: number): number {
	// -1..1; size: of its largest waves, least: of its smallest
	let sum = 0,
		k = 1
	for (let l = size, n = 0; l >= least; l /= 2.07, n++, k *= gain) sum += k * rough(x / l + n * 17.3, y / l - n * 9.1)
	return sum
}

export function buildSolder(
	scene: PcbScene,
	board: Board3d,
	models: Map<string, StepMesh | null>,
	frame: BoardFrame,
	[share, of]: [number, number] = [0, 1],
): SolderMesh[] {
	const copper = board.stack.filter(l => l.kind === "copper")
	if (!copper.length) return []
	// The pads' copper faces: the top copper's upper face, the bottom copper's lower face.
	const topZ = -copper[0]!.top * MM
	const bottomZ = -copper[copper.length - 1]!.bottom * MM
	const thickness = frame.thickness
	const toWorld = (x: number, y: number): [number, number] => [(x - frame.cx) * MM, (y - frame.cy) * MM]

	const padsOf = new Map<number, PcbObject[]>()
	for (const o of scene.objects) if (o.kind === "pad" && o.component !== null) padsOf.set(o.component, [...(padsOf.get(o.component) ?? []), o])
	const bodiesOf = new Map<number, Board3dBody[]>()
	for (const b of board.bodies) if (b.component !== null && b.model) bodiesOf.set(b.component, [...(bodiesOf.get(b.component) ?? []), b])

	const pasted = pasteOver(scene)
	const out: SolderMesh[] = []
	let turn = 0 // (the parts dealt out between several workers)
	for (const [component, pads] of padsOf) {
		if (turn++ % of !== share) continue
		const side = scene.components[component]?.side ?? "top"
		const plated = pads.filter(p => !p.pad?.smd && p.pad?.plated)
		const through = plated.filter(p => p.holes[0]?.t === "circle" || p.holes[0]?.t === "seg")
		const smd = pads.filter(p => p.pad?.smd && p.layer === (side === "top" ? "TOP" : "BOTTOM"))
		// A ball grid's balls are its solder.
		const ballGrid = smd.length >= 9 && smd.every(p => p.pad?.shape === "Round")
		const soldered = ballGrid ? [] : smd
		const part = worldPart(bodiesOf.get(component) ?? [], models, frame, scene.components[component]?.designator ?? "")
		const own: Shape[] = []
		// Each pad's copper that solder wets (the pad and the bare copper round it), on each side.
		const known = { top: new Map<PcbObject, Paths>(), bottom: new Map<PcbObject, Paths>() }
		const wets = (pad: PcbObject, s: "top" | "bottom") => {
			let copper = known[s].get(pad)
			if (!copper) known[s].set(pad, (copper = wettedCopper(scene, board, pad, s)))
			return copper
		}
		const joined = new Set<PcbObject>() // the pads the part's own model reaches
		const pins = through.length ? pinTriangles(part, side, thickness) : []
		for (const pad of through) if (throughHoleFillets(own, pad, wets, part.points, pins, toWorld, side, topZ, bottomZ, thickness)) joined.add(pad)
		const base = side === "top" ? topZ : bottomZ,
			dir = side === "top" ? 1 : -1
		if (soldered.length && part.index.length) {
			const near = trianglesNear(part, base, dir, soldered, toWorld, /^(chip|coil)$/.test(partKind(scene.components[component]?.designator ?? "")))
			for (const pad of soldered) if (smdJoint(own, pad, wets(pad, side), near, toWorld)) joined.add(pad)
		}
		const all = pads.filter(p => joined.has(p) || isSoldered(p, pads, pasted))
		for (const s of ["top", "bottom"] as const) {
			const face = copperFace(
				scene,
				board,
				all.filter(p => !p.pad?.smd || p.layer === (s === "top" ? "TOP" : "BOTTOM")).flatMap(p => wets(p, s)),
				s,
				FILM,
			)
			if (face) own.push(m => m.add(face))
		}
		if (!own.length) continue
		shapes.set(component, own)
		const mesh = meshOf(component, () => -0.65) /* (from afar; what is looked at closely is made anew) */
		if (mesh) out.push(mesh)
	}
	return out
}

const FILM = 0.015 // mm over the copper: the flat layer, just under the joints' thinnest
const VIA_HOLE = 20 // mils: a smaller hole in a surface-mount pad is a thermal via, not a pin's

// Whether a part's pad is soldered, going by the board alone (its model does not reach the pad, or there
// is none): a surface-mount pad with solder paste on it, a plated hole for a pin. Not where all the
// part's pads are one and the same (a fiducial, a test point, a mounting hole).
function isSoldered(pad: PcbObject, pads: PcbObject[], pasted: (pad: PcbObject) => boolean): boolean {
	const name = pad.pad?.name
	if (pads.every(p => p.pad?.name === name)) return false
	if (pad.pad?.smd) return pasted(pad)
	return !!pad.pad?.plated && !(pad.pad.holeSize < VIA_HOLE && pads.some(p => p.pad?.smd && p.pad.name === name))
}

// Whether a surface-mount pad has solder paste: an opening of its own, or one drawn over it on the paste
// layer (a big pad under a chip is often pasted in pieces).
function pasteOver(scene: PcbScene): (pad: PcbObject) => boolean {
	const drawn = scene.objects.filter(o => o.layer === "TOPPASTE" || o.layer === "BOTTOMPASTE")
	return pad => {
		if (pad.layer !== "TOP" && pad.layer !== "BOTTOM") return false
		const own = pad.paste?.[pad.layer === "TOP" ? "top" : "bottom"]
		if (own !== null && own !== undefined) return true
		const [x0, y0, x1, y1] = pad.bbox
		return drawn.some(o => {
			const x = (o.bbox[0] + o.bbox[2]) / 2,
				y = (o.bbox[1] + o.bbox[3]) / 2
			return o.layer === `${pad.layer}PASTE` && x > x0 && x < x1 && y > y0 && y < y1
		})
	}
}

// A part's models placed on the board: every vertex (mm, flat x,y,z), the triangles over them, and each
// triangle's colour (numbered over the whole part, with whether it is a metal's).
interface Part {
	points: number[]
	index: number[]
	color: number[]
	metal: boolean[] // by colour
}

function worldPart(bodies: Board3dBody[], models: Map<string, StepMesh | null>, frame: BoardFrame, designator: string): Part {
	const part: Part = { points: [], index: [], color: [], metal: [] }
	const v = new THREE.Vector3()
	for (const b of bodies) {
		const mesh = b.model ? models.get(b.model) : null
		if (!mesh) continue
		const first = part.points.length / 3
		const matrix = bodyMatrix(b, frame)
		const p = mesh.positions
		for (let i = 0; i + 2 < p.length; i += 3) {
			v.set(p[i]!, p[i + 1]!, p[i + 2]!).applyMatrix4(matrix)
			part.points.push(v.x, v.y, v.z)
		}
		for (const k of mesh.index) part.index.push(first + k)
		const { of, metal } = colorsOf(mesh, designator)
		const offset = part.metal.length
		for (const c of of) part.color.push(offset + c)
		for (const m of metal) part.metal.push(m)
	}
	return part
}

// A model's colours: which each triangle has, and which are metal; worked out once per model and kind of part.
const modelColors = new WeakMap<StepMesh, Map<string, { of: Uint16Array; metal: boolean[] }>>()
function colorsOf(mesh: StepMesh, designator: string) {
	const kind = partKind(designator)
	let byKind = modelColors.get(mesh)
	if (!byKind) modelColors.set(mesh, (byKind = new Map()))
	const known = byKind.get(kind)
	if (known) return known
	const { positions: p, index, colors } = mesh
	const of = new Uint16Array(index.length / 3)
	const numbers = new Map<number, number>()
	const list: (PartColor & { share: number })[] = []
	const lo = [Infinity, Infinity, Infinity],
		hi = [-Infinity, -Infinity, -Infinity]
	let whole = 0
	for (let i = 0; i < p.length; i++) ((lo[i % 3] = Math.min(lo[i % 3]!, p[i]!)), (hi[i % 3] = Math.max(hi[i % 3]!, p[i]!)))
	for (let t = 0; t < of.length; t++) {
		const [a, b, c] = [index[t * 3]!, index[t * 3 + 1]!, index[t * 3 + 2]!]
		const [r = 0, g = 0, bl = 0, alpha = 0] = colors ? colors.subarray(a * 4, a * 4 + 4) : []
		const key = alpha ? (r << 16) | (g << 8) | bl : -1
		let n = numbers.get(key)
		if (n === undefined) {
			numbers.set(key, (n = list.length))
			// (the file's colours are linear, see stepGeometry)
			list.push({ rgb: alpha ? [r / 255, g / 255, bl / 255] : [0, 0, 0], share: 0 })
		}
		of[t] = n
		const ux = p[b * 3]! - p[a * 3]!,
			uy = p[b * 3 + 1]! - p[a * 3 + 1]!,
			uz = p[b * 3 + 2]! - p[a * 3 + 2]!
		const vx = p[c * 3]! - p[a * 3]!,
			vy = p[c * 3 + 1]! - p[a * 3 + 1]!,
			vz = p[c * 3 + 2]! - p[a * 3 + 2]!
		const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
		list[n]!.share += area
		whole += area
	}
	for (const c of list) c.share /= whole || 1
	const found = { of, metal: finishes(list, kind, Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!)).map(f => f === "metal") }
	byKind.set(kind, found)
	return found
}

type Paths = ReturnType<typeof wettedCopper>

// Copper outlines in a frame on the board (mm).
const ringsOf = (paths: Paths, local: Local, toWorld: (x: number, y: number) => [number, number]) =>
	paths
		.map(ring =>
			pairs(
				toLocal(
					local,
					ring.flatMap(q => toWorld(q.X / SCALE, q.Y / SCALE)),
				),
			),
		)
		.filter(r => r.length > 2)

// A through-hole pin's joints: on the far side from the part (where it is soldered), solder over the
// whole pad rising up the pin's protruding end (closed over a pin that is flush); on the part's side, a
// thinner joint where the solder wicked through. Each fits the pin as it is where the joint meets it
// (square, flat, round, off the hole's middle), closed right across, so no gap is left round the pin.
const WICKED = 0.18 // mm: the joint on the part's side

function throughHoleFillets(
	own: Shape[],
	pad: PcbObject,
	wets: (pad: PcbObject, side: "top" | "bottom") => Paths,
	points: number[],
	pins: number[][],
	toWorld: (x: number, y: number) => [number, number],
	side: "top" | "bottom",
	topZ: number,
	bottomZ: number,
	thickness: number,
): boolean {
	// The hole's middle line (a round hole: a point) and radius.
	const hole = pad.holes[0]!
	if (hole.t !== "circle" && hole.t !== "seg") return false
	const [ax, ay] = hole.t === "circle" ? toWorld(hole.x, hole.y) : toWorld(hole.x1, hole.y1)
	const [bx, by] = hole.t === "circle" ? [ax, ay] : toWorld(hole.x2, hole.y2)
	const holeR = (hole.t === "circle" ? hole.r : hole.w / 2) * MM
	const long = (bx - ax) ** 2 + (by - ay) ** 2
	const inHole = (x: number, y: number) => {
		const t = long ? Math.min(Math.max(((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / long, 0), 1) : 0
		return Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay)) <= holeR * 1.02
	}
	// The pin: the part's geometry inside the hole, below the part's side of the board.
	const local = { ox: (ax + bx) / 2, oy: (ay + by) / 2, ax: 1, ay: 0 }
	const found: number[] = []
	let tip = side === "top" ? Infinity : -Infinity
	for (let i = 0; i < points.length; i += 3) {
		const x = points[i]!,
			y = points[i + 1]!,
			z = points[i + 2]!
		if (side === "top" ? z > -0.05 : z < -thickness + 0.05) continue
		if (!inHole(x, y)) continue
		found.push(x, y)
		tip = side === "top" ? Math.min(tip, z) : Math.max(tip, z)
	}
	const whole = hull(toLocal(local, found))
	if (!whole.some(p => Math.hypot(p[0] - whole[0]![0], p[1] - whole[0]![1]) > 0.05)) return false
	const copper = { top: ringsOf(wets(pad, "top"), local, toWorld), bottom: ringsOf(wets(pad, "bottom"), local, toWorld) }
	if (!copper.top.length && !copper.bottom.length) return false
	// The pin cut across at the first of the heights where it can be; else its outline as a whole.
	const pinAt = (...heights: number[]) => {
		for (const z of heights) {
			const cut = hull(toLocal(local, section(pins, z, inHole)))
			if (cut.length >= 3 && ringArea(cut) > 0.005) return cut
		}
		return whole.length >= 3 && ringArea(whole) > 0.005 ? whole : null
	}
	const fit = (pin: [number, number][] | null, height: number, z: number, dir: number) => {
		const rings = copper[dir > 0 ? "top" : "bottom"]
		if (!rings.length) return
		const term: Termination = pin ? { t: "poly", ring: pin } : { t: "circle", r: 0.05 }
		const centre: [number, number] = pin ? [pin.reduce((a, p) => a + p[0], 0) / pin.length, pin.reduce((a, p) => a + p[1], 0) / pin.length] : [0, 0]
		own.push((m, level) => joint(m, local, rings, term, centre, height, z, dir, 2 ** Math.min(Math.max(level(local.ox, local.oy), 0), 3)))
	}
	const far = side === "top" ? { z: bottomZ, dir: -1 } : { z: topZ, dir: 1 }
	const protrusion = (tip - far.z) * far.dir
	const height = protrusion <= 0.1 ? 0.15 : Math.min(Math.max(protrusion * 0.7, Math.min(0.2, protrusion)), 1.2)
	fit(pinAt(...(protrusion <= 0.1 ? [] : [far.z + far.dir * height * 0.98, far.z]), tip - far.dir * 0.05), height, far.z, far.dir)
	const near = side === "top" ? { z: topZ, dir: 1 } : { z: bottomZ, dir: -1 }
	fit(pinAt(near.z + near.dir * WICKED, near.z - near.dir * 0.05, near.z - near.dir * 0.3), WICKED, near.z, near.dir)
	return true
}

// The part's triangles that reach into the board or past it, from just above the part's side: the pins'
// (each as its three corners, x, y, z).
function pinTriangles(part: Part, side: "top" | "bottom", thickness: number): number[][] {
	const out: number[][] = []
	const { points, index } = part
	for (let t = 0; t + 2 < index.length; t += 3) {
		const tri: number[] = []
		for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) tri.push(points[index[t + k]! * 3 + c]!)
		if (side === "top" ? Math.min(tri[2]!, tri[5]!, tri[8]!) < WICKED + 0.1 : Math.max(tri[2]!, tri[5]!, tri[8]!) > -thickness - WICKED - 0.1) out.push(tri)
	}
	return out
}

// Where triangles cross the height z inside a hole (flat x, y).
function section(tris: number[][], z: number, inHole: (x: number, y: number) => boolean): number[] {
	const out: number[] = []
	for (const t of tris) {
		for (let k = 0; k < 3; k++) {
			const p = k * 3,
				q = ((k + 1) % 3) * 3
			const dp = t[p + 2]! - z,
				dq = t[q + 2]! - z
			if (dp > 0 === dq > 0) continue
			const u = dp / (dp - dq)
			const x = t[p]! + (t[q]! - t[p]!) * u,
				y = t[p + 1]! + (t[q + 1]! - t[p + 1]!) * u
			if (inHole(x, y)) out.push(x, y)
		}
	}
	return out
}

function ringArea(ring: [number, number][]): number {
	return ring.reduce((a, p, i) => a + p[0] * ring[(i + 1) % ring.length]![1] - ring[(i + 1) % ring.length]![0] * p[1], 0) / 2
}

// --- surface-mount joints ----------------------------------------------------------------------
//
// The solder over a pad is a height over a fine grid of it. First, where the part can be wetted there: the
// undersides of its metal that are down at the pad (one, several, of any shape) and its metal walls that
// start there (a lead's sides, an end cap, the lined notch in a crystal's corner), each wall with how high
// its metal goes. Plastic, however close it is to the board, does not count. Then from each place the
// nearest of those: the solder is as high there as it climbs that wall, and falls in a hollow curve to a
// thin layer at the pad's edge. It runs on under and into the metal, so none is left with a gap to it.

const REACH = 0.3 // mm over the copper: metal higher than this is not down at the pad
const TOUCH = 0.04 // mm over the lowest of the metal: still resting on the solder
const START = 0.15 // mm over that: a wall that starts lower is wetted
const NO_WALL = 0.1 // mm: how high the solder stands at a contact with no wall to climb
const CELL = 0.05 // mm, the grid's
const OVERHANG = 0.1 // mm past the copper's edge that metal still counts

// How high solder climbs a metal wall so high (mm): nearly all of a lead's, part of an end cap's.
const climb = (wall: number, ends: boolean) =>
	wall <= 0.3 ? 0.92 * wall : ends && wall <= 1.45 ? 0.95 * wall : Math.min(Math.max(0.276, (ends ? 0.6 : 0.4) * wall), ends ? 1.4 : 1)

// The part's triangles by place (a coarse grid over the board): each its corners (x, y, height over the
// copper) and colour.
interface Near {
	tris: Float64Array // 9 a triangle
	color: number[]
	metal: boolean[]
	body(t: number): boolean // a wall that runs over pads of different pins, so no pin's
	at(x0: number, y0: number, x1: number, y1: number): Set<number>
	base: number
	dir: number
	middle: [number, number]
	ends: boolean // a chip's: whole end caps, not leads
}

function trianglesNear(part: Part, base: number, dir: number, pads: PcbObject[], toWorld: (x: number, y: number) => [number, number], ends: boolean): Near {
	const { points, index } = part
	const kept: number[] = [],
		color: number[] = []
	let x0 = Infinity,
		y0 = Infinity,
		x1 = -Infinity,
		y1 = -Infinity
	for (let t = 0; t + 2 < index.length; t += 3) {
		const z = (k: number) => (points[index[t + k]! * 3 + 2]! - base) * dir
		if (Math.min(z(0), z(1), z(2)) > REACH || Math.max(z(0), z(1), z(2)) < -0.1) continue // (a wall not starting this low is not wetted)
		for (let k = 0; k < 3; k++) {
			const i = index[t + k]! * 3,
				x = points[i]!,
				y = points[i + 1]!
			kept.push(x, y, z(k))
			;((x0 = Math.min(x0, x)), (y0 = Math.min(y0, y)), (x1 = Math.max(x1, x)), (y1 = Math.max(y1, y)))
		}
		color.push(part.color[t / 3]!)
	}
	const tris = new Float64Array(kept)
	const N = 32,
		w = (x1 - x0) / N || 1,
		h = (y1 - y0) / N || 1
	const buckets: number[][] = Array.from({ length: N * N }, () => [])
	const span = (a: number, b: number, from: number, step: number): [number, number] => [
		Math.min(N - 1, Math.max(0, Math.floor((a - from) / step))),
		Math.min(N - 1, Math.floor((b - from) / step)),
	]
	const each = (bx0: number, by0: number, bx1: number, by1: number, f: (bucket: number[]) => void) => {
		const [i0, i1] = span(bx0, bx1, x0, w),
			[j0, j1] = span(by0, by1, y0, h)
		for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) f(buckets[i * N + j]!)
	}
	for (let t = 0; t < color.length; t++) {
		const [ax, ay, , bx, by, , cx, cy] = tris.subarray(t * 9, t * 9 + 9) as unknown as number[]
		each(Math.min(ax!, bx!, cx!), Math.min(ay!, by!, cy!), Math.max(ax!, bx!, cx!), Math.max(ay!, by!, cy!), b => b.push(t))
	}
	const boxes = pads.map(p => {
		const [ax, ay] = toWorld(p.bbox[0], p.bbox[1]),
			[bx, by] = toWorld(p.bbox[2], p.bbox[3])
		return { p, box: [ax, ay, bx, by] as const }
	})
	const asked = new Map<number, boolean>()
	const runsOver = (t: number) => {
		const c = tris.subarray(t * 9, t * 9 + 9)
		// (its longest side seen from above: a wall is hardly wider than that)
		let long = 0,
			line: [number, number, number, number] = [0, 0, 0, 0]
		for (const [a, b] of [
			[0, 3],
			[3, 6],
			[6, 0],
		] as const) {
			const d = Math.hypot(c[b]! - c[a]!, c[b + 1]! - c[a + 1]!)
			if (d > long) ((long = d), (line = [c[a]!, c[a + 1]!, c[b]!, c[b + 1]!]))
		}
		if (long < 0.3) return false
		const over = boxes.filter(b => crosses(line, b.box)).map(b => b.p)
		return over.some(p => p.pad?.name !== over[0]!.pad?.name && (p.net === null || p.net !== over[0]!.net))
	}
	const body = (t: number) => {
		let is = asked.get(t)
		if (is === undefined) asked.set(t, (is = runsOver(t)))
		return is
	}
	return {
		tris,
		color,
		metal: part.metal,
		body,
		base,
		dir,
		ends,
		middle: boxes.reduce((m, { box }) => [m[0] + (box[0] + box[2]) / 2 / boxes.length, m[1] + (box[1] + box[3]) / 2 / boxes.length] as [number, number], [
			0, 0,
		] as [number, number]),
		at(...box) {
			const out = new Set<number>()
			each(...box, b => {
				for (const t of b) out.add(t)
			})
			return out
		},
	}
}

// Whether a line goes over a box.
function crosses([ax, ay, bx, by]: [number, number, number, number], box: readonly [number, number, number, number]): boolean {
	let from = 0,
		to = 1
	for (const [a, d, lo, hi] of [
		[ax, bx - ax, box[0], box[2]],
		[ay, by - ay, box[1], box[3]],
	] as const) {
		if (Math.abs(d) < 1e-9) {
			if (a < lo || a > hi) return false
			continue
		}
		const u = (lo - a) / d,
			v = (hi - a) / d
		from = Math.max(from, Math.min(u, v))
		to = Math.min(to, Math.max(u, v))
	}
	return from < to
}

// An SMD pad's joint; false: none of the part is down at the pad.
function smdJoint(own: Shape[], pad: PcbObject, copper: Paths, near: Near, toWorld: (x: number, y: number) => [number, number]): boolean {
	const a = ((pad.pad?.rotation ?? 0) * Math.PI) / 180
	const [px, py] = toWorld(pad.at[0], pad.at[1])
	const local: Local = { ox: px, oy: py, ax: Math.cos(a), ay: Math.sin(a) }
	const edges = ringsOf(copper, local, toWorld)
	if (!edges.length) return false
	const all = edges.flat()
	const x0 = Math.min(...all.map(p => p[0])),
		x1 = Math.max(...all.map(p => p[0]))
	const y0 = Math.min(...all.map(p => p[1])),
		y1 = Math.max(...all.map(p => p[1]))
	const cell = Math.min(Math.max(Math.max(x1 - x0, y1 - y0) / 38, 0.018), CELL)
	const nx = Math.min(Math.max(Math.ceil((x1 - x0) / cell), 10), 64),
		ny = Math.min(Math.max(Math.ceil((y1 - y0) / cell), 10), 64)
	const g: Grid = { x0, y0, dx: (x1 - x0) / nx, dy: (y1 - y0) / ny, nx, ny }
	if (near.ends) g.middle = toLocal(local, near.middle) as [number, number]
	const wet = wetted(g, near, local, edges, [x0, y0, x1, y1])
	if (!wet) return false
	const high = settled(g, wet, edges, local)
	const hidden = g.hidden,
		close = g.close!,
		rings = ringsOf(withoutHoles(copper), local, toWorld),
		{ base, dir } = near
	own.push((m, level) => {
		for (const ring of rings)
			solderSurface(m, local, ring, edges, { x0, y0, dx: g.dx, dy: g.dy, nx, ny, hidden, close, power: g.power }, high, base, dir, level)
	})
	return true
}

interface Grid {
	x0: number
	y0: number
	dx: number
	dy: number
	nx: number
	ny: number // cells; one more place each way
	middle?: readonly [number, number] // a chip's, between its pads: towards it no solder gathers beside an end cap
	under?: Float64Array // how high the part's metal begins over each place
	covered?: Uint8Array // the places right under any of the part
	power?: number // what is read of it to the power of this is its height (else HOLLOW)
	close?: Float32Array // 1 where the solder meets the metal, and inside that
	hidden?: Uint8Array // the places inside the part's metal: solder between four of them is never seen
}

// How high the solder stands where the part is wetted, by place on the grid; 0: not wetted there.
// null: nowhere.
function wetted(g: Grid, near: Near, local: Local, edges: [number, number][][], [x0, y0, x1, y1]: [number, number, number, number]): Float64Array | null {
	const row = g.nx + 1,
		places = row * (g.ny + 1)
	const corners = [
		[x0, y0],
		[x1, y0],
		[x1, y1],
		[x0, y1],
	].map(([x, y]) => fromLocal(local, x!, y!))
	const found = near.at(
		Math.min(...corners.map(c => c[0])),
		Math.min(...corners.map(c => c[1])),
		Math.max(...corners.map(c => c[0])),
		Math.max(...corners.map(c => c[1])),
	)
	const local3 = (t: number) => {
		const c = near.tris.subarray(t * 9, t * 9 + 9)
		const [ax, ay, bx, by, cx, cy] = toLocal(local, [c[0]!, c[1]!, c[3]!, c[4]!, c[6]!, c[7]!]) as [number, number, number, number, number, number]
		return { ax, ay, az: c[2]!, bx, by, bz: c[5]!, cx, cy, cz: c[8]! }
	}
	// The undersides: at each place, the lowest metal and the lowest of anything.
	const low = [new Float64Array(places).fill(Infinity), new Float64Array(places).fill(Infinity)] as const // [anything, metal]
	const heights: number[][] = [] // of all metal down here, by place
	const lowest = new Int32Array(places).fill(-1) // that metal's colour
	for (const t of found) {
		const { ax, ay, az, bx, by, bz, cx, cy, cz } = local3(t)
		const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
		if (Math.abs(det) < 1e-9) continue
		const i0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - x0) / g.dx)),
			i1 = Math.min(g.nx, Math.floor((Math.max(ax, bx, cx) - x0) / g.dx))
		const j0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - y0) / g.dy)),
			j1 = Math.min(g.ny, Math.floor((Math.max(ay, by, cy) - y0) / g.dy))
		const metal = near.metal[near.color[t]!]
		for (let j = j0; j <= j1; j++)
			for (let i = i0; i <= i1; i++) {
				const x = x0 + i * g.dx,
					y = y0 + j * g.dy
				const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / det,
					l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / det,
					l3 = 1 - l1 - l2
				if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue
				const z = l1 * az + l2 * bz + l3 * cz,
					k = j * row + i
				if (z < -0.1 || z > REACH) continue
				if (z < low[0][k]!) low[0][k] = z
				if (metal) (heights[k] ??= []).push(z)
				if (metal && z < low[1][k]!) ((low[1][k] = z), (lowest[k] = near.color[t]!))
			}
	}
	// The walls: at each place, the pieces of wall there, each from how low to how high and of what colour.
	const pieces = new Map<number, [from: number, to: number, color: number][]>()
	const here = new Map<number, [number, number, number]>()
	const step = Math.min(g.dx, g.dy) * 0.7
	for (const t of found) {
		const c = local3(t)
		const ux = c.bx - c.ax,
			uy = c.by - c.ay,
			uz = c.bz - c.az,
			vx = c.cx - c.ax,
			vy = c.cy - c.ay,
			vz = c.cz - c.az
		const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx] as const
		if (Math.abs(n[2]) > 0.5 * Math.hypot(...n) || near.body(t)) continue
		// (along the longest side seen from above, how far up the triangle goes at each step)
		const sides = [
			[c.ax, c.ay, c.az, c.bx, c.by, c.bz],
			[c.bx, c.by, c.bz, c.cx, c.cy, c.cz],
			[c.cx, c.cy, c.cz, c.ax, c.ay, c.az],
		] as [number, number, number, number, number, number][]
		for (const [px, py, pz, qx, qy, qz] of sides) {
			const steps = Math.max(1, Math.min(Math.ceil(Math.hypot(qx - px, qy - py) / step), 400))
			for (let s = 0; s <= steps; s++) {
				const u = s / steps
				const i = Math.round((px + (qx - px) * u - x0) / g.dx),
					j = Math.round((py + (qy - py) * u - y0) / g.dy)
				if (i < 0 || j < 0 || i > g.nx || j > g.ny) continue
				const z = pz + (qz - pz) * u,
					k = j * row + i
				const one = here.get(k)
				if (!one) here.set(k, [z, z, near.color[t]!])
				else ((one[0] = Math.min(one[0], z)), (one[1] = Math.max(one[1], z)))
			}
		}
		for (const [k, one] of here) {
			const list = pieces.get(k)
			if (list) list.push(one)
			else pieces.set(k, [one])
		}
		here.clear()
	}
	// Each place's wall: from the lowest piece up, as far as the same metal goes on without a break (the can
	// over a capacitor's pin is not that pin).
	const wallsOf = (metal: boolean) => {
		const from = new Float64Array(places).fill(Infinity),
			to = new Float64Array(places).fill(-Infinity)
		for (const [k, list] of pieces) {
			const mine = metal ? list.filter(p => near.metal[p[2]]) : list
			if (!mine.length) continue
			mine.sort((a, b) => a[0] - b[0])
			const [first] = mine
			// (one that stands on another metal, a lens on its contact, is not what is soldered: that is)
			if (metal && lowest[k]! >= 0 && lowest[k] !== first![2] && low[1][k]! < first![0] - 0.02) continue
			from[k] = first![0]
			to[k] = first![1]
			for (const p of mine) if (p[2] === first![2] && p[0] <= to[k]! + 0.02) to[k] = Math.max(to[k]!, p[1])
		}
		return { from, to }
	}
	const metalWalls = wallsOf(true)
	// Metal if any is down here; else (a model all of one plain colour) whatever is.
	const use = low[1].some(z => z < Infinity) || metalWalls.from.some(z => z < REACH) ? 1 : 0
	const under = low[use],
		wall = use ? metalWalls : wallsOf(false)
	let level = Infinity
	for (let k = 0; k < places; k++) level = Math.min(level, under[k]!, Math.max(wall.from[k]!, -0.1))
	if (level > REACH) return null
	const out = new Float64Array(places)
	let bare = 0,
		walled = 0
	for (let k = 0; k < places; k++) {
		if (wall.from[k]! <= level + START && wall.to[k]! > wall.from[k]! + 0.02) ((out[k] = Math.max(climb(wall.to[k]!, near.ends), WETTING)), walled++)
		else if (under[k]! <= level + TOUCH) ((out[k] = -1), bare++) // under the metal, off its walls
	}
	if (!bare && !walled) return null
	// A wall lies between two places of the grid: only the one inside the metal counts, or the solder stands beside it as a ledge.
	const over = (k: number) => under[k]! < Infinity
	const beside: number[] = []
	for (let k = 0; k < places; k++)
		if (out[k]! > 0 && !over(k)) {
			const i = k % row
			if (
				(i > 0 && out[k - 1] && over(k - 1)) ||
				(i < g.nx && out[k + 1] && over(k + 1)) ||
				(k >= row && out[k - row] && over(k - row)) ||
				(k + row < places && out[k + row] && over(k + row))
			)
				beside.push(k)
		}
	const gave = out.slice()
	for (const k of beside) {
		const i = k % row
		for (const q of [i > 0 ? k - 1 : -1, i < g.nx ? k + 1 : -1, k - row, k + row])
			if (q >= 0 && q < places && over(q) && out[q]) gave[q] = Math.max(gave[q]!, out[k]!)
		gave[k] = 0
	}
	out.set(gave)
	g.hidden = new Uint8Array(places)
	g.under = Float64Array.from(under)
	g.covered = Uint8Array.from(low[0], z => (z < Infinity ? 1 : 0))
	for (let k = 0; k < places; k++) if (out[k] && over(k)) g.hidden[k] = 1
	// Only over this pad's own copper, or just past its edge: a neighbour's pin is not its to wet.
	for (let k = 0; k < places; k++) {
		if (!out[k]) continue
		const x = x0 + (k % row) * g.dx,
			y = y0 + Math.floor(k / row) * g.dy
		if (!inside(edges, x, y) && toRings(edges, x, y) > OVERHANG) out[k] = 0
	}
	if (!out.some(v => v)) return null
	// Under the metal it stands as at the nearest wall: that much is inside the metal, or where it ends is no wall.
	const known: number[] = []
	for (let k = 0; k < places; k++) if (out[k]! > 0) known.push(k)
	// Nowhere far higher than nearly everywhere else on the pad (a strip that turns up at one end draws no spike).
	const most = known.map(k => out[k]!).sort((a, b) => a - b)[Math.floor(known.length * 0.75)]! * 1.5
	for (const k of known) out[k] = Math.min(out[k]!, most)
	for (let k = 0; k < places; k++) if (out[k] === -1) out[k] = known.length ? out[known[nearest(g, known, k % row, Math.floor(k / row)).which]!]! : NO_WALL
	// Nor up through thin metal lying on the pad (a lead's foot).
	for (let k = 0; k < places; k++)
		if (out[k] && over(k) && heights[k]) {
			let top = Infinity
			for (const z of heights[k]!) if (z > under[k]! + 0.04 && z < top) top = z
			out[k] = Math.min(out[k]!, Math.max(0.88 * top, 0.03))
		}
	return out
}

// The nearest of some places on the grid to one, and how far (mm).
function nearest(g: Grid, places: number[], i: number, j: number) {
	const row = g.nx + 1
	let best = Infinity,
		which = 0
	for (let n = 0; n < places.length; n++) {
		const k = places[n]!,
			x = ((k % row) - i) * g.dx,
			y = (Math.floor(k / row) - j) * g.dy,
			d = x * x + y * y
		if (d < best) ((best = d), (which = n))
	}
	return { which, far: Math.sqrt(best) }
}

// An end cap's joint as the liquid it was: the surface of equal curvature (that is what surface tension comes to at this size) that ends
// on the copper's edge and meets the cap's walls at solder's own angle. How high it stands on each wall, and that it runs on round the
// cap's corners, lower there than along the end, follows from that. -> its height by place.
const ANGLE = 15 // degrees, solder on tinned metal
function liquid(g: Grid, wet: Float64Array, edges: [number, number][][], local: Local): Float32Array {
	const row = g.nx + 1,
		n = wet.length,
		DRY = 0,
		OPEN = 1,
		METAL = 2,
		BODY = 3,
		kind = new Uint8Array(n),
		h = new Float64Array(n),
		cos = new Float64Array(n),
		{ dx, dy } = g
	const X = (k: number) => g.x0 + (k % row) * dx,
		Y = (k: number) => g.y0 + Math.floor(k / row) * dy
	let cx = 0,
		cy = 0,
		m = 0,
		most = 0
	for (let k = 0; k < n; k++) if (wet[k]) ((cx += X(k)), (cy += Y(k)), m++, (most = Math.max(most, wet[k]!)))
	const ex = cx / m - g.middle![0],
		ey = cy / m - g.middle![1],
		along = Math.abs(ex) > Math.abs(ey),
		way = (along ? ex : ey) < 0 ? -1 : 1,
		at = (k: number) => way * (along ? X(k) : Y(k))
	let end = Infinity
	for (let k = 0; k < n; k++) if (wet[k]) end = Math.min(end, at(k))
	const waves = Math.min(Math.max(0.9 * Math.max(g.nx * dx, g.ny * dy), 0.35), 0.8) // (no two places of a wall take it quite alike)
	const inner = !!g.hidden?.some(v => v) // (a place just outside the metal is not a wall that sticks out)
	for (let k = 0; k < n; k++) {
		const x = X(k),
			y = Y(k),
			in_ = inside(edges, x, y),
			i = k % row,
			j = Math.floor(k / row)
		kind[k] = g.hidden?.[k] || (!inner && wet[k]) ? METAL : g.covered?.[k] ? BODY : in_ && i && j && i < g.nx && j < g.ny && at(k) > end - 1e-6 ? OPEN : DRY
		if (kind[k] === METAL) {
			const [wx, wy] = fromLocal(local, x, y)
			cos[k] = Math.cos(((ANGLE + 7 * Math.min(Math.max(1.4 * fractal(wx, wy, waves, 0.15, 0.45), -1), 1)) * Math.PI) / 180)
		}
	}
	// How far the copper goes on past the end sets how hollow it can be
	let toe = 0
	for (let k = 0; k < n; k++)
		if (kind[k] === OPEN) {
			let far = at(k)
			toe = Math.max(toe, far)
		}
	let cap = -Infinity
	for (let k = 0; k < n; k++) if (kind[k] === METAL) cap = Math.max(cap, at(k))
	toe = Math.max(toe - cap, 2 * Math.min(dx, dy))
	const steep = Math.tan(((90 - ANGLE) * Math.PI) / 180),
		G = new Float64Array(n),
		step = [1, -1, row, -row],
		size = [dx, dx, dy, dy],
		open: number[] = []
	for (let k = 0; k < n; k++)
		if (kind[k] === OPEN) {
			open.push(k)
			h[k] = 0.3 * most
		}
	const aim = 0.96 * most,
		N = Math.max(g.nx, g.ny),
		over = 2 / (1 + Math.sin(Math.PI / N))
	let bend = 0.8 / toe
	for (let turn = 0; turn < 36; turn++) {
		for (const k of open) {
			const slope = (a: number, b: number, d: number) => {
				const p = kind[a]!,
					q = kind[b]!,
					o = h[k]!,
					l = p === METAL ? -steep : p === BODY ? 0 : (o - h[a]!) / d,
					r = q === METAL ? steep : q === BODY ? 0 : (h[b]! - o) / d
				return (l + r) / 2
			}
			const sx = slope(k - 1, k + 1, dx),
				sy = slope(k - row, k + row, dy)
			G[k] = 1 / Math.sqrt(1 + sx * sx + sy * sy)
		}
		for (let pass = 0; pass < 5; pass++)
			for (const k of open) {
				let sum = -bend,
					all = 0,
					top = Infinity
				for (let e = 0; e < 4; e++) {
					const q = k + step[e]!,
						d = size[e]!,
						t = kind[q]!
					if (t === METAL) {
						sum += cos[q]! / d
						top = Math.min(top, wet[q] || Infinity)
					} else if (t !== BODY) {
						const w = (t === OPEN ? (G[k]! + G[q]!) / 2 : G[k]!) / (d * d)
						sum += w * h[q]!
						all += w
					}
				}
				if (all) h[k] = Math.min(Math.max(h[k]! + (turn < 4 ? 1 : over) * (sum / all - h[k]!), 0), top)
			}
		let peak = 0
		for (const k of open) peak = Math.max(peak, h[k]!)
		bend = Math.min(Math.max(bend + (0.5 * (peak - aim)) / (toe * toe), 0.35 / toe), 6 / toe)
	}
	// Up to the wall itself, and level behind it (read smoothly, it would else round over just before the wall)
	const out = h.slice()
	for (let k = 0; k < n; k++)
		if (kind[k] === METAL) {
			let sum = 0,
				c = 0
			for (let e = 0; e < 4; e++) {
				const q = k + step[e]!,
					i = k % row
				if (q < 0 || q >= n || (e === 0 && i === g.nx) || (e === 1 && !i) || kind[q] !== OPEN) continue
				sum += Math.min(h[q]! + 0.5 * size[e]! * steep, wet[k] || Infinity)
				c++
			}
			if (c) out[k] = sum / c
		}
	// A cap's edges are round and solder does not draw back from metal it has wetted: at a corner its line stays up between the two sides.
	const wall: number[] = []
	for (let k = 0; k < n; k++) if (kind[k] === METAL && out[k]) wall.push(k)
	const beside = wall.map(k => {
		const i = k % row,
			j = Math.floor(k / row),
			l: number[] = []
		for (let b = -1; b < 2; b++)
			for (let a = -1; a < 2; a++) {
				const q = k + b * row + a
				if ((a || b) && i + a >= 0 && i + a <= g.nx && j + b >= 0 && j + b <= g.ny && kind[q] === METAL && out[q]) l.push(q)
			}
		return l
	})
	for (let pass = 0; pass < 14; pass++) {
		const was = out.slice()
		wall.forEach((k, m) => {
			const l = beside[m]!
			if (l.length > 1) {
				let sum = 0
				for (const q of l) sum += was[q]!
				out[k] = Math.max(was[k]!, sum / l.length)
			}
		})
	}
	for (const k of wall) h[k] = out[k]!
	for (let turn = 0; turn < 14; turn++) {
		const high = (q: number, o: number) => (kind[q] === BODY ? o : h[q]!)
		for (const k of open) {
			const o = h[k]!,
				sx = (high(k + 1, o) - high(k - 1, o)) / 2 / dx,
				sy = (high(k + row, o) - high(k - row, o)) / 2 / dy
			G[k] = 1 / Math.sqrt(1 + sx * sx + sy * sy)
		}
		for (let pass = 0; pass < 5; pass++)
			for (const k of open) {
				let sum = -bend,
					all = 0
				for (let e = 0; e < 4; e++) {
					const q = k + step[e]!,
						t = kind[q]!
					if (t === BODY) continue
					const w = (t === OPEN ? (G[k]! + G[q]!) / 2 : G[k]!) / (size[e]! * size[e]!)
					sum += w * h[q]!
					all += w
				}
				if (all) h[k] = Math.max(h[k]! + 1.3 * (sum / all - h[k]!), 0)
			}
	}
	for (const k of open) out[k] = h[k]!
	for (let pass = 0; pass < 5; pass++) {
		const was = out.slice()
		for (let k = 0; k < n; k++)
			if (kind[k] === METAL && !was[k]) {
				let sum = 0,
					c = 0
				const i = k % row
				for (const q of [i > 0 ? k - 1 : -1, i < g.nx ? k + 1 : -1, k - row, k + row])
					if (q >= 0 && q < n && kind[q] === METAL && was[q]) ((sum += was[q]!), c++)
				if (c) out[k] = sum / c
			}
	}
	g.close = Float32Array.from(kind, v => (v === METAL ? 1 : 0))
	g.power = 1
	return Float32Array.from(out)
}

// How molten solder settles between where the part holds it up and the copper's edge: a smooth sheet drawn between the two (Laplace's
// equation, by over-relaxation), hollowed by a power of it, so it comes up to the metal steeply and runs out flat. -> its height by place.
const HOLLOW = 2.8
function settled(g: Grid, wet: Float64Array, edges: [number, number][][], local: Local): Float32Array {
	if (g.middle) return liquid(g, wet, edges, local)
	const row = g.nx + 1,
		n = wet.length,
		room = new Float64Array(n)
	for (let k = 0; k < n; k++) {
		const x = g.x0 + (k % row) * g.dx,
			y = g.y0 + Math.floor(k / row) * g.dy
		room[k] = inside(edges, x, y) ? toRings(edges, x, y) : 0
	}
	// It climbs only as high as there is copper beside the metal to stand on: at the sides of a part as wide as its pad hardly at all.
	// (as far as it is to the copper's edge straight out from that wall)
	const out = (k: number) => {
		const i = k % row,
			j = Math.floor(k / row)
		let best = 0,
			open = false
		for (const [a, b] of [
			[1, 0],
			[-1, 0],
			[0, 1],
			[0, -1],
		] as const) {
			let x = i + a,
				y = j + b,
				far = 0
			if (x >= 0 && y >= 0 && x <= g.nx && y <= g.ny && wet[y * row + x]) continue
			open = true
			if (g.middle && (g.x0 + i * g.dx - g.middle[0]) * a + (g.y0 + j * g.dy - g.middle[1]) * b <= 0) continue
			while (x >= 0 && y >= 0 && x <= g.nx && y <= g.ny && room[y * row + x] && !g.covered?.[y * row + x]) ((far += a ? g.dx : g.dy), (x += a), (y += b))
			best = Math.max(best, far)
		}
		return open ? best : Infinity
	}
	// (where little copper holds it down, how high it got wanders a little along the wall)
	const wander = (k: number) => {
		const x = g.x0 + (k % row) * g.dx,
			y = g.y0 + Math.floor(k / row) * g.dy
		return 1 + 0.16 * Math.sin(5.3 * x + 1.7 * y + 1) + 0.12 * Math.sin(11.9 * y - 7.1 * x)
	}
	let held = wet.map((v, k) => (v ? Math.min(v, 4 * out(k) * wander(k) + 0.04) : 0)),
		most = 0
	for (let pass = 0; pass < (g.middle ? 8 : 4); pass++) {
		const next = held.slice()
		for (let k = 0; k < n; k++)
			if (held[k]) {
				const i = k % row
				let sum = held[k]! * 2,
					m = 2
				for (const q of [i > 0 ? k - 1 : -1, i < g.nx ? k + 1 : -1, k - row, k + row]) if (q >= 0 && q < n && held[q]) ((sum += held[q]!), m++)
				next[k] = sum / m
			}
		held = next
	}
	let most_ = 0
	for (const v of held) most_ = Math.max(most_, v)
	const waves = Math.min(Math.max(0.9 * Math.max(g.nx * g.dx, g.ny * g.dy), 0.35), 0.8) // (the largest as large as the joint)
	// No joint ends in a straight line on its metal: it drew higher here than there, in waves from large to small.
	for (let k = 0; k < n; k++)
		if (held[k]) {
			const [x, y] = fromLocal(local, g.x0 + (k % row) * g.dx, g.y0 + Math.floor(k / row) * g.dy)
			held[k] = held[k]! * (1 - (g.middle && most_ <= 1.4 ? 0.1 : 0.08) * (1 + Math.min(Math.max(1.4 * fractal(x, y, waves, 0.15, 0.45), -1), 1)))
		}
	g.close = Float32Array.from(held, (v, k) => (v || g.hidden?.[k] ? 1 : 0))
	// An end cap's solder gives out where the cap does: none climbs the body between the caps.
	const bare = new Uint8Array(n)
	if (g.middle) {
		let cx = 0,
			cy = 0,
			m = 0
		for (let k = 0; k < n; k++) if (wet[k]) ((cx += g.x0 + (k % row) * g.dx), (cy += g.y0 + Math.floor(k / row) * g.dy), m++)
		const dx = cx / m - g.middle[0],
			dy = cy / m - g.middle[1],
			along = Math.abs(dx) > Math.abs(dy),
			way = (along ? dx : dy) < 0 ? -1 : 1
		const at = (k: number) => way * (along ? g.x0 + (k % row) * g.dx : g.y0 + Math.floor(k / row) * g.dy)
		let end = Infinity
		for (let k = 0; k < n; k++) if (wet[k]) end = Math.min(end, at(k))
		for (let k = 0; k < n; k++) {
			const far = at(k) - end
			if (held[k]) held[k] = Math.min(held[k]!, 0.03 + 4 * far)
			else if (far < 1e-6) bare[k] = 1
		}
	}
	const u = new Float64Array(n)
	for (let k = 0; k < n; k++) if (held[k]) ((most = Math.max(most, held[k]!)), (u[k] = Math.max(held[k]! - FILM - 0.03, 0) ** (1 / HOLLOW)))
	const wx = 1 / (g.dx * g.dx),
		wy = 1 / (g.dy * g.dy),
		far = Math.max(1.6 * most, 0.25),
		all = 2 * wx + 2 * wy + 1 / (far * far),
		N = Math.max(g.nx, g.ny),
		over = 2 / (1 + Math.sin(Math.PI / N)) // (far: on a big pad it spreads no further)
	for (let pass = 0; pass < N * 1.6; pass++)
		for (let j = 1; j < g.ny; j++)
			for (let i = 1; i < g.nx; i++) {
				const k = j * row + i
				if (held[k] || bare[k] || !room[k]) continue
				u[k] = u[k]! + over * ((wx * (u[k - 1]! + u[k + 1]!) + wy * (u[k - row]! + u[k + row]!)) / all - u[k]!)
			}
	// (behind its line on the metal it goes on level, inside: read smoothly it would round over just before the wall, and leave a crack)
	if (g.hidden)
		for (let pass = 0; pass < 4; pass++) {
			const was = u.slice()
			for (let k = 0; k < n; k++)
				if (g.hidden[k]) {
					const i = k % row
					for (const q of [i > 0 ? k - 1 : -1, i < g.nx ? k + 1 : -1, k - row, k + row])
						if (q >= 0 && q < n && was[q]! > u[k]! && (held[q] || g.hidden[q])) u[k] = was[q]!
				}
		}
	// (surface tension: no crease where one height meets another)
	for (let pass = 0; pass < (g.middle ? 1 : 3); pass++) {
		const was = u.slice(),
			at = (i: number, j: number) => was[Math.min(Math.max(j, 0), g.ny) * row + Math.min(Math.max(i, 0), g.nx)]!
		for (let j = 0; j <= g.ny; j++)
			for (let i = 0; i <= g.nx; i++) {
				const k = j * row + i
				if (room[k] || held[k])
					u[k] =
						(4 * was[k]! +
							2 * (at(i - 1, j) + at(i + 1, j) + at(i, j - 1) + at(i, j + 1)) +
							at(i - 1, j - 1) +
							at(i + 1, j - 1) +
							at(i - 1, j + 1) +
							at(i + 1, j + 1)) /
						16
			}
	}
	if (g.hidden && g.under) for (let k = 0; k < n; k++) if (Math.max(u[k]!, 0) ** HOLLOW + FILM < g.under[k]! + 0.012) g.hidden[k] = 0 // (under a heel that stands clear of it, it shows)
	return Float32Array.from(u, v => Math.max(v, 0)) // (to the power HOLLOW: its height. Smooth as it is, it is what is read between the grid's places)
}

// The solder over one piece of a pad's copper, from where it is wetted (see wetted); edges: the copper's whole outline.
const BLOCK = 0.128 // mm: each piece of a joint this large has triangles of its own size
function solderSurface(
	m: Builder,
	local: Local,
	ring: [number, number][],
	edges: [number, number][][],
	g: Grid,
	high: Float32Array,
	base: number,
	dir: number,
	level: LevelAt,
) {
	const row = g.nx + 1,
		clampX = (i: number) => (i < 0 ? 0 : i > g.nx ? g.nx : i),
		clampY = (j: number) => (j < 0 ? 0 : j > g.ny ? g.ny : j),
		w = new Float64Array(8)
	// (a cubic through the grid's places: neither its height nor the way it faces has steps anywhere)
	const smooth = (x: number, y: number, high_ = high) => {
		const u = (x - g.x0) / g.dx,
			v = (y - g.y0) / g.dy,
			i = Math.floor(u),
			j = Math.floor(v)
		for (const [t, o] of [
			[u - i, 0],
			[v - j, 4],
		] as const) {
			const q = 1 - t
			w[o] = (q * q * q) / 6
			w[o + 1] = (3 * t * t * t - 6 * t * t + 4) / 6
			w[o + 2] = (3 * q * q * q - 6 * q * q + 4) / 6
			w[o + 3] = (t * t * t) / 6
		}
		let sum = 0
		for (let b = 0; b < 4; b++) {
			const at = clampY(j + b - 1) * row
			sum +=
				w[4 + b]! *
				(w[0]! * high_[at + clampX(i - 1)]! + w[1]! * high_[at + clampX(i)]! + w[2]! * high_[at + clampX(i + 1)]! + w[3]! * high_[at + clampX(i + 2)]!)
		}
		return sum
	}
	const rim = 1.5 * Math.min(g.dx, g.dy)
	let cell = CELL0
	const height = (x: number, y: number) => {
		const edge = toRings(edges, x, y)
		if (edge < 1e-6) return FILM
		// (it runs out to the copper's edge at a slant)
		const bead = FILM + 0.024 * (1 - Math.exp(-edge / 0.045)),
			t = Math.min(edge / rim, 1),
			u = smooth(x, y),
			[wx, wy] = fromLocal(local, x, y)
		const h = u > 1e-4 ? (g.power ? u : u ** HOLLOW) * t * t * (3 - 2 * t) : 0
		// (its very edge on the metal is ragged, from large to small; a hair away from there it is smooth)
		const c = h > 0.02 ? Math.min(Math.max((smooth(x, y, g.close) - 0.35) / 0.45, 0), 1) : 0,
			ragged = c > 0 ? c * c * (3 - 2 * c) * 0.05 * Math.min(h * h, 0.36) * fractal(wx, wy, 0.21, 3 * cell, 0.62) : 0
		return (
			bead +
			h +
			ragged +
			0.02 * Math.min(h, 0.3) * fractal(wx, wy, 0.24, 4 * cell, 0.42) +
			0.0011 * Math.min(edge / 0.05, 1) * fractal(wx, wy, 0.21, 4 * cell, 0.4)
		)
	}
	const facing = (hx: number, hy: number): [number, number, number] => {
		const l = 1 / Math.hypot(hx, hy, 1)
		return [-(hx * local.ax - hy * local.ay) * l, -(hx * local.ay + hy * local.ax) * l, dir * l]
	}
	const seen = (x: number, y: number) => {
		// is any of the cell round here outside the metal
		if (!g.hidden) return true
		const i = Math.min(Math.max(Math.floor((x - g.x0) / g.dx), 0), g.nx - 1),
			j = Math.min(Math.max(Math.floor((y - g.y0) / g.dy), 0), g.ny - 1),
			q = j * row + i
		return !(g.hidden[q] && g.hidden[q + 1] && g.hidden[q + row] && g.hidden[q + row + 1])
	}
	const W = g.nx * g.dx,
		H = g.ny * g.dy,
		least = Math.min(2 * CELL0, Math.max(W, H) / 26, Math.min(W, H) / 8),
		only = [ring]
	const bx = Math.max(1, Math.round(W / BLOCK)),
		by = Math.max(1, Math.round(H / BLOCK)),
		sx = W / bx,
		sy = H / by
	for (let b = 0; b < by; b++)
		for (let a = 0; a < bx; a++) {
			const x0 = g.x0 + a * sx,
				y0 = g.y0 + b * sy,
				mid = inside(only, x0 + sx / 2, y0 + sy / 2),
				far = toRings(only, x0 + sx / 2, y0 + sy / 2),
				half = Math.hypot(sx, sy) / 2
			if (!mid && far > half) continue
			let l = -1
			for (const [u, v] of [
				[0.5, 0.5],
				[0, 0],
				[1, 0],
				[0, 1],
				[1, 1],
			] as const)
				l = Math.max(l, level(...fromLocal(local, x0 + u * sx, y0 + v * sy)))
			cell = Math.min(least, CELL0 / 2 ** l)
			const nx = Math.ceil(sx / cell),
				ny = Math.ceil(sy / cell),
				dx = sx / nx,
				dy = sy / ny,
				wide = nx + 3,
				whole = mid && far > half,
				diag = Math.hypot(dx, dy)
			const z = new Float64Array(wide * (ny + 3)).fill(NaN),
				ids = new Int32Array(wide * (ny + 3)).fill(-1)
			const at = (i: number, j: number) => {
				const k = (j + 1) * wide + i + 1
				let h = z[k]!
				if (h !== h) z[k] = h = height(x0 + i * dx, y0 + j * dy)
				return h
			}
			const vertex = (i: number, j: number) => {
				const k = (j + 1) * wide + i + 1
				let id = ids[k]!
				if (id < 0) {
					const [wx, wy] = fromLocal(local, x0 + i * dx, y0 + j * dy)
					ids[k] = id = m.vertex(wx, wy, base + dir * at(i, j), ...facing((at(i + 1, j) - at(i - 1, j)) / 2 / dx, (at(i, j + 1) - at(i, j - 1)) / 2 / dy))
				}
				return id
			}
			for (let i = 0; i < nx; i++)
				for (let j = 0; j < ny; j++) {
					const x = x0 + i * dx,
						y = y0 + j * dy,
						cx = x + dx / 2,
						cy = y + dy / 2
					if (!seen(cx, cy)) continue
					const gap = whole ? 1 : toRings(only, cx, cy)
					if (whole || gap > diag / 2) {
						if (whole || inside(only, cx, cy)) m.quad(vertex(i, j), vertex(i + 1, j), vertex(i + 1, j + 1), vertex(i, j + 1))
						continue
					}
					const piece = cutAcross(cutAcross(cutAcross(cutAcross(ring, 0, x, 1), 0, x + dx, -1), 1, y, 1), 1, y + dy, -1)
					if (piece.length < 3) continue
					const corners = piece.map(([px, py]) => {
						const i_ = (px - x0) / dx,
							j_ = (py - y0) / dy
						if (Math.abs(i_ - Math.round(i_)) + Math.abs(j_ - Math.round(j_)) < 1e-4) return vertex(Math.round(i_), Math.round(j_))
						const e = dx / 2,
							[wx, wy] = fromLocal(local, px, py),
							mx = px + 0.02 * (cx - px),
							my = py + 0.02 * (cy - py)
						return m.vertex(
							wx,
							wy,
							base + dir * height(px, py),
							...facing((height(mx + e, my) - height(mx - e, my)) / 2 / e, (height(mx, my + e) - height(mx, my - e)) / 2 / e),
						)
					})
					const tris = isConvex(piece) ? piece.slice(2).flatMap((_, k) => [0, k + 1, k + 2]) : earcut(piece.flat())
					for (let k = 0; k < tris.length; k += 3) {
						const [p, q, r] = [corners[tris[k]!]!, corners[tris[k + 1]!]!, corners[tris[k + 2]!]!]
						if (p !== q && q !== r && r !== p) m.index.push(p, q, r)
					}
				}
		}
}

function isConvex(ring: [number, number][]): boolean {
	let left = false,
		right = false
	for (let i = 0; i < ring.length; i++) {
		const a = ring[i]!,
			b = ring[(i + 1) % ring.length]!,
			c = ring[(i + 2) % ring.length]!
		const turn = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
		if (turn > 1e-12) left = true
		else if (turn < -1e-12) right = true
	}
	return !(left && right)
}

// What of a ring lies on one side of a line across it (axis 0: x, 1: y).
function cutAcross(ring: [number, number][], axis: 0 | 1, at: number, sign: 1 | -1): [number, number][] {
	const out: [number, number][] = []
	for (let i = 0; i < ring.length; i++) {
		const p = ring[i]!,
			q = ring[(i + 1) % ring.length]!
		const a = (p[axis] - at) * sign,
			b = (q[axis] - at) * sign
		if (a >= 0) out.push(p)
		if (a >= 0 !== b >= 0 && a !== 0 && b !== 0) {
			const t = a / (a - b)
			out.push(axis === 0 ? [at, p[1] + (q[1] - p[1]) * t] : [p[0] + (q[0] - p[0]) * t, at])
		}
	}
	return out
}

// Whether a place is inside outlines (holes and all).
function inside(rings: [number, number][][], x: number, y: number): boolean {
	let is = false
	for (const ring of rings)
		for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
			const [ax, ay] = ring[i]!,
				[bx, by] = ring[j]!
			if (ay > y !== by > y && x < ax + ((bx - ax) * (y - ay)) / (by - ay)) is = !is
		}
	return is
}

// How far a place is from outlines' edges.
function toRings(rings: [number, number][][], x: number, y: number): number {
	let best = Infinity
	for (const ring of rings)
		for (let i = 0; i < ring.length; i++) {
			const [ax, ay] = ring[i]!,
				[bx, by] = ring[(i + 1) % ring.length]!
			const dx = bx - ax,
				dy = by - ay,
				l = dx * dx + dy * dy
			const t = l ? Math.min(Math.max(((x - ax) * dx + (y - ay) * dy) / l, 0), 1) : 0
			best = Math.min(best, (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2)
		}
	return Math.sqrt(best)
}

const pairs = (flat: number[]) => Array.from({ length: flat.length / 2 }, (_, i) => [flat[i * 2]!, flat[i * 2 + 1]!] as [number, number])

// --- a pin's joint -----------------------------------------------------------------------

const WETTING = 0.02 // the solder's thickness at the pad's edge (mm): it covers the whole pad

// A frame on the board: origin (ox, oy), its first axis (ax, ay), the second a quarter turn on.
interface Local {
	ox: number
	oy: number
	ax: number
	ay: number
}

function toLocal(l: Local, flat: number[]): number[] {
	const out: number[] = []
	for (let i = 0; i + 1 < flat.length; i += 2) {
		const x = flat[i]! - l.ox,
			y = flat[i + 1]! - l.oy
		out.push(x * l.ax + y * l.ay, -x * l.ay + y * l.ax)
	}
	return out
}

const fromLocal = (l: Local, s: number, w: number): [number, number] => [l.ox + s * l.ax - w * l.ay, l.oy + s * l.ay + w * l.ax]

// The convex hull of flat points, counter-clockwise (a pin's).
function hull(flat: number[]): [number, number][] {
	const pts: [number, number][] = []
	for (let i = 0; i + 1 < flat.length; i += 2) pts.push([flat[i]!, flat[i + 1]!])
	pts.sort((a, b) => a[0] - b[0] || a[1] - b[1])
	if (pts.length < 3) return pts
	const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
	const lower: [number, number][] = [],
		upper: [number, number][] = []
	for (const p of pts) {
		while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop()
		lower.push(p)
	}
	for (const p of [...pts].reverse()) {
		while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop()
		upper.push(p)
	}
	return [...lower.slice(0, -1), ...upper.slice(0, -1)]
}

type Termination = { t: "circle"; r: number } | { t: "poly"; ring: [number, number][] }

// How far a ray from (cx, cy) along (dx, dy) runs before it leaves a convex counter-clockwise polygon.
function exitPolygon(poly: [number, number][], cx: number, cy: number, dx: number, dy: number): number {
	let t = Infinity
	for (let i = 0; i < poly.length; i++) {
		const [px, py] = poly[i]!,
			[qx, qy] = poly[(i + 1) % poly.length]!
		const nx = qy - py,
			ny = -(qx - px) // outward
		const along = dx * nx + dy * ny
		if (along > 1e-12) t = Math.min(t, ((px - cx) * nx + (py - cy) * ny) / along)
	}
	return t
}

// How far the same ray runs before it first crosses any of some outlines; 0: never.
function exitRings(rings: [number, number][][], cx: number, cy: number, dx: number, dy: number): number {
	let best = Infinity
	for (const ring of rings)
		for (let i = 0; i < ring.length; i++) {
			const [px, py] = ring[i]!,
				[qx, qy] = ring[(i + 1) % ring.length]!
			const ex = qx - px,
				ey = qy - py,
				det = dx * ey - dy * ex
			if (Math.abs(det) < 1e-12) continue
			const t = ((px - cx) * ey - (py - cy) * ex) / det,
				u = ((px - cx) * dy - (py - cy) * dx) / det
			if (t > 1e-9 && u >= -1e-9 && u <= 1 + 1e-9 && t < best) best = t
		}
	return best < Infinity ? best : 0
}

// How far the same ray runs before it leaves the termination (a circle about the frame's origin).
function exitTermination(term: Termination, cx: number, cy: number, dx: number, dy: number): number {
	if (term.t === "circle") return term.r
	return Math.max(exitPolygon(term.ring, cx, cy, dx, dy), 0)
}

// The solder over a through-hole pad: along rays from a point in the pin, from where each leaves the pin (at
// the joint's height) out to the copper's edge (a thin wetting layer), concave in between; a skirt down
// that edge to the copper. The solder goes on across the pin at the height it meets it (the pin stands up
// through that). base: the copper's face, dir: +1 up (top side), -1 down.
function joint(
	m: Builder,
	l: Local,
	copper: [number, number][][],
	term: Termination,
	[cx, cy]: [number, number],
	height: number,
	base: number,
	dir: number,
	fine = 1,
) {
	const RAYS = 96 * fine,
		STEPS = 10 * fine
	const reach = Array.from({ length: RAYS }, (_, k) => exitRings(copper, cx, cy, Math.cos((k / RAYS) * Math.PI * 2), Math.sin((k / RAYS) * Math.PI * 2)))
	const rings: number[][] = []
	const edge: number[] = []
	// The hollow curve runs to the pad's edge as a smooth line; copper reaching out past that (a track) is
	// covered thinly, and draws no ridge up the solder.
	const least = reach.map((_, k) => Math.min(...Array.from({ length: 16 * fine + 1 }, (_, i) => reach[(k + i - 8 * fine + RAYS) % RAYS]!)))
	// The metal's outline comes in flat pieces: the solder falls away from a smooth line along it (round), and goes on level inside that
	const meets = reach.map((_, k) => exitTermination(term, cx, cy, Math.cos((k / RAYS) * Math.PI * 2), Math.sin((k / RAYS) * Math.PI * 2))),
		near = (of: number[], k: number) => Array.from({ length: 6 * fine + 1 }, (_, i) => of[(k + i - 3 * fine + RAYS) % RAYS]!)
	const lowest = meets.map((_, k) => Math.min(...near(meets, k))),
		mean = (of: number[]) => of.map((_, k) => near(of, k).reduce((a, b) => a + b, 0) / (6 * fine + 1)),
		start = mean(lowest),
		even = mean(mean(meets))
	// (a pin's sharp corner reaches out past that smooth line: there it falls away from the corner, or it would stand in a deep notch at it)
	const past = meets.map((r, k) => Math.max(r - even[k]!, 0)),
		lift = mean(past.map((_, k) => Math.max(...near(past, k)))),
		round = even.map((r, k) => r + 0.85 * lift[k]!)
	const foot = least.map(
		(_, k) => Array.from({ length: 8 * fine + 1 }, (_, i) => least[(k + i - 4 * fine + RAYS) % RAYS]!).reduce((a, b) => a + b, 0) / (8 * fine + 1),
	)
	for (let k = 0; k < RAYS; k++) {
		const a = (k / RAYS) * Math.PI * 2
		const dx = Math.cos(a),
			dy = Math.sin(a)
		// (not out along a narrow track on its own: the flat layer covers that)
		const outer = Math.min(reach[k]!, Math.max(reach[(k + 1) % RAYS]!, reach[(k + RAYS - 1) % RAYS]!) * 1.25)
		const inner = Math.min(start[k]!, round[k]! - 0.02, outer)
		const [ex, ey] = fromLocal(l, cx + dx * inner, cy + dy * inner),
			top = outer - inner > 1e-4 ? Math.max(height * (0.92 + 0.08 * rough(ex / 0.9, ey / 0.9)), WETTING) : WETTING
		const ragged = outer - inner > 1e-4 ? Math.min(height, 0.5) * 0.05 * fractal(ex, ey, 0.3, 0.08 / fine, 0.5) : 0 // (of its line on the pin alone: the slope below is smooth)
		const ray: number[] = []
		for (let j = 0; j <= STEPS; j++) {
			const u = (j / STEPS) ** 1.6 // (closer together where it is steep)
			const r = inner + (outer - inner) * u
			const [x, y] = fromLocal(l, cx + dx * r, cy + dy * r)
			const from = Math.min(round[k]!, outer),
				v = Math.min(Math.max(r - from, 0) / Math.max(foot[k]! - from, (outer - from) * 0.4, 1e-6), 1)
			ray.push(m.vertex(x, y, base + dir * (WETTING + (top - WETTING) * (1 - v) * (1 - v) + ragged * Math.max(1 - v / 0.12, 0) ** 2)))
		}
		rings.push(ray)
		const [x, y] = fromLocal(l, cx + dx * outer, cy + dy * outer)
		edge.push(m.vertex(x, y, base))
	}
	for (let k = 0; k < RAYS; k++) {
		const a = rings[k]!,
			b = rings[(k + 1) % RAYS]!
		for (let j = 0; j < STEPS; j++) m.quad(a[j]!, a[j + 1]!, b[j + 1]!, b[j]!)
		m.quad(a[STEPS]!, edge[k]!, edge[(k + 1) % RAYS]!, b[STEPS]!)
	}
	const [x, y] = fromLocal(l, cx, cy)
	const middle = m.vertex(x, y, base + dir * Math.max(height * 0.8, WETTING))
	for (let k = 0; k < RAYS; k++) m.index.push(middle, rings[k]![0]!, rings[(k + 1) % RAYS]![0]!)
}
