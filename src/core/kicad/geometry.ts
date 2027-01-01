// Geometry shared by the KiCad board and schematic readers: units, KiCad's three-point arcs, and
// stroke-font text laid out the way KiCad anchors it (centred unless justified).
import { arcSteps } from "../pcb/curves"
import { strokeText, type Prim } from "../pcb/scene"

export const MILS_PER_MM = 1 / 0.0254

// A circle through three points (start, mid, end), and which way it runs from start to end
// (counter-clockwise in a y-up frame). null when the points are in a line.
export function arcThrough(sx: number, sy: number, mx: number, my: number, ex: number, ey: number): { cx: number; cy: number; r: number; a0: number; a1: number; ccw: boolean } | null {
	const d = 2 * (sx * (my - ey) + mx * (ey - sy) + ex * (sy - my))
	if (Math.abs(d) < 1e-12) return null
	const s2 = sx * sx + sy * sy, m2 = mx * mx + my * my, e2 = ex * ex + ey * ey
	const cx = (s2 * (my - ey) + m2 * (ey - sy) + e2 * (sy - my)) / d
	const cy = (s2 * (ex - mx) + m2 * (sx - ex) + e2 * (mx - sx)) / d
	const r = Math.hypot(sx - cx, sy - cy)
	const deg = (x: number, y: number) => (Math.atan2(y - cy, x - cx) * 180) / Math.PI
	const as = deg(sx, sy), am = deg(mx, my), ae = deg(ex, ey)
	const norm = (a: number) => ((a % 360) + 360) % 360
	// Counter-clockwise when the mid point lies on the CCW sweep from start to end.
	const ccw = norm(am - as) <= norm(ae - as)
	return ccw ? { cx, cy, r, a0: as, a1: as + (norm(ae - as) || 360), ccw } : { cx, cy, r, a0: ae, a1: ae + (norm(as - ae) || 360), ccw }
}

// Points along an arc from (sx, sy) about (cx, cy), sweeping `sweep` degrees (+ CCW), excluding the start.
export function arcPoints(cx: number, cy: number, sx: number, sy: number, sweep: number): number[] {
	const r = Math.hypot(sx - cx, sy - cy)
	const a0 = Math.atan2(sy - cy, sx - cx)
	const steps = Math.max(2, arcSteps(r, (sweep * Math.PI) / 180))
	const out: number[] = []
	for (let k = 1; k <= steps; k++) {
		const a = a0 + ((sweep * Math.PI) / 180) * (k / steps)
		out.push(cx + r * Math.cos(a), cy + r * Math.sin(a))
	}
	return out
}

export function circleRing(cx: number, cy: number, r: number): number[] {
	const steps = arcSteps(r, 2 * Math.PI)
	const out: number[] = []
	for (let k = 0; k < steps; k++) out.push(cx + r * Math.cos((2 * Math.PI * k) / steps), cy + r * Math.sin((2 * Math.PI * k) / steps))
	return out
}

export interface TextLayout {
	size: number // glyph height (cap height), output units
	width: number // glyph width, output units
	thickness: number // pen width, output units
	rot: number // degrees CCW
	h: "left" | "center" | "right"
	v: "top" | "center" | "bottom"
	mirror: boolean
	lineSpacing?: number // in glyph heights, default 1.62
}

// Stroke text anchored at (x, y) in a y-up frame, as KiCad places it: the anchor is the text block's
// centre unless justified, lines stacked downwards.
export function layoutStrokeText(text: string, x: number, y: number, t: TextLayout): Prim[] {
	const lines = text.split("\n")
	const spacing = t.size * (t.lineSpacing ?? 1.62)
	const height = t.size / 0.82 // strokeText's cap height is 0.82 of the height it is given
	const out: Prim[] = []
	const a = (t.rot * Math.PI) / 180
	const c = Math.cos(a), s = Math.sin(a)
	const blockHeight = t.size + spacing * (lines.length - 1)
	// The first line's baseline, below the anchor, before turning.
	const top = t.v === "top" ? 0 : t.v === "bottom" ? blockHeight : blockHeight / 2
	lines.forEach((raw, k) => {
		const { text: line, overbars } = parseMarkup(raw)
		if (!line) return
		const segs = strokeText(line, 0, 0, height, t.thickness, 0, false)
		// Overbars: a stroke above the marked characters.
		const right = (n: number) => {
			let m = 0
			for (const p of strokeText(line.slice(0, n), 0, 0, height, t.thickness, 0, false)) if (p.t === "seg") m = Math.max(m, p.x1, p.x2)
			return m
		}
		for (const [from, to] of overbars) {
			const barY = t.size * 1.15 + t.thickness
			segs.push({ t: "seg", x1: from > 0 ? right(from) + t.thickness : t.thickness / 2, y1: barY, x2: right(to), y2: barY, w: t.thickness })
		}
		let x0 = Infinity, x1 = -Infinity
		for (const p of segs) if (p.t === "seg") (x0 = Math.min(x0, p.x1, p.x2)), (x1 = Math.max(x1, p.x1, p.x2))
		if (!Number.isFinite(x0)) return
		// Glyph width: the font's natural width scaled to the requested width/height ratio.
		const sx = t.size > 0 ? t.width / t.size : 1
		const w = (x1 + x0) * sx // the stroke font starts half a pen in
		const dx = t.h === "left" ? 0 : t.h === "right" ? -w : -w / 2
		const dy = top - t.size - spacing * k
		const place = (px: number, py: number): [number, number] => {
			let lx = px * sx + dx
			const ly = py + dy - t.thickness / 2
			if (t.mirror) lx = -lx
			return [x + lx * c - ly * s, y + lx * s + ly * c]
		}
		for (const p of segs) {
			if (p.t !== "seg") continue
			const [ax, ay] = place(p.x1, p.y1)
			const [bx, by] = place(p.x2, p.y2)
			out.push({ t: "seg", x1: ax, y1: ay, x2: bx, y2: by, w: p.w })
		}
	})
	return out
}

const ESCAPES: Record<string, string> = { slash: "/", backslash: "\\", lt: "<", gt: ">", dblquote: '"', quote: "'", colon: ":", comma: ",", tab: "    ", return: "", lbrace: "{", rbrace: "}", brace: "{", space: " " }

// KiCad's text markup: ~{overbar}, ^{superscript}, _{subscript} (drawn as plain text), {slash}-style escapes.
export function parseMarkup(raw: string): { text: string; overbars: [number, number][] } {
	let text = ""
	const overbars: [number, number][] = []
	const stack: { kind: string; start: number }[] = []
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i]!
		if ((ch === "~" || ch === "^" || ch === "_") && raw[i + 1] === "{") {
			stack.push({ kind: ch, start: text.length })
			i++
		} else if (ch === "{") {
			const end = raw.indexOf("}", i)
			const name = end > i ? raw.slice(i + 1, end) : ""
			if (name in ESCAPES) {
				text += ESCAPES[name]
				i = end
			} else {
				text += ch
				stack.push({ kind: "{", start: text.length })
			}
		} else if (ch === "}" && stack.length) {
			const open = stack.pop()!
			if (open.kind === "~" && text.length > open.start) overbars.push([open.start, text.length])
			if (open.kind === "{") text += ch
		} else text += ch
	}
	return { text, overbars }
}
