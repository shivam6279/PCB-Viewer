// The parts the STEP export can leave out to keep the file light: surface-mount parts whose 3D body is
// smaller than a size every way. A part's size is its bodies' largest side: a model's own extent
// (as converted for the view), else the stored outline and height. Through-hole parts always stay
// (a pin header or a small LED is what mates with an enclosure). Pure: no three.js.
import type { PcbScene } from "../../pcb/scene"
import type { Board3d } from "../board3d"
import type { StepMesh } from "../step-mesh"

const MM = 0.0254

// Each surface-mount part's size (mm), by component index; parts with a through-hole pad or no body are
// not in it.
export function partSizes(scene: PcbScene, board: Board3d, models: ReadonlyMap<string, StepMesh | null>): Map<number, number> {
	const through = new Set<number>()
	for (const o of scene.objects) if (o.kind === "pad" && o.component !== null && o.holes.length > 0) through.add(o.component)
	const sizes = new Map<number, number>()
	for (const b of board.bodies) {
		if (b.component === null || through.has(b.component)) continue
		const mesh = b.model ? models.get(b.model) : null
		const size = mesh ? meshSize(mesh) : outlineSize(b.contour, b.height - b.standoff)
		sizes.set(b.component, Math.max(sizes.get(b.component) ?? 0, size))
	}
	return sizes
}

// The parts smaller than maxMm every way (component indexes).
export function smallParts(sizes: ReadonlyMap<number, number>, maxMm: number): Set<number> {
	const out = new Set<number>()
	for (const [i, size] of sizes) if (size < maxMm) out.add(i)
	return out
}

const meshSizes = new WeakMap<StepMesh, number>()

// A model's largest side (mm).
function meshSize(mesh: StepMesh): number {
	const known = meshSizes.get(mesh)
	if (known !== undefined) return known
	const p = mesh.positions
	const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
	for (let i = 0; i + 2 < p.length; i += 3)
		for (let k = 0; k < 3; k++) {
			lo[k] = Math.min(lo[k]!, p[i + k]!)
			hi[k] = Math.max(hi[k]!, p[i + k]!)
		}
	const size = Number.isFinite(lo[0]) ? Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!) : 0
	meshSizes.set(mesh, size)
	return size
}

// A body's stored outline (rings of x,y, mils) and height (mils): its largest side (mm).
function outlineSize(contour: number[][], height: number): number {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
	for (const ring of contour)
		for (let i = 0; i + 1 < ring.length; i += 2) {
			x0 = Math.min(x0, ring[i]!)
			x1 = Math.max(x1, ring[i]!)
			y0 = Math.min(y0, ring[i + 1]!)
			y1 = Math.max(y1, ring[i + 1]!)
		}
	return Number.isFinite(x0) ? Math.max(x1 - x0, y1 - y0, height) * MM : 0
}
