import { useMemo, useRef, useState } from "react";
import { GridLines, TimeAxis } from "./LineChart";

// Palette catégorielle : définie dans lib/chartColors, ré-exportée pour les imports existants.
export { CATEGORICAL_COLORS } from "../lib/chartColors";

interface Series {
  id: string;
  label: string;
  color: string;
  points: { x: number; y: number }[];
}

interface MultiLineChartProps {
  series: Series[];
  height?: number;
  formatY?: (v: number) => string;
}

export default function MultiLineChart({ series, height = 140, formatY }: MultiLineChartProps) {
  const [hoverX, setHoverX] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  const nonEmpty = series.filter((s) => s.points.length > 0);
  const allPoints = nonEmpty.flatMap((s) => s.points);

  if (allPoints.length < 2) {
    return (
      <div style={{ height }} className="flex items-center justify-center text-xs text-slate-500">
        Pas encore assez de données
      </div>
    );
  }

  const width = 600;
  const padding = 4;
  const xs = allPoints.map((p) => p.x);
  const ys = allPoints.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const maxY = Math.max(...ys, 1);

  const scaleX = (x: number) => padding + ((x - minX) / (maxX - minX || 1)) * (width - 2 * padding);
  const scaleY = (y: number) => height - padding - (y / maxY) * (height - 2 * padding);

  function pathFor(points: { x: number; y: number }[]): string {
    return points.map((p, i) => `${i === 0 ? "M" : "L"} ${scaleX(p.x).toFixed(1)} ${scaleY(p.y).toFixed(1)}`).join(" ");
  }

  function nearestX(clientX: number): number | null {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    const ratio = (clientX - rect.left) / rect.width;
    const targetX = minX + ratio * (maxX - minX);
    let nearest: number | null = null;
    let bestDist = Infinity;
    for (const x of xs) {
      const dist = Math.abs(x - targetX);
      if (dist < bestDist) {
        bestDist = dist;
        nearest = x;
      }
    }
    return nearest;
  }

  const hoverEntries =
    hoverX === null
      ? []
      : nonEmpty
          .map((s) => {
            const point = s.points.reduce((best, p) =>
              Math.abs(p.x - hoverX) < Math.abs(best.x - hoverX) ? p : best,
            );
            return { label: s.label, color: s.color, value: point.y };
          })
          .filter((e) => Number.isFinite(e.value));

  return (
    <div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${width} ${height}`}
        className="w-full cursor-crosshair"
        style={{ height }}
        preserveAspectRatio="none"
        onMouseMove={(e) => setHoverX(nearestX(e.clientX))}
        onMouseLeave={() => setHoverX(null)}
      >
        <GridLines width={width} height={height} />
        {hoverX !== null && (
          <line
            x1={scaleX(hoverX)}
            x2={scaleX(hoverX)}
            y1={padding}
            y2={height - padding}
            className="stroke-slate-600"
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
        )}
        {nonEmpty.map((s) => (
          <path
            key={s.id}
            d={pathFor(s.points)}
            fill="none"
            stroke={s.color}
            strokeWidth={1.75}
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
      <TimeAxis minX={minX} maxX={maxX} />

      <div className="mt-2.5 min-h-[18px]">
        {hoverX !== null && hoverEntries.length > 0 ? (
          <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-[11.5px]">
            <span className="font-mono text-slate-500">{new Date(hoverX).toLocaleTimeString()}</span>
            {hoverEntries.map((e) => (
              <span key={e.label} className="text-slate-400">
                <span className="mr-1.5 inline-block h-2 w-2 rounded-sm align-middle" style={{ background: e.color }} />
                {e.label} <span className="font-mono text-slate-200">{formatY ? formatY(e.value) : e.value.toFixed(1)}</span>
              </span>
            ))}
          </div>
        ) : (
          nonEmpty.length > 1 && (
            <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-[11.5px] text-slate-400">
              {nonEmpty.map((s) => (
                <span key={s.id}>
                  <span className="mr-1.5 inline-block h-2 w-2 rounded-sm align-middle" style={{ background: s.color }} />
                  {s.label}
                </span>
              ))}
            </div>
          )
        )}
      </div>
    </div>
  );
}
