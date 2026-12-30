import { expect, test } from "vitest"
import { fitBar, type BarItem } from "./docbar-fit"

const items: BarItem[] = [
	{ key: "export", side: "left", width: 120 },
	{ key: "gear", side: "right", width: 36 },
	{ key: "sheet", side: "left", width: 300, min: 100 },
]

test("everything stays on a wide bar", () => {
	expect(fitBar(1000, 200, items)).toEqual({ folded: [], left: 420, tight: false })
})

test("a long sheet name is cut before anything folds away", () => {
	expect(fitBar(500, 200, items)).toEqual({ folded: [], left: 256, tight: false })
})

test("items fold in order, leaving room for the More button", () => {
	expect(fitBar(463, 200, items).folded).toEqual(["export"])
	expect(fitBar(340, 200, items).folded).toEqual(["export", "gear"])
	expect(fitBar(300, 200, items).folded).toEqual(["export", "gear", "sheet"])
})

test("only the tabs' padding gives when they are all that is left", () => {
	expect(fitBar(236, 200, items).tight).toBe(false)
	expect(fitBar(235, 200, items)).toEqual({ folded: ["export", "gear", "sheet"], left: 0, tight: true })
})
