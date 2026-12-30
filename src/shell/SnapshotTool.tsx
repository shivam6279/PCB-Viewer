import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Camera, X } from "lucide-react"
import { useLook } from "../3d/look"

const SIZES = [[3840, "4K"], [5760, "6K"], [7680, "8K"]] as const

// The 3D view as a picture file, from its Realistic look: the sizes to choose from; while one is taken, how far it
// is, and a click stops it.
export function SnapshotTool() {
	const { look, state, taking, said, camera } = useLook()
	const [open, setOpen] = useState<{ x: number; y: number } | null>(null)
	const button = useRef<HTMLButtonElement>(null)
	const menu = useRef<HTMLDivElement>(null)
	const busy = taking !== null
	const ready = camera !== null && (state === "refining" || state === "finished")

	useEffect(() => {
		if (!open) return
		menu.current?.querySelector("button")?.focus()
		const away = (e: Event) => {
			if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(null)
		}
		const key = (e: KeyboardEvent) => {
			const rows = [...(menu.current?.querySelectorAll("button") ?? [])], i = rows.indexOf(document.activeElement as HTMLButtonElement)
			if (e.key === "Escape") {
				setOpen(null)
				button.current?.focus()
			} else if (e.key === "ArrowDown" || e.key === "ArrowUp") rows[(i + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length]?.focus()
			else return
			e.preventDefault()
			e.stopPropagation()
		}
		window.addEventListener("pointerdown", away, true)
		window.addEventListener("keydown", key, true)
		return () => {
			window.removeEventListener("pointerdown", away, true)
			window.removeEventListener("keydown", key, true)
		}
	}, [open])

	const press = () => {
		if (busy) return camera?.cancel()
		const r = button.current!.getBoundingClientRect()
		setOpen(open ? null : { x: r.left, y: r.bottom + 2 })
	}
	const title = busy ? "Click to cancel" : look === "realistic" ? undefined : "Snapshots need the Realistic look"
	return (
		<>
			<button ref={button} className={`docbar-tool shot-tool${open ? " on" : ""}`} aria-haspopup={busy ? undefined : "menu"} aria-expanded={open !== null} disabled={!busy && !ready} title={title} onClick={press}>
				{busy ? <X size={16} /> : <Camera size={16} />}
				{busy ? `Snapshot ${Math.round(taking * 100)}%` : said || "Snapshot"}
			</button>
			{open &&
				camera &&
				createPortal(
					<div ref={menu} className="sch-popup pick-menu shot-menu" role="menu" aria-label="Snapshot size" style={{ left: open.x, top: open.y }}>
						{SIZES.map(([width, name]) => (
							<button
								key={width}
								role="menuitem"
								className="pick-menu-row"
								onClick={() => {
									setOpen(null)
									camera.snapshot(width)
								}}
							>
								<span className="pick-menu-kind">{name}</span>
								<span className="pick-menu-detail">
									{width} × {Math.round(width * camera.aspect())}
								</span>
							</button>
						))}
					</div>,
					document.body,
				)}
		</>
	)
}
