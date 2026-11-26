import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { expect, test, type Page } from "@playwright/test"
import { zipSync } from "fflate"

// KiCad's demo projects (the demos folder of the KiCad source), KICAD_CORPUS to override.
const KICAD_CORPUS = process.env.KICAD_CORPUS ?? "D:/Projects/KiCad-demos"
const SHOTS_DIR = process.env.SHOTS_DIR
const shot = async (page: Page, name: string) => {
	if (SHOTS_DIR) await page.screenshot({ path: join(SHOTS_DIR, `${name}.png`) })
}

test.skip(!existsSync(KICAD_CORPUS), "KiCad demos not available")
test.use({ viewport: { width: 1905, height: 916 } })
test.setTimeout(180_000)

// A whole project folder, sub-folders (model libraries) included.
function zipFolder(dir: string): Buffer {
	const files: Record<string, Uint8Array> = {}
	const walk = (d: string) => {
		for (const name of readdirSync(d)) {
			const p = join(d, name)
			if (statSync(p).isDirectory()) walk(p)
			else files[relative(dir, p).replaceAll("\\", "/")] = new Uint8Array(readFileSync(p))
		}
	}
	walk(dir)
	return Buffer.from(zipSync(files))
}

async function open(page: Page, folder: string, title: string) {
	// Local projects need nothing from GitHub: keep the start page's index check off its hourly limit.
	await page.route("https://api.github.com/**", route => route.abort())
	await page.goto("/")
	await page.getByTestId("zip-input").setInputFiles({ name: `${folder}.zip`, mimeType: "application/zip", buffer: zipFolder(join(KICAD_CORPUS, folder)) })
	// A folder holding several projects asks which one.
	const pick = page.getByRole("button", { name: `${title}.kicad_pro`, exact: true })
	const pcbTab = page.getByRole("tab", { name: "PCB" })
	await Promise.race([pick.waitFor({ timeout: 60_000 }).then(() => pick.click()), pcbTab.waitFor({ timeout: 60_000 })])
	// A project with schematics opens on them; the board is a tab away.
	await pcbTab.click()
	await page.waitForFunction(() => (document.querySelector(".pcb-canvas") as any)?.__pcb?.scene, null, { timeout: 60_000 })
	await page.waitForTimeout(1000)
}

// Models: embedded in the board (royalblue), files of the project (cm5_minima), KiCad's own library
// (all three; fetched from KiCad's published library). The royalblue LED's model is in no library release.
for (const [folder, title, bodies, missing] of [
	["royalblue54L_feather", "RoyalBlue54L-Feather", 55, 1],
	["cm5_minima", "CM5_MINIMA_3", 61, 0],
	["pic_programmer", "pic_programmer", 54, 0],
] as const) {
	test(`${folder}: the board opens in PCB, 3D and BOM`, async ({ page }) => {
		const errors: string[] = []
		page.on("pageerror", e => errors.push(e.message))
		await open(page, folder, title)
		await expect(page).toHaveTitle(`PCBV-${title}`)
		await shot(page, `kicad-${folder}-pcb`)
		const parts = await page.evaluate(() => (document.querySelector(".pcb-canvas") as any).__pcb.scene.components.length)
		expect(parts).toBeGreaterThan(0)

		await page.getByRole("tab", { name: "3D" }).click()
		await expect(page.locator('.view3d[data-status="ready"]')).toBeVisible({ timeout: 120_000 })
		await page.waitForTimeout(500)
		await shot(page, `kicad-${folder}-3d`)
		const stats = await page.evaluate(() => (document.querySelector(".view3d-canvas") as any).__view3d.stats())
		console.log(folder, JSON.stringify(stats))
		expect(stats.bodies).toBe(bodies)
		expect(stats.failed).toBe(missing)

		await page.getByRole("tab", { name: "BOM" }).click()
		await page.waitForTimeout(500)
		await shot(page, `kicad-${folder}-bom`)
		expect(errors).toEqual([])
	})
}

test("a KiCad part and its pad's net are picked and shown in the inspector", async ({ page }) => {
	const errors: string[] = []
	page.on("pageerror", e => errors.push(e.message))
	await open(page, "pic_programmer", "pic_programmer")
	// A through-hole pad of U1 with a net, in client coordinates.
	const p = await page.evaluate(() => {
		const pcb = (document.querySelector(".pcb-canvas") as any).__pcb
		const s = pcb.scene
		const pad = s.objects.find((o: any) => o.kind === "pad" && o.net && s.components[o.component]?.designator === "U1")
		return { ...pcb.toClient(pad.at[0], pad.at[1]), net: pad.net as string }
	})
	await page.mouse.click(p.x, p.y)
	const part = page.getByRole("complementary", { name: "Component properties" })
	await expect(part.locator(".inspector-head .title")).toHaveText("U1")
	await page.mouse.click(p.x, p.y)
	const pad = page.getByRole("complementary", { name: "Pad properties" })
	await expect(pad).toContainText(p.net)
	await pad.getByRole("button", { name: p.net }).first().click()
	await expect(page.getByRole("complementary", { name: "Net properties" }).locator(".inspector-head .title")).toHaveText(p.net)
	await shot(page, "kicad-net")
	expect(errors).toEqual([])
})

