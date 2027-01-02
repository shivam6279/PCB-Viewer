// A STEP face the converter meshed badly, drawn again from the file's own surface. OpenCascade's mesher loses the middle of a
// long thin tube (a bond wire swept as one B-spline face: whole at both ends, in between only slivers along its seam), whatever
// fineness it is asked for. Such a face is found by its slivers, matched to a surface of the file by where its corners lie (not
// by order: a mesh on no such surface, as a part placed elsewhere in an assembly, is left as it is), and cut over the surface's
// whole extent. Only faces that are their whole surface: bounded by the seam and the two ends. Pure.
import { parseStepEntities } from "./step-styles"

// A mesh as occt-import-js returns it
export interface ReadMesh {
	attributes: { position: { array: number[] }; normal?: { array: number[] } }
	index: { array: number[] }
	brep_faces: { first: number; last: number; color: number[] | null }[]
	[key: string]: unknown
}

const ANGLE = 0.2 // radians a side may turn by, as the converter is asked
const SLIVER = 1e-4 // twice a triangle's area over its longest side squared, below which it is a line
const UNITS = [1, 25.4, 1000, 10] // mm to one of the file's lengths: mm, inch, m, cm

interface Surface {
	du: number
	dv: number
	ku: number[]
	kv: number[]
	poles: number[][][] // [u][v] -> x, y, z, weight
	grids: Map<number, Grid | null>
}
interface Grid {
	nu: number // points each way
	nv: number
	p: Float64Array
	n: Float64Array
	lo: number[]
	hi: number[]
	step: number // the longest way from a point to the next
	area: number
}

const list = (s: string) => s.replace(/[()\s]/g, "").split(",").filter(Boolean)

