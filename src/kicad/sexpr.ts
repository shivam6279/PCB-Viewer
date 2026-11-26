// KiCad's S-expression files (.kicad_pcb, .kicad_sch, .kicad_sym): a tree of lists, each named by its
// first atom. Atoms keep whether they were quoted; |...| blocks (embedded file data) are atoms too.

export type Atom = string
export interface SNode {
	name: string
	args: (Atom | SNode)[]
}

export function parseSexpr(text: string): SNode {
	let i = 0
	const n = text.length
	const stack: SNode[] = []
	let root: SNode | null = null
	while (i < n) {
		const c = text.charCodeAt(i)
		if (c === 40 /* ( */) {
			i++
			// The list's name: the atom right after the parenthesis.
			const start = i
			while (i < n && !isDelim(text.charCodeAt(i))) i++
			const node: SNode = { name: text.slice(start, i), args: [] }
			const parent = stack[stack.length - 1]
			if (parent) parent.args.push(node)
			else root ??= node
			stack.push(node)
		} else if (c === 41 /* ) */) {
			i++
			stack.pop()
		} else if (c === 34 /* " */) {
			i++
			let s = ""
			let from = i
			while (i < n) {
				const d = text.charCodeAt(i)
				if (d === 92 /* \ */) {
					s += text.slice(from, i)
					const e = text[i + 1]
					s += e === "n" ? "\n" : e === "t" ? "\t" : e === "r" ? "\r" : (e ?? "")
					i += 2
					from = i
				} else if (d === 34) break
				else i++
			}
			s += text.slice(from, i)
			i++
			stack[stack.length - 1]?.args.push(s)
		} else if (c === 124 /* | */) {
			const end = text.indexOf("|", i + 1)
			const stop = end < 0 ? n : end
			stack[stack.length - 1]?.args.push(text.slice(i + 1, stop))
			i = stop + 1
		} else if (c <= 32) i++
		else {
			const start = i
			while (i < n && !isDelim(text.charCodeAt(i))) i++
			stack[stack.length - 1]?.args.push(text.slice(start, i))
		}
	}
	if (!root) throw new Error("Not a KiCad file")
	return root
}

const isDelim = (c: number) => c <= 32 || c === 40 || c === 41 || c === 34

// Tree helpers. Missing things read as undefined / empty, never throw.
export const child = (node: SNode | undefined, name: string): SNode | undefined => node?.args.find((a): a is SNode => typeof a !== "string" && a.name === name)
export const children = (node: SNode | undefined, name: string): SNode[] => (node?.args.filter((a): a is SNode => typeof a !== "string" && a.name === name) ?? [])
export const nodes = (node: SNode | undefined): SNode[] => (node?.args.filter((a): a is SNode => typeof a !== "string") ?? [])
export const atoms = (node: SNode | undefined): string[] => (node?.args.filter((a): a is string => typeof a === "string") ?? [])
export const atom = (node: SNode | undefined, k = 0): string | undefined => atoms(node)[k]
export const num = (node: SNode | undefined, k = 0, fallback = 0): number => {
	const v = Number.parseFloat(atom(node, k) ?? "")
	return Number.isFinite(v) ? v : fallback
}
// The atom of a child list: (name "value").
export const field = (node: SNode | undefined, name: string): string | undefined => atom(child(node, name))
// A yes/no flag written either as a bare atom (hide) or as a list ((hide yes)).
export function flag(node: SNode | undefined, name: string): boolean {
	if (!node) return false
	if (atoms(node).includes(name)) return true
	const c = child(node, name)
	return c !== undefined && (c.args.length === 0 || atom(c) === "yes")
}
