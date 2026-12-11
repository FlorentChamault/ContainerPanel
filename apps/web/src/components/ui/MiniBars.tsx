/**
 * Mini-barres (24 derniers points) pour les colonnes CPU / mémoire des lignes de service.
 * Échelle relative au pic de la série (`floor` évite qu'un service à 0,3 % remplisse la hauteur) ;
 * les barres récentes sont plus opaques. Décoratif : la valeur courante est affichée en texte à côté.
 */
export function MiniBars({ values, color, floor = 0, height = 14 }: { values: number[]; color: string; floor?: number; height?: number }) {
  if (values.length === 0) return null;
  const width = 100;
  const gap = 1.5;
  const max = Math.max(floor, ...values) || 1;
  const n = values.length;
  const bw = (width - gap * (n - 1)) / n;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="mt-1 block w-full max-w-[96px]" style={{ height }} aria-hidden="true">
      {values.map((v, i) => {
        const bh = Math.max(1, (v / max) * height);
        return (
          <rect
            key={i}
            x={i * (bw + gap)}
            y={height - bh}
            width={bw}
            height={bh}
            rx={0.8}
            fill={color}
            opacity={0.35 + (0.65 * (i + 1)) / n}
          />
        );
      })}
    </svg>
  );
}
