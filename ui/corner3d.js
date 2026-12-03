// 3D view of one track section: the track surface, both racing lines, and a "curtain"
// above each line whose height is brake (or throttle, or speed). Loaded only when used.
// World axes are the game's: X and Z flat, Y up. Without a y column the section is flat.

const V = '0.170.0';
let THREE, OrbitControls, renderer, controls, raf = 0;

const COL = { lap: '#338ced', ref: '#e76624', track: '#2a2a2a', edge: '#8a8a8a' };
const STEP = 2;          // metres between samples
const WIDTH = 14;        // track width in metres (an estimate: the data has only the car position)
const H0 = 14;           // smallest curtain height in metres at 100 %

export async function cornerScene(canvas, { lap, ref, a, b, at, marks }) {
  if (!THREE) {
    THREE = await import(`https://esm.sh/three@${V}`);
    ({ OrbitControls } = await import(`https://esm.sh/three@${V}/examples/jsm/controls/OrbitControls.js`));
  }
  // One renderer for the page: browsers allow only a few WebGL contexts.
  if (!renderer) {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setPixelRatio(devicePixelRatio);
  }
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#121212');
  scene.add(new THREE.HemisphereLight('#ffffff', '#202020', 2.2));
  const sun = new THREE.DirectionalLight('#ffffff', 1.2); sun.position.set(50, 120, 30); scene.add(sun);

  // Positions relative to the section centre, so the numbers stay small.
  const mid = (a + b) / 2, c = [at(lap, 'x', mid), lap.y ? at(lap, 'y', mid) : 0, at(lap, 'z', mid)];
  const P = (L, d, up = 0) => new THREE.Vector3(at(L, 'x', d) - c[0], (L.y ? at(L, 'y', d) - c[1] : 0) + up, at(L, 'z', d) - c[2]);
  const ds = [];
  for (let d = a; d <= b; d += STEP) ds.push(d);
  // Labels grow with the section length, so they stay readable from the start camera.
  const LABEL = Math.max(3.2, (b - a) * 0.014), H = Math.max(H0, (b - a) * 0.06);

  // Track surface: a strip around the middle of the two racing lines.
  const centre = ds.map(d => P(lap, d).add(P(ref, d)).multiplyScalar(0.5));
  const side = i => {
    const p = centre[Math.max(i - 1, 0)], q = centre[Math.min(i + 1, centre.length - 1)];
    return new THREE.Vector3(-(q.z - p.z), 0, q.x - p.x).normalize().multiplyScalar(WIDTH / 2);
  };
  const left = centre.map((p, i) => p.clone().add(side(i))), right = centre.map((p, i) => p.clone().sub(side(i)));
  scene.add(strip(left.map(p => p.clone().setY(p.y - 0.05)), right.map(p => p.clone().setY(p.y - 0.05)), COL.track, 1));
  for (const e of [left, right]) scene.add(line(e, COL.edge));

  // Racing lines as thin tubes.
  for (const [L, col] of [[ref, COL.ref], [lap, COL.lap]]) {
    const curve = new THREE.CatmullRomCurve3(ds.map(d => P(L, d, 0.15)));
    scene.add(new THREE.Mesh(new THREE.TubeGeometry(curve, ds.length * 2, 0.22, 6), new THREE.MeshBasicMaterial({ color: col })));
  }

  // Curtains: rebuilt when the channel changes.
  const vmax = Math.max(...ds.map(d => Math.max(at(lap, 'speed', d), at(ref, 'speed', d))));
  const vmin = Math.min(...ds.map(d => Math.min(at(lap, 'speed', d), at(ref, 'speed', d))));
  const curtains = new THREE.Group(); scene.add(curtains);
  function setChannel(key) {
    curtains.children.forEach(o => o.geometry.dispose());
    curtains.clear();
    const f = key === 'speed' ? (L, d) => (at(L, 'speed', d) - vmin) / Math.max(vmax - vmin, 1) : (L, d) => at(L, key, d);
    for (const [L, col, alpha] of [[ref, COL.ref, 0.16], [lap, COL.lap, 0.32]]) {
      const base = ds.map(d => P(L, d, 0.2)), top = ds.map((d, i) => base[i].clone().setY(base[i].y + Math.max(f(L, d), 0) * H));
      curtains.add(strip(base, top, col, alpha), line(top, col));
    }
  }
  setChannel('brake');

  // Brake points and apexes from the zone tables.
  for (const m of marks) {
    const p = P(m.L, m.d);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, m.h, 6), new THREE.MeshBasicMaterial({ color: m.col }));
    pole.position.copy(p).setY(p.y + m.h / 2); scene.add(pole);
    const s = label(m.text, m.col); s.position.copy(p).setY(p.y + m.h + LABEL * 0.7); scene.add(s);
  }

  // The two cars.
  const cars = [COL.lap, COL.ref].map(col => {
    const g = new THREE.Mesh(new THREE.SphereGeometry(1.3, 20, 14), new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 0.5 }));
    scene.add(g); return g;
  });

  // Ground grid under the lowest point.
  const box = new THREE.Box3().setFromPoints([...left, ...right]);
  const size = box.getSize(new THREE.Vector3()), R = Math.max(size.x, size.z, 60);
  const grid = new THREE.GridHelper(R * 3, 30, '#2c2c2c', '#1d1d1d'); grid.position.y = box.min.y - 0.3; scene.add(grid);

  // Camera behind the section entry, looking along the track, above it.
  const camera = new THREE.PerspectiveCamera(42, 1, 0.5, R * 20);
  const target = box.getCenter(new THREE.Vector3());
  const entry = centre[Math.min(30, centre.length - 1)].clone().sub(centre[0]).setY(0).normalize();
  camera.position.copy(target).addScaledVector(entry, -R * 0.8).setY(target.y + R * 0.6);
  controls?.dispose();
  controls = new OrbitControls(camera, canvas);
  controls.target.copy(target); controls.enableDamping = true; controls.maxPolarAngle = Math.PI * 0.49;

  const resize = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(resize); ro.observe(canvas); resize();
  cancelAnimationFrame(raf);
  const loop = () => { controls.update(); renderer.render(scene, camera); raf = requestAnimationFrame(loop); };
  loop();

  return {
    setChannel,
    // dLap and dRef: where each car is, in lap distance.
    setCars(dLap, dRef) { cars[0].position.copy(P(lap, dLap, 1.3)); cars[1].position.copy(P(ref, dRef, 1.3)); },
    dispose() {
      cancelAnimationFrame(raf); ro.disconnect();
      scene.traverse(o => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); });
    },
  };

  // ---- helpers ----
  function strip(lo, hi, col, alpha) {
    const pos = [], idx = [];
    lo.forEach((p, i) => { pos.push(p.x, p.y, p.z, hi[i].x, hi[i].y, hi[i].z); });
    for (let i = 0; i < lo.length - 1; i++) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
    const mat = alpha < 1
      ? new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: alpha, side: THREE.DoubleSide, depthWrite: false })
      : new THREE.MeshStandardMaterial({ color: col, side: THREE.DoubleSide, roughness: 0.95 });
    return new THREE.Mesh(g, mat);
  }
  function line(pts, col) {
    return new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: col }));
  }
  function label(text, col) {
    const cv = document.createElement('canvas'), g = cv.getContext('2d'), font = '600 30px Inter, system-ui, sans-serif';
    g.font = font; const w = g.measureText(text).width + 28;
    cv.width = w; cv.height = 48;
    g.font = font; g.fillStyle = 'rgba(11,11,11,0.85)'; g.beginPath(); g.roundRect(0, 0, w, 48, 10); g.fill();
    g.fillStyle = col; g.fillRect(0, 0, 6, 48);
    g.fillStyle = '#efefef'; g.textBaseline = 'middle'; g.fillText(text, 16, 25);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
    s.scale.set(w / 48 * LABEL, LABEL, 1); s.renderOrder = 10;
    return s;
  }
}
