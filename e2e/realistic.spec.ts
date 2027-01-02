import { join } from "node:path"
import { expect, test, type Page } from "@playwright/test"
import { hasCorpus } from "../tests/corpus/env"
import { CUBLI_DIR, zipTopLevel } from "./fixtures"

const SHOTS_DIR = process.env.SHOTS_DIR
const shot = async (page: Page, name: string) => {
	if (SHOTS_DIR) await page.screenshot({ path: join(SHOTS_DIR, `${name}.png`) })
}

test.skip(!hasCorpus, "local corpus not available")
test.use({ viewport: { width: 1600, height: 900 } })
test.setTimeout(180_000)

async function openCubli(page: Page) {
	await page.goto("/")
	await page.getByTestId("zip-input").setInputFiles({ name: "Cubli.zip", mimeType: "application/zip", buffer: zipTopLevel(CUBLI_DIR) })
	await expect(page.locator('.sch-view[data-status="ready"][data-compiled="true"]')).toBeVisible({ timeout: 60_000 })
}

async function open3d(page: Page) {
	await page.getByRole("tab", { name: "3D" }).click()
	await expect(page.locator('.view3d[data-status="ready"]')).toBeVisible({ timeout: 120_000 })
}

const partAt = (page: Page, designator: string) =>
	page.evaluate(d => {
		const e = (document.querySelector(".view3d-canvas") as any).__view3d
		const c = e.scene.components.find((c: any) => c.designator === d)
		const [x0, y0, x1, y1] = c.outline
		return e.toClient((x0 + x1) / 2, (y0 + y1) / 2, c.side) as { x: number; y: number }
	}, designator)

test("the Realistic look: nothing of it loaded until chosen; for looking only; everything back with the Standard look", async ({ page }) => {
	const errors: string[] = []
	const realistic: string[] = []
	page.on("pageerror", e => errors.push(e.message))
	page.on("console", m => m.type() === "error" && !m.text().startsWith("Failed to load resource") && errors.push(m.text()))
	page.on("request", r => /realistic|shapes\.worker|tree\.worker/.test(r.url()) && realistic.push(r.url()))
	await openCubli(page)
	await open3d(page)
	const card = page.getByRole("region", { name: "View", exact: true })
	const view = page.locator(".view3d")
	const inspector = page.locator(".inspector")
	const snapshot = page.locator(".shot-tool")
	const solder = card.getByRole("switch", { name: "Solder" })
	const ruler = page.getByRole("button", { name: "Ruler" })
	const part = await partAt(page, "U13_ESC_3")
	await expect(card.getByRole("radio", { name: "Standard" })).toHaveAttribute("aria-checked", "true")
	await expect(card.getByRole("slider")).toHaveCount(0)
	await expect(solder).toHaveAttribute("aria-checked", "false")
	await expect(snapshot).toBeDisabled()
	await page.mouse.click(part.x, part.y)
	await expect(inspector).toContainText("U13_ESC")
	await page.waitForTimeout(500)
	expect(realistic).toEqual([])

	// Chosen: a loading screen, then the picture, with the solder on it and the selection put aside.
	await card.getByRole("radio", { name: "Realistic" }).click()
	await expect(page.getByText("Preparing the realistic view…")).toBeVisible()
	await expect(view).toHaveAttribute("data-look", "up", { timeout: 90_000 })
	await expect(page.getByText("Preparing the realistic view…")).toHaveCount(0)
	expect(realistic.length).toBeGreaterThan(0)
	await expect(solder).toHaveAttribute("aria-checked", "true")
	await expect(inspector).toHaveCount(0)
	await expect(ruler).toBeDisabled()
	await expect(snapshot).toBeEnabled({ timeout: 30_000 })
	await page.waitForTimeout(3000)
	await shot(page, "realistic")
	// Nothing is picked, measured or lit up; the view still turns.
	await page.mouse.click(part.x, part.y)
	await page.mouse.dblclick(part.x, part.y)
	await page.keyboard.press("m")
	await page.waitForTimeout(300)
	await expect(inspector).toHaveCount(0)
	await expect(page.locator(".measure-bar")).toHaveCount(0)
	const turned = () => page.evaluate(() => (document.querySelector(".view3d-canvas") as any).__view3d.getView().quaternion.toArray().join())
	const before = await turned()
	await page.mouse.move(part.x, part.y)
	await page.mouse.down()
	await page.mouse.move(part.x + 80, part.y + 160, { steps: 12 })
	await page.mouse.up()
	expect(await turned()).not.toBe(before)
	await page.waitForTimeout(2500)
	await shot(page, "realistic-turned")

	// Its settings: a slider, the lamps shown while it moves, and back to the defaults.
	const reset = card.getByRole("button", { name: "Restore defaults" })
	await expect(reset).toBeDisabled()
	await card.getByRole("slider", { name: "Direction" }).focus()
	await page.keyboard.press("ArrowRight")
	await expect(page.locator(".light-set")).toBeVisible()
	await expect(card.locator("output").first()).toHaveText("5°")
	await expect(page.locator(".light-set")).toHaveCount(0)
	await card.getByRole("radio", { name: "Capped" }).click()
	await reset.click()
	await expect(card.locator("output").first()).toHaveText("0°")
	await expect(card.getByRole("radio", { name: "Tented" })).toHaveAttribute("aria-checked", "true")

	// A snapshot started and stopped.
	await expect(snapshot).toBeEnabled()
	await snapshot.click()
	const sizes = page.getByRole("menu", { name: "Snapshot size" })
	await expect(sizes.getByRole("menuitem")).toHaveCount(3)
	await sizes.getByRole("menuitem", { name: "4K" }).click()
	await expect(snapshot).toContainText("%")
	await snapshot.click()
	await expect(snapshot).toHaveText("Snapshot", { timeout: 30_000 })

	// In the other views the selection is back; the choice is remembered; the Standard look is as it was.
	await page.getByRole("tab", { name: "PCB" }).click()
	await expect(inspector).toContainText("U13_ESC")
	await page.getByRole("tab", { name: "3D" }).click()
	await expect(inspector).toHaveCount(0)
	await card.getByRole("radio", { name: "Standard" }).click()
	await expect(inspector).toContainText("U13_ESC")
	await expect(solder).toHaveAttribute("aria-checked", "false")
	await expect(ruler).toBeEnabled()
	await expect(snapshot).toBeDisabled()
	await page.waitForTimeout(500)
	await shot(page, "realistic-off")
	expect(errors).toEqual([])
})

