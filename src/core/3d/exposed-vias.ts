// A via partly on a bare pad (its ring is enough), or with its hole partly in a solder mask opening, is not tented
// or plugged there: the mask would end in the middle of it. The 3D views show such a via open, its whole copper
// bare, on the side where that is so. For 3D only: comparing two commits is about what the files say.
import { primContains } from "../pcb/hit"
import type { PcbObject, PcbScene, Prim } from "../pcb/scene"

const CELL = 100 // mils

export function exposeVias(scene: PcbScene): PcbScene {
	const tented = scene.objects.filter(o => o.kind === "via" && o.mask && (o.mask.top === null || o.mask.bottom === null) && o.holes.length)
	if (!tented.length) return scene
	const masks = new Map<string, NonNullable<PcbObject["mask"]>>() // one object per value: an unchanged via's mask stays the same one (see drillsOf)
	const open = new Map<PcbObject, PcbObject>()
	const top = openingsAt(scene, "top"), bottom = openingsAt(scene, "bottom")
	for (const via of tented) {
		const mask = { ...via.mask! }
		if (mask.top === null && top(via)) mask.top = 0
		if (mask.bottom === null && bottom(via)) mask.bottom = 0
		if (mask.top === via.mask!.top && mask.bottom === via.mask!.bottom) continue
		const key = `${mask.top}/${mask.bottom}`
		if (!masks.has(key)) masks.set(key, known.get(key) ?? mask)
		known.set(key, masks.get(key)!)
		open.set(via, { ...via, mask: masks.get(key)! })
	}
	return open.size ? { ...scene, objects: scene.objects.map(o => open.get(o) ?? o) } : scene
}
const known = new Map<string, NonNullable<PcbObject["mask"]>>()

// Whether a via's ring meets a bare pad's copper, or its hole an opening: a pad's (its copper grown by its expansion)
// or a shape drawn on the mask.
function openingsAt(scene: PcbScene, side: "top" | "bottom"): (via: PcbObject) => boolean {
	const layer = side === "top" ? "TOPSOLDER" : "BOTTOMSOLDER"
	const cells = new Map<string, { o: PcbObject; by: number }[]>()
	for (const o of scene.objects) {
		const by = o.layer === layer ? 0 : o.kind !== "via" ? o.mask?.[side] : null
		if (by === null || by === undefined) continue
		for (let x = Math.floor((o.bbox[0] - by) / CELL); x <= Math.floor((o.bbox[2] + by) / CELL); x++)
			for (let y = Math.floor((o.bbox[1] - by) / CELL); y <= Math.floor((o.bbox[3] + by) / CELL); y++) {
				const key = `${x},${y}`, list = cells.get(key)
				if (list) list.push({ o, by })
				else cells.set(key, [{ o, by }])
			}
	}
	return via => {
		const rounds = (prims: Prim[]) => prims.flatMap(p => (p.t === "circle" ? [p] : []))
		const holes = rounds(via.holes), rings = rounds(via.prims)
		const [x0, y0, x1, y1] = via.bbox
		for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++)
			for (let cy = Math.floor(y0 / CELL); cy <= Math.floor(y1 / CELL); cy++)
				for (const { o, by } of cells.get(`${cx},${cy}`) ?? [])
					for (const p of o.prims) if (holes.some(h => meets(p, h.x, h.y, h.r + by - TOUCH)) || (o.kind === "pad" && rings.some(c => meets(p, c.x, c.y, c.r + Math.min(by, 0) - TOUCH)))) return true
		return false
	}
}
const TOUCH = 0.1 // mils: only touching the edge is not lying on it

// A disc of this radius (negative: an opening smaller than its pad) against a shape.
function meets(p: Prim, x: number, y: number, r: number): boolean {
	if (p.t !== "poly") return primContains(p, x, y, r)
	let near = Infinity
	for (const ring of p.rings)
		for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
			const x1 = ring[j]!, y1 = ring[j + 1]!, dx = ring[i]! - x1, dy = ring[i + 1]! - y1, len2 = dx * dx + dy * dy
			const t = len2 ? Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / len2)) : 0
			near = Math.min(near, Math.hypot(x - x1 - t * dx, y - y1 - t * dy))
		}
	return primContains(p, x, y, 0) ? near >= -r : near <= r
}
