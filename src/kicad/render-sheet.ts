// .kicad_sch -> SVG for the schematic view and the PDF, in the same shape as the other sheets: one
// <g data-i data-k data-o> per drawn object, tagged with the record kinds the view knows (1 part, 2 pin,
// 15 sheet symbol, 16 sheet entry, 17 power / global label, 18 port, 25 net label, 26 bus, 27 wire,
// 34 designator, 41 other field...), drawn in sheet units of 10 mil (mm / 0.254), y down.
import type { SheetRenderOptions } from "../parse/altium"
import { escapeXml } from "../sch/render/svg-utils"
import { arcThrough } from "./geometry"
import { drawingSheetSvg } from "./drawing-sheet"
import { expandBusName } from "../model/connectivity"
import { fontReady, lineWidth, loadKicadFont, strokeTextSvg, type StrokeParams } from "./stroke-font"
import { libPin, place, propertyValue, unitItems, type Item, type LibSymbol, type Placement, type SheetModel } from "./schematic"
import { atom, atoms, child, children, field, flag, nodes, num, type SNode } from "./sexpr"

const U = 1 / 0.254 // sheet units per mm
const u = (mm: number) => Math.round(mm * U * 1000) / 1000
const f = (v: number) => String(Math.round(v * 1000) / 1000)

// KiCad's default schematic colours.
const C = {
	paper: "#f5f4ef",
	wire: "#009600",
	bus: "#000084",
	junction: "#009600",
	noConnect: "#000084",
	label: "#0f0f0f",
	global: "#840000",
	hier: "#725600",
	netclass: "#484848",
	pin: "#840000",
	pinName: "#006464",
	pinNumber: "#a90000",
	reference: "#006464",
	value: "#006464",
	field: "#840084",
	body: "#840000",
	bodyFill: "#ffffc2",
	sheet: "#840000",
	sheetName: "#006464",
	sheetFile: "#725600",
	sheetPin: "#006464",
	note: "#0000c2",
	frame: "#840000",
}

const DEFAULT_LINE = 0.1524 // mm
const FONT = "KiCad Font, Arial, Helvetica, sans-serif"
// Text size (KiCad's glyph height) -> SVG font size, and the width of a character on average.
const EM = 1.36
const CHAR_W = 0.78

// ---- text ----

// KiCad's markup as SVG: ~{overbar}, _{subscript}, ^{superscript}, {slash}-style escapes.
const ESCAPES: Record<string, string> = { slash: "/", backslash: "\\", lt: "<", gt: ">", dblquote: '"', quote: "'", colon: ":", comma: ",", tab: " ", return: "", lbrace: "{", rbrace: "}", space: " " }
export function markupSvg(text: string): string {
	let out = ""
	const stack: string[] = []
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!
		if ((ch === "~" || ch === "_" || ch === "^") && text[i + 1] === "{") {
			out += ch === "~" ? `<tspan text-decoration="overline">` : `<tspan baseline-shift="${ch === "_" ? "sub" : "super"}" font-size="70%">`
			stack.push("tspan")
			i++
		} else if (ch === "{") {
			const end = text.indexOf("}", i)
			const name = end > i ? text.slice(i + 1, end) : ""
			if (name in ESCAPES) {
				out += escapeXml(ESCAPES[name]!)
				i = end
			} else {
				out += "{"
				stack.push("{")
			}
		} else if (ch === "}" && stack.length) {
			out += stack.pop() === "tspan" ? "</tspan>" : "}"
		} else out += escapeXml(ch)
	}
	while (stack.length) out += stack.pop() === "tspan" ? "</tspan>" : ""
	return out
}

// The text a reader sees (for measuring): markup taken out.
const plain = (text: string) => text.replace(/[~_^]\{([^}]*)\}/g, "$1").replace(/\{(slash|backslash|lt|gt|dblquote|quote|colon|comma|space)\}/g, "x")
const textWidth = (text: string, size: number) =>
	fontReady() ? Math.max(...text.split("\n").map(l => lineWidth(l, size))) : Math.max(...plain(text).split("\n").map(l => l.length)) * size * CHAR_W

interface Font {
	size: number // mm, glyph height
	width?: number // mm, glyph width (the height when not given)
	thickness?: number // mm, pen width
	bold: boolean
	italic: boolean
	color?: string
	face?: string
}

function fontOf(n: SNode | undefined, fallback = 1.27): Font {
	const font = child(child(n, "effects"), "font")
	const size = child(font, "size")
	const color = child(font, "color")
	const rgba = atoms(color).map(Number)
	const h = num(size, 0, fallback) || fallback
	return {
		size: h,
		width: num(size, 1, h) || h,
		thickness: num(child(font, "thickness"), 0, 0) || undefined,
		bold: flag(font, "bold"),
		italic: flag(font, "italic"),
		color: rgba.length >= 3 && rgba[3] !== 0 ? `rgb(${rgba[0]},${rgba[1]},${rgba[2]})` : undefined,
		face: field(font, "face"),
	}
}

const hidden = (n: SNode | undefined) => flag(n, "hide") || flag(child(n, "effects"), "hide")

// A <text>: anchored at (x, y) mm, "h" start/middle/end, "v" top/middle/bottom, turned `rot` degrees counter-clockwise on the sheet.
function text(content: string, x: number, y: number, font: Font, color: string, h: "start" | "middle" | "end", v: "top" | "middle" | "bottom", rot = 0, extra = ""): string {
	if (fontReady()) {
		const params: StrokeParams = {
			x, y, sizeX: font.width ?? font.size, sizeY: font.size, rot,
			h: h === "start" ? "left" : h === "end" ? "right" : "center",
			v: v === "top" ? "top" : v === "bottom" ? "bottom" : "center",
			italic: font.italic, mirror: false,
			thickness: penOf(font),
		}
		return strokeTextSvg(content, params, font.color ?? color)
	}
	const lines = content.split("\n")
	const size = u(font.size * EM)
	const line = u(font.size * 1.62)
	const baseline = v === "top" ? "hanging" : v === "middle" ? "central" : "alphabetic"
	// Several lines stack downwards from the anchor's line; centred or bottom text moves up to fit.
	const shift = v === "top" ? 0 : v === "middle" ? -((lines.length - 1) * line) / 2 : -(lines.length - 1) * line
	const transform = rot ? ` transform="rotate(${f(-rot)} ${f(u(x))} ${f(u(y))})"` : ""
	const attrs = `font-family="${escapeXml(font.face ? `${font.face}, ${FONT}` : FONT)}" font-size="${f(size)}"${font.bold ? ` font-weight="bold"` : ""}${font.italic ? ` font-style="italic"` : ""} fill="${font.color ?? color}" text-anchor="${h}" dominant-baseline="${baseline}"${transform}${extra}`
	if (lines.length === 1) return `<text x="${f(u(x))}" y="${f(u(y))}" ${attrs}>${markupSvg(content)}</text>`
	const spans = lines.map((l, k) => `<tspan x="${f(u(x))}" y="${f(u(y) + shift + k * line)}">${markupSvg(l)}</tspan>`).join("")
	return `<text ${attrs}>${spans}</text>`
}

