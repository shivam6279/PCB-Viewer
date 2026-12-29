import { useEffect, useMemo, useRef, useState } from "react"
import * as THREE from "three"
import { Layers } from "lucide-react"
import { useAppStore } from "../../app/store"
import { useView3dOptions } from "../../3d/options"
import { PaneContext, ViewLink, type Pane } from "../../app/pane"
import { workerParser } from "../../parse/worker-parser"
import type { ProjectData } from "../../parse/project-data"
import type { ReadBoard } from "../../3d/board-key"
import type { BoardEngine, CameraState } from "../../3d/engine"
import { boardFrame, MM } from "../../3d/frame"
import { load3d, type Loaded3d } from "../../3d/prefetch"
import { View3d } from "../../3d/View3d"
import { useEmbed3d } from "../bridge"
import { listen, post, type FromHost, type Place } from "./host"
import { toHost, toView, type HostSelection } from "./selection"

// The 3D view of the board open in a KiCad board editor, over its canvas (see host.ts for the messages).
// The editor sends the board whenever it changed; the one shown stays up until the new one is ready.

interface Shown {
	rev: number
	data: ProjectData
	loaded: Loaded3d
	read: ReadBoard
}
type BoardMessage = Extract<FromHost, { type: "board" }>
type EnterMessage = Extract<FromHost, { type: "enter" }>

const engine = () => (document.querySelector(".view3d-canvas") as (HTMLCanvasElement & { __view3d?: BoardEngine }) | null)?.__view3d ?? null
const noBoard: ReadBoard = async () => new Uint8Array()
const ratio = () => window.devicePixelRatio || 1
const bytesOf = async (url: string) => {
	const r = await fetch(url, { cache: "no-store" })
	if (!r.ok) throw new Error(`${url}: ${r.status}`)
	return new Uint8Array(await r.arrayBuffer())
}
// After what is drawn now has reached the screen
const afterPaint = (fn: () => void) => requestAnimationFrame(() => requestAnimationFrame(fn))

// The camera is kept relative to the middle of the board; on a board whose outline changed, the same place is
// elsewhere relative to it.
function moveCamera(view: CameraState, from: Loaded3d, to: Loaded3d): CameraState {
	const a = boardFrame(from.scene, from.board), b = boardFrame(to.scene, to.board)
	const d = new THREE.Vector3((a.cx - b.cx) * MM, (a.cy - b.cy) * MM, (b.thickness - a.thickness) / 2)
	const along = (x: number, y: number, z: number) => d.dot(new THREE.Vector3(x, y, z).applyQuaternion(view.quaternion))
	return { quaternion: view.quaternion, distance: view.distance + along(0, 0, 1), offset: new THREE.Vector2(view.offset.x + along(1, 0, 0), view.offset.y + along(0, 1, 0)) }
}

