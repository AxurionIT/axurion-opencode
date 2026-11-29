import { RGBA, TextAttributes } from "@opentui/core"
import { For, type JSX } from "solid-js"
import { useTerminalDimensions } from "@opentui/solid"
import { useTheme } from "../context/theme"
import { tint } from "../theme/color"
import { go, logo } from "../logo"

// Braille art generated from the Axurion SVG. Change 44 to 36 to prefer the smaller mark.
const axurionPreferredWidth: number = 44
const axurion = [
  {
    width: 44,
    lines: [
      "                ⢀⣼⡄",
      "               ⢀⣾⣿⣿⣄",
      "              ⢠⣾⣿⣿⣿⣿⣆",
      "             ⢠⣿⣿⣿⣿⣿⣿⣿⣦",
      "            ⣠⣿⣿⣿⣿⣿⣿⣿⣿⣿⣧                ⢀⣠⠴⠊",
      "           ⣰⣿⣿⣿⣿⣿⡿⣿⣿⣿⣿⣿⣧⡀         ⢀⣀⣤⣶⡿⠛⠁",
      "          ⣴⣿⣿⣿⣿⣿⡟ ⠹⣿⣿⣿⣿⣿⡷    ⣀⣠⣤⣶⣾⣿⡿⠟⠁",
      "         ⣼⣿⣿⣿⣿⣿⠏   ⠙⠟⠋⠉⢀⣀⣤⣴⣾⣿⣿⣿⣿⡿⠛⠁",
      "       ⢀⣾⣿⣿⣿⣿⣿⠏   ⢀⣠⣤⣶⣿⣿⣿⣿⣿⣿⣿⠟⠋⠁",
      "      ⢀⣾⣿⣿⣿⠿⠛⠁⣀⣤⣶⣾⣿⣿⣿⣿⣿⣿⣿⠿⠛⢉⡀",
      "     ⢠⣾⡿⠟⠋⢀⣠⣶⣿⣿⣿⣿⣿⣿⣿⣿⠿⠛⠉⣠⣴⣾⣿⣿⡄",
      "    ⢠⠟⠋⢀⣠⣶⣿⣿⣿⣿⣿⣿⡿⠟⠛⠉   ⠻⣿⣿⣿⣿⣿⣿⣄",
      "     ⣀⣴⣿⣿⣿⣿⣿⡿⠟⠋⠁        ⠙⠿⣿⣿⣿⣿⣿⣆",
      "   ⣠⣾⣿⣿⣿⠿⠛⠋⠁               ⠉⠙⠻⢿⣿⣆",
      " ⢀⣴⣿⠿⠛⠉                        ⠈⠉⠃",
      "⠠⠟⠋",
    ].map((line) => line.padEnd(44)),
  },
  {
    width: 36,
    lines: [
      "             ⢀⣶⡀",
      "            ⢠⣿⣿⣿⡄",
      "           ⣠⣿⣿⣿⣿⣿⡄",
      "          ⣰⣿⣿⣿⣿⣿⣿⣿⣆             ⢀⣠⠔",
      "         ⣴⣿⣿⣿⣿⢿⣿⣿⣿⣿⣆        ⣀⣤⣴⠾⠋",
      "        ⣼⣿⣿⣿⣿⠏ ⠻⣿⣿⡿⠿⠂ ⣀⣠⣤⣶⣾⣿⠿⠋⠁",
      "      ⢀⣾⣿⣿⣿⣿⠃   ⢉⣀⣤⣴⣶⣿⣿⣿⣿⠟⠋⠁",
      "     ⢀⣾⣿⣿⡿⠟⠃⣀⣤⣴⣾⣿⣿⣿⣿⣿⠿⠛⠉",
      "    ⢠⣿⠿⠛⢁⣠⣶⣿⣿⣿⣿⣿⣿⠿⠛⢉⣠⣶⣿⣷⡀",
      "   ⠠⠛⢁⣠⣾⣿⣿⣿⣿⡿⠟⠛⠉   ⢻⣿⣿⣿⣿⣷⡀",
      "   ⢀⣴⣿⣿⣿⡿⠟⠋⠁        ⠉⠛⠿⣿⣿⣷⡄",
      " ⢀⣴⣿⡿⠟⠋⠁                ⠈⠙⠻⠄",
      "⠠⠟⠋⠁",
    ].map((line) => line.padEnd(36)),
  },
  {
    width: 24,
    lines: [
      "        ⢀⣼⡄",
      "       ⢀⣾⣿⣿⡄",
      "      ⢀⣾⣿⣿⣿⣿⣄        ⣀⠤",
      "     ⢠⣿⣿⣿⠋⢿⣿⣿⡆  ⣀⣤⣴⡾⠛⠁",
      "    ⢠⣿⣿⣿⠃ ⢈⣉⣤⣶⣾⣿⠿⠛⠁",
      "   ⣠⣿⠿⢋⣡⣴⣾⣿⣿⡿⠟⣋⣄",
      "  ⠰⢋⣠⣾⣿⣿⡿⠟⠋⠁⠐⣿⣿⣿⣆",
      " ⢀⣴⣿⠿⠛⠉      ⠈⠉⠛⠿⣧",
      "⠠⠟⠋",
    ].map((line) => line.padEnd(24)),
  },
  { width: 12, lines: ["    ⣼⣆", "  ⢀⣾⡟⠿⠆⣀⣠⠤⠒", " ⠠⢟⣫⣴⠾⢛⣭⡀", "⠠⠞⠋⠉  ⠈⠉⠓"].map((line) => line.padEnd(12)) },
]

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
      {props.axurion ? (
        <For
          each={
            axurion.find(
              (mark) =>
                mark.width <= axurionPreferredWidth &&
                mark.width <= dimensions().width - (dimensions().width < 44 ? 2 : 4) &&
                mark.lines.length + 10 <= dimensions().height,
            )?.lines ?? []
          }
        >
          {(line) => (
            <box flexDirection="row">{renderLine(line, tint(theme.background.base, theme.text.base, 0.2), false)}</box>
          )}
        </For>
      ) : dimensions().height < 12 ? null : dimensions().width < 22 ? (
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
