// The Realistic look of a 3D view: a path tracer (trace.ts) draws the board in place of the engine's own picture.
// While the view moves, each frame is traced coarsely over what the frames before it found; at rest the same view
// is traced on, pass by pass, until it is clean. Everything here loads only once the look is chosen.
import * as THREE from "three"
import type { BoardEngine } from "../engine"
import type { Loaded3d } from "../prefetch"
import { lookStore } from "../look-state"
import { drawRig, hideRig, holdRig, onRig, rigOn, setRig } from "./lamps"
import { save } from "./png"
import { eachShown, partsHidden, Tracer, warm } from "./trace"

export { warm }

const STILL = 600 // the most passes a pixel gets at rest (most need far fewer)
const FIRST = 24 // passes before the clean pixels are first looked for
const WAIT = 120 // ms before it counts as rest
const FRAME = 6 // ms of tracing in a turning frame
const SOLDER_WAIT = 10_000 // ms a new view waits for the engine's own solder
const SHARES = Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 4) >> 2)) // the solder's workers
const PASSES: Record<number, number> = { 3840: 160, 5760: 112, 7680: 80 } // a snapshot's, by its width
const DPI = 300
const SAID = 6000 // ms a snapshot's outcome shows
const MM = 0.0254

// Solder seen from close by is shaped anew, by squares of the board: each as fine as it is seen, from COARSE mm and
// halves of it.
const SQUARE = 0.25
const COARSE = 0.032
const MOST = 420_000 // triangles

interface Shape {
	layer: string // a mask's
	component: number // a joint's
	positions: Float32Array<ArrayBuffer>
	index: Uint32Array<ArrayBuffer>
	normals: Float32Array<ArrayBuffer>
}

function ask(worker: Worker, what: object): Promise<Shape[]> {
	return new Promise((done, fail) => {
		worker.onmessage = e => done(e.data)
		worker.onerror = e => fail(new Error(e.message))
		worker.postMessage(what)
	})
}

const shapesWorker = () => new Worker(new URL("./shapes.worker.ts", import.meta.url), { type: "module" })

function geometries<K>(shapes: Shape[], key: (s: Shape) => K): Map<K, THREE.BufferGeometry> {
	return new Map(
		shapes.map(s => {
			const g = new THREE.BufferGeometry()
			g.setAttribute("position", new THREE.BufferAttribute(s.positions, 3))
			g.setAttribute("normal", new THREE.BufferAttribute(s.normals, 3))
			g.setIndex(new THREE.BufferAttribute(s.index, 1))
			return [key(s), g]
		}),
	)
}

export class RealisticView {
	private readonly inside: any // the engine's own parts (the tracer reads its scene)
	private readonly started = performance.now()
	private on = false
	private active = true // the 3D tab is showing
	private gone = false
	private owed = false // a frame was asked for while hidden
	private tracer: Tracer | null = null
	private pending: Tracer | null = null // the picture being made while the one before it stays
	private building = "" // of what it is
	private key = "" // what the shown picture is of
	private seen = ""
	private failed = false
	private timer = 0
	private run = 0 // the passes of an older one stop
	private scale = 0.6 // of a turning frame
	private full = 0 // ms a pass over the whole view takes
	private finished = false
	private masks: Promise<Map<string, THREE.BufferGeometry> | undefined> | null = null
	private solder: Promise<Map<number, THREE.BufferGeometry> | undefined> | null = null
	private readonly workers: Worker[] = [] // the solder's: they stay, to shape the joints in view anew
	private have = new Map<number, number>() // squares of the board and how finely their joints are shaped
	private haveOf: Tracer | null = null
	private shaping = false
	private snapping = false
	private cancelled = false
	private hush = 0
	private readonly again = new MessageChannel()
	private readonly unsubscribe: () => void

