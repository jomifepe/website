import type { ProgressPoint } from "./running-progress";

// Work in tenths so small changes and negative results keep distinct grid labels.
function getScale(values: number[]) {
  const min = Math.round(Math.min(...values) * 10);
  const max = Math.round(Math.max(...values) * 10);
  const interval = Math.max(1, Math.ceil((max - min) / 4));
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 150, 200, 300, 450, 600].find((n) => n >= interval) ?? interval;
  let low = Math.floor(min / step) * step;
  let high = Math.ceil(max / step) * step;
  if (high - low < 2 * step) {
    low -= step;
    high += step;
  }
  const position = (value: number) => (100 * (high - value)) / (high - low);
  const ticks = [];
  for (let value = low; value <= high; value += step) {
    ticks.push({ value: value / 10, y: position(value) });
  }
  return { ticks, y: (value: number) => position(Math.round(value * 10)) };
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

export function plotRuns(points: (ProgressPoint | null)[]) {
  const values = points.flatMap((point) => (point ? [point.value] : []));
  if (!values.length) return;
  const { ticks, y } = getScale(values);
  const heights = points.map((point) => (point ? y(point.value) : undefined));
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
