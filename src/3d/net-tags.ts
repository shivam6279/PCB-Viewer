// The names of the highlighted nets on the 3D board, shown while the cursor is over the table of them. Only one net selected: a single label beside its copper. Several, with room beside the board: a few labels off it, each
// with arrows to the copper it names, up to its edge; zoomed in, labels on the board, beside their copper.
// A label is pinned to the board: while the view moves it only follows, and fades out where it leaves the
// canvas or its copper is covered. What is labelled, and how, is decided once the view rests; what still
// holds stays where it is.
import * as THREE from "three"
import type { BoardEngine, CopperAnchor } from "./engine"

const MAX_CALLOUTS = 2 // labels off the board, per net
const MAX_SPOTS = 8 // spots of copper they point to at once, shared among the nets (each has one at least)
const MAX_BESIDE = 4 // labels on the board, shared likewise
const ARROW_PX = 400 // the longest arrow; copper farther from the board's edge: labels on the board instead
const ARROW_SLACK = 1.2 // arrows there already may grow this much longer
const LABEL_COST = 120 // px of arrow another label has to save
const OFF_PX = 14 // px between a label off the board and the board
const TIP_GAP = 4 // px between an arrow's tip and the copper
const REACH_PX = [220, 160, 115] // copper this close on screen to a label needs none of its own: spread wide first, closer while labels are left
const NAMED_PX = 100 // copper this close to a label is named by it (which copper to label next)
const KEEP_PX = 80 // labels already there stay down to this far apart
const GAP = 8 // px between a label and its spot
const EDGE = 4 // px kept clear at the canvas's edges
const SPACE = 6 // px kept clear between labels
const REST_MS = 80 // the view at rest: this long without a frame
const FADE_MS = 180 // as in the CSS
const TRIES = 150 // spots looked at per net (a ray each)

interface Point {
	x: number
	y: number
}
interface Box extends Point {
	w: number
	h: number
}

export interface TaggedNet {
	net: string
	ids: number[]
}

// inPlace: only copper no board or part covers counts; layer: only what is on that layer; neither: all of it.
export interface TagView {
	inPlace: boolean
	layer: string | null
}

interface Lead {
	el: SVGGElement
	spot: CopperAnchor
	tip: CopperAnchor | null // what the arrow stops at: the first of the copper round the spot on its way; null: no arrow
	shown: boolean
}

interface Tag {
	el: HTMLDivElement
	net: string
	at: THREE.Vector3 // where on the board it is pinned
	corner: Point // its top left from there, fixed while it lives
	w: number
	h: number
	leads: Lead[]
	shown: boolean
}

interface Spot extends Point {
	spot: CopperAnchor
}

interface Place extends Box {
	at: THREE.Vector3
	corner: Point
}

// The convex hull of some points, in order round it.
export function hullOf<T extends Point>(points: T[]): T[] {
	const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y)
	const half = (list: T[]) => {
		const out: T[] = []
		for (const p of list) {
			while (out.length > 1) {
				const a = out[out.length - 2]!, b = out[out.length - 1]!
				if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) > 0) break
				out.pop()
			}
			out.push(p)
		}
		return out.slice(0, -1)
	}
	return [...half(sorted), ...half(sorted.reverse())]
}

// The places (at most limit) that serve every spot for the least: cost[place][spot], each spot from its
// cheapest place, a price for each place more. null: some spot is out of reach of them all.
export function choosePlaces(cost: number[][], limit: number, price: number, apart: (a: number, b: number) => boolean): number[] | null {
	let best: number[] | null = null, least = Infinity
	const extend = (chosen: number[], served: number[] | null) => {
		for (let i = (chosen[chosen.length - 1] ?? -1) + 1; i < cost.length; i++) {
			const now = cost[i]!.map((c, s) => (served ? Math.min(c, served[s]!) : c))
			let total = price * chosen.length
			for (const c of now) total += c
			const ok = chosen.every(j => apart(i, j))
			if (total < least && ok) (least = total), (best = [...chosen, i])
			if (ok && chosen.length + 1 < limit) extend([...chosen, i], now)
		}
	}
	extend([], null)
	return best
}

