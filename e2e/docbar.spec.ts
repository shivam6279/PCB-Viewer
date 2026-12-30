import { join } from "node:path"
import { expect, test, type Page } from "@playwright/test"
import { hasCorpus } from "../tests/corpus/env"
import { CUBLI_DIR, zipTopLevel } from "./fixtures"

const shot = async (page: Page, name: string) => {
	if (process.env.SHOTS_DIR) await page.screenshot({ path: join(process.env.SHOTS_DIR, `docbar-${name}.png`) })
}

test.skip(!hasCorpus, "local corpus not available")
test.use({ viewport: { width: 1600, height: 800 } })
test.setTimeout(180_000)

// Nothing on the bar lies over or past anything else, and every tab shows its whole name.
const overlaps = (page: Page) =>
	page.evaluate(() => {
		const bar = document.querySelector(".docbar")!.getBoundingClientRect()
		const parts = [...document.querySelectorAll<HTMLElement>(".docbar-item, .tab, .docbar-more")].map(e => ({ name: e.dataset.item ?? e.textContent!, r: e.getBoundingClientRect(), cut: e.classList.contains("tab") && e.scrollWidth > e.clientWidth }))
		parts.sort((a, b) => a.r.left - b.r.left)
		return parts.flatMap((p, i) => (p.cut || p.r.left < bar.left - 0.5 || p.r.right > bar.right + 0.5 || (i && p.r.left < parts[i - 1]!.r.right - 0.5) ? [p.name] : []))
	})

test("the tabs stay whole as the window narrows; the other tools gather in the More menu", async ({ page }) => {
	const errors: string[] = []
	page.on("pageerror", e => errors.push(e.message))
	await page.route("https://api.github.com/**", r => r.abort())
	await page.goto("/")
	await page.getByTestId("zip-input").setInputFiles({ name: "Cubli.zip", mimeType: "application/zip", buffer: zipTopLevel(CUBLI_DIR) })
	await expect(page.locator('.sch-view[data-status="ready"][data-compiled="true"]')).toBeVisible({ timeout: 60_000 })
	const more = page.getByRole("button", { name: "More", exact: true })
	const menu = page.getByRole("group", { name: "More tools" })

	for (const tab of ["SCH", "PCB", "3D", "BOM"]) {
		await page.setViewportSize({ width: 1600, height: 800 })
		await page.getByRole("tab", { name: tab }).click()
		await expect(more).toHaveCount(0)
		// In small steps: a fold that undoes itself shows only within a few pixels of one width.
		for (let width = 1100; width >= 500; width -= 10) {
			await page.setViewportSize({ width, height: 800 })
			await page.waitForTimeout(20)
			expect(await overlaps(page), `${tab} at ${width}`).toEqual([])
			if (width === 700 || width === 500) await shot(page, `${tab}-${width}`)
		}
		await more.click()
		await expect(menu.getByRole("button", { name: "Preferences" })).toBeVisible()
		await shot(page, `${tab}-menu`)
		await page.keyboard.press("Escape")
		await expect(menu).toHaveCount(0)
	}

	// The tools work from the menu.
	await page.getByRole("tab", { name: "PCB" }).click()
	await more.click()
	await menu.getByRole("button", { name: "Ruler" }).click()
	await expect(menu).toHaveCount(0)
	await more.click()
	await expect(menu.getByRole("button", { name: "Ruler" })).toHaveAttribute("aria-pressed", "true")
	await menu.getByRole("button", { name: "Preferences" }).click()
	// The window it opened outlives the button's move back onto the bar.
	await page.setViewportSize({ width: 1600, height: 800 })
	await expect(page.getByRole("dialog", { name: "Preferences" })).toBeVisible()
	await page.keyboard.press("Escape")
	await expect(more).toHaveCount(0)

	await page.setViewportSize({ width: 500, height: 800 })
	await page.getByRole("tab", { name: "SCH" }).click()
	await more.click()
	await menu.getByRole("button", { name: "Sheet" }).click()
	await shot(page, "sheets")
	await menu.getByRole("option").nth(1).click()
	await expect(menu).toHaveCount(0)
	expect(errors).toEqual([])
})
