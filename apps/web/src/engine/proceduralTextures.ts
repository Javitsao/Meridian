import * as THREE from 'three';

export interface ProceduralEarthTextureSet {
  day: THREE.Texture;
  night: THREE.Texture;
  clouds: THREE.Texture;
}

type LonLatRing = readonly (readonly [number, number])[];

/**
 * Stylized low-poly landmass silhouettes [lonDeg, latDeg] aligned to standard
 * equirectangular projection (lon in [-180, 180], lat in [-90, 90]) so calibration
 * cities like Taipei (25.03N, 121.57E) and London (51.51N, 0E) sit accurately on land.
 */
const CONTINENT_POLYGONS: readonly LonLatRing[] = [
  // North America
  [
    [-168, 66], [-156, 71], [-134, 69], [-110, 68], [-94, 62], [-80, 62],
    [-64, 59], [-55, 52], [-66, 44], [-74, 40], [-81, 31], [-81, 25],
    [-90, 29], [-97, 26], [-97, 19], [-88, 16], [-83, 10], [-78, 8],
    [-84, 10], [-92, 15], [-105, 20], [-112, 28], [-117, 32], [-124, 40],
    [-125, 49], [-136, 58], [-152, 60], [-164, 55], [-168, 66],
  ],
  // Greenland
  [
    [-52, 60], [-42, 60], [-32, 68], [-20, 76], [-24, 82], [-48, 82],
    [-68, 76], [-56, 68], [-52, 60],
  ],
  // South America
  [
    [-78, 9], [-71, 12], [-61, 10], [-50, 2], [-35, -6], [-38, -14],
    [-42, -23], [-52, -33], [-64, -42], [-68, -55], [-74, -52], [-73, -38],
    [-71, -18], [-81, -5], [-78, 9],
  ],
  // Europe & Scandinavia
  [
    [-10, 36], [-9, 43], [-2, 44], [-5, 48], [2, 51], [8, 54], [10, 58],
    [5, 61], [15, 68], [28, 71], [42, 67], [60, 68], [60, 52], [44, 44],
    [36, 46], [28, 41], [23, 37], [15, 38], [12, 44], [5, 43], [-4, 36],
    [-10, 36],
  ],
  // Great Britain & Ireland (London 51.51N, 0E)
  [
    [-6, 50], [2, 51], [1, 54], [-2, 58], [-6, 58], [-7, 54], [-6, 50],
  ],
  // Africa
  [
    [-17, 15], [-13, 28], [-6, 36], [10, 37], [12, 33], [25, 32], [33, 31],
    [43, 12], [51, 11], [41, -2], [40, -14], [33, -26], [20, -35], [15, -26],
    [12, -12], [9, 4], [-5, 5], [-15, 11], [-17, 15],
  ],
  // Asia & Eurasia
  [
    [28, 41], [40, 42], [50, 40], [60, 52], [60, 68], [85, 73], [115, 74],
    [145, 72], [175, 66], [162, 55], [142, 54], [135, 43], [129, 35],
    [124, 40], [119, 39], [122, 31], [119, 24], [110, 20], [108, 12],
    [101, 13], [103, 2], [98, 8], [92, 22], [82, 16], [77, 8], [72, 20],
    [66, 25], [56, 26], [50, 29], [44, 13], [35, 29], [36, 37], [28, 41],
  ],
  // Taiwan (Taipei 25.03N, 121.57E)
  [
    [120.1, 22.0], [121.1, 22.0], [122.0, 25.0], [121.5, 25.3], [120.4, 24.1],
    [120.1, 22.0],
  ],
  // Japan
  [
    [130, 31], [135, 34], [141, 36], [142, 41], [145, 44], [140, 43],
    [136, 36], [130, 33], [130, 31],
  ],
  // Indonesia / Borneo / New Guinea stylized blocks
  [
    [96, 5], [105, -6], [116, -8], [118, -3], [106, -3], [96, 5],
  ],
  [
    [109, 1], [118, 5], [117, -3], [110, -3], [109, 1],
  ],
  // Australia
  [
    [114, -22], [123, -17], [131, -12], [137, -15], [143, -11], [153, -27],
    [150, -37], [140, -38], [130, -32], [115, -34], [114, -22],
  ],
  // New Zealand
  [
    [167, -46], [174, -41], [178, -37], [173, -35], [170, -43], [167, -46],
  ],
  // Antarctica
  [
    [-180, -72], [-120, -74], [-60, -64], [0, -70], [60, -68], [120, -67],
    [180, -72], [180, -90], [-180, -90], [-180, -72],
  ],
];

