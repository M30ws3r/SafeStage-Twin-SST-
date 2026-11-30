// 3D 디지털 트윈 뷰 (Three.js). 외부 CDN 없이 /vendor/three 에서 로컬 제공 → CSP script-src 'self' 유지
import * as THREE from '../vendor/three/three.module.js';

const COLORS = { g: 0x2ecc71, y: 0xf1c40f, o: 0xe67e22, r: 0xe74c3c, idle: 0x3a4654 };
export const densityColor = (rho) => (rho > 4 ? COLORS.r : rho > 2.17 ? COLORS.o : rho > 1.08 ? COLORS.y : COLORS.g);
const NODE_Y = { source: 10, concourse: 3, gate: 1, plaza: 0.4, sink: 0.4 };
const PERSONS_PER_DOT = 10;
const MAX_DOTS = 3000;

function hash01(i, j) {
  let h = (i * 374761393 + j * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 최소 궤도 카메라 (드래그 회전·휠 확대). 외부 예제 모듈 의존 제거 */
function attachOrbit(camera, dom, target = new THREE.Vector3()) {
  let az = 0.5; let el = 0.95; let r = 330; let drag = null;
  const apply = () => {
    camera.position.set(target.x + r * Math.cos(el) * Math.sin(az), target.y + r * Math.sin(el), target.z + r * Math.cos(el) * Math.cos(az));
    camera.lookAt(target);
  };
  dom.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; dom.setPointerCapture(e.pointerId); });
  dom.addEventListener('pointerup', () => { drag = null; });
  dom.addEventListener('pointermove', (e) => {
    if (!drag) return;
    az -= (e.clientX - drag.x) * 0.005;
    el = Math.min(1.45, Math.max(0.15, el + (e.clientY - drag.y) * 0.005));
    drag = { x: e.clientX, y: e.clientY };
    apply();
  });
  dom.addEventListener('wheel', (e) => { e.preventDefault(); r = Math.min(1200, Math.max(120, r * (1 + Math.sign(e.deltaY) * 0.08))); apply(); }, { passive: false });
  apply();
}

function textSprite(text) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 96;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(21,27,35,0.85)'; g.fillRect(0, 0, 512, 96);
  g.fillStyle = '#e6edf3'; g.font = '40px "Malgun Gothic", sans-serif'; g.textBaseline = 'middle';
  g.fillText(text.slice(0, 20), 18, 48);
  const tex = new THREE.CanvasTexture(c);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
  s.scale.set(64, 12, 1);
  return s;
}

