export interface SubmarineCableProperties {
  id?: string;
  name?: string;
  color?: string;
}

export type CablePosition = readonly [number, number] | readonly [number, number, number];

export interface SubmarineCableLineStringGeometry {
  type: 'LineString';
  coordinates: readonly CablePosition[];
}

export interface SubmarineCableMultiLineStringGeometry {
  type: 'MultiLineString';
  coordinates: readonly (readonly CablePosition[])[];
}

export type SubmarineCableGeometry =
  | SubmarineCableLineStringGeometry
  | SubmarineCableMultiLineStringGeometry;

export interface SubmarineCableFeature {
  type: 'Feature';
  properties?: SubmarineCableProperties | null;
  geometry: SubmarineCableGeometry | null;
}

export interface SubmarineCableFeatureCollection {
  type: 'FeatureCollection';
  name?: string;
  features: readonly SubmarineCableFeature[];
}

/**
 * Bundled offline-first TeleGeography-style submarine cable GeoJSON fallback.
 * Covers major Trans-Pacific, Trans-Atlantic, Euro-Asia, Americas, Africa, and Oceania
 * fiber routes with RFC 7946 §3.1.9 antimeridian-split trans-Pacific MultiLineStrings.
 */
export const FALLBACK_SUBMARINE_CABLES_GEOJSON: SubmarineCableFeatureCollection = {
  type: 'FeatureCollection',
  name: 'meridian-submarine-cables',
  features: [
    {
      type: 'Feature',
      properties: { id: 'marea', name: 'MAREA (Trans-Atlantic)', color: '#22d3ee' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [-75.98, 36.85],
          [-62.0, 39.2],
          [-44.5, 42.1],
          [-26.0, 43.4],
          [-10.5, 43.5],
          [-2.93, 43.26],
        ],
      },
    },
    {
      type: 'Feature',
      properties: { id: 'grace-hopper', name: 'Grace Hopper', color: '#38bdf8' },
      geometry: {
        type: 'MultiLineString',
        coordinates: [
          [
            [-73.95, 40.6],
            [-58.0, 43.5],
            [-38.0, 47.2],
            [-18.0, 49.4],
            [-4.55, 50.83],
          ],
          [
            [-18.0, 49.4],
            [-10.2, 46.2],
            [-2.93, 43.26],
          ],
        ],
      },
    },
    {
      type: 'Feature',
      properties: { id: 'faster', name: 'FASTER (Trans-Pacific)', color: '#06b6d4' },
      geometry: {
        type: 'MultiLineString',
        coordinates: [
          [
            [139.96, 35.15],
            [154.0, 38.5],
            [170.5, 41.2],
            [179.6, 42.1],
            [180.0, 42.14],
          ],
          [
            [-180.0, 42.14],
            [-179.4, 42.2],
            [-162.0, 43.5],
            [-142.0, 43.8],
            [-124.42, 43.12],
          ],
          [
            [139.96, 35.15],
            [135.8, 33.45],
            [128.5, 29.2],
            [121.85, 25.15],
          ],
        ],
      },
    },
    {
      type: 'Feature',
      properties: { id: 'tpe', name: 'Trans-Pacific Express (TPE)', color: '#38bdf8' },
      geometry: {
        type: 'MultiLineString',
        coordinates: [
          [
            [121.45, 25.18],
            [124.5, 30.8],
            [129.0, 35.1],
            [140.5, 36.2],
            [162.0, 40.8],
            [179.5, 43.2],
            [180.0, 43.25],
          ],
          [
            [-180.0, 43.25],
            [-179.5, 43.3],
            [-155.0, 44.8],
            [-123.93, 45.99],
          ],
          [
            [121.95, 30.88],
            [124.5, 30.8],
          ],
        ],
      },
    },
    {
      type: 'Feature',
      properties: { id: 'plcn', name: 'Pacific Light Cable Network', color: '#2dd4bf' },
      geometry: {
        type: 'MultiLineString',
        coordinates: [
          [
            [121.85, 24.85],
            [134.0, 21.5],
            [151.0, 19.2],
            [169.0, 20.5],
            [179.8, 22.0],
            [180.0, 22.04],
          ],
          [
            [-180.0, 22.04],
            [-179.2, 22.2],
            [-157.86, 21.31],
            [-138.0, 28.5],
            [-118.42, 33.92],
          ],
        ],
      },
    },
    {
      type: 'Feature',
      properties: { id: 'sjc', name: 'Southeast Asia-Japan Cable (SJC)', color: '#22d3ee' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [103.85, 1.28],
          [108.5, 6.2],
          [113.5, 13.4],
          [116.8, 19.6],
          [114.22, 22.28],
          [120.8, 22.9],
          [127.8, 26.5],
          [139.96, 35.15],
        ],
      },
    },
    {
      type: 'Feature',
      properties: { id: 'seamewe5', name: 'SEA-ME-WE 5', color: '#0ea5e9' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [103.85, 1.28],
          [98.2, 5.4],
          [87.5, 6.1],
          [79.85, 6.93],
          [69.0, 14.5],
          [58.5, 22.8],
          [54.0, 16.5],
          [43.4, 12.6],
          [38.2, 21.5],
          [32.55, 29.97],
          [32.3, 31.26],
          [24.0, 34.8],
          [15.6, 37.5],
          [5.37, 43.3],
        ],
      },
    },
    {
      type: 'Feature',
      properties: { id: '2africa-west', name: '2Africa (West Route)', color: '#2dd4bf' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [-4.55, 50.83],
          [-9.4, 38.7],
          [-16.2, 28.0],
          [-17.45, 14.69],
          [-7.5, 4.5],
          [3.38, 6.45],
          [9.2, -1.5],
          [12.5, -14.0],
          [18.42, -33.92],
        ],
      },
    },
    {
      type: 'Feature',
      properties: { id: '2africa-east', name: '2Africa (East Route)', color: '#2dd4bf' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [18.42, -33.92],
          [31.02, -29.86],
          [40.6, -15.0],
          [39.67, -4.04],
          [48.5, 6.5],
          [43.4, 12.6],
          [32.55, 29.97],
        ],
      },
    },
    {
      type: 'Feature',
      properties: { id: 'southern-cross', name: 'Southern Cross NEXT', color: '#38bdf8' },
      geometry: {
        type: 'MultiLineString',
        coordinates: [
          [
            [151.28, -33.86],
            [164.0, -35.5],
            [174.76, -36.85],
            [178.44, -18.14],
            [180.0, -17.58],
          ],
          [
            [-180.0, -17.58],
            [-175.0, -15.8],
            [-170.7, -14.27],
            [-166.5, -2.5],
            [-162.0, 9.5],
            [-157.86, 21.31],
            [-145.0, 26.5],
            [-131.5, 30.8],
            [-118.42, 33.92],
          ],
        ],
      },
    },
    {
      type: 'Feature',
      properties: { id: 'monet', name: 'Monet (Americas Atlantic)', color: '#22d3ee' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [-80.1, 26.35],
          [-68.0, 21.5],
          [-52.0, 12.0],
          [-38.52, -3.72],
          [-34.2, -12.5],
          [-46.33, -23.96],
        ],
      },
    },
    {
      type: 'Feature',
      properties: { id: 'curie', name: 'Curie (Americas Pacific)', color: '#06b6d4' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [-118.42, 33.92],
          [-111.0, 20.5],
          [-96.0, 11.2],
          [-79.52, 8.98],
          [-81.5, -5.0],
          [-76.0, -20.0],
          [-71.62, -33.05],
        ],
      },
    },
    {
      type: 'Feature',
      properties: { id: 'indigo', name: 'INDIGO (Australia-SE Asia)', color: '#0ea5e9' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [103.85, 1.28],
          [106.8, -6.1],
          [110.5, -18.0],
          [115.75, -31.95],
          [132.0, -35.2],
          [151.28, -33.86],
        ],
      },
    },
    {
      type: 'Feature',
      properties: { id: 'farice', name: 'FARICE / North Atlantic', color: '#7dd3fc' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [-5.0, 58.6],
          [-6.77, 62.01],
          [-14.0, 64.9],
          [-21.94, 64.14],
          [-45.0, 59.5],
          [-52.71, 47.56],
        ],
      },
    },
    {
      type: 'Feature',
      properties: { id: 'ellalink', name: 'EllaLink (Europe-South America)', color: '#2dd4bf' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [-8.87, 37.95],
          [-16.9, 32.63],
          [-24.0, 16.9],
          [-32.5, 4.5],
          [-38.52, -3.72],
        ],
      },
    },
  ],
};