interface CityCluster {
  lon: number;
  lat: number;
  intensity: number;
  spreadDeg: number;
}

const NIGHT_CITY_CLUSTERS: readonly CityCluster[] = [
  { lon: 121.56, lat: 25.03, intensity: 1.0, spreadDeg: 1.6 }, // Taipei
  { lon: 139.69, lat: 35.69, intensity: 1.0, spreadDeg: 2.5 }, // Tokyo
  { lon: 126.98, lat: 37.57, intensity: 0.9, spreadDeg: 1.8 }, // Seoul
  { lon: 121.47, lat: 31.23, intensity: 1.0, spreadDeg: 2.8 }, // Shanghai
  { lon: 116.4, lat: 39.9, intensity: 0.95, spreadDeg: 2.5 }, // Beijing
  { lon: 114.17, lat: 22.32, intensity: 0.95, spreadDeg: 2.0 }, // Hong Kong / PRD
  { lon: 103.82, lat: 1.35, intensity: 0.85, spreadDeg: 1.4 }, // Singapore
  { lon: 100.5, lat: 13.76, intensity: 0.8, spreadDeg: 1.6 }, // Bangkok
  { lon: 77.21, lat: 28.61, intensity: 0.95, spreadDeg: 3.0 }, // Delhi
  { lon: 72.88, lat: 19.08, intensity: 0.9, spreadDeg: 2.4 }, // Mumbai
  { lon: 55.27, lat: 25.2, intensity: 0.85, spreadDeg: 1.8 }, // Dubai
  { lon: 31.24, lat: 30.04, intensity: 0.9, spreadDeg: 2.0 }, // Cairo / Nile
  { lon: 28.98, lat: 41.01, intensity: 0.85, spreadDeg: 2.0 }, // Istanbul
  { lon: 37.62, lat: 55.76, intensity: 0.9, spreadDeg: 2.5 }, // Moscow
  { lon: 13.4, lat: 52.52, intensity: 0.9, spreadDeg: 3.2 }, // Central Europe
  { lon: 2.35, lat: 48.86, intensity: 0.95, spreadDeg: 2.8 }, // Paris
  { lon: -0.12, lat: 51.51, intensity: 1.0, spreadDeg: 2.5 }, // London
  { lon: -3.7, lat: 40.42, intensity: 0.8, spreadDeg: 2.0 }, // Madrid
  { lon: 12.5, lat: 41.9, intensity: 0.85, spreadDeg: 2.2 }, // Italy
  { lon: -74.01, lat: 40.71, intensity: 1.0, spreadDeg: 3.5 }, // US Northeast
  { lon: -87.63, lat: 41.88, intensity: 0.9, spreadDeg: 2.8 }, // Chicago / Midwest
  { lon: -80.19, lat: 25.76, intensity: 0.8, spreadDeg: 2.0 }, // Florida
  { lon: -95.37, lat: 29.76, intensity: 0.85, spreadDeg: 2.4 }, // Texas
  { lon: -118.24, lat: 34.05, intensity: 0.95, spreadDeg: 2.6 }, // Los Angeles
  { lon: -122.42, lat: 37.77, intensity: 0.85, spreadDeg: 2.0 }, // Bay Area
  { lon: -99.13, lat: 19.43, intensity: 0.85, spreadDeg: 2.0 }, // Mexico City
  { lon: -46.63, lat: -23.55, intensity: 0.9, spreadDeg: 2.4 }, // Sao Paulo
  { lon: -58.38, lat: -34.6, intensity: 0.8, spreadDeg: 1.8 }, // Buenos Aires
  { lon: 28.04, lat: -26.2, intensity: 0.75, spreadDeg: 1.8 }, // Johannesburg
  { lon: 151.21, lat: -33.87, intensity: 0.85, spreadDeg: 1.8 }, // Sydney
  { lon: 144.96, lat: -37.81, intensity: 0.8, spreadDeg: 1.6 }, // Melbourne
];

