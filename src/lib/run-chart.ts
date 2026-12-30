import type { ProgressPoint, RunningMetric } from "./running-progress";

// Use whole seconds, beats or hundredths of a meter so two ticks never round to the same label.
function getScale(values: number[], metric: RunningMetric) {
  const scale = metric === "efficiency" ? 100 : 1;
  const min = Math.round(Math.min(...values) * scale);
  const max = Math.round(Math.max(...values) * scale);
  const interval = Math.max(1, Math.ceil((max - min) / 4));
  const paceSteps = [1, 2, 3, 5, 10, 15, 20, 30, 45, 60, 90, 120];
  const step = metric === "pace" ? (paceSteps.find((n) => n >= interval) ?? interval) : interval;
  let low = Math.floor(min / step) * step;
  let high = Math.ceil(max / step) * step;
  if (high - low < 2 * step) {
    low = Math.max(0, low - step);
    high += step;
  }
  const position = (value: number) => {
    const fraction = (value - low) / (high - low);
    return (metric === "pace" ? fraction : 1 - fraction) * 100;
  };
  const ticks = [];
  for (let value = low; value <= high; value += step) {
    ticks.push({ value: value / scale, y: position(value) });
  }
  return { ticks, y: (value: number) => position(Math.round(value * scale)) };
}

// A horizontal tangent at each turning point keeps the curve within the observed values.
function slope(before: number | undefined, current: number, after: number | undefined) {
  if (before === undefined) return (after ?? current) - current;
  if (after === undefined) return current - before;
  const incoming = current - before;
  const outgoing = after - current;
  if (incoming * outgoing <= 0) return 0;
  return Math.sign(incoming) * Math.min(Math.abs(incoming), Math.abs(outgoing));
}

export function plotRuns(points: (ProgressPoint | null)[], metric: RunningMetric) {
  const values = points.flatMap((point) => (point ? [point[metric]] : []));
  if (!values.length) return;
  const { ticks, y } = getScale(values, metric);
  const heights = points.map((point) => (point ? y(point[metric]) : undefined));
  const step = 100 / Math.max(1, points.length - 1);
  const samples = [];
  let line = "";
  let area = "";
  let start = 0;
  for (const [index, height] of heights.entries()) {
    if (height === undefined) continue;
    const x = index * step;
    const prev = heights[index - 1];
    const next = heights[index + 1];
    samples.push({ index, x, y: height, isolated: prev === undefined && next === undefined });
    let command = `M${x} ${height} `;
    if (prev === undefined) {
      start = x;
    } else {
      const from = prev + slope(heights[index - 2], prev, height) / 3;
      const to = height - slope(prev, height, next) / 3;
      command = `C${x - (2 * step) / 3} ${from} ${x - step / 3} ${to} ${x} ${height} `;
    }
    line += command;
    area += command;
    // Close the fill at each gap so it never spans a period without comparable runs.
    if (next === undefined) area += `L${x} 100 L${start} 100 Z `;
  }
  return { ticks, samples, line, area };
}
