import {
  EARTH_RADIUS_ATMOSPHERE,
  EARTH_RADIUS_CLOUDS,
  EARTH_RADIUS_SCENE,
} from '@meridian/shared';
import * as THREE from 'three';
import atmosphereFrag from '../shaders/atmosphere.frag?raw';
import atmosphereVert from '../shaders/atmosphere.vert?raw';
import cloudsFrag from '../shaders/clouds.frag?raw';
import cloudsVert from '../shaders/clouds.vert?raw';
import earthFrag from '../shaders/earth.frag?raw';
import earthVert from '../shaders/earth.vert?raw';
import { subsolarDirectionToVector3 } from '../utils/coordinates';
import { createProceduralEarthTextures } from './proceduralTextures';

export interface TextureLoaderLike {
  load(
    url: string,
    onLoad?: (texture: THREE.Texture) => void,
    onProgress?: (event: ProgressEvent) => void,
    onError?: (err: unknown) => void,
  ): THREE.Texture;
}

export interface EarthTexturePaths {
  day?: string;
  night?: string;
  clouds?: string;
}

export interface EarthOptions {
  /** Initial UTC simulation timestamp (ms) used to compute uSunDirection. */
  initialSimTimeMs?: number;
  /** Optional custom texture URLs to upgrade procedural fallbacks asynchronously. */
  texturePaths?: EarthTexturePaths;
  /** Disable async network texture loading (defaults to auto-detected bundled files). */
  loadExternalTextures?: boolean;
  /** Injectable texture loader for deterministic unit testing. */
  textureLoader?: TextureLoaderLike;
  /** Fresnel exponent in [3.0, 4.5]. */
  fresnelPower?: number;
}

export interface EarthUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  uDayMap: THREE.IUniform<THREE.Texture>;
  uNightMap: THREE.IUniform<THREE.Texture>;
  uSunDirection: THREE.IUniform<THREE.Vector3>;
  uDayNightEnabled: THREE.IUniform<number>;
}

export interface AtmosphereUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  uSunDirection: THREE.IUniform<THREE.Vector3>;
  uGlowColor: THREE.IUniform<THREE.Color>;
  uFresnelPower: THREE.IUniform<number>;
}

export interface CloudsUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  uCloudMap: THREE.IUniform<THREE.Texture>;
  uSunDirection: THREE.IUniform<THREE.Vector3>;
  uOpacity: THREE.IUniform<number>;
  uDayNightEnabled: THREE.IUniform<number>;
}

const DEFAULT_FRESNEL_POWER = 3.5;
const DEFAULT_CLOUD_OPACITY = 0.48;
/** Cloud layer super-rotation speed in radians per simulation millisecond (~1 rev per 6 days). */
const CLOUD_ROTATION_RAD_PER_MS = (Math.PI * 2) / (6 * 86_400_000);

function detectAvailableBundledTextures(): {
  day: boolean | string;
  night: boolean | string;
  clouds: boolean | string;
} {
  if (typeof __MERIDIAN_TEXTURES__ !== 'undefined' && __MERIDIAN_TEXTURES__) {
    return __MERIDIAN_TEXTURES__;
  }
  return { day: false, night: false, clouds: false };
}

function resolveDetectedTexturePath(
  detected: boolean | string,
  defaultPath: string,
): string | undefined {
  if (typeof detected === 'string' && detected.length > 0) return detected;
  return detected === true ? defaultPath : undefined;
}

export class Earth {
  public readonly group: THREE.Group;
  public readonly globeMesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  public readonly cloudsMesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  public readonly atmosphereMesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;

  public readonly globeUniforms: EarthUniforms;
  public readonly atmosphereUniforms: AtmosphereUniforms;
  public readonly cloudsUniforms: CloudsUniforms;

  private readonly ownedTextures = new Set<THREE.Texture>();
  private readonly sunDirection = new THREE.Vector3(1, 0, 0);
  private usingProceduralFallback = true;
  private disposed = false;

