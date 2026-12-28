import { expect, test } from "vitest"
import { copperView, nextCopperView } from "./copper-view"

test("selected copper shows in place unless path view or a layer mode is on", () => {
	expect(copperView("all", false)).toBe("normal")
	expect(copperView("all", true)).toBe("path")
	expect(copperView("only", true)).toBe("single")
	expect(copperView("highlight", true)).toBe("highlight")
})

test("Shift+S steps normal, path, single layer and round again", () => {
	expect(nextCopperView("normal")).toBe("path")
	expect(nextCopperView("path")).toBe("single")
	expect(nextCopperView("single")).toBe("normal")
	expect(nextCopperView("highlight")).toBe("single") // as Shift+S goes without copper selected
})
