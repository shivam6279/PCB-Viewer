import { X } from "lucide-react"
import { useEffect, useState } from "react"
import { createPortal } from "react-dom"
import { Backdrop } from "./Backdrop"
import type { ViewTab } from "../app/store"
import { MAX_SILK_CLEARANCE, setSilkClearance, SILK_CLEARANCE, useView3dOptions } from "../3d/options"

interface Hotkey {
	keys: string
	does: string
}

// What each view answers to: keys, and the mouse where it does more than click to select. Kept beside
// the handlers' behaviour: change one, change the other.
const COMMON: Hotkey[] = [
	{ keys: "1 – 4", does: "Switch to SCH, PCB, 3D, BOM" },
	{ keys: "Ctrl+F", does: "Search parts, nets and sheets" },
]

const VIEWS: Record<ViewTab, Hotkey[]> = {
	sch: [
		{ keys: "Wheel", does: "Zoom" },
		{ keys: "Drag", does: "Pan" },
		{ keys: "N", does: "Net colours on / off" },
	],
	pcb: [
		{ keys: "Wheel", does: "Zoom" },
		{ keys: "Drag", does: "Pan" },
		{ keys: "+ / −", does: "Next / previous layer" },
		{ keys: "Ctrl+Shift+Wheel", does: "Step through the layers" },
		{ keys: "Shift+S", does: "Layer mode: all, highlight current, current only" },
		{ keys: "F", does: "Mirror: view from the bottom" },
		{ keys: "Q / E", does: "Turn the view 90° anticlockwise / clockwise" },
		{ keys: "N", does: "Net colours on / off (drawn over the layer colours)" },
		{ keys: "Hold Shift", does: "Outline the net under the cursor" },
		{ keys: "Double-click", does: "Select a track's whole net" },
		{ keys: "Right-click", does: "List what is under the cursor" },
		{ keys: "Shift+Tab", does: "Step through what is under the last click" },
		{ keys: "M", does: "Ruler on / off" },
		{ keys: "R", does: "Ruler: radius / diameter, or back to distance" },
		{ keys: "Space", does: "Ruler: next kind (distance, X, Y; radius, diameter)" },
		{ keys: "Hold Ctrl", does: "Ruler: no snapping" },
		{ keys: "Delete", does: "Remove the selected measurement" },
		{ keys: "Esc", does: "Clear the selection" },
	],
	"3d": [
		{ keys: "Drag", does: "Rotate" },
		{ keys: "Right-drag", does: "Pan" },
		{ keys: "Wheel", does: "Zoom" },
		{ keys: "Alt+1 – 6", does: "View front, back, left, right, top, bottom" },
		{ keys: "Alt+7", does: "Isometric view" },
		{ keys: "Alt+8", does: "Look straight at the surface under the cursor" },
		{ keys: "F", does: "Flip the board over at the cursor" },
		{ keys: "Q / E", does: "Roll the view 90° anticlockwise / clockwise" },
		{ keys: "Z", does: "Hide / show part bodies" },
		{ keys: "Shift+S", does: "Layer mode: all, highlight current, current only" },
		{ keys: "Ctrl+Shift+Wheel", does: "Step through the layers" },
		{ keys: "Hold Shift", does: "Light up the net of the pad under the cursor" },
		{ keys: "Double-click", does: "Select the net of a track or pin" },
		{ keys: "Shift+Double-click", does: "Add a net to those highlighted, or take it off" },
		{ keys: "M", does: "Ruler on / off" },
		{ keys: "R", does: "Ruler: radius / diameter, or back to distance" },
		{ keys: "Space", does: "Ruler: next kind (distance, X, Y; radius, diameter)" },
		{ keys: "Hold Ctrl", does: "Ruler: no snapping" },
		{ keys: "Delete", does: "Remove the selected measurement" },
		{ keys: "Esc", does: "Clear the selection" },
	],
	bom: [],
}

const NAMES: Record<ViewTab, string> = { sch: "Schematic", pcb: "PCB", "3d": "3D", bom: "BOM" }

function SilkClearance() {
	const clearance = useView3dOptions(o => o.silkClearance)
	const [text, setText] = useState(`${clearance}`)
	return (
		<label className="preferences-row">
			<span>Silkscreen clearance from bare copper</span>
			<span className="preferences-value">
				<input
					type="text"
					inputMode="decimal"
					placeholder={`${SILK_CLEARANCE}`}
					value={text}
					onChange={e => {
						setText(e.target.value)
						const mm = e.target.value.trim() ? Number(e.target.value.replace(",", ".")) : Number.NaN
						if (mm >= 0 && mm <= MAX_SILK_CLEARANCE) setSilkClearance(mm)
					}}
					onBlur={() => setText(`${useView3dOptions.getState().silkClearance}`)}
				/>
				mm
			</span>
		</label>
	)
}

// The doc bar's gear opens this: the preferences, and the hotkeys of the view shown, in a window over the page.
export function Preferences({ tab, onClose }: { tab: ViewTab; onClose(): void }) {
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose()
		window.addEventListener("keydown", onKey)
		return () => window.removeEventListener("keydown", onKey)
	}, [onClose])

	return createPortal(
		<Backdrop onClose={onClose}>
			<div className="stackup-dialog hotkeys-dialog" role="dialog" aria-label="Preferences">
				<div className="stackup-head">
					<div className="stackup-title">Preferences</div>
					<span className="grow" />
					<button className="icon" aria-label="Close" onClick={onClose}>
						<X size={16} />
					</button>
				</div>
				{tab === "3d" && (
					<>
						<div className="preferences-section">3D view</div>
						<SilkClearance />
					</>
				)}
				<div className="preferences-section ruled">{NAMES[tab]} hotkeys</div>
				<dl className="hotkeys-list">
					{[...VIEWS[tab], ...COMMON].map(h => (
						<div key={h.keys + h.does} className="hotkeys-row">
							<dt>{h.keys}</dt>
							<dd>{h.does}</dd>
						</div>
					))}
				</dl>
			</div>
		</Backdrop>,
		document.body,
	)
}
