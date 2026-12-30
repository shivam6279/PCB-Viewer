// A canvas as a PNG file that says how many dots an inch it has (a pHYs chunk after the header), handed to the browser as a download
const table = Uint32Array.from({ length: 256 }, (_, n) => {
	for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1
	return n >>> 0
})
const crc = (b: Uint8Array) => {
	let c = 0xffffffff
	for (const x of b) c = table[(c ^ x) & 255]! ^ (c >>> 8)
	return (c ^ 0xffffffff) >>> 0
}
export async function save(canvas: HTMLCanvasElement, name: string, dpi: number) {
	const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, "image/png"))
	if (!blob) throw new Error("no picture")
	const chunk = new Uint8Array(21),
		v = new DataView(chunk.buffer),
		perMetre = Math.round(dpi / 0.0254)
	v.setUint32(0, 9)
	chunk.set([112, 72, 89, 115], 4)
	v.setUint32(8, perMetre)
	v.setUint32(12, perMetre)
	chunk[16] = 1
	v.setUint32(17, crc(chunk.subarray(4, 17)))
	const a = document.createElement("a")
	a.href = URL.createObjectURL(new Blob([blob.slice(0, 33), chunk, blob.slice(33)], { type: "image/png" }))
	a.download = name
	a.click()
	setTimeout(() => URL.revokeObjectURL(a.href), 60000)
}