export class TwinView {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0d1117);
    this.scene.fog = new THREE.Fog(0x0d1117, 700, 1400);
    this.camera = new THREE.PerspectiveCamera(45, 1, 1, 3000);
    attachOrbit(this.camera, canvas);
    this.scene.add(new THREE.HemisphereLight(0xcfe8ff, 0x1a1f26, 1.1));
    const sun = new THREE.DirectionalLight(0xffffff, 1.2); sun.position.set(200, 400, 150); this.scene.add(sun);
    const ground = new THREE.Mesh(new THREE.CircleGeometry(700, 64), new THREE.MeshStandardMaterial({ color: 0x141a21 }));
    ground.rotation.x = -Math.PI / 2; this.scene.add(ground);
    const grid = new THREE.GridHelper(1400, 70, 0x1f2833, 0x1a222b); grid.position.y = 0.05; this.scene.add(grid);
    this.linkMeshes = new Map();
    this.links = [];
    this.nodes = {};
    this.frame = null;
    this.phase = 0;
    this._resize();
    window.addEventListener('resize', () => this._resize());
    const loop = () => { this.phase += 0.004; this._updateDots(); this.renderer.render(this.scene, this.camera); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  _resize() {
    const w = this.canvas.clientWidth || 800; const h = this.canvas.clientHeight || 600;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  /** 공연장 기하 구성: 돔 외피·좌석 볼·중앙 무대·노드·링크 */
  setModel(model) {
    this.model = model;
    this.nodes = Object.fromEntries(model.nodes.map((n) => [n.id, n]));
    const dome = new THREE.Mesh(new THREE.CylinderGeometry(92, 92, 26, 64, 1, true),
      new THREE.MeshStandardMaterial({ color: 0x9fb3c8, transparent: true, opacity: 0.08, side: THREE.DoubleSide }));
    dome.position.y = 13; this.scene.add(dome);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(92, 0.6, 8, 96), new THREE.MeshBasicMaterial({ color: 0x5b6b7c }));
    rim.rotation.x = Math.PI / 2; rim.position.y = 26; this.scene.add(rim);
    const bowl = new THREE.Mesh(new THREE.RingGeometry(26, 66, 64), new THREE.MeshStandardMaterial({ color: 0x26303b, side: THREE.DoubleSide }));
    bowl.rotation.x = -Math.PI / 2; bowl.position.y = 6; this.scene.add(bowl);
    const stage = new THREE.Mesh(new THREE.BoxGeometry(16, 2, 9), new THREE.MeshStandardMaterial({ color: 0x5c6f86 }));
    stage.position.y = 1; this.scene.add(stage);
    const st = textSprite('중앙 무대(360°)'); st.position.set(0, 12, 0); this.scene.add(st);

    const box = new THREE.BoxGeometry(1, 0.5, 1);
    for (const l of model.links) {
      const a = this.nodes[l.a]; const b = this.nodes[l.b];
      const A = new THREE.Vector3(a.x, NODE_Y[a.kind] ?? 0.4, a.z);
      const B = new THREE.Vector3(b.x, NODE_Y[b.kind] ?? 0.4, b.z);
      const len = A.distanceTo(B);
      // 리본은 반투명(구간 밀도 색), 사람 점이 흐름을 표현. 광장·외부 보행로는 더 옅게
      const outer = /^(plaza|path_|apron_)/.test(l.id);
      const m = new THREE.Mesh(box, new THREE.MeshStandardMaterial({ color: COLORS.idle, transparent: true, opacity: outer ? 0.28 : 0.6, depthWrite: false }));
      m.position.copy(A).add(B).multiplyScalar(0.5);
      m.lookAt(B);
      const w = l.width ?? 4;
      m.scale.set(w, 1, len);
      this.scene.add(m);
      this.linkMeshes.set(l.id, m);
      this.links.push({ ...l, A, B, len, w });
    }
    for (const n of model.nodes) {
      if (n.kind === 'sink') {
        const p = new THREE.Mesh(new THREE.CylinderGeometry(5, 5, 18, 16), new THREE.MeshStandardMaterial({ color: 0x3fb6a8 }));
        p.position.set(n.x, 9, n.z); this.scene.add(p);
        const s = textSprite(n.label); s.position.set(n.x, 30, n.z); this.scene.add(s);
      }
      if (n.kind === 'gate') {
        const g = new THREE.Mesh(new THREE.BoxGeometry(3, 8, 3), new THREE.MeshStandardMaterial({ color: 0x8899aa }));
        g.position.set(n.x, 4, n.z); g.name = `gate:${n.id}`; this.scene.add(g);
      }
    }
    const dotGeo = new THREE.CapsuleGeometry(1.1, 2.2, 2, 6);
    this.dots = new THREE.InstancedMesh(dotGeo, new THREE.MeshStandardMaterial({ color: 0xffffff }), MAX_DOTS);
    this.dots.count = 0;
    this.dots.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(this.dots);
  }

  /** 재생 데이터 설정: playback = { series: {linkId:[인원...]}, sampleEveryS, widths: {linkId:[폭, 폐쇄]} } */
  setPlayback(pb) {
    this.pb = pb;
    for (const [id, m] of this.linkMeshes) {
      const wc = pb?.widths?.[id];
      const l = this.links.find((x) => x.id === id);
      if (wc) { m.scale.x = Math.max(1, wc[0]); l.w = wc[0]; m.visible = !wc[1]; }
    }
    for (const o of this.scene.children) {
      if (o.name?.startsWith('gate:')) {
        const gid = o.name.slice(5);
        const closed = pb?.widths?.[`gate_${gid}`]?.[1];
        o.material.color.setHex(closed ? 0x444c56 : 0x2ecc71);
      }
    }
    this.setFrame(0);
  }

  get frames() { return this.pb ? Math.max(...Object.values(this.pb.series).map((s) => s.length)) : 0; }

  setFrame(k) {
    this.frame = k;
    if (!this.pb) return;
    for (const l of this.links) {
      const occ = this.pb.series[l.id]?.[Math.min(k, this.pb.series[l.id].length - 1)] ?? 0;
      const rho = occ / Math.max(1, l.w * l.len);
      l.occ = occ; l.rho = rho;
      this.linkMeshes.get(l.id).material.color.setHex(occ > 0 ? densityColor(rho) : COLORS.idle);
    }
  }

  _updateDots() {
    if (!this.dots || !this.pb) { if (this.dots) this.dots.count = 0; return; }
    const m = new THREE.Matrix4(); const p = new THREE.Vector3(); const c = new THREE.Color();
    const side = new THREE.Vector3();
    let n = 0;
    this.links.forEach((l, li) => {
      if (!l.occ) return;
      const k = Math.min(Math.round(l.occ / PERSONS_PER_DOT), 400);
      const dir = new THREE.Vector3().subVectors(l.B, l.A).normalize();
      side.set(-dir.z, 0, dir.x);
      const speed = l.rho > 4 ? 0.15 : l.rho > 2.17 ? 0.4 : 1;
      c.setHex(densityColor(l.rho));
      for (let i = 0; i < k && n < MAX_DOTS; i += 1) {
        const t = (hash01(li, i) + this.phase * speed * (60 / Math.max(20, l.len))) % 1;
        const lat = (hash01(i, li + 7) - 0.5) * Math.max(0.5, l.w - 1);
        p.lerpVectors(l.A, l.B, t).addScaledVector(side, lat);
        p.y += 2.2;
        m.makeTranslation(p.x, p.y, p.z);
        this.dots.setMatrixAt(n, m);
        this.dots.setColorAt(n, c);
        n += 1;
      }
    });
    this.dots.count = n;
    this.dots.instanceMatrix.needsUpdate = true;
    if (this.dots.instanceColor) this.dots.instanceColor.needsUpdate = true;
  }
}
