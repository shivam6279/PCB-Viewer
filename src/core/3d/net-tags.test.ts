import { expect, test } from "vitest"
import { choosePlaces, entry, hullOf, rankPoints } from "./net-tags"

const row = (x: number, n: number) => Array.from({ length: n }, (_, i) => ({ x: x + i * 70, y: 0, size: 4 }))

test("a label goes where it names the most copper: the middle of a row of pads before a single one", () => {
	const points = [...row(0, 1), ...row(500, 3)]
	expect(rankPoints(points, [], 220)[0]).toBe(2)
	points[3]!.size = 5 // about as good, and bigger
	expect(rankPoints(points, [], 220)[0]).toBe(3)
	expect(rankPoints([], [], 220)).toEqual([])
})

test("the next one goes to pads no label names yet, not to the far end of a row that has one", () => {
	const points = [...row(0, 3), ...row(500, 3)]
	expect(rankPoints(points, [points[0]!], 115)[0]).toBe(4)
	expect(rankPoints(points, [points[1]!, points[4]!], 115)).toEqual([]) // all within reach
})

test("the hull goes round the outside alone", () => {
	const at = (x: number, y: number) => ({ x, y })
	expect(hullOf([at(0, 0), at(10, 0), at(5, 5), at(10, 10), at(0, 10), at(5, 0)]).length).toBe(4)
})

test("one label serves close spots; another only where it saves enough arrow; out of reach: none", () => {
	const yes = () => true
	expect(choosePlaces([[50, 60], [60, 55]], 3, 120, yes)).toEqual([0])
	expect(choosePlaces([[50, 390], [390, 50]], 3, 120, yes)).toEqual([0, 1])
	expect(choosePlaces([[50, 390], [390, 50]], 3, 120, () => false)).toEqual([0])
	expect(choosePlaces([[50, 390], [390, 50]], 1, 120, yes)).toEqual([0])
	expect(choosePlaces([[50, Infinity]], 3, 120, yes)).toBeNull()
})

test("an arrow meets a pad at its near edge", () => {
	const pad = [{ x: 80, y: -10 }, { x: 120, y: -10 }, { x: 120, y: 10 }, { x: 80, y: 10 }]
	expect(entry({ x: 0, y: 0 }, { x: 100, y: 0 }, pad)).toBeCloseTo(0.8)
	expect(entry({ x: 0, y: 50 }, { x: 100, y: 50 }, pad)).toBeNull()
})