	// solder: whether it is to be seen. shown: told when there is a picture to show, or none can be made.
	constructor(
		private readonly engine: BoardEngine,
		private readonly loaded: Pick<Loaded3d, "scene" | "board" | "models">,
		private readonly name: string,
		private readonly wantsSolder: () => boolean,
		private readonly shown: (state: "waiting" | "up" | "failed") => void,
	) {
		this.inside = engine
		this.unsubscribe = lookStore.subscribe((s, was) => {
			if (!this.on) return
			if (s.lamps !== was.lamps) this.moveLamps(s.lamps.held, s.lamps.moved !== was.lamps.moved)
			const film = s.film !== was.film || s.bright !== was.bright
			if (film || (["setup", "turn", "warmth", "finish", "vias", "along", "wave", "texture"] as const).some(k => s[k] !== was[k])) this.changed(film)
		})
		// (at once: they take the longest)
		void this.closeMasks()
		if (wantsSolder()) void this.closeSolder()
	}

	// The engine draws its own picture again while off; what was made stays.
	setOn(on: boolean) {
		if (on === this.on) return
		this.on = on
		this.run++
		clearTimeout(this.timer)
		hideRig()
		this.tracer?.forget()
		this.engine.painter = on ? this : null
		if (on) {
			onRig(() => {
				if (this.tracer && this.tracer.frames >= 10 && !this.snapping) this.show() // (else the picture being drawn shows them)
			})
			lookStore.setState({
				camera: {
					snapshot: width => void this.snapshot(width),
					cancel: () => (this.cancelled = true),
					aspect: () => this.engine.canvas.height / Math.max(1, this.engine.canvas.width),
				},
			})
			this.failed = false // (tried again)
			this.apply()
			this.say(this.tracer ? "updating" : "preparing")
			this.shown(this.tracer ? "up" : "waiting")
		} else {
			this.cancelled = true
			lookStore.setState({ camera: null, state: "off" })
		}
		this.engine.render()
	}

	setActive(active: boolean) {
		if (active === this.active) return
		this.active = active
		if (!active) {
			this.run++
			hideRig()
		} else if (this.on && (this.owed || !this.finished)) this.engine.render()
	}

	dispose() {
		if (this.on) this.setOn(false)
		this.gone = true
		this.run++
		clearTimeout(this.timer)
		clearTimeout(this.hush)
		this.unsubscribe()
		this.pending?.dispose()
		this.tracer?.dispose()
		this.pending = this.tracer = null
		void this.masks?.then(m => m?.forEach(g => g.dispose())) // (uploaded to the card by the tracer)
		for (const w of this.workers) w.terminate()
		this.again.port1.onmessage = null
		this.again.port1.close()
	}

	// One frame of the view, in place of the engine's own picture (own: draws that).
	frame(own: () => void) {
		if (this.snapping) return // (the view keeps its last picture)
		this.run++
		clearTimeout(this.timer)
		this.finished = false
		if (!this.active) {
			this.owed = true
			if (this.tracer) return void (this.timer = window.setTimeout(() => this.rest(), WAIT)) // (what changed may need a new picture)
		} else this.owed = false
		if (this.tracer) {
			this.tracer.bare(partsHidden(this.inside))
			this.tracer.turn(this.scale)
			this.overlay()
		} else own()
		this.timer = window.setTimeout(() => this.rest(), WAIT)
	}

	// ---- what the picture is made of ----

	// The masks with openings of the pads' own size.
	private closeMasks() {
		return (this.masks ??= (async () => {
			const worker = shapesWorker()
			try {
				return geometries(await ask(worker, { scene: this.loaded.scene, board: this.loaded.board }), s => s.layer)
			} catch (e) {
				console.error("Masks failed", e) // (then as the board has them)
				return undefined
			} finally {
				worker.terminate()
			}
		})())
	}