// How far along the way from a to b (0 to 1) it first meets a convex shape; null: never.
export function entry(a: Point, b: Point, shape: Point[]): number | null {
	let first: number | null = null
	shape.forEach((p, i) => {
		const q = shape[(i + 1) % shape.length]!
		const d = (b.x - a.x) * (q.y - p.y) - (b.y - a.y) * (q.x - p.x)
		if (Math.abs(d) < 1e-9) return
		const t = ((p.x - a.x) * (q.y - p.y) - (p.y - a.y) * (q.x - p.x)) / d
		const u = ((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / d
		if (t >= 0 && t <= 1 && u >= 0 && u <= 1 && (first === null || t < first)) first = t
	})
	return first
}

// How far a point is from the segment a-b.
const offLine = (p: Point, a: Point, b: Point) => {
	const dx = b.x - a.x, dy = b.y - a.y
	const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)))
	return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y)
}
// The point of a box nearest to another.
const edgeOf = (b: Box, p: Point): Point => ({ x: Math.max(b.x, Math.min(b.x + b.w, p.x)), y: Math.max(b.y, Math.min(b.y + b.h, p.y)) })

// Where the next label does most, best first: the points at least reach from every label, by how much copper
// that no label names yet lies around each; of those about as good as the best, the biggest first.
export function rankPoints(points: (Point & { size: number })[], labels: Point[], reach: number): number[] {
	const near = (a: Point, b: Point, d: number) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 < d * d
	const unnamed = points.filter(p => !labels.some(l => near(l, p, NAMED_PX))).map(p => ({ x: p.x, y: p.y, w: Math.sqrt(p.size) }))
	const spots = points
		.map((p, i) => ({ i, p }))
		.filter(({ p }) => !labels.some(l => near(l, p, reach)))
		.map(({ i, p }) => ({ i, size: p.size, names: unnamed.reduce((sum, q) => (near(p, q, NAMED_PX) ? sum + q.w : sum), 0) }))
	const good = spots.reduce((most, c) => Math.max(most, c.names), 0) * 0.6
	return spots
		.sort((a, b) => (a.names >= good && b.names >= good ? b.size - a.size : 0) || b.names - a.names)
		.map(c => c.i)
}

const overlap = (a: Box, b: Box) => a.x < b.x + b.w + SPACE && b.x < a.x + a.w + SPACE && a.y < b.y + b.h + SPACE && b.y < a.y + a.h + SPACE

const svg = <K extends keyof SVGElementTagNameMap>(name: K, cls: string) => {
	const el = document.createElementNS("http://www.w3.org/2000/svg", name)
	el.setAttribute("class", cls)
	return el
}

export class NetTags {
	private tags: Tag[] = []
	private nets: (TaggedNet & { set: Set<number>; anchors: CopperAnchor[] })[] = []
	private view: TagView = { inPlace: false, layer: null }
	private alone = false
	private timer = 0
	private readonly off: () => void
	private readonly lines = svg("svg", "view3d-net-leads")

	constructor(private readonly host: HTMLElement, private readonly engine: BoardEngine) {
		host.append(this.lines)
		host.style.setProperty("--copper", engine.copperColor)
		this.off = engine.onRender(() => this.follow())
	}

	// alone: the only net selected.
	set(nets: TaggedNet[], view: TagView, alone: boolean) {
		this.view = view
		this.alone = alone
		this.nets = nets.map(n => ({ ...n, set: new Set(n.ids), anchors: this.engine.anchorsOf(n.ids, view.layer) }))
		// Labels of nets still shown stay, on what of their copper is in this view.
		for (const t of [...this.tags]) {
			const anchors = this.nets.find(n => n.net === t.net)?.anchors ?? []
			for (const l of [...t.leads]) {
				const same = anchors.filter(a => a.id === l.spot.id)
				const spot = same.find(a => this.seen(a)) ?? same[0]
				if (spot) (l.spot = spot), l.tip && (l.tip = anchors.find(a => a.id === l.tip!.id && a.side === spot.side) ?? spot)
				else this.dropLead(t, l)
			}
			if (!t.leads.length) this.drop(t)
		}
		this.wait()
	}

