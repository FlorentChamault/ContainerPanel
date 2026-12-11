import { useId } from "react";
import { CHART } from "../lib/chartColors";

interface LineChartProps {
  points: { x: number; y: number }[];
  height?: number;
  color?: string;
  /** Affiche la grille pointillée + l'axe des temps (désactivé pour les sparklines). */
  axis?: boolean;
  /** Borne haute fixe de l'axe Y (ex. 100 pour des pourcentages) ; sinon max des données. */
  maxY?: number;
}

// Petit graphique SVG fait maison — pas de dépendance de charting pour un
// besoin aussi simple (une série temporelle par graphique).
export default function LineChart({ points, height = 120, color = CHART.cpu, axis = true, maxY: fixedMaxY }: LineChartProps) {
  const gradientId = useId();

  if (points.length < 2) {
    return (
      <div style={{ height }} className="flex items-center justify-center text-xs text-slate-500">
        {axis ? "Pas encore assez de données" : ""}
      </div>
    );
  }

  const width = 600;
  const padding = 4;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const maxY = fixedMaxY ?? Math.max(...ys, 1);

  const scaleX = (x: number) => padding + ((x - minX) / (maxX - minX || 1)) * (width - 2 * padding);
  const scaleY = (y: number) => height - padding - (Math.min(y, maxY) / (maxY || 1)) * (height - 2 * padding);

  const linePath = points.map((p, i) => `${i === 0 ? "M" : "L"} ${scaleX(p.x).toFixed(1)} ${scaleY(p.y).toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L ${scaleX(maxX).toFixed(1)} ${height} L ${scaleX(minX).toFixed(1)} ${height} Z`;

  return (
    <div>
      <svg viewBox={`0 0 ${width} ${height}`} className="block w-full" style={{ height }} preserveAspectRatio="none">
        <defs>
          <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor={color} stopOpacity={axis ? 0.25 : 0.18} />
            <stop offset="1" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        {axis && <GridLines width={width} height={height} />}
        <path d={areaPath} fill={`url(#${gradientId})`} />
        <path d={linePath} fill="none" stroke={color} strokeWidth={axis ? 1.75 : 1.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
      {axis && <TimeAxis minX={minX} maxX={maxX} />}
    </div>
  );
}

export function GridLines({ width, height }: { width: number; height: number }) {
  return (
    <>
      {[0.25, 0.5, 0.75].map((f) => (
        <line
          key={f}
          x1={0}
          x2={width}
          y1={height * f}
          y2={height * f}
          className="stroke-slate-800"
          strokeWidth={1}
          strokeDasharray="3 4"
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </>
  );
}

/** 5 graduations horaires régulières entre le premier et le dernier point. */
export function TimeAxis({ minX, maxX }: { minX: number; maxX: number }) {
  const ticks = Array.from({ length: 5 }, (_, i) => minX + ((maxX - minX) * i) / 4);
  // Sur une courte période (début d'historique), les minutes seules se répéteraient.
  const withSeconds = maxX - minX < 10 * 60 * 1000;
  const format = (t: number) =>
    new Date(t).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: withSeconds ? "2-digit" : undefined,
      hourCycle: "h23",
    });
  return (
    <div className="mt-1.5 flex justify-between font-mono text-[10px] text-slate-500">
      {ticks.map((t, i) => (
        <span key={i}>{format(t)}</span>
      ))}
    </div>
  );
}
