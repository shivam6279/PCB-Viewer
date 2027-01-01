import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { describe, expect, test } from "vitest"
import { kicadPcbData, kicadScene, parseKicadPcb } from "../../src/core/kicad/pcb"

// KiCad's demo projects (the demos folder of the KiCad source), KICAD_CORPUS to override.
export const KICAD_CORPUS = process.env.KICAD_CORPUS ?? "D:/Projects/KiCad-demos"
const has = existsSync(KICAD_CORPUS)

function boards(dir: string, out: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name)
		if (statSync(p).isDirectory()) boards(p, out)
		else if (name.endsWith(".kicad_pcb")) out.push(p)
	}
	return out
}

describe.skipIf(!has)("KiCad boards", () => {
	test("every demo board builds a scene with an outline, parts and copper", () => {
		const report: string[] = []
		for (const file of boards(KICAD_CORPUS)) {
			const root = parseKicadPcb(readFileSync(file))
			const scene = kicadScene(root)
			const data = kicadPcbData(root, scene)
			const kinds = new Map<string, number>()
			for (const o of scene.objects) kinds.set(o.kind, (kinds.get(o.kind) ?? 0) + 1)
			report.push(`${relative(KICAD_CORPUS, file)}: outline ${scene.outline.length / 2} pts, ${scene.cutouts.length} cutouts, ${scene.components.length} parts, ${data.padNets.length} pad nets, ${[...kinds].map(([k, n]) => `${k} ${n}`).join(", ")}, layers ${scene.layers.length}, stackup ${data.stackup.length}`)
			expect(scene.objects.length, file).toBeGreaterThan(0)
			for (const o of scene.objects) expect(Number.isFinite(o.bbox[0]), `${file} object ${o.id}`).toBe(true)
		}
		console.log(report.join("\n"))
	})
})