	dispose() {
		this.off()
		clearTimeout(this.timer)
		this.host.replaceChildren()
		this.tags = []
	}

	private wait() {
		clearTimeout(this.timer)
		if (this.nets.length) this.timer = window.setTimeout(() => this.settle(), REST_MS)
	}

	// Every frame: each label with the board, its lines from it to their spots.
	private follow() {
		if (this.tags.length === 0 && this.nets.length === 0) return
		for (const t of this.tags) {
			for (const l of t.leads) if (l.shown && !this.visible(l.spot)) this.showLead(l, false)
			const box = this.boxOf(t)
			if (box) this.draw(t, box)
			if (t.shown && !(box && this.inside(box) && t.leads.some(l => l.shown))) this.show(t, false)
		}
		this.wait()
	}

	private draw(t: Tag, box: Box) {
		t.el.style.transform = `translate(${box.x.toFixed(2)}px, ${box.y.toFixed(2)}px)`
		for (const l of t.leads) {
			const p = l.tip && this.engine.toCanvas(l.tip.point)
			if (!l.tip || !p) continue
			const from = edgeOf(box, p)
			const long = Math.hypot(p.x - from.x, p.y - from.y) || 1
			const u = { x: (p.x - from.x) / long, y: (p.y - from.y) / long }
			const reach = Math.max(0, (entry(from, p, this.shapeOf(l.tip)) ?? 1) * long - TIP_GAP)
			const at = (d: number, side = 0) => `${(from.x + u.x * d - u.y * side).toFixed(2)},${(from.y + u.y * d + u.x * side).toFixed(2)}`
			const [line, head] = [`M${at(0)}L${at(Math.max(0, reach - 7))}`, `M${at(reach)}L${at(reach - 9, 3.5)}L${at(reach - 9, -3.5)}Z`]
			for (const path of l.el.querySelectorAll("path")) path.setAttribute("d", path.classList.contains("head") ? head : line)
		}
	}

	// A piece of copper's box on the canvas.
	private shapeOf(a: CopperAnchor): Point[] {
		const [x, y] = a.half
		return [[-x, -y], [x, -y], [x, y], [-x, y]].map(([dx, dy]) => this.engine.toCanvas(a.point.clone().add(new THREE.Vector3(dx, dy, 0)))).filter(p => p !== null)
	}

	private seen(a: CopperAnchor) {
		return a.side === "both" || a.side === this.engine.facing()
	}

	// In place, the exposed copper of the side looked at shows through the parts.
	private visible(a: CopperAnchor) {
		return !this.view.inPlace || (this.seen(a) && (a.exposed === this.engine.facing() || this.engine.uncovered(a.point)))
	}

	// Copper under the mask is pointed to only where there is clear space round it too, not a via in a gap between parts.
	private wellSeen(a: CopperAnchor) {
		if (!this.view.inPlace || a.exposed === this.engine.facing()) return true
		const r = Math.min(0.45, Math.min(...a.half) * 1.6) // mm
		return [[r, 0], [-r, 0], [0, r], [0, -r]].every(([x, y]) => this.engine.uncovered(a.point.clone().add(new THREE.Vector3(x, y, 0))))
	}

	private boxOf(t: Tag): Box | null {
		const p = this.engine.toCanvas(t.at)
		return p && { x: p.x + t.corner.x, y: p.y + t.corner.y, w: t.w, h: t.h }
	}

	private inside(b: Box) {
		const c = this.engine.canvas
		return b.x >= EDGE && b.y >= EDGE && b.x + b.w <= c.clientWidth - EDGE && b.y + b.h <= c.clientHeight - EDGE
	}

	private onCanvas(p: Point | null): p is Point {
		return p !== null && p.x >= 0 && p.y >= 0 && p.x <= this.engine.canvas.clientWidth && p.y <= this.engine.canvas.clientHeight
	}

	// A label's lines go and come with it.
	private show(t: Tag, on: boolean) {
		t.shown = on
		t.el.classList.toggle("shown", on)
		for (const l of t.leads) l.el.classList.toggle("shown", on && l.shown)
	}

	private showLead(l: Lead, on: boolean) {
		l.shown = on
		l.el.classList.toggle("shown", on)
	}

