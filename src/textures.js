/**
 * Procedural PBR textures (velvet table, metallic foil booster pack, card back,
 * micro-diffraction grating) and high-resolution collector card 2D Canvas renderer
 * (including separate holo/foil masks and full-resolution PNG card exporter).
 */

import * as THREE from 'three';
import { makeNoise2D, clamp, lerp } from './prng.js';

export const CARD_TEX_W = 1024;
export const CARD_TEX_H = 1430; // Exact 6.3 : 8.8 ratio

// Portrait window coordinates in normalized card UV space (top-down canvas coordinates)
export const PORTRAIT_RECT = {
  x: 0.068,
  y: 0.112,
  w: 0.864,
  h: 0.650, // ~70% of interior visual area
  r: 0.026,
};

function drawRoundRect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawPawCrest(ctx, cx, cy, size, fillStyle, strokeStyle = null, lw = 2) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = fillStyle;
  if (strokeStyle) {
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lw;
  }

  // Main pad (sculpted rounded trapezoid / heart-cushion)
  ctx.beginPath();
  ctx.moveTo(0, -size * 0.14);
  ctx.bezierCurveTo(size * 0.34, -size * 0.14, size * 0.44, size * 0.24, size * 0.24, size * 0.38);
  ctx.bezierCurveTo(size * 0.10, size * 0.46, size * 0.04, size * 0.34, 0, size * 0.34);
  ctx.bezierCurveTo(-size * 0.04, size * 0.34, -size * 0.10, size * 0.46, -size * 0.24, size * 0.38);
  ctx.bezierCurveTo(-size * 0.44, size * 0.24, -size * 0.34, -size * 0.14, 0, -size * 0.14);
  ctx.closePath();
  ctx.fill();
  if (strokeStyle) ctx.stroke();

  // Four toe beans arranged in an elegant arc
  const toes = [
    { x: -0.40, y: -0.18, rx: 0.125, ry: 0.175, rot: -0.34 },
    { x: -0.15, y: -0.39, rx: 0.130, ry: 0.185, rot: -0.11 },
    { x: 0.15, y: -0.39, rx: 0.130, ry: 0.185, rot: 0.11 },
    { x: 0.40, y: -0.18, rx: 0.125, ry: 0.175, rot: 0.34 },
  ];
  for (const toe of toes) {
    ctx.save();
    ctx.translate(toe.x * size, toe.y * size);
    ctx.rotate(toe.rot);
    ctx.beginPath();
    ctx.ellipse(0, 0, toe.rx * size, toe.ry * size, 0, 0, Math.PI * 2);
    ctx.fill();
    if (strokeStyle) ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

function drawFourPointStar(ctx, cx, cy, rOuter, rInner, color) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    const r = i % 2 === 0 ? rOuter : rInner;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawCrescent(ctx, cx, cy, r, offset, rot, color) {
  // Crisp geometric crescent rendered via offscreen canvas subtraction (no artifacts)
  const dim = Math.ceil(r * 2.6);
  const tmp = document.createElement('canvas');
  tmp.width = dim;
  tmp.height = dim;
  const tctx = tmp.getContext('2d');
  tctx.translate(dim * 0.5, dim * 0.5);
  tctx.rotate(rot);
  tctx.fillStyle = color;
  tctx.beginPath();
  tctx.arc(0, 0, r, 0, Math.PI * 2);
  tctx.fill();
  tctx.globalCompositeOperation = 'destination-out';
  tctx.beginPath();
  tctx.arc(offset, 0, r * 0.84, 0, Math.PI * 2);
  tctx.fill();

  ctx.save();
  ctx.drawImage(tmp, cx - dim * 0.5, cy - dim * 0.5);
  ctx.restore();
}

/**
 * Compute exact cover-crop rectangle for a cat image inside a destination portrait rectangle,
 * respecting the cat's focus point / cutoutBBox so faces and ears are framed cleanly.
 */
export function computePortraitCrop(imgW, imgH, destW, destH, cat) {
  const imgAspect = imgW / imgH;
  const destAspect = destW / destH;
  const focusX = cat.focus?.x ?? 0.5;
  const focusY = cat.focus?.y ?? 0.36;

  let sx = 0, sy = 0, sw = imgW, sh = imgH;
  if (imgAspect > destAspect) {
    // Wider image: crop horizontally around focusX
    sw = imgH * destAspect;
    sx = clamp(focusX * imgW - sw * 0.5, 0, imgW - sw);
  } else {
    // Taller image: crop vertically keeping upper head/ears right near top 8% for dramatic pop-out!
    sh = imgW / destAspect;
    if (cat.cutoutBBox) {
      // Place ears neatly ~6% below top border so 2.5D pop-out effortlessly breaks across the top frame!
      const earTop = Math.max(0, (cat.cutoutBBox.yMin - 0.045) * imgH);
      sy = clamp(earTop, 0, imgW > 0 ? Math.max(0, imgH - sh) : 0);
    } else {
      const desiredTop = focusY * imgH - sh * 0.34;
      sy = clamp(desiredTop, 0, Math.max(0, imgH - sh));
    }
  }
  return { sx, sy, sw, sh };
}

/**
 * 1. Procedural creamy strawberry-pink plush fleece tabletop mat textures (albedo + fluffy fiber normal).
 */
export function createVelvetTextures() {
  const size = 1024;
  const { fbm, noise } = makeNoise2D(4049);

  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const ctx = colorCanvas.getContext('2d');

  // Richer creamy strawberry-milk plush rug radial gradient (gives warm cozy depth under the fuzzy packs!)
  const bg = ctx.createRadialGradient(size * 0.5, size * 0.48, size * 0.04, size * 0.5, size * 0.5, size * 0.68);
  bg.addColorStop(0, '#FFE3EE');
  bg.addColorStop(0.38, '#F9C4DA');
  bg.addColorStop(0.76, '#EDA0C4');
  bg.addColorStop(1, '#DC85B0');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, size, size);

  // Long-pile combed plush fleece tufts + soft directional fuzzy fur locks!
  const imgData = ctx.getImageData(0, 0, size, size);
  const px = imgData.data;
  const bump = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      const macro = fbm(x * 0.011, y * 0.011, 3);
      // Soft curly long-pile fleece locks
      const tuft = fbm(x * 0.055 + macro * 2.1, y * 0.075 - macro * 1.6, 3);
      const strand = noise(x * 0.55 + tuft * 3.0, y * 0.24 + macro * 2.0);
      const grain = macro * 0.28 + tuft * 0.44 + strand * 0.28;
      bump[idx] = grain;

      const delta = (grain - 0.5) * 34;
      const p = idx * 4;
      px[p] = clamp(px[p] + delta * 0.96, 0, 255);
      px[p + 1] = clamp(px[p + 1] + delta * 0.88, 0, 255);
      px[p + 2] = clamp(px[p + 2] + delta * 0.93, 0, 255);
    }
  }
  ctx.putImageData(imgData, 0, 0);

  // Delicate cream-white scalloped plush mat stitching & subtle heart/star embroidery
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 252, 253, 0.72)';
  ctx.lineWidth = 3.2;
  ctx.setLineDash([12, 9]);
  drawRoundRect(ctx, 42, 42, size - 84, size - 84, 36);
  ctx.stroke();

  ctx.setLineDash([]);
  ctx.strokeStyle = 'rgba(232, 148, 178, 0.38)';
  ctx.lineWidth = 2;
  drawRoundRect(ctx, 56, 56, size - 112, size - 112, 28);
  ctx.stroke();

  // Scalloped cream embroidery ring around center plush mat stage
  ctx.strokeStyle = 'rgba(255, 252, 253, 0.68)';
  ctx.lineWidth = 2.6;
  ctx.setLineDash([8, 8]);
  ctx.beginPath();
  ctx.arc(size * 0.5, size * 0.5, size * 0.26, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.strokeStyle = 'rgba(235, 160, 185, 0.32)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(size * 0.5, size * 0.5, size * 0.28, 0, Math.PI * 2);
  ctx.stroke();

  // Tiny embroidered cream stars & mini paw dots across the plush blanket
  for (let i = 0; i < 44; i++) {
    const sx = ((i * 239 + 97) % (size - 160)) + 80;
    const sy = ((i * 389 + 143) % (size - 160)) + 80;
    const d = Math.hypot(sx - size * 0.5, sy - size * 0.5);
    if (d < 155) continue;
    drawFourPointStar(ctx, sx, sy, 4.4, 1.5, 'rgba(255, 252, 254, 0.62)');
  }
  ctx.restore();

  // Fluffy normal map from fleece heightfield
  const normCanvas = document.createElement('canvas');
  normCanvas.width = size;
  normCanvas.height = size;
  const nctx = normCanvas.getContext('2d');
  const nImg = nctx.createImageData(size, size);
  const npx = nImg.data;
  const strength = 5.2;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const dx = (bump[y * size + xp] - bump[y * size + xm]) * strength;
      const dy = (bump[yp * size + x] - bump[ym * size + x]) * strength;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const p = (y * size + x) * 4;
      npx[p] = clamp((-dx * inv * 0.5 + 0.5) * 255, 0, 255);
      npx[p + 1] = clamp((-dy * inv * 0.5 + 0.5) * 255, 0, 255);
      npx[p + 2] = clamp((inv * 0.5 + 0.5) * 255, 0, 255);
      npx[p + 3] = 255;
    }
  }
  nctx.putImageData(nImg, 0, 0);

  const map = new THREE.CanvasTexture(colorCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  const normalMap = new THREE.CanvasTexture(normCanvas);
  normalMap.anisotropy = 4;

  return { map, normalMap };
}

/**
 * 2. Creamy Strawberry Pearlescent Plush Blind-Bag Pouch Textures
 * (front artwork, back artwork, soft fleece+foil crimp normal map, roughness map).
 */
/**
 * Helper: Trace the plush cat paw geometry (1 plump heart-shaped main pad + 4 oval toe beans)
 * so we can render identical shapes into albedo, recessed AO cavity, satin embroidery stitches, and furMaskMap!
 */
function getCatPawParts(cx, cy, size) {
  return {
    traceMainPad(ctx) {
      ctx.beginPath();
      ctx.moveTo(cx, cy - size * 0.14);
      ctx.bezierCurveTo(cx + size * 0.36, cy - size * 0.14, cx + size * 0.46, cy + size * 0.25, cx + size * 0.25, cy + size * 0.40);
      ctx.bezierCurveTo(cx + size * 0.11, cy + size * 0.49, cx + size * 0.04, cy + size * 0.36, cx, cy + size * 0.36);
      ctx.bezierCurveTo(cx - size * 0.04, cy + size * 0.36, cx - size * 0.11, cy + size * 0.49, cx - size * 0.25, cy + size * 0.40);
      ctx.bezierCurveTo(cx - size * 0.46, cy + size * 0.25, cx - size * 0.36, cy - size * 0.14, cx, cy - size * 0.14);
      ctx.closePath();
    },
    toes: [
      { x: cx - 0.42 * size, y: cy - 0.18 * size, rx: 0.135 * size, ry: 0.190 * size, rot: -0.34 },
      { x: cx - 0.155 * size, y: cy - 0.41 * size, rx: 0.140 * size, ry: 0.200 * size, rot: -0.11 },
      { x: cx + 0.155 * size, y: cy - 0.41 * size, rx: 0.140 * size, ry: 0.200 * size, rot: 0.11 },
      { x: cx + 0.42 * size, y: cy - 0.18 * size, rx: 0.135 * size, ry: 0.190 * size, rot: 0.34 },
    ],
  };
}

/**
 * Helper: Render tactile, unmistakably CONCAVE / DEEPLY RECESSED (凹进去) cherry-pink
 * satin-stitch cat paw embroidery!
 * Key optical cue for concave depth: heavy plush overhang shadow along TOP-LEFT inner rim,
 * soft warm catchlight along LOWER-RIGHT inner curve, and rich matte-satin directional embroidery threads!
 */
