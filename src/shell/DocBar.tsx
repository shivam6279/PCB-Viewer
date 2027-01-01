import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { fitBar, type BarFit, type BarItem } from "./docbar-fit"
import { Preferences } from "./Hotkeys"
import { SheetPicker } from "./SheetPicker"
import { SnapshotTool } from "./SnapshotTool"
import { flattenHierarchy } from "../core/model/hierarchy"
import { stripExt } from "../core/source/paths"
import type { ProjectSummary } from "../core/model/load-project"
import { Download, Ellipsis, Layers, Layers3, Palette, Ruler, Settings } from "lucide-react"
import { useAppStore, type ViewTab } from "../app/store"
import { useLook } from "../3d/look"

export interface DocBarProps {
	project: ProjectSummary
	tab: ViewTab
	activeSheetId: string | null
	onTab(tab: ViewTab): void
	onSelectSheet(id: string): void
	compare?: { deltas: ReactNode; view: ReactNode } // while comparing two commits: the differences, and which commit shows
	pdf?: { busy: string | null; onExport: (() => void) | undefined } // Export PDF on the SCH tab; no onExport until the project is compiled
}

const TABS: { id: ViewTab; label: string }[] = [
	{ id: "sch", label: "SCH" },
	{ id: "pcb", label: "PCB" },
	{ id: "3d", label: "3D" },
	{ id: "bom", label: "BOM" },
]

// Whether a tab has anything to show: the schematic needs sheets, the board views a board, the BOM
// either.
export function tabEnabled(project: ProjectSummary, tab: ViewTab): boolean {
	const sheets = flattenHierarchy(project.hierarchy).length > 0
	const pcb = project.documents.some(d => d.kind === "pcb" && d.exists)
	return tab === "sch" ? sheets : tab === "bom" ? sheets || pcb : pcb
}

// The tabs in hotkey order: 1 SCH, 2 PCB, 3 3D, 4 BOM.
export const TAB_ORDER: ViewTab[] = ["sch", "pcb", "3d", "bom"]

interface Tool {
	key: string
	side: BarItem["side"]
	min?: number
	node: ReactNode
}

