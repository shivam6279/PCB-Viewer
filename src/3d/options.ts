import { create } from "zustand"

// Settings of the 3D view (the doc bar's gear).
export interface View3dOptions {
	silkClearance: number // mm the silkscreen keeps from copper the solder mask leaves bare
}

export const SILK_CLEARANCE = 0.15
export const MAX_SILK_CLEARANCE = 2
const SILK_KEY = "view3d.silkClearance"

function storedSilkClearance(): number {
	try {
		const v = Number.parseFloat(localStorage.getItem(SILK_KEY) ?? "")
		return v >= 0 && v <= MAX_SILK_CLEARANCE ? v : SILK_CLEARANCE
	} catch {
		return SILK_CLEARANCE // (no storage, or a worker)
	}
}

// Changed in the preferences (the doc bar's gear): remembered in this browser.
export function setSilkClearance(mm: number) {
	const silkClearance = Math.min(MAX_SILK_CLEARANCE, Math.max(0, mm))
	try {
		localStorage.setItem(SILK_KEY, `${silkClearance}`)
	} catch {
		// storage blocked: the choice lasts this visit only
	}
	useView3dOptions.setState({ silkClearance })
}

export const useView3dOptions = create<View3dOptions>(() => ({
	silkClearance: storedSilkClearance(),
}))