test("KiCad schematics: the hierarchy, each instance's designators, a part and a net picked", async ({ page }) => {
	const errors: string[] = []
	page.on("pageerror", e => errors.push(e.message))
	await page.route("https://api.github.com/**", route => route.abort())
	await page.goto("/")
	await page.getByTestId("zip-input").setInputFiles({ name: "complex_hierarchy.zip", mimeType: "application/zip", buffer: zipFolder(join(KICAD_CORPUS, "complex_hierarchy")) })
	const tree = page.getByRole("navigation", { name: "Project" })
	await expect(tree.getByText("complex_hierarchy.kicad_sch", { exact: false }).first()).toBeVisible({ timeout: 60_000 })
	await expect(page.locator('.sch-view[data-status="ready"][data-compiled="true"]')).toBeVisible({ timeout: 60_000 })
	await shot(page, "kicad-sch-root")

	// The same sheet placed twice: each instance shows its own designators.
	await tree.getByRole("button", { name: "Expand ampli_ht.kicad_sch" }).click()
	for (const [name, prefix] of [["ampli_ht_vertical", "R2"], ["ampli_ht_horizontal", "R3"]] as const) {
		await tree.getByText(name, { exact: false }).first().click()
		const nodeId = await page.getByRole("button", { name: "Sheet", exact: true }).getAttribute("data-sheet")
		const view = page.locator(`.sch-view[data-node="${nodeId}"][data-status="ready"][data-compiled="true"]`)
		await expect(view).toBeVisible({ timeout: 30_000 })
		const designators = await view.locator('g[data-k="34"] text').allTextContents()
		expect(designators.filter(d => /^R\d/.test(d)).every(d => d.startsWith(prefix)), designators.join(" ")).toBe(true)
		await shot(page, `kicad-sch-${name}`)
	}

	// A part: its inspector names it.
	const view = page.locator('.sch-view[data-status="ready"][data-compiled="true"]')
	const part = view.locator('g[data-k="1"]').first()
	const b = (await part.boundingBox())!
	await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
	await expect(page.locator(".inspector")).toBeVisible()
	await shot(page, "kicad-sch-part")
	await page.keyboard.press("Escape")

	// A wire: its net.
	const wire = view.locator('g[data-k="27"] polyline.net-line').first()
	const w = (await wire.boundingBox())!
	await page.mouse.click(w.x + w.width / 2, w.y + w.height / 2)
	await expect(page.locator(".inspector")).toBeVisible()
	await shot(page, "kicad-sch-net")
	expect(errors).toEqual([])
})

test("KiCad schematics export to PDF: a page per sheet instance, links and menus", async ({ page }) => {
	const errors: string[] = []
	page.on("pageerror", e => errors.push(e.message))
	await page.route("https://api.github.com/**", route => route.abort())
	await page.goto("/")
	await page.getByTestId("zip-input").setInputFiles({ name: "complex_hierarchy.zip", mimeType: "application/zip", buffer: zipFolder(join(KICAD_CORPUS, "complex_hierarchy")) })
	await expect(page.locator('.sch-view[data-status="ready"][data-compiled="true"]')).toBeVisible({ timeout: 60_000 })
	await page.getByRole("button", { name: "Export PDF" }).click()
	const dialog = page.getByRole("dialog", { name: "Export PDF" })
	const download = page.waitForEvent("download", { timeout: 120_000 })
	await dialog.getByRole("button", { name: "Export" }).click()
	const file = await download
	const path = SHOTS_DIR ? join(SHOTS_DIR, "kicad-complex_hierarchy.pdf") : await file.path()
	if (SHOTS_DIR) await file.saveAs(path)
	const pdf = readFileSync(path, "latin1")
	expect(pdf.startsWith("%PDF-")).toBe(true)
	// The root and both instances of the shared sheet.
	expect(pdf.match(/\/Type \/Page\b(?!s)/g)?.length ?? 0).toBe(3)
	expect(pdf).toMatch(/\/S \/JavaScript \/JS \(P\(this,\d+\); *\)/)
	expect(pdf).toMatch(/\/S \/JavaScript \/JS \(N\(this,\d+\); *\)/)
	expect(errors).toEqual([])
})
