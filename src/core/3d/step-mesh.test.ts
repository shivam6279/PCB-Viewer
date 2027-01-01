import { afterEach, describe, expect, it, vi } from "vitest"
import { fnv, hash } from "./step-mesh"

describe("step-mesh hash", () => {
	afterEach(() => vi.unstubAllGlobals())

	it("works without crypto.subtle (a page over plain http from another machine)", async () => {
		vi.stubGlobal("crypto", {})
		const a = new TextEncoder().encode("ISO-10303-21; part A")
		const b = new TextEncoder().encode("ISO-10303-21; part B")
		const ka = await hash(a)
		expect(ka).toBe(fnv(a))
		expect(ka).not.toBe(await hash(b))
		expect(await hash(a)).toBe(ka)
	})

	it("uses SHA-1 where there is crypto.subtle", async () => {
		expect(await hash(new TextEncoder().encode("abc"))).toBe("a9993e364706816aba3e25717850c26c9cd0d89d")
	})
})
