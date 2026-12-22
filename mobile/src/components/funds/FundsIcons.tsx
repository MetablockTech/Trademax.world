import React, { memo, type ReactNode } from 'react';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

/**
 * The web Wallet's glyphs (Wallet.jsx NI*, AccountOverview Ic*,
 * TransactionHistory), redrawn with react-native-svg — same 24px box, same
 * paths, so the two apps point at the same things with the same pictures.
 */
interface Props {
  color: string;
  size?: number;
}

const G = ({ color, size = 16, width = 1.8, children }: Props & { width?: number; children: ReactNode }): React.JSX.Element => (
  <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round">
    {children}
  </Svg>
);

/* ── The nav ───────────────────────────────────────────────────────── */

export const DetailsGlyph = memo(function DetailsGlyph(p: Props) {
  return <G {...p}><Circle cx="12" cy="8" r="4" /><Path d="M4 21v-2a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v2" /></G>;
});
export const OverviewGlyph = memo(function OverviewGlyph(p: Props) {
  return <G {...p}><Circle cx="12" cy="12" r="9" /><Path d="M9 12h6" /><Path d="M12 9v6" /></G>;
});
export const DepositGlyph = memo(function DepositGlyph(p: Props) {
  return <G {...p}><Circle cx="12" cy="12" r="9" /><Path d="M8 12l4-4 4 4" /><Path d="M12 16V8" /></G>;
});
export const WithdrawGlyph = memo(function WithdrawGlyph(p: Props) {
  return <G {...p}><Circle cx="12" cy="12" r="9" /><Path d="M8 12l4 4 4-4" /><Path d="M12 8v8" /></G>;
});
export const MethodsGlyph = memo(function MethodsGlyph(p: Props) {
  return <G {...p}><Rect x="2" y="6" width="20" height="14" rx="2" /><Path d="M2 10h20" /></G>;
});
export const TransferGlyph = memo(function TransferGlyph(p: Props) {
  return <G {...p}><Path d="M7 17l-4-4 4-4" /><Path d="M3 13h13" /><Path d="M17 7l4 4-4 4" /><Path d="M21 11H8" /></G>;
});
export const MainWalletGlyph = memo(function MainWalletGlyph(p: Props) {
  return <G {...p}><Rect x="2" y="6" width="20" height="14" rx="2" /><Path d="M2 10h20" /><Path d="M6 16h4" /><Circle cx="17" cy="16" r="1.2" /></G>;
});
export const BonusGlyph = memo(function BonusGlyph(p: Props) {
  return <G {...p}><Rect x="3" y="8" width="18" height="13" rx="2" /><Path d="M3 12h18" /><Path d="M12 8v13" /><Path d="M12 8s-3-5-5-3 1 3 5 3z" /><Path d="M12 8s3-5 5-3-1 3-5 3z" /></G>;
});
export const HistoryGlyph = memo(function HistoryGlyph(p: Props) {
  return <G {...p}><Circle cx="12" cy="12" r="9" /><Path d="M12 6v6l4 2" /></G>;
});

/* ── In the views ──────────────────────────────────────────────────── */