	private drop(t: Tag) {
		this.show(t, false)
		this.tags = this.tags.filter(x => x !== t)
		window.setTimeout(() => (t.el.remove(), t.leads.forEach(l => l.el.remove())), FADE_MS)
	}

	private dropLead(t: Tag, l: Lead) {
		this.showLead(l, false)
		t.leads = t.leads.filter(x => x !== l)
		window.setTimeout(() => l.el.remove(), FADE_MS)
	}

	private addLead(t: Tag, spot: CopperAnchor, tip: CopperAnchor | null) {
		const el = svg("g", "lead")
		if (tip) el.append(svg("path", "halo"), svg("path", "halo head"), svg("path", "ink"), svg("path", "ink head"))
		this.lines.append(el)
		t.leads.push({ el, spot, tip, shown: true })
	}

	// The view rests: what no longer holds goes, then copper with no label gets one.
	private settle() {
		const { engine } = this
		if (engine.canvas.clientWidth === 0 || !this.nets.length) return
		const taken = this.controls()
		const clear = (b: Box) => this.inside(b) && !taken.some(t => overlap(b, t))
		// What is drawn on the canvas; unknown (null) with some of it behind the camera.
		const around = engine.extent().map(v => ({ v, p: engine.toCanvas(v) }))
		const hull = around.every(c => c.p) ? hullOf(around.map(c => ({ ...c.p!, v: c.v }))) : null
		const share = (n: number) => Math.max(1, Math.floor(n / this.nets.length))
		const { alone } = this
		const plans = this.nets.map(n => {
			const own = this.tags.filter(t => t.net === n.net)
			const known: Spot[] = []
			for (const t of own)
				for (const l of [...t.leads]) {
					const p = engine.toCanvas(l.spot.point)
					if (!this.onCanvas(p) || known.some(q => Math.hypot(q.x - p.x, q.y - p.y) < KEEP_PX) || !this.visible(l.spot) || !this.wellSeen(l.spot)) this.dropLead(t, l)
					else (l.shown = true), known.push({ ...p, spot: l.spot })
				}
			const spots = [...known, ...this.spotsOf(n, known, share(MAX_SPOTS))]
			const el = this.label(n.net)
			const w = el.offsetWidth, h = el.offsetHeight
			el.remove()
			const had = own.length > 0 && own.every(t => t.leads.every(l => l.tip))
			const choose = () => {
				const places = !alone && hull && spots.length ? this.placesOff(hull, w, h).filter(clear) : []
				const cost = this.costs(n, places, spots, ARROW_PX * (had ? ARROW_SLACK : 1))
				const chosen = places.length ? choosePlaces(cost, MAX_CALLOUTS, LABEL_COST, (a, b) => !overlap(places[a]!, places[b]!)) : null
				return chosen && { cost: chosen.map(i => cost[i]!), places: chosen.map(i => places[i]!) }
			}
			return { n, own, spots, w, h, had, choose, reached: !spots.length || choose() !== null }
		})
		// All of the nets the same way: with arrows only where every one's copper is within reach.
		const arrows = !alone && plans.every(p => p.reached)
		for (const plan of plans) {
			const { n, spots, w, h, had } = plan
			let own = plan.own
			const chosen = arrows ? plan.choose() : null
			const drop = () => {
				for (const t of own) this.drop(t)
				own = []
			}
			if (chosen) {
				// Those there already stay while they hold and are not much worse.
				const now = own.map(t => this.boxOf(t)).filter(b => b !== null)
				const sum = (rows: number[][]) => LABEL_COST * (rows.length - 1) + spots.reduce((s, _, i) => s + Math.min(...rows.map(r => r[i]!)), 0)
				const keeps = had && now.length === own.length && own.every(t => t.leads.length) && now.every(b => clear(b) && !this.over(b, hull!))
				const costNow = keeps ? this.costs(n, now, spots, ARROW_PX * ARROW_SLACK) : []
				if (!keeps || sum(costNow) > sum(chosen.cost) * 1.4 + 100) {
					drop()
					for (const p of chosen.places) own.push(this.add(n.net, p))
				}
				const boxes = own.map(t => this.boxOf(t)!)
				const rows = this.costs(n, boxes, spots, Infinity)
				spots.forEach((s, i) => {
					if (own.some(t => t.leads.some(l => l.spot === s.spot))) return
					const k = rows.reduce((b, r, j) => (r[i]! < rows[b]![i]! ? j : b), 0)
					this.addLead(own[k]!, s.spot, this.tipOf(n, boxes[k]!, s))
				})
			} else {
				if (own.some(t => t.leads.some(l => l.tip))) drop()
				const most = alone ? 1 : share(MAX_BESIDE)
				let kept = 0
				for (const t of [...own]) {
					const box = this.boxOf(t)
					if (kept < most && t.leads.length && box && clear(box)) taken.push(box), kept++
					else this.drop(t), (own = own.filter(x => x !== t))
				}
				for (const s of spots) {
					if (own.length >= most) break
					if (own.some(t => t.leads.some(l => l.spot === s.spot))) continue
					const corner = [{ x: GAP, y: -GAP - h }, { x: -GAP - w, y: -GAP - h }, { x: GAP, y: GAP }, { x: -GAP - w, y: GAP }].find(c => clear({ x: s.x + c.x, y: s.y + c.y, w, h }))
					if (!corner) continue
					const t = this.add(n.net, { at: s.spot.point, corner, x: s.x + corner.x, y: s.y + corner.y, w, h })
					this.addLead(t, s.spot, null)
					own.push(t)
					taken.push(this.boxOf(t)!)
				}
			}
			for (const t of own) {
				const box = this.boxOf(t)
				if (!box) continue
				this.draw(t, box)
				if (chosen) taken.push(box)
				void t.el.offsetWidth // laid out unseen first, so it fades in
				for (const l of t.leads) void l.el.getBoundingClientRect()
				this.show(t, true)
			}
		}
	}