function drawRecessedPawEmbroidery(ctx, cx, cy, size) {
  const paw = getCatPawParts(cx, cy, size);

  const renderEmbroideredPad = (traceFn, padCx, padCy, padRadius, stitchAngle) => {
    // 1. Soft depressed plush lip surrounding the hollow (darker on top-left slope, lighter catch on bottom-right edge)
    ctx.save();
    ctx.shadowColor = 'rgba(138, 38, 82, 0.34)';
    ctx.shadowBlur = 18;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 3;
    traceFn(ctx);
    ctx.fillStyle = '#C9447D';
    ctx.fill();
    ctx.restore();

    // Subtle sunlit lip on LOWER-RIGHT outer rim (light catching the far rim of a recessed hole!)
    ctx.save();
    ctx.translate(4, 5);
    traceFn(ctx);
    ctx.strokeStyle = 'rgba(255, 240, 248, 0.72)';
    ctx.lineWidth = 7;
    ctx.stroke();
    ctx.restore();

    // 2. Clipped deeply-recessed satin-stitch pink embroidery interior
    ctx.save();
    traceFn(ctx);
    ctx.clip();

    // Concave recessed shading gradient: DEEPER SHADOW at top-left, WARMER LIT PINK toward bottom-right!
    const padGrad = ctx.createLinearGradient(
      padCx - padRadius * 0.85,
      padCy - padRadius * 0.90,
      padCx + padRadius * 0.85,
      padCy + padRadius * 0.90
    );
    padGrad.addColorStop(0.0, '#A62B62'); // deep shadow under top-left overhanging fur wall
    padGrad.addColorStop(0.32, '#D84784');
    padGrad.addColorStop(0.70, '#F36EA6');
    padGrad.addColorStop(1.0, '#FF9AC6'); // soft warm light catching lower-right concave floor
    ctx.fillStyle = padGrad;
    ctx.fillRect(padCx - padRadius * 1.5, padCy - padRadius * 1.5, padRadius * 3.0, padRadius * 3.0);

    // Dense parallel directional satin embroidery thread stitches (tactile cotton/rayon floss!)
    ctx.save();
    ctx.translate(padCx, padCy);
    ctx.rotate(stitchAngle);
    const span = padRadius * 1.55;
    for (let sx = -span; sx <= span; sx += 4.6) {
      const n = sx / span;
      const silkBand = Math.exp(-Math.pow((n - 0.22) * 2.2, 2)); // highlight shifted to lower-right!
      ctx.strokeStyle = silkBand > 0.38
        ? `rgba(255, 226, 240, ${(0.20 + silkBand * 0.34).toFixed(2)})`
        : 'rgba(255, 174, 210, 0.26)';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(sx, -span);
      ctx.lineTo(sx, span);
      ctx.stroke();

      // Fine thread groove shadow between adjacent embroidery stitches
      ctx.strokeStyle = 'rgba(118, 22, 64, 0.26)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(sx + 2.1, -span);
      ctx.lineTo(sx + 2.1, span);
      ctx.stroke();
    }
    ctx.restore();

    // Heavy TOP-LEFT recessed wall cast shadow (unmistakable concave "凹进去" 3D pocket cue!)
    ctx.save();
    ctx.translate(10, 14);
    traceFn(ctx);
    ctx.strokeStyle = 'rgba(84, 14, 46, 0.68)';
    ctx.lineWidth = 26;
    ctx.filter = 'blur(8px)';
    ctx.stroke();
    ctx.filter = 'none';
    ctx.restore();

    // Crisp recessed seam dark line hugging the entire inner perimeter
    ctx.save();
    traceFn(ctx);
    ctx.strokeStyle = 'rgba(98, 20, 56, 0.64)';
    ctx.lineWidth = 9;
    ctx.stroke();
    ctx.restore();

    ctx.restore();

    // 3. Delicate recessed satin-stitch border rim tucked neatly inside the fur edge
    ctx.save();
    traceFn(ctx);
    ctx.strokeStyle = 'rgba(222, 84, 142, 0.85)';
    ctx.lineWidth = 4.0;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 212, 232, 0.55)';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([4, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  };

  renderEmbroideredPad((c) => paw.traceMainPad(c), cx, cy + size * 0.14, size * 0.44, -0.35);
  for (const t of paw.toes) {
    renderEmbroideredPad(
      (c) => {
        c.save();
        c.translate(t.x, t.y);
        c.rotate(t.rot);
        c.beginPath();
        c.ellipse(0, 0, t.rx, t.ry, 0, 0, Math.PI * 2);
        c.restore();
      },
      t.x,
      t.y,
      t.ry * 1.05,
      t.rot + 0.35
    );
  }
}

/**
 * Fast cellular Worley/Voronoi wool-curl generator for authentic Teddy Sherpa / Bouclé curly plush!
 * Returns `{ dome, edge, cellId }` where `dome` is 1.0 at the puffy center of each wool curl
 * and drops smoothly to 0.0 in the deep cozy crevice between adjacent curls.
 */
function makeSherpaCurlField(seed = 7717) {
  const hash2 = (ix, iy) => {
    let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
    n = (n ^ (n >>> 13)) * 1274126177;
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  return (x, y) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    let d1 = 99;
    let d2 = 99;
    let id = 0;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const cx = ix + ox;
        const cy = iy + oy;
        const jx = ox + 0.14 + 0.72 * hash2(cx, cy);
        const jy = oy + 0.14 + 0.72 * hash2(cx + 19, cy - 31);
        const dx = jx - fx;
        const dy = jy - fy;
        const d = Math.hypot(dx, dy);
        if (d < d1) {
          d2 = d1;
          d1 = d;
          id = hash2(cx - 7, cy + 13);
        } else if (d < d2) {
          d2 = d;
        }
      }
    }
    // Puffy rounded wool-curl dome + crisp cozy crevice between curls
    const dome = clamp(1.0 - d1 * 1.18, 0, 1);
    const crevice = clamp((d2 - d1) * 1.9, 0, 1);
    return { dome: Math.sqrt(dome), crevice, id };
  };
}

/**
 * 2. Creamy Strawberry Teddy Sherpa (羊羔绒) Plush Blind-Bag Textures
 * Returns `{ frontMap, backMap, normalMap, roughnessMap, furMaskMap, backFurMaskMap }`
 * with readable curly wool tufts, realistic stuffed-card edge fold shadows, and deeply recessed
 * pink satin-stitched cat paw embroidery!
 */
