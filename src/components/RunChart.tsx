import { useId, useState, type KeyboardEvent, type PointerEvent } from "react";

import { plotRuns } from "~/lib/run-chart";
import {
  formatRunDate,
  formatRunValue,
  STEP_WEEKS,
  WINDOW_WEEKS,
  type ProgressPoint,
  type RunningMetric,
} from "~/lib/running-progress";
import { cn } from "~/lib/utils";

type ChartData = {
  metric: RunningMetric;
  points: (ProgressPoint | null)[];
};

const labels = { pace: "pace at similar heart rates", heartRate: "heart rate at similar paces" };
const colors = { pace: "text-orange-600 dark:text-orange-400", heartRate: "text-teal-700 dark:text-teal-400" };

type TrendLineProps = {
  plot: NonNullable<ReturnType<typeof plotRuns>>;
  metric: ChartData["metric"];
  cursor: number;
  compact?: boolean;
  inspecting?: boolean;
};

function TrendLine(props: TrendLineProps) {
  const { plot, metric, cursor, compact, inspecting } = props;
  const gradient = useId();
  return (
    <svg aria-hidden className={cn("absolute inset-0 size-full overflow-visible", colors[metric])}>
      <defs>
        <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="100" gradientUnits="userSpaceOnUse">
          <stop stopColor="currentColor" stopOpacity="0.22" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="overflow-visible">
        <path d={plot.area} fill={`url(#${gradient})`} />
        <path
          d={plot.line}
          vectorEffect="non-scaling-stroke"
          stroke="currentColor"
          strokeWidth={compact ? 2 : 2.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
      </svg>
      {plot.samples.map(({ index, x, y, isolated }) => {
        const active = index === cursor;
        if (!active && !isolated) return null;
        return (
          <g key={index}>
            {active && inspecting && (
              <line x1={`${x}%`} x2={`${x}%`} y1="0" y2="100%" stroke="currentColor" strokeDasharray="3 3" />
            )}
            {active && <circle cx={`${x}%`} cy={`${y}%`} r={compact ? 6 : 10} fill="currentColor" opacity=".18" />}
            <circle
              cx={`${x}%`}
              cy={`${y}%`}
              r={active ? 4.5 : 3}
              fill="currentColor"
              stroke="var(--background)"
              strokeWidth="1.5"
            />
          </g>
        );
      })}
    </svg>
  );
}

export function RunSparkline(props: ChartData) {
  const { points, metric } = props;
  const plot = plotRuns(points);
  if (!plot) return null;
  return (
    <span className="relative block h-12 ml-0.5 mr-1.5 my-2">
      <TrendLine plot={plot} metric={metric} cursor={points.length - 1} compact />
    </span>
  );
}

function DateAxis(props: { through: string; span: number }) {
  const { through, span } = props;
  return (
    <div className="relative mt-5 flex justify-between whitespace-nowrap">
      <span>{formatRunDate(through, span)}</span>
      {[0.25, 0.5, 0.75].map((at) => (
        <span
          key={at}
          style={{ left: `${at * 100}%` }}
          className={cn("absolute hidden -translate-x-1/2", at === 0.5 ? "min-[420px]:block" : "sm:block")}
        >
          {formatRunDate(through, (1 - at) * span, span < 52 || at !== 0.5)}
        </span>
      ))}
      <span>{formatRunDate(through, 0)}</span>
    </div>
  );
}

function reading(point: ProgressPoint, metric: RunningMetric) {
  return `${formatRunValue(metric, point.value)} · ${point.count} runs · ${point.bands} bands`;
}

export function RunChart(props: ChartData & { through: string }) {
  const { metric, points, through } = props;
  const [selected, setSelected] = useState<number>();
  const plot = plotRuns(points);
  if (!plot) return null;

  const last = points.length - 1;
  const cursor = selected ?? last;
  const active = points[cursor];
  const date = formatRunDate(through, (last - cursor) * STEP_WEEKS);
  const period = `${WINDOW_WEEKS} weeks ending ${date}`;
  const description = active ? `${period} · ${reading(active, metric)}` : `${period} · No matching data`;
  const focusX = (cursor / Math.max(1, last)) * 100;

  const inspect = (event: PointerEvent<HTMLDivElement>) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const index = Math.round(((event.clientX - left) / width) * last);
    setSelected(Math.max(0, Math.min(last, index)));
  };

  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    switch (event.key) {
      case "Home":
        setSelected(0);
        break;
      case "End":
        setSelected(last);
        break;
      case "ArrowUp":
      case "ArrowRight":
        setSelected(Math.min(cursor + 1, last));
        break;
      case "ArrowDown":
      case "ArrowLeft":
        setSelected(Math.max(cursor - 1, 0));
        break;
      case "Escape":
        setSelected(undefined);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  return (
    <div className="ml-10 mr-2 mt-8 mb-4 text-xs sm:text-[13px] leading-5 text-foreground-muted">
      <div
        role="slider"
        tabIndex={0}
        aria-label={`Inspect ${WINDOW_WEEKS}-week ${labels[metric]} by end date`}
        aria-valuemin={1}
        aria-valuemax={points.length}
        aria-valuenow={cursor + 1}
        aria-valuetext={description}
        onKeyDown={navigate}
        onFocus={() => setSelected((value) => value ?? last)}
        onBlur={() => setSelected(undefined)}
        onPointerMove={inspect}
        onPointerDown={inspect}
        onPointerCancel={() => setSelected(undefined)}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") setSelected(undefined);
        }}
        className="relative h-40 sm:h-48 touch-pan-y cursor-crosshair select-none outline-offset-4 focus-visible:outline-2 focus-visible:outline-orange-500"
      >
        {plot.ticks.map((tick) => (
          <div
            key={tick.value}
            className={cn(
              "absolute w-full border-t",
              tick.value === 0 ? "border-foreground/40" : "border-dashed border-foreground/13",
            )}
            style={{ top: `${tick.y}%` }}
          >
            <span className="absolute right-full -translate-y-1/2 pr-3">
              {tick.value > 0 && "+"}
              {tick.value}
            </span>
          </div>
        ))}
        <TrendLine plot={plot} metric={metric} cursor={cursor} inspecting={selected !== undefined} />
        {selected !== undefined && (
          <div
            aria-hidden
            className={cn(
              "pointer-events-none absolute w-max max-w-full rounded-xl border bg-popover px-4 py-3 text-popover-foreground shadow-sm",
              (plot.samples.find((sample) => sample.index === cursor)?.y ?? 100) > 50 ? "top-0" : "bottom-0",
            )}
            style={{ left: `${focusX}%`, transform: `translateX(-${focusX}%)` }}
          >
            <div className="font-medium">{period}</div>
            {active ? (
              <>
                <div>{formatRunValue(metric, active.value)}</div>
                <div className="text-foreground-muted">
                  {active.count} runs · {active.bands} bands
                </div>
              </>
            ) : (
              <div>No matching data</div>
            )}
          </div>
        )}
      </div>
      <DateAxis through={through} span={last * STEP_WEEKS} />
    </div>
  );
}
