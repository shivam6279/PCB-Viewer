// KiCad's drawing sheet (the page frame and title block): a .kicad_wks description of lines, rectangles
// and texts placed from the page's corners, drawn as KiCad draws it. A project may name its own file;
// otherwise KiCad's built-in default below is used.
import { atom, atoms, child, nodes, num, parseSexpr, type SNode } from "./sexpr"
import { strokeTextSvg } from "./stroke-font"

// KiCad's built-in default drawing sheet (common/drawing_sheet/drawing_sheet_default_description.cpp).
export const DEFAULT_DRAWING_SHEET = `(kicad_wks (version 20210606) (generator pl_editor)
(setup (textsize 1.5 1.5)(linewidth 0.15)(textlinewidth 0.15)
(left_margin 10)(right_margin 10)(top_margin 10)(bottom_margin 10))
(rect (name "") (start 110 34) (end 2 2) (comment "rect around the title block"))
(rect (name "") (start 0 0 ltcorner) (end 0 0) (repeat 2) (incrx 2) (incry 2))
(line (name "") (start 50 2 ltcorner) (end 50 0 ltcorner) (repeat 30) (incrx 50))
(tbtext "1" (name "") (pos 25 1 ltcorner) (font (size 1.3 1.3)) (repeat 100) (incrx 50))
(line (name "") (start 50 2 lbcorner) (end 50 0 lbcorner) (repeat 30) (incrx 50))
(tbtext "1" (name "") (pos 25 1 lbcorner) (font (size 1.3 1.3)) (repeat 100) (incrx 50))
(line (name "") (start 0 50 ltcorner) (end 2 50 ltcorner) (repeat 30) (incry 50))
(tbtext "A" (name "") (pos 1 25 ltcorner) (font (size 1.3 1.3)) (justify center) (repeat 100) (incry 50))
(line (name "") (start 0 50 rtcorner) (end 2 50 rtcorner) (repeat 30) (incry 50))
(tbtext "A" (name "") (pos 1 25 rtcorner) (font (size 1.3 1.3)) (justify center) (repeat 100) (incry 50))
(tbtext "Date: \${ISSUE_DATE}" (name "") (pos 87 6.9))
(line (name "") (start 110 5.5) (end 2 5.5))
(tbtext "\${KICAD_VERSION}" (name "") (pos 109 4.1) (comment "Kicad version"))
(line (name "") (start 110 8.5) (end 2 8.5))
(tbtext "Rev: \${REVISION}" (name "") (pos 24 6.9) (font bold))
(tbtext "Size: \${PAPER}" (name "") (pos 109 6.9) (comment "Paper format name"))
(tbtext "Id: \${#}/\${##}" (name "") (pos 24 4.1) (comment "Sheet id"))
(line (name "") (start 110 12.5) (end 2 12.5))
(tbtext "Title: \${TITLE}" (name "") (pos 109 10.7) (font (size 2 2) bold italic))
(tbtext "File: \${FILENAME}" (name "") (pos 109 14.3))
(line (name "") (start 110 18.5) (end 2 18.5))
(tbtext "Sheet: \${SHEETPATH}" (name "") (pos 109 17))
(tbtext "\${COMPANY}" (name "") (pos 109 20) (font bold) (comment "Company name"))
(tbtext "\${COMMENT1}" (name "") (pos 109 23) (comment "Comment 0"))
(tbtext "\${COMMENT2}" (name "") (pos 109 26) (comment "Comment 1"))
(tbtext "\${COMMENT3}" (name "") (pos 109 29) (comment "Comment 2"))
(tbtext "\${COMMENT4}" (name "") (pos 109 32) (comment "Comment 3"))
(line (name "") (start 90 8.5) (end 90 5.5))
(line (name "") (start 26 8.5) (end 26 2))
)`

const U = 1 / 0.254 // sheet units (10 mil) per mm
const f = (v: number) => String(Math.round(v * U * 1000) / 1000)