	private closeSolder() {
		return (this.solder ??= (async () => {
			const { scene, board, models } = this.loaded
			for (let i = 0; i < SHARES; i++) this.workers.push(shapesWorker())
			try {
				const all = await Promise.all(this.workers.map((w, i) => ask(w, { scene, board, frame: { ...this.engine.frame }, models, share: [i, SHARES] })))
				return geometries(all.flat(), s => s.component)
			} catch (e) {
				console.error("Solder failed", e)
				return undefined
			}
		})())
	}

	// What the view shows of the board, as one word: another one needs a new picture.
	private content() {
		let h = 7,
			n = 0
		eachShown(this.inside, (o: any) => {
			if (!o.isMesh) return
			n++
			h = (Math.imul(h, 31) + o.id) | 0
		})
		return `${n}/${h}`
	}

	private async prepare(now: string) {
		this.pending?.dispose()
		this.pending = null
		this.building = now
		this.failed = false
		this.say(this.tracer ? "updating" : "preparing")
		const [masks, solder] = await Promise.all([this.closeMasks(), this.wantsSolder() ? this.closeSolder() : undefined])
		if (this.building !== now || this.gone) return
		let mine: Tracer | null = null
		try {
			mine = this.pending = new Tracer(this.engine, { masks, solder })
			await mine.ready
		} catch (e) {
			if (this.pending === mine) {
				this.pending = null
				this.failed = !this.tracer
				if (this.failed) {
					this.say("failed")
					if (this.on) this.shown("failed")
				}
			}
			mine?.dispose()
			return console.error("The realistic picture failed", e)
		}
		if (this.pending !== mine) return
		const old = this.tracer
		this.run++
		this.tracer = mine
		this.pending = null
		this.building = ""
		this.key = now
		old?.dispose()
		this.apply()
		if (!this.on) return
		this.shown("up")
		this.engine.requestRender()
	}

	private apply() {
		const { tracer } = this,
			s = lookStore.getState()
		if (!tracer) return
		tracer.light({ setup: s.setup, turn: s.turn, warmth: s.warmth })
		tracer.bright(s.bright)
		tracer.finish(s.finish)
		tracer.closeVias(s.vias)
		tracer.grain(s.texture / 100, s.film / 100, s.wave, s.along === "Y")
	}

	// ---- at rest ----

	private rest() {
		const mine = ++this.run
		if (!this.on || this.gone) return
		if (!this.active) return void (this.owed = true) // (paused: nothing is built or traced till it shows again)
		// (a new view: with the solder the engine is about to have)
		if (this.wantsSolder() && !this.engine.hasSolder && performance.now() - this.started < SOLDER_WAIT) {
			this.timer = window.setTimeout(() => this.rest(), 50)
			return
		}
		const now = this.content()
		if (!this.tracer || now !== this.key) {
			// (built once it holds still: a change often comes in several steps)
			if (this.seen !== now) {
				this.seen = now
				this.say(this.tracer ? "updating" : "preparing")
				this.timer = window.setTimeout(() => this.rest(), WAIT)
				return
			}
			if (this.building !== now && !this.failed) void this.prepare(now)
		} else if (this.building) {
			// (back to what the picture shows)
			this.pending?.dispose()
			this.pending = null
			this.building = ""
		}
		const { tracer } = this
		if (!tracer) return
		tracer.bare(partsHidden(this.inside))
		tracer.restart()
		if (!this.shaping && !this.building) void this.refine().then(changed => changed && !this.snapping && this.run === mine && this.rest())
		let next = 10 // passes when it is next shown
		let check = FIRST
		let told = 0
		let each = 2 // ms a pass takes
		const go = () => {
			if (mine !== this.run || !this.on) return
			const t = performance.now(),
				all = !tracer.picked
			let n = 0
			if (all) {
				do {
					tracer.step()
					this.sync()
					n++
				} while (performance.now() - t < 12 && tracer.frames < check)
				const ms = (performance.now() - t) / n
				this.full = this.full ? this.full * 0.9 + ms * 0.1 : ms
				this.scale = Math.min(1, Math.max(0.35, Math.sqrt(FRAME / this.full)))
			} else {
				n = Math.min(16, Math.max(1, Math.floor(14 / each)), check - tracer.frames, STILL - tracer.frames)
				tracer.step(n)
				this.sync()
				each = (performance.now() - t) / n
			}
			if (tracer.frames === check) {
				tracer.pick()
				check = Math.round(check * 1.5)
				each = Math.max(1, this.full * tracer.share)
			}
			const end = tracer.frames >= STILL || tracer.share < 0.002
			if (end || tracer.frames >= next) {
				this.show()
				next = Math.ceil(tracer.frames * 1.4) // (seldomer as less changes)
			}
			if (end) this.finished = true
			if (end || t - told > 100) {
				told = t
				if (this.building) this.say("updating")
				else if (end) this.say("finished")
				else this.say("refining", Math.min(99, Math.round((100 * Math.log(1 + tracer.frames / 12)) / Math.log(1 + STILL / 12))))
			}
			if (!end) this.again.port2.postMessage(0)
		}
		this.again.port1.onmessage = go // (not with the screen's beat: it would wait for that after every pass)
		go()
	}

