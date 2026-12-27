import * as THREE from 'three';

type Vec3Tuple = readonly [number, number, number];
type RgbTuple = readonly [number, number, number];

/**
 * Lightweight pure-Three.js geometry builder for single-draw-call InstancedMesh
 * silhouettes with per-part vertex shading (multiplies cleanly with instanceColor).
 */
export class ShadedGeometryBuilder {
  private readonly positions: number[] = [];
  private readonly colors: number[] = [];

  public addTri(a: Vec3Tuple, b: Vec3Tuple, c: Vec3Tuple, color: RgbTuple): void {
    this.positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    this.colors.push(
      color[0], color[1], color[2],
      color[0], color[1], color[2],
      color[0], color[1], color[2],
    );
  }

  public addQuad(
    a: Vec3Tuple,
    b: Vec3Tuple,
    c: Vec3Tuple,
    d: Vec3Tuple,
    color: RgbTuple,
  ): void {
    this.addTri(a, b, c, color);
    this.addTri(a, c, d, color);
  }

  /** Add a symmetric pair of triangles mirrored across the X=0 plane. */
  public addMirroredTri(a: Vec3Tuple, b: Vec3Tuple, c: Vec3Tuple, color: RgbTuple): void {
    this.addTri(a, b, c, color);
    this.addTri([-a[0], a[1], a[2]], [-c[0], c[1], c[2]], [-b[0], b[1], b[2]], color);
  }

  /** Add a symmetric pair of quads mirrored across the X=0 plane. */
  public addMirroredQuad(
    a: Vec3Tuple,
    b: Vec3Tuple,
    c: Vec3Tuple,
    d: Vec3Tuple,
    color: RgbTuple,
  ): void {
    this.addQuad(a, b, c, d, color);
    this.addQuad(
      [-a[0], a[1], a[2]],
      [-d[0], d[1], d[2]],
      [-c[0], c[1], c[2]],
      [-b[0], b[1], b[2]],
      color,
    );
  }

  /** Add an axis-aligned 3D box with top/side shading. */
  public addBox(
    cx: number,
    yMin: number,
    yMax: number,
    zMin: number,
    zMax: number,
    halfWidth: number,
    topColor: RgbTuple,
    sideColor: RgbTuple,
  ): void {
    const x0 = cx - halfWidth;
    const x1 = cx + halfWidth;

    // Top (+Y)
    this.addQuad([x0, yMax, zMax], [x1, yMax, zMax], [x1, yMax, zMin], [x0, yMax, zMin], topColor);
    // Front (+Z)
    this.addQuad([x0, yMin, zMax], [x1, yMin, zMax], [x1, yMax, zMax], [x0, yMax, zMax], sideColor);
    // Back (-Z)
    this.addQuad([x1, yMin, zMin], [x0, yMin, zMin], [x0, yMax, zMin], [x1, yMax, zMin], sideColor);
    // Right (+X)
    this.addQuad([x1, yMin, zMax], [x1, yMin, zMin], [x1, yMax, zMin], [x1, yMax, zMax], sideColor);
    // Left (-X)
    this.addQuad([x0, yMin, zMin], [x0, yMin, zMax], [x0, yMax, zMax], [x0, yMax, zMin], sideColor);
  }

  public build(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.computeVertexNormals();
    return geometry;
  }
}