	private label(net: string) {
		const el = document.createElement("div")
		el.className = "view3d-net-tag small"
		el.textContent = net
		this.host.append(el)
		return el
	}

	private add(net: string, p: Place): Tag {
		const t: Tag = { el: this.label(net), net, at: p.at, corner: p.corner, w: p.w, h: p.h, leads: [], shown: false }
		this.tags.push(t)
		return t
	}

	// Where a label fits beside the board: all round it, just off it.
	private placesOff(hull: (Point & { v: THREE.Vector3 })[], w: number, h: number): Place[] {
		const out: Place[] = []
		const middle = { x: hull.reduce((s, p) => s + p.x, 0) / hull.length, y: hull.reduce((s, p) => s + p.y, 0) / hull.length }
		const round = hull.reduce((s, p, i) => s + Math.hypot(hull[(i + 1) % hull.length]!.x - p.x, hull[(i + 1) % hull.length]!.y - p.y), 0)
		const step = Math.max(24, round / 100)
		hull.forEach((a, i) => {
			const b = hull[(i + 1) % hull.length]!
			const long = Math.hypot(b.x - a.x, b.y - a.y)
			if (long < 1) return
			let nx = (b.y - a.y) / long, ny = -(b.x - a.x) / long
			if (nx * (a.x - middle.x) + ny * (a.y - middle.y) < 0) (nx = -nx), (ny = -ny)
			const off = OFF_PX + (Math.abs(nx) * w + Math.abs(ny) * h) / 2
			const corner = { x: nx * off - w / 2, y: ny * off - h / 2 }
			for (let k = 0, n = Math.max(1, Math.round(long / step)); k < n; k++) {
				const at = a.v.clone().lerp(b.v, (k + 0.5) / n)
				const p = this.engine.toCanvas(at)
				if (p) out.push({ at, corner, x: p.x + corner.x, y: p.y + corner.y, w, h })
			}
		})
		return out
	}

