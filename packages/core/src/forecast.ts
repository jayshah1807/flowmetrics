// Monte Carlo forecasting from historical daily throughput.
// Instead of guessing with averages, we replay random days from the team's own
// history thousands of times and report the odds (P50 / P85 / P95).
import { DAY_MS, dayKey, percentile, round, seededRandom } from './stats.js';

export interface ForecastHowManyResult {
  mode: 'how_many';
  targetDate: string;
  workingDays: number;
  p50: number; // 50% chance to finish AT LEAST this many
  p85: number;
  p95: number;
  histogram: { value: number; count: number }[];
  runs: number;
}

export interface ForecastWhenResult {
  mode: 'when';
  items: number;
  p50Date: string; // 50% chance to be done BY this date
  p85Date: string;
  p95Date: string;
  p50Days: number;
  p85Days: number;
  p95Days: number;
  histogram: { value: number; count: number }[]; // value = working days
  runs: number;
  impossible: boolean; // history has zero throughput
}

const isWeekend = (t: number) => {
  const d = new Date(t).getUTCDay();
  return d === 0 || d === 6;
};

/** Working days strictly after `from` up to and including `to` */
export function workingDaysBetween(from: string, to: string, skipWeekends = true): number {
  let n = 0;
  for (let t = Date.parse(dayKey(from)) + DAY_MS; t <= Date.parse(dayKey(to)); t += DAY_MS) {
    if (!skipWeekends || !isWeekend(t)) n++;
  }
  return n;
}

export function addWorkingDays(from: string, days: number, skipWeekends = true): string {
  let t = Date.parse(dayKey(from));
  let left = days;
  while (left > 0) {
    t += DAY_MS;
    if (!skipWeekends || !isWeekend(t)) left--;
  }
  return dayKey(t);
}

function histogramOf(values: number[]): { value: number; count: number }[] {
  const m = new Map<number, number>();
  for (const v of values) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m.entries()].map(([value, count]) => ({ value, count })).sort((a, b) => a.value - b.value);
}

/** Drop weekend samples when we skip weekends, so zero-weekend days don't drag the forecast down. */
export function workingSamples(samples: number[], firstDay: string, skipWeekends = true): number[] {
  if (!skipWeekends) return samples;
  const start = Date.parse(dayKey(firstDay));
  return samples.filter((_, i) => !isWeekend(start + i * DAY_MS));
}

/** "How many items will we finish by targetDate?" */
export function forecastHowMany(samples: number[], opts: { today: string; targetDate: string; runs?: number; seed?: number; skipWeekends?: boolean }): ForecastHowManyResult {
  const runs = Math.min(Math.max(opts.runs ?? 10000, 100), 50000);
  const rnd = seededRandom(opts.seed ?? 42);
  const days = workingDaysBetween(opts.today, opts.targetDate, opts.skipWeekends ?? true);
  const results: number[] = [];
  for (let r = 0; r < runs; r++) {
    let total = 0;
    for (let d = 0; d < days; d++) total += samples.length ? samples[Math.floor(rnd() * samples.length)] : 0;
    results.push(total);
  }
  // For "how many", P85 means: 85% of runs finished AT LEAST this many → the 15th percentile
  return {
    mode: 'how_many',
    targetDate: dayKey(opts.targetDate),
    workingDays: days,
    p50: Math.floor(percentile(results, 50)),
    p85: Math.floor(percentile(results, 15)),
    p95: Math.floor(percentile(results, 5)),
    histogram: histogramOf(results),
    runs,
  };
}

/** "When will we finish N items?" */
export function forecastWhen(samples: number[], opts: { today: string; items: number; runs?: number; seed?: number; skipWeekends?: boolean; maxDays?: number }): ForecastWhenResult {
  const runs = Math.min(Math.max(opts.runs ?? 10000, 100), 50000);
  const maxDays = opts.maxDays ?? 730;
  const rnd = seededRandom(opts.seed ?? 42);
  const items = Math.max(0, Math.floor(opts.items));
  const impossible = samples.length === 0 || samples.every((s) => s === 0);
  const results: number[] = [];
  for (let r = 0; r < runs && !impossible; r++) {
    let done = 0;
    let d = 0;
    while (done < items && d < maxDays) {
      done += samples[Math.floor(rnd() * samples.length)];
      d++;
    }
    results.push(d);
  }
  const p = (q: number) => (impossible ? maxDays : Math.ceil(percentile(results, q)));
  const skip = opts.skipWeekends ?? true;
  return {
    mode: 'when',
    items,
    p50Days: p(50),
    p85Days: p(85),
    p95Days: p(95),
    p50Date: addWorkingDays(opts.today, p(50), skip),
    p85Date: addWorkingDays(opts.today, p(85), skip),
    p95Date: addWorkingDays(opts.today, p(95), skip),
    histogram: histogramOf(results),
    runs: impossible ? 0 : runs,
    impossible,
  };
}

export { round };
