import { useState } from "react";
import { TbArrowsDiagonal, TbMountain } from "react-icons/tb";

import { RunChart, RunSparkline } from "~/components/RunChart";
import { Card } from "~/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "~/components/ui/dialog";
import { formatMovingTime } from "~/lib/format";
import {
  formatRunValue,
  MIN_RUN_MINUTES,
  MIN_RUNS,
  MIN_ZONE_MINUTES,
  RANGES,
  selectComparison,
  WINDOW_WEEKS,
  type ProgressRange,
  type ProgressReport,
  type ProgressPoint,
} from "~/lib/running-progress";
import { cn } from "~/lib/utils";

const metrics = [
  { id: "pace", label: "Zone 2 pace", unit: "/km" },
  { id: "efficiency", label: "Efficiency", unit: "m/beat" },
] as const;
type Metric = (typeof metrics)[number];
type RangeProps = {
  weeks: ProgressRange;
  onChange: (weeks: ProgressRange) => void;
};

function TimeRange(props: RangeProps) {
  const { weeks, onChange } = props;
  return (
    <div role="group" aria-label="Time range" className="grid w-full max-w-48 grid-cols-4 text-xs font-medium">
      {RANGES.map((span) => (
        <button
          key={span}
          type="button"
          aria-pressed={weeks === span}
          aria-label={span === "all" ? "All history" : `${span} weeks`}
          onClick={() => onChange(span)}
          className="group min-h-11 min-w-0 cursor-pointer rounded-md text-foreground-muted hover:text-foreground aria-pressed:text-foreground focus-visible:outline-2 focus-visible:outline-foreground"
        >
          <span className="block rounded-md py-1.5 group-aria-pressed:bg-foreground/10 group-hover:bg-foreground/6 motion-safe:transition motion-safe:group-hover:-translate-y-px motion-safe:group-active:translate-y-px">
            {span === "all" ? "All" : `${span}w`}
          </span>
        </button>
      ))}
    </div>
  );
}

type SummaryProps = {
  metric: Metric;
  earlier?: ProgressPoint | null;
  recent?: ProgressPoint | null;
};

function Change(props: { metric: Metric["id"]; earlier: number; recent: number }) {
  const { metric, earlier, recent } = props;
  const difference = recent - earlier;
  const sign = difference > 0 ? "+" : "";
  const delta = metric === "pace" ? `${difference}s` : `${((difference / earlier) * 100).toFixed(1)}%`;
  const improved = metric === "pace" ? difference < 0 : difference > 0;
  return (
    <span
      className={cn("text-xs font-medium text-foreground-muted", improved && "text-emerald-700 dark:text-emerald-400")}
    >
      <span className="sr-only">Change from the first {WINDOW_WEEKS} weeks </span>
      {sign}
      {delta.replace("-", "−")}
    </span>
  );
}

function Reading(props: SummaryProps) {
  const { metric, earlier, recent } = props;
  const { id, unit } = metric;
  const current = recent?.[id];
  const previous = earlier?.[id];
  return (
    <span className="flex items-baseline flex-wrap gap-x-1 tracking-tight">
      <span className="sr-only">Last {WINDOW_WEEKS} weeks</span>
      <span className="text-[22px] font-medium leading-8">{current ? formatRunValue(id, current) : "—"}</span>
      <span className="text-xs text-foreground-muted max-[365px]:order-last max-[365px]:basis-full">{unit}</span>
      {current && previous && (
        <span className="ml-auto">
          <Change metric={id} earlier={previous} recent={current} />
        </span>
      )}
    </span>
  );
}

