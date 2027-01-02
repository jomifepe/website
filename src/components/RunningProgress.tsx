import { useState } from "react";
import { TbArrowsDiagonal, TbMountain } from "react-icons/tb";

import { RunChart, RunSparkline } from "~/components/RunChart";
import { Card } from "~/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "~/components/ui/dialog";
import {
  formatRunValue,
  runValueLabel,
  formatRunDate,
  MIN_RUNS,
  STEP_WEEKS,
  RANGES,
  selectComparison,
  WINDOW_WEEKS,
  type ProgressRange,
  type ProgressReport,
  type ProgressPoint,
} from "~/lib/running-progress";

const metrics = [
  { id: "pace", label: "Pace at similar HR", band: "5 bpm", unit: "s/km" },
  { id: "heartRate", label: "HR at similar pace", band: "15 s/km", unit: "bpm" },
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

function Reading(props: { metric: Metric; point?: ProgressPoint | null }) {
  const { metric, point } = props;
  if (!point) return <span className="text-[22px] leading-8">—</span>;
  return (
    <span className="flex items-baseline flex-wrap gap-x-1 tracking-tight">
      <span className="sr-only">Last {WINDOW_WEEKS} weeks compared with 2024–25 </span>
      <span className="text-[22px] font-medium leading-8">{Math.abs(point.value)}</span>
      <span className="text-xs text-foreground-muted">{runValueLabel(metric.id, point.value)}</span>
    </span>
  );
}

type DetailsProps = RangeProps & { report: ProgressReport; metric: Metric };

function ProgressDetails(props: DetailsProps) {
  const { report, metric, weeks, onChange } = props;
  const [flatOnly, setFlatOnly] = useState(false);
  const selected = selectComparison({ report, metric: metric.id, weeks, flatOnly });

  return (
    <>
      <DialogTitle className="pr-10">
        {metric.label} ({metric.unit})
      </DialogTitle>
      <DialogDescription className="mt-2 text-sm text-foreground-muted">
        Each point compares the previous {WINDOW_WEEKS} weeks with your 2024–25 medians in matching {metric.band} bands.
        Higher is better. Each run counts once, using steady, nearly flat five-minute stretches after a 10-minute
        warm-up.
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
        {selected && (
          <table className="w-full text-right text-xs sm:text-sm">
            <caption className="sr-only">First and last readings for {metric.label}</caption>
            <thead className="text-foreground-muted">
              <tr>
                {["Ending", "Runs", "Bands", "vs 2024–25"].map((label) => (
                  <th scope="col" key={label} className="font-normal first:text-left pb-2">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[selected.earlier, selected.recent].map((point, i) => (
                <tr key={i} className="border-t border-foreground/10">
                  <th scope="row" className="text-left font-normal py-2">
                    {formatRunDate(report.through, i === 0 ? (selected.points.length - 1) * STEP_WEEKS : 0)}
                  </th>
                  <td>{point?.count ?? "—"}</td>
                  <td>{point?.bands ?? "—"}</td>
                  <td className="font-medium">{point ? formatRunValue(metric.id, point.value) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {(!selected?.earlier || !selected.recent) && (
          <p className="my-4 text-sm text-foreground-muted">
            Each point needs at least {MIN_RUNS} runs across two or more bands.
          </p>
        )}
      </div>
    </>
  );
}

export function RunningProgress(props: { report: ProgressReport }) {
  const { report } = props;
  const [weeks, setWeeks] = useState<ProgressRange>("all");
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
                  <span className="flex items-center justify-between gap-1 text-[13px] font-medium tracking-tight max-[365px]:text-xs">
                    {metric.label}
                    <TbArrowsDiagonal
                      size={14}
                      aria-hidden
                      className="shrink-0 text-foreground/45 group-hover:text-foreground motion-safe:transition motion-safe:group-hover:scale-110"
                    />
                  </span>
                  <Reading metric={metric} point={selected?.recent} />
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
      <div className="flex flex-col items-center border-t border-border pt-2 pb-1">
        <span className="text-[11px] text-foreground-muted">{WINDOW_WEEKS}w median vs 2024–25</span>
        <TimeRange weeks={weeks} onChange={setWeeks} />
      </div>
    </Card>
  );
}
