import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import { resolve } from "path"

// The 3D view of a board open in a KiCad fork's board editor (kicad-view.html): npx vite build -c vite.kicad.config.ts
export default defineConfig({
	plugins: [react()],
	worker: { format: "es" },
	base: "./",
	publicDir: false,
	build: {
		outDir: "dist-kicad",
		emptyOutDir: true,
		rollupOptions: { input: { view: resolve(import.meta.dirname, "kicad-view.html") } },
	},
})
