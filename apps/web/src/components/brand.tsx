import { LEVEL_STYLE, levelOf } from '../lib/format';
import { cx } from './ui';

/** Flowmetric logo: rising bars (delivery) + a flowing line (flow) ending in a point (forecast). */
export function LogoMark({ className = 'h-8 w-8' }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="fm-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#6366F1" />
          <stop offset="1" stopColor="#06B6D4" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill="url(#fm-g)" />
      <rect x="13" y="38" width="7" height="13" rx="2.5" fill="#fff" opacity=".45" />
      <rect x="24" y="32" width="7" height="19" rx="2.5" fill="#fff" opacity=".6" />
      <rect x="35" y="26" width="7" height="25" rx="2.5" fill="#fff" opacity=".75" />
      <path d="M12 33 C 21 33, 23 19, 32 19 S 43 27, 51 13" stroke="#fff" strokeWidth="4.5" fill="none" strokeLinecap="round" />
      <circle cx="51" cy="13" r="4.5" fill="#fff" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <div className={cx('flex items-center gap-2.5', className)}>
      <LogoMark />
      <span className="text-lg font-semibold tracking-tight">
        Flow<span className="bg-gradient-to-r from-brand-500 to-accent-500 bg-clip-text text-transparent">metric</span>
      </span>
    </div>
  );
}

/** Circular score (0–100) coloured by health level. */
export function ScoreRing({ score, size = 96, healthy = 80, label }: { score: number; size?: number; healthy?: number; label?: string }) {
  const level = levelOf(score, healthy);
  const r = (size - 10) / 2;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }} role="img" aria-label={`${label ?? 'Score'} ${score} out of 100, ${LEVEL_STYLE[level].label}`}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} strokeWidth="8" className="fill-none stroke-slate-100 dark:stroke-slate-800" />
        <circle cx={size / 2} cy={size / 2} r={r} strokeWidth="8" fill="none" stroke={LEVEL_STYLE[level].ring} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0, Math.min(100, score)) / 100)} style={{ transition: 'stroke-dashoffset .6s ease' }} />
      </svg>
      <div className="absolute text-center">
        <div className="text-2xl font-bold tabular-nums">{score}</div>
        {size >= 90 && <div className={cx('text-[10px] font-semibold uppercase', LEVEL_STYLE[level].text)}>{LEVEL_STYLE[level].label}</div>}
      </div>
    </div>
  );
}

export function LevelBadge({ score, healthy = 80 }: { score: number; healthy?: number }) {
  const level = levelOf(score, healthy);
  return (
    <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums', LEVEL_STYLE[level].bg, LEVEL_STYLE[level].text)} title={LEVEL_STYLE[level].label}>
      {score}
      <span className="sr-only"> ({LEVEL_STYLE[level].label})</span>
    </span>
  );
}

/** Tiny inline trend line (pure SVG, no chart library needed). */
export function Sparkline({ values, width = 90, height = 26, color = '#6366f1' }: { values: number[]; width?: number; height?: number; color?: string }) {
  if (values.length < 2) return <span className="text-xs text-slate-400">–</span>;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * width},${height - 2 - ((v - min) / span) * (height - 4)}`).join(' ');
  return (
    <svg width={width} height={height} aria-hidden="true">
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
