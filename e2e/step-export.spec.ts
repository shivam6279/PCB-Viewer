import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "@playwright/test"
import { hasCorpus } from "../tests/corpus/env"
import { CUBLI_DIR, zipTopLevel } from "./fixtures"

const SHOTS_DIR = process.env.SHOTS_DIR

test.skip(!hasCorpus, "local corpus not available")
test.use({ viewport: { width: 1600, height: 900 } })

test("Export STEP opens its settings beside the board, which shows as they export it; then saves the board as one STEP part: board, copper, solder mask, silkscreen and every part", async ({ page }) => {
	await page.goto("/")
	await page.getByTestId("zip-input").setInputFiles({ name: "Cubli.zip", mimeType: "application/zip", buffer: zipTopLevel(CUBLI_DIR) })
	await expect(page.locator('.sch-view[data-status="ready"][data-compiled="true"]')).toBeVisible({ timeout: 60_000 })
	await page.getByRole("tab", { name: "3D" }).click()
	await expect(page.locator('.view3d[data-status="ready"]')).toBeVisible({ timeout: 120_000 })
	const shown = () => page.evaluate(() => {
		const e = (document.querySelector(".view3d-canvas") as any).__view3d
		return { preview: e.exportPreviewShown as boolean, bodies: e.stats().shown as number, all: e.stats().bodies as number }
	})
	const before = await shown()
	expect(before.preview).toBe(false)

	await page.getByRole("button", { name: "Export STEP" }).click()
	const panel = page.getByRole("complementary", { name: "Export STEP" })
	await expect(panel).toBeVisible()
	await expect(page.getByRole("dialog")).toHaveCount(0)
	// Vias are left solid unless asked, small parts kept; the rest is on.
	for (const name of ["Drill via holes", "Copper under the solder mask", "Leave out small parts"]) await expect(panel.getByRole("checkbox", { name, exact: true })).not.toBeChecked()
	for (const name of ["One part", "Parts", "Copper", "Plated holes", "Solder mask", "Solder mask as one face", "Silkscreen"]) await expect(panel.getByRole("checkbox", { name, exact: true })).toBeChecked()
	// The board in the view becomes the export's own, with every part it writes: all of them, the
	// variant's not-fitted ones too (the view leaves those out).
	await expect(page.locator('.view3d[data-export-preview="ready"]')).toBeVisible({ timeout: 60_000 })
	expect(before.bodies).toBeLessThan(before.all)
	expect(await shown()).toEqual({ ...before, preview: true, bodies: before.all })
	await expect(panel.getByRole("status", { name: "Estimated size" })).toHaveText(/^Estimated size: \d+(\.\d)? (MB|KB)$/, { timeout: 120_000 })
	await expect(panel.getByRole("slider", { name: "Curve quality" })).toHaveAttribute("aria-valuetext", "Fine")
	if (SHOTS_DIR) await page.screenshot({ path: join(SHOTS_DIR, "step-panel.png") })
	// The copper under the mask only matters with both drawn; the mask's one face only with the mask.
	await panel.getByRole("checkbox", { name: "Solder mask", exact: true }).uncheck()
	// While the board is built for them: a wheel over the view, the board greyed.
	await expect(page.getByRole("status", { name: "Updating the view" })).toBeVisible()
	expect(await page.locator(".view3d-canvas").evaluate(el => getComputedStyle(el).filter)).toContain("grayscale")
	if (SHOTS_DIR) {
		await page.waitForTimeout(400)
		await page.screenshot({ path: join(SHOTS_DIR, "step-panel-updating.png") })
	}
	await expect(panel.getByRole("checkbox", { name: "Copper under the solder mask", exact: true })).toBeDisabled()
	await expect(panel.getByRole("checkbox", { name: "Solder mask as one face", exact: true })).toBeDisabled()
	await expect(page.locator('.view3d[data-export-preview="ready"]')).toBeVisible({ timeout: 60_000 })
	if (SHOTS_DIR) await page.screenshot({ path: join(SHOTS_DIR, "step-panel-no-mask.png") })
	await expect(page.getByRole("status", { name: "Updating the view" })).toHaveCount(0)
	await panel.getByRole("checkbox", { name: "Solder mask", exact: true }).check()
	await expect(page.locator('.view3d[data-export-preview="ready"]')).toBeVisible({ timeout: 60_000 })
	// Small parts: left out of the view at once, as many as the panel says.
	const sizeBefore = await panel.getByRole("status", { name: "Estimated size" }).textContent()
	await panel.getByRole("checkbox", { name: "Leave out small parts", exact: true }).check()
	const count = panel.getByRole("status", { name: "Small parts left out" })
	await expect(count).toHaveText(/^Leaves out \d+ of \d+ parts$/)
	const left = Number(/Leaves out (\d+)/.exec((await count.textContent())!)![1])
	expect(left).toBeGreaterThan(50)
	if (SHOTS_DIR) await page.screenshot({ path: join(SHOTS_DIR, "step-panel-small-3mm.png") })
	expect((await shown()).bodies).toBeLessThan(before.all)
	await expect(panel.getByRole("status", { name: "Estimated size" })).not.toHaveText(sizeBefore!)
	await panel.getByRole("slider", { name: "Small part size" }).fill("1")
	await expect(count).not.toContainText(`Leaves out ${left} of`, { timeout: 5_000 })
	if (SHOTS_DIR) await page.screenshot({ path: join(SHOTS_DIR, "step-panel-small.png") })
	await panel.getByRole("checkbox", { name: "Leave out small parts", exact: true }).uncheck()
	expect((await shown()).bodies).toBe(before.all)
	// How the copper and the mask are written: the board colour only without solid copper; painted pads
	// take it for the mask; a solid mask brings solid copper back.
	const copperAs = panel.getByRole("radiogroup", { name: "Copper as" }), maskAs = panel.getByRole("radiogroup", { name: "Solder mask as" })
	await expect(copperAs.getByRole("radio", { name: "Solid layers" })).toBeChecked()
	await expect(maskAs.getByRole("radio", { name: "Board colour" })).toBeDisabled()
	await copperAs.getByRole("radio", { name: "Painted pads" }).check()
	await expect(maskAs.getByRole("radio", { name: "Board colour" })).toBeChecked()
	await expect(panel.getByRole("checkbox", { name: "Copper under the solder mask", exact: true })).toBeDisabled()
	await expect(page.locator('.view3d[data-export-preview="ready"]')).toBeVisible({ timeout: 60_000 })
	if (SHOTS_DIR) await page.screenshot({ path: join(SHOTS_DIR, "step-panel-painted.png") })
	await panel.getByRole("checkbox", { name: "Copper", exact: true }).uncheck()
	await expect(maskAs.getByRole("radio", { name: "Board colour" })).toBeChecked()
	await expect(page.locator('.view3d[data-export-preview="ready"]')).toBeVisible({ timeout: 60_000 })
	if (SHOTS_DIR) await page.screenshot({ path: join(SHOTS_DIR, "step-panel-board-colour.png") })
	await panel.getByRole("checkbox", { name: "Copper", exact: true }).check()
	await maskAs.getByRole("radio", { name: "Solid layers" }).check()
	await expect(copperAs.getByRole("radio", { name: "Solid layers" })).toBeChecked()
	await expect(page.locator('.view3d[data-export-preview="ready"]')).toBeVisible({ timeout: 60_000 })
	const download = page.waitForEvent("download", { timeout: 120_000 })
	await panel.getByRole("button", { name: "Export", exact: true }).click()
	// The panel closes; the board is as it was.
	await expect(panel).toHaveCount(0)
	expect(await shown()).toEqual(before)
	const file = await download
	expect(file.suggestedFilename()).toBe("Cubli.step")
	const path = SHOTS_DIR ? join(SHOTS_DIR, "Cubli.step") : await file.path()
	if (SHOTS_DIR) await file.saveAs(path)
	const text = readFileSync(path, "latin1")
	expect(text.startsWith("ISO-10303-21;")).toBe(true)
	expect(text.trimEnd().endsWith("END-ISO-10303-21;")).toBe(true)
	// One part: no assembly, every model's bodies placed in it, named by physical designator.
	expect(text.match(/=PRODUCT\(/g)).toHaveLength(1)
	expect(text).not.toContain("NEXT_ASSEMBLY_USAGE_OCCURRENCE")
	expect(text).not.toMatch(/MAPPED_ITEM|REPRESENTATION_MAP/)
	const placed = [...text.matchAll(/=(?:MANIFOLD_SOLID_BREP|SHELL_BASED_SURFACE_MODEL|BREP_WITH_VOIDS)\('([^']+)'/g)].map(m => m[1])
	expect(placed).toEqual(expect.arrayContaining(["U13_ESC_1", "U13_ESC_2", "U13_ESC_3"]))
	expect(placed.length).toBeGreaterThan(400)
	await expect(page.getByRole("button", { name: "Export STEP" })).toBeEnabled()
})
