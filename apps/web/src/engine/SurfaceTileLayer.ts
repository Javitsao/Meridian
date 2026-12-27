import {
  EARTH_RADIUS_SCENE,
  EARTH_RADIUS_SURFACE_TILES,
  SURFACE_MAP_STYLES,
  cartesianToLatLonAlt,
  isSurfaceMapStyle,
  latLonRadiusToCartesian,
  type SurfaceMapStyle,
} from '@meridian/shared';
import * as THREE from 'three';

export { SURFACE_MAP_STYLES, isSurfaceMapStyle };

export const DEFAULT_DETAIL_TILE_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
export const DETAIL_TILE_ACTIVATE_DISTANCE = 175;
export const DETAIL_TILE_FULL_OPACITY_DISTANCE = 148;
export const BASEMAP_TILE_ACTIVATE_DISTANCE = 460;
export const BASEMAP_TILE_FULL_OPACITY_DISTANCE = 410;
export const MIN_DETAIL_TILE_ZOOM = 3;
export const MAX_DETAIL_TILE_ZOOM = 16;
const MAX_WEB_MERCATOR_LAT = 85.05112878;
const DEFAULT_MAX_CACHED_TILES = 180;
const MAX_CONCURRENT_TILE_LOADS = 12;
/** Exact byte size of ESRI ArcGIS MapServer "Map data not yet available" grey placeholder JPEG. */
const ESRI_UNAVAILABLE_PLACEHOLDER_BYTES = 2521;
const OFFLINE_BACKOFF_FAILURE_THRESHOLD = 4;
const OFFLINE_BACKOFF_COOLDOWN_MS = 15_000;

export interface SurfaceMapStyleConfig {
  id: SurfaceMapStyle;
  tileUrlTemplate: string | null;
  overlayUrlTemplate?: string;
  minZoom: number;
  maxZoom: number;
  activateDistance: number;
  fullOpacityDistance: number;
  /** 0 = satellite imagery, 1 = light/color cartographic map, 2 = dark tactical map */
  lightingMode: 0 | 1 | 2;
  /** Detect & reject ESRI 2521-byte "Map data not yet available" ocean placeholders at z >= 14. */
  detectEsriPlaceholder: boolean;
}

export const SURFACE_MAP_STYLE_CONFIGS: Readonly<Record<SurfaceMapStyle, SurfaceMapStyleConfig>> = {
  satellite: {
    id: 'satellite',
    tileUrlTemplate: DEFAULT_DETAIL_TILE_URL,
    minZoom: 4,
    maxZoom: 16,
    activateDistance: DETAIL_TILE_ACTIVATE_DISTANCE,
    fullOpacityDistance: DETAIL_TILE_FULL_OPACITY_DISTANCE,
    lightingMode: 0,
    detectEsriPlaceholder: true,
  },
  hybrid: {
    id: 'hybrid',
    tileUrlTemplate: DEFAULT_DETAIL_TILE_URL,
    overlayUrlTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
    minZoom: 3,
    maxZoom: 16,
    activateDistance: BASEMAP_TILE_ACTIVATE_DISTANCE,
    fullOpacityDistance: BASEMAP_TILE_FULL_OPACITY_DISTANCE,
    lightingMode: 0,
    detectEsriPlaceholder: true,
  },
  osm: {
    id: 'osm',
    tileUrlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    minZoom: 3,
    maxZoom: 16,
    activateDistance: BASEMAP_TILE_ACTIVATE_DISTANCE,
    fullOpacityDistance: BASEMAP_TILE_FULL_OPACITY_DISTANCE,
    lightingMode: 1,
    detectEsriPlaceholder: false,
  },
  topo: {
    id: 'topo',
    tileUrlTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
    minZoom: 3,
    maxZoom: 16,
    activateDistance: BASEMAP_TILE_ACTIVATE_DISTANCE,
    fullOpacityDistance: BASEMAP_TILE_FULL_OPACITY_DISTANCE,
    lightingMode: 1,
    detectEsriPlaceholder: true,
  },
  dark: {
    id: 'dark',
    tileUrlTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    overlayUrlTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
    minZoom: 3,
    maxZoom: 15,
    activateDistance: BASEMAP_TILE_ACTIVATE_DISTANCE,
    fullOpacityDistance: BASEMAP_TILE_FULL_OPACITY_DISTANCE,
    lightingMode: 2,
    detectEsriPlaceholder: false,
  },
  globe: {
    id: 'globe',
    tileUrlTemplate: null,
    minZoom: 4,
    maxZoom: 4,
    activateDistance: 0,
    fullOpacityDistance: 0,
    lightingMode: 0,
    detectEsriPlaceholder: false,
  },
};