type HJ = "left" | "center" | "right"
type VJ = "top" | "center" | "bottom"
function justifyOf(n: SNode | undefined): { h: HJ; v: VJ; mirror: boolean } {
	const j = atoms(child(child(n, "effects"), "justify"))
	return { h: j.includes("left") ? "left" : j.includes("right") ? "right" : "center", v: j.includes("top") ? "top" : j.includes("bottom") ? "bottom" : "center", mirror: j.includes("mirror") }
}
const anchorOf = (h: HJ) => (h === "left" ? "start" : h === "right" ? "end" : "middle")
const baselineOf = (v: VJ) => (v === "top" ? "top" : v === "bottom" ? "bottom" : "middle")

// A free text (notes, sheet texts): at its position, justified, 0 or 90 degrees.
function freeText(n: SNode, color: string): string {
	const at = child(n, "at")
	const { h, v } = justifyOf(n)
	const content = atom(n) ?? ""
	return text(content, num(at, 0), num(at, 1), fontOf(n), color, anchorOf(h), baselineOf(v), num(at, 2) % 180 === 90 ? 90 : 0)
}

// ---- shapes ----

function stroke(n: SNode, color: string, fallback = DEFAULT_LINE): { width: number; color: string; dash: string } {
	const s = child(n, "stroke")
	const w = num(child(s, "width"), 0, 0) || num(child(n, "width"), 0, 0) || fallback
	const rgba = atoms(child(s, "color")).map(Number)
	const c = rgba.length >= 3 && (rgba[0] || rgba[1] || rgba[2] || rgba[3]) ? `rgb(${rgba[0]},${rgba[1]},${rgba[2]})` : color
	const type = field(s, "type") ?? "default"
	const dash = type === "dash" ? `${f(u(w * 5))} ${f(u(w * 3))}` : type === "dot" ? `${f(u(w * 0.01))} ${f(u(w * 2.5))}` : type === "dash_dot" ? `${f(u(w * 5))} ${f(u(w * 2.5))} ${f(u(w * 0.01))} ${f(u(w * 2.5))}` : ""
	return { width: w, color: c, dash }
}

function fillOf(n: SNode, outline: string): string {
	const fl = child(n, "fill")
	const type = field(fl, "type") ?? atom(fl)
	if (type === "outline") return outline
	if (type === "background") return C.bodyFill
	if (type === "color") {
		const rgba = atoms(child(fl, "color")).map(Number)
		if (rgba.length >= 3 && rgba[3] !== 0) return `rgba(${rgba[0]},${rgba[1]},${rgba[2]},${rgba[3] ?? 1})`
	}
	return "none"
}

const strokeAttrs = (s: { width: number; color: string; dash: string }) => `stroke="${s.color}" stroke-width="${f(u(s.width))}"${s.dash ? ` stroke-dasharray="${s.dash}"` : ""}`

// A drawing item (polyline, rectangle, circle, arc, bezier) through a point mapping (lib or sheet mm -> sheet mm).
// mode: everything, only the fill (no outline), or only the outline (no fill).
function shape(n: SNode, map: (x: number, y: number) => [number, number], color: string, mode: "all" | "fill" | "line" = "all"): string {
	const s0 = stroke(n, color)
	const s = mode === "fill" ? { ...s0, width: 0, color: "none" } : s0
	const fill = mode === "line" ? "none" : fillOf(n, s0.color)
	const p = (x: number, y: number) => map(x, y).map(u).map(f).join(",")
	const xy = (c: SNode | undefined): [number, number] => [num(c, 0), num(c, 1)]
	switch (n.name) {
		case "polyline": {
			const pts = nodes(child(n, "pts")).filter(q => q.name === "xy").map(q => p(...xy(q)))
			const closed = pts.length > 2 && pts[0] === pts[pts.length - 1]
			return `<${closed && fill !== "none" ? "polygon" : "polyline"} points="${pts.join(" ")}" fill="${pts.length > 2 ? fill : "none"}" ${strokeAttrs(s)}/>`
		}
		case "rectangle": {
			const [x0, y0] = xy(child(n, "start"))
			const [x1, y1] = xy(child(n, "end"))
			return `<polygon points="${[p(x0, y0), p(x1, y0), p(x1, y1), p(x0, y1)].join(" ")}" fill="${fill}" ${strokeAttrs(s)}/>`
		}
		case "circle": {
			const [cx, cy] = map(...xy(child(n, "center")))
			const r = num(child(n, "radius"))
			return `<circle cx="${f(u(cx))}" cy="${f(u(cy))}" r="${f(u(r))}" fill="${fill}" ${strokeAttrs(s)}/>`
		}
		case "arc": {
			const a = map(...xy(child(n, "start"))), m = map(...xy(child(n, "mid"))), e = map(...xy(child(n, "end")))
			// Through three points: the sweep follows the middle one (y down on the sheet).
			const arc = arcThrough(a[0], -a[1], m[0], -m[1], e[0], -e[1])
			if (!arc) return `<polyline points="${[a, e].map(q => q.map(u).map(f).join(",")).join(" ")}" fill="none" ${strokeAttrs(s)}/>`
			const large = arc.a1 - arc.a0 > 180 ? 1 : 0
			const sweep = arc.ccw ? 0 : 1
			return `<path d="M ${f(u(a[0]))} ${f(u(a[1]))} A ${f(u(arc.r))} ${f(u(arc.r))} 0 ${large} ${sweep} ${f(u(e[0]))} ${f(u(e[1]))}" fill="${fill}" ${strokeAttrs(s)}/>`
		}
		case "bezier": {
			const pts = nodes(child(n, "pts")).filter(q => q.name === "xy").map(q => map(...xy(q)).map(u).map(f).join(" "))
			if (pts.length < 4) return ""
			return `<path d="M ${pts[0]} C ${pts[1]} ${pts[2]} ${pts[3]}" fill="${fill}" ${strokeAttrs(s)}/>`
		}
	}
	return ""
}