function ComparisonTable(props: SummaryProps) {
  const { earlier, recent, metric } = props;
  const pace = metric.id === "pace";
  const labels = pace ? ["period", "runs", "in zone", "bpm", "min/km"] : ["period", "runs", "min/km", "bpm", "m/beat"];
  return (
    <table className="w-full text-right text-xs sm:text-sm">
      <caption className="sr-only">
        First and last {WINDOW_WEEKS} weeks for {metric.label}
      </caption>
      <thead className="text-foreground-muted">
        <tr>
          {labels.map((label) => (
            <th scope="col" key={label} className="font-normal first:text-left pb-2">
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {[earlier, recent].map((point, i) => (
          <tr key={i} className="border-t border-foreground/10">
            <th scope="row" className="text-left font-normal py-2">
              {i === 0 ? "first" : "last"} {WINDOW_WEEKS}w
            </th>
            <td>{point?.count ?? "—"}</td>
            {pace && <td>{point?.zoneSeconds ? formatMovingTime(point.zoneSeconds) : "—"}</td>}
            {!pace && <td>{point ? formatRunValue("pace", point.pace) : "—"}</td>}
            <td>{point?.heartRate ?? "—"}</td>
            <td className="font-semibold">{point ? formatRunValue(metric.id, point[metric.id]) : "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

type DetailsProps = RangeProps & { report: ProgressReport; metric: Metric };

function ProgressDetails(props: DetailsProps) {
  const { report, metric, weeks, onChange } = props;
  const [flatOnly, setFlatOnly] = useState(false);
  const selected = selectComparison({ report, metric: metric.id, weeks, flatOnly });
  const { earlier, recent } = selected ?? {};
  const { zone } = report;
  const missingData =
    metric.id === "pace"
      ? `Each ${WINDOW_WEEKS}-week period needs ${MIN_ZONE_MINUTES} minutes in Zone 2 across at least ${MIN_RUNS} runs.`
      : `Each ${WINDOW_WEEKS}-week period needs at least ${MIN_RUNS} runs with heart rate data.`;

  return (
    <>
      <DialogTitle className="pr-10">{metric.label}</DialogTitle>
      <DialogDescription className="mt-2 text-sm text-foreground-muted">
        {metric.id === "pace" && zone && (
          <>
            Average pace while moving at{" "}
            <span className="whitespace-nowrap">
              {zone.min}–{zone.max} bpm
            </span>
            . Each point combines only the time and distance in that range over {WINDOW_WEEKS} weeks.
          </>
        )}
        {metric.id === "efficiency" && (
          <>
            Median distance per heartbeat over {WINDOW_WEEKS} weeks, using each run’s moving speed and average heart
            rate. Runs must last at least {MIN_RUN_MINUTES} minutes.
          </>
        )}
        {selected?.points.includes(null) && " Gaps mark periods with too few comparable runs."}
      </DialogDescription>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4">
        <TimeRange weeks={weeks} onChange={onChange} />
        <label className="flex min-h-11 cursor-pointer items-center gap-2 text-[13px]">
          <input
            type="checkbox"
            checked={flatOnly}
            className="size-4 accent-foreground"
            onChange={(event) => setFlatOnly(event.target.checked)}
          />
          <TbMountain aria-hidden size={16} />≤ 10 m climb/km
        </label>
      </div>
      {selected && (
        <RunChart key={`${weeks}-${flatOnly}`} points={selected.points} metric={metric.id} through={report.through} />
      )}
      <div aria-live="polite">
        {(!earlier || !recent) && <p className="my-4 text-sm text-foreground-muted">{missingData}</p>}
        {selected && <ComparisonTable metric={metric} earlier={earlier} recent={recent} />}
      </div>
    </>
  );
}

export function RunningProgress(props: { report: ProgressReport }) {
  const { report } = props;
  const [weeks, setWeeks] = useState<ProgressRange>(52);
  if (!report.series.length) return null;
  return (
    <Card className="card min-w-0 overflow-hidden tabular-nums">
      <h2 className="sr-only">Running progress</h2>
      <div className="grid grid-cols-2 divide-x divide-border md:grid-cols-1 md:divide-x-0 md:divide-y">
        {metrics.map((metric) => {
          const selected = selectComparison({ report, metric: metric.id, weeks, flatOnly: false });
          return (
            <Dialog key={metric.id}>
              <DialogTrigger asChild>
                <button
                  type="button"
                  className="group flex min-w-0 flex-col gap-1 py-4 px-3 min-[380px]:px-4 cursor-pointer text-left hover:bg-foreground/4 active:bg-foreground/7 focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-foreground motion-safe:transition-colors"
                >
                  <span className="flex items-center justify-between text-sm font-medium max-[360px]:text-[13px]">
                    {metric.label}
                    <TbArrowsDiagonal
                      size={14}
                      aria-hidden
                      className="shrink-0 text-foreground/45 group-hover:text-foreground motion-safe:transition motion-safe:group-hover:scale-110"
                    />
                  </span>
                  <Reading metric={metric} earlier={selected?.earlier} recent={selected?.recent} />
                  {selected ? (
                    <RunSparkline points={selected.points} metric={metric.id} />
                  ) : (
                    <span className="my-2 flex h-12 items-center text-xs text-foreground-muted">Not enough data</span>
                  )}
                </button>
              </DialogTrigger>
              <DialogContent className="max-w-2xl max-h-[90dvh] overflow-y-auto p-4 sm:p-6 tabular-nums">
                <ProgressDetails report={report} metric={metric} weeks={weeks} onChange={setWeeks} />
              </DialogContent>
            </Dialog>
          );
        })}
      </div>
      <div className="flex justify-center border-t border-border py-1">
        <TimeRange weeks={weeks} onChange={setWeeks} />
      </div>
    </Card>
  );
}