export const PlusGlyph = memo(function PlusGlyph(p: Props) {
  return <G width={2} {...p}><Path d="M12 5v14M5 12h14" /></G>;
});
/** Arrow into a tray (money in) or out of one (money out). */
export const InOutGlyph = memo(function InOutGlyph({ up, ...p }: Props & { up?: boolean }) {
  return up
    ? <G {...p}><Path d="M12 3v12" /><Path d="M7 10l5 5 5-5" /><Path d="M4 21h16" /></G>
    : <G {...p}><Path d="M12 21V9" /><Path d="M7 14l5-5 5 5" /><Path d="M4 3h16" /></G>;
});
export const SwapGlyph = memo(function SwapGlyph(p: Props) {
  return <G {...p}><Path d="M7 7h11l-3-3" /><Path d="M17 17H6l3 3" /></G>;
});
export const WalletGlyph = memo(function WalletGlyph(p: Props) {
  return <G {...p}><Rect x="2" y="6" width="20" height="14" rx="2" /><Path d="M2 10h20" /><Circle cx="17" cy="15" r="1.3" /></G>;
});
export const GiftGlyph = memo(function GiftGlyph(p: Props) {
  return <G {...p}><Rect x="3" y="8" width="18" height="13" rx="2" /><Path d="M12 8v13M3 12h18" /><Path d="M12 8S9 3 7 4.5 8 8 12 8z" /><Path d="M12 8s3-5 5-3.5S16 8 12 8z" /></G>;
});
export const ChartGlyph = memo(function ChartGlyph(p: Props) {
  return <G {...p}><Path d="M3 3v18h18" /><Path d="M7 14l4-4 4 4 5-7" /></G>;
});
export const UsersGlyph = memo(function UsersGlyph(p: Props) {
  return <G {...p}><Circle cx="9" cy="8" r="3.5" /><Path d="M3 21v-1.5A4.5 4.5 0 0 1 7.5 15h3A4.5 4.5 0 0 1 15 19.5V21" /><Path d="M16 4a3.5 3.5 0 0 1 0 7" /><Path d="M18 15a4.5 4.5 0 0 1 3 4.5V21" /></G>;
});
export const ArrowGlyph = memo(function ArrowGlyph(p: Props) {
  return <G {...p}><Path d="M5 12h14M13 6l6 6-6 6" /></G>;
});
export const ClockGlyph = memo(function ClockGlyph(p: Props) {
  return <G {...p}><Circle cx="12" cy="12" r="9" /><Path d="M12 7v5l3 2" /></G>;
});
export const TrendGlyph = memo(function TrendGlyph(p: Props) {
  return <G {...p}><Path d="M3 17l6-6 4 4 8-8" /><Path d="M14 7h7v7" /></G>;
});
export const LockGlyph = memo(function LockGlyph(p: Props) {
  return <G {...p}><Rect x="4" y="11" width="16" height="9" rx="2" /><Path d="M8 11V7a4 4 0 0 1 8 0v4" /></G>;
});
export const ShieldGlyph = memo(function ShieldGlyph(p: Props) {
  return <G {...p}><Path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></G>;
});
export const ShieldCheckGlyph = memo(function ShieldCheckGlyph(p: Props) {
  return <G {...p}><Path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /><Path d="M9 12l2 2 4-4" /></G>;
});
export const LayersGlyph = memo(function LayersGlyph(p: Props) {
  return <G {...p}><Path d="M12 3l9 5-9 5-9-5 9-5z" /><Path d="M3 13l9 5 9-5" /></G>;
});
export const TargetGlyph = memo(function TargetGlyph(p: Props) {
  return <G {...p}><Circle cx="12" cy="12" r="9" /><Circle cx="12" cy="12" r="5" /><Circle cx="12" cy="12" r="1.5" /></G>;
});
export const CopyGlyph = memo(function CopyGlyph(p: Props) {
  return <G {...p}><Rect x="9" y="9" width="13" height="13" rx="2" /><Path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></G>;
});
export const CheckGlyph = memo(function CheckGlyph(p: Props) {
  return <G width={2.6} {...p}><Path d="M20 6L9 17l-5-5" /></G>;
});
export const UploadGlyph = memo(function UploadGlyph(p: Props) {
  return <G width={2} {...p}><Path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><Path d="M17 8l-5-5-5 5" /><Path d="M12 3v12" /></G>;
});
export const DownloadGlyph = memo(function DownloadGlyph(p: Props) {
  return <G {...p}><Path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><Path d="M7 10l5 5 5-5" /><Path d="M12 15V3" /></G>;
});
export const ChevronGlyph = memo(function ChevronGlyph({ down = true, ...p }: Props & { down?: boolean }) {
  return <G width={2} {...p}>{down ? <Path d="M6 9l6 6 6-6" /> : <Path d="M9 18l6-6-6-6" />}</G>;
});
export const PencilGlyph = memo(function PencilGlyph(p: Props) {
  return <G {...p}><Path d="M12 20h9" /><Path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" /></G>;
});
export const EyeGlyph = memo(function EyeGlyph(p: Props) {
  return <G {...p}><Path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8Z" /><Circle cx="12" cy="12" r="3" /></G>;
});
export const SearchGlyph = memo(function SearchGlyph(p: Props) {
  return <G {...p}><Circle cx="11" cy="11" r="8" /><Path d="M21 21l-4.3-4.3" /></G>;
});
export const CalendarGlyph = memo(function CalendarGlyph(p: Props) {
  return <G {...p}><Rect x="3" y="4" width="18" height="18" rx="2" /><Path d="M16 2v4M8 2v4M3 10h18" /></G>;
});
export const CloseGlyph = memo(function CloseGlyph(p: Props) {
  return <G width={2} {...p}><Path d="M18 6L6 18" /><Path d="M6 6l12 12" /></G>;
});
export const InfoGlyph = memo(function InfoGlyph(p: Props) {
  return <G width={2.2} {...p}><Circle cx="12" cy="12" r="10" /><Path d="M12 8v4" /><Path d="M12 16h.01" /></G>;
});
export const FilterGlyph = memo(function FilterGlyph(p: Props) {
  return <G {...p}><Path d="M4 6h16M7 12h10M10 18h4" /></G>;
});
export const QrGlyph = memo(function QrGlyph(p: Props) {
  return <G width={2} {...p}><Rect x="3" y="3" width="7" height="7" rx="1" /><Rect x="14" y="3" width="7" height="7" rx="1" /><Rect x="3" y="14" width="7" height="7" rx="1" /><Path d="M14 14h3v3h-3z" /><Path d="M14 20h7M20 14v7" /></G>;
});
export const TrashGlyph = memo(function TrashGlyph(p: Props) {
  return <G {...p}><Path d="M3 6h18" /><Path d="M8 6V4h8v2" /><Path d="M19 6l-1 14H6L5 6" /></G>;
});