export function KicadView() {
	const parser = useMemo(() => workerParser(), [])
	const [shown, setShown] = useState<Shown | null>(null)
	const [loading, setLoading] = useState(false)
	const link = useMemo(() => new ViewLink<CameraState>(), [])
	const panelOpen = useAppStore(s => s.view3dPanelOpen)
	const shownRef = useRef<Shown | null>(null)
	const entering = useRef<EnterMessage | null>(null) // asked to show a place before there was a board to show it on
	const hostSelection = useRef<HostSelection>({ uuids: [], net: null })
	const hostProjection = useRef<string | null>(null) // as the editor has it
	const settingsIn = useRef(false) // the options change because the editor's did
	const applying = useRef(false) // the selection changes because the editor's did

	const applySelection = () => {
		const s = shownRef.current
		if (!s) return
		const v = toView(s.loaded.scene, hostSelection.current)
		applying.current = true
		useEmbed3d.setState({ several: v.several })
		useAppStore.getState().select(v.selection)
		applying.current = false
	}

	const applyPlace = (m: EnterMessage) => {
		const e = engine()
		if (!e) return false
		e.resize() // (hidden until now: the size may be new)
		if (m.place) e.setPlace({ x: m.place.x / MM, y: -m.place.y / MM, pxPerMm: m.place.pxPerMm / ratio() }, m.side)
		else if (m.side) e.showSide(m.side)
		e.render()
		link.publish(e.getView(), link)
		return true
	}

	// The boards, one at a time; of those that came meanwhile only the last.
	useEffect(() => {
		let next: BoardMessage | null = null
		let busy = false
		const run = async () => {
			if (busy) return
			busy = true
			setLoading(true)
			while (next) {
				const m: BoardMessage = next
				next = null
				const started = performance.now()
				try {
					const bytes = await bytesOf(m.url)
					const data = await parser.buildProjectData({ instances: [], designatorFormat: "", sheets: [], pcb: bytes })
					if (!data.pcb) throw new Error(data.errors[0] ?? "The board could not be read")
					// (a copy: the worker may take the bytes it is given)
					const read: ReadBoard = Object.assign(async () => bytes.slice(), {
						files: { boardPath: "board.kicad_pcb", list: async () => [], read: bytesOf, resolved: m.models },
					})
					const loaded = await load3d(parser, data, `rev:${m.rev}`, read).done
					if (!loaded) throw new Error("The board could not be read")
					const before = shownRef.current
					if (before && link.last) link.last = { value: moveCamera(link.last.value, before.loaded, loaded), from: link }
					shownRef.current = { rev: m.rev, data, loaded, read }
					useEmbed3d.setState({ several: null })
					applying.current = true
					useAppStore.getState().select(null) // object numbers are the old board's
					applying.current = false
					setShown(shownRef.current)
					afterPaint(() => {
						if (entering.current && applyPlace(entering.current)) entering.current = null
						applySelection()
						post({ type: "loaded", rev: m.rev, ms: Math.round(performance.now() - started) })
					})
				} catch (e) {
					post({ type: "error", message: e instanceof Error ? e.message : String(e) })
				}
			}
			busy = false
			setLoading(false)
		}
		const off = listen(m => {
			if (m.type === "board") {
				next = m
				void run()
			} else if (m.type === "settings") {
				const was = useView3dOptions.getState()
				const same = was.hiddenKinds.join() === m.options.hiddenKinds.join() // (a new list would undo what was hidden here)
				settingsIn.current = true
				useView3dOptions.setState({ ...m.options, hiddenKinds: same ? was.hiddenKinds : m.options.hiddenKinds })
				settingsIn.current = false
				if (m.options.background) document.documentElement.style.setProperty("--board-back", `rgb(${m.options.background.map(c => Math.round(c * 255)).join(" ")})`)
				hostProjection.current = m.projection
				if (useAppStore.getState().view3dProjection !== m.projection) useAppStore.getState().setView3dProjection(m.projection)
			} else if (m.type === "enter") {
				entering.current = applyPlace(m) ? null : m
				afterPaint(() => post({ type: "shown", seq: m.seq }))
			} else if (m.type === "leave") {
				const p = engine()?.getPlace()
				const place: Place | null = p ? { x: p.x * MM, y: -p.y * MM, pxPerMm: p.pxPerMm * ratio() } : null
				post({ type: "place", seq: m.seq, place })
			} else if (m.type === "moved") {
				if (!m.ok) engine()?.putBack()
			} else if (m.type === "select") {
				hostSelection.current = { uuids: m.uuids, net: m.net }
				applySelection()
			}
		})
		// A part dragged or turned here: the editor moves the footprint (one Ctrl+Z) and sends the board anew.
		useEmbed3d.setState({
			onPartMoved: (component, dx, dy, turn) => {
				const uuid = shownRef.current?.loaded.scene.components[component]?.uuid
				if (!uuid) return engine()?.putBack()
				post({ type: "move", uuid, dx: Math.round(dx * 25400), dy: Math.round(-dy * 25400), turn })
			},
		})
		post({ type: "ready" })
		return () => {
			off()
			useEmbed3d.setState({ onPartMoved: null })
		}
	}, [])

	// Perspective / Orthographic chosen here: the editor's setting.
	useEffect(
		() =>
			useAppStore.subscribe(s => {
				if (hostProjection.current === null || s.view3dProjection === hostProjection.current) return
				hostProjection.current = s.view3dProjection
				post({ type: "projection", projection: s.view3dProjection })
			}),
		[],
	)

	// The look chosen here: the editor's setting.
	useEffect(
		() =>
			useView3dOptions.subscribe((o, before) => {
				if (settingsIn.current || o.look === before.look) return
				post({ type: "look", look: o.look })
			}),
		[],
	)

	// Picked here: the editor selects it too.
	useEffect(
		() =>
			useAppStore.subscribe((s, before) => {
				if (s.selection === before.selection || applying.current || !shownRef.current) return
				useEmbed3d.setState({ several: null })
				const pick = toHost(shownRef.current.loaded.scene, s.selection)
				if (!pick) return
				hostSelection.current = pick
				post({ type: "pick", ...pick })
			}),
		[],
	)

	// The keys: the 3D view's own (0, 8, 9, L, Ctrl+M), then the viewer's (View3d), the rest go to the editor.
	useEffect(() => {
		const first = (e: KeyboardEvent) => {
			if ((e.target as Element | null)?.closest?.("input, textarea, select, [contenteditable]")) return
			const plain = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey
			const eng = engine()
			const store = useAppStore.getState()
			let done = true
			if (plain && e.code === "Space" && eng?.turnPart()) {
				// (turned: while dragging when it is let go, else now)
			} else if (plain && e.code === "Escape" && eng?.cancelPartDrag()) {
				// (back where it was)
			} else if (plain && (e.code === "Digit0" || e.code === "Numpad0")) eng?.showFlat(0)
			else if (plain && (e.code === "Digit9" || e.code === "Numpad9")) eng?.showFlat(90)
			else if (plain && (e.code === "Digit8" || e.code === "Numpad8")) eng?.showIsometric()
			else if (plain && e.code === "KeyL" && !e.repeat) store.setView3dPanelOpen(!store.view3dPanelOpen)
			else if (e.ctrlKey && !e.altKey && !e.shiftKey && e.code === "KeyM") store.setMeasuring(!store.measuring)
			else if (e.ctrlKey || /^F\d+$/.test(e.key) || (e.altKey && !/^(Alt|Digit[1-8])/.test(e.key === "Alt" ? "Alt" : e.code)) || (plain && (e.code === "Digit2" || e.code === "Numpad2"))) {
				if (!/^(Control|Shift|Alt|Meta)$/.test(e.key)) post({ type: "key", key: e.key, code: e.code, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey })
				else done = false // (a modifier alone: the view watches them)
			} else done = false
			if (!done) return
			e.preventDefault()
			e.stopImmediatePropagation()
		}
		window.addEventListener("keydown", first, { capture: true })
		return () => window.removeEventListener("keydown", first, { capture: true })
	}, [])

	const pane = useMemo<Pane>(
		() => ({
			side: "primary",
			data: shown ? { status: "ready", data: shown.data } : { status: "loading" },
			diff: false,
			mark: null,
			links: { sch: new ViewLink(), pcb: new ViewLink(), view3d: link as ViewLink<unknown>, layers: new ViewLink() },
		}),
		[shown, link],
	)
	return (
		<div className="kicad-view" data-rev={shown?.rev ?? 0}>
			<PaneContext.Provider value={pane}>
				<View3d parser={parser} active board={`rev:${shown?.rev ?? 0}`} readBoard={shown?.read ?? noBoard} preloaded={shown?.loaded} />
			</PaneContext.Provider>
			{shown && (
				<button className={`kicad-objects${panelOpen ? " shifted" : ""}`} aria-label="Objects" aria-pressed={panelOpen} onClick={() => useAppStore.getState().setView3dPanelOpen(!panelOpen)}>
					<Layers size={16} />
				</button>
			)}
			{shown && loading && <div className="kicad-updating" role="status" aria-label="Updating" />}
		</div>
	)
}
