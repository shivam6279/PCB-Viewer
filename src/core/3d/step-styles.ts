// Colours a STEP file assigns to its solids and faces (STYLED_ITEM -> ... -> COLOUR_RGB), read from the
// file's text, as written (sRGB). occt-import-js misses some of them (Amass MR30 connectors: every face
// styled yellow, yet it returns none) and resolves part-vs-solid colours inconsistently, so the STEP
// worker takes the solids' colours from here. Pure.
export type StepRgb = [number, number, number]

export interface StepSolid {
	// The solid's colour: its own style or the whole part's (a style on the shape representation, e.g.
	// a SolidWorks part appearance). In a part of several solids each solid
	// keeps its own (MPU6050 body black, XB3 module shield silver and PCB dark, though both parts are
	// styled lavender); in a one-solid part the style the file lists first wins (CAP 1206-0.8mm: part
	// lavender first, solid brown -> lavender; LED 0603 Lens GREEN: solid green first -> green).
	color: StepRgb | null
	faces: (StepRgb | null)[] // each face's own style, in shell order
	opacity?: number // below 1: see-through (left out when it is not)
	faceOpacity?: (number | null)[] // the same of each face with a style of its own (left out when none is see-through)
}

export interface StepStyles {
	solids: StepSolid[] // in the order the file's shape representation lists them
	colors: StepRgb[] // every distinct colour used
}

interface Entity {
	type: string
	args: string
	order: number // position in the file
}

export function parseStepEntities(text: string): Map<number, Entity> {
	const out = new Map<number, Entity>()
	const data = text.indexOf("DATA;")
	const re = /#(\d+)\s*=\s*([A-Z0-9_]*)\s*\(([\s\S]*?)\)\s*;\s*(?=#\d+\s*=|ENDSEC)/g
	re.lastIndex = data >= 0 ? data : 0
	let order = 0
	for (let m = re.exec(text); m; m = re.exec(text)) out.set(Number(m[1]), { type: m[2] || "COMPLEX", args: m[3]!, order: order++ })
	return out
}

// The colours STEP knows by name (DRAUGHTING_PRE_DEFINED_COLOUR), written in place of a COLOUR_RGB of the same value
const NAMED: Record<string, StepRgb> = {
	red: [1, 0, 0],
	green: [0, 1, 0],
	blue: [0, 0, 1],
	yellow: [1, 1, 0],
	magenta: [1, 0, 1],
	cyan: [0, 1, 1],
	black: [0, 0, 0],
	white: [1, 1, 1],
}