const sheetMap = (x: number, y: number): [number, number] => [x, y]

// ---- symbols ----

// Lib -> sheet for one placed symbol.
const libMap = (p: Placement) => (x: number, y: number): [number, number] => place(p, x, y)
// A direction in lib coordinates turned with the symbol (no move).
const turn = (p: Placement, dx: number, dy: number): [number, number] => [p.m[0] * dx + p.m[1] * dy, p.m[2] * dx + p.m[3] * dy]

// A symbol's drawing: its background fills (drawn under everything, as KiCad's device background
// layer) and the rest (outlines, outline-filled shapes, texts).
function symbolBody(it: Item): { fill: string; line: string } {
	const lib = it.lib
	if (!lib || !it.placement) return { fill: "", line: "" }
	const map = libMap(it.placement)
	let out = ""
	let fills = ""
	for (const n of unitItems(lib, it.unit ?? 1, it.bodyStyle ?? 1)) {
		if (n.name === "pin") continue
		if (n.name !== "text" && n.name !== "text_box" && hasBackground(n)) {
			fills += shape(n, map, C.body, "fill")
			out += shape(n, map, C.body, "line")
			continue
		}
		if (n.name === "text") {
			if (hidden(n)) continue
			const at = child(n, "at")
			const [x, y] = map(num(at, 0), num(at, 1))
			const { h, v } = justifyOf(n)
			// Lib texts: angle in tenths of a degree in old files, degrees now; keep to 0/90 on the sheet.
			const a = num(at, 2)
			const vertical = (Math.abs(a) % 180 === 90 || Math.abs(a) % 1800 === 900) !== (it.placement.m[0] === 0)
			out += text(atom(n) ?? "", x, y, fontOf(n), C.body, anchorOf(h), baselineOf(v), vertical ? 90 : 0)
		} else out += shape(n, map, C.body)
	}
	return { fill: fills, line: out }
}

// A fill of the background kind (the body colour) or a colour of its own: drawn on a layer of its own.
function hasBackground(n: SNode): boolean {
	const type = field(child(n, "fill"), "type") ?? atom(child(n, "fill"))
	return type === "background" || type === "color"
}

// A pin: its line and decoration (the symbol's layer), its name and its number (layers of their own, above the wires).
function pinSvg(it: Item, owner: Item): { line: string; name: string; number: string } {
	const pin = it.pin!
	const lib = owner.lib!
	const p = owner.placement!
	if (pin.hidden) return { line: "", name: "", number: "" }
	const [hx, hy] = it.hot!
	const a = (pin.angle * Math.PI) / 180
	const [dx, dy] = turn(p, Math.round(Math.cos(a)), Math.round(Math.sin(a)))
	const ex = hx + dx * pin.length, ey = hy + dy * pin.length
	const width = DEFAULT_LINE
	const nameFont = fontOf(child(pin.node, "name"))
	const numberFont = fontOf(child(pin.node, "number"))
	let out = ""
	// Decorations: an inverting bubble outside the body (half the number's size across... its radius),
	// a clock wedge inside it (half the name's size).
	const bubble = pin.style === "inverted" || pin.style === "inverted_clock"
	const r = numberFont.size / 2
	const lineEnd = bubble ? [ex - dx * 2 * r, ey - dy * 2 * r] : [ex, ey]
	out += `<polyline points="${f(u(hx))},${f(u(hy))} ${f(u(lineEnd[0]!))},${f(u(lineEnd[1]!))}" fill="none" stroke="${C.pin}" stroke-width="${f(u(width))}"/>`
	if (bubble) out += `<circle cx="${f(u(ex - dx * r))}" cy="${f(u(ey - dy * r))}" r="${f(u(r))}" fill="none" stroke="${C.pin}" stroke-width="${f(u(width))}"/>`
	if (pin.style === "clock" || pin.style === "inverted_clock" || pin.style === "clock_low" || pin.style === "falling_edge_clock") {
		const nx = -dy, ny = dx
		const c = (nameFont.size || numberFont.size) / 2
		out += `<polyline points="${[[ex + nx * c, ey + ny * c], [ex + dx * c, ey + dy * c], [ex - nx * c, ey - ny * c]].map(q => q.map(u).map(f).join(",")).join(" ")}" fill="none" stroke="${C.pin}" stroke-width="${f(u(width))}"/>`
	}
	const showName = !lib.pinNamesHidden && pin.name && pin.name !== "~" && !hidden(child(pin.node, "name"))
	const showNumber = !lib.pinNumbersHidden && pin.number && !hidden(child(pin.node, "number"))
	// Texts laid out along the pin as if it pointed right (x from the connection point towards the body,
	// y down), then turned to the pin's direction as drawn: KiCad's pin text layout.
	const offset = 0.1016 // the text offset: 24 mil x the text offset ratio 0.15, rounded to 4 mil
	const orient = Math.abs(dx) > 0.5 ? (dx > 0 ? "right" : "left") : dy < 0 ? "up" : "down"
	const place = (content: string, font: Font, color: string, along: number, across: number, h: HJ, v: VJ) => {
		const flip = (j: HJ): HJ => (j === "left" ? "right" : j === "right" ? "left" : j)
		const [x, y, hj, rot] =
			orient === "right" ? [hx + along, hy + across, h, 0] :
			orient === "left" ? [hx - along, hy + across, flip(h), 0] :
			orient === "up" ? [hx + across, hy - along, h, 90] :
			[hx + across, hy + along, flip(h), 90]
		return text(content, x as number, y as number, { ...font, thickness: Math.min(width, 0.18 * font.size) }, color, anchorOf(hj as HJ), baselineOf(v), rot as number)
	}
	let name = "", number = ""
	if (showName) {
		name = lib.pinNameOffset > 0
			? place(pin.name, nameFont, C.pinName, pin.length + lib.pinNameOffset + width, 0, "left", "center")
			: place(pin.name, nameFont, C.pinName, pin.length / 2, -(offset + width / 2), "center", "bottom")
	}
	if (showNumber) {
		const above = lib.pinNameOffset > 0 || !showName
		number = place(pin.number, numberFont, C.pinNumber, pin.length / 2, above ? -(offset + width / 2) : offset + width / 2, "center", above ? "bottom" : "top")
	}
	return { line: out, name, number }
}

