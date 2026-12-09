import * as React from 'react'
import { stringWidth } from '../renderer/stringWidth.js'
import { Text, truecolorActive, useTheme } from '../themedRenderer.js'
import { getGraphemeSegmenter } from '../../platform/text/textSegments.js'
import { getTheme, type Theme } from '../theme/theme.js'
import type { SpinnerMode } from './spinnerMode.js'
import { STILL_WAITING_MAX_INTENSITY } from './useStalledAnimation.js'
import { interpolateColor, parseRGB, toRGBColor } from './glyphsAndColors.js'
import { SHIMMER_BAND_RADIUS } from './useShimmerAnimation.js'

type Props = {
  flashOpacity: number
  shimmerIndex: number
  message: string
  messageColor: keyof Theme & string
  mode: SpinnerMode
  shimmerColor: keyof Theme & string
  attentionIntensity?: number
}

export function ShimmerMessage({ flashOpacity, shimmerIndex, message, messageColor, mode, shimmerColor, attentionIntensity = 0 }: Props): React.ReactNode {
  const [themeName] = useTheme()
  const theme = getTheme(themeName)
  if (message === '') return null

  let color: string = messageColor
  let spaceColor: string = messageColor
  let content: React.ReactNode = message
  const attention = attentionIntensity > 0
  if (attention || mode === 'tool-use') {
    const target = attention ? 'warning' : shimmerColor
    const base = parseRGB(theme[messageColor] ?? '')
    const accent = parseRGB(theme[target] ?? '')
    if (base && accent) color = toRGBColor(interpolateColor(base, accent, attention ? attentionIntensity : flashOpacity))
    else if (attention ? attentionIntensity >= STILL_WAITING_MAX_INTENSITY / 2 : flashOpacity > 0.5) color = target
    if (attention) spaceColor = color
  } else {
    const width = stringWidth(message)
    const base = parseRGB(theme[messageColor] ?? '')
    const accent = parseRGB(theme[shimmerColor] ?? '')
    if (truecolorActive() && base && accent) {
      if (shimmerIndex + SHIMMER_BAND_RADIUS > 0 && shimmerIndex - SHIMMER_BAND_RADIUS < width) {
        const runs: Array<{ color: string; text: string }> = []
        let column = 0
        for (const { segment } of getGraphemeSegmenter().segment(message)) {
          const cellWidth = stringWidth(segment)
          const cellCenter = cellWidth > 0 ? column + (cellWidth - 1) / 2 : column
          const dist = Math.abs(cellCenter - shimmerIndex)
          let cellColor: string = messageColor
          if (dist < SHIMMER_BAND_RADIUS) {
            const c = Math.cos((dist / SHIMMER_BAND_RADIUS) * (Math.PI / 2))
            cellColor = toRGBColor(interpolateColor(base, accent, c * c))
          }
          const prev = runs[runs.length - 1]
          if (prev && prev.color === cellColor) prev.text += segment
          else runs.push({ color: cellColor, text: segment })
          column += cellWidth
        }
        content = runs.map((run, i) =>
          run.color === messageColor
            ? <React.Fragment key={i}>{run.text}</React.Fragment>
            : <Text key={i} color={run.color}>{run.text}</Text>,
        )
      }
    } else {
      const center = Math.round(shimmerIndex)
      const first = center - 1
      const last = center + 1
      if (first < width && last >= 0) {
        let before = '', shimmer = '', after = ''
        let column = 0
        for (const { segment } of getGraphemeSegmenter().segment(message)) {
          const end = column + stringWidth(segment)
          if (end <= Math.max(0, first)) before += segment
          else if (column > last) after += segment
          else shimmer += segment
          column = end
        }
        content = <>{before}<Text color={shimmerColor}>{shimmer}</Text>{after}</>
      }
    }
  }
  return <><Text color={color}>{content}</Text><Text color={spaceColor}> </Text></>
}