export function createPackTextures() {
  const W = 1024;
  const H = 1792;
  const sealRatio = 1.15 / 12.6;
  const sealPx = Math.round(H * sealRatio);
  const { fbm, noise } = makeNoise2D(9187);
  const sherpa = makeSherpaCurlField(8821);

  // --- FRONT ALBEDO (Warm Creamy Strawberry Teddy Sherpa Plush + Stuffed Card Contour + Recessed Pink Paw) ---
  const frontCanvas = document.createElement('canvas');
  frontCanvas.width = W;
  frontCanvas.height = H;
  const ctx = frontCanvas.getContext('2d');

  // Rich warm strawberry-cream plush base gradient (deeper rose on right/bottom for 3D pillow contrast!)
  const plushGrad = ctx.createLinearGradient(0, 0, W, H);
  plushGrad.addColorStop(0.0, '#FFC5DF');
  plushGrad.addColorStop(0.35, '#FFA8CE');
  plushGrad.addColorStop(0.72, '#F28AB8');
  plushGrad.addColorStop(1.0, '#DD72A4');
  ctx.fillStyle = plushGrad;
  ctx.fillRect(0, 0, W, H);

  // Subtle ambient-occlusion shadow trough right outside the inner rigid card (6.3 : 8.8) contour!
  // Visually reinforces the physical 3D stuffed-card ridge!
  ctx.save();
  ctx.strokeStyle = 'rgba(148, 42, 92, 0.28)';
  ctx.lineWidth = 34;
  ctx.filter = 'blur(16px)';
  drawRoundRect(ctx, 84, sealPx + 92, W - 168, H - sealPx * 2 - 184, 54);
  ctx.stroke();
  ctx.filter = 'none';
  // Soft highlight ridge along the upper-left edge of the inner stuffed card
  ctx.strokeStyle = 'rgba(255, 245, 250, 0.42)';
  ctx.lineWidth = 14;
  ctx.filter = 'blur(8px)';
  drawRoundRect(ctx, 102, sealPx + 108, W - 204, H - sealPx * 2 - 216, 44);
  ctx.stroke();
  ctx.filter = 'none';
  ctx.restore();

  // Paint genuine visible Teddy Sherpa (羊羔绒) curly fleece tufts directly into albedo!
  // (~36 × 62 puffy wool curls across the pouch -> visibly fluffy at BOTH 1-pack & 6-pack distance!)
  const imgData = ctx.getImageData(0, 0, W, H);
  const px = imgData.data;
  for (let y = 0; y < H; y++) {
    const v = y / H;
    const inSeal = y < sealPx || y > H - sealPx;
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const warpX = (fbm(u * 9.0, v * 15.0, 2) - 0.5) * 0.65;
      const warpY = (fbm(u * 9.0 + 4.3, v * 15.0 - 2.7, 2) - 0.5) * 0.65;
      const curl = sherpa(u * 38.0 + warpX, v * 66.0 + warpY);
      const fineCurl = sherpa(u * 78.0 - warpY * 1.2, v * 134.0 + warpX * 1.2);
      const fiber = noise(u * 180.0 + curl.dome * 2.0, v * 310.0);

      // Rich shadow tucked in curl crevices, bright creamy highlight on top of each curly wool nub!
      const puff = curl.dome * 0.56 + fineCurl.dome * 0.24 + curl.crevice * 0.20;
      const shadeScale = inSeal ? 0.55 : 1.0;
      const delta = ((puff - 0.52) * 58 + (curl.id - 0.5) * 16 + (fiber - 0.5) * 14) * shadeScale;
      const p = (y * W + x) * 4;
      px[p] = clamp(px[p] + delta * 0.96, 0, 255);
      px[p + 1] = clamp(px[p + 1] + delta * 0.88, 0, 255);
      px[p + 2] = clamp(px[p + 2] + delta * 0.93, 0, 255);
    }
  }
  ctx.putImageData(imgData, 0, 0);

  // Cushioned Soft Plush Top & Bottom Stitched Hem Bands (warm plush velvet, NO harsh plastic zigzag!)
  const drawPlushHemBand = (yStart, height, isTop) => {
    const sg = ctx.createLinearGradient(0, yStart, 0, yStart + height);
    sg.addColorStop(0, isTop ? 'rgba(255, 224, 238, 0.36)' : 'rgba(168, 60, 108, 0.26)');
    sg.addColorStop(0.5, 'rgba(255, 206, 228, 0.16)');
    sg.addColorStop(1, isTop ? 'rgba(164, 56, 106, 0.28)' : 'rgba(148, 44, 92, 0.34)');
    ctx.fillStyle = sg;
    ctx.fillRect(0, yStart, W, height);

    // Subtle soft plush quilting pleats along hem
    for (let x = 18; x < W - 18; x += 26) {
      ctx.fillStyle = 'rgba(255, 248, 252, 0.18)';
      ctx.fillRect(x, yStart + 6, 8, height - 12);
      ctx.fillStyle = 'rgba(148, 46, 94, 0.14)';
      ctx.fillRect(x + 12, yStart + 6, 6, height - 12);
    }

    // Soft recessed quilted stitch line separating plush hem from stuffed pouch body
    const seamY = isTop ? yStart + height - 8 : yStart + 8;
    ctx.save();
    ctx.strokeStyle = 'rgba(138, 38, 84, 0.34)';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(26, seamY + 2);
    ctx.lineTo(W - 26, seamY + 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 246, 250, 0.85)';
    ctx.lineWidth = 3.2;
    ctx.setLineDash([12, 9]);
    ctx.beginPath();
    ctx.moveTo(26, seamY);
    ctx.lineTo(W - 26, seamY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  };
  drawPlushHemBand(0, sealPx, true);
  drawPlushHemBand(H - sealPx, sealPx, false);

  // Hand-sewn cream running-stitch outline tracing the stuffed-card pocket contour!
  ctx.save();
  ctx.strokeStyle = 'rgba(138, 36, 82, 0.30)';
  ctx.lineWidth = 7;
  ctx.setLineDash([16, 12]);
  drawRoundRect(ctx, 76, sealPx + 84, W - 152, H - sealPx * 2 - 168, 52);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(255, 250, 253, 0.92)';
  ctx.lineWidth = 4.2;
  ctx.setLineDash([16, 12]);
  drawRoundRect(ctx, 76, sealPx + 82, W - 152, H - sealPx * 2 - 168, 52);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();

  // Minimalist Recessed Satin-Embroidered Top Header (`MEOWVERSE`)
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';

  const titleY = sealPx + 246;
  ctx.font = '800 78px "Cinzel", Georgia, serif';
  // Recessed cavity cast shadow inside fleece
  ctx.fillStyle = 'rgba(92, 16, 52, 0.56)';
  ctx.fillText('MEOWVERSE', W * 0.5 + 3, titleY + 6);
  // Crisp satin border piping
  ctx.strokeStyle = 'rgba(255, 232, 244, 0.92)';
  ctx.lineWidth = 6.5;
  ctx.lineJoin = 'round';
  ctx.strokeText('MEOWVERSE', W * 0.5, titleY);
  // Rich cherry-rose satin thread gradient matching the recessed cat paw
  const titleG = ctx.createLinearGradient(0, titleY - 64, 0, titleY + 8);
  titleG.addColorStop(0, '#D43B80');
  titleG.addColorStop(0.5, '#AF2462');
  titleG.addColorStop(1, '#7D1546');
  ctx.fillStyle = titleG;
  ctx.fillText('MEOWVERSE', W * 0.5, titleY);
  ctx.restore();

  // HERO CENTERPIECE: Large Deeply Recessed Cherry-Pink Satin-Stitch Cat Paw Embroidery!
  const pawCx = W * 0.5;
  const pawCy = H * 0.525;
  const pawSize = 486;
  drawRecessedPawEmbroidery(ctx, pawCx, pawCy, pawSize);

  // Subtle tiny embroidered 4-point cream thread stars flanking the paw
  drawFourPointStar(ctx, pawCx - 258, pawCy - 178, 15, 5, 'rgba(255, 250, 253, 0.88)');
  drawFourPointStar(ctx, pawCx + 264, pawCy + 148, 14, 4.5, 'rgba(255, 250, 253, 0.85)');

  // Minimalist Recessed Satin-Embroidered Bottom Typography (`命运的猫爪`)
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const footY = H - sealPx - 188;

  ctx.strokeStyle = 'rgba(255, 246, 250, 0.78)';
  ctx.lineWidth = 2.8;
  ctx.beginPath();
  ctx.moveTo(256, footY - 78); ctx.lineTo(W * 0.5 - 26, footY - 78);
  ctx.moveTo(W * 0.5 + 26, footY - 78); ctx.lineTo(W - 256, footY - 78);
  ctx.stroke();
  drawFourPointStar(ctx, W * 0.5, footY - 78, 11, 3.8, '#FFF7FB');

  ctx.font = '900 60px "PingFang SC", "YouYuan", "Microsoft YaHei", sans-serif';
  ctx.fillStyle = 'rgba(92, 16, 52, 0.54)';
  ctx.fillText('命 运 的 猫 爪', W * 0.5 + 3, footY + 5);
  ctx.strokeStyle = 'rgba(255, 232, 244, 0.94)';
  ctx.lineWidth = 7.5;
  ctx.lineJoin = 'round';
  ctx.strokeText('命 运 的 猫 爪', W * 0.5, footY);
  const footG = ctx.createLinearGradient(0, footY - 54, 0, footY + 8);
  footG.addColorStop(0, '#D43B80');
  footG.addColorStop(0.5, '#AF2462');
  footG.addColorStop(1, '#7D1546');
  ctx.fillStyle = footG;
  ctx.fillText('命 运 的 猫 爪', W * 0.5, footY);
  ctx.restore();

  // --- BACK ALBEDO (Matching Teddy Sherpa Plush Back + Stitched Cream Fabric Label) ---
  const backCanvas = document.createElement('canvas');
  backCanvas.width = W;
  backCanvas.height = H;
  const bctx = backCanvas.getContext('2d');
  bctx.drawImage(frontCanvas, 0, 0);
  // Cover center artwork cleanly with fresh Sherpa plush gradient + center seam
  bctx.save();
  bctx.fillStyle = plushGrad;
  bctx.fillRect(0, sealPx, W, H - sealPx * 2);
  bctx.globalAlpha = 0.45;
  bctx.drawImage(frontCanvas, 0, sealPx, W, 120, 0, sealPx, W, H - sealPx * 2);
  bctx.restore();

  const seamG = bctx.createLinearGradient(W * 0.44, 0, W * 0.56, 0);
  seamG.addColorStop(0, 'rgba(255,255,255,0)');
  seamG.addColorStop(0.35, 'rgba(255,250,253,0.34)');
  seamG.addColorStop(0.50, 'rgba(148,46,92,0.34)');
  seamG.addColorStop(0.65, 'rgba(255,250,253,0.30)');
  seamG.addColorStop(1, 'rgba(255,255,255,0)');
  bctx.fillStyle = seamG;
  bctx.fillRect(W * 0.44, sealPx, W * 0.12, H - sealPx * 2);

  bctx.save();
  drawRoundRect(bctx, 240, H * 0.39, W - 480, 340, 34);
  bctx.fillStyle = 'rgba(255, 250, 252, 0.92)';
  bctx.fill();
  bctx.strokeStyle = '#EE8EB8';
  bctx.lineWidth = 4;
  bctx.setLineDash([10, 8]);
  bctx.stroke();
  bctx.setLineDash([]);
  bctx.textAlign = 'center';
  drawPawCrest(bctx, W * 0.5, H * 0.445, 72, '#E85A98', '#FFFFFF', 2);
  bctx.fillStyle = '#8A2B58';
  bctx.font = '800 36px "Cinzel", Georgia, serif';
  bctx.fillText('MEOWVERSE', W * 0.5, H * 0.505);
  bctx.fillStyle = '#AD4E7B';
  bctx.font = '600 20px "PingFang SC", "Segoe UI", sans-serif';
  bctx.fillText('草莓羊羔绒 · 裸眼 3D 毛绒典藏猫卡', W * 0.5, H * 0.538);
  bctx.fillText('UR 1% · SSR 9% · SR 30% · R 60%', W * 0.5, H * 0.562);
  bctx.restore();

  // --- FUR MASK MAP (512x896 Linear RGBA: R=FurLength, G=DebossHeight, B=EmbroiderySilkMask) ---
  const nW = 512;
  const nH = 896;
  const fScale = nW / W;
  const sealNormH = Math.round(nH * sealRatio);

  const lenCanvas = document.createElement('canvas');
  lenCanvas.width = nW;
  lenCanvas.height = nH;
  const lctx = lenCanvas.getContext('2d');
  lctx.fillStyle = '#FAFAFA'; // Full lush Teddy Sherpa across the entire cushioned pouch!
  lctx.fillRect(0, 0, nW, nH);

  // Slightly compact plush on top & bottom stitched hems (still genuinely fluffy!)
  lctx.fillStyle = '#B8B8B8';
  lctx.fillRect(0, 0, nW, sealNormH);
  lctx.fillRect(0, nH - sealNormH, nW, sealNormH);

  // Carve crisp recessed embroidery pockets ONLY along exact glyph strokes & stitch lines (zero shaved rectangle!)
  const drawEmbroideredTextMask = (targetCtx, col, strokeW, blurPx = 0) => {
    targetCtx.save();
    if (blurPx > 0) targetCtx.filter = `blur(${blurPx}px)`;
    targetCtx.fillStyle = col;
    targetCtx.strokeStyle = col;
    targetCtx.lineWidth = strokeW;
    targetCtx.lineJoin = 'round';
    targetCtx.textAlign = 'center';
    targetCtx.textBaseline = 'alphabetic';
    targetCtx.font = `800 ${Math.round(78 * fScale)}px "Cinzel", Georgia, serif`;
    if (strokeW > 0) targetCtx.strokeText('MEOWVERSE', W * 0.5 * fScale, titleY * fScale);
    targetCtx.fillText('MEOWVERSE', W * 0.5 * fScale, titleY * fScale);
    targetCtx.font = `900 ${Math.round(60 * fScale)}px "PingFang SC", "YouYuan", "Microsoft YaHei", sans-serif`;
    if (strokeW > 0) targetCtx.strokeText('命 运 的 猫 爪', W * 0.5 * fScale, footY * fScale);
    targetCtx.fillText('命 运 的 猫 爪', W * 0.5 * fScale, footY * fScale);
    targetCtx.restore();
  };

  lctx.save();
  lctx.strokeStyle = '#686868';
  lctx.lineWidth = 4.5;
  drawRoundRect(lctx, 76 * fScale, (sealPx + 82) * fScale, (W - 152) * fScale, (H - sealPx * 2 - 168) * fScale, 52 * fScale);
  lctx.stroke();
  lctx.restore();

  // Soft wool-parting rim around each embroidered letter, zero fur directly over satin stitches!
  drawEmbroideredTextMask(lctx, '#585858', 12, 3.2);
  drawEmbroideredTextMask(lctx, '#000000', 5.5, 0.8);

  // CARVE THE DEEPLY RECESSED CAT PAW CAVITY OUT OF THE TEDDY SHERPA!
  const pawSmall = getCatPawParts(pawCx * fScale, pawCy * fScale, pawSize * fScale);
  const drawPawMaskShape = (targetCtx, expandStroke, fillCol, blurPx = 0) => {
    targetCtx.save();
    if (blurPx > 0) targetCtx.filter = `blur(${blurPx}px)`;
    targetCtx.fillStyle = fillCol;
    targetCtx.strokeStyle = fillCol;
    targetCtx.lineWidth = expandStroke;
    targetCtx.lineJoin = 'round';
    pawSmall.traceMainPad(targetCtx);
    targetCtx.fill();
    if (expandStroke > 0) targetCtx.stroke();
    for (const t of pawSmall.toes) {
      targetCtx.save();
      targetCtx.translate(t.x, t.y);
      targetCtx.rotate(t.rot);
      targetCtx.beginPath();
      targetCtx.ellipse(0, 0, t.rx, t.ry, 0, 0, Math.PI * 2);
      targetCtx.fill();
      if (expandStroke > 0) targetCtx.stroke();
      targetCtx.restore();
    }
    targetCtx.restore();
  };

  drawPawMaskShape(lctx, 18, '#666666', 9);
  drawPawMaskShape(lctx, 4, '#000000', 2);

  // G channel: Deep Concave Deboss Heightfield
  const depCanvas = document.createElement('canvas');
  depCanvas.width = nW;
  depCanvas.height = nH;
  const dctx = depCanvas.getContext('2d');
  dctx.fillStyle = '#D6D6D6';
  dctx.fillRect(0, 0, nW, nH);
  drawEmbroideredTextMask(dctx, '#767676', 7, 2.2);
  drawPawMaskShape(dctx, 16, '#6E6E6E', 7);
  drawPawMaskShape(dctx, 2, '#0A0A0A', 2);

  // B channel: Satin Embroidery Silk Sheen Mask
  const embCanvas = document.createElement('canvas');
  embCanvas.width = nW;
  embCanvas.height = nH;
  const ectx = embCanvas.getContext('2d');
  ectx.fillStyle = '#000000';
  ectx.fillRect(0, 0, nW, nH);
  drawEmbroideredTextMask(ectx, '#C8C8C8', 3, 0);
  drawPawMaskShape(ectx, 2, '#FFFFFF', 0);

  const lenPx = lctx.getImageData(0, 0, nW, nH).data;
  const depPx = dctx.getImageData(0, 0, nW, nH).data;
  const embPx = ectx.getImageData(0, 0, nW, nH).data;

  const furMaskCanvas = document.createElement('canvas');
  furMaskCanvas.width = nW;
  furMaskCanvas.height = nH;
  const fmCtx = furMaskCanvas.getContext('2d');
  const fmImg = fmCtx.createImageData(nW, nH);
  const fmPx = fmImg.data;

  // Build deep sculpted 3D Teddy Sherpa wool-curl normal map + recessed paw bevels!
  const hfield = new Float32Array(nW * nH);
  for (let y = 0; y < nH; y++) {
    const v = y / nH;
    const inSeal = y < sealNormH || y > nH - sealNormH;
    for (let x = 0; x < nW; x++) {
      const u = x / nW;
      const p = (y * nW + x) * 4;
      fmPx[p] = lenPx[p];
      fmPx[p + 1] = depPx[p];
      fmPx[p + 2] = embPx[p];
      fmPx[p + 3] = 255;

      const debossH = depPx[p] / 255;
      const embMask = embPx[p] / 255;
      let h = (debossH - 0.84) * 1.95;

      if (embMask > 0.5) {
        // Tactile diagonal satin embroidery thread ribs inside the recessed paw!
        h += Math.sin((u * 135 + v * 210) * Math.PI) * 0.095;
      } else {
        // Bumpy 3D curly Teddy Sherpa wool nubs so light visibly rolls over every wool cluster!
        const wx = (fbm(u * 9.0, v * 15.0, 2) - 0.5) * 0.65;
        const wy = (fbm(u * 9.0 + 4.3, v * 15.0 - 2.7, 2) - 0.5) * 0.65;
        const curl = sherpa(u * 38.0 + wx, v * 66.0 + wy);
        const fine = sherpa(u * 78.0 - wy, v * 134.0 + wx);
        const amp = inSeal ? 0.55 : 1.0;
        h += (curl.dome * 0.54 + fine.dome * 0.22 + curl.crevice * 0.16) * amp;
        if (inSeal) h += Math.sin(u * Math.PI * 52) * 0.16;
      }
      hfield[y * nW + x] = h;
    }
  }
  fmCtx.putImageData(fmImg, 0, 0);

  const backMaskCanvas = document.createElement('canvas');
  backMaskCanvas.width = nW;
  backMaskCanvas.height = nH;
  const bmCtx = backMaskCanvas.getContext('2d');
  bmCtx.fillStyle = 'rgb(245, 210, 0)';
  bmCtx.fillRect(0, 0, nW, nH);
  bmCtx.fillStyle = 'rgb(180, 200, 0)';
  bmCtx.fillRect(0, 0, nW, sealNormH);
  bmCtx.fillRect(0, nH - sealNormH, nW, sealNormH);
  bmCtx.fillStyle = 'rgb(22, 160, 140)';
  drawRoundRect(bmCtx, 240 * fScale, (H * 0.39) * fScale, (W - 480) * fScale, 340 * fScale, 34 * fScale);
  bmCtx.fill();

  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = nW;
  normalCanvas.height = nH;
  const nctx = normalCanvas.getContext('2d');
  const nImg = nctx.createImageData(nW, nH);
  const npx = nImg.data;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = nW;
  roughCanvas.height = nH;
  const rctx = roughCanvas.getContext('2d');
  const rImg = rctx.createImageData(nW, nH);
  const rpx = rImg.data;

  const normalAmp = 4.6;
  for (let y = 0; y < nH; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(nH - 1, y + 1);
    for (let x = 0; x < nW; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(nW - 1, x + 1);
      const dx = (hfield[y * nW + xp] - hfield[y * nW + xm]) * normalAmp;
      const dy = (hfield[yp * nW + x] - hfield[ym * nW + x]) * normalAmp;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const p = (y * nW + x) * 4;
      npx[p] = clamp((-dx * inv * 0.5 + 0.5) * 255, 0, 255);
      npx[p + 1] = clamp((-dy * inv * 0.5 + 0.5) * 255, 0, 255);
      npx[p + 2] = clamp((inv * 0.5 + 0.5) * 255, 0, 255);
      npx[p + 3] = 255;

      const embMask = embPx[p] / 255;
      const rv = clamp(lerp(0.92, 0.42, embMask) * 255, 95, 242);
      rpx[p] = rpx[p + 1] = rpx[p + 2] = rv;
      rpx[p + 3] = 255;
    }
  }
  nctx.putImageData(nImg, 0, 0);
  rctx.putImageData(rImg, 0, 0);

  const frontMap = new THREE.CanvasTexture(frontCanvas);
  frontMap.colorSpace = THREE.SRGBColorSpace;
  frontMap.anisotropy = 8;

  const backMap = new THREE.CanvasTexture(backCanvas);
  backMap.colorSpace = THREE.SRGBColorSpace;
  backMap.anisotropy = 8;

  const normalMap = new THREE.CanvasTexture(normalCanvas);
  normalMap.anisotropy = 4;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.anisotropy = 4;

  const furMaskMap = new THREE.CanvasTexture(furMaskCanvas);
  furMaskMap.colorSpace = THREE.NoColorSpace;
  furMaskMap.anisotropy = 4;

  const backFurMaskMap = new THREE.CanvasTexture(backMaskCanvas);
  backFurMaskMap.colorSpace = THREE.NoColorSpace;
  backFurMaskMap.anisotropy = 4;

  // Pre-bake seamless 512×512 periodic Worley Sherpa LUT (R,G = macro wool curl minD/rand;
  // B,A = decorrelated fine fuzzy hair minD/rand) -> replaces 2×9 GLSL loops per fur shell!
  const sherpaWorleyMap = createSherpaWorleyMap(512, 16);

  return { frontMap, backMap, normalMap, roughnessMap, furMaskMap, backFurMaskMap, sherpaWorleyMap };
}

