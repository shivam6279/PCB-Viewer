// .kicad_sch (KiCad 6 and later) -> the sheet model the schematic view, the compile and the renderer
// share. Every drawn item gets an index (i) in file order; a symbol's fields and pins follow it. The
// sheet data speaks the compile's terms: local labels are net labels, global labels and power symbols
// join project-wide (power), hierarchical labels are ports and sheet pins their sheet entries.
// Points of the sheet data are KiCad's internal units (mm x 10000, integers), y down as in the file.
import type { SheetLink } from "../parse/altium"
import type { Parameter, Pt, SheetComponent, SheetData, SheetObject, SheetSymbol } from "../model/schematic-data"
import { busGroup } from "../model/connectivity"
import { atom, atoms, child, children, field, flag, nodes, num, parseSexpr, type SNode } from "./sexpr"

export function isKicadSch(bytes: Uint8Array): boolean {
	return new TextDecoder().decode(bytes.subarray(0, 64)).trimStart().startsWith("(kicad_sch")
}

export function parseKicadSch(bytes: Uint8Array): SNode {
	const root = parseSexpr(new TextDecoder().decode(bytes))
	if (root.name !== "kicad_sch") throw new Error("Not a KiCad schematic")
	const version = num(child(root, "version"))
	if (version > 0 && version < 20211000) throw new Error("KiCad 5 schematics are not supported; open and save it in KiCad 6 or later")
	return root
}

// ---- placement ----

// A symbol's placement: lib coordinates (y up) -> sheet (y down), turned and mirrored, then moved.
export interface Placement {
	x: number // mm
	y: number
	m: [number, number, number, number] // x' = m0*x + m1*y, y' = m2*x + m3*y (applied to lib coordinates)
}

export function placementOf(n: SNode): Placement {
	const at = child(n, "at")
	const angle = ((num(at, 2) % 360) + 360) % 360
	const a = (angle * Math.PI) / 180
	const c = Math.round(Math.cos(a)), s = Math.round(Math.sin(a))
	// Flip y, then turn counter-clockwise on the sheet: x' = x c - y s... with y already flipped.
	let m: [number, number, number, number] = [c, -s, -s, -c]
	const mirror = atoms(child(n, "mirror"))
	if (mirror.includes("x")) m = [m[0], m[1], -m[2], -m[3]]
	if (mirror.includes("y")) m = [-m[0], -m[1], m[2], m[3]]
	return { x: num(at, 0), y: num(at, 1), m }
}

export const place = (p: Placement, x: number, y: number): [number, number] => [p.x + p.m[0] * x + p.m[1] * y, p.y + p.m[2] * x + p.m[3] * y]

const IU = 10000
const iu = (mm: number) => Math.round(mm * IU)
const pt = (x: number, y: number): Pt => ({ x: iu(x), y: iu(y) })
const xy = (n: SNode | undefined): [number, number] => [num(n, 0), num(n, 1)]

// ---- library symbols ----

export interface LibSymbol {
	node: SNode
	power: "global" | "local" | null
	units: number // how many units it has (U1A, U1B... when more than one)
	pinNumbersHidden: boolean
	pinNamesHidden: boolean
	pinNameOffset: number // mm; 0: names outside, above the pin
}

export function libSymbols(root: SNode): Map<string, LibSymbol> {
	const out = new Map<string, LibSymbol>()
	for (const s of children(child(root, "lib_symbols"), "symbol")) {
		const name = atom(s) ?? ""
		const p = child(s, "power")
		const units = new Set<number>()
		for (const sub of children(s, "symbol")) {
			const m = /_(\d+)_(\d+)$/.exec(atom(sub) ?? "")
			if (m && Number(m[1]) > 0) units.add(Number(m[1]))
		}
		const names = child(s, "pin_names")
		out.set(name, {
			node: s,
			power: p ? (atom(p) === "local" ? "local" : "global") : null,
			units: Math.max(1, units.size),
			pinNumbersHidden: flag(child(s, "pin_numbers"), "hide"),
			pinNamesHidden: flag(names, "hide"),
			pinNameOffset: names ? num(child(names, "offset"), 0, 0.508) : 0.508,
		})
	}
	return out
}

