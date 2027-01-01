/** Geometry-only Waystone tooltip line locator (no OCR). Runs in <10ms on 1 CPU core. */

export type NormBox = [number, number, number, number];
export type GeometryResult = { tooltip: NormBox; boxes: NormBox[] };

export function findTooltipBox(
  data: Uint8ClampedArray | Uint8Array,
  W: number,
  H: number,
  x0: number,
  y0: number,
  cw: number,
  ch: number
): [number, number, number, number] {
  const step = 4;
  const cols = Math.floor(cw / step);
  const rows = Math.floor(ch / step);
  const colDark = new Uint16Array(cols);
  const rowDark = new Uint16Array(rows);
  for (let r = 0; r < rows; r++) {
    const rowOff = (y0 + r * step) * W;
    for (let c = 0; c < cols; c++) {
      const si = (rowOff + x0 + c * step) * 4;
      if (Math.max(data[si], data[si + 1], data[si + 2]) < 45) {
        colDark[c]++;
        rowDark[r]++;
      }
    }
  }
  let bx0 = 0, bx1 = cols - 1, by0 = 0, by1 = rows - 1;
  while (bx0 < bx1 && colDark[bx0] < rows * 0.25) bx0++;
  while (bx1 > bx0 && colDark[bx1] < rows * 0.25) bx1--;
  while (by0 < by1 && rowDark[by0] < (bx1 - bx0 + 1) * 0.45) by0++;
  while (by1 > by0 && rowDark[by1] < (bx1 - bx0 + 1) * 0.45) by1--;
  const tw = (bx1 - bx0 + 1) * step;
  const th = (by1 - by0 + 1) * step;
  if (tw >= 180 && th >= 120) {
    return [
      x0 + bx0 * step,
      y0 + by0 * step,
      Math.min(tw, W - (x0 + bx0 * step)),
      Math.min(th, H - (y0 + by0 * step)),
    ];
  }
  return [x0, y0, cw, ch];
}

export function locateByGeometry(
  pixels: { width: number; height: number; data: Uint8ClampedArray | Uint8Array },
  modCount: number,
  cursor?: [number, number]
): GeometryResult | null {
  if (!(modCount > 0)) return null;
  const W = pixels.width, H = pixels.height, data = pixels.data;
  const cx = Math.round((cursor ? cursor[0] : 0.5) * W);
  const cy = Math.round((cursor ? cursor[1] : 0.5) * H);
  const cw = Math.min(W, Math.max(360, Math.round(W * 0.56)));
  const ch = Math.min(H, Math.max(260, Math.round(H * 0.78)));
  const sx0 = Math.max(0, Math.min(W - cw, cx - Math.round(cw / 2)));
  const sy0 = Math.max(0, Math.min(H - ch, cy - Math.round(ch / 2)));
  const [tx, ty, tw, th] = findTooltipBox(data, W, H, sx0, sy0, cw, ch);

  const marginX = 10;
  const scanX0 = tx + marginX;
  const scanX1 = tx + tw - marginX;
  const scanW = scanX1 - scanX0;
  if (scanW < 120) return null;

  const startY = ty + Math.min(50, Math.round(th * 0.12));
  const endY = ty + th - 6;
  if (endY <= startY + 20) return null;

  const len = endY - startY;
  const rowBright = new Uint16Array(len);
  const rowMinX = new Uint16Array(len).fill(65535);
  const rowMaxX = new Uint16Array(len);
  const rowSep = new Uint8Array(len);

  for (let y = startY; y < endY; y++) {
    const ri = y - startY;
    const rowOff = y * W;
    let bright = 0, mid = 0, mn = 65535, mx = 0;
    for (let x = scanX0; x < scanX1; x += 2) {
      const si = (rowOff + x) * 4;
      const v = Math.max(data[si], data[si + 1], data[si + 2]);
      if (v >= 110) {
        bright++;
        if (x < mn) mn = x;
        if (x > mx) mx = x;
      } else if (v >= 55) {
        mid++;
      }
    }
    rowBright[ri] = bright;
    rowMinX[ri] = mn;
    rowMaxX[ri] = mx;
    if (mid > scanW * 0.25 && bright < 6) rowSep[ri] = 1;
  }

  const lines: { y0: number; y1: number; x0: number; x1: number }[] = [];
  let inLine = false, ly0 = 0, lmn = 65535, lmx = 0, lsum = 0;
  for (let ri = 0; ri < len; ri++) {
    if (rowBright[ri] >= 4) {
      if (!inLine) {
        inLine = true;
        ly0 = startY + ri;
        lmn = rowMinX[ri];
        lmx = rowMaxX[ri];
        lsum = rowBright[ri];
      } else {
        if (rowMinX[ri] < lmn) lmn = rowMinX[ri];
        if (rowMaxX[ri] > lmx) lmx = rowMaxX[ri];
        lsum += rowBright[ri];
      }
    } else if (inLine) {
      const ly1 = startY + ri;
      if (ly1 - ly0 >= 6 && ly1 - ly0 <= 32 && lsum >= 12) {
        lines.push({ y0: ly0, y1: ly1, x0: lmn, x1: lmx });
      }
      inLine = false;
    }
  }
  if (inLine) {
    const ly1 = endY;
    if (ly1 - ly0 >= 6 && ly1 - ly0 <= 32 && lsum >= 12) {
      lines.push({ y0: ly0, y1: ly1, x0: lmn, x1: lmx });
    }
  }
  if (lines.length < modCount) return null;

  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i++) gaps.push(lines[i].y0 - lines[i - 1].y1);
  gaps.sort((a, b) => a - b);
  const baseGap = gaps.length ? gaps[Math.floor(gaps.length * 0.4)] : 8;

  const sections: typeof lines[] = [[lines[0]]];
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1], cur = lines[i];
    const gap = cur.y0 - prev.y1;
    let hasSep = false;
    for (let y = prev.y1; y < cur.y0; y++) {
      if (y >= startY && y < endY && rowSep[y - startY]) {
        hasSep = true;
        break;
      }
    }
    if (hasSep || gap > Math.max(baseGap * 1.9, baseGap + 8)) {
      sections.push([cur]);
    } else {
      sections[sections.length - 1].push(cur);
    }
  }

  const exact = sections.filter((sec) => sec.length === modCount);
  let chosen: typeof lines | null = null;
  if (exact.length === 1) chosen = exact[0];
  else if (exact.length > 1) chosen = exact.find((sec) => sec !== sections[0]) || exact[0];
  if (!chosen) return null;

  return {
    tooltip: [tx / W, ty / H, (tx + tw) / W, (ty + th) / H],
    boxes: chosen.map((l) => [l.x0 / W, l.y0 / H, l.x1 / W, l.y1 / H] as NormBox),
  };
}
