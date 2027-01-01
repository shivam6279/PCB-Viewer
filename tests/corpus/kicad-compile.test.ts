import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import { labelName } from "../../src/core/kicad/schematic"
import { atom, child, children, field, parseSexpr } from "../../src/core/kicad/sexpr"
import { compileInstances } from "../../src/core/model/compile"
import { loadProject } from "../../src/core/model/load-project"
import { localParser } from "../../src/core/parse/parser"
import { buildProjectData } from "../../src/core/parse/project-data"
import { NodeDirSource } from "../node-dir-source"

// KiCad's demo projects (KICAD_CORPUS), each checked against the netlist KiCad itself exports for it
// (kicad-cli sch export netlist, kept beside the corpus in KICAD_NETLISTS: <folder>.net).
const KICAD_CORPUS = process.env.KICAD_CORPUS ?? "D:/Projects/KiCad-demos"
const NETLISTS = process.env.KICAD_NETLISTS ?? "scratch/kicad-ref"
const has = existsSync(KICAD_CORPUS) && existsSync(NETLISTS)

// "<ref>|<pin>" -> net name, from a KiCad netlist.
function referenceNets(file: string): Map<string, string> {
	const root = parseSexpr(readFileSync(file, "utf8"))
	const out = new Map<string, string>()
	for (const net of children(child(root, "nets"), "net")) {
		const name = labelName(field(net, "name") ?? "")
		for (const node of children(net, "node")) out.set(`${field(node, "ref")}|${field(node, "pin")}`, name)
	}
	return out
}

async function compiled(folder: string, withBoard: boolean) {
	const dir = join(KICAD_CORPUS, folder)
	const prj = readdirSync(dir).find(f => f.endsWith(".kicad_pro"))!
	const source = new NodeDirSource(dir)
	const project = await loadProject(source, prj, localParser)
	const read = (path: string) => new Uint8Array(readFileSync(join(dir, path)))
	const pcb = project.documents.find(d => d.kind === "pcb" && d.exists)
	return buildProjectData({
		instances: compileInstances(project.hierarchy),
		designatorFormat: project.channelDesignatorFormat,
		sheets: project.documents.filter(d => d.kind === "sch" && d.exists).map(d => [d.path, read(d.path)]),
		pcb: withBoard && pcb ? read(pcb.path) : null,
		project: read(prj),
	})
}

// Pins KiCad names differently from us, at most: how KiCad hands a name along a bus through several
// sheets is not fully followed (a name from another sheet wins). Every pin's net is the same either way.
const NAMES_OFF: Record<string, number> = { pic_programmer: 0, complex_hierarchy: 0, royalblue54L_feather: 5, cm5_minima: 0, multichannel: 0, ecc83: 0, video: 0 }

describe.skipIf(!has)("KiCad compile against KiCad's netlists", () => {
	for (const [folder, namesOff] of Object.entries(NAMES_OFF)) {
		test(folder, async () => {
			const reference = referenceNets(join(NETLISTS, `${folder}.net`))
			const data = await compiled(folder, false)
			expect(data.errors).toEqual([])
			const ours = new Map<string, { id: number; name: string }>()
			for (const net of data.compiled.nets) for (const p of net.pins) ours.set(`${p.component}|${p.pin}`, { id: net.id, name: net.physicalName })
			// The same pins together: each KiCad net is one of ours and each of ours one of KiCad's.
			const oursOf = new Map<string, Set<number>>()
			const theirsOf = new Map<number, Set<string>>()
			const wrong: string[] = []
			for (const [key, name] of reference) {
				const got = ours.get(key)
				expect(got, key).toBeDefined()
				;(oursOf.get(name) ?? oursOf.set(name, new Set()).get(name)!).add(got!.id)
				;(theirsOf.get(got!.id) ?? theirsOf.set(got!.id, new Set()).get(got!.id)!).add(name)
				if (got!.name !== name) wrong.push(`${key}: ${got!.name} (KiCad: ${name})`)
			}
			const split = [...oursOf].filter(([, ids]) => ids.size > 1).map(([name]) => name)
			const merged = [...theirsOf].filter(([, names]) => names.size > 1).map(([, names]) => [...names].join(" + "))
			console.log(`${folder}: ${reference.size} pins, ${split.length} nets split, ${merged.length} merged, ${wrong.length} pins named differently`)
			if (wrong.length) console.log(wrong.slice(0, 10).join("\n"))
			expect(split).toEqual([])
			expect(merged).toEqual([])
			expect(wrong.length).toBeLessThanOrEqual(namesOff)
		})
	}
})