test("the Realistic look is remembered, and gives way while a STEP export is set up", async ({ page }) => {
	await page.addInitScript(() => localStorage.setItem("view3d.look", JSON.stringify({ look: "realistic", setup: "soft" })))
	await openCubli(page)
	await open3d(page)
	const card = page.getByRole("region", { name: "View", exact: true })
	const view = page.locator(".view3d")
	await expect(view).toHaveAttribute("data-look", "up", { timeout: 90_000 })
	await expect(card.getByRole("radio", { name: "Soft" })).toHaveAttribute("aria-checked", "true")
	await page.locator(".docbar-tool", { hasText: "Export STEP" }).click()
	await expect(view).not.toHaveAttribute("data-look")
	await expect(card.getByRole("radio", { name: "Realistic" })).toBeDisabled()
	await expect(view).toHaveAttribute("data-export-preview", "ready", { timeout: 60_000 })
	await page.locator(".docbar-tool", { hasText: "Export STEP" }).click()
	await expect(view).toHaveAttribute("data-look", "up", { timeout: 60_000 })
	await expect(card.getByRole("radio", { name: "Realistic" })).toHaveAttribute("aria-checked", "true")
})

test("the Realistic look says so when a worker of its own cannot start, and the Standard picture stays", async ({ page }) => {
	// (a browser that lets no worker start another: the tree's own worker finds nothing where its helpers should be)
	await page.addInitScript(() => {
		const Real = Worker
		window.Worker = class extends Real {
			constructor(url: string | URL, options?: WorkerOptions) {
				const at = new URL(url, location.href).href
				const code = `import ${JSON.stringify(at)}; const Real = Worker; self.Worker = class extends Real { constructor(u, o) { super(${JSON.stringify(location.origin + "/none.js")}, o) } }`
				super(/tree\.worker/.test(at) ? URL.createObjectURL(new Blob([code], { type: "text/javascript" })) : url, options)
			}
		}
	})
	await openCubli(page)
	await open3d(page)
	const card = page.getByRole("region", { name: "View", exact: true })
	await card.getByRole("radio", { name: "Realistic" }).click()
	await expect(page.locator(".view3d")).toHaveAttribute("data-look", "failed", { timeout: 60_000 })
	await expect(card).toContainText("Could not start")
	await expect(page.locator(".view3d-loading")).toHaveCount(0)
	await shot(page, "realistic-failed")
})
