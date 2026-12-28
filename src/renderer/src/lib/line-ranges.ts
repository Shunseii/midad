/** A line note's lines on the page, inclusive. */
export interface LineRange {
  id: string;
  from: number;
  to: number;
}

export type Lane = 1 | 2;

/**
 * Ranges that overlap, drawn together in the margin: in two lanes (shorter ranges beside the
 * numbers, longer ones outside them), or, when a line would need a third lane, as one merged rail.
 */
export type RangeCluster =
  | { kind: "lanes"; from: number; to: number; ranges: { range: LineRange; lane: Lane }[] }
  | { kind: "merged"; from: number; to: number; ranges: LineRange[] };

const overlaps = (a: LineRange, b: LineRange) => a.from <= b.to && b.from <= a.to;

const length = (r: LineRange) => r.to - r.from;

/** First line first; a longer range before a shorter one starting on the same line. */
export const byFirstLine = (a: { from: number; to: number }, b: { from: number; to: number }) => a.from - b.from || b.to - a.to;

const clustersOf = (ranges: LineRange[]): LineRange[][] => {
  const clusters: { to: number; ranges: LineRange[] }[] = [];
  for (const range of [...ranges].sort(byFirstLine)) {
    const last = clusters.at(-1);
    if (last && range.from <= last.to) {
      last.ranges.push(range);
      last.to = Math.max(last.to, range.to);
    } else clusters.push({ to: range.to, ranges: [range] });
  }
  return clusters.map((c) => c.ranges);
};

const assignLanes = (ranges: LineRange[]): { range: LineRange; lane: Lane }[] | null => {
  const placed: { range: LineRange; lane: Lane }[] = [];
  const shortestFirst = [...ranges].sort((a, b) => length(a) - length(b) || a.from - b.from);
  for (const range of shortestFirst) {
    const free = ([1, 2] as const).find((lane) => !placed.some((p) => p.lane === lane && overlaps(p.range, range)));
    if (!free) return null;
    placed.push({ range, lane: free });
  }
  return placed.sort((a, b) => byFirstLine(a.range, b.range));
};

export const layoutRanges = (ranges: LineRange[]): RangeCluster[] =>
  clustersOf(ranges).map((cluster) => {
    const from = Math.min(...cluster.map((r) => r.from));
    const to = Math.max(...cluster.map((r) => r.to));
    const lanes = assignLanes(cluster);
    return lanes ? { kind: "lanes", from, to, ranges: lanes } : { kind: "merged", from, to, ranges: [...cluster].sort(byFirstLine) };
  });

/** Whether any cluster reaches past lane 1, so the word-note marks move further out. */
export const usesOuterLane = (clusters: RangeCluster[]) => clusters.some((c) => c.kind === "merged" || c.ranges.some((r) => r.lane === 2));

export const rangesOf = (cluster: RangeCluster): LineRange[] => (cluster.kind === "lanes" ? cluster.ranges.map((p) => p.range) : cluster.ranges);
