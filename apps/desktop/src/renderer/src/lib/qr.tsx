// QR de la dirección del celular. `qrcode-generator` (JS puro, MIT) solo da la matriz de módulos; el SVG se dibuja aquí
// con los colores de @pos/ui (módulos oscuros sobre fondo claro, con la zona de silencio que piden los lectores).

import { useMemo } from 'react';
import qrcode from 'qrcode-generator';

const QUIET = 4; // módulos de margen

export function QrCode({ text, label, size = 220 }: { text: string; label: string; size?: number }) {
  const { path, side } = useMemo(() => {
    const qr = qrcode(0, 'M'); // tamaño automático, corrección de errores media
    qr.addData(text);
    qr.make();
    const count = qr.getModuleCount();
    let d = '';
    for (let row = 0; row < count; row += 1) {
      let col = 0;
      while (col < count) {
        if (!qr.isDark(row, col)) { col += 1; continue; }
        let end = col;
        while (end < count && qr.isDark(row, end)) end += 1; // un solo trazo por tramo de módulos oscuros
        d += `M${col + QUIET} ${row + QUIET}h${end - col}v1h${-(end - col)}z`;
        col = end;
      }
    }
    return { path: d, side: count + QUIET * 2 };
  }, [text]);

  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${side} ${side}`}
      width={size}
      height={size}
      shapeRendering="crispEdges"
      data-testid="qr-celular"
    >
      <rect width={side} height={side} fill="var(--pos-surface)" />
      <path d={path} fill="var(--pos-ink)" />
    </svg>
  );
}
