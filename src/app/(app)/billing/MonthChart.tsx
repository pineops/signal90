import { agencyDayKey } from "@/domain/time/agency-time";
import { dollars } from "@/ui/components/PayLabel";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Billed by month for the last 12 months: one series, so no legend. Each month's amount is in the list under the bars
 * as text too, not only on hover (WCAG 1.3.1).
 */
export function MonthChart({ byMonth, now }: Readonly<{ byMonth: Array<{ month: string; earnedCents: number }>; now: Date }>) {
  const [y, m] = agencyDayKey(now).split("-").map(Number);
  const months = Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 12 + i, 1));
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    return { key, label: MONTHS[d.getUTCMonth()], year: d.getUTCFullYear(), cents: byMonth.find((b) => b.month === key)?.earnedCents ?? 0 };
  });
  const max = Math.max(1, ...months.map((x) => x.cents));
  const top = months.reduce((a, b) => (b.cents > a.cents ? b : a), months[0]);
  const highest = top.cents ? `, highest ${dollars(top.cents)} in ${top.label} ${top.year}` : ", nothing billed yet";
  return (
    <figure className="m-0 flex flex-col gap-2">
      <div
        role="img"
        aria-label={`Billed by month for the last 12 months${highest}`}
        className="flex h-36 items-end gap-0.5 border-b border-line md:h-44"
      >
        {months.map((x) => (
          <div key={x.key} title={`${x.label} ${x.year}: ${dollars(x.cents)}`} className="group flex h-full flex-1 flex-col justify-end px-px hover:bg-subtle">
            {x.cents > 0 ? <div className="mx-auto w-full max-w-10 rounded-t-xs bg-accent group-hover:bg-accent-hover" style={{ height: `${Math.max(2, (x.cents / max) * 100)}%` }} /> : null}
          </div>
        ))}
      </div>
      <div aria-hidden className="flex gap-0.5">
        {months.map((x) => (
          <span key={x.key} className="flex-1 text-center text-micro text-muted">
            {x.label[0]}
          </span>
        ))}
      </div>
      <details className="text-sm">
        <summary className="min-h-11 cursor-pointer py-2.5 font-semibold text-link">Monthly totals</summary>
        <ul className="m-0 grid list-none grid-cols-2 gap-x-4 gap-y-1 p-0 sm:grid-cols-3" data-numeric>
          {months.map((x) => (
            <li key={x.key}>
              {x.label} {x.year}: {dollars(x.cents)}
            </li>
          ))}
        </ul>
      </details>
      <figcaption className="text-xs text-muted">
        {months[0].label} {months[0].year} to {months[11].label} {months[11].year}. The table below lists every invoice.
      </figcaption>
    </figure>
  );
}
