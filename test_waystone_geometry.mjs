import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { locateByGeometry } from "./src/waystone/geometry.ts";

// Helper: render realistic synthetic PoE2 Waystone tooltip onto a 1280x800 RGBA frame
function makeFrame({ W = 1280, H = 800, tx, ty, tw = 440, modCount, bg = "dark", corrupted = false }) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      let r = 20, g = 22, b = 26;
      if (bg === "bright") { r = 130 + ((x + y) & 31); g = 125 + ((x ^ y) & 31); b = 115; }
      else if (bg === "town") { r = 78 + (x % 40); g = 65 + (y % 30); b = 55; }
      else if (bg === "inventory") { r = 38 + ((x >> 4) % 3) * 14; g = 34; b = 32; }
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
    }
  }
  const lineH = 14, gap = 8;
  const th = 54 + 26 + 14 + 26 + 14 + modCount * (lineH + gap) + (corrupted ? 30 : 0) + 18;
  const fill = (x0, y0, x1, y1, r, g, b) => {
    for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) {
      for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) {
        const i = (y * W + x) * 4;
        data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
      }
    }
  };
  // Dark tooltip box + subtle border
  fill(tx, ty, tx + tw, ty + th, 11, 11, 14);
  // Header banner
  fill(tx + 4, ty + 4, tx + tw - 4, ty + 48, 36, 32, 18);
  fill(tx + 90, ty + 16, tx + tw - 90, ty + 32, 235, 220, 145);
  // Helper to draw a bright text row (dash-like glyphs)
  const drawText = (y, wFrac, r = 175, g = 185, b = 235) => {
    const pad = Math.round(tw * (1 - wFrac) / 2);
    for (let x = tx + pad; x < tx + tw - pad; x += 6) {
      fill(x, y, x + 4, y + lineH, r, g, b);
    }
  };
  const drawSep = (y) => fill(tx + 24, y, tx + tw - 24, y + 2, 78, 72, 60);

  let y = ty + 56;
  drawText(y, 0.52, 200, 200, 205); // Waystone Tier: 15
  y += lineH + 10;
  drawSep(y);
  y += 12;
  drawText(y, 0.44, 190, 190, 195); // Item Level: 80
  y += lineH + 10;
  drawSep(y);
  y += 12;

  const expectedYs = [];
  for (let m = 0; m < modCount; m++) {
    expectedYs.push([y, y + lineH]);
    drawText(y, 0.62 + (m % 3) * 0.1, 150, 175, 240);
    y += lineH + gap;
  }
  if (corrupted) {
    y += 4;
    drawSep(y);
    y += 10;
    drawText(y, 0.28, 220, 70, 70);
  }
  return { pixels: { width: W, height: H, data }, expectedYs, cursor: [(tx + tw / 2) / W, (ty + th / 2) / H] };
}

const cases = [
  { name: "center_6mods_town", tx: 420, ty: 140, modCount: 6, bg: "town", corrupted: false },
  { name: "left_4mods_dark", tx: 80, ty: 180, modCount: 4, bg: "dark", corrupted: false },
  { name: "right_8mods_bright", tx: 760, ty: 90, modCount: 8, bg: "bright", corrupted: false },
  { name: "center_3mods_corrupted", tx: 410, ty: 200, modCount: 3, bg: "dark", corrupted: true },
  { name: "center_5mods_inventory", tx: 430, ty: 160, modCount: 5, bg: "inventory", corrupted: true },
];

for (const c of cases) {
  const { pixels, expectedYs, cursor } = makeFrame(c);
  const t0 = performance.now();
  const res = locateByGeometry(pixels, c.modCount, cursor);
  const ms = performance.now() - t0;
  assert.ok(res, `${c.name}: expected geometry match`);
  assert.equal(res.boxes.length, c.modCount, `${c.name}: box count mismatch`);
  let maxErr = 0;
  for (let i = 0; i < c.modCount; i++) {
    const gotMid = ((res.boxes[i][1] + res.boxes[i][3]) / 2) * pixels.height;
    const expMid = (expectedYs[i][0] + expectedYs[i][1]) / 2;
    maxErr = Math.max(maxErr, Math.abs(gotMid - expMid));
  }
  assert.ok(maxErr <= 3, `${c.name}: maxYErr ${maxErr}px > 3px`);
  console.log(`${c.name.padEnd(24)} ms=${ms.toFixed(2).padStart(6)} boxes=${res.boxes.length} maxYErr=${maxErr.toFixed(1)}px`);
}
console.log("ALL 5 WAYSTONE GEOMETRY TESTS PASSED");
