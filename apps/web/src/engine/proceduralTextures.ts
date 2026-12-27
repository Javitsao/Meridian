import * as THREE from 'three';

export interface ProceduralEarthTextureSet {
  day: THREE.Texture;
  night: THREE.Texture;
  clouds: THREE.Texture;
}

type LonLatRing = readonly (readonly [number, number])[];

/**
 * Detailed equirectangular landmass silhouettes [lonDeg, latDeg] aligned to
 * standard projection (lon in [-180, 180], lat in [-90, 90]) with organic
 * fractal coastline subdivision so offline fallback Earth renders realistically.
 */
const CONTINENT_POLYGONS: readonly LonLatRing[] = [
  // North America & Central America
  [
    [-168, 66], [-163, 70], [-156, 71.3], [-141, 70], [-133, 69.5], [-124, 70],
    [-110, 68.5], [-96, 68], [-88, 63], [-94, 60], [-88, 56], [-80, 52],
    [-78, 55], [-79, 62], [-66, 60], [-64, 58], [-56, 52], [-60, 47],
    [-66, 44], [-70, 42], [-74, 40.5], [-76, 36], [-81, 31], [-80.2, 25.5],
    [-82, 25.5], [-83, 29], [-89, 29.2], [-94, 29.5], [-97.5, 26], [-97, 21],
    [-91, 18.5], [-90, 21.3], [-87, 21.3], [-88.2, 16], [-83.5, 15], [-83.5, 10],
    [-79.5, 9], [-77.5, 8], [-80, 7.5], [-84, 9.5], [-87, 12.5], [-92, 14.8],
    [-97, 16], [-104, 19], [-106, 23], [-110, 27], [-114, 31.5], [-111, 24],
    [-110, 23], [-113, 27.5], [-117.2, 32.5], [-120.5, 34.5], [-122.5, 37.8],
    [-124.5, 42], [-124.5, 48.3], [-128, 51], [-133, 55], [-139, 59.5],
    [-147, 61], [-152, 59.5], [-159, 56], [-164, 55], [-162, 58.5], [-166, 60],
    [-165, 63], [-168, 66],
  ],
  // Cuba & Hispaniola
  [[-84.8, 22], [-80, 23.2], [-74.2, 20.2], [-77, 19.8], [-82, 21.8], [-84.8, 22]],
  [[-74.4, 18.5], [-71.5, 19.8], [-68.4, 18.5], [-70, 18], [-74.4, 18.5]],
  // Baffin Island & Ellesmere
  [[-80, 70], [-73, 73], [-64, 67], [-66, 62.5], [-74, 64.5], [-80, 70]],
  [[-86, 77], [-75, 82.5], [-62, 82], [-72, 77.5], [-86, 77]],
  // Greenland
  [
    [-52, 60], [-44, 60], [-39, 65], [-30, 68.5], [-21, 74], [-18, 81],
    [-32, 83.3], [-52, 82], [-66, 78], [-58, 74], [-53, 68], [-52, 60],
  ],
  // Iceland
  [[-24, 64.5], [-22, 66.2], [-14, 66], [-14.5, 64], [-21, 63.6], [-24, 64.5]],
  // South America
  [
    [-78, 9], [-75, 11], [-71.5, 12], [-64, 10.5], [-60, 8.5], [-52, 4.5],
    [-49, 0], [-42, -2.5], [-35, -5.8], [-34.8, -8.5], [-38.5, -13], [-39.5, -18],
    [-41, -22.5], [-46, -24], [-49, -28], [-53.5, -34], [-57.5, -35.5], [-62, -39],
    [-65, -43], [-67.5, -47], [-68.5, -52.5], [-66, -55], [-71, -55.5], [-74.5, -52],
    [-74.5, -46], [-73, -38], [-71.5, -30], [-70.5, -18.5], [-76.5, -14],
    [-81.3, -5], [-80, -1], [-78, 3], [-78, 9],
  ],
  // Western & Central Europe + Iberia + Italy + Greece
  [
    [-9.5, 37], [-9.2, 43], [-1.8, 43.5], [-4.5, 48.2], [-1.5, 49.5], [2, 51],
    [5, 53], [8.5, 54], [8.5, 57], [10.5, 57.5], [10.5, 54.5], [14, 54],
    [19, 54.6], [21, 56], [24, 57.5], [28, 60], [32, 60], [42, 66], [60, 68],
    [60, 50], [47, 46], [40, 46], [37, 45], [33, 46], [29, 44], [28, 41.2],
    [25.5, 40.5], [23.5, 38], [22.5, 36.5], [20, 39], [19, 42], [14, 45.5],
    [12.5, 44], [16, 41], [18.5, 40], [16, 38], [13.5, 41], [10, 44],
    [7.5, 43.8], [4, 43.3], [3, 42], [0, 39], [-2, 36.7], [-5.5, 36], [-9.5, 37],
  ],
  // Scandinavia
  [
    [5, 59], [5.5, 62], [11, 65], [16, 68.5], [24, 70.8], [31, 70], [40, 67],
    [34, 65], [28, 60.2], [21.5, 60.5], [22, 64], [25, 65.5], [21, 64],
    [18, 60.5], [16, 56.5], [13, 55.5], [11.5, 58], [10, 59.5], [7, 58], [5, 59],
  ],
  // Great Britain & Ireland
  [[-5.5, 50], [-3, 51.3], [-4.8, 53], [-3.2, 54.8], [-5.5, 57.5], [-3, 58.6], [-1.8, 57.5], [-2, 55.8], [0, 53.5], [1.7, 52.5], [1.4, 51.2], [-2, 50.6], [-5.5, 50]],
  [[-10.2, 51.8], [-9.8, 54.3], [-6, 55.2], [-6, 52.3], [-10.2, 51.8]],
  // Sicily & Sardinia
  [[12.5, 37.8], [15.6, 38.2], [15, 36.7], [12.5, 37.8]],
  [[8.2, 39], [9.6, 41.2], [9.7, 39.1], [8.2, 39]],
  // Africa
  [
    [-17.5, 14.8], [-16.5, 20], [-13, 27.5], [-9.5, 32], [-6, 35.8], [0, 35.8],
    [9.5, 37.2], [11, 34], [15, 32], [20, 32.5], [25, 31.5], [32.5, 31.2],
    [34, 27.5], [38, 21], [42.5, 13], [43.5, 11.5], [51.3, 11.8], [49, 6],
    [41, -1.5], [39.5, -7], [40.5, -14.5], [35, -19.5], [35.5, -24], [32.5, -27],
    [28, -33], [20, -34.8], [18, -33.5], [15, -26.5], [12, -17], [13.5, -11],
    [9, -2], [9.5, 4], [4.5, 4.5], [-1, 5.2], [-7.5, 4.5], [-13.5, 9],
    [-16.5, 12], [-17.5, 14.8],
  ],
  // Madagascar
  [[44, -25], [47, -25.2], [50.2, -15.5], [49.3, -12], [47, -15], [44.2, -20], [44, -25]],
  // Eurasia & Asia (Arabia, India, SE Asia, East Asia, Siberia)
  [
    [26.5, 40], [32, 42], [40, 41.5], [48, 40], [52, 41], [54, 46], [60, 50],
    [60, 68], [72, 72.5], [88, 73.5], [105, 77], [122, 73.5], [142, 72.5],
    [164, 70], [179.5, 66.5], [173, 62.5], [163, 60], [162, 54.5], [156.5, 51],
    [155.5, 56], [160, 61], [150, 59.5], [140, 56], [136, 54], [141, 52],
    [139, 47], [135, 43.5], [131, 42.5], [129.3, 35.1], [126.5, 34.8], [126.5, 37.5],
    [124.5, 39.8], [121.5, 39], [118, 39], [120, 37], [122.5, 37], [119.5, 34],
    [121.8, 31.2], [121.2, 28], [119.5, 25], [116.5, 23], [113.5, 22.2],
    [110.5, 20.5], [108, 21.5], [106.5, 19], [109.2, 13], [106, 9], [104.5, 10.5],
    [100.5, 13.5], [100, 9.5], [103.8, 1.3], [101, 3.5], [98.5, 8], [97, 16.5],
    [94.5, 16], [92, 22], [88.5, 21.8], [85, 19.5], [80.3, 13.5], [77.5, 8.1],
    [75.5, 12], [72.8, 19], [69, 22.5], [66.5, 25], [60, 25.5], [56.5, 27],
    [50.5, 29.8], [51, 25.5], [56.2, 25.8], [59.8, 22.5], [53, 16.5], [44.5, 12.8],
    [43.4, 13], [39, 21.5], [35, 29.5], [35.5, 34], [36, 36.8], [30, 36.5],
    [27, 37.5], [26.5, 40],
  ],
  // Sri Lanka
  [[79.8, 9.6], [81.8, 7.6], [80.7, 6], [79.8, 7.2], [79.8, 9.6]],
  // Taiwan (Taipei 25.03N, 121.57E)
  [[120.05, 22.5], [120.75, 21.95], [121.5, 23.0], [122.0, 25.05], [121.5, 25.3], [120.7, 24.4], [120.05, 22.5]],
  // Hainan
  [[108.7, 19.2], [110.5, 20.1], [110.9, 19], [109.5, 18.2], [108.7, 19.2]],
  // Japan (Kyushu, Honshu, Hokkaido)
  [[129.6, 31.2], [131.5, 31.5], [131.8, 33.4], [130, 33.8], [129.6, 31.2]],
  [
    [131, 34], [135.5, 34.4], [139.8, 35.1], [140.9, 36.2], [141.8, 39.5],
    [141.3, 41.4], [140, 40.8], [139, 37.8], [136.8, 37], [135.5, 35.6],
    [131.8, 34.5], [131, 34],
  ],
  [[140.2, 41.5], [143.5, 42.2], [145.6, 43.4], [144, 44.3], [141.7, 45.4], [141, 43.3], [140.2, 41.5]],
  // Sakhalin
  [[141.8, 46], [143.5, 48], [143.2, 54], [142, 53.5], [141.8, 46]],
  // Philippines (Luzon & Mindanao)
  [[120, 14.2], [121.8, 13.8], [124, 13], [122.6, 17], [121, 18.5], [119.8, 16.5], [120, 14.2]],
  [[122, 6.8], [125.6, 6], [126.5, 8.2], [125.5, 9.8], [123, 8.5], [122, 6.8]],
  // Sumatra, Java, Borneo, Sulawesi, New Guinea
  [[95.3, 5.5], [99, 3.5], [104, -1.5], [105.8, -5.8], [104, -5.8], [100, -1], [95.3, 5.5]],
  [[105.4, -6.5], [110, -6.9], [114.4, -7.8], [114.2, -8.7], [108, -7.8], [105.4, -6.5]],
  [[109, 1.5], [112, 2.8], [116.5, 6.8], [119, 5], [117.5, 1], [116, -3.8], [111.5, -3.2], [109, 1.5]],
  [[119, -5.4], [121.5, -4.5], [123, -1], [125, 1.5], [121, 1], [119, -1.5], [119, -5.4]],
  [[131, -1.5], [136, -2.5], [141, -2.6], [147, -6.8], [150.5, -10.2], [147, -9.5], [141, -8.5], [136.5, -4.8], [132.5, -3.8], [131, -1.5]],
  // Australia & Tasmania
  [
    [113.5, -22], [116.5, -20.5], [122.2, -17.5], [126.5, -14], [131, -12],
    [136.5, -12.3], [136.5, -15.5], [141, -16.8], [142.5, -10.8], [145.5, -15.5],
    [150.5, -22], [153.5, -27.5], [151.5, -33.5], [150, -37.5], [145, -38.5],
    [140.5, -37.8], [136, -34.8], [131, -31.8], [124, -33.5], [115.2, -34.2],
    [115.5, -31], [113.5, -25.5], [113.5, -22],
  ],
  [[144.8, -40.8], [148.3, -41.2], [147.2, -43.5], [145.2, -42.5], [144.8, -40.8]],
  // New Zealand (North & South Islands)
  [[172.8, -34.5], [176, -37.5], [178.4, -37.8], [175.4, -41.5], [174.2, -39.2], [172.8, -34.5]],
  [[172.8, -41], [174.2, -41.8], [170.5, -45.8], [166.5, -46.2], [168, -44], [171, -42.2], [172.8, -41]],
  // Antarctica
  [
    [-180, -72], [-150, -74.5], [-120, -73.8], [-90, -72], [-64, -64.5],
    [-57, -64], [-45, -75], [-20, -71], [0, -70], [30, -69], [60, -67.5],
    [90, -66.5], [120, -66.8], [150, -68.5], [170, -71.5], [180, -72],
    [180, -90], [-180, -90], [-180, -72],
  ],
];

