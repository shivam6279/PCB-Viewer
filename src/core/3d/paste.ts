// Solder paste on the pads, as triangle meshes in the 3D view's world (mm, z = 0 at the board's top
// surface): a preview of the board after paste goes on, before the parts. Where it goes: every SMD
// pad's paste opening (its outline grown by the paste expansion, see PcbObject.paste) and whatever is
// drawn on the paste layers. How it looks, by mode:
// - stencil: a brick of the stencil's thickness filling the opening, flat-topped, its wall slumped a
//   little, its edge slightly uneven, each print a touch higher or lower;
// - dispensed: lines traced by a needle, like a 3D printer: along the opening's long side, back and
//   forth across a wide one; touching lines run together (soft valleys between them), a fatter start
//   where the needle dwells, a thinner end where it lifts.
// Fine grain and colour come from the material (paste-material.ts): this gives the shape, a uv that
// follows the surface, and a shade per vertex (darker low down). Pure apart from clipper: no DOM.
import type { PcbObject, PcbScene } from "../pcb/scene"
import type { Board3d } from "./board3d"
import { inflate, primPaths, SCALE, union } from "./board-geometry"
import { MM, type BoardFrame } from "./frame"

export type PasteMode = "stencil" | "dispensed"

export interface PasteOptions {
	mode: PasteMode
	thickness: number // stencil, mm
}

export const PASTE_DEFAULTS: PasteOptions = { mode: "stencil", thickness: 0.12 }

export interface PasteMesh {
	positions: Float32Array
	normals: Float32Array // smooth, per vertex
	colors: Float32Array // grey shade per vertex (r = g = b)
	uvs: Float32Array // surface mm / UV_TILE
	index: Uint32Array
	deposits: number
}

export const UV_TILE = 0.5 // mm of surface per texture tile (paste-material.ts draws its grain to this)

// One paste opening: its outline in its own frame (centred, turned by its pad's rotation), mm.
export interface Opening {
	poly: [number, number][]
	w: number
	h: number
	ox: number // world centre
	oy: number
	ca: number
	sa: number
	side: "top" | "bottom"
}

export function pasteOpenings(scene: PcbScene, frame: BoardFrame): Opening[] {
	const out: Opening[] = []
	const toWorld = (x: number, y: number): [number, number] => [(x - frame.cx) * MM, (y - frame.cy) * MM]
	const add = (paths: { X: number; Y: number }[][], side: "top" | "bottom", rotation: number) => {
		const a = (rotation * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a)
		for (const ring of paths) {
			if (ring.length < 3) continue
			const world = ring.map(q => toWorld(q.X / SCALE, q.Y / SCALE))
			if (signedArea(world) < 0) continue // a hole in an opening: left out (the deposit covers it)
			// into the opening's frame: turned back by the pad's rotation, centred on its box
			const local = world.map(([x, y]) => [x * ca + y * sa, -x * sa + y * ca] as [number, number])
			const xs = local.map(p => p[0]), ys = local.map(p => p[1])
			const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys)
			const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2
			if (x1 - x0 < 0.02 || y1 - y0 < 0.02) continue
			out.push({
				poly: local.map(([x, y]) => [x - cx, y - cy]),
				w: x1 - x0,
				h: y1 - y0,
				ox: cx * ca - cy * sa,
				oy: cx * sa + cy * ca,
				ca,
				sa,
				side,
			})
		}
	}
	const drawn: Record<"top" | "bottom", { X: number; Y: number }[][]> = { top: [], bottom: [] }
	for (const o of scene.objects) {
		if (o.layer === "TOPPASTE" || o.layer === "BOTTOMPASTE") {
			for (const p of o.prims) primPaths(p, drawn[o.layer === "TOPPASTE" ? "top" : "bottom"])
			continue
		}
		if (o.kind !== "pad" || !o.paste) continue
		for (const side of ["top", "bottom"] as const) {
			const e = o.paste[side]
			if (e === null || e === undefined) continue
			const paths = padPaths(o)
			if (!paths.length) continue
			add(e ? inflate(union(paths), e * SCALE, true) : union(paths), side, o.pad?.rotation ?? 0)
		}
	}
	for (const side of ["top", "bottom"] as const) if (drawn[side].length) add(union(drawn[side]), side, 0)
	return out
}