// The tabs in the middle always show whole. What there is no room for beside them goes, one item at a
// time (`foldOrder`), into the More menu at the right end.
export function DocBar({ project, tab, activeSheetId, onTab, onSelectSheet, compare, pdf }: DocBarProps) {
	const sheets = flattenHierarchy(project.hierarchy)
	const hasPcb = project.documents.some(d => d.kind === "pcb" && d.exists)
	const pcbPanelOpen = useAppStore(s => s.pcbPanelOpen)
	const stackupOpen = useAppStore(s => s.pcbStackupOpen)
	const view3dPanelOpen = useAppStore(s => s.view3dPanelOpen)
	const stepExporting = useAppStore(s => s.stepExporting)
	const stepPanelOpen = useAppStore(s => s.stepDraft !== null)
	const measuring = useAppStore(s => s.measuring)
	const netColors = useAppStore(s => s.netColors)
	const looking = useLook(s => s.looking) && tab === "3d" // (the Realistic look: nothing to measure on)
	const [preferences, setPreferences] = useState(false)
	const closePreferences = useCallback(() => setPreferences(false), [])
	const enabled = (t: ViewTab) => tabEnabled(project, t)
	const sch = tab === "sch" && sheets.length > 0
	const pcb = tab === "pcb" && hasPcb
	const view3d = tab === "3d" && hasPcb

	// In the order they stand on the bar.
	const tools: Tool[] = []
	if (sch) {
		tools.push({ key: "sheet", side: "left", min: 120, node: <SheetPicker sheets={sheets.map(n => ({ id: n.id, label: `${stripExt(n.fileName)} (${n.displayDesignator})` }))} active={activeSheetId} onPick={onSelectSheet} /> })
		if (pdf) {
			tools.push({
				key: "export",
				side: "left",
				node: (
					<button className="docbar-tool" disabled={!pdf.onExport} onClick={() => pdf.onExport?.()}>
						<Download size={16} />
						{pdf.busy ?? "Export PDF"}
					</button>
				),
			})
		}
	}
	if (pcb) {
		tools.push({
			key: "layers",
			side: "left",
			node: (
				<button className={`docbar-tool${pcbPanelOpen ? " on" : ""}`} onClick={() => useAppStore.getState().setPcbPanelOpen(!pcbPanelOpen)}>
					<Layers size={16} />
					Layers/Objects
				</button>
			),
		})
		tools.push({
			key: "stackup",
			side: "left",
			node: (
				<button className={`docbar-tool${stackupOpen ? " on" : ""}`} onClick={() => useAppStore.getState().setPcbStackupOpen(!stackupOpen)}>
					<Layers3 size={16} />
					Stackup
				</button>
			),
		})
	}
	if (view3d) {
		tools.push({
			key: "layers",
			side: "left",
			node: (
				<button className={`docbar-tool${view3dPanelOpen ? " on" : ""}`} onClick={() => useAppStore.getState().setView3dPanelOpen(!view3dPanelOpen)}>
					<Layers size={16} />
					Objects
				</button>
			),
		})
		tools.push({
			key: "export",
			side: "left",
			node: (
				<button className={`docbar-tool${stepPanelOpen ? " on" : ""}`} disabled={stepExporting} aria-pressed={stepPanelOpen} onClick={() => useAppStore.getState().setStepPanelOpen(!stepPanelOpen)}>
					<Download size={16} />
					{stepExporting ? "Exporting…" : "Export STEP"}
				</button>
			),
		})
		tools.push({ key: "snapshot", side: "left", node: <SnapshotTool /> })
	}
	if (compare?.deltas) tools.push({ key: "deltas", side: "right", node: compare.deltas })
	if (compare) tools.push({ key: "compare", side: "right", node: compare.view })
	if (sch || pcb) {
		tools.push({
			key: "colours",
			side: "right",
			node: (
				<button className={`docbar-tool${netColors[tab as "sch" | "pcb"] ? " on" : ""}`} aria-label="Net colours" aria-pressed={netColors[tab as "sch" | "pcb"]} aria-keyshortcuts="N" onClick={() => useAppStore.getState().toggleNetColors(tab as "sch" | "pcb")}>
					<Palette size={16} />
					<span className="menu-only">Net colours</span>
				</button>
			),
		})
	}
	if (pcb || view3d) {
		tools.push({
			key: "ruler",
			side: "right",
			node: (
				<button className={`docbar-tool${measuring ? " on" : ""}`} aria-label="Ruler" aria-pressed={measuring} aria-keyshortcuts="M" disabled={looking} title={looking ? "Not in the Realistic look" : undefined} onClick={() => useAppStore.getState().setMeasuring(!measuring)}>
					<Ruler size={16} />
					<span className="menu-only">Ruler</span>
				</button>
			),
		})
	}
	tools.push({
		key: "preferences",
		side: "right",
		node: (
			<button className={`docbar-tool${preferences ? " on" : ""}`} aria-label="Preferences" aria-expanded={preferences} onClick={() => setPreferences(!preferences)}>
				<Settings size={16} />
				<span className="menu-only">Preferences</span>
			</button>
		),
	})

	const { bar, fit } = useBarFit(tools)
	const onBar = (side: Tool["side"]) =>
		tools
			.filter(t => t.side === side && !fit.folded.includes(t.key))
			.map(t => (
				<div key={t.key} className="docbar-item" data-item={t.key}>
					{t.node}
				</div>
			))
	const folded = tools.filter(t => fit.folded.includes(t.key))

	return (
		<div className={`docbar${fit.tight ? " tight" : ""}`} ref={bar}>
			<div className="docbar-left" style={{ minWidth: fit.left }}>
				{onBar("left")}
			</div>
			<div className="tabs" role="tablist">
				{TABS.map(t => (
					<button key={t.id} role="tab" className="tab" aria-selected={tab === t.id} aria-keyshortcuts={String(TAB_ORDER.indexOf(t.id) + 1)} disabled={!enabled(t.id)} onClick={() => onTab(t.id)}>
						{t.label}
					</button>
				))}
			</div>
			<div className="docbar-right">
				{onBar("right")}
				{folded.length > 0 && <MoreMenu tools={folded} />}
			</div>
			{preferences && <Preferences tab={tab} onClose={closePreferences} />}
		</div>
	)
}