interface BiomePatch {
  lon: number;
  lat: number;
  rxDeg: number;
  ryDeg: number;
  color: string;
  alpha: number;
  rotRad?: number;
}

const BIOME_PATCHES: readonly BiomePatch[] = [
  // Arid deserts (Sahara, Arabia, Central Asia, Gobi, Outback, SW North America, Atacama/Kalahari)
  { lon: 8, lat: 23, rxDeg: 24, ryDeg: 9.5, color: '#bfa171', alpha: 0.85 },
  { lon: 24, lat: 21, rxDeg: 14, ryDeg: 8.5, color: '#c7a976', alpha: 0.82 },
  { lon: 46, lat: 22, rxDeg: 11, ryDeg: 7.5, color: '#c5a470', alpha: 0.85 },
  { lon: 62, lat: 39, rxDeg: 13, ryDeg: 7.5, color: '#a89268', alpha: 0.72 },
  { lon: 98, lat: 41, rxDeg: 14, ryDeg: 5.5, color: '#a9946e', alpha: 0.72 },
  { lon: 133, lat: -24, rxDeg: 14, ryDeg: 7.5, color: '#b87f52', alpha: 0.82 },
  { lon: -110, lat: 33, rxDeg: 9, ryDeg: 6.5, color: '#a88d67', alpha: 0.72 },
  { lon: 18, lat: -24, rxDeg: 6, ryDeg: 6, color: '#b59466', alpha: 0.65 },
  { lon: -69, lat: -24, rxDeg: 3.5, ryDeg: 8, color: '#ad9069', alpha: 0.7 },
  // Lush equatorial rainforests (Amazon, Congo, SE Asia / Indonesia / New Guinea)
  { lon: -61, lat: -4, rxDeg: 14, ryDeg: 9, color: '#1b4725', alpha: 0.82 },
  { lon: 21, lat: 0, rxDeg: 11, ryDeg: 7.5, color: '#1d4b27', alpha: 0.8 },
  { lon: 110, lat: 1, rxDeg: 16, ryDeg: 9, color: '#1e502a', alpha: 0.75 },
  { lon: 140, lat: -5, rxDeg: 10, ryDeg: 5, color: '#1f512b', alpha: 0.78 },
  // Alpine mountain ranges (Himalayas/Tibet, Andes, Rockies, Alps)
  { lon: 86, lat: 32, rxDeg: 11, ryDeg: 4.5, color: '#aeb7be', alpha: 0.78 },
  { lon: 86, lat: 31, rxDeg: 8, ryDeg: 2.2, color: '#dfe8ef', alpha: 0.75 },
  { lon: -71, lat: -19, rxDeg: 2.8, ryDeg: 14, color: '#9ca4a8', alpha: 0.68 },
  { lon: -112, lat: 46, rxDeg: 4.5, ryDeg: 11, color: '#8f989e', alpha: 0.55 },
  { lon: 10, lat: 46.5, rxDeg: 4.2, ryDeg: 1.8, color: '#cfd9e0', alpha: 0.7 },
  // Polar ice sheets (Greenland & Antarctica)
  { lon: -42, lat: 73, rxDeg: 15, ryDeg: 11, color: '#dce6ef', alpha: 0.88 },
  { lon: 0, lat: -82, rxDeg: 180, ryDeg: 14, color: '#e2ebf2', alpha: 0.9 },
];

