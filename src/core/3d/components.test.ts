import { expect, test } from "vitest"
import { clearSplit, stepGeometry } from "./components"
import type { StepMesh } from "./step-mesh"

// Triangles, each of its own corners, as opaque as given (0: no colour in the file)
const model = (...alphas: number[]): StepMesh => ({
	positions: new Float32Array(alphas.length * 9),
	normals: new Float32Array(alphas.length * 9),
	colors: new Uint8Array(alphas.flatMap(a => [0, 1, 2].flatMap(() => [255, 0, 0, a]))),
	index: new Uint32Array(alphas.length * 3).map((_, i) => i),
})
const split = (m: StepMesh) => clearSplit(m, stepGeometry(m, [0, 0, 1]))

test("a solid model stays whole, colours in the file or not", () => {
	expect(split(model(255, 0))).toBeNull()
})

test("a see-through solid is drawn apart, as opaque as the file says", () => {
	const { solid, clear } = split(model(255, 102, 0))!
	expect([...solid!.index!.array]).toEqual([0, 1, 2, 6, 7, 8])
	expect([...clear.index!.array]).toEqual([3, 4, 5])
	expect(clear.getAttribute("color").getW(3)).toBeCloseTo(0.4)
})

test("a model see-through all over has no solid half", () => {
	expect(split(model(51, 51))!.solid).toBeNull()
})
