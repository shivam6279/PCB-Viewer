import { useLayoutEffect, useRef, type CSSProperties, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react"
import { ChevronDown, ChevronUp, RotateCcw } from "lucide-react"
import { useAppStore } from "../app/store"
import { CARD_HOME, setLook, useLook } from "./look"
import { LOOK_DEFAULTS, type LookSettings } from "../core/3d/look-state"
import type { CopperView } from "../core/3d/copper-view"

const PANEL = 248 // px: the Objects panel, open beside it

const COPPER: [CopperView, string][] = [["normal", "Normal"], ["path", "Path"], ["single", "Layer"]]
const NOTES = { off: "", preparing: "Preparing…", updating: "Updating…", refining: "", finished: "", failed: "Could not start" }

// The 3D view's card at its top left: how the view is drawn, then the settings of the Realistic look. Dragged by its
// head (double-click: back where it began), folded by its chevron.
export function ViewCard({ realistic, blocked, solder, onSolder, copper, onCopper }: {
	realistic: boolean // the look this view shows
	blocked: string | null // why it can't be the Realistic one now
	solder: boolean
	onSolder(on: boolean): void
	copper: CopperView | null // with copper selected: how it shows
	onCopper(v: CopperView): void
}) {
	const s = useLook()
	const projection = useAppStore(a => a.view3dProjection)
	const beside = useAppStore(a => a.view3dPanelOpen) ? PANEL : 0
	const card = useRef<HTMLElement>(null)
	const glideFrom = useRef<Keyframe | null>(null)
	const open = !s.folded, at = s.at ?? CARD_HOME, busy = s.taking !== null

	useLayoutEffect(() => {
		const el = card.current
		if (!el) return
		// (the table of selected nets stands to its right)
		const right = el.offsetTop < 60 && el.offsetLeft < 400 ? el.offsetLeft + el.offsetWidth : beside + 4
		;(el.offsetParent as HTMLElement | null)?.style.setProperty("--card-right", `${right}px`)
		if (!glideFrom.current) return
		el.animate([glideFrom.current, { left: `${el.offsetLeft}px`, top: `${el.offsetTop}px` }], { duration: 220, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" })
		glideFrom.current = null
	})

	const drag = (e: ReactPointerEvent) => {
		const el = card.current, area = el?.offsetParent as HTMLElement | null
		if (!el || !area || (e.target as Element).closest("button")) return
		e.preventDefault()
		const head = e.currentTarget as HTMLElement, start = { px: e.clientX, py: e.clientY, ...at }
		head.setPointerCapture(e.pointerId)
		const within = (n: number, most: number) => Math.min(Math.max(0, n), Math.max(0, most))
		const move = (ev: PointerEvent) =>
			setLook({ at: { x: within(start.x + ev.clientX - start.px, area.clientWidth - beside - el.offsetWidth), y: within(start.y + ev.clientY - start.py, area.clientHeight - 40) } })
		const up = () => {
			head.removeEventListener("pointermove", move)
			head.removeEventListener("pointerup", up)
			head.removeEventListener("pointercancel", up)
		}
		head.addEventListener("pointermove", move)
		head.addEventListener("pointerup", up)
		head.addEventListener("pointercancel", up)
	}
	const home = (e: MouseEvent) => {
		const el = card.current
		if (!el || (e.target as Element).closest("button")) return
		glideFrom.current = { left: `${el.offsetLeft}px`, top: `${el.offsetTop}px` }
		setLook({ at: null })
	}
	const atDefaults = (Object.keys(LOOK_DEFAULTS) as (keyof LookSettings)[]).every(k => s[k] === LOOK_DEFAULTS[k])

	return (
		<section ref={card} className={`pcb-legend view-card${open ? "" : " folded"}`} aria-label="View" style={{ left: at.x + beside, top: at.y }}>
			<div className="pcb-legend-head" onPointerDown={drag} onDoubleClick={home}>
				<span className="view-card-title">View</span>
				<span className="view-card-note" role="status">
					{realistic && !busy && NOTES[s.state]}
				</span>
				<span className="grow" />
				<button className="pcb-legend-toggle" aria-label={open ? "Collapse view settings" : "Expand view settings"} aria-expanded={open} onClick={() => setLook({ folded: open })}>
					{open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
				</button>
				{realistic && s.state === "refining" && !busy && <i className="view-card-run" style={{ width: `${s.refined}%` }} />}
			</div>
			{open && (
				<div className="pcb-legend-list">
					<div className="view-card-part">
						<Row name="Projection">
							<Pick name="Projection" of={[["perspective", "Perspective"], ["orthographic", "Orthographic"]]} value={projection} onPick={useAppStore.getState().setView3dProjection} off={busy} />
						</Row>
						<Row name="Look">
							<Pick name="Look" of={[["standard", "Standard"], ["realistic", "Realistic"]]} value={realistic ? "realistic" : "standard"} onPick={look => setLook({ look })} off={busy || blocked !== null} title={blocked ?? undefined} />
						</Row>
						<Row name="Solder">
							<button className="view-card-switch" role="switch" aria-label="Solder" aria-checked={solder} disabled={busy} onClick={() => onSolder(!solder)} />
						</Row>
						{copper && (
							<Row name="Copper">
								<Pick name="Selected copper" of={COPPER} value={copper} onPick={onCopper} off={busy} />
							</Row>
						)}
					</div>
					{realistic && (
						<div className="view-card-part" role="group" aria-label="Lighting">
							<Row name="Lighting">
								<Pick name="Lighting" of={[["studio", "Studio"], ["soft", "Soft"], ["side", "Side"], ["dark", "Dark"]]} value={s.setup} onPick={setup => setLook({ setup })} off={busy} />
							</Row>
							<Slide name="Direction" k="turn" min={-180} max={180} step={5} say={v => `${v}°`} off={busy} lamps />
							<Slide name="Warmth" k="warmth" min={3000} max={8000} step={100} say={v => `${v} K`} off={busy} lamps />
							<Slide name="Brightness" k="bright" min={-2} max={2} step={0.1} say={v => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}`} off={busy} lamps />
						</div>
					)}
					{realistic && (
						<div className="view-card-part" role="group" aria-label="Realistic settings">
							<Row name="Pad finish">
								<Pick name="Pad finish" of={[[0, "HASL"], [1, "ENIG"], [2, "OSP"]]} value={s.finish} onPick={finish => setLook({ finish })} off={busy} />
							</Row>
							<Row name="Vias">
								<Pick name="Vias" of={[[0, "Tented"], [1, "Plugged"], [2, "Capped"]]} value={s.vias} onPick={vias => setLook({ vias })} off={busy} />
							</Row>
							<Row name="Weave lines">
								<Pick name="Weave lines" of={[["X", "Along X"], ["Y", "Along Y"]]} value={s.along} onPick={along => setLook({ along })} off={busy} />
							</Row>
							<Slide name="Weave depth" k="wave" max={15} step={0.5} say={v => `${v} µm`} off={busy} />
							<Slide name="Part texture" k="texture" max={100} off={busy} />
							<Slide name="Film grain" k="film" max={100} off={busy} />
						</div>
					)}
					{realistic && (
						<div className="view-card-part">
							<button className="view-card-reset" title="Lighting, pad finish, vias, weave, texture and grain" disabled={busy || atDefaults} onClick={() => setLook(LOOK_DEFAULTS)}>
								<RotateCcw size={13} />
								Restore defaults
							</button>
						</div>
					)}
				</div>
			)}
		</section>
	)
}

function Row({ name, children }: { name: string; children: ReactNode }) {
	return (
		<div className="view-card-row">
			<span className="name">{name}</span>
			{children}
		</div>
	)
}

function Pick<T extends string | number>({ name, of, value, onPick, off, title }: { name: string; of: [T, string][]; value: T; onPick(v: T): void; off: boolean; title?: string }) {
	return (
		<div className="measure-modes" role="radiogroup" aria-label={name} title={title}>
			{of.map(([v, text]) => (
				// (a press leaves the keyboard where it is: the view's keys go on working)
				<button key={v} role="radio" aria-checked={v === value} disabled={off} onMouseDown={e => e.preventDefault()} onClick={() => onPick(v)}>
					{text}
				</button>
			))}
		</div>
	)
}

function Slide({ name, k, min = 0, max, step = 1, say = v => `${v}`, off, lamps = false }: {
	name: string
	k: "turn" | "warmth" | "bright" | "wave" | "texture" | "film"
	min?: number
	max: number
	step?: number
	say?(v: number): string
	off: boolean
	lamps?: boolean // one of the lights': they are shown while it is held
}) {
	const v = useLook(s => s[k])
	const show = (held: boolean, by: number) => useLook.setState(s => ({ lamps: { held, moved: s.lamps.moved + by } }))
	const hold = () => {
		if (!lamps) return
		show(true, 1)
		const ends = ["pointerup", "pointercancel", "blur"]
		const end = () => {
			show(false, 0)
			for (const t of ends) window.removeEventListener(t, end)
		}
		for (const t of ends) window.addEventListener(t, end)
	}
	return (
		<Row name={name}>
			<div className="view-card-slide">
				<input
					type="range"
					aria-label={name}
					aria-valuetext={say(v)}
					min={min}
					max={max}
					step={step}
					value={v}
					disabled={off}
					style={{ "--at": `${((v - min) / (max - min)) * 100}%` } as CSSProperties}
					onPointerDown={hold}
					onChange={e => {
						setLook({ [k]: Number(e.target.value) })
						if (lamps) show(useLook.getState().lamps.held, 1)
					}}
				/>
				<output>{say(v)}</output>
			</div>
		</Row>
	)
}
