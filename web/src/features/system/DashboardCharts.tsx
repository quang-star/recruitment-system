import { useState } from "react";

export type StatusSegment = {
  name: string;
  val: number;
  color: string;
  barClass: string;
};

function pct(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 100) : 0;
}

function roundedTopBarPath(x: number, y: number, w: number, h: number, r: number): string {
  const radius = Math.min(r, w / 2, h);
  const bottom = y + h;
  return [
    `M ${x} ${bottom}`,
    `L ${x} ${y + radius}`,
    `Q ${x} ${y} ${x + radius} ${y}`,
    `L ${x + w - radius} ${y}`,
    `Q ${x + w} ${y} ${x + w} ${y + radius}`,
    `L ${x + w} ${bottom}`,
    "Z"
  ].join(" ");
}

export function ApplicationStatusDonut({
  totalApps,
  segments
}: {
  totalApps: number;
  segments: StatusSegment[];
}) {
  const [hoveredName, setHoveredName] = useState<string | null>(null);
  const radius = 66;
  const circumference = 2 * Math.PI * radius;
  const activeSegments = segments.filter((segment) => segment.val > 0);
  const gap = activeSegments.length > 1 ? 2 : 0;
  const hoveredSegment = hoveredName ? segments.find((segment) => segment.name === hoveredName) ?? null : null;

  let cumulativeOffset = 0;

  return (
    <div className="grid gap-5 sm:grid-cols-[172px_1fr] items-center">
      <div className="relative mx-auto h-[172px] w-[172px] shrink-0">
        <svg viewBox="0 0 172 172" className="h-full w-full" role="img" aria-label="Biểu đồ phân bố trạng thái hồ sơ">
          <circle cx={86} cy={86} r={radius} fill="none" stroke="#f1f5f9" strokeWidth={18} />
          {totalApps > 0 &&
            activeSegments.map((seg) => {
              const segLen = (seg.val / totalApps) * circumference;
              const dash = Math.max(segLen - gap, 1.5);
              const offset = cumulativeOffset;
              cumulativeOffset += segLen;
              const isHovered = hoveredName === seg.name;
              return (
                <circle
                  key={seg.name}
                  cx={86}
                  cy={86}
                  r={radius}
                  fill="none"
                  stroke={seg.color}
                  strokeWidth={isHovered ? 21 : 18}
                  strokeDasharray={`${dash} ${circumference}`}
                  strokeDashoffset={-offset}
                  transform="rotate(-90 86 86)"
                  className="transition-all duration-150 cursor-pointer"
                  style={{ opacity: hoveredName && !isHovered ? 0.35 : 1 }}
                  onMouseEnter={() => setHoveredName(seg.name)}
                  onMouseLeave={() => setHoveredName(null)}
                />
              );
            })}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-4">
          {hoveredSegment ? (
            <>
              <strong className="text-2xl font-bold text-ink-900 tabular-nums-kpi leading-none">
                {hoveredSegment.val}
              </strong>
              <span className="mt-1 text-[11px] font-medium text-ink-600 truncate max-w-[100px]">
                {hoveredSegment.name}
              </span>
              <span className="text-[11px] tabular-nums-kpi text-ink-500">{pct(hoveredSegment.val, totalApps)}%</span>
            </>
          ) : (
            <>
              <strong className="text-2xl font-bold text-ink-900 tabular-nums-kpi leading-none">{totalApps}</strong>
              <span className="mt-1 text-xs font-medium text-ink-500">hồ sơ</span>
            </>
          )}
        </div>
      </div>

      <div className="space-y-2.5">
        {segments.map((seg) => {
          const rate = pct(seg.val, totalApps);
          const isHovered = hoveredName === seg.name;
          return (
            <div
              key={seg.name}
              className={`rounded-md px-1.5 py-0.5 transition-colors cursor-default ${
                isHovered ? "bg-slate-50" : ""
              }`}
              onMouseEnter={() => setHoveredName(seg.name)}
              onMouseLeave={() => setHoveredName(null)}
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="flex items-center gap-2 min-w-0">
                  <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ backgroundColor: seg.color }} />
                  <span className="font-medium text-ink-700 truncate">{seg.name}</span>
                </span>
                <span className="tabular-nums-kpi text-ink-600 whitespace-nowrap">
                  <strong className="font-semibold text-ink-900">{seg.val}</strong> ({rate}%)
                </span>
              </div>
              <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full rounded-full transition-all duration-150"
                  style={{ width: `${seg.val > 0 ? Math.max(rate, 4) : 0}%`, backgroundColor: seg.color }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function JobStatusBarChart({
  publishedJobs,
  draftJobs,
  closedJobs,
  totalJobs
}: {
  publishedJobs: number;
  draftJobs: number;
  closedJobs: number;
  totalJobs: number;
}) {
  const items = [
    { key: "published", label: "Đang đăng", value: publishedJobs, color: "#2d65f2", cx: 50 },
    { key: "draft", label: "Tin nháp", value: draftJobs, color: "#f59e0b", cx: 150 },
    { key: "closed", label: "Đã đóng", value: closedJobs, color: "#94a3b8", cx: 250 }
  ];
  const maxVal = Math.max(publishedJobs, draftJobs, closedJobs, 1);

  return (
    <div>
      <svg viewBox="0 0 300 148" className="w-full h-40" role="img" aria-label="Biểu đồ cơ cấu tin tuyển dụng">
        <line x1={12} y1={32} x2={288} y2={32} stroke="#e2e8f0" strokeDasharray="3 3" />
        <line x1={12} y1={82} x2={288} y2={82} stroke="#e2e8f0" strokeDasharray="3 3" />
        <line x1={12} y1={132} x2={288} y2={132} stroke="#cbd5e1" />

        {items.map((item) => {
          const x = item.cx - 22;
          if (item.value > 0) {
            const h = Math.max((item.value / maxVal) * 100, 10);
            const y = 132 - h;
            return (
              <g key={item.key}>
                <path d={roundedTopBarPath(x, y, 44, h, 6)} fill={item.color} />
                <text x={item.cx} y={y - 8} textAnchor="middle" fill="#0f172a" fontSize="13" fontWeight="600">
                  {item.value}
                </text>
              </g>
            );
          }
          return (
            <g key={item.key}>
              <path d={roundedTopBarPath(x, 128, 44, 4, 2)} fill="#e2e8f0" />
              <text x={item.cx} y={120} textAnchor="middle" fill="#94a3b8" fontSize="12" fontWeight="500">
                0
              </text>
            </g>
          );
        })}
      </svg>

      <div className="grid grid-cols-3 gap-2 pt-2 text-center">
        {items.map((item) => (
          <div key={item.key} className="space-y-0.5">
            <div className="inline-flex items-center justify-center gap-1.5 text-xs font-medium text-ink-700">
              <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: item.color }} />
              <span>{item.label}</span>
            </div>
            <span className="block text-[11px] tabular-nums-kpi text-ink-500">{pct(item.value, totalJobs)}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}