  constructor(options: EarthOptions = {}) {
    const initialTimeMs = options.initialSimTimeMs ?? Date.now();
    subsolarDirectionToVector3(initialTimeMs, this.sunDirection);

    const procedural = createProceduralEarthTextures();
    this.ownedTextures.add(procedural.day);
    this.ownedTextures.add(procedural.night);
    this.ownedTextures.add(procedural.clouds);

    this.group = new THREE.Group();
    this.group.name = 'meridian-earth-group';

    // 1. Day/Night Earth Globe (phiStart = -PI aligns equirectangular u=0.5 with lon=0 at (-R,0,0))
    this.globeUniforms = {
      uDayMap: { value: procedural.day },
      uNightMap: { value: procedural.night },
      uSunDirection: { value: this.sunDirection.clone() },
      uDayNightEnabled: { value: 1.0 },
    };
    const globeGeometry = new THREE.SphereGeometry(
      EARTH_RADIUS_SCENE,
      192,
      128,
      -Math.PI,
      Math.PI * 2,
    );
    const globeMaterial = new THREE.ShaderMaterial({
      vertexShader: earthVert,
      fragmentShader: earthFrag,
      uniforms: this.globeUniforms,
    });
    this.globeMesh = new THREE.Mesh(globeGeometry, globeMaterial);
    this.globeMesh.name = 'meridian-earth-globe';
    this.group.add(this.globeMesh);

    // 2. Slowly rotating cloud sphere at r = 100.60
    this.cloudsUniforms = {
      uCloudMap: { value: procedural.clouds },
      uSunDirection: { value: this.sunDirection.clone() },
      uOpacity: { value: DEFAULT_CLOUD_OPACITY },
      uDayNightEnabled: { value: 1.0 },
    };
    const cloudsGeometry = new THREE.SphereGeometry(
      EARTH_RADIUS_CLOUDS,
      64,
      48,
      -Math.PI,
      Math.PI * 2,
    );
    const cloudsMaterial = new THREE.ShaderMaterial({
      vertexShader: cloudsVert,
      fragmentShader: cloudsFrag,
      uniforms: this.cloudsUniforms,
      transparent: true,
      depthWrite: false,
    });
    this.cloudsMesh = new THREE.Mesh(cloudsGeometry, cloudsMaterial);
    this.cloudsMesh.name = 'meridian-earth-clouds';
    this.group.add(this.cloudsMesh);

    // 3. Fresnel Atmosphere Outer Shell at r = 1.025 * R (102.5)
    const fresnelPower = Math.max(3.0, Math.min(4.5, options.fresnelPower ?? DEFAULT_FRESNEL_POWER));
    this.atmosphereUniforms = {
      uSunDirection: { value: this.sunDirection.clone() },
      uGlowColor: { value: new THREE.Color('#38bdf8') },
      uFresnelPower: { value: fresnelPower },
    };
    const atmosphereGeometry = new THREE.SphereGeometry(EARTH_RADIUS_ATMOSPHERE, 64, 48);
    const atmosphereMaterial = new THREE.ShaderMaterial({
      vertexShader: atmosphereVert,
      fragmentShader: atmosphereFrag,
      uniforms: this.atmosphereUniforms,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
    });
    this.atmosphereMesh = new THREE.Mesh(atmosphereGeometry, atmosphereMaterial);
    this.atmosphereMesh.name = 'meridian-earth-atmosphere';
    this.group.add(this.atmosphereMesh);

    this.tryLoadExternalTextures(options);
  }

