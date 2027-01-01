// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { ProjectTree } from "./ProjectTree"
import type { ProjectSummary } from "../core/model/load-project"

afterEach(cleanup)

const project: ProjectSummary = {
	name: "Board",
	prjPath: "Board.PrjPcb",
	parameters: {},
	channelDesignatorFormat: "",
	variants: [],
	documents: [
		{ path: "Top.SchDoc", name: "Top.SchDoc", kind: "sch", exists: true, error: null },
		{ path: "ESC.SchDoc", name: "ESC.SchDoc", kind: "sch", exists: true, error: "corrupt sheet" },
		{ path: "Board.PcbDoc", name: "Board.PcbDoc", kind: "pcb", exists: true, error: null },
		{ path: "Board.PCBDwf", name: "Board.PCBDwf", kind: "other", exists: true, error: null },
		{ path: "Gone.PcbDoc", name: "Gone.PcbDoc", kind: "pcb", exists: false, error: null },
	],
	hierarchy: [
		{
			id: "Top.SchDoc", label: "Top.SchDoc", docPath: "Top.SchDoc", fileName: "Top.SchDoc", designator: null, displayDesignator: "Top", channel: null, cyclic: false,
			children: [{ id: "Top.SchDoc/U_ESC1", label: "ESC.SchDoc (U_ESC1)", docPath: "ESC.SchDoc", fileName: "ESC.SchDoc", designator: "U_ESC1", displayDesignator: "U_ESC1", channel: 1, cyclic: false, children: [] }],
		},
	],
}

function renderTree(onSelectSheet = vi.fn(), onSelectPcb = vi.fn()) {
	render(<ProjectTree project={project} activeSheetId="Top.SchDoc" activePcbPath={null} onSelectSheet={onSelectSheet} onSelectPcb={onSelectPcb} />)
	return { onSelectSheet, onSelectPcb }
}

test("shows the hierarchy, PCB and other docs under Source Documents", () => {
	renderTree()
	for (const t of ["Design", "Source Documents", "Top.SchDoc", "ESC.SchDoc (U_ESC1)", "Board.PcbDoc", "Board.PCBDwf"]) expect(screen.getByText(t)).toBeTruthy()
})

test("clicking nodes selects sheets and boards", () => {
	const { onSelectSheet, onSelectPcb } = renderTree()
	fireEvent.click(screen.getByText("ESC.SchDoc (U_ESC1)"))
	expect(onSelectSheet).toHaveBeenCalledWith("Top.SchDoc/U_ESC1")
	fireEvent.click(screen.getByText("Board.PcbDoc"))
	expect(onSelectPcb).toHaveBeenCalledWith("Board.PcbDoc")
})

test("errors and missing files carry a warning with the reason", () => {
	renderTree()
	expect(screen.getByTitle("corrupt sheet")).toBeTruthy()
	expect(screen.getByTitle("File not found")).toBeTruthy()
})

test("unsupported documents are greyed and not clickable", () => {
	const { onSelectSheet, onSelectPcb } = renderTree()
	const dwf = screen.getByText("Board.PCBDwf")
	expect(dwf.closest("[aria-disabled='true']")).toBeTruthy()
	fireEvent.click(dwf)
	expect(onSelectSheet).not.toHaveBeenCalled()
	expect(onSelectPcb).not.toHaveBeenCalled()
})

test("collapsing a node hides its children", () => {
	renderTree()
	fireEvent.click(screen.getByLabelText("Collapse Top.SchDoc"))
	expect(screen.queryByText("ESC.SchDoc (U_ESC1)")).toBeNull()
})

test("a sheet placed several times is one row; its channels open below it, each with its sub-sheets", () => {
	const ch = (n: number) => ({
		id: `Top.SchDoc/U_ESC${n}`, label: `ESC.SchDoc (U_ESC${n})`, docPath: "ESC.SchDoc", fileName: "ESC.SchDoc", designator: `U_ESC${n}`, displayDesignator: `U_ESC${n}`, channel: n, cyclic: false,
		children: [{ id: `Top.SchDoc/U_ESC${n}/U_MCU`, label: `MCU.SchDoc (U_MCU${n})`, docPath: "MCU.SchDoc", fileName: "MCU.SchDoc", designator: "U_MCU", displayDesignator: `U_MCU${n}`, channel: null, cyclic: false, children: [] }],
	})
	const multi = { ...project, hierarchy: [{ ...project.hierarchy[0]!, children: [ch(1), ch(2), ch(3)] }] }
	const onSelectSheet = vi.fn()
	render(<ProjectTree project={multi} activeSheetId="Top.SchDoc" activePcbPath={null} onSelectSheet={onSelectSheet} onSelectPcb={vi.fn()} />)
	expect(screen.getByText("ESC.SchDoc")).toBeTruthy()
	expect(screen.getByText("×3")).toBeTruthy()
	expect(screen.queryByText("U_ESC2")).toBeNull() // closed until opened
	fireEvent.click(screen.getByLabelText("Expand ESC.SchDoc"))
	for (const n of [1, 2, 3]) expect(screen.getByText(`CH ${n}`)).toBeTruthy()
	expect(screen.getByText("MCU.SchDoc (U_MCU2)")).toBeTruthy()
	fireEvent.click(screen.getByText("U_ESC2"))
	expect(onSelectSheet).toHaveBeenCalledWith("Top.SchDoc/U_ESC2")
})

test("the Variants folder lists [No Variations] and each variant, the shown one ticked", () => {
	const onSelectVariant = vi.fn()
	const withVariants = { ...project, variants: [{ name: "Main", notFitted: [] }, { name: "Lite", notFitted: [] }] }
	render(<ProjectTree project={withVariants} activeSheetId={null} activePcbPath={null} onSelectSheet={vi.fn()} onSelectPcb={vi.fn()} activeVariant="Main" onSelectVariant={onSelectVariant} />)
	expect(screen.getByText("Variants")).toBeTruthy()
	expect(screen.getByText("Main").closest(".tree-row")!.classList.contains("checked")).toBe(true)
	expect(screen.getByText("[No Variations]").closest(".tree-row")!.classList.contains("checked")).toBe(false)
	fireEvent.click(screen.getByText("[No Variations]"))
	expect(onSelectVariant).toHaveBeenCalledWith(null)
	fireEvent.click(screen.getByText("Lite"))
	expect(onSelectVariant).toHaveBeenCalledWith("Lite")
})

test("no Variants folder when the project has none", () => {
	renderTree()
	expect(screen.queryByText("Variants")).toBeNull()
})
