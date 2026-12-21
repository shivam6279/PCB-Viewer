import { expect, test } from "vitest"
import { imageInfo, resolveFieldVariables } from "./render-sheet"
import { kicadSheetData, sheetModel } from "./schematic"
import { parseSexpr } from "./sexpr"

function bmp(w: number, h: number, ppm: number): Uint8Array {
	const b = new Uint8Array(54)
	const dv = new DataView(b.buffer)
	b[0] = 0x42; b[1] = 0x4d
	dv.setInt32(18, w, true); dv.setInt32(22, h, true); dv.setInt32(38, ppm, true); dv.setInt32(42, ppm, true)
	return b
}

function png(w: number, h: number, ppm?: number): Uint8Array {
	const chunks: number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
	const be = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]
	chunks.push(...be(13), ...[..."IHDR"].map(c => c.charCodeAt(0)), ...be(w), ...be(h), 8, 6, 0, 0, 0, 0, 0, 0, 0)
	if (ppm) chunks.push(...be(9), ...[..."pHYs"].map(c => c.charCodeAt(0)), ...be(ppm), ...be(ppm), 1, 0, 0, 0, 0)
	chunks.push(...be(0), ...[..."IEND"].map(c => c.charCodeAt(0)), 0, 0, 0, 0)
	return new Uint8Array(chunks)
}

test("image size and resolution: BMP pixels per metre, PNG pHYs, none", () => {
	const b = imageInfo(bmp(984, 118, 4724))!
	expect([b.w, b.h, b.mime]).toEqual([984, 118, "image/bmp"])
	expect(b.ppi).toBeCloseTo(120, 0)
	const p = imageInfo(png(300, 100, 11811))!
	expect([p.w, p.h, p.mime]).toEqual([300, 100, "image/png"])
	expect(p.ppi).toBeCloseTo(300, 0)
	expect(imageInfo(png(10, 20))!.ppi).toBeNull()
})

const SHEET = `(kicad_sch (lib_symbols (symbol "R" (property "Reference" "R") (symbol "R_1_1")))
	(symbol (lib_id "R") (at 10 10 0) (unit 1) (uuid "u1")
		(property "Reference" "R16" (at 10 8 0)) (property "Value" "\${ALTIUM_VALUE}" (at 10 12 0))
		(property "ALTIUM_VALUE" "10k" (at 10 14 0) (hide yes))))`

test("\${FIELD} in a symbol field shows the symbol's own field, then project variables", () => {
	const model = sheetModel(parseSexpr(SHEET))
	const sym = model.items.find(it => it.kind === "symbol")!
	expect(resolveFieldVariables("${ALTIUM_VALUE}", sym, undefined)).toBe("10k")
	expect(resolveFieldVariables("${REFERENCE}-${PROJ}", sym, { PROJ: "Cubli" })).toBe("R16-Cubli")
	expect(resolveFieldVariables("${NOPE}", sym, undefined)).toBe("${NOPE}")
	expect(kicadSheetData(model).components[0]!.comment).toBe("10k")
})