// A symbol's field, placed as KiCad places it: the text box (justified in the field's own frame) turned
// and mirrored with the symbol, the text centred in it, horizontal or vertical.
function fieldSvg(n: SNode, owner: Item, display: string, color: string): string {
	const at = child(n, "at")
	const font = fontOf(n)
	const { h, v } = justifyOf(n)
	const vertical = num(at, 2) % 180 === 90
	// The box's centre from the anchor, unturned (y down).
	let [cx, cy] = textBoxCentre(display, font, h, v)
	if (vertical) [cx, cy] = [cy, -cx]
	// The symbol's turn and mirror, on the sheet (its lib mapping without the y flip).
	const p = owner.placement
	const [ox, oy] = p ? [p.m[0] * cx - p.m[1] * cy, p.m[2] * cx - p.m[3] * cy] : [cx, cy]
	const drawVertical = vertical !== (!!p && p.m[0] === 0)
	return text(display, num(at, 0) + ox, num(at, 1) + oy, font, color, "middle", "middle", drawVertical ? 90 : 0)
}

// The centre of a text's box from its anchor (y down), as KiCad measures the box: the text's width
// and height grown by 1.5 pen widths all round, 0.17 of that height more (and a sixth for an overbar),
// justified at the anchor. Fields are drawn centred on it.
function textBoxCentre(display: string, font: Font, h: HJ, v: VJ): [number, number] {
	const t = penOf(font)
	const lines = display.split("\n")
	const ex = Math.max(...lines.map(l => textWidth(l, font.width ?? font.size))) + 3 * t
	const ey = font.size + 3 * t
	const fudge = 0.17 * ey
	const H = ey + fudge + (lines.length - 1) * font.size * 1.68 * 0.9583 + (display.includes("~{") ? ey / 6 : 0)
	const io = font.italic ? font.size / 8 : 0
	const cx = h === "left" ? ex / 2 : h === "right" ? io - ex / 2 : io / 2
	const cy = v === "top" ? H / 2 - fudge : v === "bottom" ? fudge - H / 2 : 0
	return [cx, cy]
}

// A text's pen: its own, else bold's (a fifth of its size) or the default line; never over a quarter of its size.
const penOf = (font: Font) => Math.min(font.thickness ?? (font.bold ? font.size / 5 : DEFAULT_LINE), 0.25 * Math.min(font.size, font.width ?? font.size))

// ---- labels ----

// A label's direction ("spin"): which side of its point the text goes, from its angle and justification.
// right: text to the right (angle 0); left: to the left (180, justified right); up / bottom: vertical.
type Spin = "left" | "up" | "right" | "bottom"
function spinOf(n: SNode): Spin {
	const angle = ((num(child(n, "at"), 2) % 360) + 360) % 360
	const vertical = angle === 90 || angle === 270
	const justify = atoms(child(child(n, "effects"), "justify"))
	// Right-justified text sits before its point; without a justification, the angle says so.
	const before = justify.includes("right") || (!justify.includes("left") && (angle === 180 || angle === 270))
	return vertical ? (before ? "bottom" : "up") : before ? "left" : "right"
}

// The text of a label at its offset point, justified by its direction.
function spinText(content: string, x: number, y: number, font: Font, color: string, spin: Spin, v: "bottom" | "middle"): string {
	const h = spin === "right" || spin === "up" ? "start" : "end"
	return text(content, x, y, font, color, h, v, spin === "up" || spin === "bottom" ? 90 : 0)
}

// A local label: the text off its wire by the text offset (0.15 of its size) plus its pen width.
function labelSvg(n: SNode): string {
	const at = child(n, "at")
	const x = num(at, 0), y = num(at, 1)
	const font = fontOf(n)
	const spin = spinOf(n)
	const o = 0.15 * font.size + penOf(font)
	const [tx, ty] = spin === "up" || spin === "bottom" ? [x - o, y] : [x, y - o]
	return spinText(atom(n) ?? "", tx, ty, font, C.label, spin, "bottom")
}

// Turns a point drawn for a label pointing left (its text to the left of the point) to its direction.
function spinTurn(spin: Spin, px: number, py: number): [number, number] {
	// KiCad's RotatePoint on a y-down sheet: +90 maps (x, y) to (y, -x).
	if (spin === "right") return [-px, -py]
	if (spin === "up") return [-py, px] // -90
	if (spin === "bottom") return [py, -px] // +90
	return [px, py]
}

// A global label: its flag (the text's box, 0.375 of the text size round it, pointed by its shape) and its text.
function globalShape(n: SNode, color: string): string {
	const at = child(n, "at")
	const x = num(at, 0), y = num(at, 1)
	const font = fontOf(n)
	const content = atom(n) ?? ""
	const shapeName = field(n, "shape") ?? "bidirectional"
	const spin = spinOf(n)
	const pen = penOf(font)
	const margin = 0.375 * font.size
	const half = font.size / 2 + margin
	const boxWidth = textWidth(content, font.width ?? font.size) + 3 * pen
	const bx = boxWidth + 2 * margin + pen
	const by = half + pen
	const pts: [number, number][] = [[0, 0], [0, -by], [-bx, -by], [-bx, 0], [-bx, by], [0, by]]
	let shift = 0
	if (shapeName === "input" || shapeName === "bidirectional" || shapeName === "tri_state") {
		shift = -half
		pts[0]![0] += half
	}
	if (shapeName === "output" || shapeName === "bidirectional" || shapeName === "tri_state") pts[3]![0] -= half
	const poly = [...pts, pts[0]!].map(([px, py]) => spinTurn(spin, px + shift, py)).map(([px, py]) => `${f(u(x + px))},${f(u(y + py))}`).join(" ")
	// The text: off the point by the margin (and the tip, three quarters of the size), and a little down
	// so an overbar fits.
	let horiz = margin
	if (shapeName === "input" || shapeName === "bidirectional" || shapeName === "tri_state") horiz += font.size * 0.75
	const vert = font.size * 0.0715
	const [ox, oy] = spin === "left" ? [-horiz, vert] : spin === "up" ? [vert, -horiz] : spin === "right" ? [horiz, vert] : [vert, horiz]
	return `<polyline points="${poly}" fill="none" stroke="${color}" stroke-width="${f(u(pen))}"/>` + spinText(content, x + ox, y + oy, font, color, spin, "middle")
}

