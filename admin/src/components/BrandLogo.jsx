import { useId } from 'react';
import { useSiteStore } from '../store/site';

/**
 * The platform's logo: the TradeMaxPro mark (a rising arrow over three
 * ascending bars on a blue tile) and its wordmark. Drawn as inline SVG +
 * text, so it is sharp at any size and needs no image file. The same
 * artwork, as PNGs, is in docs/brand/ (app icons: mobile/assets/).
 *
 * `icon` gives the mark alone (square, for tight spots and the collapsed
 * header); `full` gives mark + wordmark.
 *
 * A white-label broker's console never shows it: the broker's own logo
 * (Footer Settings), else the broker's initial.
 */
export function TradeMaxProMark({ size = 36, className = '', ...rest }) {
  const gid = `tmp-grad-${useId().replace(/:/g, '')}`;
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" className={`shrink-0 ${className}`} role="img" aria-label="TradeMaxPro" {...rest}>
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#2F7BFF" />
          <stop offset="1" stopColor="#0A2A86" />
        </linearGradient>
      </defs>
      <rect width="100" height="100" rx="22.5" fill={`url(#${gid})`} />
      <g transform="translate(50 50) scale(0.934) translate(-47.7 -47.1)">
        <rect x="22" y="60" width="11" height="20" rx="2.6" fill="#fff" fillOpacity="0.55" />
        <rect x="39.5" y="51" width="11" height="29" rx="2.6" fill="#fff" fillOpacity="0.78" />
        <rect x="57" y="43" width="11" height="37" rx="2.6" fill="#fff" />
        <polyline points="18,50 38,34 49,41 74,20" fill="none" stroke="#3DE39A" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
        <polygon points="80.9,14.2 74,32.4 61.8,17.9" fill="#3DE39A" />
      </g>
    </svg>
  );
}

export default function BrandLogo({ variant = 'full', height = 36, className = '', ...rest }) {
  const loaded = useSiteStore((s) => s.loaded);
  const site = useSiteStore((s) => s.config);
  // Hold the space until the site is known — a broker's console must never
  // flash the platform's artwork.
  if (!loaded) {
    return <span className={`inline-block shrink-0 ${className}`} style={{ width: variant === 'icon' ? height : height * 4.4, height }} {...rest} />;
  }
  // A white-label broker: its own logo, else its initial.
  if (site && !site.isDefault) {
    const name = site.name || '';
    if (site.branding?.logoUrl) {
      return <img src={site.branding.logoUrl} alt={name} className={`shrink-0 object-contain ${className}`} style={{ height, maxWidth: variant === 'icon' ? height : height * 4 }} {...rest} />;
    }
    return (
      <span
        className={`inline-flex items-center justify-center rounded-lg bg-primary-500 text-white font-extrabold shrink-0 ${className}`}
        style={{ width: height, height, fontSize: Math.round(height * 0.5) }}
        role="img"
        aria-label={name}
        {...rest}
      >
        {name.slice(0, 1).toUpperCase()}
      </span>
    );
  }
  if (variant === 'icon') return <TradeMaxProMark size={height} className={className} {...rest} />;
  return (
    <span className={`inline-flex items-center shrink-0 ${className}`} style={{ height, gap: Math.round(height * 0.28) }} role="img" aria-label="TradeMaxPro" {...rest}>
      <TradeMaxProMark size={height} aria-hidden="true" />
      <span className="font-black tracking-tight leading-none whitespace-nowrap text-white" style={{ fontSize: Math.round(height * 0.56) }}>
        TradeMax<span style={{ color: '#4C8DFF' }}>Pro</span>
      </span>
    </span>
  );
}