	// Until the graphics card is done with what it was given.
	private sync() {
		const gl = this.engine.renderer.getContext()
		gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
	}

	private show() {
		this.tracer!.show()
		this.overlay()
	}

	private overlay() {
		if (!rigOn() || !this.tracer) return
		const { solid, up, floor } = this.tracer.stand
		drawRig(this.inside, solid, up, floor)
	}

	private say(state: ReturnType<typeof lookStore.getState>["state"], refined = 0) {
		if (this.on && this.active) lookStore.setState({ state, refined })
	}

	// ---- the solder in view, as fine as it is seen ----

	private wanted(more: number) {
		const e = this.inside,
			c = e.camera as THREE.PerspectiveCamera & THREE.OrthographicCamera
		const flat = (c as THREE.Camera & { isOrthographicCamera?: boolean }).isOrthographicCamera === true
		const tall = e.renderer.domElement.height * more
		const pixel = flat ? (c.top - c.bottom) / c.zoom / tall : (2 * Math.tan((c.fov * Math.PI) / 360)) / tall / (c.zoom || 1) // mm; of a perspective view: for every mm away
		const clip = new THREE.Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse),
			v = new THREE.Vector4(),
			eye = c.position
		const top = eye.z > -e.frame.thickness / 2,
			z = top ? 0 : -e.frame.thickness
		const parts = new Set<number>(),
			near: [number, number][] = []
		for (const o of e.scene.objects) {
			if (o.kind !== "pad" || o.component === null || !e.solder.visible || !e.partShown(o.component) || (o.pad?.smd && o.layer !== (top ? "TOP" : "BOTTOM")))
				continue
			const x0 = (o.bbox[0] - e.frame.cx) * MM,
				y0 = (o.bbox[1] - e.frame.cy) * MM,
				x1 = (o.bbox[2] - e.frame.cx) * MM,
				y1 = (o.bbox[3] - e.frame.cy) * MM
			const far = flat ? 1 : Math.max(Math.hypot(eye.x - Math.min(Math.max(eye.x, x0), x1), eye.y - Math.min(Math.max(eye.y, y0), y1), eye.z - z) - 1, 0.1)
			if (pixel * far * 2 > COARSE) continue // (as it is it will do)
			for (let i = Math.floor((x0 - 0.1) / SQUARE); i <= Math.floor((x1 + 0.1) / SQUARE); i++)
				for (let j = Math.floor((y0 - 0.1) / SQUARE); j <= Math.floor((y1 + 0.1) / SQUARE); j++) {
					const x = (i + 0.5) * SQUARE,
						y = (j + 0.5) * SQUARE
					const inView = [0, top ? 1 : -1].some(up => {
						v.set(x, y, z + up, 1).applyMatrix4(clip)
						const slack = 1.08 * Math.abs(v.w) + 0.3 * clip.elements[0]!
						return v.w > 0 && Math.abs(v.x) < slack && Math.abs(v.y) < slack
					})
					if (!inView) continue
					const size = 2 * pixel * (flat ? 1 : Math.hypot(eye.x - x, eye.y - y, eye.z - z))
					if (size >= COARSE) continue
					parts.add(o.component)
					near.push([(i + 32768) * 65536 + j + 32768, size])
				}
		}
		// (never more than there is room for)
		const squares = new Map<number, number>()
		for (let ease = 1; ; ease *= 1.2) {
			squares.clear()
			for (const [key, size] of near) {
				const level = Math.min(6, Math.ceil(Math.log2(COARSE / size / ease)))
				if (level > 0) squares.set(key, Math.max(squares.get(key) ?? 0, level))
			}
			let n = 0
			for (const level of squares.values()) n += 2 * ((SQUARE / COARSE) * 2 ** level) ** 2
			if (n < MOST) return { squares, parts: [...parts] }
		}
	}

	// more: how much finer than the screen. -> whether the joints have changed
	private async refine(more = 1): Promise<boolean> {
		const { tracer } = this
		if (!tracer || this.shaping || !this.workers.length || !this.wantsSolder()) return false
		if (this.haveOf !== tracer) {
			this.haveOf = tracer
			this.have = new Map()
		}
		const { squares, parts } = this.wanted(more)
		if (![...squares].some(([key, level]) => (this.have.get(key) ?? 0) < level)) return false
		this.shaping = true
		try {
			const all = (await Promise.all(this.workers.map(w => ask(w, { squares, size: SQUARE, components: parts })))).flat()
			if (tracer.gone || !all.length || !(await tracer.finer(all))) return false
			this.have = squares
			return true
		} catch (e) {
			console.error("Finer solder failed", e)
			return false
		} finally {
			this.shaping = false
		}
	}

	// ---- settings, lights, snapshots ----

	private changed(film: boolean) {
		if (!this.tracer) return
		this.apply()
		// (the film's grain and the brightness only change how the picture shows)
		if (film && this.tracer.frames >= 10 && !this.snapping) this.show()
		else this.engine.requestRender()
	}

	// The lights as studio lamps, while one of their sliders is held.
	private moveLamps(held: boolean, moved: boolean) {
		if (!this.tracer || !this.active) return
		const s = lookStore.getState()
		holdRig(held)
		if (held || moved) setRig({ setup: s.setup, turn: s.turn, warmth: s.warmth }, s.bright)
	}

	// The view as a picture file. Nothing else is drawn meanwhile.
	private async snapshot(width: number) {
		if (!this.tracer || this.snapping || this.content() !== this.key) return
		const { tracer } = this
		this.snapping = true
		this.cancelled = false
		this.run++
		clearTimeout(this.timer)
		clearTimeout(this.hush)
		lookStore.setState({ taking: 0, said: "" })
		let said = ""
		try {
			while (this.shaping) await new Promise(r => setTimeout(r, 20))
			await this.refine(width / this.engine.renderer.domElement.width) // (the joints as fine as the picture is large)
			const page = await tracer.snapshot(width, PASSES[width] ?? 100, done => {
				if (!this.cancelled) lookStore.setState({ taking: done })
				return !this.cancelled && !this.gone
			})
			if (page) {
				await save(page, `${this.name} ${page.width}x${page.height}.png`, DPI)
				said = "Snapshot saved"
			}
		} catch (e) {
			console.error("Snapshot failed", e)
			said = "Snapshot failed"
		}
		this.snapping = false
		lookStore.setState({ taking: null, said })
		this.hush = window.setTimeout(() => lookStore.setState({ said: "" }), SAID)
		if (!this.gone) this.engine.render()
	}
}
