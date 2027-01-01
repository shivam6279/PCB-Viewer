// .kicad_pcb -> what the 3D view needs beyond the scene: the layer stack, the board's colours (from
// its stackup) and each footprint's 3D models. A model is either embedded in the board (kicad-embed://,
// zstd-compressed) or a file of the project; models from KiCad's installed libraries are not in the
// project and are left out.
import { decompress } from "fzstd"
import type { Board3d, Board3dBody, Board3dColors, Board3dModel, Rgb, StackLayer } from "../3d/board3d"
import type { PcbScene } from "../pcb/scene"
import { basename, dirname, joinPath, normalizePath } from "../source/paths"
import { MILS_PER_MM } from "./geometry"
import { libraryModel } from "./library-models"
import { layerKey, layerThickness } from "./pcb"
import { atom, atoms, child, children, field, flag, nodes, num, type SNode } from "./sexpr"

const K = MILS_PER_MM
const MM = 0.0254

// Where the board's files are, to find model files by their paths.
export interface ModelFiles {
	boardPath: string // the .kicad_pcb, source-relative
	files: string[] // every file of the source
	extra?: unknown // what a page's own FindModel goes by, passed on as it is
}

// Where a model is, by the path a footprint names it with, for a page that knows better than to look for it: its key
// ("file:<path to read>"), null for none at all, undefined to look as ever.
export type FindModel = (path: string, where: ModelFiles | null) => string | null | undefined

const KICAD_COLORS: Record<string, Rgb> = {
	Green: [0.078, 0.302, 0.157],
	"Light Green": [0.357, 0.659, 0.047],
	"Saturated Green": [0.051, 0.408, 0.043],
	Red: [0.71, 0.075, 0.082],
	"Light Red": [0.824, 0.157, 0.055],
	"Red/Orange": [0.937, 0.231, 0.075],
	Blue: [0.008, 0.231, 0.635],
	"Light Blue 1": [0.235, 0.522, 0.639],
	"Light Blue 2": [0.157, 0.392, 0.533],
	"Green/Blue": [0.082, 0.275, 0.314],
	Black: [0.043, 0.043, 0.043],
	White: [0.961, 0.961, 0.961],
	Purple: [0.125, 0.008, 0.208],
	"Light Purple": [0.467, 0.122, 0.357],
	Yellow: [0.761, 0.765, 0],
	"FR4 natural": [0.898, 0.886, 0.741], // bare laminate: pale greenish cream, lighter than copper so traces read through the mask
	"FR4 natural, dark": [0.235, 0.204, 0.137],
	"PTFE natural": [0.984, 0.957, 0.808],
	"Polyimide": [0.639, 0.494, 0.122],
	"Phenolic natural": [0.6, 0.4, 0.12],
	"Aluminum": [0.8, 0.8, 0.8],
}

function stackColor(value: string | undefined): { rgb: Rgb; alpha: number } | null {
	if (!value) return null
	const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(value)
	if (hex) {
		const n = Number.parseInt(hex[1]!, 16)
		return { rgb: [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255], alpha: hex[2] ? Number.parseInt(hex[2], 16) / 255 : 1 }
	}
	const named = KICAD_COLORS[value]
	return named ? { rgb: named, alpha: 1 } : null
}

// The board's look, from the colours its stackup names; KiCad's defaults (green mask, white silkscreen)
// when it names none.
function boardColors(stackup: SNode | undefined): Board3dColors {
	const colorOf = (type: string) => stackColor(field(children(stackup, "layer").find(l => field(l, "type") === type), "color"))
	const dielectric = children(stackup, "layer").find(l => /core|prepreg/.test(field(l, "type") ?? ""))
	const topMask = colorOf("Top Solder Mask"), bottomMask = colorOf("Bottom Solder Mask")
	const topSilk = colorOf("Top Silk Screen"), bottomSilk = colorOf("Bottom Silk Screen")
	const core = stackColor(field(dielectric, "color")) ?? { rgb: KICAD_COLORS["FR4 natural"]!, alpha: 1 }
	const green = KICAD_COLORS.Green!
	return {
		background: [0.8, 0.8, 0.8],
		core: core.rgb,
		coreOpacity: 0.9,
		prepreg: core.rgb,
		prepregOpacity: 0.9,
		topMask: topMask?.rgb ?? green,
		topMaskOpacity: Math.min(topMask?.alpha ?? 1, 0.85),
		bottomMask: bottomMask?.rgb ?? topMask?.rgb ?? green,
		bottomMaskOpacity: Math.min(bottomMask?.alpha ?? topMask?.alpha ?? 1, 0.85),
		copper: [0.757, 0.663, 0.141],
		topSilk: topSilk?.rgb ?? [0.961, 0.961, 0.961],
		bottomSilk: bottomSilk?.rgb ?? topSilk?.rgb ?? [0.961, 0.961, 0.961],
	}
}

