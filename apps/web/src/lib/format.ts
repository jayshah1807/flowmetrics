export const fmtNum = (n: number | null | undefined, digits = 0) => (n === null || n === undefined || Number.isNaN(n) ? '–' : n.toLocaleString(undefined, { maximumFractionDigits: digits }));
export const fmtPct = (n: number | null | undefined) => (n === null || n === undefined ? '–' : `${Math.round(n)}%`);
export const fmtDays = (n: number | null | undefined) => (n === null || n === undefined ? '–' : `${n.toLocaleString(undefined, { maximumFractionDigits: 1 })}d`);

export function fmtDate(iso: string | null | undefined, withTime = false) {
  if (!iso) return '–';
  const d = new Date(iso);
  return withTime ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : d.toLocaleDateString(undefined, { dateStyle: 'medium' });
}

export function timeAgo(iso: string | null | undefined) {
  if (!iso) return 'never';
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export function levelOf(score: number, healthy = 80): 'healthy' | 'watch' | 'at_risk' {
  return score >= healthy ? 'healthy' : score >= 50 ? 'watch' : 'at_risk';
}

export const LEVEL_STYLE = {
  healthy: { label: 'Healthy', text: 'text-emerald-600 dark:text-emerald-400', bg: 'bg-emerald-50 dark:bg-emerald-500/10', ring: '#10b981' },
  watch: { label: 'Watch', text: 'text-amber-600 dark:text-amber-400', bg: 'bg-amber-50 dark:bg-amber-500/10', ring: '#f59e0b' },
  at_risk: { label: 'At risk', text: 'text-rose-600 dark:text-rose-400', bg: 'bg-rose-50 dark:bg-rose-500/10', ring: '#f43f5e' },
} as const;

export const SEVERITY_STYLE = {
  critical: 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300',
  warning: 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300',
  info: 'border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300',
} as const;