function lonToX(lonDeg: number, width: number): number {
  return ((lonDeg + 180) / 360) * width;
}

function latToY(latDeg: number, height: number): number {
  return ((90 - latDeg) / 180) * height;
}

/** Deterministic PRNG (Mulberry32) so procedural textures are reproducible across runs. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function tryCreateCanvas2D(
  width: number,
  height: number,
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    return { canvas, ctx };
  } catch {
    return null;
  }
}

function createDataTextureFallback(
  width: number,
  height: number,
  fillPixel: (u: number, v: number) => readonly [number, number, number, number],
): THREE.DataTexture {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const v = 1 - y / (height - 1);
    for (let x = 0; x < width; x++) {
      const u = x / (width - 1);
      const [r, g, b, a] = fillPixel(u, v);
      const idx = (y * width + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = a;
    }
  }
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

function drawContinentPolygons(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  for (const ring of CONTINENT_POLYGONS) {
    ctx.beginPath();
    ring.forEach(([lon, lat], idx) => {
      const x = lonToX(lon, width);
      const y = latToY(lat, height);
      if (idx === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    });
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}

function createProceduralDayTexture(width = 1024, height = 512): THREE.Texture {
  const created = tryCreateCanvas2D(width, height);
  if (!created) {
    return createDataTextureFallback(64, 32, (u, v) => {
      const latBand = Math.abs(v - 0.5) * 2;
      const land = Math.sin(u * Math.PI * 6) * Math.cos(v * Math.PI * 3) > 0.25;
      if (latBand > 0.85) return [190, 215, 232, 255];
      if (land) return [36, 78, 86, 255];
      return [12, 34, 62, 255];
    });
  }

  const { canvas, ctx } = created;

  // Deep tactical ocean gradient
  const ocean = ctx.createLinearGradient(0, 0, 0, height);
  ocean.addColorStop(0.0, '#13304d');
  ocean.addColorStop(0.2, '#0c2747');
  ocean.addColorStop(0.5, '#0a2240');
  ocean.addColorStop(0.8, '#0c2747');
  ocean.addColorStop(1.0, '#163554');
  ctx.fillStyle = ocean;
  ctx.fillRect(0, 0, width, height);

  // Subtle aerospace graticule lines every 15 degrees
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.11)';
  ctx.lineWidth = 1;
  for (let lon = -180; lon <= 180; lon += 15) {
    const x = lonToX(lon, width);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let lat = -75; lat <= 75; lat += 15) {
    const y = latToY(lat, height);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  // Highlight Equator and Prime Meridian faintly
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.24)';
  ctx.beginPath();
  ctx.moveTo(0, latToY(0, height));
  ctx.lineTo(width, latToY(0, height));
  ctx.moveTo(lonToX(0, width), 0);
  ctx.lineTo(lonToX(0, width), height);
  ctx.stroke();

  // Stylized landmasses with crisp coastlines
  const landGradient = ctx.createLinearGradient(0, 0, 0, height);
  landGradient.addColorStop(0.0, '#64748b');
  landGradient.addColorStop(0.22, '#24524a');
  landGradient.addColorStop(0.5, '#2b5d50');
  landGradient.addColorStop(0.78, '#285249');
  landGradient.addColorStop(1.0, '#94a3b8');

  ctx.fillStyle = landGradient;
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
  ctx.lineWidth = 1.4;
  drawContinentPolygons(ctx, width, height);

  // Polar ice tint
  ctx.fillStyle = 'rgba(203, 224, 240, 0.42)';
  ctx.fillRect(0, 0, width, height * 0.055);
  ctx.fillRect(0, height * 0.91, width, height * 0.09);

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function createProceduralNightTexture(width = 1024, height = 512): THREE.Texture {
  const created = tryCreateCanvas2D(width, height);
  if (!created) {
    return createDataTextureFallback(64, 32, (u, v) => {
      const spark = Math.sin(u * 47.3) * Math.cos(v * 29.1) > 0.86;
      return spark ? [255, 196, 98, 255] : [3, 6, 14, 255];
    });
  }

  const { canvas, ctx } = created;
  ctx.fillStyle = '#02050c';
  ctx.fillRect(0, 0, width, height);

  // Faint dark landmass silhouettes for spatial context on night side
  ctx.fillStyle = 'rgba(15, 28, 48, 0.35)';
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.08)';
  ctx.lineWidth = 1;
  drawContinentPolygons(ctx, width, height);

  // Warm city light hubs + deterministic urban scatter
  const rand = mulberry32(25544);
  for (const cluster of NIGHT_CITY_CLUSTERS) {
    const cx = lonToX(cluster.lon, width);
    const cy = latToY(cluster.lat, height);
    const radiusPx = Math.max(4, (cluster.spreadDeg / 360) * width * 1.8);

    const glow = ctx.createRadialGradient(cx, cy, 0.5, cx, cy, radiusPx);
    glow.addColorStop(0, `rgba(255, 232, 168, ${0.95 * cluster.intensity})`);
    glow.addColorStop(0.35, `rgba(251, 176, 64, ${0.58 * cluster.intensity})`);
    glow.addColorStop(1, 'rgba(245, 158, 11, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, radiusPx, 0, Math.PI * 2);
    ctx.fill();

    // Fine urban corridor pinpoints around each hub
    const points = Math.round(14 * cluster.intensity);
    for (let i = 0; i < points; i++) {
      const angle = rand() * Math.PI * 2;
      const dist = Math.sqrt(rand()) * radiusPx * 0.9;
      const px = cx + Math.cos(angle) * dist;
      const py = cy + Math.sin(angle) * dist;
      const alpha = (0.35 + rand() * 0.65) * cluster.intensity;
      ctx.fillStyle = `rgba(255, 214, 128, ${alpha.toFixed(2)})`;
      ctx.fillRect(px, py, 1.5, 1.5);
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function createProceduralCloudTexture(width = 1024, height = 512): THREE.Texture {
  const created = tryCreateCanvas2D(width, height);
  if (!created) {
    return createDataTextureFallback(64, 32, (u, v) => {
      const band =
        0.5 +
        0.3 * Math.sin(u * Math.PI * 4 + v * 5) +
        0.2 * Math.cos(u * Math.PI * 8 - v * 9);
      const val = Math.max(0, Math.min(255, Math.round(Math.max(0, band - 0.35) * 320)));
      return [val, val, val, 255];
    });
  }

  const { canvas, ctx } = created;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, width, height);

  // Seamless periodic cloud puffs concentrated along ITCZ and mid-latitude jet streams
  const rand = mulberry32(42920);
  const stormBands = [-52, -38, -8, 6, 36, 54];
  for (let i = 0; i < 360; i++) {
    const lon = rand() * 360 - 180;
    const bandLat = stormBands[i % stormBands.length] ?? 0;
    const lat = Math.max(-80, Math.min(80, bandLat + (rand() - 0.5) * 26));
    const cx = lonToX(lon, width);
    const cy = latToY(lat, height);
    const rx = 14 + rand() * 48;
    const ry = 6 + rand() * 18;
    const opacity = 0.08 + rand() * 0.22;

    // Draw wrapped copies at -width and +width so horizontal seam at +/-180 deg is seamless
    for (const offset of [-width, 0, width]) {
      ctx.save();
      ctx.translate(cx + offset, cy);
      ctx.scale(1, ry / rx);
      const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
      grad.addColorStop(0, `rgba(255, 255, 255, ${opacity.toFixed(3)})`);
      grad.addColorStop(0.55, `rgba(220, 235, 255, ${(opacity * 0.45).toFixed(3)})`);
      grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Generate a complete offline procedural Earth texture set (day, night, clouds).
 * Works in both browser (CanvasTexture) and headless Node/Vitest (DataTexture).
 */
export function createProceduralEarthTextures(
  width = 1024,
  height = 512,
): ProceduralEarthTextureSet {
  return {
    day: createProceduralDayTexture(width, height),
    night: createProceduralNightTexture(width, height),
    clouds: createProceduralCloudTexture(width, height),
  };
}