	// Whether a box lies on what is drawn.
	private over(b: Box, hull: Point[]) {
		const inHull = (p: Point) => {
			const sides = hull.map((a, i) => Math.sign((hull[(i + 1) % hull.length]!.x - a.x) * (p.y - a.y) - (hull[(i + 1) % hull.length]!.y - a.y) * (p.x - a.x)))
			return !(sides.includes(1) && sides.includes(-1))
		}
		return [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]].some(([x, y]) => inHull({ x: x!, y: y! }))
	}

	// The net's copper an arrow should not run over: what is exposed on the side looked at.
	private open(n: (typeof this.nets)[number]) {
		const facing = this.engine.facing()
		return n.anchors
			.filter(a => !a.rough && (a.exposed === facing || (this.view.layer !== null && a.size > 0)))
			.map(a => ({ a, p: this.engine.toCanvas(a.point) }))
			.filter((c): c is { a: CopperAnchor; p: Point } => this.onCanvas(c.p))
	}

	// What an arrow from each box to each spot costs: its length, more over other copper of the net.
	private costs(n: (typeof this.nets)[number], boxes: Box[], spots: Spot[], longest: number): number[][] {
		const open = this.open(n)
		return boxes.map(b =>
			spots.map(s => {
				const from = edgeOf(b, s)
				const long = Math.hypot(from.x - s.x, from.y - s.y)
				if (long > longest) return Infinity
				let cost = long
				for (const o of spots) if (o !== s && offLine(o, from, s) < 14) cost += 80
				let over = 0
				for (const o of open) if (over < 6 && Math.hypot(o.p.x - s.x, o.p.y - s.y) > NAMED_PX && offLine(o.p, from, s) < 6) over++
				return cost + over * 15
			}),
		)
	}

	// Of the copper round a spot, the first the arrow meets (a far smaller piece, a via by a big pad, does not count).
	private tipOf(n: (typeof this.nets)[number], box: Box, s: Spot): CopperAnchor {
		const from = edgeOf(box, s)
		let tip = s.spot, first = entry(from, s, this.shapeOf(s.spot)) ?? 1
		for (const { a, p } of this.open(n)) {
			if (a.size < s.spot.size / 4 || Math.hypot(p.x - s.x, p.y - s.y) > NAMED_PX) continue
			const t = entry(from, s, this.shapeOf(a))
			if (t !== null && t < first) (first = t), (tip = a)
		}
		return tip
	}

	// A net's spots to point to, beside those that are.
	private spotsOf(n: (typeof this.nets)[number], known: Point[], most: number) {
		const { engine } = this
		const found: Spot[] = []
		const points = n.anchors
			.filter(a => !this.view.inPlace || this.seen(a))
			// (All of it shown: the side looked at first.)
			.map(a => ({ spot: a, ...(engine.toCanvas(a.point) ?? { x: -1, y: -1 }), size: a.size * (this.seen(a) ? 4 : 1) }))
			.filter(p => this.onCanvas(p))
		const tried = new Set<number>()
		const search = () => {
			for (const reach of REACH_PX) {
				let more = true
				while (more && known.length + found.length < most) {
					more = false
					for (const i of rankPoints(points, [...known, ...found], reach)) {
						if (tried.has(i)) continue
						if (tried.size >= TRIES) return
						tried.add(i)
						if (!this.visible(points[i]!.spot) || !this.wellSeen(points[i]!.spot)) continue
						found.push(points[i]!)
						more = true
						break
					}
				}
			}
		}
		const rough = n.anchors[0]?.rough ?? false // (all of them, or none)
		if (!rough) search()
		// No pad, via or track of it shows: anywhere on its copper (a polygon) that does, else its middle.
		if (known.length + found.length === 0) {
			const point = engine.copperInView(n.set, this.view.inPlace ? "uncovered" : this.view.layer !== null ? "layer" : "any")
			const p = point && engine.toCanvas(point)
			if (point && p) found.push({ ...p, spot: { point, side: "both", exposed: this.view.inPlace ? engine.facing() : null, id: -1, size: 0, rough: true, half: [0, 0] } })
		}
		if (known.length + found.length === 0 && rough) search()
		return found
	}

	// The view's own controls over the canvas, kept clear of labels.
	private controls(): Box[] {
		const c = this.engine.canvas.getBoundingClientRect()
		return [...(this.host.parentElement?.querySelectorAll(".projection-toggle, .view-card, .net-table, .view-cube, .pcb-layers") ?? [])].map(e => {
			const r = e.getBoundingClientRect()
			return { x: r.left - c.left, y: r.top - c.top, w: r.width, h: r.height }
		})
	}
}
