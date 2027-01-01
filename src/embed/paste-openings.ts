// The board's solder paste openings for a host that plans dispensing (pnpd's Dispense tab): every SMD pad's paste
// opening (3d/paste.ts pasteOpenings: the pad grown by its paste expansion, "no paste" pads left out) and the shapes
// drawn on the paste layers, each with its part's designator. Board coordinates in mm (Altium's, not centred).
import type { PcbScene } from "../core/pcb/scene"
import { pasteOpenings, type Opening } from "../core/3d/paste"

export interface PasteOpeningOut {
	ref: string | null // the pad's part; null: a free pad or a paste-layer shape
	side: "top" | "bottom"
	x: number // centre of the opening's box in its own frame, board mm
	y: number
	w: number // that box, mm (along / across the pad's rotation)
	h: number
	angle: number // deg: the box's w side from board +X
	area: number // mm²
	poly: [number, number][] // outline, board mm
}

const FRAME = { cx: 0, cy: 0 } as Parameters<typeof pasteOpenings>[1]

function out(o: Opening, ref: string | null): PasteOpeningOut {
	const poly = o.poly.map(([x, y]) => [o.ox + x * o.ca - y * o.sa, o.oy + x * o.sa + y * o.ca] as [number, number])
	let a = 0
	for (let i = 0; i < o.poly.length; i++) {
		const [x0, y0] = o.poly[i]!, [x1, y1] = o.poly[(i + 1) % o.poly.length]!
		a += x0 * y1 - x1 * y0
	}
	return { ref, side: o.side, x: o.ox, y: o.oy, w: o.w, h: o.h, angle: (Math.atan2(o.sa, o.ca) * 180) / Math.PI, area: Math.abs(a / 2), poly }
}

export function pasteOpeningsOut(scene: PcbScene): PasteOpeningOut[] {
	const result: PasteOpeningOut[] = []
	const comps = scene.components as unknown as { designator?: string }[]
	const drawn = scene.objects.filter(o => o.layer === "TOPPASTE" || o.layer === "BOTTOMPASTE")
	for (const o of scene.objects) {
		if (o.kind !== "pad" || !o.paste) continue
		const c = typeof o.component === "number" ? comps[o.component] : undefined
		for (const op of pasteOpenings({ ...scene, objects: [o] }, FRAME)) result.push(out(op, c?.designator ?? null))
	}
	if (drawn.length) for (const op of pasteOpenings({ ...scene, objects: drawn }, FRAME)) result.push(out(op, null))
	return result
}