function padPaths(o: PcbObject) {
	const paths: { X: number; Y: number }[][] = []
	for (const p of o.prims) primPaths(p, paths)
	return paths
}

function signedArea(ring: [number, number][]) {
	let a = 0
	for (let i = 0; i < ring.length; i++) {
		const [x0, y0] = ring[i]!, [x1, y1] = ring[(i + 1) % ring.length]!
		a += x0 * y1 - x1 * y0
	}
	return a / 2
}

// How far a ray from the opening's centre runs before it leaves the outline (the nearest crossing).
function exitPoly(poly: [number, number][], dx: number, dy: number): number {
	let t = Infinity
	for (let i = 0; i < poly.length; i++) {
		const [ax, ay] = poly[i]!, [bx, by] = poly[(i + 1) % poly.length]!
		const ex = bx - ax, ey = by - ay
		const den = dx * ey - dy * ex
		if (Math.abs(den) < 1e-12) continue
		const s = (ax * ey - ay * ex) / den // along the ray
		const u = (ax * dy - ay * dx) / den // along the edge
		if (s > 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) t = Math.min(t, s)
	}
	return Number.isFinite(t) ? t : 0
}

// --- noise --------------------------------------------------------------------------------------

function hash(ix: number, iy: number, seed: number) {
	let h = (ix * 374761393 + iy * 668265263 + seed * 2147483647) | 0
	h = Math.imul(h ^ (h >>> 13), 1274126177)
	return ((h ^ (h >>> 16)) >>> 0) / 4294967295
}

// Value noise, -1..1
function vnoise(x: number, y: number, seed: number) {
	const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy
	const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy)
	const a = hash(ix, iy, seed), b = hash(ix + 1, iy, seed), c = hash(ix, iy + 1, seed), d = hash(ix + 1, iy + 1, seed)
	return (a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy) * 2 - 1
}

// --- meshes -------------------------------------------------------------------------------------

class Builder {
	positions: number[] = []
	colors: number[] = []
	uvs: number[] = []
	index: number[] = []
}

// A deposit as rings of vertices along rays from the opening's centre (to the edge, denser towards
// it), each vertex placed by surface(ray, u) -> [local x, local y, height]. Heights go up from the
// copper on the top side, down on the bottom.
function rayMesh(m: Builder, o: Opening, rays: number, steps: number, base: number, dir: number, peak: number, surface: (dx: number, dy: number, u: number) => [number, number, number]) {
	const first = m.positions.length / 3
	for (let k = 0; k < rays; k++) {
		const t = (k / rays) * Math.PI * 2, dx = Math.cos(t), dy = Math.sin(t)
		let arc = 0, px = 0, py = 0, ph = 0
		for (let j = 0; j <= steps; j++) {
			const [lx, ly, h] = surface(dx, dy, 1 - Math.pow(1 - j / steps, 1.7))
			const x = o.ox + lx * o.ca - ly * o.sa, y = o.oy + lx * o.sa + ly * o.ca
			if (j > 0) arc += Math.hypot(x - px, y - py, h - ph)
			;(px = x), (py = y), (ph = h)
			m.positions.push(x, y, base + dir * h)
			const g = (0.62 + 0.38 * Math.min(1, h / (peak * 0.8))) * (1 + 0.05 * vnoise(x / 0.12, y / 0.12, 5))
			m.colors.push(g, g, g)
			// the texture follows the surface out along the ray (no streaks down the walls)
			const wx = dx * o.ca - dy * o.sa, wy = dx * o.sa + dy * o.ca
			m.uvs.push((o.ox + wx * arc) / UV_TILE, (o.oy + wy * arc) / UV_TILE)
		}
	}
	const row = steps + 1
	for (let k = 0; k < rays; k++) {
		const a = first + k * row, b = first + ((k + 1) % rays) * row
		for (let j = 0; j < steps; j++) {
			// wound to face away from the board on either side
			if (dir > 0) m.index.push(a + j, a + j + 1, b + j + 1, a + j, b + j + 1, b + j)
			else m.index.push(a + j, b + j + 1, a + j + 1, a + j, b + j, b + j + 1)
		}
	}
}

const WALL = 0.025 // a stencil brick's slumped wall, mm

