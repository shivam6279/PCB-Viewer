// Messages between a KiCad board editor and the 3D view drawn over its canvas (a WebView2).
import type { Look3d, View3dOptions } from "../../3d/options"

export interface Place {
	x: number // the board point in the middle of the view, mm, KiCad's axes (y down)
	y: number
	pxPerMm: number // screen (physical) pixels
}

// An editor that does not know the realistic look yet leaves it out: it stays as chosen in the view.
export type HostOptions = Omit<View3dOptions, "look"> & Partial<Pick<View3dOptions, "look">>

export type FromHost =
	| { type: "board"; rev: number; url: string; models: Record<string, string> } // the board as it is now; models: as footprints name them -> url
	| { type: "settings"; options: HostOptions; projection: "perspective" | "orthographic" }
	| { type: "enter"; seq: number; place: Place | null; side: "top" | "bottom" | null } // shown now, at this place (null: where it was left); side: straight at it (null: turned as it was left)
	| { type: "leave"; seq: number } // the 2D view is about to take over: where are we?
	| { type: "select"; uuids: string[]; net: string | null }
	| { type: "moved"; ok: boolean } // the answer to "move": false, the part is drawn back where it was (the editor said why)

export type ToHost =
	| { type: "ready" } // the page runs
	| { type: "loaded"; rev: number; ms: number }
	| { type: "error"; message: string }
	| { type: "shown"; seq: number } // "enter" is on screen
	| { type: "place"; seq: number; place: Place | null }
	| { type: "projection"; projection: "perspective" | "orthographic" } // changed in the view
	| { type: "look"; look: Look3d } // changed in the view
	| { type: "pick"; uuids: string[]; net: string | null }
	| { type: "key"; key: string; code: string; ctrl: boolean; shift: boolean; alt: boolean }
	| { type: "move"; uuid: string; dx: number; dy: number; turn: number } // a footprint dragged / turned here: nm in KiCad's axes (y down), degrees counter-clockwise

interface WebView {
	postMessage(message: string): void
	addEventListener(type: "message", fn: (e: MessageEvent) => void): void
	removeEventListener(type: "message", fn: (e: MessageEvent) => void): void
}
const webview = (): WebView | null => (window as unknown as { chrome?: { webview?: WebView } }).chrome?.webview ?? null

export const post = (m: ToHost) => webview()?.postMessage(JSON.stringify(m))

export function listen(fn: (m: FromHost) => void): () => void {
	const on = (e: MessageEvent) => fn(e.data as FromHost)
	webview()?.addEventListener("message", on)
	return () => webview()?.removeEventListener("message", on)
}