const refs = (args: string) => [...args.matchAll(/#(\d+)/g)].map(m => Number(m[1]))

export function stepStyles(text: string): StepStyles | null {
	const e = parseStepEntities(text)
	const colourOf = new Map<number, StepRgb | null>()
	// The first COLOUR_RGB reachable from an entity (a style assignment chain).
	const findColour = (id: number, depth = 0): StepRgb | null => {
		if (colourOf.has(id)) return colourOf.get(id)!
		const ent = e.get(id)
		let c: StepRgb | null = null
		if (ent && depth < 12) {
			if (ent.type === "COLOUR_RGB") {
				const n = ent.args.split(",").slice(1).map(s => Number.parseFloat(s.trim()))
				if (n.length === 3 && n.every(Number.isFinite)) c = [n[0]!, n[1]!, n[2]!]
			} else if (ent.type === "DRAUGHTING_PRE_DEFINED_COLOUR") c = NAMED[ent.args.replace(/['\s]/g, "").toLowerCase()] ?? null
			else if (ent.type !== "CURVE_STYLE")
				for (const r of refs(ent.args)) {
					c = findColour(r, depth + 1)
					if (c) break
				}
		}
		colourOf.set(id, c)
		return c
	}
	// How opaque a style is: 1 less its SURFACE_STYLE_TRANSPARENT. A transparency of 1 would be a part nobody can see;
	// exporters write it on solid black diodes and chips, so it is taken as not set.
	const opacityOf = new Map<number, number | null>()
	const findOpacity = (id: number, depth = 0): number | null => {
		if (opacityOf.has(id)) return opacityOf.get(id)!
		const ent = e.get(id)
		let o: number | null = null
		if (ent && depth < 12) {
			if (ent.type === "SURFACE_STYLE_TRANSPARENT") {
				const t = Number.parseFloat(ent.args)
				if (Number.isFinite(t)) o = t > 0 && t < 1 ? 1 - t : 1
			} else if (ent.type !== "CURVE_STYLE")
				for (const r of refs(ent.args)) {
					o = findOpacity(r, depth + 1)
					if (o !== null) break
				}
		}
		opacityOf.set(id, o)
		return o
	}
	// Target (solid, face or representation) -> its first style's colour, opacity and that style's place.
	const styled = new Map<number, { color: StepRgb; opacity: number; order: number }>()
	for (const [, ent] of e) {
		if (ent.type !== "STYLED_ITEM" && ent.type !== "OVER_RIDING_STYLED_ITEM") continue
		const r = refs(ent.args)
		const target = r[r.length - 1]
		if (target === undefined || styled.has(target)) continue
		for (const s of r.slice(0, -1)) {
			const c = findColour(s)
			if (c) {
				styled.set(target, { color: c, opacity: findOpacity(s) ?? 1, order: ent.order })
				break
			}
		}
	}
	if (styled.size === 0) return null

	const isSolid = (t: string) => t === "MANIFOLD_SOLID_BREP" || t === "BREP_WITH_VOIDS"
	const reps = [...e].filter(([, ent]) => /SHAPE_REPRESENTATION$/.test(ent.type))
	let solidIds: number[] = []
	const partOf = new Map<number, { color: StepRgb; opacity: number; order: number; single: boolean }>()
	for (const [id, ent] of reps) {
		const own = refs(ent.args).filter(r => isSolid(e.get(r)?.type ?? ""))
		for (const r of own) {
			if (!solidIds.includes(r)) solidIds.push(r)
			const part = styled.get(id)
			if (part && !partOf.has(r)) partOf.set(r, { ...part, single: own.length === 1 })
		}
	}
	if (solidIds.length === 0) solidIds = [...e].filter(([, ent]) => isSolid(ent.type)).map(([id]) => id)

	const solids = solidIds.map(id => {
		const own = styled.get(id)
		const part = partOf.get(id)
		const first = own && part ? (part.single && part.order < own.order ? part : own) : (own ?? part)
		const color = first?.color ?? null
		const faces: (StepRgb | null)[] = []
		const faceOpacity: (number | null)[] = []
		for (const shell of refs(e.get(id)!.args)) {
			const s = e.get(shell)
			if (!s || !/SHELL/.test(s.type)) continue
			for (const f of refs(s.args)) {
				faces.push(styled.get(f)?.color ?? null)
				faceOpacity.push(styled.get(f)?.opacity ?? null)
			}
		}
		const out: StepSolid = { color, faces }
		if (first && first.opacity < 1) out.opacity = first.opacity
		if (faceOpacity.some(o => o !== null && o < 1)) out.faceOpacity = faceOpacity
		return out
	})
	const seen = new Map<string, StepRgb>()
	for (const { color } of styled.values()) seen.set(color.join(","), color)
	return { solids, colors: [...seen.values()] }
}

// Each mesh occt read (by its face count) paired with the file's solid it is drawn from, or undefined.
// One to one when the counts agree. When occt returns more meshes than the file has solids, a sub-part
// placed several times was read once per placement (XBee S2C: one 2 mm header part placed twice, so 41
// meshes for 21 solids): meshes are then paired with solids of the same face count, in order, each
// placement starting the solids over. A face count whose meshes don't come in whole multiples of its
// solids is left unpaired rather than guessed.
export function pairSolids(meshFaces: number[], solids: StepSolid[]): (StepSolid | undefined)[] {
	if (meshFaces.length === solids.length) return [...solids]
	const byFaces = new Map<number, StepSolid[]>()
	for (const s of solids) byFaces.set(s.faces.length, [...(byFaces.get(s.faces.length) ?? []), s])
	const meshesWith = new Map<number, number>()
	for (const n of meshFaces) meshesWith.set(n, (meshesWith.get(n) ?? 0) + 1)
	const seen = new Map<number, number>()
	return meshFaces.map(n => {
		const group = byFaces.get(n)
		if (!group || meshesWith.get(n)! % group.length !== 0) return undefined
		const k = seen.get(n) ?? 0
		seen.set(n, k + 1)
		return group[k % group.length]
	})
}