interface CityCluster {
  lon: number;
  lat: number;
  intensity: number;
  spreadDeg: number;
}

const NIGHT_CITY_CLUSTERS: readonly CityCluster[] = [
  { lon: 121.56, lat: 25.03, intensity: 1.0, spreadDeg: 1.4 }, // Taipei
  { lon: 120.3, lat: 22.63, intensity: 0.85, spreadDeg: 1.0 }, // Kaohsiung
  { lon: 139.69, lat: 35.69, intensity: 1.0, spreadDeg: 2.2 }, // Tokyo
  { lon: 135.5, lat: 34.69, intensity: 0.92, spreadDeg: 1.6 }, // Osaka
  { lon: 126.98, lat: 37.57, intensity: 0.92, spreadDeg: 1.6 }, // Seoul
  { lon: 121.47, lat: 31.23, intensity: 1.0, spreadDeg: 2.5 }, // Shanghai
  { lon: 116.4, lat: 39.9, intensity: 0.95, spreadDeg: 2.4 }, // Beijing
  { lon: 114.17, lat: 22.32, intensity: 0.95, spreadDeg: 1.8 }, // Hong Kong / PRD
  { lon: 114.3, lat: 30.59, intensity: 0.85, spreadDeg: 1.8 }, // Wuhan
  { lon: 104.06, lat: 30.67, intensity: 0.8, spreadDeg: 1.6 }, // Chengdu
  { lon: 103.82, lat: 1.35, intensity: 0.9, spreadDeg: 1.2 }, // Singapore
  { lon: 100.5, lat: 13.76, intensity: 0.82, spreadDeg: 1.5 }, // Bangkok
  { lon: 106.85, lat: -6.2, intensity: 0.82, spreadDeg: 1.5 }, // Jakarta
  { lon: 121.0, lat: 14.6, intensity: 0.8, spreadDeg: 1.2 }, // Manila
  { lon: 77.21, lat: 28.61, intensity: 0.95, spreadDeg: 2.8 }, // Delhi
  { lon: 72.88, lat: 19.08, intensity: 0.9, spreadDeg: 2.2 }, // Mumbai
  { lon: 88.36, lat: 22.57, intensity: 0.85, spreadDeg: 1.8 }, // Kolkata
  { lon: 77.59, lat: 12.97, intensity: 0.8, spreadDeg: 1.6 }, // Bengaluru
  { lon: 55.27, lat: 25.2, intensity: 0.88, spreadDeg: 1.6 }, // Dubai
  { lon: 46.67, lat: 24.71, intensity: 0.8, spreadDeg: 1.6 }, // Riyadh
  { lon: 31.24, lat: 30.04, intensity: 0.92, spreadDeg: 1.8 }, // Cairo / Nile
  { lon: 28.98, lat: 41.01, intensity: 0.88, spreadDeg: 1.8 }, // Istanbul
  { lon: 37.62, lat: 55.76, intensity: 0.92, spreadDeg: 2.4 }, // Moscow
  { lon: 13.4, lat: 52.52, intensity: 0.9, spreadDeg: 2.8 }, // Central Europe
  { lon: 4.9, lat: 52.37, intensity: 0.92, spreadDeg: 2.0 }, // Benelux / Ruhr
  { lon: 2.35, lat: 48.86, intensity: 0.95, spreadDeg: 2.4 }, // Paris
  { lon: -0.12, lat: 51.51, intensity: 1.0, spreadDeg: 2.2 }, // London
  { lon: -3.7, lat: 40.42, intensity: 0.82, spreadDeg: 1.8 }, // Madrid
  { lon: 9.19, lat: 45.46, intensity: 0.88, spreadDeg: 2.0 }, // Northern Italy
  { lon: 12.5, lat: 41.9, intensity: 0.82, spreadDeg: 1.8 }, // Rome
  { lon: -74.01, lat: 40.71, intensity: 1.0, spreadDeg: 3.0 }, // US Northeast
  { lon: -87.63, lat: 41.88, intensity: 0.9, spreadDeg: 2.6 }, // Midwest
  { lon: -84.39, lat: 33.75, intensity: 0.85, spreadDeg: 2.2 }, // US Southeast
  { lon: -80.19, lat: 25.76, intensity: 0.82, spreadDeg: 1.8 }, // Florida
  { lon: -95.37, lat: 29.76, intensity: 0.88, spreadDeg: 2.2 }, // Texas
  { lon: -118.24, lat: 34.05, intensity: 0.95, spreadDeg: 2.4 }, // Los Angeles
  { lon: -122.42, lat: 37.77, intensity: 0.86, spreadDeg: 1.8 }, // Bay Area
  { lon: -122.33, lat: 47.6, intensity: 0.78, spreadDeg: 1.6 }, // Seattle/Vancouver
  { lon: -79.38, lat: 43.65, intensity: 0.85, spreadDeg: 1.8 }, // Toronto
  { lon: -99.13, lat: 19.43, intensity: 0.88, spreadDeg: 1.8 }, // Mexico City
  { lon: -46.63, lat: -23.55, intensity: 0.9, spreadDeg: 2.2 }, // Sao Paulo / Rio
  { lon: -58.38, lat: -34.6, intensity: 0.82, spreadDeg: 1.8 }, // Buenos Aires
  { lon: 28.04, lat: -26.2, intensity: 0.78, spreadDeg: 1.6 }, // Johannesburg
  { lon: 3.38, lat: 6.52, intensity: 0.75, spreadDeg: 1.4 }, // Lagos
  { lon: 151.21, lat: -33.87, intensity: 0.85, spreadDeg: 1.6 }, // Sydney
  { lon: 144.96, lat: -37.81, intensity: 0.8, spreadDeg: 1.4 }, // Melbourne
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

/**
 * Deterministic fractal coastline subdivision to replace stiff straight-line polygon edges
 * with organic bays, peninsulas, and headlands while keeping calibration cities accurate.
 */
function subdivideCoastlineRing(ring: LonLatRing): Array<readonly [number, number]> {
  const out: Array<readonly [number, number]> = [];
  for (let i = 0; i < ring.length - 1; i++) {
    const [lon0, lat0] = ring[i]!;
    const [lon1, lat1] = ring[i + 1]!;
    out.push([lon0, lat0]);

    // Do not perturb polar boundary seams or antimeridian clip edges
    if (Math.abs(lat0) >= 88 || Math.abs(lat1) >= 88 || Math.abs(lon1 - lon0) > 60) {
      continue;
    }

    const segLen = Math.hypot(lon1 - lon0, lat1 - lat0);
    if (segLen < 2.2) continue;

    const steps = Math.min(6, Math.max(2, Math.floor(segLen / 2.2)));
    const nx = -(lat1 - lat0) / segLen;
    const ny = (lon1 - lon0) / segLen;
    const amp = Math.min(0.85, segLen * 0.08);

    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const lonM = lon0 + (lon1 - lon0) * t;
      const latM = lat0 + (lat1 - lat0) * t;
      const h =
        Math.sin(lonM * 1.37 + latM * 2.13) * 0.6 +
        Math.cos(lonM * 3.11 - latM * 1.79) * 0.4;
      const envelope = Math.sin(t * Math.PI);
      const disp = h * amp * envelope;
      out.push([
        Math.max(-180, Math.min(180, lonM + nx * disp)),
        Math.max(-89.5, Math.min(89.5, latM + ny * disp)),
      ]);
    }
  }
  const last = ring[ring.length - 1];
  if (last) out.push(last);
  return out;
}