// KiCad's hierarchical label outlines: [shape][direction] -> corners in half text heights.
const HIER_TEMPLATES: Record<string, Record<Spin, number[]>> = {
	input: { left: [0, 0, -1, -1, -2, -1, -2, 1, -1, 1, 0, 0], up: [0, 0, 1, -1, 1, -2, -1, -2, -1, -1, 0, 0], right: [0, 0, 1, 1, 2, 1, 2, -1, 1, -1, 0, 0], bottom: [0, 0, 1, 1, 1, 2, -1, 2, -1, 1, 0, 0] },
	output: { left: [-2, 0, -1, 1, 0, 1, 0, -1, -1, -1, -2, 0], up: [0, -2, 1, -1, 1, 0, -1, 0, -1, -1, 0, -2], right: [2, 0, 1, -1, 0, -1, 0, 1, 1, 1, 2, 0], bottom: [0, 2, 1, 1, 1, 0, -1, 0, -1, 1, 0, 2] },
	bidirectional: { left: [0, 0, -1, -1, -2, 0, -1, 1, 0, 0], up: [0, 0, -1, -1, 0, -2, 1, -1, 0, 0], right: [0, 0, 1, -1, 2, 0, 1, 1, 0, 0], bottom: [0, 0, -1, 1, 0, 2, 1, 1, 0, 0] },
	passive: { left: [0, -1, -2, -1, -2, 1, 0, 1, 0, -1], up: [1, 0, 1, -2, -1, -2, -1, 0, 1, 0], right: [0, -1, 2, -1, 2, 1, 0, 1, 0, -1], bottom: [1, 0, 1, 2, -1, 2, -1, 0, 1, 0] },
}
HIER_TEMPLATES.tri_state = HIER_TEMPLATES.bidirectional!

// A hierarchical label or sheet pin: its outline at the point, the text beyond it (the text offset plus a
// glyph width away). A sheet pin's direction comes from its edge, and its input / output outlines swap.
function hierShape(n: SNode, color: string, sheetPin: boolean): string {
	const at = child(n, "at")
	const x = num(at, 0), y = num(at, 1)
	const font = fontOf(n)
	let shapeName = field(n, "shape") ?? atoms(n)[1] ?? "passive"
	let spin: Spin
	if (sheetPin) {
		const angle = ((num(at, 2) % 360) + 360) % 360
		spin = angle === 0 ? "left" : angle === 180 ? "right" : angle === 90 ? "bottom" : "up"
		shapeName = shapeName === "input" ? "output" : shapeName === "output" ? "input" : shapeName
	} else spin = spinOf(n)
	const tpl = (HIER_TEMPLATES[shapeName] ?? HIER_TEMPLATES.passive!)[spin]
	const half = font.size / 2
	const pts: string[] = []
	for (let k = 0; k + 1 < tpl.length; k += 2) pts.push(`${f(u(x + tpl[k]! * half))},${f(u(y + tpl[k + 1]! * half))}`)
	const dist = 0.15 * font.size + (font.width ?? font.size)
	const [ox, oy] = spin === "left" ? [-dist, 0] : spin === "up" ? [0, -dist] : spin === "right" ? [dist, 0] : [0, dist]
	return `<polyline points="${pts.join(" ")}" fill="none" stroke="${color}" stroke-width="${f(u(penOf(font)))}"/>` + spinText(atom(n) ?? "", x + ox, y + oy, font, color, spin, "middle")
}

// ---- the page ----

const PAPER: Record<string, [number, number]> = {
	A5: [210, 148], A4: [297, 210], A3: [420, 297], A2: [594, 420], A1: [841, 594], A0: [1189, 841],
	A: [279.4, 215.9], B: [431.8, 279.4], C: [558.8, 431.8], D: [863.6, 558.8], E: [1117.6, 863.6],
	USLetter: [279.4, 215.9], USLegal: [355.6, 215.9], USLedger: [431.8, 279.4],
}

function paperSize(root: SNode): [number, number] {
	const p = child(root, "paper")
	const name = atom(p) ?? "A4"
	let size: [number, number] = name === "User" ? [num(p, 1, 297), num(p, 2, 210)] : (PAPER[name] ?? PAPER.A4!)
	if (atoms(p).includes("portrait")) size = [size[1], size[0]]
	return size
}

// An "(r g b a)" colour; null when unset (all zero).
function colorOf(n: SNode | undefined): string | null {
	const c = atoms(n).map(Number)
	if (c.length < 3 || (!c[0] && !c[1] && !c[2] && !c[3])) return null
	return `rgb(${c[0]},${c[1]},${c[2]})`
}

// The colour of a wire drawn in its own colour passing through a point, if any.
function wireColorAt(model: SheetModel, x: number, y: number): string | null {
	for (const it of model.items) {
		if (it.kind !== "wire") continue
		const color = colorOf(child(child(it.node, "stroke"), "color"))
		if (!color) continue
		const pts = nodes(child(it.node, "pts")).map(q => [num(q, 0), num(q, 1)] as const)
		for (let k = 1; k < pts.length; k++) {
			const [ax, ay] = pts[k - 1]!, [bx, by] = pts[k]!
			const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax)
			if (Math.abs(cross) > 1e-3) continue
			if (x >= Math.min(ax, bx) - 1e-3 && x <= Math.max(ax, bx) + 1e-3 && y >= Math.min(ay, by) - 1e-3 && y <= Math.max(ay, by) + 1e-3) return color
		}
	}
	return null
}

// ---- images ----

// An embedded image's pixel size, resolution (pixels per inch; null when the file has none) and type: PNG
// (IHDR, pHYs), JPEG (SOFn, JFIF density) or BMP (header, pixels per metre).
export function imageInfo(bytes: Uint8Array): { w: number; h: number; ppi: number | null; mime: string } | null {
	const be32 = (o: number) => ((bytes[o]! << 24) | (bytes[o + 1]! << 16) | (bytes[o + 2]! << 8) | bytes[o + 3]!) >>> 0
	const be16 = (o: number) => (bytes[o]! << 8) | bytes[o + 1]!
	const le32 = (o: number) => (bytes[o]! | (bytes[o + 1]! << 8) | (bytes[o + 2]! << 16) | (bytes[o + 3]! << 24)) | 0
	if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
		const w = be32(16), h = be32(20)
		let ppi: number | null = null
		for (let o = 8; o + 8 <= bytes.length; ) {
			const len = be32(o)
			const type = String.fromCharCode(bytes[o + 4]!, bytes[o + 5]!, bytes[o + 6]!, bytes[o + 7]!)
			if (type === "pHYs" && len >= 9 && bytes[o + 16] === 1) ppi = be32(o + 8) * 0.0254
			if (type === "IDAT" || type === "IEND") break
			o += 12 + len
		}
		return { w, h, ppi, mime: "image/png" }
	}
	if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
		let w = 0, h = 0, ppi: number | null = null
		for (let o = 2; o + 4 <= bytes.length; ) {
			if (bytes[o] !== 0xff) break
			const marker = bytes[o + 1]!, len = be16(o + 2)
			if (marker === 0xe0 && String.fromCharCode(...bytes.subarray(o + 4, o + 9)) === "JFIF\0") {
				const unit = bytes[o + 11], dx = be16(o + 12)
				if (unit === 1 && dx) ppi = dx
				else if (unit === 2 && dx) ppi = dx * 2.54
			}
			if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
				h = be16(o + 5)
				w = be16(o + 7)
				break
			}
			o += 2 + len
		}
		return w && h ? { w, h, ppi, mime: "image/jpeg" } : null
	}
	if (bytes.length > 46 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
		const w = Math.abs(le32(18)), h = Math.abs(le32(22)), ppm = le32(38)
		return { w, h, ppi: ppm > 0 ? ppm * 0.0254 : null, mime: "image/bmp" }
	}
	return null
}

