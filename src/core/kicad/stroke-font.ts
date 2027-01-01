// KiCad's stroke font (Newstroke), so KiCad sheets draw their text stroke for stroke as KiCad does. The
// glyphs (newstroke-glyphs.ts, generated from KiCad's source, GPL v2 or later) are loaded on first use.
// Glyphs are Hershey-style strings: two characters for the glyph's left and right bounds, then x,y pairs
// coded as character - 'R', " R" lifting the pen. One unit is 1/21 of the text size; y runs down with
// the baseline at 0 (after an offset of -8 units).
const SCALE = 1 / 21
const OFFSET = -8 // moves the glyph origin to the baseline
const R = 82 // 'R'
export const ITALIC_TILT = 1 / 8
const INTERLINE = 1.68 * 0.9583 // line pitch, in text heights
const OVERBAR = 1.23 // overbar height above the baseline, in text heights
const INTER_CHAR = 0.2 // the spacing a line's measured width leaves off its end, in text widths

interface Glyph {
	width: number
	strokes: [number, number][][]
}

let raw: string[] | null = null
const glyphs = new Map<number, Glyph | null>()
let loading: Promise<void> | null = null

export const fontReady = () => raw !== null

export function useFont(strings: string[]) {
	raw = strings
	glyphs.clear()
}

export function loadKicadFont(): Promise<void> {
	if (raw) return Promise.resolve()
	loading ??= import("./newstroke-glyphs").then(m => useFont(m.NEWSTROKE))
	return loading
}

function glyph(code: number): Glyph | null {
	let g = glyphs.get(code)
	if (g !== undefined) return g
	const s = raw?.[code - 32]
	g = null
	if (s && s.length >= 2) {
		const x0 = (s.charCodeAt(0) - R) * SCALE
		const x1 = (s.charCodeAt(1) - R) * SCALE
		const strokes: [number, number][][] = []
		let current: [number, number][] = []
		for (let i = 2; i + 1 < s.length; i += 2) {
			if (s[i] === " " && s[i + 1] === "R") {
				if (current.length) strokes.push(current)
				current = []
				continue
			}
			current.push([(s.charCodeAt(i) - R) * SCALE - x0, (s.charCodeAt(i + 1) - R + OFFSET) * SCALE])
		}
		if (current.length) strokes.push(current)
		g = { width: x1 - x0, strokes }
	}
	glyphs.set(code, g)
	return g
}

// KiCad's markup: ~{overbar}, _{sub}, ^{super}, {slash}-style escapes -> characters with their style.
const ESCAPES: Record<string, string> = { slash: "/", backslash: "\\", lt: "<", gt: ">", dblquote: '"', quote: "'", colon: ":", comma: ",", tab: "    ", return: "", lbrace: "{", rbrace: "}", space: " " }
interface Run {
	ch: string
	bar: boolean
	shift: 0 | 1 | -1 // superscript / subscript
}
function runs(text: string): Run[] {
	const out: Run[] = []
	const stack: ("~" | "_" | "^" | "{")[] = []
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!
		if ((ch === "~" || ch === "_" || ch === "^") && text[i + 1] === "{") {
			stack.push(ch)
			i++
			continue
		}
		if (ch === "{") {
			const end = text.indexOf("}", i)
			const name = end > i ? text.slice(i + 1, end) : ""
			if (name in ESCAPES) {
				for (const c of ESCAPES[name]!) out.push({ ch: c, bar: stack.includes("~"), shift: stack.includes("^") ? 1 : stack.includes("_") ? -1 : 0 })
				i = end
				continue
			}
			stack.push("{")
		}
		if (ch === "}" && stack.length) {
			if (stack.pop() === "{") out.push({ ch, bar: stack.includes("~"), shift: 0 })
			continue
		}
		out.push({ ch, bar: stack.includes("~"), shift: stack.includes("^") ? 1 : stack.includes("_") ? -1 : 0 })
	}
	return out
}

export interface StrokeText {
	x: number // anchor, sheet mm (y down)
	y: number
	sizeX: number // glyph width and height, mm
	sizeY: number
	rot: number // degrees, counter-clockwise on the sheet
	h: "left" | "center" | "right"
	v: "top" | "center" | "bottom"
	italic: boolean
	mirror: boolean
	thickness: number // pen width, mm (also nudges where the text sits)
}

const glyphOf = (ch: string) => glyph(ch.codePointAt(0) ?? 63) ?? glyph(63)!
const scaleOf = (r: Run) => (r.shift ? 0.8 : 1)

