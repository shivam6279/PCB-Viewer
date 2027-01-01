import { expect, test } from "vitest"
import { MemorySource } from "../source/memory-source"
import type { Parser } from "../parse/parser"
import type { SheetLink } from "../parse/altium"
import { docKind, findLooseDocuments, findProjects, loadProject } from "./load-project"

const enc = (s: string) => new TextEncoder().encode(s)

// Fake parser: project files are JSON, sheets are JSON link lists, "BAD" throws.
const fakeParser: Parser = {
	async parseProjectFile(bytes) {
		const j = JSON.parse(new TextDecoder().decode(bytes))
		return { documentPaths: j.docs, parameters: j.params ?? {}, channelDesignatorFormat: "$Component_$ChannelIndex" }
	},
	async parseSheetLinks(bytes) {
		const s = new TextDecoder().decode(bytes)
		if (s === "BAD") throw new Error("corrupt sheet")
		return JSON.parse(s) as SheetLink[]
	},
	renderSheetSvg: async () => "",
	buildProjectData: async () => { throw new Error("not used") },
	getPcbScene: async () => null,
}

function source(files: Record<string, string>) {
	return new MemorySource("test", Object.entries(files).map(([p, s]) => [p, enc(s)] as [string, Uint8Array]))
}

test("docKind", () => {
	expect(docKind("a/Top.SCHDOC")).toBe("sch")
	expect(docKind("Board.PcbDoc")).toBe("pcb")
	expect(docKind("Board.PCBDwf")).toBe("other")
})

test("findProjects finds nested projects and ignores housekeeping folders", async () => {
	const src = source({
		"Wrapper/A/A.PrjPcb": "{}",
		"Wrapper/B/Rev2/B.PrjPcb": "{}",
		"Wrapper/A/History/A.PrjPcb": "{}",
		"Wrapper/A/Top.SchDoc": "[]",
	})
	expect(await findProjects(src)).toEqual(["Wrapper/A/A.PrjPcb", "Wrapper/B/Rev2/B.PrjPcb"])
	expect(await findLooseDocuments(src)).toEqual(["Wrapper/A/Top.SchDoc"])
})

test("resolves odd document paths, marks missing and corrupt docs, drops outputs", async () => {
	const src = source({
		"proj/rev1/Board.PrjPcb": JSON.stringify({
			docs: ["TOP.schdoc", "..\\shared\\Power.SchDoc", "..\\..\\..\\escape.SchDoc", "Gone.SchDoc", "Bad.SchDoc", "Board.PcbDoc", "Gerbers\\Board.GTL"],
			params: { ProjectTitle: "T" },
		}),
		"proj/rev1/Top.SchDoc": JSON.stringify([{ fileName: "Power.SchDoc", designator: "U_Power" }]),
		"proj/shared/Power.SchDoc": "[]",
		"proj/rev1/Bad.SchDoc": "BAD",
		"proj/rev1/Board.PcbDoc": "pcb",
	})
	const p = await loadProject(src, "proj/rev1/Board.PrjPcb", fakeParser)

	expect(p.name).toBe("Board")
	expect(p.parameters).toEqual({ ProjectTitle: "T" })
	expect(p.documents.map(d => [d.name, d.kind, d.exists, d.error])).toEqual([
		["TOP.schdoc", "sch", true, null],
		["Power.SchDoc", "sch", true, null],
		["escape.SchDoc", "sch", false, null],
		["Gone.SchDoc", "sch", false, null],
		["Bad.SchDoc", "sch", true, "corrupt sheet"],
		["Board.PcbDoc", "pcb", true, null],
	])
	expect(p.documents[0]!.path).toBe("proj/rev1/Top.SchDoc")
	expect(p.hierarchy[0]!.label).toBe("Top.SchDoc (Top)")
	expect(p.hierarchy[0]!.children[0]!.docPath).toBe("proj/shared/Power.SchDoc")
})

test("loose mode builds a summary from bare documents", async () => {
	const src = source({ "Top.SchDoc": "[]", "Board.PcbDoc": "pcb" })
	const p = await loadProject(src, null, fakeParser)
	expect(p.prjPath).toBeNull()
	expect(p.name).toBe("test")
	expect(p.documents.map(d => d.name).sort()).toEqual(["Board.PcbDoc", "Top.SchDoc"])
	expect(p.hierarchy.map(n => n.label)).toEqual(["Top.SchDoc (Top)"])
})

test("a KiCad project: found by its .kicad_pro, its board and every sheet below its root sheet", async () => {
	const { localParser } = await import("../parse/parser")
	const sheet = (sheets: [string, string][]) =>
		`(kicad_sch (version 20250114) (uuid "r") ${sheets.map(([name, file]) => `(sheet (at 0 0) (size 10 10) (uuid "u-${name}") (property "Sheetname" "${name}") (property "Sheetfile" "${file}"))`).join(" ")})`
	const src = new MemorySource("demo", [
		["Board/Board.kicad_pro", enc("{}")],
		["Board/Board.kicad_sch", enc(sheet([["Power", "sch/power.kicad_sch"], ["Io", "io.kicad_sch"]]))],
		["Board/sch/power.kicad_sch", enc(sheet([["Reg", "sch/reg.kicad_sch"]]))],
		["Board/sch/reg.kicad_sch", enc(sheet([]))],
		["Board/io.kicad_sch", enc(sheet([]))],
		["Board/unused.kicad_sch", enc(sheet([]))],
		["Board/Board.kicad_pcb", enc("(kicad_pcb (version 20241229))")],
	])
	expect(await findProjects(src)).toEqual(["Board/Board.kicad_pro"])
	const p = await loadProject(src, "Board/Board.kicad_pro", localParser)
	expect(p.name).toBe("Board")
	expect(p.documents.map(d => [d.path, d.kind, d.exists])).toEqual([
		["Board/Board.kicad_pcb", "pcb", true],
		["Board/Board.kicad_sch", "sch", true],
		["Board/sch/power.kicad_sch", "sch", true],
		["Board/io.kicad_sch", "sch", true],
		["Board/sch/reg.kicad_sch", "sch", true],
	])
	expect(p.hierarchy.map(n => [n.fileName, n.children.map(c => `${c.designator}:${c.fileName}:${c.children.map(g => g.designator).join(",")}`)])).toEqual([["Board.kicad_sch", ["Power:power.kicad_sch:Reg", "Io:io.kicad_sch:"]]])
	expect(docKind("x.kicad_sch")).toBe("sch")
})
