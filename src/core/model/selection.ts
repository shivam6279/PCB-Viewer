// One thing is selected at a time. A net stays selected across sheets.
// PCB-only selections: one board object (pad, track, via…), a net or component the schematic does not have.
export type Selection =
	| { kind: "net"; netId: number }
	| { kind: "bundle"; bundleId: number } // a bus or signal harness
	| { kind: "component"; id: string }
	| { kind: "pcbObject"; id: number }
	| { kind: "pcbNet"; name: string }
	| { kind: "pcbComponent"; index: number }
	| { kind: "measure"; id: number } // a ruler measurement (PCB or 3D view)
