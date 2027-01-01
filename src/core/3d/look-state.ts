import { createStore } from "zustand/vanilla"

// The Realistic look's settings and how its picture is getting on. A page may keep more in the same store.
export type SetupName = "studio" | "soft" | "side" | "dark"

export interface LookSettings {
	setup: SetupName // the lights
	turn: number // degrees they are turned about the board
	warmth: number // kelvin
	bright: number // stops
	finish: number // of bare pads: 0 HASL, 1 ENIG, 2 OSP
	vias: number // 0 tented, 1 plugged, 2 capped
	along: "X" | "Y" // which way the glass cloth's lines run
	wave: number // µm the cloth shows through the mask
	texture: number // % on the parts
	film: number // % of film grain
}

export const LOOK_DEFAULTS: LookSettings = { setup: "studio", turn: 0, warmth: 5500, bright: 0, finish: 1, vias: 0, along: "Y", wave: 1.5, texture: 35, film: 15 }

export interface LookState extends LookSettings {
	state: "off" | "preparing" | "updating" | "refining" | "finished" | "failed" // of the realistic picture
	refined: number // 0..100, while refining
	looking: boolean // the realistic picture is on screen: nothing on the board is picked, lit up or measured
	lamps: { held: boolean; moved: number } // a slider of the lights held; how often one was moved
	taking: number | null // a snapshot being taken: how far it is, 0..1
	said: string // how the last one ended, for a few seconds
	camera: { snapshot(width: number): void; cancel(): void; aspect(): number } | null // the view that can take one
}

export const lookStore = createStore<LookState>(() => ({ ...LOOK_DEFAULTS, state: "off", refined: 0, looking: false, lamps: { held: false, moved: 0 }, taking: null, said: "", camera: null }))