// Draws a drawing sheet on a page of w x h mm; `vars` fills ${TITLE}, ${#} and the like.
export function drawingSheetSvg(source: string | null, w: number, h: number, vars: Record<string, string>, color: string): string {
	let root: SNode
	try {
		root = parseSexpr(source ?? DEFAULT_DRAWING_SHEET)
	} catch {
		root = parseSexpr(DEFAULT_DRAWING_SHEET)
	}
	const setup = child(root, "setup")
	const lt = [num(child(setup, "left_margin"), 0, 10), num(child(setup, "top_margin"), 0, 10)] as const
	const rb = [w - num(child(setup, "right_margin"), 0, 10), h - num(child(setup, "bottom_margin"), 0, 10)] as const
	const textSize = [num(child(setup, "textsize"), 0, 1.5), num(child(setup, "textsize"), 1, 1.5)] as const
	const lineWidth = num(child(setup, "linewidth"), 0, 0.15)
	const textLineWidth = num(child(setup, "textlinewidth"), 0, 0.15)

	// A position from its corner (right bottom by default), the k-th repeat moved by the increment.
	const posOf = (n: SNode | undefined, incr: [number, number], k: number): [number, number] => {
		const corner = atoms(n)[2] ?? "rbcorner"
		const x = num(n, 0) + incr[0] * k, y = num(n, 1) + incr[1] * k
		if (corner === "ltcorner") return [lt[0] + x, lt[1] + y]
		if (corner === "rtcorner") return [rb[0] - x, lt[1] + y]
		if (corner === "lbcorner") return [lt[0] + x, rb[1] - y]
		return [rb[0] - x, rb[1] - y]
	}
	const inside = (p: [number, number]) => p[0] >= lt[0] && p[0] <= rb[0] && p[1] >= lt[1] && p[1] <= rb[1]
	const expand = (text: string) => text.replace(/\$\{([^}]+)\}/g, (_, name: string) => vars[name] ?? "").replace(/\\n/g, "\n")

	let shapes = ""
	let texts = ""
	for (const n of nodes(root)) {
		const repeat = Math.max(1, num(child(n, "repeat"), 0, 1))
		const incr: [number, number] = [num(child(n, "incrx"), 0, 0), num(child(n, "incry"), 0, 0)]
		if (n.name === "line" || n.name === "rect") {
			const width = num(child(n, "linewidth"), 0, 0) || lineWidth
			for (let k = 0; k < repeat; k++) {
				const a = posOf(child(n, "start"), incr, k), b = posOf(child(n, "end"), incr, k)
				if (k > 0 && (!inside(a) || !inside(b))) continue
				shapes +=
					n.name === "line"
						? `<line x1="${f(a[0])}" y1="${f(a[1])}" x2="${f(b[0])}" y2="${f(b[1])}" stroke-width="${f(width)}"/>`
						: `<rect x="${f(Math.min(a[0], b[0]))}" y="${f(Math.min(a[1], b[1]))}" width="${f(Math.abs(b[0] - a[0]))}" height="${f(Math.abs(b[1] - a[1]))}" fill="none" stroke-width="${f(width)}"/>`
			}
		} else if (n.name === "tbtext") {
			const base = atom(n) ?? ""
			const font = child(n, "font")
			const size = child(font, "size")
			const bold = atoms(font).includes("bold")
			const italic = atoms(font).includes("italic")
			const sx = size ? num(size, 0) : textSize[0], sy = size ? num(size, 1) : textSize[1]
			const justify = atoms(child(n, "justify"))
			const h = justify.includes("center") ? "center" : justify.includes("right") ? "right" : "left"
			const v = justify.includes("top") ? "top" : justify.includes("bottom") ? "bottom" : "center"
			const step = num(child(n, "incrlabel"), 0, 1)
			const pen = bold ? Math.min(sx, sy) / 5 : num(font ? child(font, "linewidth") : undefined, 0, 0) || textLineWidth
			for (let k = 0; k < repeat; k++) {
				const p = posOf(child(n, "pos"), incr, k)
				if (k > 0 && !inside(p)) continue
				// A repeated label counts on: 1, 2, 3... or A, B, C...
				let content = base
				if (k > 0 && base) {
					const last = base[base.length - 1]!
					content = base.slice(0, -1) + (last >= "0" && last <= "9" ? String(Number(last) + k * step) : String.fromCharCode(last.charCodeAt(0) + k * step))
				}
				content = expand(content)
				if (!content) continue
				texts += strokeTextSvg(content, { x: p[0], y: p[1], sizeX: sx, sizeY: sy, rot: num(child(n, "rotate"), 0, 0), h, v, italic, mirror: false, thickness: pen }, color)
			}
		}
	}
	return `<g data-record="SheetBorder" stroke="${color}" fill="none" stroke-linecap="round">${shapes}</g><g data-record="TitleBlock">${texts}</g>`
}