function stencilDeposit(m: Builder, o: Opening, H: number, base: number, dir: number, seed: number) {
	const per = 2 * (o.w + o.h), rmax = Math.hypot(o.w, o.h) / 2
	const rays = Math.round(Math.min(128, Math.max(32, per / 0.06)))
	const steps = Math.round(Math.min(16, Math.max(6, rmax / 0.04)))
	const hScale = 1 + 0.03 * (hash(seed, 7, 3) * 2 - 1) // print to print
	const sag = 0.06 * Math.min(1, Math.max(0, (Math.min(o.w, o.h) - 0.8) / 1.5)) // squeegee scoop on big openings
	const exits = new Map<number, number>()
	rayMesh(m, o, rays, steps, base, dir, H, (dx, dy, u) => {
		const key = Math.round(Math.atan2(dy, dx) * 1e6)
		let R = exits.get(key)
		if (R === undefined) exits.set(key, (R = exitPoly(o.poly, dx, dy)))
		const edge = u >= 1
		const wob = 0.004 * vnoise((dx * R) / 0.08, (dy * R) / 0.08, seed + 11) + 0.003 * vnoise((dx * R) / 0.02, (dy * R) / 0.02, seed + 12)
		const d = Math.max(0, R * (1 - u) + (edge ? 0 : wob)) // to the edge
		const r = Math.max(0, R + wob) * u
		const lx = dx * r, ly = dy * r
		if (edge) return [lx, ly, 0]
		const wall = d >= WALL ? 1 : Math.sin(((d / WALL) * Math.PI) / 2) ** 0.8
		const lump = 0.03 * vnoise(lx / 0.12, ly / 0.12, seed) + 0.02 * vnoise(lx / 0.04, ly / 0.04, seed + 1)
		const ears = 0.02 * Math.exp(-Math.max(0, d - WALL) / 0.02)
		return [lx, ly, Math.max(0, H * hScale * wall * (1 + lump + ears * wall - sag * (1 - u) * (1 - u)))]
	})
}

// --- dispensed ----------------------------------------------------------------------------------

const BEAD_P = 2.2 // how touching beads add up: lower runs them together more

interface Seg {
	ax: number
	ay: number
	bx: number
	by: number
	L: number
	s0: number
}

function beadField(o: Opening, seed: number) {
	const alongX = o.w >= o.h
	const short = Math.min(o.w, o.h), long = Math.max(o.w, o.h)
	const W = Math.min(0.5, Math.max(0.22, 0.7 * short)) // bead width
	const Hb = 0.42 * W
	const n = Math.max(1, Math.round((short - W * 0.3) / (W * 0.8)))
	const pitch = n > 1 ? (short - W * 0.9) / (n - 1) : 0
	const half = Math.max(0, long / 2 - W * 0.55)
	const pts: [number, number][] = []
	for (let i = 0; i < n; i++) {
		const b = (i - (n - 1) / 2) * pitch
		pts.push(i % 2 === 0 ? [-half, b] : [half, b], i % 2 === 0 ? [half, b] : [-half, b])
	}
	const segs: Seg[] = []
	let total = 0
	for (let i = 0; i + 1 < pts.length; i++) {
		const [ax, ay] = pts[i]!, [bx, by] = pts[i + 1]!
		const L = Math.hypot(bx - ax, by - ay)
		segs.push({ ax, ay, bx, by, L, s0: total })
		total += L
	}
	const height = (lx: number, ly: number) => {
		const u = alongX ? lx : ly, v = alongX ? ly : lx
		let acc = 0
		for (const g of segs) {
			const dx = g.bx - g.ax, dy = g.by - g.ay
			const t = g.L > 0 ? Math.min(1, Math.max(0, ((u - g.ax) * dx + (v - g.ay) * dy) / (g.L * g.L))) : 0
			const d = Math.hypot(u - (g.ax + dx * t), v - (g.ay + dy * t))
			if (d >= W * 0.6) continue
			const s = g.s0 + g.L * t
			const f = total > 0 ? s / total : 0.5
			const flow = (1 + 0.07 * vnoise(s / 0.15, seed, seed + 30)) * (1 + 0.18 * Math.exp(-s / (W * 0.6))) * (1 - 0.25 * f ** 6)
			const r = (W / 2) * Math.sqrt(flow)
			if (d >= r) continue
			const q = d / r
			acc += (Hb * flow * Math.pow(1 - q * q, 0.6)) ** BEAD_P
		}
		return acc > 0 ? Math.pow(acc, 1 / BEAD_P) : 0
	}
	return { W, Hb, height, reach: Math.hypot(o.w, o.h) / 2 + W }
}

