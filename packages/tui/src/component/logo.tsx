import { RGBA, TextAttributes } from "@opentui/core"
import { For, type JSX } from "solid-js"
import { useTerminalDimensions } from "@opentui/solid"
import { useTheme } from "../context/theme"
import { tint } from "../theme/color"
import { go, logo } from "../logo"

// Axurion's A and rising stroke, quantized from the brand SVG to terminal cells.
// Keep the upstream home logo's 4×3, 19×7 and 39×4 footprints.
const axurion = {
  compact: [" ▄  ", "▟█▟▀", "▀▘▝▘"],
  stacked: [
    "       ▗▙",
    "      ▗██▙",
    "     ▗██▜█▙   ▄▄▞▘",
    "    ▗██▘  ▄▟█▀▀",
    "   ▟▀  ▄██▛  ▄",
    "   ▄█▛▀▘   ▀█▙",
    " ▗▀▘          ▘",
  ].map((line) => line.padEnd(19)),
  wide: ["    ▟▙", "  ▗▟▛▜▙  ▗▄▞", " ▗█▛ ▄▄▛▀▘", "▄▛▀▀▀▘  ▀▙"].map((line) => `             ${line}`.padEnd(39)),
}

export function Logo(props: { axurion?: boolean }) {
  const theme = useTheme()
  const dimensions = useTerminalDimensions()

  const renderLine = (line: string, fg: RGBA, bold: boolean): JSX.Element[] => {
    const shadow = tint(theme.background.base, fg, 0.25)
    const attrs = bold ? TextAttributes.BOLD : undefined
    return Array.from(line).map((char) => {
      if (char === "_") {
        return (
          <text fg={fg} bg={shadow} attributes={attrs} selectable={false}>
            {" "}
          </text>
        )
      }
      if (char === "^") {
        return (
          <text fg={fg} bg={shadow} attributes={attrs} selectable={false}>
            ▀
          </text>
        )
      }
      if (char === "~") {
        return (
          <text fg={shadow} attributes={attrs} selectable={false}>
            ▀
          </text>
        )
      }
      if (char === ",") {
        return (
          <text fg={shadow} attributes={attrs} selectable={false}>
            ▄
          </text>
        )
      }
      return (
        <text fg={fg} attributes={attrs} selectable={false}>
          {char}
        </text>
      )
    })
  }

  return (
    <box>
      {dimensions().height < 12 ? null : props.axurion ? (
        <For
          each={dimensions().width < 22 ? axurion.compact : dimensions().width < 44 ? axurion.stacked : axurion.wide}
        >
          {(line) => <box flexDirection="row">{renderLine(line, theme.text.base, true)}</box>}
        </For>
      ) : dimensions().width < 22 ? (
        <For each={go.right.slice(1)}>
          {(line) => <box flexDirection="row">{renderLine(line, theme.text.base, true)}</box>}
        </For>
      ) : dimensions().width < 44 ? (
        <>
          <For each={logo.left.slice(1)}>
            {(line) => <box flexDirection="row">{renderLine(line, theme.text.muted, false)}</box>}
          </For>
          <For each={logo.right}>
            {(line) => <box flexDirection="row">{renderLine(line, theme.text.base, true)}</box>}
          </For>
        </>
      ) : (
        <For each={logo.left}>
          {(line, index) => (
            <box flexDirection="row" gap={1}>
              <box flexDirection="row">{renderLine(line, theme.text.muted, false)}</box>
              <box flexDirection="row">{renderLine(logo.right[index()], theme.text.base, true)}</box>
            </box>
          )}
        </For>
      )}
    </box>
  )
}