// The drawing items and pins of one unit and body style.
export function unitItems(lib: LibSymbol, unit: number, bodyStyle: number): SNode[] {
	const out: SNode[] = []
	for (const sub of children(lib.node, "symbol")) {
		const m = /_(\d+)_(\d+)$/.exec(atom(sub) ?? "")
		if (!m) continue
		const u = Number(m[1]), b = Number(m[2])
		if ((u === 0 || u === unit) && (b === 0 || b === bodyStyle)) out.push(...nodes(sub))
	}
	// Some caches keep a unit's items directly under the symbol.
	out.push(...nodes(lib.node).filter(n => n.name === "pin" || /^(rectangle|polyline|circle|arc|bezier|text|text_box)$/.test(n.name)))
	return out
}

export interface LibPin {
	node: SNode
	type: string // electrical type: input, output, power_in, passive...
	style: string // graphic style: line, inverted, clock...
	x: number // connection point, lib mm (y up)
	y: number
	angle: number // from the connection point towards the body
	length: number
	hidden: boolean
	name: string
	number: string
}

export function libPin(n: SNode): LibPin {
	const [type = "passive", style = "line"] = atoms(n)
	const at = child(n, "at")
	return {
		node: n,
		type,
		style,
		x: num(at, 0),
		y: num(at, 1),
		angle: num(at, 2),
		length: num(child(n, "length"), 0, 2.54),
		hidden: flag(n, "hide"),
		name: atom(child(n, "name")) ?? "",
		number: atom(child(n, "number")) ?? "",
	}
}

// ---- the sheet model ----

export type ItemKind = "symbol" | "power" | "field" | "pin" | "wire" | "bus" | "busEntry" | "junction" | "noConnect" | "label" | "global" | "hier" | "sheet" | "sheetPin" | "sheetField" | "text" | "graphic" | "image" | "netclass"

export interface Item {
	i: number
	kind: ItemKind
	node: SNode
	owner?: number // symbol / sheet the item belongs to
	// symbols
	lib?: LibSymbol
	placement?: Placement
	unit?: number
	bodyStyle?: number
	reference?: string // as drawn (U1A for a unit)
	// pins
	pin?: LibPin
	hot?: [number, number] // connection point, sheet mm
	// fields
	designator?: boolean
}

export interface SheetModel {
	root: SNode
	items: Item[]
	libs: Map<string, LibSymbol>
}

export function sheetModel(root: SNode): SheetModel {
	const libs = libSymbols(root)
	const items: Item[] = []
	let i = 0
	for (const n of nodes(root)) {
		switch (n.name) {
			case "symbol": {
				const lib = libs.get(field(n, "lib_name") ?? field(n, "lib_id") ?? "") ?? null
				const placement = placementOf(n)
				const unit = num(child(n, "unit"), 0, 1)
				const bodyStyle = num(child(n, "body_style") ?? child(n, "convert"), 0, 1)
				const ref = propertyValue(n, "Reference")
				const reference = lib && lib.units > 1 && !lib.power ? `${ref}${unitLetter(unit)}` : ref
				const own = i++
				items.push({ i: own, kind: lib?.power ? "power" : "symbol", node: n, lib: lib ?? undefined, placement, unit, bodyStyle, reference })
				for (const p of children(n, "property")) items.push({ i: i++, kind: "field", node: p, owner: own, designator: atom(p) === "Reference" })
				if (lib)
					for (const item of unitItems(lib, unit, bodyStyle)) {
						if (item.name !== "pin") continue
						const pin = libPin(item)
						items.push({ i: i++, kind: "pin", node: item, owner: own, pin, hot: place(placement, pin.x, pin.y) })
					}
				break
			}
			case "wire":
			case "bus":
				items.push({ i: i++, kind: n.name, node: n })
				break
			case "bus_entry":
				items.push({ i: i++, kind: "busEntry", node: n })
				break
			case "junction":
				items.push({ i: i++, kind: "junction", node: n })
				break
			case "no_connect":
				items.push({ i: i++, kind: "noConnect", node: n })
				break
			case "label":
				items.push({ i: i++, kind: "label", node: n })
				break
			case "global_label":
				items.push({ i: i++, kind: "global", node: n })
				break
			case "hierarchical_label":
				items.push({ i: i++, kind: "hier", node: n })
				break
			case "netclass_flag":
			case "directive_label":
				items.push({ i: i++, kind: "netclass", node: n })
				break
			case "sheet": {
				const own = i++
				items.push({ i: own, kind: "sheet", node: n })
				for (const p of children(n, "property")) items.push({ i: i++, kind: "sheetField", node: p, owner: own })
				for (const p of children(n, "pin")) items.push({ i: i++, kind: "sheetPin", node: p, owner: own })
				break
			}
			case "text":
			case "text_box":
				items.push({ i: i++, kind: "text", node: n })
				break
			case "polyline":
			case "rectangle":
			case "circle":
			case "arc":
			case "bezier":
				items.push({ i: i++, kind: "graphic", node: n })
				break
			case "image":
				items.push({ i: i++, kind: "image", node: n })
				break
		}
	}
	return { root, items, libs }
}

