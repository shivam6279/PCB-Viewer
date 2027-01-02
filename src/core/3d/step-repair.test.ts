import { describe, expect, it } from "vitest"
import { repairFaces, type ReadMesh } from "./step-repair"

// A bent tube of square section as one B-spline face (degree 1 both ways: flat between its poles), closed by its seam, and a cap after it.
const RING = [
	[1, 1],
	[-1, 1],
	[-1, -1],
	[1, -1],
	[1, 1],
]
const PATH = [
	[0, 0, 0],
	[0, 0, 10],
	[0, 6, 18],
]
const pole = (i: number, j: number) => [RING[i]![0]! + PATH[j]![0]!, RING[i]![1]! + PATH[j]![1]!, PATH[j]![2]!]
function stepText(scale = 1) {
	const lines: string[] = []
	let id = 100
	const rows: string[] = []
	for (let i = 0; i < 5; i++) {
		const row: string[] = []
		for (let j = 0; j < 3; j++) {
			lines.push(`#${++id} = CARTESIAN_POINT('',(${pole(i, j).map(v => v / scale).join(",")}));`)
			row.push("#" + id)
		}
		rows.push(`(${row.join(",")})`)
	}
	return `ISO-10303-21;
DATA;
#1 = ADVANCED_FACE('',(#2),#10,.T.);
#2 = FACE_BOUND('',#3,.T.);
#3 = EDGE_LOOP('',(#4,#5,#6,#7));
#4 = ORIENTED_EDGE('',*,*,#20,.T.);
#5 = ORIENTED_EDGE('',*,*,#21,.T.);
#6 = ORIENTED_EDGE('',*,*,#22,.F.);
#7 = ORIENTED_EDGE('',*,*,#21,.F.);
#10 = B_SPLINE_SURFACE_WITH_KNOTS('',1,1,(
  ${rows.join(",\n  ")}),.UNSPECIFIED.,.T.,.F.,.F.,(2,1,1,1,2),(2,1,2),(0.,1.,2.,3.,4.),(0.,1.,2.),.UNSPECIFIED.);
${lines.join("\n")}
ENDSEC;
END-ISO-10303-21;
`
}

// The tube as a converter may return it: whole near its ends, in between only slivers along the seam. With a cap as a second face.
function broken(): ReadMesh {
	const position: number[] = [], normal: number[] = [], index: number[] = []
	const at = (i: number, t: number) => {
		// (t: 0..1 along the first leg, 1..2 along the second)
		const k = Math.max(0, t - 1), j = t > 1 ? 1 : 0, l = t > 1 ? k : t
		position.push(RING[i]![0]!, RING[i]![1]! + l * (PATH[j + 1]![1]! - PATH[j]![1]!) + PATH[j]![1]!, PATH[j]![2]! + l * (PATH[j + 1]![2]! - PATH[j]![2]!))
		const n = Math.hypot(RING[i]![0]!, RING[i]![1]!)
		normal.push(RING[i]![0]! / n, RING[i]![1]! / n, 0)
		return position.length / 3 - 1
	}
	const band = (t0: number, t1: number) => {
		for (let i = 0; i < 4; i++) {
			const a = at(i, t0), b = at(i + 1, t0), c = at(i + 1, t1), d = at(i, t1)
			index.push(a, b, c, a, c, d)
		}
	}
	band(0, 0.1)
	band(1.9, 2)
	// (slivers: three corners on the seam)
	const s = [at(0, 0.1), at(0, 1), at(0, 1.9)]
	index.push(s[0]!, s[1]!, s[1]!, s[1]!, s[2]!, s[2]!)
	const tube = index.length / 3
	// the cap under it
	const c = [at(0, 0), at(1, 0), at(2, 0), at(3, 0)]
	index.push(c[0]!, c[2]!, c[1]!, c[0]!, c[3]!, c[2]!)
	return {
		attributes: { position: { array: position }, normal: { array: normal } },
		index: { array: index },
		brep_faces: [
			{ first: 0, last: tube - 1, color: null },
			{ first: tube, last: tube + 1, color: [1, 0, 0] },
		],
	}
}

