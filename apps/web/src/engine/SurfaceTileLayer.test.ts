import {
  EARTH_RADIUS_CABLES,
  EARTH_RADIUS_SCENE,
  EARTH_RADIUS_SURFACE_TILES,
  latLonRadiusToCartesian,
} from '@meridian/shared';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  BASEMAP_TILE_ACTIVATE_DISTANCE,
  DETAIL_TILE_ACTIVATE_DISTANCE,
  MAX_DETAIL_TILE_ZOOM,
  MIN_DETAIL_TILE_ZOOM,
  SURFACE_MAP_STYLE_CONFIGS,
  SurfaceTileLayer,
  buildSphericalTileGeometry,
  computeTileGeometrySegments,
  computeTileZoomLevel,
  latLonToTileXY,
  tileBoundsLatLon,
  type TileImageLoaderLike,
  type TileLoadMetadata,
} from './SurfaceTileLayer';

describe('SurfaceTileLayer — Adaptive Multi-Basemap HD Tiles', () => {
  it('maps camera altitude to crisp Web Mercator zoom levels up to z=14..16 and activates orbital basemaps', () => {
    expect(computeTileZoomLevel(300)).toBeNull();
    expect(computeTileZoomLevel(DETAIL_TILE_ACTIVATE_DISTANCE)).toBeNull();

    const zRegional = computeTileZoomLevel(140);
    const zCountry = computeTileZoomLevel(112);
    const zCity = computeTileZoomLevel(101.2);
    const zClose = computeTileZoomLevel(100.6);
    const zStreet = computeTileZoomLevel(100.22);

    expect(zRegional).toBeGreaterThanOrEqual(4);
    expect(zCountry!).toBeGreaterThan(zRegional!);
    expect(zCity!).toBeGreaterThan(zCountry!);
    expect(zClose!).toBeGreaterThanOrEqual(12);
    expect(zStreet!).toBeGreaterThanOrEqual(14);
    expect(zStreet!).toBeLessThanOrEqual(MAX_DETAIL_TILE_ZOOM);

    // Explicit non-satellite basemaps (OSM / Topo / Dark) activate immediately at orbital overview (z=3)
    const zOrbitalBasemap = computeTileZoomLevel(300, {
      minZoom: SURFACE_MAP_STYLE_CONFIGS.osm.minZoom,
      maxZoom: SURFACE_MAP_STYLE_CONFIGS.osm.maxZoom,
      activateDistance: BASEMAP_TILE_ACTIVATE_DISTANCE,
    });
    expect(zOrbitalBasemap).toBe(MIN_DETAIL_TILE_ZOOM);

    // Latitude awareness: high-latitude Mercator tiles span fewer meters per tile, so zoom adjusts cleanly
    const zEquator = computeTileZoomLevel(104, { latDeg: 0 });
    const zHighLat = computeTileZoomLevel(104, { latDeg: 65 });
    expect(zEquator!).toBeGreaterThanOrEqual(zHighLat!);
  });

  it('converts coordinates to exact Web Mercator tile bounds and builds strictly outward-facing curved patches including z=3', () => {
    const samples = [
      { name: 'Orbital-Asia-z3', lat: 25.033, lon: 121.5654, z: 3 },
      { name: 'Florida-z4', lat: 28.94, lon: -81.3, z: 4 },
      { name: 'Sydney-z6', lat: -33.8688, lon: 151.2093, z: 6 },
      { name: 'Taipei-z8', lat: 25.033, lon: 121.5654, z: 8 },
      { name: 'London-z14', lat: 51.5074, lon: -0.1278, z: 14 },
    ];

    const v0 = new THREE.Vector3();
    const v1 = new THREE.Vector3();
    const v2 = new THREE.Vector3();
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();
    const faceNormal = new THREE.Vector3();
    const centroid = new THREE.Vector3();

    for (const sample of samples) {
      const segs = computeTileGeometrySegments(sample.z);
      const { x, y } = latLonToTileXY(sample.lat, sample.lon, sample.z);
      const bounds = tileBoundsLatLon(x, y, sample.z);

      expect(sample.lat).toBeGreaterThanOrEqual(bounds.latMin);
      expect(sample.lat).toBeLessThanOrEqual(bounds.latMax);
      expect(sample.lon).toBeGreaterThanOrEqual(bounds.lonMin);
      expect(sample.lon).toBeLessThanOrEqual(bounds.lonMax);

      const geom = buildSphericalTileGeometry(bounds, EARTH_RADIUS_SURFACE_TILES, segs);
      const posAttr = geom.getAttribute('position') as THREE.BufferAttribute;
      const indexAttr = geom.getIndex()!;
      expect(posAttr.count).toBe((segs + 1) ** 2);

      for (let i = 0; i < posAttr.count; i++) {
        const r = Math.hypot(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i));
        expect(r).toBeCloseTo(EARTH_RADIUS_SURFACE_TILES, 4);
      }

      // Verify EVERY triangle winds CCW outward (preventing WebGL FrontSide backface culling)
      // and stays strictly outside base Earth radius 100.0 even at z=3 triangle centroids
      for (let t = 0; t < indexAttr.count; t += 3) {
        const i0 = indexAttr.getX(t);
        const i1 = indexAttr.getX(t + 1);
        const i2 = indexAttr.getX(t + 2);
        v0.fromBufferAttribute(posAttr, i0);
        v1.fromBufferAttribute(posAttr, i1);
        v2.fromBufferAttribute(posAttr, i2);

        e1.subVectors(v1, v0);
        e2.subVectors(v2, v0);
        faceNormal.crossVectors(e1, e2);
        centroid.copy(v0).add(v1).add(v2).multiplyScalar(1 / 3);

        expect(
          faceNormal.dot(centroid),
          `${sample.name} triangle ${t / 3} must face outward (+normal)`,
        ).toBeGreaterThan(0);
        expect(centroid.length()).toBeGreaterThan(EARTH_RADIUS_SCENE + 0.01);
      }
      geom.dispose();
    }

    expect(EARTH_RADIUS_SURFACE_TILES).toBeGreaterThan(EARTH_RADIUS_SCENE);
    expect(EARTH_RADIUS_SURFACE_TILES + (MAX_DETAIL_TILE_ZOOM - MIN_DETAIL_TILE_ZOOM) * 0.0006).toBeLessThan(
      EARTH_RADIUS_CABLES,
    );
  });

  it('switches across Satellite, Hybrid, OSM Streets, Topo, Dark Tactical, and Offline Globe styles with ocean placeholder fallback', () => {
    const requests: Array<{ url: string; meta?: TileLoadMetadata }> = [];
    const mockLoader: TileImageLoaderLike = {
      load: vi.fn((url, onLoad, onError, meta) => {
        requests.push({ url, meta });
        // Simulate ESRI z>=14 ocean placeholder rejection to verify automatic z=13 parent fallback
        if (meta?.style === 'satellite' && meta.z >= 14) {
          onError(true);
          return;
        }
        const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
        onLoad(tex);
      }),
    };

    const layer = new SurfaceTileLayer({
      enabled: true,
      mapStyle: 'satellite',
      maxCachedTiles: 40,
      tileLoader: mockLoader,
    });

    const sunDir = new THREE.Vector3(1, 0, 0);

    // 1. Satellite at orbital overview (d = 300): zero tiles requested
    layer.update(new THREE.Vector3(0, 0, 300), sunDir, true);
    expect(layer.getActiveZoom()).toBeNull();
    expect(requests).toHaveLength(0);

    // 2. Switching to OSM Streets activates immediately even at orbital overview (z=3)
    layer.setMapStyle('osm');
    layer.update(new THREE.Vector3(0, 0, 300), sunDir, true);
    expect(layer.getActiveZoom()).toBe(3);
    expect(requests.some((r) => r.url.includes('tile.openstreetmap.org/3/'))).toBe(true);

    // 3. Switching to Dark Tactical loads dark base + reference label overlay
    layer.setMapStyle('dark');
    layer.update(new THREE.Vector3(0, 0, 120), sunDir, true);
    expect(
      requests.some(
        (r) =>
          r.url.includes('World_Dark_Gray_Base') &&
          r.meta?.overlayUrl?.includes('World_Dark_Gray_Reference'),
      ),
    ).toBe(true);

    // 4. Switching to Hybrid loads World_Imagery + Boundaries_and_Places overlay
    layer.setMapStyle('hybrid');
    layer.update(new THREE.Vector3(0, 0, 120), sunDir, true);
    expect(
      requests.some(
        (r) =>
          r.url.includes('World_Imagery') &&
          r.meta?.overlayUrl?.includes('World_Boundaries_and_Places'),
      ),
    ).toBe(true);

    // 5. Switching to Topo loads World_Topo_Map
    layer.setMapStyle('topo');
    layer.update(new THREE.Vector3(0, 0, 120), sunDir, true);
    expect(requests.some((r) => r.url.includes('World_Topo_Map'))).toBe(true);

    // 6. Satellite at ultra-close ocean zoom (z>=14 rejected placeholder) falls back cleanly to z=13 parent
    layer.setMapStyle('satellite');
    const closeOceanPt = latLonRadiusToCartesian(25.033, 121.5654, 100.22);
    const closeOceanVec = new THREE.Vector3(closeOceanPt.x, closeOceanPt.y, closeOceanPt.z);
    for (let i = 0; i < 4; i++) {
      layer.update(closeOceanVec, sunDir, true);
    }
    expect(layer.getActiveZoom()).toBeGreaterThanOrEqual(14);
    expect(requests.some((r) => r.meta?.style === 'satellite' && r.meta?.z === 13)).toBe(true);
    expect(layer.getVisibleTileCount()).toBeGreaterThan(0);
    const visibleTileMesh = layer.group.children.find((c) => c.visible) as
      | THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
      | undefined;
    expect(visibleTileMesh?.material.uniforms.uCloseZoomBoost?.value).toBeCloseTo(1.0, 4);

    // 7. Offline Globe mode disables all tiles cleanly
    const countBeforeGlobe = requests.length;
    layer.setMapStyle('globe');
    layer.update(closeOceanVec, sunDir, true);
    expect(layer.getActiveZoom()).toBeNull();
    expect(layer.group.visible).toBe(false);
    expect(requests.length).toBe(countBeforeGlobe);

    layer.dispose();
    layer.dispose();
    expect(layer.isDisposed()).toBe(true);
    expect(layer.getCachedTileCount()).toBe(0);
  });
});