// The file's B-spline surfaces that a face covers whole: one bound of four edges, one of them (the seam) run both ways.
function wholeSurfaces(text: string): Surface[] {
	const e = parseStepEntities(text)
	const refs = (id: number) => [...(e.get(id)?.args ?? "").matchAll(/#(\d+)/g)].map(m => Number(m[1]))
	const out: Surface[] = []
	const seen = new Set<number>()
	for (const [, face] of e) {
		if (face.type !== "ADVANCED_FACE" && face.type !== "FACE_SURFACE") continue
		const r = [...face.args.matchAll(/#(\d+)/g)].map(m => Number(m[1]))
		if (r.length !== 2) continue // (one bound, one surface)
		const [bound, surface] = r as [number, number]
		const loop = refs(bound)[0]
		if (loop === undefined || e.get(loop)?.type !== "EDGE_LOOP") continue
		const curves = refs(loop).map(o => refs(o).at(-1))
		if (curves.length !== 4 || new Set(curves).size !== 3 || seen.has(surface)) continue
		seen.add(surface)
		const s = e.get(surface)
		if (!s || !/B_SPLINE_SURFACE/.test(s.type === "COMPLEX" ? s.args : s.type)) continue
		const a = s.args.replace(/\s+/g, "")
		const m =
			/(?:B_SPLINE_SURFACE\(|^'[^']*',)(\d+),(\d+),\(((?:\((?:#\d+,?)+\),?)+)\),[^()]*?(?:\)B_SPLINE_SURFACE_WITH_KNOTS\(|,)\(([\d,]+)\),\(([\d,]+)\),\(([-\d.,E+]+)\),\(([-\d.,E+]+)\)/.exec(a)
		if (!m) continue
		const du = Number(m[1]), dv = Number(m[2])
		const spread = (knots: string, mults: string) => {
			const k = list(knots).map(Number), n = list(mults).map(Number)
			return k.flatMap((v, i) => Array<number>(n[i] ?? 0).fill(v))
		}
		const ku = spread(m[6]!, m[4]!), kv = spread(m[7]!, m[5]!)
		const weights = /RATIONAL_B_SPLINE_SURFACE\(\(((?:\([-\d.,E+]+\),?)+)\)\)/.exec(a)?.[1]
		const w = weights?.split("),(").map(row => list(row).map(Number))
		const poles = m[3]!.split("),(").map((row, i) =>
			list(row).map((ref, j) => {
				const c = list(e.get(Number(ref.slice(1)))?.args.replace(/^\s*'[^']*'\s*,/, "") ?? "").map(Number)
				return [c[0]!, c[1]!, c[2]!, w?.[i]?.[j] ?? 1]
			}),
		)
		const nu = poles.length, nv = poles[0]?.length ?? 0
		if (ku.length !== nu + du + 1 || kv.length !== nv + dv + 1 || poles.some(row => row.length !== nv || row.some(c => c.some(x => !Number.isFinite(x))))) continue
		out.push({ du, dv, ku, kv, poles, grids: new Map() })
	}
	return out
}

// The B-spline basis at t: one weight per pole.
function basis(knots: number[], degree: number, count: number, t: number) {
	const N = new Float64Array(count + degree)
	const end = knots[count]!
	for (let i = 0; i < count + degree; i++) N[i] = (t >= knots[i]! && t < knots[i + 1]!) || (t >= end && knots[i]! < end && knots[i + 1]! >= end) ? 1 : 0
	for (let p = 1; p <= degree; p++)
		for (let i = 0; i < count + degree - p; i++) {
			const a = knots[i + p]! - knots[i]!, b = knots[i + p + 1]! - knots[i + 1]!
			N[i] = (a > 0 ? ((t - knots[i]!) / a) * N[i]! : 0) + (b > 0 ? ((knots[i + p + 1]! - t) / b) * N[i + 1]! : 0)
		}
	return N.subarray(0, count)
}

// The surface cut into a grid over its whole extent, in mm: as many sides each way as its turning asks for.
function gridOf(s: Surface, unit: number): Grid | null {
	if (s.grids.has(unit)) return s.grids.get(unit)!
	const nu0 = s.poles.length, nv0 = s.poles[0]!.length
	const u0 = s.ku[s.du]!, u1 = s.ku[nu0]!, v0 = s.kv[s.dv]!, v1 = s.kv[nv0]!
	const sample = (nu: number, nv: number) => {
		const p = new Float64Array(nu * nv * 3)
		const bu = Array.from({ length: nu }, (_, i) => basis(s.ku, s.du, nu0, u0 + ((u1 - u0) * i) / (nu - 1)))
		const bv = Array.from({ length: nv }, (_, j) => basis(s.kv, s.dv, nv0, v0 + ((v1 - v0) * j) / (nv - 1)))
		for (let i = 0; i < nu; i++)
			for (let j = 0; j < nv; j++) {
				let x = 0, y = 0, z = 0, w = 0
				for (let a = 0; a < nu0; a++) {
					const ka = bu[i]![a]!
					if (!ka) continue
					for (let b = 0; b < nv0; b++) {
						const k = ka * bv[j]![b]! * s.poles[a]![b]![3]!
						if (!k) continue
						const c = s.poles[a]![b]!
						x += k * c[0]!
						y += k * c[1]!
						z += k * c[2]!
						w += k
					}
				}
				p.set([(x / w) * unit, (y / w) * unit, (z / w) * unit], (i * nv + j) * 3)
			}
		return p
	}
	// How many sides: by the most any line of the grid turns, each way
	const T = 33, rough = sample(T, T)
	const turn = (along: boolean) => {
		let most = 0
		for (let line = 0; line < T; line += 4) {
			let sum = 0
			for (let k = 1; k < T - 1; k++) {
				const at = (q: number) => (along ? line * T + q : q * T + line) * 3
				const a = at(k - 1), b = at(k), c = at(k + 1)
				const d = [rough[b]! - rough[a]!, rough[b + 1]! - rough[a + 1]!, rough[b + 2]! - rough[a + 2]!], f = [rough[c]! - rough[b]!, rough[c + 1]! - rough[b + 1]!, rough[c + 2]! - rough[b + 2]!]
				const l = Math.hypot(...d) * Math.hypot(...f)
				if (l > 0) sum += Math.acos(Math.max(-1, Math.min(1, (d[0]! * f[0]! + d[1]! * f[1]! + d[2]! * f[2]!) / l)))
			}
			most = Math.max(most, sum)
		}
		return Math.max(2, Math.min(256, Math.ceil(most / ANGLE))) + 1
	}
	const nv = turn(true), nu = turn(false), p = sample(nu, nv), n = new Float64Array(p.length)
	const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
	let step = 0, area = 0
	const at = (i: number, j: number) => (i * nv + j) * 3
	const closed = (a: number, b: number) => Math.hypot(p[a]! - p[b]!, p[a + 1]! - p[b + 1]!, p[a + 2]! - p[b + 2]!) < 1e-9 * unit + 1e-12
	const closedU = closed(at(0, 0), at(nu - 1, 0)) && closed(at(0, nv - 1), at(nu - 1, nv - 1)), closedV = closed(at(0, 0), at(0, nv - 1)) && closed(at(nu - 1, 0), at(nu - 1, nv - 1))
	for (let i = 0; i < nu; i++)
		for (let j = 0; j < nv; j++) {
			const q = at(i, j)
			for (let x = 0; x < 3; x++) {
				lo[x] = Math.min(lo[x]!, p[q + x]!)
				hi[x] = Math.max(hi[x]!, p[q + x]!)
			}
			// (across a seam: the neighbours on its other side)
			const ia = i > 0 ? i - 1 : closedU ? nu - 2 : 0, ib = i < nu - 1 ? i + 1 : closedU ? 1 : nu - 1
			const ja = j > 0 ? j - 1 : closedV ? nv - 2 : 0, jb = j < nv - 1 ? j + 1 : closedV ? 1 : nv - 1
			const a = at(ia, j), b = at(ib, j), c = at(i, ja), d = at(i, jb)
			const du = [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!], dv = [p[d]! - p[c]!, p[d + 1]! - p[c + 1]!, p[d + 2]! - p[c + 2]!]
			const x = [du[1]! * dv[2]! - du[2]! * dv[1]!, du[2]! * dv[0]! - du[0]! * dv[2]!, du[0]! * dv[1]! - du[1]! * dv[0]!], l = Math.hypot(...x) || 1
			n.set([x[0]! / l, x[1]! / l, x[2]! / l], q)
			if (i < nu - 1 && j < nv - 1) {
				const e = at(i + 1, j), f = at(i, j + 1), g = at(i + 1, j + 1)
				step = Math.max(step, Math.hypot(p[g]! - p[q]!, p[g + 1]! - p[q + 1]!, p[g + 2]! - p[q + 2]!), Math.hypot(p[e]! - p[f]!, p[e + 1]! - p[f + 1]!, p[e + 2]! - p[f + 2]!))
				area += triangle(p, q, e, g) + triangle(p, q, g, f)
			}
		}
	const grid = area > 0 && Number.isFinite(area) ? { nu, nv, p, n, lo, hi, step, area } : null
	s.grids.set(unit, grid)
	return grid
}

function triangle(p: ArrayLike<number>, a: number, b: number, c: number) {
	const u = [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!], v = [p[c]! - p[a]!, p[c + 1]! - p[a + 1]!, p[c + 2]! - p[a + 2]!]
	return Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2
}

// The faces of these meshes that have collapsed, drawn again in place. text: the file, or how to get it (asked for only when a
// face looks wrong). Gives how many faces were drawn again.
export function repairFaces(meshes: ReadMesh[], text: string | (() => string)): number {
	let surfaces: Surface[] | null = null
	let done = 0
	for (const m of meshes) {
		const faces = m.brep_faces ?? []
		for (let fi = 0; fi < faces.length; fi++) {
			const f = faces[fi]!, p = m.attributes.position.array, ix = m.index.array
			// Collapsed: some of its triangles are lines
			let slivers = 0, area = 0
			const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
			for (let t = f.first; t <= f.last; t++) {
				const a = ix[t * 3]! * 3, b = ix[t * 3 + 1]! * 3, c = ix[t * 3 + 2]! * 3
				const A = triangle(p, a, b, c)
				const long = Math.max(Math.hypot(p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!), Math.hypot(p[c]! - p[b]!, p[c + 1]! - p[b + 1]!, p[c + 2]! - p[b + 2]!), Math.hypot(p[a]! - p[c]!, p[a + 1]! - p[c + 1]!, p[a + 2]! - p[c + 2]!))
				if (2 * A < SLIVER * long * long) slivers++
				area += A
				for (const q of [a, b, c])
					for (let x = 0; x < 3; x++) {
						lo[x] = Math.min(lo[x]!, p[q + x]!)
						hi[x] = Math.max(hi[x]!, p[q + x]!)
					}
			}
			if (slivers < 2) continue
			surfaces ??= wholeSurfaces(typeof text === "string" ? text : text())
			const size = Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!)
			let found: Grid | null = null
			search: for (const s of surfaces)
				for (const unit of UNITS) {
					const g = gridOf(s, unit)
					if (!g || area > 0.9 * g.area) continue
					// (the same place and size, then its corners on the surface)
					if ([0, 1, 2].some(x => Math.abs(g.lo[x]! - lo[x]!) > 0.05 * size + g.step || Math.abs(g.hi[x]! - hi[x]!) > 0.05 * size + g.step)) continue
					const corners = new Set<number>()
					for (let t = f.first; t <= f.last; t++) for (let c = 0; c < 3; c++) corners.add(ix[t * 3 + c]!)
					const all = [...corners], every = Math.max(1, Math.floor(all.length / 48))
					let on = true
					for (let k = 0; k < all.length && on; k += every) {
						const q = all[k]! * 3
						let near = Infinity
						for (let o = 0; o < g.p.length; o += 3) near = Math.min(near, (g.p[o]! - p[q]!) ** 2 + (g.p[o + 1]! - p[q + 1]!) ** 2 + (g.p[o + 2]! - p[q + 2]!) ** 2)
						on = Math.sqrt(near) <= g.step
					}
					if (on) {
						found = g
						break search
					}
				}
			if (!found) continue
			redraw(m, fi, found)
			done++
		}
	}
	return done
}

// A face's triangles replaced by the grid's, facing as the old ones did.
function redraw(m: ReadMesh, fi: number, g: Grid) {
	const p = m.attributes.position.array, n = m.attributes.normal?.array, ix = m.index.array, f = m.brep_faces[fi]!
	// Which way out: as the old corners' normals, each against the grid's nearest
	let agree = 0
	if (n)
		for (let t = f.first; t <= f.last; t += Math.max(1, Math.floor((f.last - f.first + 1) / 32))) {
			const q = ix[t * 3]! * 3
			let near = Infinity, at = 0
			for (let o = 0; o < g.p.length; o += 3) {
				const d = (g.p[o]! - p[q]!) ** 2 + (g.p[o + 1]! - p[q + 1]!) ** 2 + (g.p[o + 2]! - p[q + 2]!) ** 2
				if (d < near) {
					near = d
					at = o
				}
			}
			agree += Math.sign(g.n[at]! * n[q]! + g.n[at + 1]! * n[q + 1]! + g.n[at + 2]! * n[q + 2]!)
		}
	const flip = agree < 0
	const first = p.length / 3
	for (let k = 0; k < g.p.length; k++) {
		p.push(g.p[k]!)
		n?.push(flip ? -g.n[k]! : g.n[k]!)
	}
	const tris: number[] = []
	for (let i = 0; i < g.nu - 1; i++)
		for (let j = 0; j < g.nv - 1; j++) {
			const a = first + i * g.nv + j, b = a + g.nv, c = b + 1, d = a + 1
			if (flip) tris.push(a, c, b, a, d, c)
			else tris.push(a, b, c, a, c, d)
		}
	const was = f.last - f.first + 1, now = tris.length / 3
	ix.splice(f.first * 3, was * 3, ...tris)
	f.last = f.first + now - 1
	for (const other of m.brep_faces)
		if (other !== f && other.first > f.first) {
			other.first += now - was
			other.last += now - was
		}
}
