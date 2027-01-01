import { DEFAULT_STEP_OPTIONS, readStepOptions, type StepExportOptions } from "../core/3d/step-export/options"

// The export panel's settings, remembered in this browser (the last ones exported with).
export const STEP_OPTIONS_KEY = "view3d.stepExport"

export function storedStepOptions(): StepExportOptions {
	try {
		return readStepOptions(localStorage.getItem(STEP_OPTIONS_KEY))
	} catch {
		return { ...DEFAULT_STEP_OPTIONS } // storage blocked
	}
}