function dispensedDeposit(m: Builder, o: Opening, base: number, dir: number, seed: number) {
	const F = beadField(o, seed)
	const per = 2 * (o.w + o.h)
	const rays = Math.round(Math.min(128, Math.max(40, per / 0.05))), steps = 14
	const exits = new Map<number, number>()
	rayMesh(m, o, rays, steps, base, dir, F.Hb, (dx, dy, u) => {
		const key = Math.round(Math.atan2(dy, dx) * 1e6)
		let R = exits.get(key)
		if (R === undefined) {
			// the paste's edge on this ray: the last coarse step still inside, then halved down
			const step = F.W / 6
			let lo = 0
			for (let r = step; r <= F.reach; r += step) if (F.height(dx * r, dy * r) > 1e-5) lo = r
			let hi = lo + step
			for (let i = 0; i < 6; i++) {
				const mid = (lo + hi) / 2
				if (F.height(dx * mid, dy * mid) > 1e-5) lo = mid
				else hi = mid
			}
			exits.set(key, (R = hi))
		}
		const lx = dx * R * u, ly = dy * R * u
		if (u >= 1) return [lx, ly, 0]
		return [lx, ly, F.height(lx, ly) * (1 + 0.03 * vnoise(lx / 0.05, ly / 0.05, seed + 1))]
	})
}

// Where the paste sits: the pads' copper faces (top copper's upper face, bottom copper's lower face).
export interface PasteBase {
	topZ: number
	bottomZ: number
}

export function pasteBase(board: Board3d, frame: BoardFrame): PasteBase {
	const copper = board.stack.filter(l => l.kind === "copper")
	return copper.length ? { topZ: -copper[0]!.top * MM, bottomZ: -copper[copper.length - 1]!.bottom * MM } : { topZ: 0, bottomZ: -frame.thickness }
}

// The deposits' mesh, from the openings (pasteOpenings). The heavy part: run in paste.worker.ts.
export function pasteMesh(openings: Opening[], base: PasteBase, options: Partial<PasteOptions> = {}): PasteMesh {
	const { mode, thickness } = { ...PASTE_DEFAULTS, ...options }
	const m = new Builder()
	openings.forEach((o, i) => {
		const z = o.side === "top" ? base.topZ : base.bottomZ, dir = o.side === "top" ? 1 : -1
		if (mode === "dispensed") dispensedDeposit(m, o, z, dir, i + 1)
		else stencilDeposit(m, o, thickness, z, dir, i + 1)
	})
	const positions = new Float32Array(m.positions), index = new Uint32Array(m.index)
	return {
		positions,
		normals: vertexNormals(positions, index),
		colors: new Float32Array(m.colors),
		uvs: new Float32Array(m.uvs),
		index,
		deposits: openings.length,
	}
}

// Smooth normals: each vertex the sum of its triangles' (area-weighted) normals, made unit length.
function vertexNormals(p: Float32Array, index: Uint32Array): Float32Array {
	const n = new Float32Array(p.length)
	for (let t = 0; t + 2 < index.length; t += 3) {
		const a = index[t]! * 3, b = index[t + 1]! * 3, c = index[t + 2]! * 3
		const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!
		const vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!
		const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
		for (const i of [a, b, c]) (n[i] = n[i]! + nx), (n[i + 1] = n[i + 1]! + ny), (n[i + 2] = n[i + 2]! + nz)
	}
	for (let i = 0; i < n.length; i += 3) {
		const l = Math.hypot(n[i]!, n[i + 1]!, n[i + 2]!) || 1
		n[i] = n[i]! / l
		n[i + 1] = n[i + 1]! / l
		n[i + 2] = n[i + 2]! / l
	}
	return n
}

// The paste on both sides of the board, here and now (tests; the view uses the worker: paste-client.ts).
export function buildPaste(scene: PcbScene, board: Board3d, frame: BoardFrame, options: Partial<PasteOptions> = {}): PasteMesh {
	return pasteMesh(pasteOpenings(scene, frame), pasteBase(board, frame), options)
}