// The physical stack, top to bottom, in mils below the top surface. A board without a stackup gets
// its copper layers spread over its thickness (general thickness, else 1.6 mm).
export function kicadStackLayers(root: SNode): StackLayer[] {
	const out: StackLayer[] = []
	let z = 0
	const stackup = child(child(root, "setup"), "stackup")
	children(stackup, "layer").forEach((l, k) => {
		const name = atom(l) ?? ""
		const type = field(l, "type") ?? ""
		const t = layerThickness(l) * K
		if (/\.Cu$/.test(name)) {
			const th = t || 1.378
			out.push({ kind: "copper", key: layerKey(name), name, top: z, bottom: z + th, core: false })
			z += th
		} else if (type === "Top Solder Mask" || type === "Bottom Solder Mask") {
			const th = t || 0.4
			out.push({ kind: "mask", key: type.startsWith("Top") ? "TOPSOLDER" : "BOTTOMSOLDER", name, top: z, bottom: z + th, core: false })
			z += th
		} else if (t > 0 && (type === "core" || type === "prepreg" || /dielectric/i.test(name))) {
			out.push({ kind: "dielectric", key: `DIELECTRIC${k}`, name, top: z, bottom: z + t, core: type !== "prepreg" })
			z += t
		}
	})
	if (out.some(l => l.kind === "copper")) return out

	const copper = nodes(child(root, "layers")).map(l => atom(l) ?? "").filter(n => /\.Cu$/.test(n))
	const order = (n: string) => (n === "F.Cu" ? 0 : n === "B.Cu" ? 10_000 : Number(/^In(\d+)/.exec(n)?.[1] ?? 5000))
	copper.sort((a, b) => order(a) - order(b))
	const total = (num(child(child(root, "general"), "thickness"), 0, 1.6) || 1.6) * K
	const cu = 1.378, mask = 0.4
	const gap = (total - 2 * mask - copper.length * cu) / Math.max(1, copper.length - 1)
	const stack: StackLayer[] = [{ kind: "mask", key: "TOPSOLDER", name: "F.Mask", top: 0, bottom: mask, core: false }]
	z = mask
	copper.forEach((name, k) => {
		stack.push({ kind: "copper", key: layerKey(name), name, top: z, bottom: z + cu, core: false })
		z += cu
		if (k < copper.length - 1) {
			stack.push({ kind: "dielectric", key: `DIELECTRIC${k}`, name: `Dielectric ${k + 1}`, top: z, bottom: z + gap, core: true })
			z += gap
		}
	})
	stack.push({ kind: "mask", key: "BOTTOMSOLDER", name: "B.Mask", top: z, bottom: z + mask, core: false })
	return stack
}

// A column-major 4x4 matrix.
type Mat = number[]

function mul(a: Mat, b: Mat): Mat {
	const o = new Array<number>(16).fill(0)
	for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!
	return o
}
const translate = (x: number, y: number, z: number): Mat => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]
const scale = (x: number, y: number, z: number): Mat => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1]
function rotate(axis: "x" | "y" | "z", deg: number): Mat {
	const a = (deg * Math.PI) / 180
	const c = Math.cos(a), s = Math.sin(a)
	if (axis === "x") return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]
	if (axis === "y") return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]
	return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
}

const xyz = (n: SNode | undefined, fallback: number): [number, number, number] => {
	const v = child(n, "xyz")
	return [num(v, 0, fallback), num(v, 1, fallback), num(v, 2, fallback)]
}

