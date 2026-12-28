// 추리와 친구들 3D: 마을 손님(pocha3d.html)과 꾸미기 미리보기(pocha.js)가 같이 씀
// 모델은 friends3d/<이름>.bin. 털은 같은 겉면을 조금씩 바깥으로 여러 겹 그려서 만듦
import * as THREE from './vendor/three.module.min.js';

export const KINDS = ['churi', 'gomtang', 'tomato', 'kkultteok'];
const HEAD = { churi: { cy: 1.16, r: [0.51, 0.43, 0.47] }, gomtang: { cy: 1.56, r: [0.59, 0.51, 0.54] }, tomato: { cy: 1.2, r: [0.51, 0.48, 0.47] }, kkultteok: { cy: 1.2, r: [0.56, 0.45, 0.47] } };
const FACE = { smile: ['open', 'smile', 0.25], happy: ['happy', 'big', 1.05], sleepy: ['closed', 'o', 0.12], wow: ['wide', 'o', 0.7] };
const INK = '#2a1a14', MAXS = 12;
const lin = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

// ── 재질: 어두운 밤 마을에서도 색이 보이게 원래 색을 조금 더해 줌 ──
const LIT = `outgoingLight = outgoingLight * 0.62 + diffuseColor.rgb * (0.30 + 0.16 * normal.y);`;
const furFrag = 'varying float vLen;\nvarying float vH;\nvarying vec3 vRest;\nvarying vec3 vRestN;\nvec3 h33(vec3 p){ p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }\n';
function material(o, kind) {
  const m = new THREE.MeshLambertMaterial(o);
  m.onBeforeCompile = (s) => {
    if (kind === 'skin') {
      s.vertexShader = 'attribute float aLen;\nvarying float vLen;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvLen = aLen;');
      s.fragmentShader = 'varying float vLen;\n' + s.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= mix(1.0, 0.9, smoothstep(0.004, 0.03, vLen));');
    }
    if (kind === 'fur') {
      s.vertexShader = 'attribute float aLen;\nattribute float aH;\nvarying float vLen;\nvarying float vH;\nvarying vec3 vRest;\nvarying vec3 vRestN;\n' + s.vertexShader.replace('#include <begin_vertex>',
        'vH = aH; vLen = aLen; vRest = position; vRestN = normal; vec3 comb = vec3(0.0, -1.0, 0.0); comb -= normal * dot(comb, normal);\nvec3 transformed = position + normal * aLen * aH * 0.95 + comb * aLen * aH * aH * 0.55;');
      s.fragmentShader = furFrag + s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
        if (vLen < 0.004) discard;
        vec3 q = vRest * 78.0; vec3 rn = h33(floor(q) + 71.0); vec3 d = fract(q) - 0.5 - (rn - 0.5) * 0.35; vec3 nn = normalize(vRestN); d -= nn * dot(d, nn);
        float k = vH / (0.5 + 0.5 * rn.x); if (k > 1.0) discard;
        float rad = 0.72 * (1.0 - 0.8 * k), dist = length(d), aa = max(fwidth(dist), 0.02);
        float cov = 1.0 - smoothstep(rad - aa, rad + aa, dist); if (cov < 0.3) discard; diffuseColor.a = cov;
        diffuseColor.rgb = pow(clamp(diffuseColor.rgb, 0.0, 1.0), vec3(1.15)) * mix(0.88, 1.1, vH) * (0.95 + 0.1 * rn.y);`);
    }
    s.fragmentShader = s.fragmentShader.replace('#include <opaque_fragment>', LIT + (kind === 'solid' ? '' : ' { float e = 1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0); outgoingLight += diffuseColor.rgb * 0.22 * e * e * e; }') + '\n#include <opaque_fragment>' + (kind === 'fur' ? '\ngl_FragColor.a = diffuseColor.a;' : ''));
  };
  m.customProgramCacheKey = () => 'friend-' + kind;
  return m;
}
const mats = {};
const SOLID = () => (mats.solid ??= material({ vertexColors: true, side: THREE.DoubleSide }, 'solid'));
const SKIN = () => (mats.skin ??= material({ vertexColors: true }, 'skin'));
const FUR = () => (mats.fur ??= Object.assign(material({ vertexColors: true }, 'fur'), { alphaToCoverage: true }));
const col = (c) => (mats[c] ??= material({ color: c }, 'solid'));
const basic = (c) => (mats['b' + c] ??= new THREE.MeshBasicMaterial({ color: c }));

// ── 모델 읽기 (한 번만) ──
const cache = {};
export function loadFriend(kind) {
  return (cache[kind] ??= fetch(`friends3d/${kind}.bin`).then(r => { if (!r.ok) throw new Error('모델 없음'); return r.arrayBuffer(); }).then((ab) => {
    const hl = new DataView(ab).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, 4, hl))), o = 4 + hl;
    for (const p of head.parts) {
      const P = new Int16Array(ab, o + p.pos, p.n * 4), C = new Uint8Array(ab, o + p.col, p.n * 4), pos = new Float32Array(p.n * 3), c = new Float32Array(p.n * 3), len = new Float32Array(p.n);
      for (let i = 0; i < p.n; i++) { for (let k = 0; k < 3; k++) { pos[i * 3 + k] = P[i * 4 + k] / 32767 * 3; c[i * 3 + k] = lin(C[i * 4 + k] / 255); } len[i] = C[i * 4 + 3] / 255 * 0.1; }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(new Int8Array(ab, o + p.nor, p.n * 4), 4), 3, 0, true));
      g.setAttribute('color', new THREE.BufferAttribute(c, 3)); g.setAttribute('aLen', new THREE.BufferAttribute(len, 1)); g.setIndex(new THREE.BufferAttribute(new Uint16Array(ab, o + p.idx, p.m), 1)); p.geo = g;
    }
    return head;
  }).catch((e) => { delete cache[kind]; throw e; }));
}
const furGeo = (geo, n) => {
  geo.userData.fur ??= {}; if (geo.userData.fur[n]) return geo.userData.fur[n];
  const g = new THREE.InstancedBufferGeometry(); g.index = geo.index; for (const a of ['position', 'normal', 'color', 'aLen']) g.setAttribute(a, geo.getAttribute(a));
  g.setAttribute('aH', new THREE.InstancedBufferAttribute(Float32Array.from({ length: n }, (_, i) => (i + 1) / n), 1)); g.instanceCount = n;
  return (geo.userData.fur[n] = g);
};

// ── 얼굴과 소품에 쓰는 작은 도형 ──
const G = {}, geo = (k, f) => (G[k] ??= f());
const ball = () => geo('ball', () => new THREE.SphereGeometry(1, 20, 14));
const put = (parent, g, m, p, s, r) => { const o = new THREE.Mesh(g, m); o.position.set(...p); if (s) Array.isArray(s) ? o.scale.set(...s) : o.scale.setScalar(s); if (r) o.rotation.set(...r); parent.add(o); return o; };
const facing = (parent, p, n) => { const g = new THREE.Group(); g.position.set(...p); g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(...n).normalize()); parent.add(g); return g; };
function stroke(parent, key, pts, w, bend, p = [0, 0, 0]) {
  const at = ([x, y]) => new THREE.Vector3(x, y, -bend * x * x);
  put(parent, geo('s' + key, () => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map(at)), 20, w, 6)), col(INK), p);
  for (const q of [pts[0], pts[pts.length - 1]]) { const v = at(q); put(parent, ball(), col(INK), [v.x + p[0], v.y + p[1], v.z + p[2]], w); }
}
const LINES = { w: [[-1, 0.12], [-0.62, -0.26], [-0.2, -0.2], [0, 0.22], [0.2, -0.2], [0.62, -0.26], [1, 0.12]], smile: [[-1, 0.3], [-0.55, -0.16], [0, -0.32], [0.55, -0.16], [1, 0.3]] };
const dome = () => geo('dome', () => { const g = new THREE.SphereGeometry(1, 24, 16), q = g.getAttribute('position'); for (let i = 0; i < q.count; i++) if (q.getY(i) > 0) q.setY(i, q.getY(i) * 0.28); g.computeVertexNormals(); return g; });
function drawFace(parent, m, kind, face) {
  const [eyes, mouth] = FACE[face] || FACE.smile;
  for (const e of m.eyes) {
    const g = facing(parent, e.p, e.n), r = e.r;
    if (eyes === 'happy' || eyes === 'closed') {
      const up = eyes === 'happy' ? 1 : -0.7;
      stroke(g, kind + eyes, [-1, -0.6, 0, 0.6, 1].map(u => [u * r * 0.95, up * (1 - u * u) * r * 0.75]), r * 0.15, 1.6, [0, eyes === 'happy' ? -r * 0.2 : r * 0.1, r * 0.6]);
    } else {
      const s = eyes === 'wide' ? 1.2 : 1, lid = eyes === 'open' ? e.lid : 0, b = new THREE.Group(); b.scale.setScalar(s); b.position.z = (s - 1) * r * 2.4; g.add(b);
      put(b, ball(), basic('#0b0706'), [0, 0, 0], [r * 0.94, r * 1.08, r * 0.62]);
      for (const [x, y0, k] of [[-0.32, 0.36, 0.27], [0.3, -0.36, 0.12]]) { const y = Math.min(y0, lid > 0.05 ? 1 - 2 * lid - k * 0.75 : 9), z = 0.64 * Math.sqrt(Math.max(0.02, 1 - (x / 0.94) ** 2 - (y / 1.08) ** 2)); put(b, ball(), basic('#ffffff'), [x * r, y * r, z * r], [k * r, k * r * 1.1, 0.05 * r]); }
      if (lid > 0.05) put(b, geo('cap' + lid.toFixed(2), () => new THREE.SphereGeometry(1, 24, 12, 0, Math.PI * 2, 0, Math.acos(1 - 2 * lid))), col(e.col || m.skin), [0, 0, 0], [r * 1.05, r * 1.17, r * 0.76]);
    }
  }
  if (kind === 'churi') return;                      // 추리는 부리를 벌리고 다묾
  const S = { gomtang: 0.092, tomato: 0.078, kkultteok: 0.088 }[kind], n = new THREE.Vector3(...m.mouth.n).lerp(new THREE.Vector3(0, 0, 1), 0.55).normalize();
  const g = facing(parent, [m.mouth.p[0] + n.x * 0.018, m.mouth.p[1] + n.y * 0.018, m.mouth.p[2] + n.z * 0.018], [n.x, n.y, n.z]);
  if (mouth === 'o') put(g, ball(), col('#7d2620'), [0, 0, 0], [S * 0.42, S * 0.56, S * 0.3]);
  else if (mouth === 'big') { const w = S * 1.25, h = S * 1.4; put(g, dome(), col('#7d2620'), [0, S * 0.24, 0], [w, h, S * 0.42]); put(g, ball(), col('#ee8a7c'), [0, S * 0.24 - h * 0.62, S * 0.2], [w * 0.56, h * 0.3, S * 0.22]); }
  else { const k = kind === 'gomtang' ? 'w' : 'smile'; stroke(g, kind + k, LINES[k].map(([x, y]) => [x * S, y * S]), 0.0125, 1.4); }
}
function drawAcc(parent, m, kind, acc) {
  const { cy, r } = HEAD[kind], top = cy + r[1], P = Math.PI;
  const ring = (u, w, tall, c) => { const k = Math.sqrt(1 - u * u); put(parent, geo('ring' + w, () => new THREE.TorusGeometry(1, w, 10, 40)), col(c), [0, cy + u * r[1], 0], [r[0] * k + 0.035, r[2] * k + 0.035, tall], [P / 2, 0, 0]); };
  if (acc === 'towel') {
    ring(0.62, 0.11, 0.75, '#fffaf0'); const x = r[0] * 0.42, y = cy + r[1] * 0.66 + 0.02;
    for (const s of [-1, 1]) put(parent, ball(), col('#fffaf0'), [x + s * 0.085, y, r[2] * 0.78], [0.1, 0.055, 0.05], [0, 0.4, s * 0.5]);
    put(parent, ball(), col('#e2564b'), [x, y, r[2] * 0.86], 0.045);
  } else if (acc === 'beanie') {
    put(parent, geo('hat', () => new THREE.SphereGeometry(1, 32, 14, 0, P * 2, 0, Math.acos(0.5))), col('#e2564b'), [0, cy, 0], [r[0] * 1.09, r[1] * 1.17, r[2] * 1.09]);
    ring(0.6, 0.13, 0.8, '#b83b31'); put(parent, ball(), col('#fffaf0'), [0, top + 0.13, 0], 0.115);
  } else if (acc === 'glasses') {
    const e = m.eyes, sun = kind === 'gomtang', R = e[0].r * 1.62, z = Math.max(e[0].p[2], e[1].p[2]) + (sun ? 0.12 : 0.075), c = col(sun ? '#1d1a22' : '#d8433a');   // 곰탕은 원래 안경을 써서 선글라스로
    for (const q of e) { const g = new THREE.Group(); g.position.set(q.p[0], q.p[1], z); g.rotation.y = q.p[0] > 0 ? 0.22 : -0.22; parent.add(g); put(g, geo('rim', () => new THREE.TorusGeometry(1, 0.12, 8, 32)), c, [0, 0, 0], R); if (sun) put(g, ball(), basic('#15131a'), [0, 0, 0], [R, R, 0.02]); }
    put(parent, ball(), c, [0, e[0].p[1] + 0.02, z + 0.02], [Math.abs(e[0].p[0]) - R + 0.03, 0.017, 0.017]);
  } else if (acc === 'ribbon') {
    const g = new THREE.Group(); g.position.set(r[0] * 0.5, cy + r[1] * 0.86, r[2] * 0.42); g.rotation.set(-0.35, 0.25, -0.42); parent.add(g);
    for (const s of [-1, 1]) put(g, geo('cone', () => new THREE.ConeGeometry(1, 1.5, 20)), col('#ff6b9a'), [s * 0.12, 0, 0], [0.115, 0.13, 0.06], [0, 0, s * P / 2]);
    put(g, ball(), col('#e0457a'), [0, 0, 0.02], [0.05, 0.055, 0.055]);
  } else if (acc === 'chef') {
    const g = new THREE.Group(); g.position.set(0, top - (kind === 'gomtang' ? 0.17 : 0.06), 0.02); parent.add(g);
    put(g, geo('band', () => new THREE.CylinderGeometry(1, 0.94, 1, 28)), col('#ffffff'), [0, 0.05, 0], [0.27, 0.2, 0.25]);
    for (const [x, y, z, s] of [[-0.18, 0.2, 0.02, 0.15], [0.18, 0.2, 0.02, 0.15], [0, 0.22, 0.1, 0.16], [0, 0.24, -0.08, 0.18]]) put(g, ball(), col('#ffffff'), [x, y, z], s);
  }
}

// ── 한 명 만들기: group을 장면에 넣고 매 프레임 move()를 부름 ──
export function makeFriend(m, kind, face, acc, shells = 8) {
  const group = new THREE.Group(), bone = {}, extra = new THREE.Group(), furs = [];
  const pivot = { body: [0, 0, 0], armL: m.armL, armR: m.armR, head: m.neck };
  for (const b of ['body', 'armL', 'armR', 'head']) { bone[b] = new THREE.Group(); bone[b].position.set(...pivot[b]); group.add(bone[b]); }
  const inHead = new THREE.Group(); inHead.position.set(...m.neck).negate(); bone.head.add(inHead); inHead.add(extra);
  if (m.jaw) { bone.jaw = new THREE.Group(); bone.jaw.position.set(...m.jaw); inHead.add(bone.jaw); bone.mouth = new THREE.Group(); inHead.add(bone.mouth); }
  for (const p of m.parts) {
    const o = p.bone === 'jaw' ? m.jaw : p.bone === 'mouth' ? [0, 0, 0] : pivot[p.bone], hold = new THREE.Group(); hold.position.set(...o).negate(); bone[p.bone].add(hold);
    hold.add(new THREE.Mesh(p.geo, p.fur ? SKIN() : SOLID()));
    if (p.fur) { const f = new THREE.Mesh(furGeo(p.geo, Math.min(MAXS, shells)), FUR()); f.frustumCulled = false; hold.add(f); furs.push(f); }
  }
  let out = 0.25, L = 0.25, R = 0.25, step = 0;
  const self = {
    group, kind,
    look(f, a) { extra.clear(); drawFace(extra, m, kind, f); drawAcc(extra, m, kind, a); out = (FACE[f] || FACE.smile)[2]; if (bone.jaw) { const k = { smile: 0.55, big: 1, o: 0.45 }[(FACE[f] || FACE.smile)[1]]; bone.jaw.rotation.x = -0.56 * (1 - k); } },
    fur(on) { furs.forEach(f => { f.visible = on; }); },
    move(T, dt, walking, ph = 0) {
      step += ((walking ? 1 : 0) - step) * Math.min(1, dt * 10); const w = Math.sin(T * 9 + ph), k = Math.min(1, dt * 8), want = out * (1 - step) + 0.2 * step + Math.sin(T * 2 + ph) * 0.05;
      R += (want - R) * k; L += ((kind === 'kkultteok' ? Math.min(0.14, want) : want) - L) * k;   // 꿀떡 왼손은 숟가락을 들고 있음
      bone.armL.rotation.set(-w * 0.55 * step * (kind === 'kkultteok' ? 0.3 : 1), 0, L); bone.armR.rotation.set(w * 0.55 * step, 0, -R);
      bone.head.rotation.set(Math.sin(T * 2 + ph + 0.6) * 0.02, Math.sin(T * 0.6 + ph) * 0.09 * (1 - step), Math.sin(T * 1.1 + ph) * 0.03 + w * 0.04 * step);
      group.rotation.z = w * 0.06 * step; const s = 1 + Math.sin(T * 2 + ph) * 0.012 * (1 - step); group.scale.set(1 / Math.sqrt(s), s, 1 / Math.sqrt(s)).multiplyScalar(self.size); group.position.y = Math.abs(w) * 0.12 * step;
    },
    size: 1,
  };
  self.look(face, acc); return self;
}

// ── 꾸미기 미리보기: 손가락으로 돌려 봄. 화면에서 사라지면 스스로 멈춤 ──
let PV = null;
export async function mountPreview(box, kind, face, acc) {
  const id = (mountPreview.id = (mountPreview.id || 0) + 1), m = await loadFriend(kind); if (id !== mountPreview.id || !box.isConnected) return;
  if (!PV) {
    const cv = document.createElement('canvas'); cv.setAttribute('aria-label', '내 캐릭터 3D, 옆으로 밀면 돌아가요'); cv.style.cssText = 'width:100%;height:100%;display:block;touch-action:pan-y;cursor:grab';
    const r = new THREE.WebGLRenderer({ canvas: cv, antialias: true, alpha: true }); r.setPixelRatio(Math.min(2, devicePixelRatio || 1));
    const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(20, 1, 0.1, 40); scene.add(new THREE.HemisphereLight('#ffffff', '#c9b39a', 2.1)); const d = new THREE.DirectionalLight('#fff2df', 2.0); d.position.set(-3, 5, 6); scene.add(d);
    PV = { cv, r, scene, cam, yaw: 0, spin: 0, drag: null, raf: 0, f: null, last: 0 };
    cv.addEventListener('pointerdown', (e) => { PV.drag = e.clientX; cv.setPointerCapture(e.pointerId); }); cv.addEventListener('pointermove', (e) => { if (PV.drag === null) return; const dx = e.clientX - PV.drag; PV.drag = e.clientX; PV.yaw += dx * 0.014; PV.spin = dx * 0.5; });
    for (const n of ['pointerup', 'pointercancel']) cv.addEventListener(n, () => { PV.drag = null; });
  }
  if (!PV.f || PV.f.kind !== kind) { if (PV.f) PV.scene.remove(PV.f.group); PV.f = makeFriend(m, kind, face, acc, 12); PV.scene.add(PV.f.group); PV.yaw = -0.35; } else PV.f.look(face, acc);
  box.replaceChildren(PV.cv);
  const tick = (now) => {
    if (!PV.cv.isConnected) { PV.raf = 0; return; }
    PV.raf = requestAnimationFrame(tick); const w = PV.cv.clientWidth, h = PV.cv.clientHeight; if (!w || !h) return;
    const dt = Math.min(0.05, (now - PV.last) / 1000); PV.last = now; if (PV.w !== w || PV.h !== h) { PV.w = w; PV.h = h; PV.r.setSize(w, h, false); PV.cam.aspect = w / h; PV.cam.updateProjectionMatrix(); }
    const H = { churi: 2.05, gomtang: 2.45, tomato: 2.38, kkultteok: 2.05 }[PV.f.kind]; PV.cam.position.set(0, H * 0.56, H * 3.25); PV.cam.lookAt(0, H * 0.48, 0);
    if (PV.drag === null) { PV.yaw += PV.spin * dt; PV.spin *= 1 - Math.min(1, dt * 3); }
    PV.f.move(now / 1000, dt, false); PV.f.group.rotation.y = PV.yaw; PV.r.render(PV.scene, PV.cam);
  };
  if (!PV.raf) PV.raf = requestAnimationFrame(tick);
}
