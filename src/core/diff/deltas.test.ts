import { expect, test } from "vitest"
import type { ArtworkDiff } from "./artwork"
import { boardDeltas, boardMarks, NO_CHANGE, sheetDeltas, type ProjectSide } from "./deltas"
import type { HierarchyNode } from "../model/hierarchy"
import type { PcbScene } from "../pcb/scene"

const side = {} as ProjectSide // (read only when there is something to compare)
const node = (docPath: string | null) => ({ id: "a", docPath }) as HierarchyNode
const scene = (name: string) => ({ layers: [{ key: "TOP", name }] }) as unknown as PcbScene

test("a file that did not change says so at once, unread", () => {
	expect(sheetDeltas(side, node("A.SchDoc"), side, node("A.SchDoc"), undefined, false, null)).toEqual(NO_CHANGE)
	expect(NO_CHANGE).toEqual({ mark: null, note: "No changes in this file" })
})

test("a sheet one commit lacks", () => {
	expect(sheetDeltas(side, node("A.SchDoc"), side, null, "removed", false, null)).toEqual({ mark: null, note: "Only in this commit" })
	expect(sheetDeltas(side, null, side, node("A.SchDoc"), "removed", false, null)).toEqual({ mark: null, note: "Not in this commit" })
})

test("a board only one commit has", async () => {
	expect(await boardDeltas(async () => scene("Top"), async () => null, false)).toEqual({ mark: null, note: "No board in the other commit" })
	expect(await boardDeltas(async () => null, async () => scene("Top"), false)).toEqual({ mark: null, note: "No board in this commit" })
})

test("a board that can not be read", async () => {
	expect(await boardDeltas(() => Promise.reject(new Error("bad")), async () => scene("Top"), false)).toEqual({ mark: null, note: "Couldn't compare the boards" })
})

const diff = {
	pieces: [{ layer: "TOP", rings: [[0, 0, 9, 0, 9, 9]], side: "a" }],
	parts: [{ designator: "R1", kind: "added", a: [0, 0, 10, 10], b: null, sideA: "top", sideB: null }],
	moves: [],
	areas: [{ box: [0, 0, 10, 10], layers: ["TOP"], parts: [0], a: 1, b: 0, what: "" }],
	layerChanges: [],
} as unknown as ArtworkDiff

test("what the first board alone has is green seen from it, red and removed seen from the other", () => {
	const here = boardMarks(diff, scene("Top"), false)!
	expect(here.note).toBe("1 change")
	expect(here.areas).toMatchObject([{ label: "R1 added", detail: "Top · 10 × 10 mil" }])
	expect(here.mark!.artwork!.pieces[0]!.tone).toBe("added")
	const there = boardMarks(diff, scene("Top"), true)!
	expect(there.areas![0]!.label).toBe("R1 removed")
	expect(there.mark!.artwork!.pieces[0]!.tone).toBe("removed")
	expect(there.mark!.artwork!.parts[0]!.tone).toBe("removed")
})

test("nothing differs in the artwork", () => {
	expect(boardMarks({ ...diff, areas: [] }, scene("Top"), false)).toEqual({ mark: null, note: "No change to the board's artwork" })
})
