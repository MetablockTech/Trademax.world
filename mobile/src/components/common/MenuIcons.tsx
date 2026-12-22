import React, { memo } from 'react';
import Svg, { Circle, Path, Rect, Text as SvgText } from 'react-native-svg';

import { useTheme } from '@/hooks/useTheme';

/**
 * Drawer icons.
 *
 * Same family and same weight as the tab bar's — one stroke width, one 24px
 * box, all drawn rather than typed, so a menu row and the tab it opens do not
 * look like they came from different apps.
 *
 * The four destinations that also exist as tabs deliberately reuse the TAB
 * icons rather than getting a second design; see DrawerContent.
 */
const SIZE = 22;
const STROKE = 2;

interface IconProps {
  color: string;
}

const svg = { width: SIZE, height: SIZE, viewBox: '0 0 24 24' };

/** Funds — a wallet. */
export const FundsIcon = memo(function FundsIcon({ color }: IconProps) {
  return (
    <Svg {...svg} fill="none">
      <Rect x="3" y="6" width="18" height="13" rx="2.5" stroke={color} strokeWidth={STROKE} />
      <Path d="M3 10h18" stroke={color} strokeWidth={STROKE} strokeLinecap="round" />
      <Circle cx="16.5" cy="14.5" r="1.4" fill={color} />
    </Svg>
  );
});

/** Broker accounts — a link between two nodes. */
export const BrokerIcon = memo(function BrokerIcon({ color }: IconProps) {
  return (
    <Svg {...svg} fill="none">
      <Path
        d="M9.5 14.5l5-5"
        stroke={color}
        strokeWidth={STROKE}
        strokeLinecap="round"
      />
      <Path
        d="M13 7.5l1.6-1.6a3.5 3.5 0 0 1 5 5L18 12.5"
        stroke={color}
        strokeWidth={STROKE}
        strokeLinecap="round"
      />
      <Path
        d="M11 16.5l-1.6 1.6a3.5 3.5 0 0 1-5-5L6 11.5"
        stroke={color}
        strokeWidth={STROKE}
        strokeLinecap="round"
      />
    </Svg>
  );
});

/** Profile — a person. */
export const ProfileIcon = memo(function ProfileIcon({ color }: IconProps) {
  return (
    <Svg {...svg} fill="none">
      <Circle cx="12" cy="8" r="3.6" stroke={color} strokeWidth={STROKE} />
      <Path
        d="M4.5 19.5a7.5 7.5 0 0 1 15 0"
        stroke={color}
        strokeWidth={STROKE}
        strokeLinecap="round"
      />
    </Svg>
  );
});

/** My Users (manager area) — two people, the Profile figure with a second behind it. */
export const UsersIcon = memo(function UsersIcon({ color }: IconProps) {
  return (
    <Svg {...svg} fill="none">
      <Circle cx="9.5" cy="8.5" r="3.2" stroke={color} strokeWidth={STROKE} />
      <Path d="M3.2 19.5a6.3 6.3 0 0 1 12.6 0" stroke={color} strokeWidth={STROKE} strokeLinecap="round" />
      <Path d="M15.2 5.6a3.2 3.2 0 0 1 0 5.8" stroke={color} strokeWidth={STROKE} strokeLinecap="round" />
      <Path d="M18 14.2a6.3 6.3 0 0 1 2.8 5.3" stroke={color} strokeWidth={STROKE} strokeLinecap="round" />
    </Svg>
  );
});

/** Account details — a card with its rows. */
export const AccountIcon = memo(function AccountIcon({ color }: IconProps) {
  return (
    <Svg {...svg} fill="none">
      <Rect x="3" y="5" width="18" height="14" rx="2.5" stroke={color} strokeWidth={STROKE} />
      <Path d="M7 10h6M7 14h4" stroke={color} strokeWidth={STROKE} strokeLinecap="round" />
    </Svg>
  );
});