const TILE_VERT_SHADER = `
varying vec2 vUv;
varying vec3 vWorldNormal;

void main() {
  vUv = uv;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const TILE_FRAG_SHADER = `
uniform sampler2D uTileMap;
uniform vec3 uSunDirection;
uniform float uDayNightEnabled;
uniform float uOpacity;
uniform float uLightingMode;
uniform float uCloseZoomBoost;

varying vec2 vUv;
varying vec3 vWorldNormal;

void main() {
  vec3 normalDir = normalize(vWorldNormal);
  vec3 sunDir = normalize(uSunDirection);
  float ndotl = dot(normalDir, sunDir);
  float dayFactor = smoothstep(-0.15, 0.15, ndotl);
  float dn = clamp(uDayNightEnabled, 0.0, 1.0);
  float closeBoost = clamp(uCloseZoomBoost, 0.0, 1.0);

  vec3 albedo = texture2D(uTileMap, vUv).rgb;
  vec3 finalLinear;
  float finalAlpha;

  if (uLightingMode > 1.5) {
    // Dark tactical map: full crisp contrast day or night so streets/labels stay legible
    float darkGain = mix(1.06, mix(0.92, 1.08, dayFactor), dn);
    finalLinear = albedo * darkGain;
    finalAlpha = uOpacity;
  } else if (uLightingMode > 0.5) {
    // Cartographic map (OSM streets / Topographic): always 100% opaque, gentle night dimming only
    float nightDim = mix(0.68, 0.88, closeBoost);
    float mapGain = mix(1.0, mix(nightDim, 0.98, dayFactor), dn);
    finalLinear = albedo * mapGain;
    finalAlpha = uOpacity;
  } else {
    // Satellite imagery: atmospheric Day/Night at wide zoom; lifts night clarity & stays opaque at close zoom
    float wrapDiffuse = max((ndotl + 0.16) / 1.16, 0.0);
    float diffuse = 0.08 + 1.06 * pow(wrapDiffuse, 0.72);
    vec3 dayColor = albedo * diffuse;
    vec3 orbitalNight = albedo * vec3(0.05, 0.07, 0.11);
    vec3 closeNight = albedo * vec3(0.54, 0.62, 0.74);
    vec3 nightColor = mix(orbitalNight, closeNight, closeBoost);

    float nightAlpha = mix(0.24, 1.0, closeBoost);
    float physicalAlpha = uOpacity * mix(nightAlpha, 1.0, dayFactor);
    vec3 physicalLinear = mix(nightColor, dayColor, dayFactor);

    vec3 daylightLinear = albedo * (0.90 + 0.14 * (0.5 + 0.5 * ndotl));
    finalLinear = mix(daylightLinear, physicalLinear, dn);
    finalAlpha = mix(uOpacity, physicalAlpha, dn);
  }

  vec3 finalSrgb = pow(max(finalLinear, vec3(0.0)), vec3(1.0 / 2.2));
  gl_FragColor = vec4(finalSrgb, finalAlpha);
}
`;

export interface TileBounds {
  latMin: number;
  latMax: number;
  lonMin: number;
  lonMax: number;
}

export interface TileLoadMetadata {
  z: number;
  x: number;
  y: number;
  style: SurfaceMapStyle;
  overlayUrl?: string;
  detectEsriPlaceholder?: boolean;
}

export interface TileImageLoaderLike {
  load(
    url: string,
    onLoad: (texture: THREE.Texture) => void,
    onError: (isPlaceholder?: boolean) => void,
    meta?: TileLoadMetadata,
  ): void;
}

export interface SurfaceTileLayerOptions {
  enabled?: boolean;
  mapStyle?: SurfaceMapStyle;
  tileUrlTemplate?: string;
  maxCachedTiles?: number;
  tileLoader?: TileImageLoaderLike;
}

export interface ComputeTileZoomOptions {
  earthRadius?: number;
  latDeg?: number;
  viewportHeightPx?: number;
  fovDeg?: number;
  tileSizePx?: number;
  minZoom?: number;
  maxZoom?: number;
  activateDistance?: number;
}

/**
 * Map camera distance, latitude, and viewport height to the crispest Web Mercator tile zoom level
 * while keeping visible tile count compact (edge-to-edge native texel density without blurry upscaling).
 */
export function computeTileZoomLevel(
  cameraDistance: number,
  earthRadiusOrOptions: number | ComputeTileZoomOptions = EARTH_RADIUS_SCENE,
): number | null {
  const opts: ComputeTileZoomOptions =
    typeof earthRadiusOrOptions === 'number'
      ? { earthRadius: earthRadiusOrOptions }
      : earthRadiusOrOptions;

  const earthRadius = opts.earthRadius ?? EARTH_RADIUS_SCENE;
  const activateDistance = opts.activateDistance ?? DETAIL_TILE_ACTIVATE_DISTANCE;
  const minZoom = opts.minZoom ?? 4;
  const maxZoom = opts.maxZoom ?? MAX_DETAIL_TILE_ZOOM;

  if (
    !Number.isFinite(cameraDistance) ||
    activateDistance <= earthRadius ||
    cameraDistance >= activateDistance
  ) {
    return null;
  }

  // At high orbital distances (>= 200), use z=3 (45 deg tiles) so a compact grid covers the whole visible hemisphere
  if (cameraDistance >= 200 && minZoom <= 3) {
    return 3;
  }

  const altitude = Math.max(0.12, cameraDistance - earthRadius);
  const clampedLat = Math.max(-80, Math.min(80, opts.latDeg ?? 25));
  const cosLat = Math.max(0.2, Math.cos((clampedLat * Math.PI) / 180));
  const fovRad = ((opts.fovDeg ?? 45) * Math.PI) / 180;
  const tanHalfFov = Math.max(0.1, Math.tan(fovRad / 2));
  const tileSizePx = Math.max(128, opts.tileSizePx ?? 256);
  // Target ~1024..1280 source texels across screen height so tiles render >= 1:1 sharp without exploding tile counts
  const effectiveHeightPx = Math.max(960, Math.min(1360, opts.viewportHeightPx ?? 1080));

  const desiredWorldTiles =
    (effectiveHeightPx * Math.PI * earthRadius * cosLat) / (tileSizePx * altitude * tanHalfFov);
  const rawZoom = Math.round(Math.log2(Math.max(1, desiredWorldTiles)));
  return Math.max(minZoom, Math.min(maxZoom, rawZoom));
}

export function latLonToTileXY(latDeg: number, lonDeg: number, z: number): { x: number; y: number } {
  const n = 1 << z;
  const clampedLat = Math.max(-MAX_WEB_MERCATOR_LAT, Math.min(MAX_WEB_MERCATOR_LAT, latDeg));
  const latRad = (clampedLat * Math.PI) / 180;
  const wrappedLon = ((((lonDeg + 180) % 360) + 360) % 360) - 180;
  const x = Math.floor(((wrappedLon + 180) / 360) * n);
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n,
  );
  return {
    x: ((x % n) + n) % n,
    y: Math.max(0, Math.min(n - 1, y)),
  };
}

export function tileBoundsLatLon(x: number, y: number, z: number): TileBounds {
  const n = 1 << z;
  const lonMin = (x / n) * 360 - 180;
  const lonMax = ((x + 1) / n) * 360 - 180;

  const mercToLat = (tileY: number): number => {
    const rad = Math.atan(Math.sinh(Math.PI * (1 - (2 * tileY) / n)));
    return (rad * 180) / Math.PI;
  };

  return {
    latMax: mercToLat(y),
    latMin: mercToLat(y + 1),
    lonMin,
    lonMax,
  };
}

export function computeTileGeometrySegments(z: number): number {
  if (z <= 3) return 28;
  if (z === 4) return 18;
  if (z === 5) return 14;
  if (z <= 7) return 10;
  return 6;
}

/**
 * Construct a curved spherical surface patch matching the exact Web Mercator tile bounds
 * so flat 256x256 map tiles hug Earth curvature seamlessly with zero seams or z-fighting.
 */
export function buildSphericalTileGeometry(
  bounds: TileBounds,
  radius = EARTH_RADIUS_SURFACE_TILES,
  segments = 8,
): THREE.BufferGeometry {
  const segs = Math.max(2, Math.min(32, Math.round(segments)));
  const cols = segs + 1;
  const vertCount = cols * cols;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  const mercY = (latDeg: number): number => {
    const clamped = Math.max(-MAX_WEB_MERCATOR_LAT, Math.min(MAX_WEB_MERCATOR_LAT, latDeg));
    const rad = (clamped * Math.PI) / 180;
    return Math.log(Math.tan(Math.PI / 4 + rad / 2));
  };
  const yTop = mercY(bounds.latMax);
  const yBottom = mercY(bounds.latMin);

  let vi = 0;
  for (let row = 0; row <= segs; row++) {
    const vFrac = row / segs; // 0 = north (top), 1 = south (bottom)
    // Sample linearly in Web Mercator Y so UV.y aligns pixel-accurately with Web Mercator imagery
    const my = yTop + (yBottom - yTop) * vFrac;
    const latDeg = (Math.atan(Math.sinh(my)) * 180) / Math.PI;

    for (let col = 0; col <= segs; col++) {
      const uFrac = col / segs;
      const lonDeg = bounds.lonMin + (bounds.lonMax - bounds.lonMin) * uFrac;

      const p = latLonRadiusToCartesian(latDeg, lonDeg, radius);
      const invLen = 1 / (Math.hypot(p.x, p.y, p.z) || 1);

      positions[vi * 3] = p.x;
      positions[vi * 3 + 1] = p.y;
      positions[vi * 3 + 2] = p.z;

      normals[vi * 3] = p.x * invLen;
      normals[vi * 3 + 1] = p.y * invLen;
      normals[vi * 3 + 2] = p.z * invLen;

      // Three.js flipY=true puts UV v=1 at image top (north), v=0 at image bottom (south)
      uvs[vi * 2] = uFrac;
      uvs[vi * 2 + 1] = 1 - vFrac;
      vi += 1;
    }
  }

  const indices: number[] = [];
  for (let row = 0; row < segs; row++) {
    for (let col = 0; col < segs; col++) {
      const a = row * cols + col;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      // Front-facing outward CCW winding: (c - a) x (d - a) = SOUTH x EAST = +outwardNormal
      indices.push(a, c, d, a, d, b);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}

interface CachedTileEntry {
  key: string;
  style: SurfaceMapStyle;
  z: number;
  x: number;
  y: number;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  texture: THREE.Texture;
  lastUsedFrame: number;
}

function configureTileTexture(tex: THREE.Texture): THREE.Texture {
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 16;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

async function decodeBlobToImageSource(blob: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(blob);
  }
  return new Promise<HTMLImageElement>((resolveImg, rejectImg) => {
    const objUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      URL.revokeObjectURL(objUrl);
      resolveImg(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      rejectImg(new Error('Image decode failed'));
    };
    img.src = objUrl;
  });
}

function createBrowserTileLoader(): TileImageLoaderLike | null {
  if (typeof Image === 'undefined') return null;

  const fallbackTextureLoader = new THREE.TextureLoader();
  fallbackTextureLoader.setCrossOrigin('anonymous');

  if (typeof fetch !== 'function' || typeof document === 'undefined') {
    return {
      load: (url, onLoad, onError) => {
        fallbackTextureLoader.load(
          url,
          (tex) => onLoad(configureTileTexture(tex)),
          undefined,
          () => onError(false),
        );
      },
    };
  }

  return {
    load: (url, onLoad, onError, meta) => {
      const fetchTileBlob = async (targetUrl: string): Promise<Blob | null> => {
        const res = await fetch(targetUrl, { mode: 'cors', credentials: 'omit' });
        if (!res.ok) return null;
        return res.blob();
      };

      void (async () => {
        try {
          const baseBlob = await fetchTileBlob(url);
          if (!baseBlob || baseBlob.size === 0) {
            onError(false);
            return;
          }
          // Reject ESRI "Map data not yet available" grey placeholder at high zoom over oceans
          // so SurfaceTileLayer seamlessly renders the crisp z=13 parent tile beneath it
          if (
            meta?.detectEsriPlaceholder &&
            meta.z >= 14 &&
            baseBlob.size === ESRI_UNAVAILABLE_PLACEHOLDER_BYTES
          ) {
            onError(true);
            return;
          }

          const baseImg = await decodeBlobToImageSource(baseBlob);
          let overlayImg: ImageBitmap | HTMLImageElement | null = null;
          if (meta?.overlayUrl) {
            try {
              const overlayBlob = await fetchTileBlob(meta.overlayUrl);
              if (
                overlayBlob &&
                overlayBlob.size > 0 &&
                overlayBlob.size !== ESRI_UNAVAILABLE_PLACEHOLDER_BYTES
              ) {
                overlayImg = await decodeBlobToImageSource(overlayBlob);
              }
            } catch {
              overlayImg = null;
            }
          }

          if (overlayImg) {
            const width = 'width' in baseImg ? baseImg.width || 256 : 256;
            const height = 'height' in baseImg ? baseImg.height || 256 : 256;
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.drawImage(baseImg, 0, 0, width, height);
              ctx.drawImage(overlayImg, 0, 0, width, height);
              if ('close' in baseImg && typeof baseImg.close === 'function') baseImg.close();
              if ('close' in overlayImg && typeof overlayImg.close === 'function') overlayImg.close();
              const tex = configureTileTexture(new THREE.CanvasTexture(canvas));
              onLoad(tex);
              return;
            }
            if ('close' in overlayImg && typeof overlayImg.close === 'function') overlayImg.close();
          }

          // Render single image into CanvasTexture / Texture (avoids GPU ImageBitmap flipY discrepancies)
          const width = 'width' in baseImg ? baseImg.width || 256 : 256;
          const height = 'height' in baseImg ? baseImg.height || 256 : 256;
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(baseImg, 0, 0, width, height);
            if ('close' in baseImg && typeof baseImg.close === 'function') baseImg.close();
            onLoad(configureTileTexture(new THREE.CanvasTexture(canvas)));
            return;
          }
          const tex = configureTileTexture(new THREE.Texture(baseImg as unknown as HTMLImageElement));
          onLoad(tex);
        } catch {
          onError(false);
        }
      })();
    },
  };
}

/**
 * Pure Three.js adaptive high-resolution multi-basemap tile overlay.
 * Supports switchable HD Satellite, Satellite+Labels, Streets (OSM), Topographic,
 * Dark Tactical, and pure Offline Globe modes with seamless ocean placeholder fallback.
 */
export class SurfaceTileLayer {
  public readonly group: THREE.Group;

  private readonly customTileUrlTemplate?: string;
  private readonly maxCachedTiles: number;
  private readonly tileLoader: TileImageLoaderLike | null;
  private enabled: boolean;
  private mapStyle: SurfaceMapStyle;

  private readonly cachedTiles = new Map<string, CachedTileEntry>();
  private readonly inFlightKeys = new Set<string>();
  private readonly failedKeys = new Set<string>();
  private readonly sunDirection = new THREE.Vector3(1, 0, 0);
  private frameCounter = 0;
  private activeZoom: number | null = null;
  private consecutiveNetworkErrors = 0;
  private offlineBackoffUntilMs = 0;
  private disposed = false;

  constructor(options: SurfaceTileLayerOptions = {}) {
    this.enabled = options.enabled ?? true;
    this.mapStyle = options.mapStyle ?? 'satellite';
    this.customTileUrlTemplate = options.tileUrlTemplate;
    this.maxCachedTiles = Math.max(16, options.maxCachedTiles ?? DEFAULT_MAX_CACHED_TILES);
    this.tileLoader = options.tileLoader ?? createBrowserTileLoader();

    this.group = new THREE.Group();
    this.group.name = 'meridian-surface-detail-tiles';
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.activeZoom = null;
      this.group.visible = false;
    }
  }

  public getMapStyle(): SurfaceMapStyle {
    return this.mapStyle;
  }

  public setMapStyle(style: SurfaceMapStyle): void {
    if (!isSurfaceMapStyle(style) || this.mapStyle === style) return;
    this.mapStyle = style;
    this.consecutiveNetworkErrors = 0;
    this.offlineBackoffUntilMs = 0;
    if (style === 'globe') {
      this.activeZoom = null;
      this.group.visible = false;
    }
  }

  public getActiveZoom(): number | null {
    return this.activeZoom;
  }

  public getCachedTileCount(): number {
    return this.cachedTiles.size;
  }

  public getVisibleTileCount(): number {
    let count = 0;
    for (const entry of this.cachedTiles.values()) {
      if (entry.mesh.visible) count += 1;
    }
    return count;
  }

  private getActiveStyleConfig(): SurfaceMapStyleConfig {
    return SURFACE_MAP_STYLE_CONFIGS[this.mapStyle];
  }

  public update(
    cameraPosition: THREE.Vector3,
    sunDirection: THREE.Vector3,
    dayNightEnabled: boolean,
    viewportHeightPx = 1080,
    fovDeg = 45,
  ): void {
    if (this.disposed) return;

    this.frameCounter += 1;
    this.sunDirection.copy(sunDirection);
    const dnVal = dayNightEnabled ? 1.0 : 0.0;
    const styleCfg = this.getActiveStyleConfig();
    const urlTemplate =
      this.mapStyle === 'satellite' && this.customTileUrlTemplate
        ? this.customTileUrlTemplate
        : styleCfg.tileUrlTemplate;

    if (!this.enabled || !this.tileLoader || !urlTemplate) {
      this.activeZoom = null;
      this.group.visible = false;
      return;
    }

    const camDist = cameraPosition.length();
    const subPoint = cartesianToLatLonAlt(
      cameraPosition.x,
      cameraPosition.y,
      cameraPosition.z,
      EARTH_RADIUS_SCENE,
    );

    const targetZoom = computeTileZoomLevel(camDist, {
      earthRadius: EARTH_RADIUS_SCENE,
      latDeg: subPoint.lat,
      viewportHeightPx,
      fovDeg,
      minZoom: styleCfg.minZoom,
      maxZoom: styleCfg.maxZoom,
      activateDistance: styleCfg.activateDistance,
    });
    this.activeZoom = targetZoom;

    if (targetZoom === null) {
      this.group.visible = false;
      return;
    }

    this.group.visible = true;

    const fadeOpacity = Math.max(
      0,
      Math.min(
        1,
        (styleCfg.activateDistance - camDist) /
          Math.max(1, styleCfg.activateDistance - styleCfg.fullOpacityDistance),
      ),
    );
    // Boost satellite clarity & full opacity when diving below regional scale (d < 138 -> 112)
    const closeZoomBoost = Math.max(0, Math.min(1, (138 - camDist) / 26));

    const centerTile = latLonToTileXY(subPoint.lat, subPoint.lon, targetZoom);
    const n = 1 << targetZoom;
    // Adaptive grid radius: 5x5 at orbital z=3..4, 7x5 at mid zoom, 9x7 at ultra-close city zoom
    const gridRadiusX = targetZoom >= 12 ? 4 : targetZoom >= 7 ? 3 : 2;
    const gridRadiusY = targetZoom >= 12 ? 3 : 2;
    const neededKeys = new Set<string>();
    const requestQueue: Array<{ key: string; z: number; x: number; y: number; distSq: number }> = [];

    for (let dy = -gridRadiusY; dy <= gridRadiusY; dy++) {
      const ty = centerTile.y + dy;
      if (ty < 0 || ty >= n) continue;
      for (let dx = -gridRadiusX; dx <= gridRadiusX; dx++) {
        const tx = (((centerTile.x + dx) % n) + n) % n;
        const key = `${this.mapStyle}/${targetZoom}/${tx}/${ty}`;
        neededKeys.add(key);

        const existing = this.cachedTiles.get(key);
        if (existing) {
          existing.lastUsedFrame = this.frameCounter;
        } else if (!this.inFlightKeys.has(key) && !this.failedKeys.has(key)) {
          requestQueue.push({ key, z: targetZoom, x: tx, y: ty, distSq: dx * dx + dy * dy });
        }
      }
    }

    // Keep ancestor zoom tiles visible beneath unloaded or unavailable (ocean placeholder) slots
    const fallbackParentKeys = new Set<string>();
    const minFallbackZoom = Math.max(styleCfg.minZoom, targetZoom - 3);
    for (const key of neededKeys) {
      if (this.cachedTiles.has(key)) continue;
      const parts = key.split('/');
      let px = Number(parts[2]);
      let py = Number(parts[3]);
      let foundCachedAncestor = false;
      for (let pz = targetZoom - 1; pz >= minFallbackZoom; pz--) {
        px >>= 1;
        py >>= 1;
        const pKey = `${this.mapStyle}/${pz}/${px}/${py}`;
        if (this.cachedTiles.has(pKey)) {
          fallbackParentKeys.add(pKey);
          foundCachedAncestor = true;
          break;
        }
      }
      // If a high-zoom tile failed (e.g. ESRI z>=14 ocean placeholder), proactively fetch its z=13 parent!
      if (!foundCachedAncestor && this.failedKeys.has(key) && targetZoom >= 14) {
        const shift = targetZoom - 13;
        const p13x = Number(parts[2]) >> shift;
        const p13y = Number(parts[3]) >> shift;
        const p13Key = `${this.mapStyle}/13/${p13x}/${p13y}`;
        if (
          !this.cachedTiles.has(p13Key) &&
          !this.inFlightKeys.has(p13Key) &&
          !this.failedKeys.has(p13Key)
        ) {
          requestQueue.push({ key: p13Key, z: 13, x: p13x, y: p13y, distSq: 0.5 });
        }
      }
    }

    // Respect short offline backoff if consecutive network errors occurred
    const nowWallMs = Date.now();
    if (nowWallMs >= this.offlineBackoffUntilMs) {
      requestQueue.sort((a, b) => a.distSq - b.distSq);
      for (const req of requestQueue) {
        if (this.inFlightKeys.size >= MAX_CONCURRENT_TILE_LOADS) break;
        this.requestTile(this.mapStyle, styleCfg, urlTemplate, req.z, req.x, req.y, req.key);
      }
    }

    for (const entry of this.cachedTiles.values()) {
      const sameStyle = entry.style === this.mapStyle;
      const isPrimary = sameStyle && neededKeys.has(entry.key);
      const isFallbackParent = sameStyle && !isPrimary && fallbackParentKeys.has(entry.key);
      const shouldShow = isPrimary || isFallbackParent;
      entry.mesh.visible = shouldShow;
      if (shouldShow) {
        entry.lastUsedFrame = this.frameCounter;
        entry.mesh.renderOrder = isPrimary ? 3 : 1 + Math.max(0, entry.z - MIN_DETAIL_TILE_ZOOM) * 0.05;
        const u = entry.mesh.material.uniforms;
        (u.uSunDirection!.value as THREE.Vector3).copy(this.sunDirection);
        u.uDayNightEnabled!.value = dnVal;
        u.uOpacity!.value = fadeOpacity;
        u.uLightingMode!.value = styleCfg.lightingMode;
        u.uCloseZoomBoost!.value = closeZoomBoost;
      }
    }

    this.evictExcessTiles();
  }

  private requestTile(
    style: SurfaceMapStyle,
    styleCfg: SurfaceMapStyleConfig,
    urlTemplate: string,
    z: number,
    x: number,
    y: number,
    key: string,
  ): void {
    if (!this.tileLoader || this.disposed) return;
    this.inFlightKeys.add(key);

    const resolveUrl = (tpl: string) =>
      tpl.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));

    const url = resolveUrl(urlTemplate);
    const overlayUrl = styleCfg.overlayUrlTemplate ? resolveUrl(styleCfg.overlayUrlTemplate) : undefined;

    this.tileLoader.load(
      url,
      (texture) => {
        this.inFlightKeys.delete(key);
        this.consecutiveNetworkErrors = 0;
        if (this.disposed) {
          texture.dispose();
          return;
        }
        const bounds = tileBoundsLatLon(x, y, z);
        // Step higher zoom tiles outward by 0.0006 per level (100.0300..100.0378 < cables 100.08)
        const patchRadius = EARTH_RADIUS_SURFACE_TILES + (z - MIN_DETAIL_TILE_ZOOM) * 0.0006;
        const segments = computeTileGeometrySegments(z);
        const geometry = buildSphericalTileGeometry(bounds, patchRadius, segments);
        const material = new THREE.ShaderMaterial({
          vertexShader: TILE_VERT_SHADER,
          fragmentShader: TILE_FRAG_SHADER,
          uniforms: {
            uTileMap: { value: texture },
            uSunDirection: { value: this.sunDirection.clone() },
            uDayNightEnabled: { value: 1.0 },
            uOpacity: { value: 1.0 },
            uLightingMode: { value: styleCfg.lightingMode },
            uCloseZoomBoost: { value: 0.0 },
          },
          transparent: true,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        });

        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = `meridian-tile-${key}`;
        mesh.frustumCulled = false;
        mesh.visible = this.mapStyle === style && this.activeZoom === z;
        this.group.add(mesh);

        this.cachedTiles.set(key, {
          key,
          style,
          z,
          x,
          y,
          mesh,
          texture,
          lastUsedFrame: this.frameCounter,
        });
        this.evictExcessTiles();
      },
      (isPlaceholder = false) => {
        this.inFlightKeys.delete(key);
        this.failedKeys.add(key);
        if (this.failedKeys.size > 512) {
          this.failedKeys.clear();
        }
        if (!isPlaceholder) {
          this.consecutiveNetworkErrors += 1;
          if (this.consecutiveNetworkErrors >= OFFLINE_BACKOFF_FAILURE_THRESHOLD) {
            this.offlineBackoffUntilMs = Date.now() + OFFLINE_BACKOFF_COOLDOWN_MS;
          }
        }
      },
      {
        z,
        x,
        y,
        style,
        overlayUrl,
        detectEsriPlaceholder: styleCfg.detectEsriPlaceholder,
      },
    );
  }

  private evictExcessTiles(): void {
    if (this.cachedTiles.size <= this.maxCachedTiles) return;
    const entries = Array.from(this.cachedTiles.values()).sort(
      (a, b) => a.lastUsedFrame - b.lastUsedFrame,
    );
    const toRemove = this.cachedTiles.size - this.maxCachedTiles;
    for (let i = 0; i < toRemove; i++) {
      const victim = entries[i];
      if (!victim || victim.mesh.visible) continue;
      this.disposeTileEntry(victim);
      this.cachedTiles.delete(victim.key);
    }
  }

  private disposeTileEntry(entry: CachedTileEntry): void {
    this.group.remove(entry.mesh);
    entry.mesh.geometry.dispose();
    entry.mesh.material.dispose();
    entry.texture.dispose();
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.cachedTiles.values()) {
      this.disposeTileEntry(entry);
    }
    this.cachedTiles.clear();
    this.inFlightKeys.clear();
    this.failedKeys.clear();
  }
}