const SUBDIVIDED_CONTINENTS = CONTINENT_POLYGONS.map(subdivideCoastlineRing);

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

function traceContinentPaths(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  ctx.beginPath();
  for (const ring of SUBDIVIDED_CONTINENTS) {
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
  }
}

function createProceduralDayTexture(width = 2048, height = 1024): THREE.Texture {
  const created = tryCreateCanvas2D(width, height);
  if (!created) {
    return createDataTextureFallback(64, 32, (u, v) => {
      const latBand = Math.abs(v - 0.5) * 2;
      const land = Math.sin(u * Math.PI * 6) * Math.cos(v * Math.PI * 3) > 0.25;
      if (latBand > 0.85) return [214, 226, 236, 255];
      if (land) return [52, 92, 58, 255];
      return [10, 38, 76, 255];
    });
  }

  const { canvas, ctx } = created;
  const rand = mulberry32(73909);

  // 1. Deep physical ocean bathymetry base gradient
  const ocean = ctx.createLinearGradient(0, 0, 0, height);
  ocean.addColorStop(0.0, '#0d2e52');
  ocean.addColorStop(0.15, '#072247');
  ocean.addColorStop(0.45, '#061f42');
  ocean.addColorStop(0.55, '#07244b');
  ocean.addColorStop(0.85, '#072144');
  ocean.addColorStop(1.0, '#103152');
  ctx.fillStyle = ocean;
  ctx.fillRect(0, 0, width, height);

  // Subtle oceanic ridge / bathymetric trench variation
  for (let i = 0; i < 240; i++) {
    const cx = rand() * width;
    const cy = rand() * height;
    const rx = 25 + rand() * 110;
    const ry = 10 + rand() * 45;
    const lighter = rand() > 0.45;
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, rx);
    grad.addColorStop(
      0,
      lighter ? 'rgba(24, 82, 134, 0.14)' : 'rgba(2, 12, 28, 0.22)',
    );
    grad.addColorStop(1, 'rgba(6, 30, 62, 0)');
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, ry / rx);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 2. Shallow turquoise continental shelf halo along coastlines
  ctx.save();
  traceContinentPaths(ctx, width, height);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(24, 120, 162, 0.24)';
  ctx.lineWidth = Math.max(8, width * 0.0085);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(48, 162, 186, 0.26)';
  ctx.lineWidth = Math.max(3, width * 0.0032);
  ctx.stroke();
  ctx.restore();

  // 3. Clipped landmass interior with realistic biomes & topographic shading
  ctx.save();
  traceContinentPaths(ctx, width, height);
  ctx.clip();

  const landGradient = ctx.createLinearGradient(0, 0, 0, height);
  landGradient.addColorStop(0.0, '#cdd8e2'); // Arctic tundra / ice
  landGradient.addColorStop(0.14, '#5a6e54'); // Boreal taiga
  landGradient.addColorStop(0.28, '#3f683c'); // Northern temperate forest
  landGradient.addColorStop(0.42, '#5a7844'); // Subtropical plains
  landGradient.addColorStop(0.5, '#25552d'); // Equatorial vegetation
  landGradient.addColorStop(0.64, '#607846'); // Southern savanna
  landGradient.addColorStop(0.78, '#4d6b41'); // Southern temperate
  landGradient.addColorStop(0.88, '#c8d4de'); // Sub-Antarctic
  landGradient.addColorStop(1.0, '#e4edf4'); // Antarctic ice sheet
  ctx.fillStyle = landGradient;
  ctx.fillRect(0, 0, width, height);

  // Paint physical geography biome regions (deserts, rainforests, mountain ranges, ice sheets)
  for (const patch of BIOME_PATCHES) {
    const cx = lonToX(patch.lon, width);
    const cy = latToY(patch.lat, height);
    const rx = (patch.rxDeg / 360) * width;
    const ry = (patch.ryDeg / 180) * height;

    for (const wrapOffset of [-width, 0, width]) {
      if (cx + wrapOffset + rx < 0 || cx + wrapOffset - rx > width) continue;
      ctx.save();
      ctx.translate(cx + wrapOffset, cy);
      ctx.scale(1, ry / Math.max(1, rx));
      const grad = ctx.createRadialGradient(0, 0, rx * 0.15, 0, 0, rx);
      grad.addColorStop(0, patch.color);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = patch.alpha;
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // Fine organic terrain relief mottling (hills, river basins, highlands)
  ctx.globalAlpha = 1;
  for (let i = 0; i < 950; i++) {
    const cx = rand() * width;
    const cy = rand() * height;
    const r = 3 + rand() * 24;
    const bright = rand() > 0.5;
    ctx.fillStyle = bright
      ? `rgba(218, 212, 188, ${(0.04 + rand() * 0.07).toFixed(3)})`
      : `rgba(18, 36, 22, ${(0.05 + rand() * 0.08).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Subtle natural sandy/coastal shoreline rim inside land clip
  traceContinentPaths(ctx, width, height);
  ctx.strokeStyle = 'rgba(182, 168, 132, 0.24)';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.restore();

  // Polar sea ice cap near exact North Pole
  const arcticGrad = ctx.createLinearGradient(0, 0, 0, height * 0.07);
  arcticGrad.addColorStop(0, 'rgba(222, 234, 244, 0.88)');
  arcticGrad.addColorStop(1, 'rgba(222, 234, 244, 0)');
  ctx.fillStyle = arcticGrad;
  ctx.fillRect(0, 0, width, height * 0.07);

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

function createProceduralNightTexture(width = 2048, height = 1024): THREE.Texture {
  const created = tryCreateCanvas2D(width, height);
  if (!created) {
    return createDataTextureFallback(64, 32, (u, v) => {
      const spark = Math.sin(u * 47.3) * Math.cos(v * 29.1) > 0.86;
      return spark ? [255, 196, 98, 255] : [3, 6, 14, 255];
    });
  }

  const { canvas, ctx } = created;
  ctx.fillStyle = '#01040a';
  ctx.fillRect(0, 0, width, height);

  // Subtle dark-navy landmasses clipped so urban lights stay physically on land
  ctx.save();
  traceContinentPaths(ctx, width, height);
  ctx.fillStyle = 'rgba(12, 22, 38, 0.42)';
  ctx.fill();
  ctx.clip();

  // Fine pinpoint urban light networks & metro clusters (realistic Black Marble look)
  const rand = mulberry32(25544);
  for (const cluster of NIGHT_CITY_CLUSTERS) {
    const cx = lonToX(cluster.lon, width);
    const cy = latToY(cluster.lat, height);
    const radiusPx = Math.max(5, (cluster.spreadDeg / 360) * width * 1.45);

    // Compact warm urban core glow
    const glow = ctx.createRadialGradient(cx, cy, 0.5, cx, cy, radiusPx);
    glow.addColorStop(0, `rgba(255, 240, 194, ${(0.88 * cluster.intensity).toFixed(2)})`);
    glow.addColorStop(0.28, `rgba(252, 188, 86, ${(0.42 * cluster.intensity).toFixed(2)})`);
    glow.addColorStop(0.65, `rgba(235, 138, 36, ${(0.14 * cluster.intensity).toFixed(2)})`);
    glow.addColorStop(1, 'rgba(245, 158, 11, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, radiusPx, 0, Math.PI * 2);
    ctx.fill();

    // Dense pinpoint metropolitan & highway network dots
    const points = Math.round(42 * cluster.intensity);
    for (let i = 0; i < points; i++) {
      const angle = rand() * Math.PI * 2;
      const dist = Math.pow(rand(), 0.7) * radiusPx * 1.25;
      const px = cx + Math.cos(angle) * dist;
      const py = cy + Math.sin(angle) * dist;
      const size = rand() > 0.8 ? 2.0 : 1.2;
      const alpha = (0.3 + rand() * 0.7) * cluster.intensity;
      ctx.fillStyle =
        rand() > 0.35
          ? `rgba(255, 224, 152, ${alpha.toFixed(2)})`
          : `rgba(255, 178, 76, ${alpha.toFixed(2)})`;
      ctx.fillRect(px, py, size, size);
    }
  }
  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

function createProceduralCloudTexture(width = 2048, height = 1024): THREE.Texture {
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

  // Seamless periodic cloud fronts, ITCZ bands & mid-latitude cyclone swirls
  const rand = mulberry32(42920);
  const stormBands = [-54, -40, -10, 6, 38, 54];
  for (let i = 0; i < 650; i++) {
    const lon = rand() * 360 - 180;
    const bandLat = stormBands[i % stormBands.length] ?? 0;
    const lat = Math.max(-80, Math.min(80, bandLat + (rand() - 0.5) * 28));
    const cx = lonToX(lon, width);
    const cy = latToY(lat, height);
    const rx = 20 + rand() * 88;
    const ry = 8 + rand() * 28;
    const tilt = (rand() - 0.5) * 0.5;
    const opacity = 0.06 + rand() * 0.18;

    for (const offset of [-width, 0, width]) {
      ctx.save();
      ctx.translate(cx + offset, cy);
      ctx.rotate(tilt);
      ctx.scale(1, ry / rx);
      const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
      grad.addColorStop(0, `rgba(255, 255, 255, ${opacity.toFixed(3)})`);
      grad.addColorStop(0.5, `rgba(228, 240, 255, ${(opacity * 0.45).toFixed(3)})`);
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
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Generate a complete offline procedural Earth texture set (day, night, clouds).
 * Works in both browser (CanvasTexture) and headless Node/Vitest (DataTexture).
 */
export function createProceduralEarthTextures(
  width = 2048,
  height = 1024,
): ProceduralEarthTextureSet {
  return {
    day: createProceduralDayTexture(width, height),
    night: createProceduralNightTexture(width, height),
    clouds: createProceduralCloudTexture(width, height),
  };
}