function imageSvg(n: SNode): string {
	const data = atoms(child(n, "data")).join("").replace(/\s+/g, "")
	if (!data) return ""
	const at = child(n, "at")
	const scale = num(child(n, "scale"), 0, 1)
	let info: ReturnType<typeof imageInfo> = null
	try {
		const bin = atob(data)
		const bytes = new Uint8Array(bin.length)
		for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k)
		info = imageInfo(bytes)
	} catch {
		return ""
	}
	if (!info || !info.w || !info.h) return ""
	// KiCad sizes an image by its own resolution, 300 pixels per inch when the file has none.
	const ppi = info.ppi && info.ppi > 1 ? info.ppi : 300
	const wmm = (info.w / ppi) * 25.4 * scale, hmm = (info.h / ppi) * 25.4 * scale
	const x = num(at, 0) - wmm / 2, y = num(at, 1) - hmm / 2
	return `<image x="${f(u(x))}" y="${f(u(y))}" width="${f(u(wmm))}" height="${f(u(hmm))}" href="data:${info.mime};base64,${data}" preserveAspectRatio="none"/>`
}

// ${NAME} in a symbol field, resolved as KiCad does: the symbol's own fields (REFERENCE, VALUE, any field by
// name), then the project's text variables; unknown ones stay as written. Nested references resolve too.
export function resolveFieldVariables(text: string, owner: Item, vars: Record<string, string> | undefined, depth = 0): string {
	if (!text.includes("${") || depth > 4) return text
	const props = new Map(children(owner.node, "property").map(p => [(atom(p) ?? "").toUpperCase(), atoms(p)[1] ?? ""]))
	return text.replace(/\$\{([^}]+)\}/g, (all, key: string) => {
		const k = key.toUpperCase()
		const v = k === "REFERENCE" ? (owner.reference ?? props.get("REFERENCE")) : props.get(k) ?? vars?.[key] ?? vars?.[k]
		return v === undefined ? all : resolveFieldVariables(v, owner, vars, depth + 1)
	})
}

// ---- the sheet ----