/**
 * Tileable 512×512 Seamless Periodic Worley Cellular LUT for 3D Sherpa Fur Shells.
 * Stores two independent P×P periodic Worley fields (32×32 texels per cell at size=512, P=16):
 *   R = clamp(minD_A / 1.2, 0, 1), G = cellRand_A
 *   B = clamp(minD_B / 1.2, 0, 1), A = cellRand_B
 */
export function createSherpaWorleyMap(size = 512, period = 16) {
  const buildCenters = (seed) => {
    const cx = new Float32Array(period * period);
    const cy = new Float32Array(period * period);
    const cr = new Float32Array(period * period);
    for (let j = 0; j < period; j++) {
      for (let i = 0; i < period; i++) {
        let h1 = Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(seed, 1442695041);
        h1 = (h1 ^ (h1 >>> 13)) >>> 0;
        h1 = Math.imul(h1, 1274126177) >>> 0;
        const r1 = ((h1 ^ (h1 >>> 16)) >>> 0) / 4294967296;

        let h2 = Math.imul(i + 37, 668265263) + Math.imul(j + 17, 374761393) + Math.imul(seed ^ 0x5bd1e995, 1442695041);
        h2 = (h2 ^ (h2 >>> 13)) >>> 0;
        h2 = Math.imul(h2, 1274126177) >>> 0;
        const r2 = ((h2 ^ (h2 >>> 16)) >>> 0) / 4294967296;

        const idx = j * period + i;
        cx[idx] = 0.16 + 0.68 * r1;
        cy[idx] = 0.16 + 0.68 * r2;
        cr[idx] = r1;
      }
    }
    return { cx, cy, cr };
  };

  const fA = buildCenters(8821);
  const fB = buildCenters(19457);
  const bytes = new Uint8Array(size * size * 4);
  const invSize = period / size;

  const evalField = (f, gx, gy, ix, iy) => {
    const fx = gx - ix;
    const fy = gy - iy;
    let minD2 = 9.0;
    let bestR = 0.5;
    for (let oy = -1; oy <= 1; oy++) {
      const ny = (iy + oy + period) % period;
      const rowOff = ny * period;
      for (let ox = -1; ox <= 1; ox++) {
        const nx = (ix + ox + period) % period;
        const idx = rowOff + nx;
        const dx = ox + f.cx[idx] - fx;
        const dy = oy + f.cy[idx] - fy;
        const d2 = dx * dx + dy * dy;
        if (d2 < minD2) {
          minD2 = d2;
          bestR = f.cr[idx];
        }
      }
    }
    return { d: Math.sqrt(minD2), r: bestR };
  };

  for (let y = 0; y < size; y++) {
    const gy = (y + 0.5) * invSize;
    const iy = Math.floor(gy) % period;
    for (let x = 0; x < size; x++) {
      const gx = (x + 0.5) * invSize;
      const ix = Math.floor(gx) % period;
      const a = evalField(fA, gx, gy, ix, iy);
      const b = evalField(fB, gx, gy, ix, iy);

      const p = (y * size + x) * 4;
      bytes[p] = Math.round(clamp(a.d / 1.2, 0, 1) * 255);
      bytes[p + 1] = Math.round(clamp(a.r, 0, 1) * 255);
      bytes[p + 2] = Math.round(clamp(b.d / 1.2, 0, 1) * 255);
      bytes[p + 3] = Math.round(clamp(b.r, 0, 1) * 255);
    }
  }

  const tex = new THREE.DataTexture(bytes, size, size, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 3. Sculpted Embossed Metallic Collector Card Back + Matched Height/Foil Relief Map!
 * Returns `{ colorMap, reliefMap }` where:
 *   - `colorMap` (1024×1430): Forged obsidian-titanium hammered metal alloy + gilded celestial
 *     astrolabe mandala, sacred hexagram, hidden golden feline eyes, twin orbital rings,
 *     crescent moon, and deeply sculpted Cat Paw crest.
 *   - `reliefMap` (512×715 linear RGBA):
 *       R = physical emboss height field (hammered metal dimples, carved guilloché grooves,
 *           and raised beveled metallic filigree/crest for real-time 3D normal reconstruction)
 *       G = iridescent liquid-prism foil intensity mask
 *       B = mirror smoothness / specular sharpness map
 */
export function createCardBackTextures() {
  const W = CARD_TEX_W;
  const H = CARD_TEX_H;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // Matched 512×715 offscreen canvases for smooth chamfered 3D height & foil/roughness channels
  const RW = 512;
  const RH = 715;
  const hCanvas = document.createElement('canvas');
  hCanvas.width = RW;
  hCanvas.height = RH;
  const hctx = hCanvas.getContext('2d');

  const mCanvas = document.createElement('canvas');
  mCanvas.width = RW;
  mCanvas.height = RH;
  const mctx = mCanvas.getContext('2d');

  // --- A. Forged Uneven Hammered Metal Alloy Base Field ---
  const { fbm, noise } = makeNoise2D(90210);
  const baseImg = hctx.createImageData(RW, RH);
  const bpx = baseImg.data;
  const metalImg = mctx.createImageData(RW, RH);
  const mpx = metalImg.data;

  // Low-res albedo hammered alloy shading pass
  const colTile = document.createElement('canvas');
  colTile.width = RW;
  colTile.height = RH;
  const ctctx = colTile.getContext('2d');
  const cImg = ctctx.createImageData(RW, RH);
  const cpx = cImg.data;

  for (let y = 0; y < RH; y++) {
    const ny = y / RH;
    for (let x = 0; x < RW; x++) {
      const nx = x / RW;
      const dx = nx - 0.5;
      const dy = (ny - 0.5) * (RH / RW);
      const rad = Math.hypot(dx, dy);

      // Smooth sculptural hand-forged hammered metal domes + flowing Damascus ripples (zero noisy static!)
      const warpX = fbm(nx * 3.4, ny * 4.8, 3);
      const warpY = fbm(nx * 3.4 + 13.7, ny * 4.8 + 5.1, 3);
      const damascus = Math.sin((nx * 8.5 + ny * 6.0 + warpX * 3.2 + warpY * 1.8) * Math.PI) * 0.5 + 0.5;
      const hammerLarge = fbm(nx * 6.2 + warpX * 0.45, ny * 8.6 + warpY * 0.45, 3);
      const hammerDome = 1.0 - Math.abs(fbm(nx * 10.5 + 4.1, ny * 14.5 + 9.3, 2) - 0.5) * 2.0;

      // Deep forged dark obsidian plate height (0.26..0.58) -> tactile sculpted unevenness without clutter
      const hVal = clamp(0.28 + hammerLarge * 0.16 + hammerDome * 0.10 + damascus * 0.06, 0.20, 0.60);
      // Iridescent liquid-prism flow mask across hammered domes & Damascus bands
      const foilBase = clamp(0.40 + damascus * 0.28 + hammerDome * 0.18 + Math.max(0, 0.48 - rad) * 0.18, 0.28, 0.86);
      // Satin-forged metallic smoothness
      const smoothBase = clamp(0.46 + damascus * 0.20 + hammerDome * 0.16, 0.30, 0.80);

      const p = (y * RW + x) * 4;
      const hv = Math.round(hVal * 255);
      bpx[p] = bpx[p + 1] = bpx[p + 2] = hv;
      bpx[p + 3] = 255;

      mpx[p] = Math.round(foilBase * 255);
      mpx[p + 1] = Math.round(smoothBase * 255);
      mpx[p + 2] = 0;
      mpx[p + 3] = 255;

      // Deep forged velvet berry-rose & plum-rose-gold alloy base -> makes pastel cotton-candy
      // flowing liquid-prism colors & rose-gold sculpted relief pop with lush metallic contrast!
      const vignette = clamp(1.0 - rad * 0.96, 0.22, 1.0);
      const metalSheen = 0.68 + damascus * 0.24 + hammerDome * 0.20;
      cpx[p] = clamp((66 + 64 * vignette * metalSheen + damascus * 18), 32, 168);
      cpx[p + 1] = clamp((24 + 34 * vignette * metalSheen + hammerLarge * 12), 14, 92);
      cpx[p + 2] = clamp((52 + 56 * vignette * metalSheen + damascus * 18), 26, 148);
      cpx[p + 3] = 255;
    }
  }
  hctx.putImageData(baseImg, 0, 0);
  mctx.putImageData(metalImg, 0, 0);
  ctctx.putImageData(cImg, 0, 0);

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(colTile, 0, 0, W, H);

  // Helper: scale relief/mask context so identical 1024×1430 geometry registers 1:1 on 512×715!
  hctx.save();
  hctx.scale(RW / W, RH / H);
  mctx.save();
  mctx.scale(RW / W, RH / H);

  // Helper to stamp a smooth 3D beveled stroke (wide mid-shoulder -> bright peak) onto height + foil mask!
  const embossStroke = (drawPath, width, heightLum = 248, foilLum = 245, smoothLum = 240, carved = false) => {
    const passes = carved
      ? [
          { w: width + 10, lum: 86, alpha: 0.45 },
          { w: width + 3, lum: 44, alpha: 0.75 },
          { w: Math.max(1.5, width * 0.7), lum: 22, alpha: 0.95 },
        ]
      : [
          { w: width + 14, lum: Math.round(heightLum * 0.62), alpha: 0.35 },
          { w: width + 6, lum: Math.round(heightLum * 0.84), alpha: 0.65 },
          { w: width, lum: heightLum, alpha: 0.96 },
        ];
    for (const ps of passes) {
      hctx.save();
      hctx.strokeStyle = `rgba(${ps.lum},${ps.lum},${ps.lum},${ps.alpha})`;
      hctx.lineWidth = ps.w;
      hctx.lineCap = 'round';
      hctx.lineJoin = 'round';
      drawPath(hctx);
      hctx.stroke();
      hctx.restore();
    }
    mctx.save();
    mctx.strokeStyle = `rgb(${foilLum},${smoothLum},0)`;
    mctx.lineWidth = width + 4;
    mctx.lineCap = 'round';
    mctx.lineJoin = 'round';
    drawPath(mctx);
    mctx.stroke();
    mctx.restore();
  };

  const embossFill = (drawPath, heightLum = 242, foilLum = 242, smoothLum = 235) => {
    hctx.save();
    hctx.shadowColor = `rgba(${Math.round(heightLum * 0.72)},${Math.round(heightLum * 0.72)},${Math.round(heightLum * 0.72)},0.9)`;
    hctx.shadowBlur = 9;
    hctx.fillStyle = `rgb(${heightLum},${heightLum},${heightLum})`;
    drawPath(hctx);
    hctx.fill();
    hctx.restore();

    mctx.save();
    mctx.fillStyle = `rgb(${foilLum},${smoothLum},0)`;
    drawPath(mctx);
    mctx.fill();
    mctx.restore();
  };

  // --- B. Recessed Radial Guilloché Sunburst & Sacred Geometry Grooves ---
  const cy = H * 0.5;
  ctx.save();
  ctx.translate(W * 0.5, cy);
  const rayCount = 48;
  for (let i = 0; i < rayCount; i++) {
    const a = (i / rayCount) * Math.PI * 2;
    const r0 = i % 2 === 0 ? 155 : 230;
    const r1 = 440;
    ctx.strokeStyle = i % 2 === 0 ? 'rgba(184, 168, 255, 0.13)' : 'rgba(120, 220, 255, 0.08)';
    ctx.lineWidth = i % 2 === 0 ? 2.2 : 1.4;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
    ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
    ctx.stroke();

    embossStroke(
      (c) => {
        c.beginPath();
        c.moveTo(W * 0.5 + Math.cos(a) * r0, cy + Math.sin(a) * r0);
        c.lineTo(W * 0.5 + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      },
      2.6,
      40,
      195,
      180,
      true
    );
  }
  ctx.restore();

  // Concentric engraved mandala rings
  for (let r = 138; r <= 428; r += 36) {
    ctx.strokeStyle = r % 72 === 0 ? 'rgba(235, 203, 135, 0.22)' : 'rgba(184, 168, 255, 0.13)';
    ctx.lineWidth = r % 72 === 0 ? 2.4 : 1.5;
    ctx.beginPath();
    ctx.arc(W * 0.5, cy, r, 0, Math.PI * 2);
    ctx.stroke();

    embossStroke(
      (c) => {
        c.beginPath();
        c.arc(W * 0.5, cy, r, 0, Math.PI * 2);
      },
      r % 72 === 0 ? 4.2 : 2.5,
      r % 72 === 0 ? 205 : 46,
      215,
      205,
      r % 72 !== 0
    );
  }

  // Engraved sacred hexagram geometry around central astrolabe
  const drawTri = (c, r, rot) => {
    c.beginPath();
    for (let i = 0; i < 3; i++) {
      const a = rot + (i * Math.PI * 2) / 3;
      const px = W * 0.5 + Math.cos(a) * r;
      const py = cy + Math.sin(a) * r;
      if (i === 0) c.moveTo(px, py);
      else c.lineTo(px, py);
    }
    c.closePath();
  };
  for (const rot of [-Math.PI / 2, Math.PI / 2]) {
    ctx.strokeStyle = 'rgba(235, 203, 135, 0.34)';
    ctx.lineWidth = 3.2;
    drawTri(ctx, 276, rot);
    ctx.stroke();
    embossStroke((c) => drawTri(c, 276, rot), 5.5, 222, 240, 232, false);
  }

  // --- C. Heavy Chamfered Metallic Rose-Gold & Strawberry Pearl Collector Bezel + Cute Heart & Lace Clasps ---
  const gold = ctx.createLinearGradient(60, 60, W - 60, H - 60);
  gold.addColorStop(0, '#E3958F');
  gold.addColorStop(0.24, '#FFF0EA');
  gold.addColorStop(0.48, '#F6A8BE');
  gold.addColorStop(0.72, '#FFF5EE');
  gold.addColorStop(1, '#D6829A');

  // Outer raised sculpted rose-gold metallic bezel
  ctx.strokeStyle = gold;
  ctx.lineWidth = 17;
  drawRoundRect(ctx, 36, 36, W - 72, H - 72, 54);
  ctx.stroke();
  embossStroke((c) => drawRoundRect(c, 36, 36, W - 72, H - 72, 54), 19, 252, 255, 245, false);

  // Carved inner moat between outer & inner bezels
  ctx.strokeStyle = 'rgba(48, 16, 36, 0.85)';
  ctx.lineWidth = 7;
  drawRoundRect(ctx, 55, 55, W - 110, H - 110, 44);
  ctx.stroke();
  embossStroke((c) => drawRoundRect(c, 55, 55, W - 110, H - 110, 44), 7, 24, 95, 90, true);

  // Inner scalloped pearl-rose pinstripe frame
  ctx.strokeStyle = 'rgba(255, 232, 242, 0.86)';
  ctx.lineWidth = 4.2;
  drawRoundRect(ctx, 70, 70, W - 140, H - 140, 36);
  ctx.stroke();
  embossStroke((c) => drawRoundRect(c, 70, 70, W - 140, H - 140, 36), 6, 238, 250, 242, false);

  // Cute embossed heart helper for corners & side medallions
  const drawHeartPath = (c, hx, hy, s) => {
    c.beginPath();
    c.moveTo(hx, hy + s * 0.42);
    c.bezierCurveTo(hx - s * 0.92, hy - s * 0.16, hx - s * 0.64, hy - s * 0.94, hx, hy - s * 0.30);
    c.bezierCurveTo(hx + s * 0.64, hy - s * 0.94, hx + s * 0.92, hy - s * 0.16, hx, hy + s * 0.42);
    c.closePath();
  };

  // Side sculpted rose-gold heart-ribbon brackets (left & right mid-points)
  for (const side of [-1, 1]) {
    const bx = side < 0 ? 54 : W - 54;
    const drawBracket = (c) => {
      c.beginPath();
      c.moveTo(bx, cy - 102);
      c.quadraticCurveTo(bx - side * 32, cy, bx, cy + 102);
      c.quadraticCurveTo(bx + side * 18, cy, bx, cy - 102);
      c.closePath();
    };
    ctx.fillStyle = gold;
    drawBracket(ctx);
    ctx.fill();
    embossFill(drawBracket, 244, 250, 242);
    ctx.fillStyle = '#FFE4F0';
    drawHeartPath(ctx, bx - side * 4, cy, 18);
    ctx.fill();
    embossFill((c) => drawHeartPath(c, bx - side * 4, cy, 18), 254, 255, 248);
  }

  // Four corner curved lace clasps + embossed puffy hearts!
  const corners = [
    [102, 102, 1, 1],
    [W - 102, 102, -1, 1],
    [102, H - 102, 1, -1],
    [W - 102, H - 102, -1, -1],
  ];
  for (const [cx, cyC, sx, sy] of corners) {
    const drawCornerArc = (c) => {
      c.save();
      c.translate(cx, cyC);
      c.scale(sx, sy);
      c.beginPath();
      c.moveTo(-36, 86);
      c.quadraticCurveTo(-36, -36, 86, -36);
      c.moveTo(-18, 62);
      c.quadraticCurveTo(-18, -18, 62, -18);
      c.restore();
    };
    ctx.strokeStyle = gold;
    ctx.lineWidth = 5;
    drawCornerArc(ctx);
    ctx.stroke();
    embossStroke(drawCornerArc, 7, 242, 250, 242, false);

    ctx.fillStyle = '#FFEAF3';
    drawHeartPath(ctx, cx, cyC, 22);
    ctx.fill();
    embossFill((c) => drawHeartPath(c, cx, cyC, 22), 254, 255, 250);
  }

  // --- D. Sculpted 3D Embossed Satin Ribbon Bow right above Central Medallion! ---
  const drawRibbonBow = (targetCtx, bx, by, sc, fillVal, strokeVal, lw = 4) => {
    targetCtx.save();
    targetCtx.translate(bx, by);
    targetCtx.scale(sc, sc);
    targetCtx.fillStyle = fillVal;
    if (strokeVal) {
      targetCtx.strokeStyle = strokeVal;
      targetCtx.lineWidth = lw;
    }
    // Left & right plump bow loops
    for (const dir of [-1, 1]) {
      targetCtx.beginPath();
      targetCtx.moveTo(0, 0);
      targetCtx.bezierCurveTo(dir * 42, -52, dir * 116, -42, dir * 112, 6);
      targetCtx.bezierCurveTo(dir * 108, 48, dir * 42, 34, 0, 10);
      targetCtx.closePath();
      targetCtx.fill();
      if (strokeVal) targetCtx.stroke();
      // Fluttering ribbon tails
      targetCtx.beginPath();
      targetCtx.moveTo(dir * 12, 10);
      targetCtx.quadraticCurveTo(dir * 52, 48, dir * 74, 86);
      targetCtx.lineTo(dir * 42, 82);
      targetCtx.quadraticCurveTo(dir * 26, 48, dir * 4, 16);
      targetCtx.closePath();
      targetCtx.fill();
      if (strokeVal) targetCtx.stroke();
    }
    // Center pearl knot
    targetCtx.beginPath();
    targetCtx.ellipse(0, 4, 24, 20, 0, 0, Math.PI * 2);
    targetCtx.fill();
    if (strokeVal) targetCtx.stroke();
    targetCtx.restore();
  };
  drawRibbonBow(ctx, W * 0.5, 316, 1.05, gold, '#FFF7FA', 4);
  drawRibbonBow(hctx, W * 0.5, 316, 1.08, 'rgba(185,185,185,0.65)', null);
  drawRibbonBow(hctx, W * 0.5, 316, 1.02, '#FAFAFA', '#DDDDDD', 5);
  drawRibbonBow(mctx, W * 0.5, 316, 1.05, 'rgb(255,250,0)', null);

  // Mirrored bow at bottom of medallion for balanced luxury collector symmetry!
  ctx.save();
  ctx.translate(W * 0.5, H - 316);
  ctx.rotate(Math.PI);
  drawRibbonBow(ctx, 0, 0, 0.82, gold, '#FFF7FA', 4);
  ctx.restore();
  hctx.save();
  hctx.translate(W * 0.5, H - 316);
  hctx.rotate(Math.PI);
  drawRibbonBow(hctx, 0, 0, 0.82, '#F5F5F5', '#D6D6D6', 4);
  hctx.restore();
  mctx.save();
  mctx.translate(W * 0.5, H - 316);
  mctx.rotate(Math.PI);
  drawRibbonBow(mctx, 0, 0, 0.82, 'rgb(255,248,0)', null);
  mctx.restore();

  // --- E. Central Sculpted Astrolabe Rings, Crescent Moon & Raised Gold Cat Paw Crest ---
  ctx.save();
  // Ambient strawberry-lavender halo behind central emblem
  const halo = ctx.createRadialGradient(W * 0.5, cy, 40, W * 0.5, cy, 350);
  halo.addColorStop(0, 'rgba(255, 168, 214, 0.36)');
  halo.addColorStop(0.45, 'rgba(196, 152, 255, 0.16)');
  halo.addColorStop(1, 'rgba(66, 24, 52, 0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(W * 0.5, cy, 350, 0, Math.PI * 2);
  ctx.fill();

  // Twin intersecting pastel orbital ribbon rings (heavily embossed!)
  const orbit1 = (c) => {
    c.beginPath();
    c.ellipse(W * 0.5, cy, 332, 122, -0.46, 0, Math.PI * 2);
  };
  const orbit2 = (c) => {
    c.beginPath();
    c.ellipse(W * 0.5, cy, 332, 122, 0.46, 0, Math.PI * 2);
  };
  ctx.strokeStyle = '#FFD9EA';
  ctx.lineWidth = 5.5;
  orbit1(ctx);
  ctx.stroke();
  embossStroke(orbit1, 9, 250, 255, 248, false);

  ctx.strokeStyle = '#DFC8FF';
  ctx.lineWidth = 4.6;
  orbit2(ctx);
  ctx.stroke();
  embossStroke(orbit2, 8, 246, 255, 248, false);

  // Main embossed astronomical pearl dial ring + 72 sculpted degree ticks
  const mainRing = (c) => {
    c.beginPath();
    c.arc(W * 0.5, cy, 244, 0, Math.PI * 2);
  };
  ctx.strokeStyle = gold;
  ctx.lineWidth = 9;
  mainRing(ctx);
  ctx.stroke();
  embossStroke(mainRing, 12, 252, 255, 248, false);

  const innerRing = (c) => {
    c.beginPath();
    c.arc(W * 0.5, cy, 218, 0, Math.PI * 2);
  };
  ctx.strokeStyle = 'rgba(255, 234, 244, 0.80)';
  ctx.lineWidth = 3.2;
  innerRing(ctx);
  ctx.stroke();
  embossStroke(innerRing, 5, 234, 245, 238, false);

  for (let i = 0; i < 72; i++) {
    const a = (i / 72) * Math.PI * 2;
    const major = i % 6 === 0;
    const r0 = major ? 218 : 228;
    const r1 = 244;
    ctx.strokeStyle = major ? '#FFF3F8' : 'rgba(255, 206, 228, 0.62)';
    ctx.lineWidth = major ? 3.5 : 1.6;
    ctx.beginPath();
    ctx.moveTo(W * 0.5 + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    ctx.lineTo(W * 0.5 + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    ctx.stroke();
    if (major) {
      embossStroke(
        (c) => {
          c.beginPath();
          c.moveTo(W * 0.5 + Math.cos(a) * r0, cy + Math.sin(a) * r0);
          c.lineTo(W * 0.5 + Math.cos(a) * r1, cy + Math.sin(a) * r1);
        },
        5,
        244,
        252,
        246,
        false
      );
    }
  }

  // Deeply sculpted Rose-Gold Crescent Moon + Plump Cute Embossed Strawberry-Gold Cat Paw Crest!
  drawCrescent(ctx, W * 0.5, cy + 32, 186, -58, Math.PI * 0.5, '#FFD9CA');
  drawCrescent(hctx, W * 0.5, cy + 32, 186, -58, Math.PI * 0.5, '#F0F0F0');
  drawCrescent(mctx, W * 0.5, cy + 32, 186, -58, Math.PI * 0.5, 'rgb(255,248,0)');

  drawPawCrest(ctx, W * 0.5 + 3, cy - 12, 192, 'rgba(42, 14, 34, 0.58)');
  const cutePawGrad = ctx.createLinearGradient(W * 0.5 - 100, cy - 110, W * 0.5 + 100, cy + 100);
  cutePawGrad.addColorStop(0, '#FFF2F7');
  cutePawGrad.addColorStop(0.45, '#FFB8D6');
  cutePawGrad.addColorStop(1, '#F29AB8');
  drawPawCrest(ctx, W * 0.5, cy - 16, 188, cutePawGrad, '#FFF9FB', 5.5);
  drawPawCrest(hctx, W * 0.5, cy - 16, 196, 'rgba(185,185,185,0.65)');
  drawPawCrest(hctx, W * 0.5, cy - 16, 186, 'rgb(254,254,254)', 'rgb(225,225,225)', 6);
  drawPawCrest(mctx, W * 0.5, cy - 16, 190, 'rgb(255,252,0)');

  // Mirrored embossed MEOWVERSE headers top & bottom
  const drawEmblemText = (targetCtx, isRelief, isMask) => {
    targetCtx.save();
    targetCtx.textAlign = 'center';
    targetCtx.font = '700 46px "Cinzel", Georgia, serif';
    if (isRelief) {
      targetCtx.shadowColor = 'rgba(175,175,175,0.85)';
      targetCtx.shadowBlur = 7;
      targetCtx.fillStyle = '#FAFAFA';
    } else if (isMask) {
      targetCtx.fillStyle = 'rgb(255,245,0)';
    } else {
      targetCtx.fillStyle = gold;
    }
    targetCtx.fillText('MEOWVERSE', W * 0.5, 168);

    targetCtx.save();
    targetCtx.translate(W * 0.5, H - 150);
    targetCtx.rotate(Math.PI);
    targetCtx.fillText('MEOWVERSE', 0, 14);
    targetCtx.restore();

    targetCtx.font = '600 18px "Cinzel", "Segoe UI", sans-serif';
    if (!isRelief && !isMask) targetCtx.fillStyle = 'rgba(255, 224, 238, 0.84)';
    targetCtx.fillText('STRAWBERRY PLUSH · PRISM FORGE', W * 0.5, 206);

    targetCtx.save();
    targetCtx.translate(W * 0.5, H - 196);
    targetCtx.rotate(Math.PI);
    targetCtx.fillText('STRAWBERRY PLUSH · PRISM FORGE', 0, 8);
    targetCtx.restore();
    targetCtx.restore();
  };
  drawEmblemText(ctx, false, false);
  drawEmblemText(hctx, true, false);
  drawEmblemText(mctx, false, true);

  // Scattered embossed constellation stars
  const stars = [
    [195, 295, 15], [829, 295, 15], [168, 520, 11], [856, 520, 11],
    [168, 910, 11], [856, 910, 11], [195, 1135, 15], [829, 1135, 15],
  ];
  for (const [sx, sy, sr] of stars) {
    drawFourPointStar(ctx, sx, sy, sr, sr * 0.28, '#FFF3D4');
    drawFourPointStar(hctx, sx, sy, sr + 2, sr * 0.32, '#FAFAFA');
    drawFourPointStar(mctx, sx, sy, sr + 2, sr * 0.32, 'rgb(255,250,0)');
  }
  ctx.restore();

  hctx.restore();
  mctx.restore();

  // Pack final linear RGBA reliefMap: R = Height, G = Iridescent Foil Mask, B = Mirror Smoothness
  const packedCanvas = document.createElement('canvas');
  packedCanvas.width = RW;
  packedCanvas.height = RH;
  const pctx = packedCanvas.getContext('2d');
  const hData = hctx.getImageData(0, 0, RW, RH).data;
  const mData = mctx.getImageData(0, 0, RW, RH).data;
  const outImg = pctx.createImageData(RW, RH);
  const opx = outImg.data;
  for (let i = 0; i < opx.length; i += 4) {
    opx[i] = hData[i];         // R: Emboss Height
    opx[i + 1] = mData[i];     // G: Iridescent Flowing Foil Mask
    opx[i + 2] = mData[i + 1]; // B: Specular Smoothness
    opx[i + 3] = 255;
  }
  pctx.putImageData(outImg, 0, 0);

  const colorMap = new THREE.CanvasTexture(canvas);
  colorMap.colorSpace = THREE.NoColorSpace;
  colorMap.anisotropy = 8;

  const reliefMap = new THREE.CanvasTexture(packedCanvas);
  reliefMap.colorSpace = THREE.NoColorSpace;
  reliefMap.anisotropy = 8;

  // Pre-bake seamless 256×256 tileable forged-metal normal + dual FBM flow LUT
  // so FRONT_FRAGMENT_GLSL & BACK_FRAGMENT_GLSL run with ZERO real-time procedural FBM noise!
  const forgedMetalMap = createForgedMetalMap(256);

  // Pre-bake exact 512×715 3×3 Sobel normal + bevelSlope map for BACK_FRAGMENT_GLSL
  // (replaces 8× Sobel × 7× vnoise = 56 per-pixel noise evaluations with ONE texture2D fetch!)
  const combinedH = new Float32Array(RW * RH);
  const fmData = forgedMetalMap.image.data;
  const fmSize = forgedMetalMap.image.width;
  for (let y = 0; y < RH; y++) {
    const fy = Math.floor(((y / RH) * 1.4 % 1) * fmSize) & (fmSize - 1);
    for (let x = 0; x < RW; x++) {
      const fx = Math.floor((x / RW) * fmSize) & (fmSize - 1);
      const fmIdx = (fy * fmSize + fx) * 4;
      const procH = (fmData[fmIdx + 2] * 0.55 + fmData[fmIdx + 3] * 0.45) / 255;
      const mapH = hData[(y * RW + x) * 4] / 255;
      combinedH[y * RW + x] = mapH * 0.74 + procH * 0.26;
    }
  }

  const normalBytes = new Uint8Array(RW * RH * 4);
  const sampleH = (sx, sy) => {
    const cx = sx < 0 ? 0 : sx >= RW ? RW - 1 : sx;
    const cy = sy < 0 ? 0 : sy >= RH ? RH - 1 : sy;
    return combinedH[cy * RW + cx];
  };
  const step = 2; // Matches original GLSL 1.85-texel chamfered Sobel radius
  for (let y = 0; y < RH; y++) {
    for (let x = 0; x < RW; x++) {
      const hTL = sampleH(x - step, y - step);
      const hT = sampleH(x, y - step);
      const hTR = sampleH(x + step, y - step);
      const hL = sampleH(x - step, y);
      const hR = sampleH(x + step, y);
      const hBL = sampleH(x - step, y + step);
      const hB = sampleH(x, y + step);
      const hBR = sampleH(x + step, y + step);

      const gx = (hTR + 2.0 * hR + hBR) - (hTL + 2.0 * hL + hBL);
      const gy = (hBL + 2.0 * hB + hBR) - (hTL + 2.0 * hT + hTR);
      const ix = -gx * 2.85;
      const iy = gy * 2.85;
      const invLen = 1.0 / Math.hypot(ix, iy, 1.0);
      const nx = ix * invLen;
      const ny = iy * invLen;
      const bevelSlope = clamp(Math.hypot(nx, ny) * 1.95, 0.0, 1.0);

      const p = (y * RW + x) * 4;
      normalBytes[p] = Math.round((nx * 0.5 + 0.5) * 255);
      normalBytes[p + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normalBytes[p + 2] = Math.round(bevelSlope * 255);
      normalBytes[p + 3] = 255;
    }
  }

  const backNormalMap = new THREE.DataTexture(normalBytes, RW, RH, THREE.RGBAFormat);
  backNormalMap.flipY = true; // Align 1:1 with CanvasTexture reliefMap UV orientation!
  backNormalMap.minFilter = THREE.LinearMipmapLinearFilter;
  backNormalMap.magFilter = THREE.LinearFilter;
  backNormalMap.generateMipmaps = true;
  backNormalMap.wrapS = THREE.ClampToEdgeWrapping;
  backNormalMap.wrapT = THREE.ClampToEdgeWrapping;
  backNormalMap.colorSpace = THREE.NoColorSpace;
  backNormalMap.anisotropy = 8;
  backNormalMap.needsUpdate = true;

  return { colorMap, reliefMap, backNormalMap, forgedMetalMap };
}

/**
 * Tileable 256×256 Seamless Forged Hammered-Metal Normal + Dual FBM Flow LUT.
 * R,G = pre-baked hammered uneven metal surface normal (nx, ny) in [0,1]
 * B   = seamless 3-octave FBM flow wave A (for scrolling iridescent aurora ribbons)
 * A   = seamless decorrelated 3-octave FBM flow wave B (for domain-warped second ribbon)
 */
export function createForgedMetalMap(size = 256) {
  const hashGrid = (ix, iy, seed) => {
    let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
    h = (h ^ (h >>> 13)) >>> 0;
    h = Math.imul(h, 1274126177) >>> 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };

  const pNoise = (u, v, px, py, seed) => {
    const x = (((u % 1) + 1) % 1) * px;
    const y = (((v % 1) + 1) % 1) * py;
    const x0 = Math.floor(x) % px;
    const y0 = Math.floor(y) % py;
    const x1 = (x0 + 1) % px;
    const y1 = (y0 + 1) % py;
    const fx = x - Math.floor(x);
    const fy = y - Math.floor(y);
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    const a = hashGrid(x0, y0, seed);
    const b = hashGrid(x1, y0, seed);
    const c = hashGrid(x0, y1, seed);
    const d = hashGrid(x1, y1, seed);
    return (a + (b - a) * ux) * (1 - uy) + (c + (d - c) * ux) * uy;
  };

  const pFbm = (u, v, basePeriod, octaves, seed) => {
    let sum = 0;
    let amp = 0.5;
    let norm = 0;
    let period = basePeriod;
    for (let o = 0; o < octaves; o++) {
      sum += amp * pNoise(u, v, period, period, seed + o * 97);
      norm += amp;
      period *= 2;
      amp *= 0.5;
    }
    return sum / norm;
  };

  const hField = new Float32Array(size * size);
  const flowA = new Float32Array(size * size);
  const flowB = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const w1 = pFbm(u, v, 4, 3, 1337);
      const w2 = pFbm(u + w1 * 0.14, v - w1 * 0.12, 8, 3, 4219);
      const rawDome = pNoise(u + w1 * 0.06, v + w2 * 0.06, 12, 12, 8191);
      const dome = 1.0 - Math.abs(rawDome - 0.5) * 2.0;
      const domeSmooth = dome <= 0.05 ? 0 : dome >= 0.95 ? 1 : ((dome - 0.05) / 0.9);
      const domeEased = domeSmooth * domeSmooth * (3 - 2 * domeSmooth);
      // Even integer harmonics (8, 6) guarantee exact 1.0-periodic seamless tiling!
      const ridge = Math.sin((u * 8.0 + v * 6.0 + w1 * 3.2) * Math.PI) * 0.5 + 0.5;

      const idx = y * size + x;
      hField[idx] = w2 * 0.44 + domeEased * 0.38 + ridge * 0.18;
      flowA[idx] = w1;
      flowB[idx] = pFbm(u + 0.31, v + 0.17, 6, 3, 9973);
    }
  }

  const bytes = new Uint8Array(size * size * 4);
  const mask = size - 1;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) & mask;
    const yp = (y + 1) & mask;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) & mask;
      const xp = (x + 1) & mask;
      // Match original finite-difference slope magnitude (-fhX * 4.4 / eps)
      const dhx = hField[y * size + xp] - hField[y * size + xm];
      const dhy = hField[yp * size + x] - hField[ym * size + x];
      const ix = -dhx * 11.5;
      const iy = -dhy * 11.5;
      const invL = 1.0 / Math.hypot(ix, iy, 1.0);
      const nx = ix * invL;
      const ny = iy * invL;

      const idx = y * size + x;
      const p = idx * 4;
      bytes[p] = Math.round((nx * 0.5 + 0.5) * 255);
      bytes[p + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      bytes[p + 2] = Math.round(clamp(flowA[idx], 0, 1) * 255);
      bytes[p + 3] = Math.round(clamp(flowB[idx], 0, 1) * 255);
    }
  }

  const tex = new THREE.DataTexture(bytes, size, size, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

export function createCardBackTexture() {
  return createCardBackTextures().colorMap;
}

/**
 * 4. Micro-diffraction pattern texture used by SSR/UR GLSL holographic shader.
 * Produces authentic optical grating facets & brushed micro-lines (NOT a flat rainbow!).
 */
export function createHoloPatternTexture() {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const { fbm } = makeNoise2D(7773);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      // R: angular micro-grating phase (fine angled metallic ribs + star facets)
      const rib1 = Math.sin((u * 48 + v * 28) * Math.PI * 2) * 0.5 + 0.5;
      const rib2 = Math.sin((u * 18 - v * 34) * Math.PI * 2) * 0.5 + 0.5;
      const radial = Math.sin(Math.hypot(u - 0.5, v - 0.5) * 44) * 0.5 + 0.5;
      const n = fbm(u * 10, v * 10, 3);
      // G: fine glitter sparkle cells
      const gx = Math.floor(u * 64);
      const gy = Math.floor(v * 64);
      const sparkle = Math.abs(Math.sin(gx * 127.1 + gy * 311.7) * 43758.5453) % 1;
      // B: broad silky foil flow
      const flow = fbm(u * 4.5, v * 4.5, 4);

      const p = (y * size + x) * 4;
      d[p] = clamp((rib1 * 0.42 + rib2 * 0.25 + radial * 0.18 + n * 0.15) * 255, 0, 255);
      d[p + 1] = clamp((sparkle > 0.86 ? (sparkle - 0.86) / 0.14 : 0) * 255, 0, 255);
      d[p + 2] = clamp(flow * 255, 0, 255);
      d[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

/**
 * 5. Render high-resolution Collector Card Front face + Separate Holo/Subject Mask!
 * Also used directly by the PNG Card Exporter.
 *
 * Returns:
 *   - frontCanvas (1024x1430 full collector card with real cat photograph, border, header, footer)
 *   - maskCanvas  (1024x1430 RGBA mask: R=frame/ornament foil weight, G=portrait background holo weight, B=cat subject protection mask)
 *   - crop        ({sx, sy, sw, sh} exact portrait crop so 2.5D pop-out cutout aligns with pixel precision!)
 */
export function renderCardCanvases(cat, photoImg, cutoutImg = null, options = {}) {
  const { omitPortraitSubject = false } = options;
  const W = CARD_TEX_W;
  const H = CARD_TEX_H;
  const rarity = cat.rarity;

  const px = Math.round(PORTRAIT_RECT.x * W);
  const py = Math.round(PORTRAIT_RECT.y * H);
  const pw = Math.round(PORTRAIT_RECT.w * W);
  const ph = Math.round(PORTRAIT_RECT.h * H);
  const pr = Math.round(PORTRAIT_RECT.r * W);

  const frontCanvas = document.createElement('canvas');
  frontCanvas.width = W;
  frontCanvas.height = H;
  const ctx = frontCanvas.getContext('2d');

  // Separate mask canvas:
  // R channel = metallic border / emblem / ornament holo diffraction strength
  // G channel = portrait background / cosmic star-ring diffraction strength (zero on cat fur!)
  // B channel = cat subject mask (1.0 on cat fur & eyes -> protects natural photography!)
  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = W;
  maskCanvas.height = H;
  const mctx = maskCanvas.getContext('2d');
  mctx.fillStyle = '#000000';
  mctx.fillRect(0, 0, W, H);

  // --- 1. Card Base Material Substrate by Rarity ---
  const baseGrad = ctx.createLinearGradient(0, 0, W, H);
  if (rarity === 'R') {
    baseGrad.addColorStop(0, '#12182A');
    baseGrad.addColorStop(0.5, '#19223A');
    baseGrad.addColorStop(1, '#0D1322');
  } else if (rarity === 'SR') {
    baseGrad.addColorStop(0, '#1B1436');
    baseGrad.addColorStop(0.45, '#2A1D54');
    baseGrad.addColorStop(1, '#120E28');
  } else if (rarity === 'SSR') {
    baseGrad.addColorStop(0, '#221B17');
    baseGrad.addColorStop(0.42, '#342616');
    baseGrad.addColorStop(0.75, '#1B1528');
    baseGrad.addColorStop(1, '#120E1D');
  } else {
    // UR: Imperial midnight obsidian + silver-gold celestial substrate
    baseGrad.addColorStop(0, '#13162D');
    baseGrad.addColorStop(0.35, '#241B44');
    baseGrad.addColorStop(0.68, '#2C223D');
    baseGrad.addColorStop(1, '#0C0F22');
  }
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, W, H);

  // Subtle decorative card-body filigree lines behind header/footer
  ctx.save();
  ctx.strokeStyle = rarity === 'UR'
    ? 'rgba(235, 203, 135, 0.22)'
    : rarity === 'SSR'
      ? 'rgba(235, 203, 135, 0.16)'
      : rarity === 'SR'
        ? 'rgba(184, 168, 255, 0.16)'
        : 'rgba(180, 210, 245, 0.11)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(W * 0.5, H * 0.45, 490, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Paint frame-region foil mask (R channel) everywhere outside the portrait window
  const frameFoilIntensity = rarity === 'UR' ? 235 : rarity === 'SSR' ? 185 : rarity === 'SR' ? 120 : 55;
  mctx.fillStyle = `rgb(${frameFoilIntensity}, 0, 0)`;
  mctx.fillRect(0, 0, W, H);

  // --- 2. Portrait Window & Real Cat Photograph (~70% visual area) ---
  const crop = photoImg
    ? computePortraitCrop(photoImg.naturalWidth || photoImg.width, photoImg.naturalHeight || photoImg.height, pw, ph, cat)
    : { sx: 0, sy: 0, sw: 1, sh: 1 };

  ctx.save();
  drawRoundRect(ctx, px, py, pw, ph, pr);
  ctx.clip();

  // Deep atmospheric backing inside portrait window
  const pBg = ctx.createRadialGradient(px + pw * 0.5, py + ph * 0.42, 40, px + pw * 0.5, py + ph * 0.5, ph * 0.65);
  pBg.addColorStop(0, rarity === 'UR' ? '#2A1D52' : '#181E38');
  pBg.addColorStop(1, '#080B18');
  ctx.fillStyle = pBg;
  ctx.fillRect(px, py, pw, ph);

  if (photoImg) {
    if (omitPortraitSubject) {
      // Slightly dimmed, dreamy blurred version of photo background for behind 2.5D popped-out UR/SSR cat
      ctx.save();
      ctx.filter = 'brightness(0.72) contrast(1.06)';
      ctx.drawImage(photoImg, crop.sx, crop.sy, crop.sw, crop.sh, px, py, pw, ph);
      ctx.restore();
    } else {
      // Crystal clear, natural, un-occluded cat photography!
      ctx.drawImage(photoImg, crop.sx, crop.sy, crop.sw, crop.sh, px, py, pw, ph);
    }
  }

  // Ultra-subtle dark vignette ONLY at extreme bottom edge of portrait so border transition feels studio-lit
  const edgeVig = ctx.createLinearGradient(0, py + ph * 0.84, 0, py + ph);
  edgeVig.addColorStop(0, 'rgba(8, 12, 25, 0)');
  edgeVig.addColorStop(1, 'rgba(8, 12, 25, 0.36)');
  ctx.fillStyle = edgeVig;
  ctx.fillRect(px, py + ph * 0.84, pw, ph * 0.16);

  // Subtle cosmic star-ring watermark strictly in corners of UR / SSR portrait background (never blocking face!)
  if (rarity === 'UR' || rarity === 'SSR') {
    ctx.save();
    ctx.strokeStyle = rarity === 'UR' ? 'rgba(235, 203, 135, 0.28)' : 'rgba(235, 203, 135, 0.16)';
    ctx.lineWidth = rarity === 'UR' ? 2.4 : 1.6;
    ctx.beginPath();
    ctx.ellipse(px + pw * 0.5, py + ph * 0.44, pw * 0.52, ph * 0.20, -0.26, 0, Math.PI * 2);
    ctx.stroke();
    if (rarity === 'UR') {
      ctx.strokeStyle = 'rgba(184, 168, 255, 0.24)';
      ctx.beginPath();
      ctx.ellipse(px + pw * 0.5, py + ph * 0.44, pw * 0.50, ph * 0.18, 0.28, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.restore();

  // Paint portrait mask in maskCanvas:
  // Inside portrait window: background gets G channel holo (for SSR/UR), while cat subject cutout protects B channel!
  mctx.save();
  drawRoundRect(mctx, px, py, pw, ph, pr);
  mctx.clip();
  const bgHoloG = rarity === 'UR' ? 220 : rarity === 'SSR' ? 140 : rarity === 'SR' ? 45 : 0;
  mctx.fillStyle = `rgb(0, ${bgHoloG}, 0)`;
  mctx.fillRect(px, py, pw, ph);

  if (cutoutImg) {
    // Extract exact cat subject silhouette from alpha-matted cutout -> zero holo on cat fur & eyes!
    const tmp = document.createElement('canvas');
    tmp.width = pw;
    tmp.height = ph;
    const tctx = tmp.getContext('2d');
    tctx.drawImage(cutoutImg, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, pw, ph);
    tctx.globalCompositeOperation = 'source-in';
    tctx.fillStyle = 'rgb(0, 0, 255)'; // R=0, G=0, B=255 -> strict subject protection!
    tctx.fillRect(0, 0, pw, ph);
    mctx.drawImage(tmp, px, py);
  } else {
    // For R/SR without cutout, protect center ellipse where cat face sits
    const faceProt = mctx.createRadialGradient(px + pw * 0.5, py + ph * 0.46, pw * 0.16, px + pw * 0.5, py + ph * 0.48, pw * 0.48);
    faceProt.addColorStop(0, 'rgba(0, 0, 255, 1)');
    faceProt.addColorStop(0.7, 'rgba(0, 0, 255, 0.9)');
    faceProt.addColorStop(1, 'rgba(0, 0, 255, 0)');
    mctx.fillStyle = faceProt;
    mctx.fillRect(px, py, pw, ph);
  }
  mctx.restore();

  // --- 3. Rarity-Specific Collector Borders & Engraved Ornaments ---
  ctx.save();
  if (rarity === 'R') {
    // Silver-white clean border with subtle slate-blue reflection
    const borderG = ctx.createLinearGradient(0, 0, W, H);
    borderG.addColorStop(0, '#DCE7F7');
    borderG.addColorStop(0.35, '#99B5DB');
    borderG.addColorStop(0.65, '#EDF4FF');
    borderG.addColorStop(1, '#7997C4');
    ctx.strokeStyle = borderG;
    ctx.lineWidth = 14;
    drawRoundRect(ctx, 20, 20, W - 40, H - 40, 44);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(180, 214, 255, 0.55)';
    ctx.lineWidth = 3;
    drawRoundRect(ctx, px - 4, py - 4, pw + 8, ph + 8, pr + 3);
    ctx.stroke();
  } else if (rarity === 'SR') {
    // Amethyst crystal border + delicate vertical constellation runes
    const borderG = ctx.createLinearGradient(0, 0, W, H);
    borderG.addColorStop(0, '#D8C7FF');
    borderG.addColorStop(0.28, '#8E6BF2');
    borderG.addColorStop(0.55, '#EFE6FF');
    borderG.addColorStop(0.82, '#6A47C7');
    borderG.addColorStop(1, '#C9B2FF');
    ctx.strokeStyle = borderG;
    ctx.lineWidth = 18;
    drawRoundRect(ctx, 20, 20, W - 40, H - 40, 44);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(216, 199, 255, 0.65)';
    ctx.lineWidth = 3;
    drawRoundRect(ctx, 38, 38, W - 76, H - 76, 34);
    ctx.stroke();

    // Inner portrait crystal trim
    ctx.strokeStyle = '#C8B2FF';
    ctx.lineWidth = 5;
    drawRoundRect(ctx, px - 5, py - 5, pw + 10, ph + 10, pr + 4);
    ctx.stroke();

    // Side constellation rune diamonds
    const runeYs = [py + ph * 0.2, py + ph * 0.38, py + ph * 0.56, py + ph * 0.74];
    for (const ry of runeYs) {
      drawFourPointStar(ctx, 44, ry, 11, 3.5, '#E4D8FF');
      drawFourPointStar(ctx, W - 44, ry, 11, 3.5, '#E4D8FF');
    }
  } else if (rarity === 'SSR') {
    // Sculpted metallic gold filigree border + embossed corner clasps + floating stardust
    const goldG = ctx.createLinearGradient(0, 0, W, H);
    goldG.addColorStop(0, '#B58330');
    goldG.addColorStop(0.22, '#FDE8B0');
    goldG.addColorStop(0.48, '#D7A348');
    goldG.addColorStop(0.72, '#FFF2CC');
    goldG.addColorStop(1, '#9E6E24');
    ctx.strokeStyle = goldG;
    ctx.lineWidth = 22;
    drawRoundRect(ctx, 20, 20, W - 40, H - 40, 44);
    ctx.stroke();

    ctx.strokeStyle = '#FFF3D1';
    ctx.lineWidth = 3;
    drawRoundRect(ctx, 38, 38, W - 76, H - 76, 34);
    ctx.stroke();

    // Engraved double gold portrait frame
    ctx.strokeStyle = goldG;
    ctx.lineWidth = 7;
    drawRoundRect(ctx, px - 6, py - 6, pw + 12, ph + 12, pr + 4);
    ctx.stroke();

    // Filigree gold corner brackets around portrait
    const drawCornerClasp = (cx, cy, dx, dy) => {
      ctx.save();
      ctx.strokeStyle = '#FFF2CC';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(cx, cy + dy * 48);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx + dx * 48, cy);
      ctx.stroke();
      drawFourPointStar(ctx, cx + dx * 12, cy + dy * 12, 13, 3.8, '#FFE8A3');
      ctx.restore();
    };
    drawCornerClasp(px - 10, py - 10, 1, 1);
    drawCornerClasp(px + pw + 10, py - 10, -1, 1);
    drawCornerClasp(px - 10, py + ph + 10, 1, -1);
    drawCornerClasp(px + pw + 10, py + ph + 10, -1, -1);
  } else {
    // UR: Imperial Bi-Metallic Silver-Gold Architectural Frame + Layered Glass Corner Plates + Star Rings
    const urBorder = ctx.createLinearGradient(0, 0, W, H);
    urBorder.addColorStop(0, '#E8ECF8');
    urBorder.addColorStop(0.20, '#FBE4A4');
    urBorder.addColorStop(0.42, '#C8B8FF');
    urBorder.addColorStop(0.62, '#FFF4D4');
    urBorder.addColorStop(0.82, '#D7A548');
    urBorder.addColorStop(1, '#E6ECFA');

    ctx.strokeStyle = urBorder;
    ctx.lineWidth = 24;
    drawRoundRect(ctx, 18, 18, W - 36, H - 36, 44);
    ctx.stroke();

    // Layered beveled inner gold hairline
    ctx.strokeStyle = 'rgba(255, 245, 214, 0.92)';
    ctx.lineWidth = 3.2;
    drawRoundRect(ctx, 37, 37, W - 74, H - 74, 34);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(184, 168, 255, 0.65)';
    ctx.lineWidth = 2;
    drawRoundRect(ctx, 47, 47, W - 94, H - 94, 28);
    ctx.stroke();

    // Inner portrait celestial gold frame
    ctx.strokeStyle = urBorder;
    ctx.lineWidth = 7.5;
    drawRoundRect(ctx, px - 6, py - 6, pw + 12, ph + 12, pr + 4);
    ctx.stroke();

    // Translucent layered crystal corner medallions
    const drawUrCorner = (cx, cy, sx, sy) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(sx, sy);
      ctx.fillStyle = 'rgba(255, 244, 214, 0.14)';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(66, 0);
      ctx.lineTo(44, 22);
      ctx.lineTo(22, 22);
      ctx.lineTo(22, 44);
      ctx.lineTo(0, 66);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#FFF0C2';
      ctx.lineWidth = 3;
      ctx.stroke();
      drawFourPointStar(ctx, 18, 18, 14, 4, '#FFF6DA');
      ctx.restore();
    };
    drawUrCorner(px - 10, py - 10, 1, 1);
    drawUrCorner(px + pw + 10, py - 10, -1, 1);
    drawUrCorner(px - 10, py + ph + 10, 1, -1);
    drawUrCorner(px + pw + 10, py + ph + 10, -1, -1);
  }
  ctx.restore();

  // --- 4. Top Header Bar (Name, Rarity Emblem, Card Serial Number) ---
  ctx.save();
  // Clean dark obsidian luxury header strip backing so name/code stay razor crisp on all rarities
  const headerY = 50;
  const headerH = 92;
  drawRoundRect(ctx, 56, headerY, W - 112, headerH, 16);
  ctx.fillStyle = 'rgba(7, 10, 22, 0.82)';
  ctx.fill();
  ctx.strokeStyle = rarity === 'UR'
    ? 'rgba(235, 203, 135, 0.55)'
    : rarity === 'SSR'
      ? 'rgba(235, 203, 135, 0.42)'
      : rarity === 'SR'
        ? 'rgba(184, 168, 255, 0.40)'
        : 'rgba(165, 198, 236, 0.28)';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Protect header typography from holo glare in maskCanvas!
  mctx.fillStyle = 'rgb(42, 0, 235)';
  drawRoundRect(mctx, 60, headerY + 4, W - 120, headerH - 8, 12);
  mctx.fill();

  // Rarity emblem pill on top-left
  const badgeX = 72;
  const badgeY = headerY + 15;
  const badgeW = rarity === 'SSR' ? 126 : 108;
  const badgeH = 62;
  const badgeBg = ctx.createLinearGradient(badgeX, badgeY, badgeX + badgeW, badgeY + badgeH);
  if (rarity === 'UR') {
    badgeBg.addColorStop(0, '#FFF5D1');
    badgeBg.addColorStop(0.5, '#EBCB87');
    badgeBg.addColorStop(1, '#B88936');
  } else if (rarity === 'SSR') {
    badgeBg.addColorStop(0, '#FFEAB0');
    badgeBg.addColorStop(1, '#C48E35');
  } else if (rarity === 'SR') {
    badgeBg.addColorStop(0, '#D4C2FF');
    badgeBg.addColorStop(1, '#7954D9');
  } else {
    badgeBg.addColorStop(0, '#D7E7FA');
    badgeBg.addColorStop(1, '#6C90C2');
  }
  drawRoundRect(ctx, badgeX, badgeY, badgeW, badgeH, 12);
  ctx.fillStyle = badgeBg;
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = rarity === 'SR' ? '#FFFFFF' : '#101325';
  ctx.font = '800 36px "Cinzel", "Segoe UI", sans-serif';
  ctx.fillText(rarity, badgeX + badgeW * 0.5, badgeY + badgeH * 0.53);

  // Cat Name (Chinese) + subtle English sub-caption
  const nameX = badgeX + badgeW + 24;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#FFF6E6';
  ctx.font = '700 50px "Noto Serif SC", "PingFang SC", "Microsoft YaHei", serif';
  ctx.fillText(cat.name, nameX, badgeY + 46);

  // Small English code / breed subtitle next to or right-aligned
  ctx.textAlign = 'right';
  ctx.fillStyle = rarity === 'UR' || rarity === 'SSR' ? '#EBCB87' : rarity === 'SR' ? '#D6C7FF' : '#AFC7E8';
  ctx.font = '600 24px "Cinzel", "Segoe UI", monospace';
  ctx.fillText(cat.code, W - 68, badgeY + 28);

  ctx.fillStyle = 'rgba(255, 241, 219, 0.72)';
  ctx.font = '500 22px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(cat.breed, W - 68, badgeY + 58);
  ctx.restore();

  // --- 5. Bottom Collector Plaque (Title, Short Flavor Description, Compact Mini Stat Bars) ---
  ctx.save();
  const footX = 68;
  const footY = py + ph + 24;
  const footW = W - 136;
  const footH = H - footY - 54;

  // Translucent dark velvet footer box for razor-sharp typography legibility
  drawRoundRect(ctx, footX, footY, footW, footH, 18);
  ctx.fillStyle = 'rgba(8, 11, 24, 0.84)';
  ctx.fill();
  ctx.strokeStyle = rarity === 'UR'
    ? 'rgba(235, 203, 135, 0.65)'
    : rarity === 'SSR'
      ? 'rgba(235, 203, 135, 0.48)'
      : rarity === 'SR'
        ? 'rgba(184, 168, 255, 0.45)'
        : 'rgba(165, 198, 236, 0.34)';
  ctx.lineWidth = 2.2;
  ctx.stroke();

  // Protect footer text area in maskCanvas (reduce foil interference over text!)
  mctx.fillStyle = 'rgb(28, 0, 220)';
  drawRoundRect(mctx, footX + 6, footY + 6, footW - 12, footH - 12, 14);
  mctx.fill();

  // Exclusive Title + subtle gold divider
  const padX = footX + 26;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = rarity === 'UR' || rarity === 'SSR' ? '#F3D287' : rarity === 'SR' ? '#D6C4FF' : '#BCD6F7';
  ctx.font = '700 32px "Noto Serif SC", "PingFang SC", "Microsoft YaHei", serif';
  ctx.fillText(`✦ ${cat.title}`, padX, footY + 46);

  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(255, 241, 219, 0.48)';
  ctx.font = '600 20px "Cinzel", "Segoe UI", sans-serif';
  ctx.fillText(`MEOWVERSE · ${cat.enName}`, footX + footW - 26, footY + 44);

  // Subtle horizontal rule
  ctx.strokeStyle = 'rgba(235, 203, 135, 0.22)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(padX, footY + 62);
  ctx.lineTo(footX + footW - 26, footY + 62);
  ctx.stroke();

  // Short witty description (single crisp line, auto-scaled if long)
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(255, 244, 226, 0.90)';
  let descFontSize = 25;
  ctx.font = `400 ${descFontSize}px "PingFang SC", "Microsoft YaHei", sans-serif`;
  const maxDescW = footW - 52;
  while (ctx.measureText(cat.desc).width > maxDescW && descFontSize > 19) {
    descFontSize -= 1;
    ctx.font = `400 ${descFontSize}px "PingFang SC", "Microsoft YaHei", sans-serif`;
  }
  ctx.fillText(cat.desc, padX, footY + 102);

  // Compact 4 mini stat bars (2×2 neat grid at bottom, unobtrusive!)
  const stats = [
    { label: '可爱', val: cat.stats.cuteness },
    { label: '粘人', val: cat.stats.clinginess },
    { label: '干饭', val: cat.stats.appetite },
    { label: '拆家', val: cat.stats.chaos },
  ];
  const barColor = rarity === 'UR' ? '#F3D287' : rarity === 'SSR' ? '#EBCB87' : rarity === 'SR' ? '#B8A8FF' : '#85B3E8';
  const colW = (footW - 76) * 0.5;
  stats.forEach((st, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const sx = padX + col * (colW + 24);
    const sy = footY + 136 + row * 40;

    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(255, 241, 219, 0.68)';
    ctx.font = '500 20px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(st.label, sx, sy);

    const trackX = sx + 54;
    const trackY = sy - 12;
    const trackW = colW - 102;
    const trackH = 8;

    drawRoundRect(ctx, trackX, trackY, trackW, trackH, 4);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.11)';
    ctx.fill();

    const fillW = Math.max(6, (clamp(st.val, 0, 100) / 100) * trackW);
    drawRoundRect(ctx, trackX, trackY, fillW, trackH, 4);
    ctx.fillStyle = barColor;
    ctx.fill();

    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255, 241, 219, 0.78)';
    ctx.font = '600 19px "Segoe UI", monospace';
    ctx.fillText(String(st.val), sx + colW, sy);
  });
  ctx.restore();

  return { frontCanvas, maskCanvas, crop };
}

/**
 * Create a Three.js Texture from a transparent cat cutout aligned identically to the card's
 * portrait crop, with generous overflow headroom at top & sides so ears/paws break out of the card border!
 */
export function createPopoutCutoutTexture(cat, cutoutImg, crop) {
  const W = CARD_TEX_W;
  const H = CARD_TEX_H;
  // Slightly oversized canvas (1.28x height/width) centered on card so popped-out ears/paws never clip at mesh edge
  const padX = Math.round(W * 0.14);
  const padY = Math.round(H * 0.14);
  const cw = W + padX * 2;
  const ch = H + padY * 2;

  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');

  const px = padX + Math.round(PORTRAIT_RECT.x * W);
  const py = padY + Math.round(PORTRAIT_RECT.y * H);
  const pw = Math.round(PORTRAIT_RECT.w * W);
  const ph = Math.round(PORTRAIT_RECT.h * H);

  // Draw the cutout seamlessly mapped to the exact portrait scale, allowing ears above sy to extend naturally!
  const scaleX = pw / crop.sw;
  const scaleY = ph / crop.sh;
  const drawX = px - crop.sx * scaleX;
  const drawY = py - crop.sy * scaleY;
  const drawW = (cutoutImg.naturalWidth || cutoutImg.width) * scaleX;
  const drawH = (cutoutImg.naturalHeight || cutoutImg.height) * scaleY;

  // Clip bottom edge cleanly to the bottom of the portrait plaque so the cat emerges FROM the card window,
  // while leaving top, left, and right completely OPEN so ears, head, and paws break across the borders!
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, cw, py + ph - 6);
  ctx.clip();
  ctx.drawImage(cutoutImg, drawX, drawY, drawW, drawH);

  // Gentle bottom feather right at the lower portrait edge using a SINGLE full-canvas destination-in gradient!
  ctx.globalCompositeOperation = 'destination-in';
  const fadeBottom = py + ph - 4;
  const fade = ctx.createLinearGradient(0, 0, 0, fadeBottom);
  const stopStart = clamp((py + ph - 76) / Math.max(fadeBottom, 1), 0, 0.96);
  fade.addColorStop(0, 'rgba(0,0,0,1)');
  fade.addColorStop(stopStart, 'rgba(0,0,0,1)');
  fade.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, cw, ch);
  ctx.restore();

  // Fast, silky soft contact shadow via low-res downsample + bilinear upsample (zero software ctx.filter stall!)
  const tinyCanvas = document.createElement('canvas');
  tinyCanvas.width = 48;
  tinyCanvas.height = Math.round(48 * (ch / cw));
  const tinyCtx = tinyCanvas.getContext('2d');
  tinyCtx.drawImage(canvas, 0, 0, tinyCanvas.width, tinyCanvas.height);
  tinyCtx.globalCompositeOperation = 'source-in';
  tinyCtx.fillStyle = 'rgba(4, 6, 18, 0.86)';
  tinyCtx.fillRect(0, 0, tinyCanvas.width, tinyCanvas.height);

  const shadowCanvas = document.createElement('canvas');
  shadowCanvas.width = 256;
  shadowCanvas.height = Math.round(256 * (ch / cw));
  const sctx = shadowCanvas.getContext('2d');
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(tinyCanvas, 0, 0, shadowCanvas.width, shadowCanvas.height);

  const cutoutTex = new THREE.CanvasTexture(canvas);
  cutoutTex.colorSpace = THREE.SRGBColorSpace;
  cutoutTex.anisotropy = 8;

  const shadowTex = new THREE.CanvasTexture(shadowCanvas);
  shadowTex.anisotropy = 4;

  return {
    cutoutTex,
    shadowTex,
    padRatioX: cw / W,
    padRatioY: ch / H,
  };
}

/**
 * Export a crisp, collectible-grade PNG data URL for any cat card with full rounded border & text.
 */
export function exportCardToPngDataUrl(cat, photoImg, cutoutImg = null) {
  const { frontCanvas } = renderCardCanvases(cat, photoImg, cutoutImg, { omitPortraitSubject: false });
  const out = document.createElement('canvas');
  out.width = CARD_TEX_W;
  out.height = CARD_TEX_H;
  const ctx = out.getContext('2d');
  drawRoundRect(ctx, 0, 0, out.width, out.height, 49);
  ctx.clip();
  ctx.drawImage(frontCanvas, 0, 0);
  return out.toDataURL('image/png');
}
