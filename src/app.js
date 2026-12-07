// Starship Station viewer. Station frame is local-vertical/local-horizontal:
// +x = direction of flight, +y = zenith (away from Earth), +z = orbit normal side.
// Units are metres. Earth sits 400 km below the station; everything inertial
// (Earth's surface, the Sun, the stars) turns once per orbit around the z axis.
(() => {
  'use strict';
  const S = STATION;
  const H = S.hull;
  const MU = 3.986004418e14;          // Earth GM, m^3/s^2
  const RE = 6.371e6;                 // mean Earth radius, m
  const ALT = S.orbit.altitude_km * 1000;
  const A = RE + ALT;
  const PERIOD = 2 * Math.PI * Math.sqrt(A ** 3 / MU);
  const SPEED = Math.sqrt(MU / A);
  const OMEGA = 2 * Math.PI / PERIOD;
  const BETA = THREE.MathUtils.degToRad(S.orbit.beta_angle_deg);

  // ---------- derived station numbers ----------
  const tunnelR = 0.75;
  const domeEndY = H.dome_depth_m * Math.sqrt(1 - (tunnelR / H.outer_radius_m) ** 2);
  const halfBarrel = H.barrel_length_m / 2;
  const totalLength = H.barrel_length_m + 2 * H.dome_depth_m + 2 * H.docking_port_length_m;
  const ri = H.inner_radius_m;
  const innerDome = H.dome_depth_m * (ri / H.outer_radius_m);
  const volume = Math.PI * ri * ri * H.barrel_length_m + 2 * (2 / 3) * Math.PI * ri * ri * innerDome;
  const dryMass = S.mass_budget_t.reduce((s, [, t]) => s + t, 0);

  // ---------- renderer, scene, camera ----------
  const canvas = document.getElementById('scene');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  const MAX_PR = Math.min(window.devicePixelRatio || 1, 1.5);
  let pixelRatio = MAX_PR;
  renderer.setPixelRatio(pixelRatio);
  renderer.autoClear = false;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false; // re-rendered only when the Sun has moved
  renderer.localClippingEnabled = true;
  const maxAniso = renderer.capabilities.getMaxAnisotropy();

  // Two passes instead of a logarithmic depth buffer: the far scene (Earth, sky)
  // with its own depth range, then the station on a cleared depth buffer.
  // The station is always in front of the Earth, so this is exact and keeps
  // early depth testing on.
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 6000);
  const bg = new THREE.Scene();
  const bgCamera = new THREE.PerspectiveCamera(45, 1, 1e4, 4e8);

  // ---------- procedural textures ----------
  function canvasTexture(w, h, draw, ru, rv) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(ru, rv);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = maxAniso;
    return t;
  }
  function seeded(seed) { return () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646; }

  // Solar strip: 120 degrees of circumference at r = 3.8 m is ~8 m wide, 13 m long.
  const solarTex = canvasTexture(256, 256, (g, w, h) => {
    g.fillStyle = '#8e969f'; g.fillRect(0, 0, w, h);
    const n = 4, gap = 3, cw = (w - gap) / n;
    const rnd = seeded(7);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const x = gap + i * cw, y = gap + j * cw, s = cw - gap;
      const grd = g.createLinearGradient(x, y, x + s, y + s);
      const k = 0.9 + rnd() * 0.2;
      grd.addColorStop(0, `rgb(${18 * k | 0},${34 * k | 0},${78 * k | 0})`);
      grd.addColorStop(1, `rgb(${10 * k | 0},${20 * k | 0},${52 * k | 0})`);
      g.fillStyle = grd; g.fillRect(x, y, s, s);
      g.strokeStyle = 'rgba(170,180,195,0.35)'; g.lineWidth = 1;
      for (let b = 1; b < 4; b++) { g.beginPath(); g.moveTo(x + s * b / 4, y); g.lineTo(x + s * b / 4, y + s); g.stroke(); }
    }
  }, 8, 13);
  const radiatorTex = canvasTexture(256, 256, (g, w, h) => {
    g.fillStyle = '#eef0f2'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#c4cad1'; g.lineWidth = 3;
    for (let x = 16; x < w; x += 32) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
    g.strokeStyle = '#aab2bb'; g.lineWidth = 4; g.strokeRect(0, 0, w, h);
  }, 4, 6);
  const mmodTex = canvasTexture(512, 512, (g, w, h) => {
    g.fillStyle = '#e6e1d6'; g.fillRect(0, 0, w, h);
    const rnd = seeded(11);
    for (let i = 0; i < 9000; i++) {
      const v = 200 + rnd() * 40 | 0;
      g.fillStyle = `rgba(${v},${v - 6},${v - 18},0.35)`;
      g.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
    }
    g.strokeStyle = 'rgba(150,140,120,0.55)'; g.lineWidth = 1.5; g.setLineDash([6, 5]);
    for (let p = 0; p <= w; p += 128) {
      g.beginPath(); g.moveTo(p, 0); g.lineTo(p, h); g.stroke();
      g.beginPath(); g.moveTo(0, p); g.lineTo(w, p); g.stroke();
    }
    g.setLineDash([]); g.strokeStyle = 'rgba(120,110,95,0.6)'; g.lineWidth = 3; g.strokeRect(1, 1, w - 2, h - 2);
  }, 1, 5);   // 5 tiles over 13 m keeps the tile seams off the windows at -3, 0, 3
  const domeTex = mmodTex.clone(); domeTex.repeat.set(6, 1); domeTex.needsUpdate = true;

  // ---------- materials ----------
  const clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0); // keeps z <= 0
  const stationMats = [];
  function mat(params) {
    const m = new THREE.MeshStandardMaterial(params);
    m.clipShadows = true;
    stationMats.push(m);
    return m;
  }
  const M = {
    solar: mat({ map: solarTex, roughness: 0.22, metalness: 0.35 }),
    radiator: mat({ map: radiatorTex, roughness: 0.45, metalness: 0.0 }),
    mmod: mat({ map: mmodTex, roughness: 0.92, metalness: 0.0 }),
    dome: mat({ map: domeTex, roughness: 0.92, metalness: 0.0 }),
    metal: mat({ color: 0x9ea4ab, roughness: 0.32, metalness: 0.85 }),
    darkMetal: mat({ color: 0x3c4148, roughness: 0.5, metalness: 0.7 }),
    seam: mat({ color: 0xb9bec4, roughness: 0.4, metalness: 0.75 }),
    glass: mat({ color: 0xbfd3e6, roughness: 0.03, metalness: 0.0, transparent: true, opacity: 0.14, depthWrite: false }),
    well: mat({ color: 0x8d949c, roughness: 0.45, metalness: 0.6, side: THREE.DoubleSide }),
    interior: mat({ color: 0xd5d9de, roughness: 0.8, metalness: 0.05, side: THREE.BackSide }),
    frame: mat({ color: 0xaab1ba, roughness: 0.38, metalness: 0.7 }),
    hatch: mat({ color: 0x7d858f, roughness: 0.5, metalness: 0.6, side: THREE.DoubleSide }),
  };

  function addMesh(geo, material, parent) {
    const m = new THREE.Mesh(geo, material);
    m.castShadow = true; m.receiveShadow = true;
    parent.add(m);
    return m;
  }
  const ro = H.outer_radius_m;
  const L = H.barrel_length_m;
  const P = Math.PI;

  // ---------- window openings (shared by every module) ----------
  // Placed between ring frames, at theta = 0 (+z) and theta = pi (-z). The hull
  // strip and the inner wall get an alpha mask with holes there, so the view
  // (and sunlight, via the shadow map) passes through the glass into the cabin.
  const WIN_R = 0.3, WIN_X = [-3, 0, 3];
  function holeMask(w, h, widthM, centersU) {
    const t = canvasTexture(w, h, (g) => {
      g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#000';
      for (const u of centersU) for (const x of WIN_X) {
        const v = 0.5 - x / L;                       // v runs from x = +L/2 (0) to -L/2 (1)
        g.beginPath();
        g.ellipse(u * w, (1 - v) * h, (WIN_R / widthM) * w, (WIN_R / L) * h, 0, 0, 2 * P);
        g.fill();
      }
    }, 1, 1);
    t.colorSpace = THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    return t;
  }
  M.mmod.alphaMap = holeMask(512, 2048, ro * P / 3, [0.5]);
  M.mmod.alphaTest = 0.5;
  M.interiorWall = mat({ color: 0xd5d9de, roughness: 0.8, metalness: 0.05, side: THREE.BackSide,
    alphaMap: holeMask(4096, 1024, 2 * P * ri, [0, 0.5, 1]), alphaTest: 0.5 });

  // ---------- merge many parts into one mesh per material ----------
  function mergeByMaterial(group, castShadow = true) {
    group.updateMatrixWorld(true);
    const buckets = new Map();
    group.traverse(o => {
      if (!o.isMesh) return;
      const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      g.applyMatrix4(o.matrixWorld);
      if (!buckets.has(o.material)) buckets.set(o.material, []);
      buckets.get(o.material).push(g);
      o.geometry.dispose();
    });
    group.clear();
    for (const [material, geos] of buckets) {
      const merged = new THREE.BufferGeometry();
      for (const name of ['position', 'normal', 'uv']) {
        const size = geos[0].attributes[name].itemSize;
        const arr = new Float32Array(geos.reduce((n, g) => n + g.attributes[name].array.length, 0));
        let off = 0;
        for (const g of geos) { arr.set(g.attributes[name].array, off); off += g.attributes[name].array.length; }
        merged.setAttribute(name, new THREE.BufferAttribute(arr, size));
      }
      geos.forEach(g => g.dispose());
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, material);
      mesh.castShadow = castShadow && !material.transparent; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      group.add(mesh);
    }
  }

  // ---------- one module at a given level of detail (seg = segments around the hull) ----------
  function buildModule(seg) {
    const station = new THREE.Group();
    const add = (geo, material, parent = station) => addMesh(geo, material, parent);
    const s2 = Math.max(16, Math.round(seg * 2 / 3)), s3 = Math.max(16, Math.round(seg / 2));
    function strip(t0, tl, material) {
      // CylinderGeometry: x = r sin(theta), z = r cos(theta). After rotateZ(pi/2): y = r sin(theta), axis along x.
      return add(new THREE.CylinderGeometry(ro, ro, L, seg, 1, true, t0, tl).rotateZ(Math.PI / 2), material);
    }
    const P = Math.PI;
    strip(P / 6, 2 * P / 3, M.solar);          // zenith 120 deg
    strip(7 * P / 6, 2 * P / 3, M.radiator);   // nadir 120 deg
    strip(-P / 6, P / 3, M.mmod);              // +z side
    strip(5 * P / 6, P / 3, M.mmod);           // -z side

    // longeron seams between strips and circumferential bands
    for (const th of [P / 6, 5 * P / 6, 7 * P / 6, 11 * P / 6]) {
      const seam = add(new THREE.BoxGeometry(L, 0.035, 0.09), M.seam);
      seam.position.set(0, (ro - 0.005) * Math.sin(th), (ro - 0.005) * Math.cos(th));
      seam.rotation.x = P / 2 - th;
    }
    for (const x of [-halfBarrel, -4.5, -1.5, 1.5, 4.5, halfBarrel]) {   // clear of the windows at -3, 0, 3
      const band = add(new THREE.TorusGeometry(ro - 0.01, 0.028, 8, Math.round(seg * 4 / 3)).rotateY(P / 2), M.seam);
      band.position.x = x;
    }

    // ---------- end domes ----------
    function domeProfile(r, depth, rEnd, steps = 32) {
      const pts = [];
      const yEnd = depth * Math.sqrt(1 - (rEnd / r) ** 2);
      for (let i = 0; i <= steps; i++) {
        const y = yEnd * (1 - Math.cos((i / steps) * P / 2)) ** 0.85;
        pts.push(new THREE.Vector2(r * Math.sqrt(Math.max(0, 1 - (y / depth) ** 2)), y));
      }
      return pts;
    }
    for (const sgn of [1, -1]) {
      const outer = new THREE.LatheGeometry(domeProfile(ro, H.dome_depth_m, tunnelR, Math.round(seg / 3)), seg).rotateZ(-sgn * P / 2);
      add(outer, M.dome).position.x = sgn * halfBarrel;
      const inner = new THREE.LatheGeometry(domeProfile(ri, innerDome, tunnelR - 0.05, Math.round(seg / 3)), seg).rotateZ(-sgn * P / 2);
      add(inner, M.interior).position.x = sgn * halfBarrel;
    }

    // ---------- docking ports (IDSS-style), both ends ----------
    const portStart = halfBarrel + domeEndY - 0.08;
    const portEnd = halfBarrel + H.dome_depth_m + H.docking_port_length_m;
    for (const sgn of [1, -1]) {
      const g = new THREE.Group();
      station.add(g);
      const tunnelLen = (portEnd - 0.45) - portStart;
      add(new THREE.CylinderGeometry(tunnelR, tunnelR, tunnelLen, s2, 1, true).rotateZ(P / 2), M.metal, g)
        .position.x = portStart + tunnelLen / 2;
      add(new THREE.CylinderGeometry(0.95, 0.95, 0.15, s2).rotateZ(P / 2), M.darkMetal, g)
        .position.x = portEnd - 0.375;
      add(new THREE.TorusGeometry(0.82, 0.05, 12, s2).rotateY(P / 2), M.metal, g).position.x = portEnd - 0.29;
      for (let k = 0; k < 3; k++) {
        const a = k * 2 * P / 3 + P / 2;
        const petal = add(new THREE.BoxGeometry(0.3, 0.32, 0.06), M.metal, g);
        petal.position.set(portEnd - 0.15, 0.78 * Math.sin(a), 0.78 * Math.cos(a));
        petal.rotation.x = -a;
        petal.rotateZ(0.25);
      }
      add(new THREE.CircleGeometry(tunnelR - 0.02, s3).rotateY(P / 2), M.hatch, g).position.x = portStart + 0.25;
      g.scale.x = sgn;
    }

    // ---------- RCS thruster quads (recessed so nothing passes r = 3.8 m) ----------
    for (const x of [-halfBarrel + 0.7, halfBarrel - 0.7]) {
      for (const a of [P / 4, 3 * P / 4, 5 * P / 4, 7 * P / 4]) {
        const q = new THREE.Group();
        q.position.set(x, 3.66 * Math.sin(a), 3.66 * Math.cos(a));
        q.rotation.x = P / 2 - a;        // local +y now points radially outward
        station.add(q);
        add(new THREE.BoxGeometry(0.34, 0.26, 0.34), M.darkMetal, q);
        const dirs = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
        for (const [dx, , dz] of dirs) {
          const n = add(new THREE.ConeGeometry(0.055, 0.12, seg >= 96 ? 16 : 8, 1, true), M.metal, q);
          n.position.set(dx * 0.21, 0.04, dz * 0.21);
          // cone apex is +y; turn it so the open bell faces outward along the firing axis
          if (dx) n.rotation.z = dx * P / 2; else n.rotation.x = -dz * P / 2;
        }
      }
    }

    for (const sgn of [1, -1]) {
      for (const x of WIN_X) {
        const w = new THREE.Group();
        w.position.set(x, 0, sgn * ro);
        if (sgn < 0) w.rotation.y = P;
        station.add(w);
        add(new THREE.CircleGeometry(WIN_R, s3), M.glass, w).position.z = -0.12;      // pane sits in the wall
        add(new THREE.RingGeometry(WIN_R, WIN_R + 0.07, s3), M.metal, w).position.z = 0.006;
        add(new THREE.CylinderGeometry(WIN_R, WIN_R, ro - ri, s3, 1, true).rotateX(P / 2), M.well, w)
          .position.z = -(ro - ri) / 2;                                                // window well
      }
    }

    // ---------- empty interior: bare pressure vessel wall, ring frames, stringers ----------
    add(new THREE.CylinderGeometry(ri, ri, L, seg, 1, true).rotateZ(P / 2), M.interiorWall);
    const nFrames = Math.round(L / H.frame_pitch_m);
    for (let i = 0; i <= nFrames; i++) {
      add(new THREE.TorusGeometry(ri - 0.06, 0.06, seg >= 96 ? 8 : 6, seg).rotateY(P / 2), M.frame).position.x = -halfBarrel + i * H.frame_pitch_m;
    }
    for (let k = 0; k < 24; k++) {
      const a = (k + 0.5) * 2 * P / 24;           // half a step off, so none crosses a window
      const s = add(new THREE.BoxGeometry(L, 0.08, 0.04), M.frame);
      s.position.set(0, (ri - 0.04) * Math.sin(a), (ri - 0.04) * Math.cos(a));
      s.rotation.x = P / 2 - a;
    }

    mergeByMaterial(station);
    return station;
  }

  // ---------- astronauts ----------
  // Built at real size (1.75 m standing), origin at the pelvis, facing +z.
  // 'float' is the neutral body posture of microgravity, 'stand' is upright.
  const C = {
    skin: mat({ color: 0xc89474, roughness: 0.6, metalness: 0 }),
    shirt: mat({ color: 0x24406e, roughness: 0.85, metalness: 0 }),
    pants: mat({ color: 0x4a4f45, roughness: 0.9, metalness: 0 }),
    shoes: mat({ color: 0x1c1d20, roughness: 0.7, metalness: 0 }),
    hair: mat({ color: 0x2b1d14, roughness: 0.75, metalness: 0 }),
    patch: mat({ color: 0xd8dde4, roughness: 0.6, metalness: 0.1 }),
  };
  function makeHuman(pose) {
    const stand = pose === 'stand';
    const parts = new THREE.Group();
    const put = (geo, m, x, y, z) => { const o = addMesh(geo, m, parts); o.position.set(x, y, z); return o; };
    const up = new THREE.Vector3(0, 1, 0);
    function limb(a, b, r, m) {          // capsule from point a to point b
      const d = new THREE.Vector3().subVectors(b, a);
      const o = addMesh(new THREE.CapsuleGeometry(r, Math.max(0.01, d.length() - 2 * r * 0.4), 6, 14), m, parts);
      o.position.addVectors(a, b).multiplyScalar(0.5);
      o.quaternion.setFromUnitVectors(up, d.normalize());
      return o;
    }
    const V = (x, y, z) => new THREE.Vector3(x, y, z);
    put(new THREE.CapsuleGeometry(0.15, 0.1, 6, 16), C.pants, 0, 0, 0).scale.set(1.2, 1, 0.8);
    put(new THREE.CapsuleGeometry(0.17, 0.3, 6, 18), C.shirt, 0, 0.3, 0).scale.set(1.18, 1, 0.72);
    put(new THREE.BoxGeometry(0.09, 0.06, 0.01), C.patch, 0.09, 0.42, 0.125);   // name tag
    put(new THREE.CylinderGeometry(0.05, 0.058, 0.12, 14), C.skin, 0, 0.6, 0.01);
    put(new THREE.SphereGeometry(0.105, 24, 18), C.skin, 0, 0.76, 0.02).scale.set(0.88, 1.12, 1.0);
    put(new THREE.SphereGeometry(0.11, 24, 12, 0, P * 2, 0, P * 0.55), C.hair, 0, 0.775, 0.005).scale.set(0.9, 1.12, 1.03);
    put(new THREE.SphereGeometry(0.03, 10, 8), C.skin, 0, 0.75, 0.115).scale.set(0.6, 1, 0.7);  // nose
    for (const sx of [-1, 1]) {
      put(new THREE.SphereGeometry(0.012, 8, 6), C.shoes, sx * 0.035, 0.785, 0.098);         // eyes
      put(new THREE.SphereGeometry(0.022, 10, 8), C.skin, sx * 0.095, 0.765, 0.0).scale.set(0.5, 1, 0.8); // ears
      const sh = V(sx * 0.2, 0.47, 0);
      const el = stand ? V(sx * 0.24, 0.2, 0.02) : V(sx * 0.37, 0.24, 0.12);
      const wr = stand ? V(sx * 0.26, -0.06, 0.06) : V(sx * 0.31, 0.36, 0.36);
      limb(sh, el, 0.052, C.shirt);
      limb(el, wr, 0.042, C.shirt);
      put(new THREE.SphereGeometry(0.05, 14, 10), C.shirt, sh.x, sh.y, sh.z);
      const hand = stand ? put(new THREE.SphereGeometry(0.045, 14, 10), C.skin, sx * 0.265, -0.13, 0.07)
                         : put(new THREE.SphereGeometry(0.045, 14, 10), C.skin, sx * 0.3, 0.38, 0.42);
      hand.scale.set(0.6, 1.0, 1.3);
      if (stand) hand.scale.set(0.6, 1.3, 1.0);
      const hip = V(sx * 0.095, -0.06, 0);
      const knee = stand ? V(sx * 0.1, -0.5, 0.03) : V(sx * 0.12, -0.33, 0.27);
      const ank = stand ? V(sx * 0.1, -0.92, 0) : V(sx * 0.11, -0.7, 0.1);
      limb(hip, knee, 0.075, C.pants);
      limb(knee, ank, 0.058, C.pants);
      const shoe = stand ? put(new THREE.CapsuleGeometry(0.048, 0.14, 4, 10), C.shoes, sx * 0.1, -0.975, 0.07)
                         : put(new THREE.CapsuleGeometry(0.048, 0.14, 4, 10), C.shoes, sx * 0.11, -0.76, 0.16);
      shoe.rotation.x = stand ? P / 2 : P / 2 - 0.35;
      shoe.scale.set(1.1, 1, 0.8);
    }
    mergeByMaterial(parts, false);      // moves every frame, so it stays out of the cached shadow map
    const g = new THREE.Group();
    g.add(parts);
    if (stand) g.scale.setScalar(0.91); // upright figure is 1.92 m as modelled, 1.75 m scaled
    return g;
  }

  // cabin light for the single module (kept in the scene in every design so
  // switching never recompiles the shaders; off in the ring)
  const interiorLight = new THREE.PointLight(0xfff3e0, 12, 16, 1.2);
  interiorLight.position.set(0, 0.5, -0.8);
  scene.add(interiorLight);
  const stationRoot = new THREE.Group();
  scene.add(stationRoot);

  // ---------- design 1: the single module ----------
  const crew = makeHuman('float');
  crew.position.set(0.3, 0, -1.0);
  const moduleDesign = new THREE.Group();
  moduleDesign.add(buildModule(96), crew);

  // ---------- Starship V3 payload envelope ghost ----------
  const env = S.launch_vehicle;
  const er = env.envelope_diameter_m / 2;
  const envPts = [new THREE.Vector2(er, 0), new THREE.Vector2(er, env.envelope_cylinder_length_m)];
  const ogive = env.envelope_height_m - env.envelope_cylinder_length_m;
  for (let i = 1; i <= 12; i++) {
    const y = (i / 12) * ogive;
    envPts.push(new THREE.Vector2(er * Math.sqrt(1 - (y / (ogive * 1.2)) ** 2), env.envelope_cylinder_length_m + y));
  }
  const envGeo = new THREE.LatheGeometry(envPts, 64).rotateZ(-P / 2);
  const envelope = new THREE.Group();
  envelope.add(new THREE.Mesh(envGeo, new THREE.MeshBasicMaterial({
    color: 0x6fa8ff, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false })));
  envelope.add(new THREE.LineSegments(new THREE.WireframeGeometry(new THREE.LatheGeometry(envPts, 24).rotateZ(-P / 2)),
    new THREE.LineBasicMaterial({ color: 0x8fbcff, transparent: true, opacity: 0.35 })));
  envelope.position.x = -totalLength / 2;
  envelope.visible = false;
  moduleDesign.add(envelope);

  // ---------- design 2: the gravity ring ----------
  // 24 modules as the sides of a 24-gon, joined by spherical corner nodes,
  // a hub module on the spin axis and four pressurised spokes. Each module's
  // +y side (solar array outside, cabin floor inside) faces away from the hub.
  const RG = (() => {
    const N = RING.modules, half = P / N;
    const side = totalLength + 2 * (RING.node_radius_m - 0.25);   // ports dock slightly into each node
    const rv = side / (2 * Math.sin(half));                      // radius of the node centres
    const rc = rv * Math.cos(half);                              // radius of each module's mid-axis
    const floorR = rc + ri;                                      // cabin floor radius
    const spokeLen = rv - RING.node_radius_m - ro;
    const spokeSegs = RING.spokes * Math.ceil(spokeLen / RING.spoke_segment_length_m);
    const launches = [
      ['modules', N],
      ['hub', RING.hub_modules],
      ['spokes', Math.ceil(spokeSegs / RING.spoke_segments_per_launch)],
      ['nodes', Math.ceil(N / RING.nodes_per_launch)],
    ];
    const nodeVol = (4 / 3) * P * (RING.node_radius_m - 0.1) ** 3;
    const spokeVol = P * (RING.spoke_radius_m - 0.1) ** 2 * spokeLen;
    return {
      N, rv, rc, floorR, spokeLen, spokeSegs, launches,
      outerD: 2 * (rc + ro),
      launchTotal: launches.reduce((n, [, k]) => n + k, 0),
      mass: (N + RING.hub_modules) * dryMass + N * RING.node_mass_t + spokeSegs * RING.spoke_segment_mass_t,
      volume: (N + RING.hub_modules) * volume + N * nodeVol + RING.spokes * spokeVol,
      endSlopeDeg: THREE.MathUtils.radToDeg(Math.atan(halfBarrel / rc)),
    };
  })();
  function buildRing() {
    const group = new THREE.Group();
    const spin = new THREE.Group();            // everything that rotates
    group.add(spin);
    const template = buildModule(48);          // lighter mesh: 25 copies are drawn
    // instance order = assembly order: hub first, then ring modules 1..24
    const place = [new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0))];
    for (let k = 0; k < RG.N; k++) {
      const th = (k + 0.5) * 2 * P / RG.N, c = Math.cos(th), sn = Math.sin(th);
      const m4 = new THREE.Matrix4().makeBasis(new THREE.Vector3(sn, -c, 0), new THREE.Vector3(c, sn, 0), new THREE.Vector3(0, 0, 1));
      place.push(m4.setPosition(RG.rc * c, RG.rc * sn, 0));
    }
    const glow = [M.interior, M.interiorWall, M.frame, M.hatch, M.well];
    const modInsts = [];
    for (const mesh of template.children) {   // one instanced draw per material for all 25 modules
      const material = mesh.material.clone();
      if (glow.includes(mesh.material)) material.emissive = new THREE.Color(0x3a352c); // cabin lights, without 25 point lights
      material.clipShadows = true;
      stationMats.push(material);
      const inst = new THREE.InstancedMesh(mesh.geometry, material, place.length);
      place.forEach((m4, i) => inst.setMatrixAt(i, m4));
      inst.castShadow = mesh.castShadow; inst.receiveShadow = true;
      inst.computeBoundingSphere();
      spin.add(inst);
      modInsts.push(inst);
    }
    // corner nodes, the four at the spoke tips first
    const tipEvery = RG.N / RING.spokes;
    const nodeOrder = [...Array(RG.N).keys()].sort((a, b) => (a % tipEvery !== 0) - (b % tipEvery !== 0) || a - b);
    const nodePlace = nodeOrder.map(k => new THREE.Matrix4().makeTranslation(
      RG.rv * Math.cos(k * 2 * P / RG.N), RG.rv * Math.sin(k * 2 * P / RG.N), 0));
    const nodeGeo = new THREE.SphereGeometry(RING.node_radius_m, 32, 16);
    const nodeMat = mat({ map: domeTex, roughness: 0.92, metalness: 0 });
    const nodeInst = new THREE.InstancedMesh(nodeGeo, nodeMat, RG.N);
    nodePlace.forEach((m4, i) => nodeInst.setMatrixAt(i, m4));
    nodeInst.castShadow = nodeInst.receiveShadow = true;
    nodeInst.computeBoundingSphere();
    spin.add(nodeInst);
    // spoke segments; the innermost segment of every spoke first, so all four grow together
    const nSeg = Math.ceil(RG.spokeLen / RING.spoke_segment_length_m), segLen = RG.spokeLen / nSeg;
    const segTube = new THREE.CylinderGeometry(RING.spoke_radius_m, RING.spoke_radius_m, segLen, 32, 1, true);
    const segJoint = new THREE.TorusGeometry(RING.spoke_radius_m + 0.02, 0.06, 8, 32).rotateX(P / 2).translate(0, -segLen / 2, 0);
    const spokeMat = mat({ color: 0xe4dfd4, roughness: 0.9, metalness: 0 });
    const segPlace = [];
    for (let sI = 0; sI < nSeg; sI++) for (let j = 0; j < RING.spokes; j++) {
      segPlace.push(new THREE.Matrix4().makeRotationZ(j * 2 * P / RING.spokes - P / 2)
        .multiply(new THREE.Matrix4().makeTranslation(0, ro + (sI + 0.5) * segLen, 0)));
    }
    const segInsts = [[segTube, spokeMat], [segJoint, M.metal]].map(([g, m]) => {
      const inst = new THREE.InstancedMesh(g, m, segPlace.length);
      segPlace.forEach((m4, i) => inst.setMatrixAt(i, m4));
      inst.castShadow = inst.receiveShadow = true;
      inst.computeBoundingSphere();
      spin.add(inst);
      return inst;
    });
    // one crew member standing on the floor of the first ring module, head toward the hub
    const crewHolder = new THREE.Group();
    crewHolder.matrixAutoUpdate = false;
    crewHolder.matrix.copy(place[1]);
    const person = makeHuman('stand');
    const z = -0.6;
    person.rotation.z = P;
    person.position.set(1.0, Math.sqrt(ri * ri - z * z) - 0.93, z);
    crewHolder.add(person);
    spin.add(crewHolder);
    return { group, spin, template, place, modInsts, nodeInst, nodePlace, nodeGeo, nodeMat,
      segInsts, segPlace, segTube, segJoint, spokeMat, crewHolder };
  }

  // ---------- lights ----------
  const sun = new THREE.DirectionalLight(0xfff5e8, 3.4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -12, right: 12, top: 12, bottom: -12, near: 1, far: 120 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  scene.add(sun, sun.target);
  const earthshine = new THREE.HemisphereLight(0x000000, 0x5d7fa8, 0.5);
  scene.add(earthshine);
  scene.add(new THREE.AmbientLight(0x9fb3cc, 0.03));

  // ---------- Earth (procedural) ----------
  // Smooth periodic 3D noise, built once on the CPU (64^3 bytes, a few ms) and
  // sampled with hardware trilinear filtering. Far cheaper to compile and run
  // than analytic simplex noise, which stalled the Direct3D shader compiler.
  const noiseTex = (() => {
    const N = 64, n3 = N * N * N, rnd = seeded(1234);
    let a = new Float32Array(n3), b = new Float32Array(n3);
    for (let i = 0; i < n3; i++) a[i] = rnd();
    const idx = (x, y, z) => ((z + N) % N) * N * N + ((y + N) % N) * N + ((x + N) % N);
    for (let pass = 0; pass < 2; pass++) {           // separable [1 2 1] blur, wraps around
      for (const [dx, dy, dz] of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
        for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
          b[idx(x, y, z)] = 0.25 * a[idx(x - dx, y - dy, z - dz)] + 0.5 * a[idx(x, y, z)] + 0.25 * a[idx(x + dx, y + dy, z + dz)];
        }
        [a, b] = [b, a];
      }
    }
    let mean = 0, varr = 0;
    for (let i = 0; i < n3; i++) mean += a[i];
    mean /= n3;
    for (let i = 0; i < n3; i++) varr += (a[i] - mean) ** 2;
    const k = 0.16 / Math.sqrt(varr / n3);           // std 0.32 once mapped to [-1, 1]
    const data = new Uint8Array(n3);
    for (let i = 0; i < n3; i++) data[i] = Math.max(0, Math.min(255, Math.round((0.5 + (a[i] - mean) * k) * 255)));
    const t = new THREE.Data3DTexture(data, N, N, N);
    t.format = THREE.RedFormat;
    t.minFilter = t.magFilter = THREE.LinearFilter;
    t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
    t.unpackAlignment = 1;
    t.needsUpdate = true;
    return t;
  })();
  const NOISE = `
    uniform sampler3D noiseTex;
    float snoise(vec3 p){ return texture(noiseTex, p * 0.03125).r * 2.0 - 1.0; }
    const mat3 ROT = mat3(0.00, 0.80, 0.60, -0.80, 0.36, -0.48, -0.60, -0.48, 0.64);
    float fbm(vec3 p, int oct){ float a=0.5, s=0.0; for(int i=0;i<8;i++){ if(i>=oct) break; s+=a*snoise(p); p=ROT*p*2.03+vec3(1.7,9.2,3.1); a*=0.5; } return s; }
  `;
  // The noise above runs only once, at startup, to bake the planet into two cube
  // maps. Every frame after that the Earth costs two texture reads per pixel.
  const BAKE_VERT = `varying vec3 vDir;
    void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const SURFACE_BAKE = `varying vec3 vDir;
    ${NOISE}
    void main(){
      vec3 p = normalize(vDir);
      float lat = asin(clamp(p.y, -1.0, 1.0));
      float alat = abs(lat);
      float c = fbm(p * 1.6, 5) + 0.28 * fbm(p * 7.0 + 3.0, 6) + 0.08 * fbm(p * 40.0, 4);
      float landMask = smoothstep(0.105, 0.125, c);   // ~30 % land
      float coast = 1.0 - smoothstep(0.0, 0.04, abs(c - 0.112));
      float moist = fbm(p * 3.0 + 11.0, 5) * 1.4 + 0.5 - 0.55 * exp(-pow((alat - 0.42) / 0.14, 2.0));
      vec3 forest = vec3(0.055, 0.105, 0.04);
      vec3 grass  = vec3(0.13, 0.16, 0.07);
      vec3 desert = vec3(0.47, 0.37, 0.23);
      vec3 rock   = vec3(0.22, 0.19, 0.15);
      vec3 land = mix(desert, grass, smoothstep(0.25, 0.55, moist));
      land = mix(land, forest, smoothstep(0.6, 0.85, moist) * (1.0 - smoothstep(1.0, 1.2, alat)));
      land = mix(land, rock, smoothstep(0.2, 0.3, c) * 0.6);
      land *= 0.85 + 0.3 * fbm(p * 90.0, 3);
      float ice = smoothstep(1.08, 1.2, alat + 0.08 * fbm(p * 8.0, 4));
      land = mix(land, vec3(0.85, 0.88, 0.92), ice);
      vec3 deep = vec3(0.008, 0.035, 0.11), shallow = vec3(0.02, 0.13, 0.2);
      vec3 ocean = mix(deep, shallow, coast * 0.8);
      ocean = mix(ocean, vec3(0.8, 0.85, 0.9), smoothstep(1.2, 1.32, alat));
      vec3 surf = mix(ocean, land, landMask);
      float city = smoothstep(0.56, 0.68, fbm(p * 140.0, 3) * 0.5 + 0.5) * smoothstep(0.5, 0.6, fbm(p * 18.0 + 7.0, 3) * 0.5 + 0.5);
      city *= (1.0 - ice) * (1.0 - smoothstep(0.9, 1.1, alat));
      // rgb: albedo stored as sqrt for 8-bit precision in the dark oceans
      // a: 0 = sea, 0.5 = land, above 0.5 = land with city lights
      gl_FragColor = vec4(sqrt(clamp(surf, 0.0, 1.0)), landMask * (0.5 + 0.5 * city));
    }`;
  const CLOUD_BAKE = `varying vec3 vDir;
    ${NOISE}
    void main(){
      vec3 p = normalize(vDir);
      float lat = asin(clamp(p.y, -1.0, 1.0));
      vec3 q = p * 3.2;
      float cl = fbm(q + 0.6 * vec3(fbm(q * 1.7, 3), fbm(q * 1.7 + 5.0, 3), 0.0), 6);
      cl += 0.25 * fbm(p * 26.0, 4);
      float band = 0.05 * cos(lat * 6.0);
      float cloud = smoothstep(0.0 - band, 0.2 - band, cl) * 0.92;
      gl_FragColor = vec4(cloud, cloud, cloud, 1.0);
    }`;
  // Baked progressively: one horizontal band of one cube face per frame, so the
  // page never freezes. The Earth fades in when both maps are complete.
  const BANDS = 2;
  function cubeBaker(fragmentShader, size) {
    const rt = new THREE.WebGLCubeRenderTarget(size, {
      generateMipmaps: false, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
    rt.texture.anisotropy = maxAniso;
    const s = new THREE.Scene();
    const geo = new THREE.SphereGeometry(1, 96, 48);
    const m = new THREE.ShaderMaterial({ vertexShader: BAKE_VERT, fragmentShader, side: THREE.BackSide,
      uniforms: { noiseTex: { value: noiseTex } } });
    s.add(new THREE.Mesh(geo, m));
    const cam = new THREE.CubeCamera(0.1, 10, rt);
    cam.coordinateSystem = renderer.coordinateSystem;
    cam.updateCoordinateSystem();
    cam.updateMatrixWorld(true);
    const steps = [];
    for (let face = 0; face < 6; face++) for (let band = 0; band < BANDS; band++) {
      steps.push(() => {
        const last = face === 5 && band === BANDS - 1;
        const h = size / BANDS;
        rt.scissor.set(0, band * h, size, h);
        rt.scissorTest = true;
        rt.texture.generateMipmaps = last;
        renderer.setRenderTarget(rt, face);
        renderer.render(s, cam.children[face]);
        renderer.setRenderTarget(null);
        if (last) { rt.scissorTest = false; geo.dispose(); m.dispose(); }
      });
    }
    return { texture: rt.texture, steps, compile: () => renderer.compileAsync(s, cam.children[0]) };
  }
  const cubeMax = renderer.capabilities.maxCubemapSize;
  const surfaceBake = cubeBaker(SURFACE_BAKE, Math.min(1536, cubeMax));
  const cloudBake = cubeBaker(CLOUD_BAKE, Math.min(1024, cubeMax));
  const bakeSteps = [...surfaceBake.steps, ...cloudBake.steps];
  const surfaceMap = surfaceBake.texture, cloudMap = cloudBake.texture;
  const tBake = performance.now();
  let bakeMs = 0;

  const earthUniforms = {
    sunDir: { value: new THREE.Vector3(1, 0, 0) },
    ready: { value: 0 },
    cloudSpin: { value: 0 },
    surfaceMap: { value: surfaceMap },
    cloudMap: { value: cloudMap },
  };
  const earthMat = new THREE.ShaderMaterial({
    uniforms: earthUniforms,
    vertexShader: `
      varying vec3 vDir; varying vec3 vN; varying vec3 vW;
      void main(){
        vDir = position;
        vN = normalize(mat3(modelMatrix) * normal);
        vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: `
      uniform vec3 sunDir; uniform float cloudSpin; uniform float ready;
      uniform samplerCube surfaceMap; uniform samplerCube cloudMap;
      varying vec3 vDir; varying vec3 vN; varying vec3 vW;
      void main(){
        vec3 p = normalize(vDir);
        // cube render targets are mirrored in x when sampled
        vec4 sm = textureCube(surfaceMap, vec3(-p.x, p.y, p.z));
        vec3 surf = mix(vec3(0.012, 0.05, 0.13), sm.rgb * sm.rgb, ready);
        float landMask = smoothstep(0.15, 0.45, sm.a) * ready;
        float city = clamp(sm.a * 2.0 - 1.0, 0.0, 1.0) * ready;
        float cs = cos(cloudSpin), sn = sin(cloudSpin);
        vec3 pc = vec3(cs * p.x - sn * p.z, p.y, sn * p.x + cs * p.z);
        float cloud = textureCube(cloudMap, vec3(-pc.x, pc.y, pc.z)).r * ready;
        vec3 N = normalize(vN);
        vec3 V = normalize(cameraPosition - vW);
        float ndl = dot(N, sunDir);
        float day = smoothstep(-0.08, 0.18, ndl);
        float diffuse = max(ndl, 0.0);
        vec3 col = surf * (diffuse * 1.5 + 0.004);
        vec3 Hh = normalize(sunDir + V);
        float spec = pow(max(dot(N, Hh), 0.0), 90.0) * (1.0 - landMask) * (1.0 - cloud) * step(0.0, ndl);
        col += vec3(1.0, 0.93, 0.8) * spec * 2.2;
        col = mix(col, vec3(0.92, 0.94, 0.97) * (diffuse * 0.95 + 0.002), cloud);
        float twi = exp(-pow(ndl / 0.08, 2.0));
        col += vec3(0.5, 0.18, 0.05) * twi * 0.12 * (1.0 - cloud * 0.5);
        col += vec3(1.0, 0.62, 0.28) * city * (1.0 - cloud * 0.8) * (1.0 - day) * 0.9;
        float fres = pow(1.0 - max(dot(N, V), 0.0), 6.0);
        col = mix(col, vec3(0.25, 0.45, 0.85) * (day * 0.7), fres * 0.55 * day);
        col += vec3(0.02, 0.05, 0.13) * day * diffuse;
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const atmoMat = new THREE.ShaderMaterial({
    uniforms: { sunDir: earthUniforms.sunDir },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.FrontSide,
    vertexShader: `
      varying vec3 vN; varying vec3 vW;
      void main(){
        vN = normalize(mat3(modelMatrix) * normal);
        vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: `
      uniform vec3 sunDir; varying vec3 vN; varying vec3 vW;
      void main(){
        vec3 N = normalize(vN); vec3 V = normalize(cameraPosition - vW);
        float rim = pow(1.0 - max(dot(N, V), 0.0), 8.0);
        float lit = smoothstep(-0.25, 0.35, dot(N, sunDir));
        vec3 c = mix(vec3(0.9, 0.35, 0.1), vec3(0.3, 0.58, 1.0), smoothstep(0.0, 0.4, dot(N, sunDir)));
        gl_FragColor = vec4(c * rim * lit * 1.1, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const earthPivot = new THREE.Group();
  earthPivot.position.set(0, -A, 0);
  bg.add(earthPivot);
  const earth = new THREE.Group();
  earthPivot.add(earth);
  earth.add(new THREE.Mesh(new THREE.SphereGeometry(RE, 192, 96), earthMat));
  const atmo = new THREE.Mesh(new THREE.SphereGeometry(RE + 90e3, 128, 64), atmoMat);
  earthPivot.add(atmo); // the glow does not spin with the ground
  const tilt = new THREE.Quaternion().setFromEuler(new THREE.Euler(
    THREE.MathUtils.degToRad(S.orbit.inclination_deg), 0.9, 0.35));

  // ---------- stars and the Sun ----------
  {
    const n = 7000, pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
    const rnd = seeded(42), Rs = 2e8;
    for (let i = 0; i < n; i++) {
      const u = rnd() * 2 - 1, t = rnd() * 2 * P, s = Math.sqrt(1 - u * u);
      pos.set([Rs * s * Math.cos(t), Rs * u, Rs * s * Math.sin(t)], i * 3);
      const b = 0.25 + Math.pow(rnd(), 6) * 1.2, tint = rnd();
      col.set([b * (0.85 + 0.25 * tint), b * 0.92, b * (1.1 - 0.25 * tint)], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    bg.add(new THREE.Points(g, new THREE.PointsMaterial({
      size: 1.6, sizeAttenuation: false, vertexColors: true, depthWrite: false, toneMapped: false })));
  }
  const sunTex = canvasTexture(256, 256, (g, w) => {
    const grd = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.06, 'rgba(255,250,235,1)');
    grd.addColorStop(0.12, 'rgba(255,225,170,0.45)');
    grd.addColorStop(0.4, 'rgba(255,190,120,0.08)');
    grd.addColorStop(1, 'rgba(255,170,90,0)');
    g.fillStyle = grd; g.fillRect(0, 0, w, w);
  }, 1, 1);
  sunTex.wrapS = sunTex.wrapT = THREE.ClampToEdgeWrapping;
  const sunSprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: sunTex, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
  sunSprite.scale.setScalar(1.1e7);
  bg.add(sunSprite);

  // ---------- camera controls (orbit around the station) ----------
  const view = { r: 34, az: 0.55, el: 0.28 };
  let DEFAULT_VIEW = { ...view };
  const pointers = new Map();
  let pinchDist = 0;
  canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, [e.clientX, e.clientY]); });
  canvas.addEventListener('pointerup', e => { pointers.delete(e.pointerId); pinchDist = 0; });
  canvas.addEventListener('pointercancel', e => { pointers.delete(e.pointerId); pinchDist = 0; });
  canvas.addEventListener('pointermove', e => {
    if (!pointers.has(e.pointerId)) return;
    const [px, py] = pointers.get(e.pointerId);
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    if (pointers.size === 1) {
      view.az -= (e.clientX - px) * 0.006;
      view.el = THREE.MathUtils.clamp(view.el + (e.clientY - py) * 0.006, -1.5, 1.5);
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinchDist) zoom(pinchDist / d);
      pinchDist = d;
    }
  });
  function zoom(f) { view.r = THREE.MathUtils.clamp(view.r * f, 9, 2500); }
  canvas.addEventListener('wheel', e => { e.preventDefault(); zoom(Math.exp(e.deltaY * 0.0012)); }, { passive: false });
  canvas.addEventListener('dblclick', () => Object.assign(view, DEFAULT_VIEW));
  window.addEventListener('keydown', e => {
    const k = { ArrowLeft: () => view.az += 0.08, ArrowRight: () => view.az -= 0.08,
      ArrowUp: () => view.el = Math.min(1.5, view.el + 0.08), ArrowDown: () => view.el = Math.max(-1.5, view.el - 0.08),
      '+': () => zoom(0.9), '-': () => zoom(1.1) }[e.key];
    if (k) { k(); e.preventDefault(); }
  });

  // ---------- UI ----------
  let warp = 30, cutaway = false;
  const warpBtns = [...document.querySelectorAll('[data-warp]')];
  function setWarp(w) { warp = w; warpBtns.forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.warp === w))); }
  warpBtns.forEach(b => b.addEventListener('click', () => setWarp(+b.dataset.warp)));
  setWarp(30);
  const btnCut = document.getElementById('btn-cutaway');
  const btnEnv = document.getElementById('btn-envelope');
  const spinGroup = document.getElementById('spin-group');
  const titleEl = document.getElementById('design-title');
  const statusLine = document.getElementById('status-line');
  let statusText = statusLine.textContent;
  let design = null, ringSpin = null, spinAngle = 0, ringRpm = RING.spin_rpm[0];
  const builtCache = {};
  const DESIGNS = {
    none: { title: '', status: '', view: { r: 60, az: 0.4, el: 0.12 }, shadowHalf: 12, shadowDist: 60,
      build: () => ({ group: new THREE.Group(), spin: null }) },
    module: { title: 'Single module', status: 'Empty pressurised container in low Earth orbit',
      view: { r: 34, az: 0.55, el: 0.28 }, shadowHalf: 12, shadowDist: 60,
      build: () => ({ group: moduleDesign, spin: null }) },
    ring: { title: 'Gravity ring', status: RING.status,
      view: { r: 340, az: 0.5, el: 0.55 }, shadowHalf: 86, shadowDist: 220, build: buildRing },
  };
  function prebuildRing() {
    if (!builtCache.ring) builtCache.ring = buildRing();
    renderer.compileAsync(builtCache.ring.group, camera, scene).catch(() => {});
  }
  function cabinLight() { interiorLight.intensity = design === DESIGNS.module ? (cutaway ? 30 : 12) : 0; }
  function selectDesign(key) {
    if (build.on) setBuild(false, false);
    designKey = key;
    design = DESIGNS[key];
    const built = builtCache[key] || (builtCache[key] = design.build());
    stationRoot.clear();
    stationRoot.add(built.group);
    ringSpin = built.spin;
    DEFAULT_VIEW = { ...design.view };
    Object.assign(view, DEFAULT_VIEW);
    const sc = sun.shadow.camera, h = design.shadowHalf;
    Object.assign(sc, { left: -h, right: h, top: h, bottom: -h, near: 1, far: design.shadowDist * 2 });
    sc.updateProjectionMatrix();
    titleEl.textContent = design.title;
    statusText = design.status;
    if (!bakeSteps.length) statusLine.textContent = statusText;
    btnEnv.hidden = key !== 'module';
    btnBuild.hidden = key === 'none';
    if (key !== 'module') { envelope.visible = false; btnEnv.setAttribute('aria-pressed', 'false'); }
    spinGroup.hidden = key !== 'ring';
    setRide(false);
    cabinLight();
    renderSpecs();
    shadowDirty = true;
  }
  btnCut.addEventListener('click', () => {
    cutaway = !cutaway;
    btnCut.setAttribute('aria-pressed', String(cutaway));
    for (const m of stationMats) m.clippingPlanes = cutaway ? [clipPlane] : [];
    cabinLight();
    shadowDirty = true;
    if (cutaway && design === DESIGNS.module && view.r > 40) view.r = 26;
  });
  btnEnv.addEventListener('click', () => {
    envelope.visible = !envelope.visible;
    btnEnv.setAttribute('aria-pressed', String(envelope.visible));
  });
  const rpmBtns = [...document.querySelectorAll('[data-rpm]')];
  // Ride along: the camera turns with the ring and looks at the first module,
  // with "up" toward the hub, so the standing crew member is upright on screen.
  let ride = false, viewBeforeRide = null;
  const btnRide = document.getElementById('btn-ride');
  function setRide(on) {
    if (on === ride) return;
    ride = on;
    btnRide.setAttribute('aria-pressed', String(on));
    if (on) { viewBeforeRide = { ...view }; Object.assign(view, { r: 16, az: 0.35, el: 0.12 }); }
    else { if (viewBeforeRide) Object.assign(view, viewBeforeRide); camera.up.set(0, 1, 0); }
  }
  btnRide.addEventListener('click', () => setRide(!ride));
  function setRpm(r) {
    ringRpm = r;
    rpmBtns.forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.rpm === r)));
    if (design === DESIGNS.ring) renderSpecs();
  }
  rpmBtns.forEach(b => b.addEventListener('click', () => setRpm(+b.dataset.rpm)));
  setRpm(ringRpm);
  document.getElementById('btn-reset').addEventListener('click', () => Object.assign(view, DEFAULT_VIEW));

  const lim = S.limits;
  const fmt = (v, d = 1) => v.toLocaleString('en-GB', { minimumFractionDigits: d, maximumFractionDigits: d });
  const okCls = b => (b ? 'ok' : 'warn');
  let metEl, lightEl;
  function renderSpecs() {
    if (design === DESIGNS.none) return;
    let rows;
    if (design === DESIGNS.module) {
      rows = `
    <dt>Length</dt><dd class="${okCls(totalLength <= lim.max_length_m + 1e-9)}">${fmt(totalLength)} m <small>/ ${fmt(lim.max_length_m)}</small></dd>
    <dt>Diameter</dt><dd class="${okCls(2 * ro <= lim.max_diameter_m + 1e-9)}">${fmt(2 * ro)} m <small>/ ${fmt(lim.max_diameter_m)}</small></dd>
    <dt>Pressurised volume</dt><dd>${fmt(volume, 0)} m³</dd>
    <dt>Dry mass (est.)</dt><dd class="${okCls(dryMass <= lim.max_launch_mass_t)}">${fmt(dryMass)} t <small>/ ${lim.max_launch_mass_t} t</small></dd>
    <dt>Outfitting margin</dt><dd>${fmt(lim.max_launch_mass_t - dryMass)} t</dd>
    <dt>Expanding parts</dt><dd>none</dd>
    <dt>Launches</dt><dd>1</dd>
    <dt>Crew aboard</dt><dd>${S.crew.aboard}</dd>`;
    } else {
      const w = ringRpm * 2 * P / 60, gFloor = w * w * RG.floorR / 9.80665;
      const comfy = ringRpm <= RING.comfort.comfortable_rpm;
      rows = `
    <dt>Outer diameter</dt><dd>${fmt(RG.outerD, 0)} m</dd>
    <dt>Modules</dt><dd>${RG.N} + ${RING.hub_modules} hub</dd>
    <dt>Spin</dt><dd>${ringRpm} rpm</dd>
    <dt>Gravity at floor</dt><dd>${fmt(gFloor, 2)} g</dd>
    <dt>Comfort</dt><dd class="${okCls(comfy)}">${comfy ? 'fine for nearly all' : 'needs adaptation'}</dd>
    <dt>Floor speed</dt><dd>${fmt(w * RG.floorR, 1)} m/s</dd>
    <dt>Floor slope at ends</dt><dd>${fmt(RG.endSlopeDeg, 1)}°</dd>
    <dt>Head-to-foot drop</dt><dd>${fmt(175 / RG.floorR, 1)} %</dd>
    <dt>Pressurised volume</dt><dd>${fmt(RG.volume, 0)} m³</dd>
    <dt>Dry mass (est.)</dt><dd>${fmt(RG.mass, 0)} t</dd>
    <dt>Launches</dt><dd>${RG.launchTotal}</dd>
    <dt>Launch plan</dt><dd><small>${RG.launches.map(([n, k]) => `${k} ${n}`).join(' · ')}</small></dd>
    <dt>Crew aboard</dt><dd>1</dd>`;
    }
    document.getElementById('specs').innerHTML = rows + `
    <div class="sep"></div>
    <dt>Altitude</dt><dd>${S.orbit.altitude_km} km</dd>
    <dt>Inclination</dt><dd>${S.orbit.inclination_deg}°</dd>
    <dt>Speed</dt><dd>${fmt(SPEED / 1000, 2)} km/s</dd>
    <dt>Period</dt><dd>${fmt(PERIOD / 60)} min</dd>
    <dt>Mission time</dt><dd id="met">0:00:00</dd>
    <dt>Lighting</dt><dd id="light">-</dd>`;
    metEl = document.getElementById('met');
    lightEl = document.getElementById('light');
    lastState = '';
  }
  const srEl = document.getElementById('sr-status');

  // ---------- start menu: one tile per design ----------
  const menu = document.getElementById('menu');
  const tiles = [...menu.querySelectorAll('[data-design]')];
  document.getElementById('facts-module').textContent =
    `${fmt(totalLength, 0)} m × ${fmt(2 * ro)} m · 1 launch · microgravity`;
  {
    const w = RING.spin_rpm[0] * 2 * P / 60;
    document.getElementById('facts-ring').textContent =
      `${fmt(RG.outerD, 0)} m ring · ${RG.launchTotal} launches · ${fmt(w * w * RG.floorR / 9.80665, 2)} g at ${RING.spin_rpm[0]} rpm`;
  }
  function openMenu() {
    selectDesign('none');
    menu.hidden = false;
    document.body.classList.add('menu-open');
    tiles[0].focus();
  }
  function closeMenuWith(key) {
    menu.hidden = true;
    document.body.classList.remove('menu-open');
    selectDesign(key);
  }
  // The address follows the page: #module or #ring while a design is open, no
  // hash on the menu. Reload lands on the same page; Back returns to the menu.
  function routeFromHash() {
    const [key, sub] = location.hash.slice(1).split('/');
    if (DESIGNS[key] && key !== 'none') {
      if (design !== DESIGNS[key] || !menu.hidden) closeMenuWith(key);
      setBuild(sub === 'build');
    }
    else if (menu.hidden || !design) openMenu();
  }
  tiles.forEach(t => t.addEventListener('click', () => { location.hash = t.dataset.design; }));
  document.getElementById('btn-designs').addEventListener('click', () => {
    history.pushState(null, '', location.pathname + location.search);   // drop the hash
    openMenu();
  });
  window.addEventListener('hashchange', routeFromHash);
  window.addEventListener('popstate', routeFromHash);

  // ---------- construction playback ----------
  // Every launch: a Starship climbs up from Earth and parks near the station,
  // opens its payload doors, a free-flying tug reaches in with its robot arm,
  // lifts the payload out, carries it over and docks it (or places each item of
  // a bundle), then the tug returns and the ship leaves. The ring then spins up.
  // State is a pure function of the timeline position, so scrubbing works both ways.
  const ease = u => u * u * (3 - 2 * u);
  const clamp01 = u => Math.min(1, Math.max(0, u));
  const seg = (t, a, b) => clamp01((t - a) / (b - a));
  const steelMat = new THREE.MeshStandardMaterial({ color: 0xc9cdd2, metalness: 0.9, roughness: 0.3, side: THREE.DoubleSide });
  const tileMat = new THREE.MeshStandardMaterial({ color: 0x17181a, metalness: 0.2, roughness: 0.85 });
  const goldMat = new THREE.MeshStandardMaterial({ color: 0xc9a227, metalness: 0.9, roughness: 0.35 });
  const armMat = new THREE.MeshStandardMaterial({ color: 0xe8eaec, metalness: 0.3, roughness: 0.5 });
  const pvMat = new THREE.MeshStandardMaterial({ color: 0x1b2a55, metalness: 0.4, roughness: 0.3 });
  const plumeMat = new THREE.MeshBasicMaterial({ color: 0xffd2a0, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
  const BAY_Y = 39;                       // payload centre along the ship axis

  function buildShip() {                  // local +y = nose, +z = payload doors
    const ship = new THREE.Group(), R = 4.5;
    const m = (geo, mt, parent = ship) => { const o = new THREE.Mesh(geo, mt); parent.add(o); return o; };
    m(new THREE.CylinderGeometry(R, R, 30, 48), steelMat).position.y = 15;
    m(new THREE.CylinderGeometry(R, R, 18, 48, 1, true, P / 2, P), steelMat).position.y = BAY_Y;   // lower half of the bay
    m(new THREE.CircleGeometry(R, 48).rotateX(-P / 2), steelMat).position.y = 30.02;               // bay floor
    m(new THREE.CircleGeometry(R, 48).rotateX(P / 2), steelMat).position.y = 47.98;                // bay ceiling
    const nose = [];
    for (let i = 0; i <= 16; i++) nose.push(new THREE.Vector2(R * Math.sqrt(1 - (i / 16) ** 2) + 0.001, 48 + 9 * (1 - Math.cos(i / 16 * P / 2)) * 1.0));
    m(new THREE.LatheGeometry(nose, 48), steelMat);
    m(new THREE.CylinderGeometry(R + 0.03, R + 0.03, 48, 48, 1, true, P / 2 + 0.3, P - 0.6), tileMat).position.y = 24; // heat shield on the belly
    for (const sx of [-1, 1]) {
      m(new THREE.BoxGeometry(3.6, 9, 0.25), tileMat).position.set(sx * (R + 1.7), 6, -1.2);       // aft flaps
      m(new THREE.BoxGeometry(2.0, 5, 0.2), tileMat).position.set(sx * (R * 0.75 + 1.0), 51.5, -1.4); // forward flaps
    }
    for (let i = 0; i < 3; i++) {
      const a = i * 2 * P / 3;
      m(new THREE.ConeGeometry(1.1, 2.4, 24, 1, true), steelMat).position.set(1.6 * Math.cos(a), -1.1, 1.6 * Math.sin(a));
    }
    const plume = m(new THREE.ConeGeometry(3.2, 26, 24, 1, true).translate(0, -13, 0).rotateX(P), plumeMat);
    plume.position.y = -2.2;
    plume.rotation.x = P;                 // widen away from the engines
    const doors = [];
    for (const side of [1, -1]) {
      const pivot = new THREE.Group();
      pivot.position.set(side * R, BAY_Y, 0);
      ship.add(pivot);
      m(new THREE.CylinderGeometry(R, R, 18, 24, 1, true, side > 0 ? 0 : -P / 2, P / 2).translate(-side * R, 0, 0), steelMat, pivot);
      doors.push({ pivot, side });
    }
    return { ship, doors, plume };
  }
  const L1 = 4.2, L2 = 4.2;
  function buildTug() {
    const g = new THREE.Group(), body = new THREE.Group();
    g.add(body);
    const m = (geo, mt, parent) => { const o = new THREE.Mesh(geo, mt); parent.add(o); return o; };
    m(new THREE.BoxGeometry(2.4, 2.4, 2.0), goldMat, body);
    for (const sx of [-1, 1]) m(new THREE.BoxGeometry(2.8, 1.5, 0.06), pvMat, body).position.set(sx * 2.7, 0, 0.4);
    const link = L => new THREE.CylinderGeometry(0.16, 0.16, L, 12).translate(0, L / 2, 0);
    const a1 = m(link(L1), armMat, g), a2 = m(link(L2), armMat, g);
    const j0 = m(new THREE.SphereGeometry(0.3, 12, 8), armMat, g), j1 = m(new THREE.SphereGeometry(0.28, 12, 8), armMat, g);
    const grip = m(new THREE.BoxGeometry(0.7, 0.7, 0.5), goldMat, g);
    return { g, body, a1, a2, j0, j1, grip };
  }
  const _Y = new THREE.Vector3(0, 1, 0), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _e = new THREE.Vector3(), _p = new THREE.Vector3();
  function setLink(mesh, from, to, len) {
    _a.subVectors(to, from);
    mesh.position.copy(from);
    mesh.scale.set(1, _a.length() / len, 1);
    mesh.quaternion.setFromUnitVectors(_Y, _a.normalize());
  }
  function poseTug(T, bodyPos, grab) {    // body position; grab = world point the gripper reaches (or null = folded)
    T.body.position.copy(bodyPos);
    const base = _b.copy(bodyPos).add(_p.set(0, 0, -1.1));
    const target = grab ? _e.copy(grab) : _e.copy(base).add(_p.set(1.6, 0.4, -2.2));
    const dir = _a.subVectors(target, base);
    const d = THREE.MathUtils.clamp(dir.length(), 0.6, (L1 + L2) * 0.985);
    dir.normalize();
    const tgt = target.copy(base).addScaledVector(dir, d);
    const along = (L1 * L1 - L2 * L2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, L1 * L1 - along * along));
    const pole = _p.set(1, 0.3, 0).addScaledVector(dir, -dir.dot(_p.set(1, 0.3, 0))).normalize();
    const elbow = new THREE.Vector3().copy(base).addScaledVector(dir, along).addScaledVector(pole, h);
    setLink(T.a1, base, elbow, L1);
    setLink(T.a2, elbow, tgt, L2);
    T.j0.position.copy(base); T.j1.position.copy(elbow); T.grip.position.copy(tgt);
  }

  // timeline -------------------------------------------------------------
  const PH = { arrive: 3, open: 1.5, reach: 2, extract: 1.5, transfer: 4, release: 2 };
  const SHIP_IN = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0))
    .setPosition(0, BAY_Y, 0);            // payload frame inside the bay: its x along the ship axis, its y toward the doors
  function slotsHex(n) {                  // tubes along the bundle x axis, packed in the y-z plane
    const out = [new THREE.Vector3(0, 0, 0)];
    for (let i = 0; i < 6; i++) out.push(new THREE.Vector3(0, 2.15 * Math.sin(i * P / 3), 2.15 * Math.cos(i * P / 3)));
    return out.slice(0, n).map(v => new THREE.Matrix4().makeRotationZ(-P / 2).setPosition(v));
  }
  function slotsNodes(n) {                // 4 spheres per layer, layers along x
    const out = [];
    for (let i = 0; i < n; i++) {
      const layer = Math.floor(i / 4), q = i % 4;
      out.push(new THREE.Matrix4().makeTranslation(-6.4 + layer * 3.2, (q < 2 ? -1 : 1) * 1.75, (q % 2 ? -1 : 1) * 1.75));
    }
    return out;
  }
  function makeTimeline(key, built) {
    const launches = [];
    const parkRing = new THREE.Vector3(88, 42, 40), parkModule = new THREE.Vector3(18, 26, 10);
    const park = key === 'ring' ? parkRing : parkModule;
    const home = key === 'ring' ? new THREE.Vector3(14, 14, 18) : new THREE.Vector3(12, -12, 12);
    const add = (label, kind, items, multi) => launches.push({ label, kind, items, multi });
    if (key === 'module') {
      add('Station module', 'single', [{ obj: built.moduleObj, slot: new THREE.Matrix4(), target: new THREE.Matrix4(), kind: 'single', idx: 0 }], false);
    } else {
      add('Hub module', 'mod', [{ obj: built.template, slot: new THREE.Matrix4(), target: built.place[0], kind: 'mod', idx: 0 }], false);
      const per = RING.spoke_segments_per_launch;
      for (let i = 0; i < built.segPlace.length; i += per) {
        const n = Math.min(per, built.segPlace.length - i), slots = slotsHex(n);
        add(`Spoke segments ${i + 1}-${i + n}`, 'seg', slots.map((sl, k) => ({ pool: 'seg', k, slot: sl, target: built.segPlace[i + k], kind: 'seg', idx: i + k })), true);
      }
      const perN = RING.nodes_per_launch;
      for (let i = 0; i < built.nodePlace.length; i += perN) {
        const n = Math.min(perN, built.nodePlace.length - i), slots = slotsNodes(n);
        add(`Corner nodes ${i + 1}-${i + n}`, 'node', slots.map((sl, k) => ({ pool: 'node', k, slot: sl, target: built.nodePlace[i + k], kind: 'node', idx: i + k })), true);
      }
      for (let i = 1; i < built.place.length; i++) {
        add(`Ring module ${i}`, 'mod', [{ obj: built.template, slot: new THREE.Matrix4(), target: built.place[i], kind: 'mod', idx: i }], false);
      }
    }
    let t = 0;
    const done = { mod: [], seg: [], node: [], single: [] };
    for (const L of launches) {
      L.t0 = t;
      L.tDock = PH.arrive + PH.open + PH.reach + PH.extract + PH.transfer;
      L.dockDur = L.multi ? 1.2 + 0.35 * L.items.length : 2.5;
      L.dur = L.tDock + L.dockDur + PH.release;
      L.items.forEach((it, k) => {
        it.t0 = L.multi ? L.tDock + k * 0.35 : L.tDock;
        it.t1 = it.t0 + (L.multi ? 1.2 : 2.5);
        done[it.kind].push(t + it.t1);
      });
      // staging point: above the target for a single payload, above the hub for a bundle
      L.staging = L.multi ? new THREE.Vector3(0, 0, 22)
        : new THREE.Vector3().setFromMatrixPosition(L.items[0].target).add(new THREE.Vector3(0, 0, key === 'ring' && L.items[0].idx === 0 ? 30 : 18));
      t += L.dur;
    }
    const spin = key === 'ring' ? { t0: t, dur: 10 } : null;
    if (spin) t += spin.dur;
    const shipPark = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, -1, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1)).setPosition(park);
    return { launches, done, total: t, spin, shipPark, park, home };
  }

  const build = { on: false, t: 0, playing: false, speed: 4, tl: null, key: null, parts: null, lastLabel: '' };
  const _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
  const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);
  function lerpPose(out, A, B, u, lift = 0) {   // position eased with an optional arc, rotation slerped
    const pa = new THREE.Vector3(), pb = new THREE.Vector3(), qa = new THREE.Quaternion(), qb = new THREE.Quaternion(), sc = new THREE.Vector3();
    A.decompose(pa, qa, sc); B.decompose(pb, qb, sc);
    const e = ease(u);
    _v.lerpVectors(pa, pb, e);
    _v.z += lift * Math.sin(P * e);
    _q1.slerpQuaternions(qa, qb, e);
    return out.compose(_v, _q1, _s);
  }
  function setupBuild(key) {
    const built = builtCache[key];
    const host = built.group;
    if (!build.parts || build.parts.host !== host) {
      if (build.parts) build.parts.root.removeFromParent();
      const root = new THREE.Group();
      const S1 = buildShip(), T = buildTug();
      root.add(S1.ship, T.g);
      const bundle = new THREE.Group();     // payload frame; items hang in it at their slots
      root.add(bundle);
      const pools = { seg: [], node: [] };
      if (key === 'ring') {
        for (let i = 0; i < RING.spoke_segments_per_launch; i++) {
          const g = new THREE.Group();
          g.add(new THREE.Mesh(built.segTube, built.spokeMat), new THREE.Mesh(built.segJoint, M.metal));
          g.matrixAutoUpdate = false; root.add(g); pools.seg.push(g);
        }
        for (let i = 0; i < RING.nodes_per_launch; i++) {
          const g = new THREE.Mesh(built.nodeGeo, built.nodeMat);
          g.matrixAutoUpdate = false; root.add(g); pools.node.push(g);
        }
        built.template.matrixAutoUpdate = false;
        root.add(built.template);
      } else {
        built.moduleObj = moduleDesign.children[0];
        built.moduleObj.matrixAutoUpdate = false;
      }
      host.add(root);
      build.parts = { host, root, ship: S1, tug: T, bundle, pools };
    }
    build.key = key;
    build.tl = makeTimeline(key, built);
    slider.max = String(Math.round(build.tl.total * 10));
  }
  function stateAt(t) {
    const tl = build.tl, B = build.parts, built = builtCache[build.key];
    // how much of the station exists at time t
    const count = arr => { let n = 0; while (n < arr.length && arr[n] <= t) n++; return n; };
    if (build.key === 'ring') {
      const nMod = count(tl.done.mod);
      built.modInsts.forEach(m => { m.count = nMod; });
      built.nodeInst.count = count(tl.done.node);
      built.segInsts.forEach(m => { m.count = count(tl.done.seg); });
      built.crewHolder.visible = nMod >= 2;
      if (t < tl.spin.t0) ringSpin.rotation.z = spinAngle = 0;
      else if (t < tl.total) {             // spin-up: rpm ramps linearly from 0
        const u = (t - tl.spin.t0) / tl.spin.dur, w = RING.spin_rpm[0] * 2 * P / 60;
        ringSpin.rotation.z = spinAngle = w * tl.spin.dur * u * u / 2;
      }
    } else {
      crew.visible = count(tl.done.single) > 0;
    }
    // which launch is active
    let L = null;
    for (const x of tl.launches) if (t >= x.t0 && t < x.t0 + x.dur) { L = x; break; }
    const S1 = B.ship, T = B.tug;
    B.root.visible = !!L;
    if (build.key === 'ring') built.template.visible = false;
    for (const p of [...B.pools.seg, ...B.pools.node]) p.visible = false;
    if (build.key === 'module' && !L) built.moduleObj.matrix.identity();
    if (!L) {
      const label = tl.spin && t >= tl.spin.t0 && t < tl.total ? `Spin-up to ${RING.spin_rpm[0]} rpm`
        : t >= tl.total ? 'Complete' : '';
      return label;
    }
    const lt = t - L.t0;
    const tA = PH.arrive, tO = tA + PH.open, tR = tO + PH.reach, tE = tR + PH.extract, tT = tE + PH.transfer;
    const tD = L.tDock + L.dockDur, tEnd = L.dur;
    // ship: climbs in from below (Earth side), parks, opens, closes, leaves
    const inDir = _w.set(0.35, -0.85, -0.25).normalize();   // climbing up from the Earth side
    const shipPos = _v.copy(tl.park);
    let plume = 0;
    if (lt < tA) { const u = lt / tA; shipPos.addScaledVector(inDir, 700 * (1 - u) ** 3); plume = 1 - u; }
    const leaveU = seg(lt, tT - 1.5, tEnd);
    if (leaveU > 0) { shipPos.addScaledVector(_p.set(1, 0.15, 0.35).normalize(), 420 * leaveU * leaveU); plume = Math.max(plume, leaveU > 0.05 ? 1 : 0); }
    _m.copy(tl.shipPark).setPosition(shipPos);
    S1.ship.matrixAutoUpdate = false; S1.ship.matrix.copy(_m);
    S1.plume.material.opacity = 0.85 * plume;
    S1.plume.visible = plume > 0.01;
    const open = seg(lt, tA, tO) * (1 - seg(lt, tE + 0.5, tT - 1.5));
    S1.doors.forEach(d => { d.pivot.rotation.y = d.side * 2.0 * ease(open); });
    // payload frame (bundle) in world space
    const inShip = _m2.multiplyMatrices(tl.shipPark, SHIP_IN);
    const lifted = new THREE.Matrix4().copy(inShip).premultiply(new THREE.Matrix4().makeTranslation(0, 0, 13));
    const staging = new THREE.Matrix4();
    if (L.multi) staging.copy(lifted).setPosition(L.staging);
    else staging.copy(L.items[0].target).setPosition(L.staging);
    const bundleW = new THREE.Matrix4();
    if (lt < tR) bundleW.multiplyMatrices(_m, SHIP_IN);
    else if (lt < tE) lerpPose(bundleW, inShip, lifted, seg(lt, tR, tE));
    else if (lt < tT) lerpPose(bundleW, lifted, staging, seg(lt, tE, tT), 25);
    else if (!L.multi) lerpPose(bundleW, staging, L.items[0].target, seg(lt, tT, tD));
    else bundleW.copy(staging);
    // items
    for (const it of L.items) {
      const obj = it.obj || B.pools[it.pool][it.k];
      const placed = lt >= it.t1;
      if (build.key === 'module') { obj.matrix.copy(placed ? it.target : _m2.multiplyMatrices(bundleW, it.slot)); continue; }
      obj.visible = !placed;
      if (placed) continue;
      if (L.multi && lt >= it.t0) lerpPose(obj.matrix, _m2.multiplyMatrices(bundleW, it.slot), it.target, seg(lt, it.t0, it.t1), 6);
      else obj.matrix.multiplyMatrices(bundleW, it.slot);
    }
    // tug: home -> above the payload -> carries it -> home
    const grab = new THREE.Vector3().setFromMatrixPosition(bundleW).add(_p.set(0, 0, 4.1));
    const hold = grab.clone().add(_p.set(0, 0, 6.8));
    const holding = lt >= tR && lt < (L.multi ? tT + 0.4 : tD);
    let bodyPos;
    if (lt < tO) bodyPos = tl.home.clone();
    else if (lt < tR) bodyPos = tl.home.clone().lerp(hold, ease(seg(lt, tO, tR)));
    else if (holding) bodyPos = hold;
    else {
      const from = L.multi ? new THREE.Vector3(L.staging.x, L.staging.y, L.staging.z + 4.1 + 6.8)
        : new THREE.Vector3().setFromMatrixPosition(L.items[0].target).add(_p.set(0, 0, 10.9));
      const start = L.multi ? tT + 0.4 : tD;
      bodyPos = from.lerp(tl.home, ease(seg(lt, start, start + PH.release)));
    }
    const reachU = seg(lt, tO + PH.reach * 0.6, tR);
    poseTug(T, bodyPos, holding ? grab : (reachU > 0 && lt < tR ? grab : null));
    const phase = lt < tA ? 'arriving' : lt < tO ? 'opening payload doors' : lt < tR ? 'tug reaching in'
      : lt < tE ? 'lifting out' : lt < tT ? 'transferring' : lt < tD ? (L.multi ? 'placing' : 'docking') : 'tug returning';
    const idx = tl.launches.indexOf(L) + 1;
    return `Launch ${idx} of ${tl.launches.length} · ${L.label} · ${phase}`;
  }

  // construction UI -------------------------------------------------------
  const btnBuild = document.getElementById('btn-build');
  const buildbar = document.getElementById('buildbar');
  const controlsEl = document.getElementById('controls');
  const slider = document.getElementById('bb-slider');
  const bbPlay = document.getElementById('bb-play');
  const bbLabel = document.getElementById('bb-label');
  const speedBtns = [...document.querySelectorAll('[data-bspeed]')];
  let designKey = null, dragging = false, lastLaunchSaid = '';
  const BUILD_VIEW = { ring: { r: 300, az: 0.32, el: 0.5 }, module: { r: 175, az: 0.32, el: 0.42 } };
  function playLabel() { bbPlay.textContent = build.playing ? 'Pause' : 'Play'; }
  function setSpeed(v) { build.speed = v; speedBtns.forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.bspeed === v))); }
  speedBtns.forEach(b => b.addEventListener('click', () => setSpeed(+b.dataset.bspeed)));
  setSpeed(4);
  bbPlay.addEventListener('click', () => {
    if (!build.playing && build.t >= build.tl.total) build.t = 0;   // play again from the start
    build.playing = !build.playing;
    playLabel();
  });
  slider.addEventListener('input', () => { build.t = +slider.value / 10; });
  slider.addEventListener('pointerdown', () => { dragging = true; });
  slider.addEventListener('pointerup', () => { dragging = false; });
  function setBuild(on, touchUrl = true) {
    if (on && !builtCache[designKey]) return;
    btnBuild.setAttribute('aria-pressed', String(on));
    buildbar.hidden = !on;
    controlsEl.classList.toggle('building', on);
    if (on) {
      if (!build.on) {
        setRide(false);
        setupBuild(designKey);
        build.on = true; build.t = 0; build.playing = true;
        Object.assign(view, BUILD_VIEW[designKey]);
      }
    } else if (build.on) {
      build.on = false; build.playing = false;
      const built = builtCache[build.key];
      if (build.parts) build.parts.root.visible = false;
      if (build.key === 'ring') {
        built.modInsts.forEach(m => { m.count = built.place.length; });
        built.nodeInst.count = built.nodePlace.length;
        built.segInsts.forEach(m => { m.count = built.segPlace.length; });
        built.crewHolder.visible = true;
        built.template.visible = false;
      } else {
        built.moduleObj.matrix.identity();
        crew.visible = true;
      }
      Object.assign(view, DEFAULT_VIEW);
      statusLine.textContent = statusText;
    }
    playLabel();
    shadowDirty = true;
    if (touchUrl && designKey && designKey !== 'none') history.replaceState(null, '', '#' + designKey + (on ? '/build' : ''));
  }
  btnBuild.addEventListener('click', () => setBuild(!build.on));
  function buildFrame(dt) {
    if (build.playing) {
      build.t = Math.min(build.tl.total, build.t + dt * build.speed);
      if (build.t >= build.tl.total) { build.playing = false; playLabel(); }
    }
    const label = stateAt(build.t);
    if (!dragging) slider.value = String(Math.round(build.t * 10));
    if (label !== build.lastLabel) {
      build.lastLabel = label;
      bbLabel.textContent = label;
      const said = label.split(' · ').slice(0, 2).join(', ');
      if (said !== lastLaunchSaid) { lastLaunchSaid = said; srEl.textContent = said; }
    }
    shadowDirty = true;
  }

  // ---------- simulation ----------
  let simT = PERIOD * 0.08;  // start shortly after orbital sunrise
  const sunDir0 = new THREE.Vector3(Math.cos(BETA), 0, Math.sin(BETA));
  const zAxis = new THREE.Vector3(0, 0, 1);
  const sunDir = new THREE.Vector3();
  const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _tgt = new THREE.Vector3();
  const qOrbit = new THREE.Quaternion();
  const earthC = earthPivot.position;
  let last = performance.now(), lastHud = 0, lastState = '';
  let shadowDirty = true;
  const shadowSun = new THREE.Vector3();
  const SHADOW_STEP = Math.cos(THREE.MathUtils.degToRad(0.3));
  // Adaptive resolution. Each second, look at the mean frame time. If it is slow,
  // try a lower pixel ratio, and keep it only if frames actually got faster:
  // a browser frame cap (Chrome caps at 30 fps on battery) looks slow but does
  // not improve at lower resolution, so the sharp image is restored.
  const adapt = { start: 0, frames: 0, trial: null, lockedUntil: 0 };
  const perf = { fps: 0, pixelRatio };
  window.__stationPerf = perf;

  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = bgCamera.aspect = w / h;
    camera.updateProjectionMatrix();
    bgCamera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  resize();

  function frame(now) {
    const rawMs = Math.max(0, now - last);
    const dt = Math.min(0.1, rawMs / 1000);
    last = now;
    if (bakeSteps.length) { adapt.start = now; adapt.frames = 0; }
    else if (++adapt.frames && now - adapt.start > 1000) {
      const ms = (now - adapt.start) / adapt.frames;
      adapt.start = now; adapt.frames = 0;
      perf.fps = Math.round(1000 / ms);
      const setPR = pr => { pixelRatio = pr; renderer.setPixelRatio(pr); resize(); };
      if (adapt.trial) {
        if (ms > adapt.trial.ms * 0.88) { setPR(adapt.trial.pr); adapt.lockedUntil = now + 30000; } // no real gain: undo
        adapt.trial = null;
      } else if (ms > 24 && pixelRatio > 0.75 && now > adapt.lockedUntil) {
        adapt.trial = { ms, pr: pixelRatio };
        setPR(Math.max(0.75, pixelRatio - 0.25));
      } else if (ms < 18 && pixelRatio < MAX_PR) {
        setPR(Math.min(MAX_PR, pixelRatio + 0.1));
      }
      perf.pixelRatio = pixelRatio;
    }
    simT += dt * warp;

    // slow microgravity drift of the astronaut (real time, not warped)
    const ts = now / 1000;
    if (design === DESIGNS.none) view.az += dt * 0.03;   // slow drift behind the menu
    if (build.on) buildFrame(dt);
    if (ringSpin && (!build.on || build.t >= build.tl.total)) {   // spin is shown in real time, independent of the orbit time warp
      spinAngle += dt * ringRpm * 2 * P / 60;
      ringSpin.rotation.z = spinAngle;
      shadowDirty = true;
    }
    if (design === DESIGNS.module && !build.on) crew.position.set(0.3 + 0.25 * Math.sin(ts * 0.11), -0.1 + 0.1 * Math.sin(ts * 0.23 + 1.0), -1.0 + 0.1 * Math.sin(ts * 0.17));
    if (design === DESIGNS.module) crew.rotation.set(0.12 * Math.sin(ts * 0.13), 0.15 + 0.3 * Math.sin(ts * 0.07), 0.1 * Math.sin(ts * 0.19 + 2.0));

    if (bakeSteps.length) {
      bakeSteps.shift()();
      if (!bakeSteps.length) { setTimeout(prebuildRing, 50); bakeMs = perf.bakeMs = Math.round(performance.now() - tBake); fadeStart = now; statusLine.textContent = statusText; }
    } else if (earthUniforms.ready.value < 1) {
      earthUniforms.ready.value = Math.min(1, (now - fadeStart) / 800);
    }

    // inertial things turn at -omega about the orbit normal in the station frame
    const ang = -OMEGA * simT + P * 0.62;
    qOrbit.setFromAxisAngle(zAxis, ang);
    earth.quaternion.copy(qOrbit).multiply(tilt);
    sunDir.copy(sunDir0).applyQuaternion(qOrbit);
    earthUniforms.sunDir.value.copy(sunDir);
    earthUniforms.cloudSpin.value = simT * 2e-5; // clouds drift slowly against the ground

    // eclipse: does the ray toward the Sun hit the Earth?
    const sc = sunDir.dot(earthC);
    const miss = Math.sqrt(Math.max(0, earthC.lengthSq() - sc * sc));
    const lit = sc <= 0 ? 1 : THREE.MathUtils.smoothstep(miss, RE - 12e3, RE + 12e3);
    sun.intensity = 3.4 * lit;
    sun.position.copy(sunDir).multiplyScalar(design.shadowDist);
    sunSprite.position.copy(sunDir).multiplyScalar(1.5e8);
    earthshine.intensity = 0.05 + 0.75 * Math.max(0, sunDir.y);

    // camera
    const ce = Math.cos(view.el);
    if (ride && ringSpin) {
      const th = spinAngle + P / RG.N;                     // middle of module 0 as it turns
      const out = _v1.set(Math.cos(th), Math.sin(th), 0);  // outward = floor direction
      const tan = _v2.set(-Math.sin(th), Math.cos(th), 0);
      _tgt.copy(out).multiplyScalar(RG.rc);
      camera.position.copy(_tgt)
        .addScaledVector(tan, view.r * ce * Math.sin(view.az))
        .addScaledVector(out, -view.r * Math.sin(view.el))
        .addScaledVector(zAxis, view.r * ce * Math.cos(view.az));
      camera.up.copy(out).negate();
      camera.lookAt(_tgt);
    } else {
      camera.position.set(view.r * ce * Math.sin(view.az), view.r * Math.sin(view.el), view.r * ce * Math.cos(view.az));
      camera.lookAt(0, 0, 0);
    }
    const near = THREE.MathUtils.clamp(view.r * 0.004, 0.05, 10);
    if (near !== camera.near) { camera.near = near; camera.far = view.r + 400; camera.updateProjectionMatrix(); }
    bgCamera.position.copy(camera.position);
    bgCamera.quaternion.copy(camera.quaternion);

    if (shadowDirty || sunDir.dot(shadowSun) < SHADOW_STEP) {
      renderer.shadowMap.needsUpdate = true;
      shadowSun.copy(sunDir);
      shadowDirty = false;
    }

    if (now - lastHud > 250 && metEl) {
      lastHud = now;
      const s = Math.floor(simT);
      metEl.textContent = `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
      const state = lit > 0.99 ? 'Sunlight' : lit < 0.01 ? 'Eclipse' : 'Terminator';
      lightEl.textContent = state;
      lightEl.className = state === 'Sunlight' ? 'ok' : 'warn';
      if (state !== lastState) { srEl.textContent = `Station is in ${state.toLowerCase()}`; lastState = state; }
    }
    renderer.clear();
    renderer.render(bg, bgCamera);
    renderer.clearDepth();
    renderer.render(scene, camera);
    requestAnimationFrame(frame);
  }
  // compile every shader off the main thread where the browser allows it, then start
  let fadeStart = 0;
  routeFromHash();
  statusLine.textContent = 'Preparing Earth...';
  Promise.all([renderer.compileAsync(scene, camera), renderer.compileAsync(bg, bgCamera),
    surfaceBake.compile(), cloudBake.compile()])
    .catch(() => {})
    .then(() => { last = performance.now(); requestAnimationFrame(frame); });
})();