export async function renderKicadSheet(model: SheetModel, options: SheetRenderOptions): Promise<string> {
	await loadKicadFont()
	const [w, h] = paperSize(model.root)
	// KiCad's layers, bottom to top (its schematic layer order); within one, file order.
	const LAYERS = ["notesBg", "sheetBg", "deviceBg", "bitmaps", "sheet", "device", "bus", "wire", "notes", "sheetLabel", "sheetName", "label", "global", "hier", "noConnect", "junction", "netclass", "pinName", "pinNum", "fields", "value", "reference", "dnp"] as const
	type Layer = (typeof LAYERS)[number]
	const layers = new Map<Layer, string[]>(LAYERS.map(l => [l, []]))
	const push = (layer: Layer, svg: string) => svg && layers.get(layer)!.push(svg)
	// Pieces of an object drawn on other layers than the object itself: tied to it as its parts are.
	const part = (owner: number, k: string, body: string) => (body ? `<g data-o="${owner}" data-k="${k}">${body}</g>` : "")
	const g = (it: Item, k: string, body: string, owner?: number) => (body ? `<g data-i="${it.i}" data-k="${k}"${owner !== undefined ? ` data-o="${owner}"` : ""}>${body}</g>` : "")
	const byI = new Map(model.items.map(it => [it.i, it]))
	// Parts not to be fitted: drawn dimmed, crossed out.
	const dnp = new Set(model.items.filter(it => it.kind === "symbol" && (flag(it.node, "dnp") || atom(child(it.node, "dnp")) === "yes")).map(it => it.i))
	const dim = (owner: number, svg: string) => (dnp.has(owner) ? dimmed(svg) : svg)
	for (const it of model.items) {
		const n = it.node
		switch (it.kind) {
			case "symbol": {
				const body = symbolBody(it)
				push("deviceBg", dim(it.i, part(it.i, "1f", body.fill)))
				push("device", dim(it.i, g(it, "1", body.line)))
				if (dnp.has(it.i)) push("dnp", dnpCross(it))
				break
			}
			case "power": {
				// The symbol's drawing and its value (the net it names) together: the view writes the net name into its text.
				const value = children(n, "property").find(p => atom(p) === "Value")
				const valueText = value && !hidden(value) ? fieldSvg(value, it, atoms(value)[1] ?? "", C.value) : ""
				const body = symbolBody(it)
				push("deviceBg", part(it.i, "1f", body.fill))
				push("device", g(it, "17", body.line))
				push("value", part(it.i, "41", valueText))
				break
			}
			case "field": {
				const owner = byI.get(it.owner!)!
				if (owner.kind === "power" || hidden(n)) break
				const name = atom(n) ?? ""
				let value = atoms(n)[1] ?? ""
				if (!value) break
				if (it.designator) value = owner.reference ?? value
				else value = resolveFieldVariables(value, owner, options.parameters)
				const designator = name === "Reference"
				const color = designator ? C.reference : name === "Value" ? C.value : C.field
				const body = fieldSvg(n, owner, value, color)
				// A unit's letter stays on its designator when the view writes each instance's designator in.
				const suffix = designator && owner.reference && owner.lib && owner.lib.units > 1 ? owner.reference.slice(propertyValue(owner.node, "Reference").length) : ""
				push(designator ? "reference" : name === "Value" ? "value" : "fields", !body ? "" : dim(owner.i, `<g data-i="${it.i}" data-k="${designator ? "34" : "41"}" data-o="${owner.i}"${suffix ? ` data-suffix="${escapeXml(suffix)}"` : ""}>${body}</g>`))
				break
			}
			case "pin": {
				const owner = byI.get(it.owner!)!
				if (owner.kind !== "symbol") break
				const pin = pinSvg(it, owner)
				push("device", dim(owner.i, g(it, "2", pin.line, owner.i)))
				push("pinName", dim(owner.i, part(owner.i, "41", pin.name)))
				push("pinNum", dim(owner.i, part(owner.i, "41", pin.number)))
				break
			}
			case "wire":
			case "bus": {
				const pts = nodes(child(n, "pts")).filter(q => q.name === "xy").map(q => `${f(u(num(q, 0)))},${f(u(num(q, 1)))}`)
				const s = stroke(n, it.kind === "wire" ? C.wire : C.bus, it.kind === "wire" ? DEFAULT_LINE : 0.3048)
				push(it.kind, g(it, it.kind === "wire" ? "27" : "26", `<polyline points="${pts.join(" ")}" fill="none" ${strokeAttrs(s)}/>`))
				break
			}
			case "busEntry": {
				const at = child(n, "at"), size = child(n, "size")
				const x = num(at, 0), y = num(at, 1)
				const s = stroke(n, C.wire, DEFAULT_LINE)
				push("wire", g(it, "37", `<polyline points="${f(u(x))},${f(u(y))} ${f(u(x + num(size, 0)))},${f(u(y + num(size, 1)))}" fill="none" ${strokeAttrs(s)}/>`))
				break
			}
			case "junction": {
				const at = child(n, "at")
				const d = num(child(n, "diameter"), 0, 0) || 0.9144
				// Its own colour, else the colour of a wire it sits on (a wire drawn in its own colour), else the junction colour.
				const own = colorOf(child(n, "color"))
				const fill = own ?? wireColorAt(model, num(at, 0), num(at, 1)) ?? C.junction
				// Clicked like the wires it joins.
				push("junction", g(it, "27", `<circle cx="${f(u(num(at, 0)))}" cy="${f(u(num(at, 1)))}" r="${f(u(d / 2))}" fill="${fill}" stroke="none"/>`))
				break
			}
			case "noConnect": {
				const at = child(n, "at")
				const x = num(at, 0), y = num(at, 1), s = 0.635
				push("noConnect", `<g data-i="${it.i}" data-k="22" stroke="${C.noConnect}" stroke-width="${f(u(DEFAULT_LINE))}"><line x1="${f(u(x - s))}" y1="${f(u(y - s))}" x2="${f(u(x + s))}" y2="${f(u(y + s))}"/><line x1="${f(u(x - s))}" y1="${f(u(y + s))}" x2="${f(u(x + s))}" y2="${f(u(y - s))}"/></g>`)
				break
			}
			case "label":
				push("label", g(it, "25", labelSvg(n)))
				break
			case "global":
				push("global", g(it, "17", globalShape(n, C.global)))
				break
			case "hier":
				push("hier", g(it, "18", hierShape(n, C.hier, false)))
				break
			case "netclass": {
				const at = child(n, "at")
				const x = num(at, 0), y = num(at, 1)
				const len = num(child(n, "length"), 0, 2.54)
				const angle = num(at, 2)
				const [dx, dy] = angle === 0 ? [0, -1] : angle === 180 ? [0, 1] : angle === 90 ? [-1, 0] : [1, 0]
				const ex = x + dx * len, ey = y + dy * len
				const body = `<polyline points="${f(u(x))},${f(u(y))} ${f(u(ex))},${f(u(ey))}" stroke="${C.netclass}" stroke-width="${f(u(DEFAULT_LINE))}" fill="none"/><circle cx="${f(u(ex + dx * 0.5))}" cy="${f(u(ey + dy * 0.5))}" r="${f(u(0.5))}" fill="none" stroke="${C.netclass}" stroke-width="${f(u(DEFAULT_LINE))}"/>`
				const props = children(n, "property").filter(p => !hidden(p)).map(p => fieldSvg(p, it, atoms(p)[1] ?? "", C.netclass)).join("")
				push("netclass", g(it, "netclass", body + props))
				break
			}
			case "sheet": {
				const at = child(n, "at"), size = child(n, "size")
				const s = stroke(n, C.sheet, DEFAULT_LINE)
				const fill = fillOf(n, "none")
				const box = `x="${f(u(num(at, 0)))}" y="${f(u(num(at, 1)))}" width="${f(u(num(size, 0)))}" height="${f(u(num(size, 1)))}"`
				if (fill !== "none") push("sheetBg", part(it.i, "15f", `<rect ${box} fill="${fill}" stroke="none"/>`))
				push("sheet", g(it, "15", `<rect ${box} fill="rgba(255,255,255,0)" ${strokeAttrs(s)}/>`))
				break
			}
			case "sheetField": {
				if (hidden(n)) break
				const name = atom(n) ?? ""
				const value = atoms(n)[1] ?? ""
				const isFile = /file/i.test(name)
				const display = isFile ? `File: ${value}` : /name/i.test(name) ? value : value
				push("sheetName", `<g data-i="${it.i}" data-k="${isFile ? "33" : "32"}" data-o="${it.owner}">${freeTextAt(n, display, isFile ? C.sheetFile : C.sheetName)}</g>`)
				break
			}
			case "sheetPin":
				push("sheetLabel", g(it, "16", hierShape(n, expandBusName(atom(n) ?? "") ? C.bus : C.sheetPin, true), it.owner))
				break
			case "text": {
				if (n.name === "text_box") {
					const at = child(n, "at") ?? child(n, "start"), size = child(n, "size")
					const x = num(at, 0), y = num(at, 1), bw = num(size, 0), bh = num(size, 1)
					const s = stroke(n, C.note, DEFAULT_LINE)
					const box = num(child(child(n, "stroke"), "width"), 0, 0) >= 0 && field(child(n, "stroke"), "type") !== "none" ? `<rect x="${f(u(x))}" y="${f(u(y))}" width="${f(u(bw))}" height="${f(u(bh))}" fill="${fillOf(n, s.color)}" ${strokeAttrs(s)}/>` : ""
					const { h: hj, v: vj } = justifyOf(n)
					const tx = hj === "left" ? x + 1 : hj === "right" ? x + bw - 1 : x + bw / 2
					const ty = vj === "top" ? y + 1 : vj === "bottom" ? y + bh - 1 : y + bh / 2
					push("notes", g(it, "4", box + text(atom(n) ?? "", tx, ty, fontOf(n), C.note, anchorOf(hj), baselineOf(vj))))
				} else push("notes", g(it, "4", freeText(n, C.note)))
				break
			}
			case "graphic":
				if (hasBackground(n)) {
					push("notesBg", part(it.i, "6f", shape(n, sheetMap, C.note, "fill")))
					push("notes", g(it, "6", shape(n, sheetMap, C.note, "line")))
				} else push("notes", g(it, "6", shape(n, sheetMap, C.note)))
				break
			case "image":
				push("bitmaps", g(it, "30", imageSvg(n)))
				break
		}
	}
	const tb = child(model.root, "title_block")
	const comments = Object.fromEntries(children(tb, "comment").map(c => [`COMMENT${atom(c)}`, atoms(c)[1] ?? ""]))
	const frame = drawingSheetSvg(options.drawingSheet ?? null, w, h, {
		...(options.parameters ?? {}),
		...comments,
		TITLE: field(tb, "title") ?? "",
		ISSUE_DATE: field(tb, "date") ?? "",
		REVISION: field(tb, "rev") ?? "",
		COMPANY: field(tb, "company") ?? "",
		PAPER: atom(child(model.root, "paper")) ?? "A4",
		FILENAME: options.documentName,
		SHEETPATH: options.sheetPath ?? "/",
		SHEETNAME: (options.sheetPath ?? "/").split("/").filter(Boolean).pop() ?? "",
		"#": String(options.sheetNumber ?? 1),
		"##": String(options.sheetCount ?? 1),
		KICAD_VERSION: "",
	}, C.frame)
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${f(u(w))} ${f(u(h))}" width="${f(u(w))}" height="${f(u(h))}" role="img" aria-label="KiCad schematic sheet" class="altium-sheet kicad-sheet" data-renderer="kicad">` +
		`<rect width="100%" height="100%" fill="${C.paper}"/>` +
		`<g stroke-linecap="round" stroke-linejoin="round">` +
		`<defs><clipPath id="altium-sheet-paper"><rect x="0" y="0" width="${f(u(w))}" height="${f(u(h))}"/></clipPath></defs>` +
		`<rect x="0" y="0" width="${f(u(w))}" height="${f(u(h))}" fill="${C.paper}"/>` +
		frame +
		`<g data-sheet-content="">${LAYERS.map(l => layers.get(l)!.join("")).join("")}</g>` +
		`</g></svg>`
	)
}

