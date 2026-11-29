import { expect, test } from "bun:test"
import { createAppFixture } from "./fixture/app"

test("home adapts the Axurion mark without hiding the prompt", async () => {
  await using setup = await createAppFixture({ width: 104, height: 40 })
  await setup.ready
  await setup.waitForFrame((frame) => frame.includes("⢀⣼⡄"))
  setup.mockInput.typeText("axurion")
  await setup.waitForFrame((frame) => frame.includes("axurion"))

  for (const [width, height, marker] of [
    [38, 25, "⢀⣶⡀"],
    [26, 20, "⢀⣼⡄"],
    [21, 18, "⣼⣆"],
    [104, 12, ""],
  ] as const) {
    setup.resize(width, height)
    await setup.waitForFrame(
      (frame) => frame.includes("axurion".slice(0, width - 4)) && (marker ? frame.includes(marker) : !/[\u2800-\u28ff]/u.test(frame)),
    )
    expect(setup.captureCharFrame()).toContain("axurion".slice(0, width - 4))
  }
})
