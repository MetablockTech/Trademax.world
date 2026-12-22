import React, { memo } from 'react';
import Svg, { Circle, Path, Polyline, Rect } from 'react-native-svg';

/**
 * The bottom-bar icons, drawn rather than typed.
 *
 * They were text glyphs — ⇅ ▮▯ ◈ ↺ ☰ — and a glyph is whatever the device's
 * font decides: different weights on Android and iOS, different optical sizes
 * next to each other, and no way to thicken one without changing the font size
 * of the whole row. Drawing them makes the stroke a number this file controls,
 * so the set reads as one family at one weight.
 *
 * Stroke 2.2 at 24px, which is the weight a terminal's tab bar uses — thin
 * icons look tentative on a screen whose job is to be glanced at.
 */
const SIZE = 24;
const STROKE = 2.2;

interface IconProps {
  color: string;
  /** The focused tab is drawn heavier, not just recoloured. */
  focused?: boolean;
}

const base = (focused: boolean) => ({
  width: SIZE,
  height: SIZE,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: undefined as string | undefined,
  strokeWidth: focused ? STROKE + 0.5 : STROKE,
});

/** Quotes — two arrows, the market moving both ways. */
export const QuotesIcon = memo(function QuotesIcon({ color, focused = false }: IconProps) {
  const b = base(focused);
  return (
    <Svg width={b.width} height={b.height} viewBox={b.viewBox} fill="none">
      <Path
        d="M7 4v16M7 4L4 7.5M7 4l3 3.5"
        stroke={color}
        strokeWidth={b.strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M17 20V4M17 20l3-3.5M17 20l-3-3.5"
        stroke={color}
        strokeWidth={b.strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
});

/** Charts — candlesticks, with their wicks. */
export const ChartsIcon = memo(function ChartsIcon({ color, focused = false }: IconProps) {
  const b = base(focused);
  return (
    <Svg width={b.width} height={b.height} viewBox={b.viewBox} fill="none">
      <Path d="M7 3v3M7 18v3" stroke={color} strokeWidth={b.strokeWidth} strokeLinecap="round" />
      <Rect
        x="4.5"
        y="6"
        width="5"
        height="12"
        rx="1"
        stroke={color}
        strokeWidth={b.strokeWidth}
        fill={focused ? color : 'none'}
      />
      <Path d="M17 2v4M17 16v6" stroke={color} strokeWidth={b.strokeWidth} strokeLinecap="round" />
      <Rect
        x="14.5"
        y="6"
        width="5"
        height="10"
        rx="1"
        stroke={color}
        strokeWidth={b.strokeWidth}
        fill="none"
      />
    </Svg>
  );
});

/** Trade — a price line with its points, the MT5 terminal glyph. */
export const TradeIcon = memo(function TradeIcon({ color, focused = false }: IconProps) {
  const b = base(focused);
  return (
    <Svg width={b.width} height={b.height} viewBox={b.viewBox} fill="none">
      <Polyline
        points="3,16 9,10 13,14 21,6"
        stroke={color}
        strokeWidth={b.strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Circle cx="9" cy="10" r="1.9" fill={color} />
      <Circle cx="13" cy="14" r="1.9" fill={color} />
    </Svg>
  );
});

/** History — a clock wound backwards. */
export const HistoryIcon = memo(function HistoryIcon({ color, focused = false }: IconProps) {
  const b = base(focused);
  return (
    <Svg width={b.width} height={b.height} viewBox={b.viewBox} fill="none">
      <Path
        d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1"
        stroke={color}
        strokeWidth={b.strokeWidth}
        strokeLinecap="round"
      />
      <Path
        d="M3 3.5V8h4.5"
        stroke={color}
        strokeWidth={b.strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M12 7.5V12l3 1.8"
        stroke={color}
        strokeWidth={b.strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
});

/** More — the same three bars as the drawer button, so they read as one thing. */
export const MoreIcon = memo(function MoreIcon({ color, focused = false }: IconProps) {
  const b = base(focused);
  return (
    <Svg width={b.width} height={b.height} viewBox={b.viewBox} fill="none">
      <Path
        d="M4 7h16M4 12h16M4 17h16"
        stroke={color}
        strokeWidth={b.strokeWidth}
        strokeLinecap="round"
      />
    </Svg>
  );
});