function freeTextAt(n: SNode, display: string, color: string): string {
	const at = child(n, "at")
	const { h, v } = justifyOf(n)
	return text(display, num(at, 0), num(at, 1), fontOf(n), color, anchorOf(h), baselineOf(v), num(at, 2) % 180 === 90 ? 90 : 0)
}

// A part marked Do Not Populate: a red cross over its body.
function dnpCross(it: Item): string {
	const lib: LibSymbol | undefined = it.lib
	if (!lib || !it.placement) return ""
	// The body's box (its drawing, circles to their radius) and the box with its pins.
	const body = [Infinity, Infinity, -Infinity, -Infinity]
	const all = [Infinity, Infinity, -Infinity, -Infinity]
	const grow = (b: number[], x: number, y: number) => {
		b[0] = Math.min(b[0]!, x)
		b[1] = Math.min(b[1]!, y)
		b[2] = Math.max(b[2]!, x)
		b[3] = Math.max(b[3]!, y)
	}
	const put = (b: number[][], px: number, py: number) => {
		const [sx, sy] = place(it.placement!, px, py)
		for (const box of b) grow(box, sx, sy)
	}
	for (const n of unitItems(lib, it.unit ?? 1, it.bodyStyle ?? 1)) {
		if (n.name === "pin") {
			const pin = libPin(n)
			if (pin.hidden) continue
			const a = (pin.angle * Math.PI) / 180
			put([all], pin.x, pin.y)
			put([all], pin.x + Math.cos(a) * pin.length, pin.y + Math.sin(a) * pin.length)
			continue
		}
		if (n.name === "text" || n.name === "text_box") continue
		if (n.name === "circle") {
			const c = child(n, "center"), r = num(child(n, "radius"))
			for (const [dx, dy] of [[-r, -r], [r, r]]) put([body, all], num(c, 0) + dx!, num(c, 1) + dy!)
		}
		for (const k of ["start", "end", "mid"]) {
			const c = child(n, k)
			if (c) put([body, all], num(c, 0), num(c, 1))
		}
		for (const q of nodes(child(n, "pts"))) put([body, all], num(q, 0), num(q, 1))
	}
	if (!Number.isFinite(body[0]!)) return ""
	// Boxes measured to the outside of their lines.
	const half = DEFAULT_LINE / 2
	for (const b of [body, all]) (b[0]! -= half), (b[1]! -= half), (b[2]! += half), (b[3]! += half)
	// KiCad: margins from how far the pins reach past the body, each at least 0.3 of the other's.
	let mx = Math.max(body[0]! - all[0]!, all[2]! - body[2]!)
	let my = Math.max(body[1]! - all[1]!, all[3]! - body[3]!)
	mx = Math.max(mx * 0.6, my * 0.3)
	my = Math.max(my * 0.6, mx * 0.3)
	const x0 = body[0]! - mx, y0 = body[1]! - my, x1 = body[2]! + mx, y1 = body[3]! + my
	return `<g stroke="#dc090d" stroke-width="${f(u(0.4572))}" stroke-linecap="round"><line x1="${f(u(x0))}" y1="${f(u(y0))}" x2="${f(u(x1))}" y2="${f(u(y1))}"/><line x1="${f(u(x1))}" y1="${f(u(y0))}" x2="${f(u(x0))}" y2="${f(u(y1))}"/></g>`
}

// A do-not-populate part's colours: desaturated and mixed half and half with the paper, as KiCad dims it.
function dimmed(svg: string): string {
	const paper = [0xf5, 0xf4, 0xef]
	const dim = (r: number, g: number, b: number) => {
		const l = (Math.max(r, g, b) + Math.min(r, g, b)) / 2
		const c = [l, l, l].map((v, k) => Math.round((v + paper[k]!) / 2))
		return `#${c.map(v => v.toString(16).padStart(2, "0")).join("")}`
	}
	return svg
		.replace(/#([0-9a-f]{6})\b/gi, (_, h: string) => dim(parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)))
		.replace(/rgba?\((\d+),\s*(\d+),\s*(\d+)(,\s*[\d.]+)?\)/g, (_, r: string, g: string, b: string) => dim(+r, +g, +b))
}