function area(m: ReadMesh, face: number) {
	const p = m.attributes.position.array, ix = m.index.array, f = m.brep_faces[face]!
	let sum = 0
	for (let t = f.first; t <= f.last; t++) {
		const [a, b, c] = [ix[t * 3]! * 3, ix[t * 3 + 1]! * 3, ix[t * 3 + 2]! * 3]
		const u = [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!], v = [p[c]! - p[a]!, p[c + 1]! - p[a + 1]!, p[c + 2]! - p[a + 2]!]
		sum += Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2
	}
	return sum
}
// (four walls 2 wide and 10 long on the first leg; on the second, which leans, two of 16 and two of 20)
const WHOLE = 4 * 2 * 10 + 2 * 16 + 2 * 20

describe("repairFaces", () => {
	it("draws a tube again from the file's surface when its mesh has lost the middle", () => {
		const m = broken()
		expect(area(m, 0)).toBeLessThan(0.2 * WHOLE)
		expect(repairFaces([m], stepText())).toBe(1)
		expect(area(m, 0)).toBeGreaterThan(0.97 * WHOLE)
		expect(area(m, 0)).toBeLessThan(1.03 * WHOLE)
		// the face after it: the same triangles, at their new place
		const cap = m.brep_faces[1]!
		expect(cap.first).toBe(m.brep_faces[0]!.last + 1)
		expect(cap.color).toEqual([1, 0, 0])
		expect(area(m, 1)).toBeCloseTo(4)
		expect(cap.last * 3 + 3).toBe(m.index.array.length)
		expect(m.attributes.normal!.array.length).toBe(m.attributes.position.array.length)
	})

	it("faces the new triangles as the old ones: outwards", () => {
		const m = broken()
		repairFaces([m], stepText())
		const p = m.attributes.position.array, n = m.attributes.normal!.array, ix = m.index.array, f = m.brep_faces[0]!
		let out = 0, all = 0
		for (let t = f.first; t <= f.last; t++) {
			const [a, b, c] = [ix[t * 3]! * 3, ix[t * 3 + 1]! * 3, ix[t * 3 + 2]! * 3]
			if (p[a + 2]! > 9 || p[b + 2]! > 9 || p[c + 2]! > 9) continue // (the first leg: straight up, so out is away from its axis)
			const u = [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!], v = [p[c]! - p[a]!, p[c + 1]! - p[a + 1]!]
			const nz = [u[1]! * (p[c + 2]! - p[a + 2]!) - (p[b + 2]! - p[a + 2]!) * v[1]!, (p[b + 2]! - p[a + 2]!) * v[0]! - u[0]! * (p[c + 2]! - p[a + 2]!)]
			const mid = [(p[a]! + p[b]! + p[c]!) / 3, (p[a + 1]! + p[b + 1]! + p[c + 1]!) / 3]
			all++
			if (nz[0]! * mid[0]! + nz[1]! * mid[1]! > 0 && n[a]! * p[a]! + n[a + 1]! * p[a + 1]! > 0) out++
		}
		expect(all).toBeGreaterThan(0)
		expect(out).toBe(all)
	})

	it("takes the file's lengths in its own unit", () => {
		const m = broken()
		expect(repairFaces([m], stepText(25.4))).toBe(1)
		expect(area(m, 0)).toBeGreaterThan(0.97 * WHOLE)
	})

	it("leaves a mesh that is not on the file's surface as it is (a part placed elsewhere)", () => {
		const m = broken()
		const p = m.attributes.position.array
		for (let k = 0; k < p.length; k += 3) p[k] = p[k]! + 40
		const was = JSON.stringify(m)
		expect(repairFaces([m], stepText())).toBe(0)
		expect(JSON.stringify(m)).toBe(was)
	})

	it("leaves a whole face alone, and does not read the file for it", () => {
		const m = broken()
		m.index.array.splice(48, 6) // (the slivers)
		m.brep_faces[0]!.last -= 2
		m.brep_faces[1]!.first -= 2
		m.brep_faces[1]!.last -= 2
		const was = JSON.stringify(m)
		let read = false
		expect(repairFaces([m], () => ((read = true), stepText()))).toBe(0)
		expect(read).toBe(false)
		expect(JSON.stringify(m)).toBe(was)
	})
})