export function kicadBoard3d(root: SNode, scene: PcbScene, where: ModelFiles | null, findModel?: FindModel): Board3d {
	const stack = kicadStackLayers(root)
	const thickness = stack[stack.length - 1]!.bottom
	const models = new Map<string, Board3dModel>()
	const bodies: Board3dBody[] = []
	const byLower = new Map<string, string>()
	const byName = new Map<string, string>()
	for (const f of where?.files ?? []) {
		byLower.set(f.toLowerCase(), f)
		byName.set(basename(f).toLowerCase(), byName.get(basename(f).toLowerCase()) ?? f)
	}
	const boardDir = where ? dirname(where.boardPath) : ""
	const boardMajor = kicadMajor(root)

	// A model's file in the source: its own path (project-relative or ${KIPRJMOD}), else a file of the
	// same name anywhere in the source (libraries kept in the project under another variable). STEP is
	// preferred: a .wrl named by the footprint is looked for as .step / .stp beside it.
	const findFile = (path: string): string | null => {
		const unix = path.replaceAll("\\", "/")
		const local = unix.replace(/^\$\{KIPRJMOD\}\/?/, "").replace(/^\$\(KIPRJMOD\)\/?/, "")
		const stem = local.replace(/\.(wrl|step|stp|wings)$/i, "")
		const candidates = [local, `${stem}.step`, `${stem}.stp`, `${stem}.STEP`, `${stem}.STP`].filter(c => /\.(step|stp)$/i.test(c))
		for (const c of candidates) {
			if (c.startsWith("$")) continue
			const joined = c.startsWith("/") || /^[a-z]:/i.test(c) ? null : joinPath(boardDir, c)
			const hit = joined ? byLower.get((normalizePath(joined) ?? joined).toLowerCase()) : undefined
			if (hit) return hit
		}
		for (const c of candidates) {
			const hit = byName.get(basename(c).toLowerCase())
			if (hit) return hit
		}
		return null
	}

	const fps = [...children(root, "footprint"), ...children(root, "module")]
	fps.forEach((fp, index) => {
		const c = scene.components[index]
		if (!c) return
		for (const m of children(fp, "model")) {
			if (flag(m, "hide")) continue
			const path = atom(m) ?? ""
			let key: string | null = null
			const known = findModel?.(path, where)
			if (known !== undefined) key = known
			else if (path.startsWith("kicad-embed://")) {
				const name = path.slice("kicad-embed://".length)
				if (!/\.(step|stp)$/i.test(name)) continue
				key = `embed:${name}`
			} else {
				// A file of the project first (a copy kept with it wins), else KiCad's own library.
				const file = findFile(path)
				const lib = file ? null : libraryModel(path, boardMajor)
				if (file) key = `file:${file}`
				else if (lib) key = `lib:${lib.major}:${boardMajor}:${lib.path}`
			}
			if (!key) continue
			if (!models.has(key)) models.set(key, { key, name: basename(path.replaceAll("\\", "/")) })
			const offset = child(m, "offset") ?? child(m, "at")
			const inches = !child(m, "offset") && child(m, "at") !== undefined // KiCad 5 wrote (at) in inches
			const [ox, oy, oz] = xyz(offset, 0).map(v => (inches ? v * 25.4 : v)) as [number, number, number]
			const [sx, sy, sz] = xyz(child(m, "scale"), 1)
			const [rx, ry, rz] = xyz(child(m, "rotate"), 0)
			const bottom = c.side === "bottom"
			let place = mul(translate(c.x * MM, c.y * MM, bottom ? -thickness * MM : 0), rotate("z", c.rotation))
			if (bottom) place = mul(place, rotate("x", 180))
			place = mul(place, translate(ox, oy, oz))
			place = mul(place, rotate("z", -rz))
			place = mul(place, rotate("y", -ry))
			place = mul(place, rotate("x", -rx))
			place = mul(place, scale(sx, sy, sz))
			const opacity = num(child(m, "opacity"), 0, 1)
			bodies.push({
				component: index,
				side: c.side,
				contour: c.box.length === 8 ? [[...c.box]] : [],
				standoff: 0,
				height: 0,
				color: [0.5, 0.5, 0.5],
				opacity: opacity > 0 ? opacity : 1,
				model: key,
				x: c.x,
				y: c.y,
				rx: 0,
				ry: 0,
				rz: 0,
				dz: 0,
				place,
			})
		}
	})
	return { thickness, stack, colors: boardColors(child(child(root, "setup"), "stackup")), bodies, models: [...models.values()] }
}

// An embedded file's bytes: zstd inside base64. The board keeps the data; a footprint may keep its own.
// Where an embedded file's data stands: the same node in the next version of a board, unless it was edited itself.
export function embeddedNode(root: SNode, key: string): SNode | undefined {
	const name = key.slice("embed:".length)
	for (const o of [root, ...children(root, "footprint"), ...children(root, "module")]) {
		const data = child(children(child(o, "embedded_files"), "file").find(f => field(f, "name") === name), "data")
		if (data && atoms(data).some(a => a.trim())) return data
	}
	return undefined
}

export function embeddedFile(root: SNode, key: string): Uint8Array | null {
	const data = atoms(embeddedNode(root, key)).join("").replace(/\s+/g, "")
	if (!data) return null
	return decompress(Uint8Array.from(atob(data), ch => ch.charCodeAt(0)))
}

// The KiCad major version that saved a board: its generator version, else its file format date.
export function kicadMajor(root: SNode): number {
	const generator = Number.parseInt(field(root, "generator_version") ?? "", 10)
	if (Number.isFinite(generator)) return generator
	const v = num(child(root, "version"))
	// KiCad 6 wrote 20211014, 7 20221018, 8 20240108, 9 20241229; 10 from 2025.
	return v >= 20250000 ? 10 : v >= 20241200 ? 9 : v >= 20240000 ? 8 : v >= 20221000 ? 7 : 6
}