// A line's advance (where the next character would start), mm.
function advance(rs: Run[], sizeX: number): number {
	return rs.reduce((w, r) => w + glyphOf(r.ch).width * sizeX * scaleOf(r), 0)
}

// A line's width as laid out (its advance less the last character's spacing), mm.
export function lineWidth(text: string, sizeX: number): number {
	if (!raw) return 0
	return Math.max(0, advance(runs(text), sizeX) - INTER_CHAR * sizeX)
}

// The text as polylines in sheet mm (each a flat x,y list), laid out as KiCad lays out stroke text:
// the first baseline a text height below the anchor (less a little for the pen), shifted for vertical
// alignment by a height of 1.17 text heights (plus a pitch per extra line); left-aligned text moved
// right by the pen width / 1.52, right-aligned left by the same; turned and mirrored about the anchor.
export function strokeText(text: string, t: StrokeText): number[][] {
	if (!raw) return []
	const lines = text.split("\n")
	const pitch = t.sizeY * INTERLINE
	const height = t.sizeY * 1.17 + (lines.length - 1) * pitch
	let oy = t.sizeY - t.thickness * 0.052
	const ox = t.thickness / 1.52
	if (t.v === "center") oy -= height / 2
	else if (t.v === "bottom") oy -= height
	const a = (t.rot * Math.PI) / 180
	const c = Math.cos(a), s = Math.sin(a)
	// Relative to the anchor, before mirroring and turning; y down.
	const put = (px: number, py: number): number[] => {
		if (t.mirror) px = -px
		return [t.x + px * c + py * s, t.y - px * s + py * c]
	}
	const out: number[][] = []
	lines.forEach((line, k) => {
		const rs = runs(line)
		// Aligned on the full advance (the measured width, lineWidth, is only for text boxes).
		const width = advance(rs, t.sizeX)
		let cursor = t.h === "left" ? ox : t.h === "center" ? -width / 2 : -(width + ox)
		const base = oy + k * pitch
		let barStart: number | null = null
		const endBar = (at: number) => {
			if (barStart === null) return
			const trim = 0.1 * t.sizeX
			const y = base - OVERBAR * t.sizeY
			out.push([...put(barStart + trim, y), ...put(at - trim, y)])
			barStart = null
		}
		for (const r of rs) {
			const g = glyphOf(r.ch)
			const sx = t.sizeX * scaleOf(r), sy = t.sizeY * scaleOf(r)
			const lift = r.shift === 1 ? -sy * 0.35 : r.shift === -1 ? sy * 0.15 : 0
			if (r.bar && barStart === null) barStart = cursor
			if (!r.bar) endBar(cursor)
			for (const st of g.strokes) {
				const pts: number[] = []
				for (const [gx, gy] of st) {
					let px = gx * sx, py = gy * sy
					if (t.italic) px -= py * ITALIC_TILT
					pts.push(...put(cursor + px, base + lift + py))
				}
				out.push(pts)
			}
			cursor += g.width * sx
		}
		endBar(cursor)
	})
	return out
}

export type StrokeParams = StrokeText

const U = 1 / 0.254 // sheet units (10 mil) per mm
const r3 = (v: number) => Math.round(v * U * 1000) / 1000
const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

export function strokePathD(text: string, p: StrokeText): string {
	return strokeText(text, p)
		.map(line => {
			let d = ""
			for (let k = 0; k + 1 < line.length; k += 2) d += `${k ? "L" : "M"}${r3(line[k]!)} ${r3(line[k + 1]!)}`
			return line.length === 2 ? `${d}L${r3(line[0]!)} ${r3(line[1]!)}` : d
		})
		.join("")
}

// A text as KiCad strokes it: the strokes, and beside them the text itself, hidden (the view reads and
// rewrites it: designators per instance), with how it was laid out so it can be stroked again.
export function strokeTextSvg(text: string, p: StrokeParams, color: string): string {
	return `<text display="none" data-kt="${escape(JSON.stringify(p))}">${escape(text)}</text><path class="kt" d="${strokePathD(text, p)}" fill="none" stroke="${color}" stroke-width="${r3(p.thickness)}" stroke-linecap="round" stroke-linejoin="round"/>`
}

// After a stroked text's content changed: its strokes again.
export async function restroke(textEl: Element): Promise<void> {
	const params = textEl.getAttribute("data-kt")
	const path = textEl.nextElementSibling
	if (!params || path?.getAttribute("class") !== "kt") return
	await loadKicadFont()
	path.setAttribute("d", strokePathD(textEl.textContent ?? "", JSON.parse(params) as StrokeParams))
}