// First to go first. The sheet picker and the panel of layers are what a view is worked with: last.
const foldOrder = ["export", "snapshot", "stackup", "deltas", "compare", "preferences", "colours", "ruler", "layers", "sheet"]

// Measured before each paint and whenever the bar or something on it changes size. An item in the menu
// keeps the width it last had on the bar.
function useBarFit(tools: Tool[]) {
	const bar = useRef<HTMLDivElement>(null)
	const widths = useRef(new Map<string, number>())
	const roomy = useRef({ tabs: 0, padding: 0 }) // as they are when not tight: judged by the tight sizes, the bar would flip back and forth
	const [fit, setFit] = useState<BarFit>({ folded: [], left: 0, tight: false })

	const measure = () => {
		const el = bar.current
		if (!el?.clientWidth) return // not laid out
		for (const item of el.querySelectorAll<HTMLElement>(".docbar-item")) {
			const label = item.querySelector<HTMLElement>(".sheet-picker-label")
			widths.current.set(item.dataset.item!, Math.ceil(item.getBoundingClientRect().width) + (label ? label.scrollWidth - label.clientWidth : 0))
		}
		if (!el.classList.contains("tight")) {
			const style = getComputedStyle(el)
			roomy.current = { tabs: Math.ceil(el.querySelector(".tabs")!.getBoundingClientRect().width), padding: (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0) }
		}
		// (one not named in the order goes first)
		const order = [...tools.map(t => t.key).filter(k => !foldOrder.includes(k)), ...foldOrder]
		const items = order.flatMap(key => {
			const t = tools.find(t => t.key === key)
			return t ? [{ key, side: t.side, min: t.min, width: widths.current.get(key) ?? 0 }] : []
		})
		const next = fitBar(el.clientWidth - roomy.current.padding, roomy.current.tabs, items)
		setFit(now => (now.tight === next.tight && now.left === next.left && now.folded.join() === next.folded.join() ? now : next))
	}
	const latest = useRef(measure)
	latest.current = measure

	useLayoutEffect(() => latest.current())
	const shown = tools.map(t => t.key).filter(k => !fit.folded.includes(k)).join()
	useLayoutEffect(() => {
		if (typeof ResizeObserver === "undefined" || !bar.current) return
		const observer = new ResizeObserver(() => latest.current())
		for (const el of [bar.current, ...bar.current.querySelectorAll(".docbar-item, .tabs")]) observer.observe(el)
		return () => observer.disconnect()
	}, [shown])

	return { bar, fit }
}

function MoreMenu({ tools }: { tools: Tool[] }) {
	const [open, setOpen] = useState(false)
	const root = useRef<HTMLDivElement>(null)
	useEffect(() => {
		if (!open) return
		// The list of changes opens from here, on the page body: a press in it is not a press elsewhere.
		const onDown = (e: PointerEvent) => {
			const target = e.target as Element | null
			if (!root.current?.contains(target) && !target?.closest?.(".sch-popup")) setOpen(false)
		}
		// Esc closes the menu and nothing else (the view's Esc would clear the selection).
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return
			e.stopImmediatePropagation()
			setOpen(false)
		}
		window.addEventListener("pointerdown", onDown, true)
		window.addEventListener("keydown", onKey, true)
		return () => {
			window.removeEventListener("pointerdown", onDown, true)
			window.removeEventListener("keydown", onKey, true)
		}
	}, [open])

	return (
		<div className="docbar-more" ref={root}>
			<button className={`docbar-tool${open ? " on" : ""}`} aria-label="More" aria-expanded={open} onClick={() => setOpen(!open)}>
				<Ellipsis size={16} />
			</button>
			{open && (
				<div
					className="docbar-menu"
					role="group"
					aria-label="More tools"
					// A tool or a sheet picked is done with the menu; a tool with a list of its own and the comparison's
					// switches keep it open.
					onClick={e => (e.target as Element).closest(".docbar-tool:not([aria-haspopup]), .sheet-picker-row") && setOpen(false)}
				>
					{tools.map(t => (
						<div key={t.key} className="docbar-menu-item" data-item={t.key}>
							{t.node}
						</div>
					))}
				</div>
			)}
		</div>
	)
}