export const unitLetter = (unit: number) => (unit >= 1 && unit <= 26 ? String.fromCharCode(64 + unit) : `.${unit}`)

export function propertyValue(n: SNode, name: string): string {
	const p = children(n, "property").find(p => atom(p) === name)
	return atoms(p)[1] ?? ""
}

// A text's name as the compile reads it: KiCad's {slash}-style escapes undone.
export const labelName = (text: string) => text.replace(/\{slash\}/g, "/").replace(/\{backslash\}/g, "\\").replace(/\{dblquote\}/g, '"').replace(/\{colon\}/g, ":")

// ---- sheet data for the compile and the inspectors ----

export interface KicadSheetData extends SheetData {
	// Each placed part's reference in every sheet instance: "<sheet path>\<symbol uuid>" (sheet uuids
	// below the root, "\"-joined, as the compile builds source paths) -> reference.
	instanceDesignators: [string, string][]
}

// The bus aliases a sheet defines: (bus_alias "DPHY" (members "D0_N" "D0_P" ...)).
export function busAliases(root: SNode): [string, string[]][] {
	return children(root, "bus_alias").map(a => [atom(a) ?? "", atoms(child(a, "members"))] as [string, string[]]).filter(([n]) => n)
}

// A name with its bus aliases written out: "DPHY0_P{DPHY}" -> "DPHY0_P{D0_N D0_P ...}", "{USB}" -> "{D_P D_N}".
export function expandAliases(name: string, aliases: Map<string, string[]>): string {
	if (aliases.size === 0) return name
	const group = busGroup(name)
	if (!group) return name
	return `${group.prefix}{${group.members.flatMap(m => aliases.get(m) ?? [m]).join(" ")}}`
}

