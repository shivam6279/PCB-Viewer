// What the doc bar has room for beside its tabs, which always stay whole: the rest goes in its More menu.

export interface BarItem {
	key: string
	side: "left" | "right"
	width: number // px, drawn in full
	min?: number // px it can be cut down to (a long sheet name)
}

export interface BarFit {
	folded: string[] // in the More menu, in the order they went
	left: number // px the left side needs, so the tabs move off the middle before anything overlaps
	tight: boolean // even the tabs and the More button alone need their padding cut
}

export const MORE_WIDTH = 36
const GAP = 8 // between items on the right

// The items come in the order they fold away; the last to go is the one most needed.
export function fitBar(width: number, tabs: number, items: BarItem[]): BarFit {
	const sum = (list: BarItem[], full: boolean) => list.reduce((s, i) => s + (full ? i.width : Math.min(i.width, i.min ?? i.width)) + (i.side === "right" ? GAP : 0), 0)
	let count = 0
	const more = () => (count ? MORE_WIDTH : 0)
	while (count < items.length && sum(items.slice(count), false) + tabs + more() > width) count++
	const shown = items.slice(count)
	const right = sum(shown.filter(i => i.side === "right"), true) + more()
	return {
		folded: items.slice(0, count).map(i => i.key),
		left: Math.max(0, Math.min(sum(shown.filter(i => i.side === "left"), true), width - tabs - right)),
		tight: tabs + more() > width,
	}
}