  private tryLoadExternalTextures(options: EarthOptions): void {
    const shouldLoad = options.loadExternalTextures ?? true;
    if (!shouldLoad) return;

    const detected = detectAvailableBundledTextures();
    const paths: EarthTexturePaths = {
      day:
        options.texturePaths?.day ??
        resolveDetectedTexturePath(detected.day, '/textures/earth_day_4k.webp'),
      night:
        options.texturePaths?.night ??
        resolveDetectedTexturePath(detected.night, '/textures/earth_night_4k.webp'),
      clouds:
        options.texturePaths?.clouds ??
        resolveDetectedTexturePath(detected.clouds, '/textures/earth_clouds_4k.webp'),
    };

    if (!paths.day && !paths.night && !paths.clouds) {
      return;
    }

    const loader: TextureLoaderLike | null =
      options.textureLoader ?? (typeof Image !== 'undefined' ? new THREE.TextureLoader() : null);
    if (!loader) return;

    const loadSlot = (
      url: string | undefined,
      isColor: boolean,
      apply: (tex: THREE.Texture) => void,
    ): void => {
      if (!url) return;
      try {
        loader.load(
          url,
          (loaded) => {
            if (this.disposed) {
              loaded.dispose();
              return;
            }
            loaded.wrapS = THREE.RepeatWrapping;
            loaded.wrapT = THREE.ClampToEdgeWrapping;
            loaded.anisotropy = 16;
            loaded.minFilter = THREE.LinearMipmapLinearFilter;
            loaded.magFilter = THREE.LinearFilter;
            loaded.generateMipmaps = true;
            if (isColor) {
              loaded.colorSpace = THREE.SRGBColorSpace;
            }
            this.ownedTextures.add(loaded);
            apply(loaded);
            this.usingProceduralFallback = false;
          },
          undefined,
          () => {
            // Gracefully retain procedural fallback texture with zero unhandled rejections.
          },
        );
      } catch {
        // Ignore synchronous loader errors in headless/offline environments.
      }
    };

    loadSlot(paths.day, true, (tex) => {
      this.globeUniforms.uDayMap.value = tex;
    });
    loadSlot(paths.night, true, (tex) => {
      this.globeUniforms.uNightMap.value = tex;
    });
    loadSlot(paths.clouds, false, (tex) => {
      this.cloudsUniforms.uCloudMap.value = tex;
    });
  }

  public isUsingProceduralFallback(): boolean {
    return this.usingProceduralFallback;
  }

  public getSunDirection(): THREE.Vector3 {
    return this.sunDirection;
  }

  public update(
    simTimeMs: number,
    deltaSimMs: number,
    cloudsVisible = true,
    dayNightEnabled = true,
    cameraDistance?: number,
  ): void {
    if (this.disposed) return;

    subsolarDirectionToVector3(simTimeMs, this.sunDirection);
    this.globeUniforms.uSunDirection.value.copy(this.sunDirection);
    this.atmosphereUniforms.uSunDirection.value.copy(this.sunDirection);
    this.cloudsUniforms.uSunDirection.value.copy(this.sunDirection);

    const dnVal = dayNightEnabled ? 1.0 : 0.0;
    this.globeUniforms.uDayNightEnabled.value = dnVal;
    this.cloudsUniforms.uDayNightEnabled.value = dnVal;

    // Fade cloud veil completely out when zoomed close to surface so HD satellite/street tiles stay razor-sharp
    if (cameraDistance !== undefined && Number.isFinite(cameraDistance)) {
      const alt = Math.max(0, cameraDistance - EARTH_RADIUS_SCENE);
      const cloudFade = Math.max(0.0, Math.min(1.0, (alt - 3.5) / 12.5));
      this.cloudsUniforms.uOpacity.value = DEFAULT_CLOUD_OPACITY * cloudFade;
      this.cloudsMesh.visible = cloudsVisible && cloudFade > 0.01;
    } else {
      this.cloudsUniforms.uOpacity.value = DEFAULT_CLOUD_OPACITY;
      this.cloudsMesh.visible = cloudsVisible;
    }

    if (this.cloudsMesh.visible && deltaSimMs !== 0) {
      this.cloudsMesh.rotation.y =
        (this.cloudsMesh.rotation.y + deltaSimMs * CLOUD_ROTATION_RAD_PER_MS) % (Math.PI * 2);
    }
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.globeMesh.geometry.dispose();
    this.globeMesh.material.dispose();
    this.cloudsMesh.geometry.dispose();
    this.cloudsMesh.material.dispose();
    this.atmosphereMesh.geometry.dispose();
    this.atmosphereMesh.material.dispose();

    for (const tex of this.ownedTextures) {
      tex.dispose();
    }
    this.ownedTextures.clear();
  }
}
