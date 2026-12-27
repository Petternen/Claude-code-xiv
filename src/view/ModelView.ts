/** The terrain around the viewpoint as a model that can be turned and tilted. Loaded on demand. */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { heightAt, VOID, type Level } from '../geo/terrain';

const CELLS = 400;

export class ModelView {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(42, 1, 20, 60000);
  private readonly controls: OrbitControls;
  private readonly resize: ResizeObserver;
  private mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | null = null;
  private readonly pin = new THREE.Group();
  private frame = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.scene.background = new THREE.Color(0x16222b);
    this.camera.position.set(0, 6500, 11500);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.minDistance = 600;
    this.controls.maxDistance = 30000;
    this.controls.addEventListener('change', this.paint);
    const red = new THREE.MeshBasicMaterial({ color: 0xff5a36 });
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(14, 14, 500), red);
    stem.position.y = 250;
    const head = new THREE.Mesh(new THREE.SphereGeometry(85, 24, 16), red);
    head.position.y = 540;
    this.pin.add(stem, head);
    this.scene.add(this.pin);
    this.resize = new ResizeObserver(() => {
      this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
      this.renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
      this.camera.aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
      this.camera.updateProjectionMatrix();
      this.paint();
    });
    this.resize.observe(canvas);
  }

  show(level: Level, rgba: Uint8ClampedArray<ArrayBuffer>, size: number): void {
    const n = CELLS + 1;
    const span = 2 * level.half - 2 * level.res;
    const pos = new Float32Array(n * n * 3);
    const uv = new Float32Array(n * n * 2);
    const cx = level.west + level.half;
    const cy = level.north - level.half;
    const base = heightAt(level, cx, cy);
    for (let j = 0, k = 0; j < n; j++)
      for (let i = 0; i < n; i++, k++) {
        const x = (i / CELLS - 0.5) * span;
        const z = (j / CELLS - 0.5) * span;
        const h = heightAt(level, cx + x, cy - z);
        pos.set([x, h > VOID / 1e3 ? h - base : NaN, z], k * 3);
        uv.set([x / (2 * level.half) + 0.5, z / (2 * level.half) + 0.5], k * 2);
      }
    const index = new Uint32Array(CELLS * CELLS * 6);
    for (let j = 0, k = 0; j < CELLS; j++)
      for (let i = 0; i < CELLS; i++, k += 6) {
        const a = j * n + i;
        // Beyond the edge of a paper map there is no ground to draw.
        if ([a, a + 1, a + n, a + n + 1].some((q) => Number.isNaN(pos[q * 3 + 1]))) continue;
        index.set([a, a + n, a + 1, a + 1, a + n, a + n + 1], k);
      }
    for (let k = 1; k < pos.length; k += 3) if (Number.isNaN(pos[k])) pos[k] = 0;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    const map = new THREE.DataTexture(new Uint8Array(rgba.buffer), size, size);
    map.colorSpace = THREE.SRGBColorSpace;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    map.magFilter = THREE.LinearFilter;
    map.generateMipmaps = true;
    map.anisotropy = 8;
    map.needsUpdate = true;
    this.clear();
    this.mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map, side: THREE.DoubleSide }));
    this.scene.add(this.mesh);
    this.paint();
  }

  /** Keyboard control: turn around the point, tilt, and zoom. */
  nudge(turn: number, tilt: number, zoom: number): void {
    const s = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(this.controls.target));
    s.theta += turn;
    s.phi = Math.min(Math.PI * 0.49, Math.max(0.05, s.phi + tilt));
    s.radius = Math.min(30000, Math.max(600, s.radius * zoom));
    this.camera.position.setFromSpherical(s).add(this.controls.target);
    this.controls.update();
    this.paint();
  }

  private paint = (): void => {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.renderer.render(this.scene, this.camera);
    });
  };

  private clear(): void {
    if (!this.mesh) return;
    this.scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mesh.material.map?.dispose();
    this.mesh.material.dispose();
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.clear();
    this.controls.dispose();
    this.resize.disconnect();
    this.renderer.dispose();
  }
}