export function kicadSheetData(model: SheetModel, aliases: Map<string, string[]> = new Map(busAliases(model.root))): KicadSheetData {
	const named = (text: string) => expandAliases(labelName(text), aliases)
	const objects: SheetObject[] = []
	const components: SheetComponent[] = []
	const symbols: SheetSymbol[] = []
	const instanceDesignators: [string, string][] = []
	const rootUuid = field(model.root, "uuid") ?? ""
	const byI = new Map(model.items.map(it => [it.i, it]))
	for (const it of model.items) {
		const n = it.node
		switch (it.kind) {
			case "symbol": {
				const uuid = field(n, "uuid") ?? ""
				const props = children(n, "property").map(p => ({ name: atom(p) ?? "", value: atoms(p)[1] ?? "" }))
				// ${FIELD} in a field resolves against the symbol's own fields, as KiCad shows it
				const own = new Map(props.map(p => [p.name.toUpperCase(), p.value]))
				const resolve = (v: string, depth = 0): string =>
					depth > 4 ? v : v.replace(/\$\{([^}]+)\}/g, (all, k: string) => { const r = own.get(k.toUpperCase()); return r === undefined ? all : resolve(r, depth + 1) })
				const value = (k: string) => resolve(props.find(p => p.name === k)?.value ?? "")
				const libId = field(n, "lib_id") ?? ""
				const skip = new Set(["Reference", "Value", "Footprint", "Description", "ki_description", "ki_keywords", "ki_fp_filters"])
				const parameters: Parameter[] = props.filter(p => !skip.has(p.name) && p.value)
				components.push({
					i: it.i,
					designator: value("Reference"),
					comment: value("Value"),
					description: value("Description") || libProperty(it.lib, "Description") || libProperty(it.lib, "ki_description"),
					libReference: libId.slice(libId.indexOf(":") + 1),
					footprint: value("Footprint").slice(value("Footprint").indexOf(":") + 1),
					uniqueId: uuid,
					parameters,
					kind: atom(child(n, "in_bom")) === "no" ? 2 : 0,
				})
				for (const project of children(child(n, "instances"), "project"))
					for (const p of children(project, "path")) {
						const reference = field(p, "reference")
						if (reference) instanceDesignators.push([`${sheetPathKey(atom(p) ?? "", rootUuid)}\\${uuid}`, reference])
					}
				break
			}
			case "power": {
				const owner = it
				// Only a power input names a net: PWR_FLAG's pin is an output that just marks its net as driven.
				const pins = model.items.filter(p => p.owner === owner.i && p.kind === "pin" && p.pin?.type === "power_in")
				if (pins.length === 0) break
				const name = labelName(propertyValue(n, "Value") || pins[0]?.pin?.name || "")
				const at = pins[0]!.hot!
				objects.push({ kind: it.lib?.power === "local" ? "label" : "power", i: it.i, name, at: pt(...at) })
				break
			}
			case "pin": {
				const owner = byI.get(it.owner!)!
				if (owner.kind !== "symbol") break
				const pin = it.pin!
				const unit = owner.lib && owner.lib.units > 1 ? unitLetter(owner.unit ?? 1) : undefined
				objects.push({ kind: "pin", i: it.i, component: owner.i, designator: pin.number, name: pin.name === "~" ? "" : labelName(pin.name), hot: pt(...it.hot!), unit })
				// A hidden power input joins the net of its name, as a power symbol would.
				if (pin.hidden && pin.type === "power_in" && pin.name && pin.name !== "~") objects.push({ kind: "power", i: it.i, name: labelName(pin.name), at: pt(...it.hot!) })
				break
			}
			case "wire":
			case "bus": {
				const points = nodes(child(n, "pts")).filter(p => p.name === "xy").map(p => pt(...xy(p)))
				objects.push({ kind: it.kind, i: it.i, points })
				break
			}
			case "busEntry": {
				const [x, y] = xy(child(n, "at"))
				const [dx, dy] = xy(child(n, "size"))
				objects.push({ kind: "busEntry", i: it.i, points: [pt(x, y), pt(x + dx, y + dy)] })
				break
			}
			// A junction joins every wire through its point: drawn as a wire of no length there.
			case "junction": {
				const p = pt(...xy(child(n, "at")))
				objects.push({ kind: "wire", i: it.i, points: [p, p] })
				break
			}
			case "label":
				objects.push({ kind: "label", i: it.i, name: named(atom(n) ?? ""), at: pt(...xy(child(n, "at"))) })
				break
			case "global":
				objects.push({ kind: "power", i: it.i, name: named(atom(n) ?? ""), at: pt(...xy(child(n, "at"))) })
				break
			case "hier": {
				const at = pt(...xy(child(n, "at")))
				objects.push({ kind: "port", i: it.i, name: named(atom(n) ?? ""), ends: [at], harness: false })
				break
			}
			case "sheet": {
				const name = propertyValue(n, "Sheetname") || propertyValue(n, "Sheet name")
				const file = propertyValue(n, "Sheetfile") || propertyValue(n, "Sheet file")
				symbols.push({ i: it.i, designator: name, fileName: file, uniqueId: field(n, "uuid") ?? "" })
				break
			}
			case "sheetPin":
				objects.push({ kind: "entry", i: it.i, symbol: it.owner!, name: named(atom(it.node) ?? ""), at: pt(...xy(child(n, "at"))), harness: false })
				break
		}
	}
	// KiCad 6 kept every instance's reference in the root sheet.
	for (const p of children(child(model.root, "symbol_instances"), "path")) {
		const reference = field(p, "reference")
		const parts = (atom(p) ?? "").split("/").filter(Boolean)
		const symbol = parts.pop()
		if (reference && symbol) instanceDesignators.push([`${parts.map(s => `\\${s}`).join("")}\\${symbol}`, reference])
	}
	return { objects, components, symbols, instanceDesignators }
}

function libProperty(lib: LibSymbol | undefined, name: string): string {
	return lib ? propertyValue(lib.node, name) : ""
}

// "/<root uuid>/<sheet uuid>/..." -> "\<sheet uuid>\..." (the root's own uuid left out).
function sheetPathKey(path: string, rootUuid: string): string {
	const parts = path.split("/").filter(Boolean)
	if (parts[0] === rootUuid || parts.length > 0) parts.shift()
	return parts.map(s => `\\${s}`).join("")
}

export function kicadSheetLinks(root: SNode): SheetLink[] {
	return children(root, "sheet").map(n => ({ fileName: propertyValue(n, "Sheetfile") || propertyValue(n, "Sheet file"), designator: propertyValue(n, "Sheetname") || propertyValue(n, "Sheet name") }))
}
