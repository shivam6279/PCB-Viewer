import { readdirSync, readFileSync } from "node:fs"
import { join, resolve, sep } from "node:path"
import { expect, test } from "vitest"

// src/core reads, draws and compares boards and sheets for any page that wants it: nothing in it may need this site's
// own pages, a user interface library or the browser's storage of settings.
const CORE = import.meta.dirname
const UI = /^(react|react-dom|lucide-react|@testing-library)(\/|$)|^zustand$|^zustand\/(?!vanilla)/

export function outside(file: string, text: string): string[] {
	const out: string[] = []
	for (const m of text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']|new URL\(\s*["'](\.[^"']+)["']/g)) {
		const name = (m[1] ?? m[2])!
		if (name.startsWith(".") ? !resolve(file, "..", name).startsWith(CORE + sep) : UI.test(name)) out.push(name)
	}
	if (/\blocalStorage\b/.test(text)) out.push("localStorage")
	return out
}

test("what counts as outside", () => {
	const at = join(CORE, "3d", "x.ts")
	expect(outside(at, 'import { a } from "../pcb/scene"\nimport { createStore } from "zustand/vanilla"\nnew URL("./y.worker.ts", import.meta.url)')).toEqual([])
	expect(outside(at, 'import { a } from "../../app/store"\nimport type { b } from "react"\nimport { create } from "zustand"\nawait import("../../shell/x")\nlocalStorage.getItem("k")')).toEqual(["../../app/store", "react", "zustand", "../../shell/x", "localStorage"])
})

test("the core needs nothing outside itself", () => {
	const files = readdirSync(CORE, { recursive: true, encoding: "utf8" }).filter(f => /\.(tsx?|glsl)$/.test(f) && f !== "boundary.test.ts")
	expect(files.length).toBeGreaterThan(100)
	expect(files.filter(f => f.endsWith(".tsx"))).toEqual([])
	const bad = files.flatMap(f => outside(join(CORE, f), readFileSync(join(CORE, f), "utf8")).map(n => `${f}: ${n}`))
	expect(bad).toEqual([])
})
