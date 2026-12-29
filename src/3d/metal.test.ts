import { expect, test } from "vitest"
import { finishes, partKind, type PartColor } from "./metal"

// A part's colours with their areas (mm2), as its model has them; which of them are metal
const metals = (designator: string, size: number, ...colors: [number, number, number, number][]) => {
	const whole = colors.reduce((s, c) => s + c[3], 0)
	const parts = colors.map(([r, g, b, area]): PartColor => ({ rgb: [r, g, b], share: area / whole }))
	return finishes(parts, partKind(designator), size)
}
const BARE = [0.588, 0.635, 0.855] as const, BLACK = [0.063, 0.063, 0.063] as const

test("leads, cans, lids and gold are metal; the body and its print are not", () => {
	expect(metals("U4", 4, [...BLACK, 17], [0.655, 0.655, 0.655, 7.5], [0.91, 0.91, 0.91, 0.4])).toEqual(["plain", "metal", "plain"])
	expect(metals("C3", 13, [0.494, 0.557, 0.596, 217], [0.071, 0.071, 0.071, 135])).toEqual(["metal", "plain"])
	expect(metals("U6", 2.9, [0.91, 0.91, 0.922, 12.4])).toEqual(["metal"])
	expect(metals("Y1", 4, [0.929, 0.745, 0.318, 13], [...BLACK, 20], [...BARE, 7])).toEqual(["metal", "plain", "metal"])
	expect(metals("U1", 3.2, [...BLACK, 9.5], [1, 1, 1, 3.5])).toEqual(["plain", "metal"]) // white leads
})

test("the colour of an uncoloured body: metal, but for ceramic and plastic beside other metal", () => {
	expect(metals("J1", 12.6, [...BARE, 307], [...BLACK, 100], [0.886, 0.698, 0.184, 8])[0]).toBe("metal") // a USB shell
	expect(metals("B1", 16, [0.525, 0.525, 0.525, 200], [...BARE, 63])).toEqual(["metal", "metal"]) // a coin cell and its tab
	expect(metals("C18", 3.7, [...BARE, 10.1], [0.651, 0.671, 0.651, 7.2])).toEqual(["plain", "metal"])
	expect(metals("C1", 2, [...BARE, 5.6], [0.2, 0.043, 0, 3.8])).toEqual(["metal", "plain"]) // its end caps
	expect(metals("P5", 11.7, [...BARE, 235], [0.38, 0.341, 0.302, 25])).toEqual(["plain", "metal"])
})

test("resistors' ceramic, LEDs, coils and big one-colour models are not metal", () => {
	expect(metals("R2", 1.8, [0.871, 0.871, 0.871, 6.4], [0.525, 0.525, 0.525, 1.7], [0.051, 0.051, 0.051, 0.8])).toEqual(["plain", "metal", "plain"])
	expect(metals("D6", 1.9, [0.91, 0.91, 0.91, 3.8], [0.886, 0.698, 0.184, 2.7])).toEqual(["plain", "plain"])
	expect(metals("D8", 1.1, [...BARE, 1], [0.929, 0.745, 0.318, 0.9], [1, 1, 1, 0.8])).toEqual(["plain", "plain", "plain"])
	expect(metals("D3", 3.2, [...BLACK, 9], [...BARE, 1.2])).toEqual(["plain", "metal"]) // a diode's leads
	expect(metals("L1", 6.4, [0.525, 0.525, 0.525, 65.7], [0.651, 0.671, 0.651, 12.3])).toEqual(["plain", "metal"])
	expect(metals("U1", 39.5, [0.6, 0.6, 0.6, 10024])).toEqual(["plain"])
	expect(metals("J5", 27.9, [0.6, 0.6, 0.6, 900])).toEqual(["metal"]) // a screw terminal
})

test("pins of brown gold are metal on a connector only; its yellow housing gets a gloss", () => {
	expect(metals("J2", 9.8, [0.729, 0.357, 0.024, 95], [0.031, 0.031, 0.031, 77])).toEqual(["metal", "plain"])
	expect(metals("C5", 2, [0.478, 0.235, 0, 3], [0.6, 0.6, 0.6, 3])).toEqual(["plain", "metal"])
	expect(metals("J1", 20, [0.902, 0.714, 0, 500], [0.655, 0.427, 0.035, 30])).toEqual(["gloss", "metal"])
})