/** Settings — a gear, simplified to read at 22px. */
export const SettingsIcon = memo(function SettingsIcon({ color }: IconProps) {
  return (
    <Svg {...svg} fill="none">
      <Circle cx="12" cy="12" r="3.2" stroke={color} strokeWidth={STROKE} />
      <Path
        d="M12 2.5v2.6M12 18.9v2.6M21.5 12h-2.6M5.1 12H2.5M18.7 5.3l-1.8 1.8M7.1 16.9l-1.8 1.8M18.7 18.7l-1.8-1.8M7.1 7.1L5.3 5.3"
        stroke={color}
        strokeWidth={STROKE}
        strokeLinecap="round"
      />
    </Svg>
  );
});

/** Switch account — two arrows trading places. */
export const SwitchIcon = memo(function SwitchIcon({ color }: IconProps) {
  return (
    <Svg {...svg} fill="none">
      <Path
        d="M4 8h13l-3-3M20 16H7l3 3"
        stroke={color}
        strokeWidth={STROKE}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
});

/** Log out — a door with an arrow leaving it. */
export const LogoutIcon = memo(function LogoutIcon({ color }: IconProps) {
  return (
    <Svg {...svg} fill="none">
      <Path
        d="M14 4.5H6.5A1.5 1.5 0 0 0 5 6v12a1.5 1.5 0 0 0 1.5 1.5H14"
        stroke={color}
        strokeWidth={STROKE}
        strokeLinecap="round"
      />
      <Path
        d="M17 8.5l3.5 3.5L17 15.5M20 12h-9"
        stroke={color}
        strokeWidth={STROKE}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
});

/** Filter — the funnel, for narrowing a list to a period or a set. */
export const FilterIcon = memo(function FilterIcon({ color }: IconProps) {
  return (
    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
      <Path
        d="M3.5 5.5h17l-6.5 7.6V20l-4-2v-4.9L3.5 5.5z"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
});

/** Signals & alerts — a bell. */
export const AlertIcon = memo(function AlertIcon({ color }: IconProps) {
  return (
    <Svg {...svg} fill="none">
      <Path
        d="M6.5 10a5.5 5.5 0 0 1 11 0c0 4 1.5 5.5 1.5 5.5H5S6.5 14 6.5 10z"
        stroke={color}
        strokeWidth={STROKE}
        strokeLinejoin="round"
      />
      <Path d="M10.2 19a2 2 0 0 0 3.6 0" stroke={color} strokeWidth={STROKE} strokeLinecap="round" />
    </Svg>
  );
});

/** Orders — a list with a check against the top row. */
export const OrdersIcon = memo(function OrdersIcon({ color }: IconProps) {
  return (
    <Svg {...svg} fill="none">
      <Path d="M4 6.5h9M4 12h13M4 17.5h9" stroke={color} strokeWidth={STROKE} strokeLinecap="round" />
      <Path
        d="M16.5 5.5l1.6 1.7 3.4-3.4"
        stroke={color}
        strokeWidth={STROKE}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
});

/** Watchlist — a star, the mark this app already uses for a favourite. */
export const WatchlistIcon = memo(function WatchlistIcon({ color }: IconProps) {
  return (
    <Svg {...svg} fill="none">
      <Path
        d="M12 3.6l2.6 5.3 5.9.85-4.25 4.15 1 5.85L12 17l-5.25 2.75 1-5.85L3.5 9.75l5.9-.85L12 3.6z"
        stroke={color}
        strokeWidth={STROKE}
        strokeLinejoin="round"
      />
    </Svg>
  );
});

/** Plans — a gem, the mark the web already uses for tiers. */
export const PlansIcon = memo(function PlansIcon({ color }: IconProps) {
  return (
    <Svg {...svg} fill="none">
      <Path
        d="M7 3.5h10l3.5 5-8.5 12L3.5 8.5l3.5-5z"
        stroke={color}
        strokeWidth={STROKE}
        strokeLinejoin="round"
      />
      <Path d="M3.5 8.5h17M9.5 3.5L12 20.5l2.5-17" stroke={color} strokeWidth={STROKE} strokeLinejoin="round" />
    </Svg>
  );
});

/** Markets — a globe: the whole catalog, every market. */
export const MarketsIcon = memo(function MarketsIcon({ color }: IconProps) {
  return (
    <Svg {...svg} fill="none">
      <Circle cx="12" cy="12" r="8.5" stroke={color} strokeWidth={STROKE} />
      <Path
        d="M3.5 12h17M12 3.5c2.4 2.4 3.5 5.2 3.5 8.5s-1.1 6.1-3.5 8.5c-2.4-2.4-3.5-5.2-3.5-8.5S9.6 5.9 12 3.5z"
        stroke={color}
        strokeWidth={STROKE}
        strokeLinejoin="round"
      />
    </Svg>
  );
});

/** News — a folded newspaper. */
export const NewsIcon = memo(function NewsIcon({ color }: IconProps) {
  return (
    <Svg {...svg} fill="none">
      <Path
        d="M5 4.5h11.5v14a1.5 1.5 0 0 0 1.5 1.5H6.5A1.5 1.5 0 0 1 5 18.5v-14z"
        stroke={color}
        strokeWidth={STROKE}
        strokeLinejoin="round"
      />
      <Path d="M16.5 9h2.5v9.5a1.5 1.5 0 0 1-1.5 1.5" stroke={color} strokeWidth={STROKE} strokeLinejoin="round" />
      <Path d="M8 8.5h5.5M8 12h5.5M8 15.5h3.5" stroke={color} strokeWidth={STROKE} strokeLinecap="round" />
    </Svg>
  );
});

/** Reports — bars on an axis. */
export const ReportsIcon = memo(function ReportsIcon({ color }: IconProps) {
  return (
    <Svg {...svg} fill="none">
      <Path d="M4 4v16h16" stroke={color} strokeWidth={STROKE} strokeLinecap="round" strokeLinejoin="round" />
      <Path d="M8.5 16v-4M12.5 16V8.5M16.5 16v-6" stroke={color} strokeWidth={STROKE} strokeLinecap="round" />
    </Svg>
  );
});

/** Feedback — a speech bubble with a star. */
export const FeedbackIcon = memo(function FeedbackIcon({ color }: IconProps) {
  return (
    <Svg {...svg} fill="none">
      <Path
        d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H10l-4.5 3.5V17H6a2 2 0 0 1-2-2V6z"
        stroke={color}
        strokeWidth={STROKE}
        strokeLinejoin="round"
      />
      <Path
        d="M12 7.3l1.1 2.2 2.4.35-1.75 1.7.4 2.4L12 12.8l-2.15 1.15.4-2.4-1.75-1.7 2.4-.35L12 7.3z"
        stroke={color}
        strokeWidth={1.4}
        strokeLinejoin="round"
      />
    </Svg>
  );
});

/** Legal & info — a page with its lines and a folded corner. */
export const LegalIcon = memo(function LegalIcon({ color }: IconProps) {
  return (
    <Svg {...svg} fill="none">
      <Path
        d="M6.5 3.5h7.5l4.5 4.5v11a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 5.5 19V5a1.5 1.5 0 0 1 1-1.5z"
        stroke={color}
        strokeWidth={STROKE}
        strokeLinejoin="round"
      />
      <Path d="M14 3.5V8h4.5M8.5 12.5h7M8.5 16h5" stroke={color} strokeWidth={STROKE} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
});

/** Helpdesk — a headset. */
export const SupportIcon = memo(function SupportIcon({ color }: IconProps) {
  return (
    <Svg {...svg} fill="none">
      <Path d="M4.5 13v-1a7.5 7.5 0 0 1 15 0v1" stroke={color} strokeWidth={STROKE} strokeLinecap="round" />
      <Rect x="2.8" y="12.5" width="4" height="6" rx="1.6" stroke={color} strokeWidth={STROKE} />
      <Rect x="17.2" y="12.5" width="4" height="6" rx="1.6" stroke={color} strokeWidth={STROKE} />
    </Svg>
  );
});

/**
 * Back — drawn, not typed.
 *
 * This was the glyph "←" (and "‹" on the older screens), which renders at
 * whatever hairline weight the device's font gives it: on Android it came out
 * noticeably thinner than everything beside it, and there was no way to
 * thicken it without resizing the whole header. Drawn at stroke 2.2 it matches
 * the tab bar and the drawer, which are the other icons on screen.
 */
export const BackIcon = memo(function BackIcon({ color }: { color?: string } = {}) {
  // Reads the theme itself when no colour is given, so a call site does not
  // need useTheme() just to draw a back arrow — three screens had no reason
  // to pull the theme in otherwise. A light theme still gets dark ink.
  const { colors } = useTheme();
  const ink = color ?? colors.text;
  return (
    <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
      <Path
        d="M19 12H5"
        stroke={ink}
        strokeWidth={2.2}
        strokeLinecap="round"
      />
      <Path
        d="M11 6l-6 6 6 6"
        stroke={ink}
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
});

/**
 * Verify — a certificate with a rosette, MetaTrader's mark in the same spot
 * of its Accounts toolbar. Here it re-checks the active broker login.
 */
export const CertificateIcon = memo(function CertificateIcon({ color }: { color?: string } = {}) {
  const { colors } = useTheme();
  const ink = color ?? colors.text;
  return (
    <Svg width={26} height={26} viewBox="0 0 24 24" fill="none">
      <Path
        d="M14 19.5H5a1.8 1.8 0 0 1-1.8-1.8V5.3A1.8 1.8 0 0 1 5 3.5h11.5a1.8 1.8 0 0 1 1.8 1.8v4"
        stroke={ink}
        strokeWidth={1.9}
        strokeLinecap="round"
      />
      <Path d="M6.8 8h7.6M6.8 11.6h4.6" stroke={ink} strokeWidth={1.9} strokeLinecap="round" />
      <Circle cx="17.6" cy="14.4" r="3.3" stroke={ink} strokeWidth={1.9} />
      <Path
        d="M15.9 17.3l-.7 3.7 2.4-1.3 2.4 1.3-.7-3.7"
        stroke={ink}
        strokeWidth={1.9}
        strokeLinejoin="round"
      />
    </Svg>
  );
});

/** Search — a magnifier, for the find-a-broker field. */
export const SearchIcon = memo(function SearchIcon({ color }: { color?: string } = {}) {
  const { colors } = useTheme();
  const ink = color ?? colors.textSecondary;
  return (
    <Svg width={26} height={26} viewBox="0 0 24 24" fill="none">
      <Circle cx="10" cy="10" r="6.2" stroke={ink} strokeWidth={2.2} />
      <Path d="M14.6 14.6L20.5 20.5" stroke={ink} strokeWidth={2.4} strokeLinecap="round" />
    </Svg>
  );
});

/** More — three stacked dots, the overflow menu. */
export const KebabIcon = memo(function KebabIcon({ color }: { color?: string } = {}) {
  const { colors } = useTheme();
  const ink = color ?? colors.text;
  return (
    <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="5" r="2" fill={ink} />
      <Circle cx="12" cy="12" r="2" fill={ink} />
      <Circle cx="12" cy="19" r="2" fill={ink} />
    </Svg>
  );
});

/** Details — a circled "i". */
export const InfoIcon = memo(function InfoIcon({ color }: { color?: string } = {}) {
  const { colors } = useTheme();
  const ink = color ?? colors.text;
  return (
    <Svg width={26} height={26} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="12" r="9.2" stroke={ink} strokeWidth={1.8} />
      <Path d="M12 10.8v6" stroke={ink} strokeWidth={2} strokeLinecap="round" />
      <Circle cx="12" cy="7.6" r="1.25" fill={ink} />
    </Svg>
  );
});

/** Add. Drawn so it matches the back arrow beside it. */
export const PlusIcon = memo(function PlusIcon({ color }: { color?: string } = {}) {
  const { colors } = useTheme();
  const ink = color ?? colors.text;
  return (
    <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
      <Path d="M12 5v14M5 12h14" stroke={ink} strokeWidth={2.2} strokeLinecap="round" />
    </Svg>
  );
});

/**
 * Delete.
 *
 * Drawn rather than the 🗑 emoji, which renders as a different picture on
 * every Android skin and carries its own colour — so it could not be tinted
 * red when something was selected.
 */
export const TrashIcon = memo(function TrashIcon({ color }: { color?: string } = {}) {
  const { colors } = useTheme();
  const ink = color ?? colors.text;
  return (
    <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
      <Path d="M4 6.5h16" stroke={ink} strokeWidth={2.2} strokeLinecap="round" />
      <Path
        d="M9 6.5V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v1.5"
        stroke={ink}
        strokeWidth={2.2}
        strokeLinejoin="round"
      />
      <Path
        d="M6.5 6.5l.9 12a1.5 1.5 0 0 0 1.5 1.4h6.2a1.5 1.5 0 0 0 1.5-1.4l.9-12"
        stroke={ink}
        strokeWidth={2.2}
        strokeLinejoin="round"
      />
    </Svg>
  );
});

/**
 * Sort. Three bars, shortest last, with the direction arrow beside them —
 * the terminal's own mark for "reorder this list".
 */
export const SortIcon = memo(function SortIcon({ color }: { color?: string } = {}) {
  const { colors } = useTheme();
  const ink = color ?? colors.text;
  return (
    <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
      <Path
        d="M4 7h11M4 12h8M4 17h5"
        stroke={ink}
        strokeWidth={2.2}
        strokeLinecap="round"
      />
      <Path
        d="M18 6v12m0 0l-2.4-2.6M18 18l2.4-2.6"
        stroke={ink}
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
});

/**
 * Period.
 *
 * A calendar carrying the number of days the chosen range covers, because the
 * icon alone says "there are dates here" and not WHICH dates — and the whole
 * complaint about an empty history list is that the period was not visible.
 */
export const CalendarIcon = memo(function CalendarIcon({
  color,
  days,
}: { color?: string; days?: number } = {}) {
  const { colors } = useTheme();
  const ink = color ?? colors.text;
  return (
    <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
      <Rect x="3.2" y="5" width="17.6" height="15" rx="2.4" stroke={ink} strokeWidth={2} />
      <Path d="M3.2 9.6h17.6M8 3.4v3.2M16 3.4v3.2" stroke={ink} strokeWidth={2} strokeLinecap="round" />
      {typeof days === 'number' ? (
        <SvgText
          x="12"
          y="17.4"
          fill={ink}
          fontSize={8}
          fontWeight="700"
          textAnchor="middle"
        >
          {String(days)}
        </SvgText>
      ) : null}
    </Svg>
  );
});

/**
 * One calendar per period, distinguished by what sits inside it.
 *
 * A single calendar repeated five times down a menu is decoration: every row
 * looks the same, so the eye has to read all five labels anyway. What is
 * drawn inside says how MUCH time the row covers — one day is a single
 * square, a week is a row of days, a month fills the page, a quarter carries
 * its number, and a custom period is the one a person chose.
 */
export const PeriodIcon = memo(function PeriodIcon({
  kind,
  color,
}: {
  kind: 'today' | 'week' | 'month' | 'quarter' | 'custom';
  color?: string;
}) {
  const { colors } = useTheme();
  const ink = color ?? colors.text;

  return (
    <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
      <Rect x="3" y="5" width="18" height="16" rx="2.4" stroke={ink} strokeWidth={1.8} />
      <Path d="M3 9.6h18M8 3.4v3.2M16 3.4v3.2" stroke={ink} strokeWidth={1.8} strokeLinecap="round" />

      {kind === 'today' ? (
        <Rect x="10.4" y="13" width="3.2" height="3.2" rx="0.8" fill={ink} />
      ) : null}

      {kind === 'week' ? (
        <>
          <Circle cx="7.4" cy="14.6" r="1.1" fill={ink} />
          <Circle cx="10.5" cy="14.6" r="1.1" fill={ink} />
          <Circle cx="13.6" cy="14.6" r="1.1" fill={ink} />
          <Circle cx="16.7" cy="14.6" r="1.1" fill={ink} />
        </>
      ) : null}

      {kind === 'month' ? (
        <Rect x="6.4" y="12.4" width="11.2" height="5.6" rx="1.2" fill={ink} />
      ) : null}

      {kind === 'quarter' ? (
        <SvgText x="12" y="18.4" fill={ink} fontSize={8.5} fontWeight="700" textAnchor="middle">
          3
        </SvgText>
      ) : null}

      {kind === 'custom' ? (
        <>
          <Circle cx="12" cy="13.6" r="1.8" fill={ink} />
          <Path
            d="M8.6 19c0-1.9 1.5-3 3.4-3s3.4 1.1 3.4 3"
            stroke={ink}
            strokeWidth={1.8}
            strokeLinecap="round"
          />
        </>
      ) : null}
    </Svg>
  );
});
