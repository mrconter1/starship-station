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
  // The orbit depends on the design (station/launch.json "orbits"): the module
  // and the rings fly at 400 km, 51.6 degrees; the drums in a dawn-dusk
  // sun-synchronous orbit at 700 km. setOrbit() switches every derived number
  // (and, through onOrbit hooks, the launch windows and the Earth's distance).
  let ORB = null, ORB_KEY = null, ALT, A, PERIOD, SPEED, OMEGA, BETA;
  const orbitHooks = [];
  const onOrbit = f => { orbitHooks.push(f); if (ORB) f(); };
  function setOrbit(key) {
    if (key === ORB_KEY) return;
    ORB_KEY = key; ORB = LAUNCH.orbits[key];
    ALT = ORB.altitude_km * 1000; A = RE + ALT;
    PERIOD = 2 * Math.PI * Math.sqrt(A ** 3 / MU); SPEED = Math.sqrt(MU / A); OMEGA = 2 * Math.PI / PERIOD;
    BETA = THREE.MathUtils.degToRad(ORB.beta_deg ?? 70);
    orbitHooks.forEach(f => f());
  }
  setOrbit('leo');
  // Sun's angle to the orbit plane on a date. Dawn-dusk SSO (ascending node at
  // 18:00 local time): sin(beta) = sin(i + declination), 58 to 82 degrees, so
  // the orbit normal (the drum's axis) stays 8 to 32 degrees from the Sun.
  function betaOn(ms) {
    if (ORB_KEY !== 'sso') return THREE.MathUtils.degToRad(ORB.beta_deg);
    const y = new Date(ms).getUTCFullYear(), eq = Date.UTC(y, 2, 20, 12);
    const dec = THREE.MathUtils.degToRad(23.44) * Math.sin(2 * Math.PI * (ms - eq) / (365.2422 * 86400000));
    return Math.asin(Math.sin(THREE.MathUtils.degToRad(ORB.inclination_deg) + dec));
  }

  // ---------- derived station numbers ----------
  const tunnelR = 0.75;
  const domeEndY = H.dome_depth_m * Math.sqrt(1 - (tunnelR / H.outer_radius_m) ** 2);
  const halfBarrel = H.barrel_length_m / 2;
  const totalLength = H.barrel_length_m + 2 * H.dome_depth_m + 2 * H.docking_port_length_m;
  const ri = H.inner_radius_m;
  const innerDome = H.dome_depth_m * (ri / H.outer_radius_m);
  const volume = Math.PI * ri * ri * H.barrel_length_m + 2 * (2 / 3) * Math.PI * ri * ri * innerDome;
  const dryMass = S.mass_budget_t.reduce((s, [, t]) => s + t, 0);

  // ---------- costs (station/costs.json: cited goals vs realistic near-term) ----------
  let costScenario = COSTS.default_scenario;
  function prices(sc = costScenario) {
    const c = COSTS.scenarios[sc], fuelShare = COSTS.fuel_share_of_transport;
    const perKgUp = c.launch_usd / COSTS.payload_per_launch_kg;              // transport cost per kg to orbit
    return {
      launch: c.launch_usd, launchFuel: c.launch_usd * fuelShare, launchVehicle: c.launch_usd * (1 - fuelShare),
      module: c.module_usd, seg: c.spoke_segment_usd, node: c.node_usd, tug: c.tug_usd,
      propKg: c.propellant_ground_usd_per_kg + perKgUp,                    // propellant delivered to orbit, per kg
      methaloxKg: methaloxGround + perKgUp,                                 // Starship's own propellant used in orbit (reboosts)
    };
  }
  // what a Starship flight really burns (station/launch.json): >5,000 t of methalox at bulk prices
  const methaloxGround = LAUNCH.starship.ch4_mass_share * LAUNCH.starship.ch4_usd_per_kg + (1 - LAUNCH.starship.ch4_mass_share) * LAUNCH.starship.lox_usd_per_kg;
  const flightPropUsd = LAUNCH.starship.stack_propellant_t * 1000 * methaloxGround;
  const money = v => v >= 1e12 ? `$${(v / 1e12).toFixed(2)} T` : v >= 1e9 ? `$${(v / 1e9).toFixed(2)} B` : `$${(v / 1e6).toFixed(v < 1e7 ? 1 : 0)} M`;

  // ---------- renderer, scene, camera ----------
  const canvas = document.getElementById('scene');
  // (no antialiasing on the canvas: the picture is drawn into a target and the last pass smooths its edges)
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  const MAX_PR = Math.min(window.devicePixelRatio || 1, 1.5);
  let pixelRatio = MAX_PR;
  renderer.setPixelRatio(pixelRatio);
  renderer.autoClear = false;
  // Everything is drawn in linear light, into a target; the last pass (waterPass) puts the water
  // shield's optics on it and gives it the ACES film curve and sRGB for the screen. (So every
  // material compiles once, the same for the target, the reflections' cube and a warm-up draw.)
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.info.autoReset = false;               // counted over the whole frame (the scene, the reflections, the pass), reset in frame()
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false; // re-rendered only when the Sun has moved
  renderer.localClippingEnabled = true;
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  // Two shadow maps for the one Sun while walking (see farSun under "lights"): a sharp one for the
  // 40 m round the walker and a coarse one for the town beyond. Both lights are the Sun, the same
  // colour and direction; each point takes its sunlight from one of them by its distance from the
  // eye, blending between 30 and 40 m, so the two always add up to one Sun. Every lit material gets
  // this from the shared lighting code; with one directional light (everywhere but walking) it is off.
  {
    const chunk = THREE.ShaderChunk.lights_fragment_begin;
    // (where a light's share is zero it is skipped altogether: its shadow map is not even read there)
    const patched = chunk.replace('IncidentLight directLight;', 'IncidentLight directLight;\nfloat cascNear = 1.0 - smoothstep( 30.0, 40.0, length( geometryPosition ) );')
      .replace(/(getDirectionalLightInfo\( directionalLight, directLight \);\n)([\s\S]*?#endif\n)(\t\tRE_Direct\([^\n]*\n)/,
        '$1\t\t#if NUM_DIR_LIGHTS == 2\n\t\tif ( ( ( UNROLLED_LOOP_INDEX == 0 ) ? cascNear : 1.0 - cascNear ) > 0.0 ) {\n\t\tdirectLight.color *= ( UNROLLED_LOOP_INDEX == 0 ) ? cascNear : 1.0 - cascNear;\n\t\t#endif\n'
        + '$2$3\t\t#if NUM_DIR_LIGHTS == 2\n\t\t}\n\t\t#endif\n');
    // the far map is read with four taps, blended (a soft edge of one texel, 0.34 m), not the near map's sixteen
    const farRead = patched.replace(/(getDirectionalLightInfo\( directionalLight, directLight \);\n[\s\S]*?)(\t\t#if defined\( USE_SHADOWMAP \) && \( UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS \))/,
      '$1\t\t#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS == 2 && UNROLLED_LOOP_INDEX == 1\n\t\tdirectionalLightShadow = directionalLightShadows[ i ];\n'
      + '\t\tdirectLight.color *= ( directLight.visible && receiveShadow ) ? getShadowFar( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, vDirectionalShadowCoord[ i ] ) : 1.0;\n'
      + '\t\t#elif defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS )');
    if (patched === chunk || !patched.includes('1.0 - cascNear ) > 0.0 ) {') || !farRead.includes('getShadowFar')) throw new Error('three.js lights chunk changed: shadow cascades not patched');
    THREE.ShaderChunk.lights_fragment_begin = farRead;
    THREE.ShaderChunk.shadowmap_pars_fragment += `
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS == 2
float getShadowFar( sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, vec4 shadowCoord ) {
	shadowCoord.xyz /= shadowCoord.w;
	shadowCoord.z += shadowBias;
	if ( shadowCoord.x < 0.0 || shadowCoord.x > 1.0 || shadowCoord.y < 0.0 || shadowCoord.y > 1.0 || shadowCoord.z > 1.0 ) return 1.0;
	vec2 t = shadowCoord.xy * shadowMapSize - 0.5, f = fract( t ), d = 1.0 / shadowMapSize, uv = ( floor( t ) + 0.5 ) * d;
	float s = mix( mix( texture2DCompare( shadowMap, uv, shadowCoord.z ), texture2DCompare( shadowMap, uv + vec2( d.x, 0.0 ), shadowCoord.z ), f.x ),
		mix( texture2DCompare( shadowMap, uv + vec2( 0.0, d.y ), shadowCoord.z ), texture2DCompare( shadowMap, uv + d, shadowCoord.z ), f.x ), f.y );
	return mix( 1.0 - shadowIntensity, 1.0, s );
}
#endif
`;
  }

  // Two passes instead of a logarithmic depth buffer: the far scene (Earth, sky)
  // with its own depth range, then the station on a cleared depth buffer.
  // The station is always in front of the Earth, so this is exact and keeps
  // early depth testing on.
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 6000);
  const bg = new THREE.Scene();
  const bgCamera = new THREE.PerspectiveCamera(45, 1, 1e4, 4e8);
  bgCamera.layers.enable(1);                     // the stars (layer 1): on screen, not in the reflections' cube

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

  // ---------- photo textures (vendor/textures: CC0 maps from ambientCG, inlined by build.py as TEX.<name>_<map>) ----------
  // A texture starts as one neutral pixel and is swapped for the photo when the
  // browser has decoded it (off the main thread, started with the first frame);
  // one is handed to the graphics card per frame, so nothing stalls.
  // A colour map is used as detail: it multiplies the surface's own colour, so
  // the per-instance tints stay, and it is divided by its own mean colour
  // (userData.k), so the average colour does not change and the far level of
  // detail, which has no photo detail, still matches.
  const photos = {}, photoQueue = [];
  let photoWanted = false;
  function photo(name, kind = 'color') {
    const key = name + '_' + (kind === 'normal' ? 'normalgl' : kind);
    if (photos[key]) return photos[key];
    const c = document.createElement('canvas'); c.width = c.height = 1;
    const g = c.getContext('2d'); g.fillStyle = kind === 'normal' ? '#8080ff' : '#ffffff'; g.fillRect(0, 0, 1, 1);
    const t = new THREE.Texture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = maxAniso;
    if (kind === 'color') t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    t.userData = { key, kind, k: new THREE.Vector3(1, 1, 1) };
    photoWanted = true;
    return (photos[key] = t);
  }
  function loadPhotos() {
    for (const t of Object.values(photos)) {
      if (t.userData.asked || typeof TEX === 'undefined' || !TEX[t.userData.key]) continue;
      t.userData.asked = true;
      const img = new Image();
      img.src = TEX[t.userData.key];
      img.decode().then(() => photoQueue.push([t, img])).catch(() => {});
    }
  }
  function applyPhoto() {
    const [t, img] = photoQueue.shift();
    if (t.userData.kind === 'color') {           // 1 / mean colour, in linear light
      const c = document.createElement('canvas'); c.width = c.height = 16;
      const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, 16, 16);
      const d = g.getImageData(0, 0, 16, 16).data, sum = [0, 0, 0];
      for (let i = 0; i < d.length; i += 4) for (let ch = 0; ch < 3; ch++) sum[ch] += (d[i + ch] / 255) ** 2.2;
      t.userData.k.set(...sum.map(v => 1 / Math.max(0.02, v / 256)));
    }
    t.dispose(); t.image = img; t.needsUpdate = true;
  }
  // Photo detail on a material. names: [texture, repeats per unit of uv] picked by `pick`
  // (a vertex-shader float: 0, 1, 2); uv: a vertex-shader vec2 (phL = the vertex in metres in the
  // object's own frame, phS = its scale, phWall = metres across and up the face it is on);
  // normal: strength of the matching normal maps (0 = none); mask: a fragment-shader float, 0
  // where the surface is something else (a window); gain: a fragment-shader factor;
  // extra: more textures, by uniform name.
  const PHOTO_VERT = `
#ifdef USE_INSTANCING
  vec3 phS = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
#else
  vec3 phS = vec3(1.0);
#endif
  vec3 phL = position * phS;
  vec2 phWall = abs(normal.y) > 0.9 ? phL.xz : (abs(normal.x) > abs(normal.z) ? phL.zy : phL.xy);`;
  function photoDetail(m, { names, uv = 'phWall', pick = '0.0', normal = 0, mask = '1.0', gain = '1.0', extra = {} }) {
    const prev = m.onBeforeCompile, pkey = m.customProgramCacheKey;
    const cols = names.map(([n]) => photo(n)), nrms = normal ? names.map(([n]) => photo(n, 'normal')) : [];
    if (normal) { m.normalMap = nrms[0]; m.normalScale = new THREE.Vector2(normal, normal); }
    const sel = (first, rest) => names.reduce((acc, [, rp], i) => i ? `mix(${acc}, ${rest(i, rp)}, step(${i - 0.5}, vPhPick))` : first(rp), '');
    const col = sel(rp => `texture2D(uPh0, vPhUv * ${rp.toFixed(4)}).rgb * uPhK0`, (i, rp) => `texture2D(uPh${i}, vPhUv * ${rp.toFixed(4)}).rgb * uPhK${i}`);
    const nrm = sel(rp => `texture2D(normalMap, vPhUv * ${rp.toFixed(4)}).xyz`, (i, rp) => `texture2D(uPhN${i}, vPhUv * ${rp.toFixed(4)}).xyz`);
    m.onBeforeCompile = (sh, r) => {
      prev.call(m, sh, r);
      cols.forEach((t, i) => { sh.uniforms['uPh' + i] = { value: t }; sh.uniforms['uPhK' + i] = { value: t.userData.k }; });
      nrms.forEach((t, i) => { if (i) sh.uniforms['uPhN' + i] = { value: t }; });
      for (const [u, t] of Object.entries(extra)) sh.uniforms[u] = { value: t };
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vPhUv;\nvarying float vPhPick;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>${PHOTO_VERT}
  vPhUv = ${uv};
  vPhPick = ${pick};
#ifdef USE_NORMALMAP
  vNormalMapUv = vPhUv;
#endif`);
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vPhUv;\nvarying float vPhPick;\n'
          + cols.map((t, i) => `uniform sampler2D uPh${i};\nuniform vec3 uPhK${i};\n`).join('') + nrms.map((t, i) => i ? `uniform sampler2D uPhN${i};\n` : '').join('')
          + Object.keys(extra).map(u => `uniform sampler2D ${u};\n`).join(''))
        .replace('#include <color_fragment>', `#include <color_fragment>
  float phMask = ${mask};
  diffuseColor.rgb *= mix(vec3(1.0), (${col}) * ${gain}, phMask);`);
      if (normal) sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_maps>', THREE.ShaderChunk.normal_fragment_maps
        .replace('texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0', `(${nrm}) * 2.0 - 1.0`).replace('mapN.xy *= normalScale;', 'mapN.xy *= normalScale * phMask;'));
    };
    m.customProgramCacheKey = () => pkey.call(m) + '+photo:' + JSON.stringify([names, uv, pick, normal, mask, gain, Object.keys(extra)]);
    return m;
  }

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
    solar: mat({ map: solarTex, roughness: 0.22, metalness: 0.35, side: THREE.DoubleSide }),
    radiator: mat({ map: radiatorTex, roughness: 0.45, metalness: 0.0, side: THREE.DoubleSide }),
    mmod: mat({ map: mmodTex, roughness: 0.92, metalness: 0.0, side: THREE.DoubleSide }),
    dome: mat({ map: domeTex, roughness: 0.92, metalness: 0.0, side: THREE.DoubleSide }),
    metal: mat({ color: 0x9ea4ab, roughness: 0.32, metalness: 0.85, side: THREE.DoubleSide }),
    darkMetal: mat({ color: 0x3c4148, roughness: 0.5, metalness: 0.7 }),
    seam: mat({ color: 0xb9bec4, roughness: 0.4, metalness: 0.75 }),
    glass: mat({ color: 0xbfd3e6, roughness: 0.03, metalness: 0.0, transparent: true, opacity: 0.14, depthWrite: false }),
    well: mat({ color: 0x8d949c, roughness: 0.45, metalness: 0.6, side: THREE.DoubleSide }),
    interior: mat({ color: 0xd5d9de, roughness: 0.8, metalness: 0.05, side: THREE.DoubleSide }),
    frame: mat({ color: 0xaab1ba, roughness: 0.38, metalness: 0.7 }),
    hatch: mat({ color: 0x7d858f, roughness: 0.5, metalness: 0.6, side: THREE.DoubleSide }),
  };

  M.glass.userData.mirrorGlass = true;           // the module's windows mirror the Earth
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
  function holeMaskAt(w, h, widthM, holes) {   // holes: [{ u, x, r }] in strip u and metres along the module
    const t = canvasTexture(w, h, (g) => {
      g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#000';
      for (const { u, x, r } of holes) {
        const v = 0.5 - x / L;
        g.beginPath();
        g.ellipse(u * w, (1 - v) * h, (r / widthM) * w, (r / L) * h, 0, 0, 2 * P);
        g.fill();
      }
    }, 1, 1);
    t.colorSpace = THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    return t;
  }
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
  M.interiorWall = mat({ color: 0xd5d9de, roughness: 0.8, metalness: 0.05, side: THREE.DoubleSide,
    alphaMap: holeMask(4096, 1024, 2 * P * ri, [0, 0.5, 1]), alphaTest: 0.5 });
  // the roof hatch of the spoke-tip modules (design 3): a 0.9 m opening in the
  // nadir (hub-facing) side, through the radiator strip and the inner wall
  const ROOF_R = 0.9;
  M.radiatorRoof = mat({ map: radiatorTex, roughness: 0.45, metalness: 0.0, side: THREE.DoubleSide,
    alphaMap: holeMaskAt(512, 1024, ro * 2 * P / 3, [{ u: 0.5, x: 0, r: ROOF_R }]), alphaTest: 0.5 });
  M.interiorWallRoof = mat({ color: 0xd5d9de, roughness: 0.8, metalness: 0.05, side: THREE.DoubleSide, alphaTest: 0.5,
    alphaMap: holeMaskAt(4096, 1024, 2 * P * ri, [0, 0.5, 1].flatMap(u => WIN_X.map(x => ({ u, x, r: WIN_R }))).concat([{ u: 0.75, x: 0, r: ROOF_R }])) });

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
  function buildModule(seg, portTilt = 0, roofPort = false) {
    const station = new THREE.Group();
    const add = (geo, material, parent = station) => addMesh(geo, material, parent);
    const s2 = Math.max(16, Math.round(seg * 2 / 3)), s3 = Math.max(16, Math.round(seg / 2));
    function strip(t0, tl, material) {
      // CylinderGeometry: x = r sin(theta), z = r cos(theta). After rotateZ(pi/2): y = r sin(theta), axis along x.
      return add(new THREE.CylinderGeometry(ro, ro, L, seg, 1, true, t0, tl).rotateZ(Math.PI / 2), material);
    }
    const P = Math.PI;
    strip(P / 6, 2 * P / 3, M.solar);          // zenith 120 deg
    strip(7 * P / 6, 2 * P / 3, roofPort ? M.radiatorRoof : M.radiator);   // nadir 120 deg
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
      // design 3 tilts each end port 7.5 degrees about the dome tip, toward -y (the hub side)
      const pivotX = portStart, w = new THREE.Group();
      w.position.x = sgn * pivotX; w.rotation.z = -sgn * portTilt;
      station.add(w); w.add(g);
      g.position.x = -sgn * pivotX;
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
    add(new THREE.CylinderGeometry(ri, ri, L, seg, 1, true).rotateZ(P / 2), roofPort ? M.interiorWallRoof : M.interiorWall);
    const nFrames = Math.round(L / H.frame_pitch_m);
    for (let i = 0; i <= nFrames; i++) {
      const fx = -halfBarrel + i * H.frame_pitch_m;
      if (roofPort && Math.abs(fx) < ROOF_R + 0.2) continue;   // the hatch collar carries these loads instead
      add(new THREE.TorusGeometry(ri - 0.06, 0.06, seg >= 96 ? 8 : 6, seg).rotateY(P / 2), M.frame).position.x = fx;
    }
    if (roofPort) {                              // lined well through the wall, a collar and an open hatch
      add(new THREE.CylinderGeometry(ROOF_R, ROOF_R, ro - ri + 0.1, s3, 1, true), M.well).position.y = -(ri + ro) / 2;
      add(new THREE.TorusGeometry(ROOF_R + 0.08, 0.08, 8, s3).rotateX(P / 2), M.frame).position.y = -ri + 0.06;
      const hinge = new THREE.Group();
      hinge.position.set(-ROOF_R, -ri + 0.12, 0);
      hinge.rotation.z = -1.75;                  // swung open into the cabin
      station.add(hinge);
      add(new THREE.CylinderGeometry(ROOF_R - 0.05, ROOF_R - 0.05, 0.08, s3).translate(ROOF_R - 0.05, 0, 0), M.hatch, hinge);
      add(new THREE.BoxGeometry(0.5, 0.06, 0.06).translate(ROOF_R, 0.08, 0), M.metal, hinge);   // handle
    }
    for (let k = 0; k < 24; k++) {
      const a = (k + 0.5) * 2 * P / 24;           // half a step off, so none crosses a window
      if (roofPort && Math.abs(a - 3 * P / 2) < 0.3) continue;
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
  // Two variants. Design 2: straight modules joined by spherical corner nodes
  // (spokes end at four nodes). Design 3: no nodes; each module's end ports are
  // tilted 7.5 degrees so modules dock straight to each other, and the spokes
  // end at side ports on four of the modules.
  function ringGeom(tilted) {
    const N = RING.modules, half = P / N, perArc = N / RING.spokes;
    const nodeR = tilted ? 0 : RING.node_radius_m;
    const side = tilted ? totalLength : totalLength + 2 * (nodeR - 0.25);   // ports dock slightly into each node
    const rv = side / (2 * Math.sin(half));                      // radius of the joints
    const rc = rv * Math.cos(half);                              // radius of each module's mid-axis
    const floorR = rc + ri;                                      // cabin floor radius
    const spokeEnd = tilted ? rc - ro : rv - nodeR;              // spokes end at a module's side port, or at a node
    const spokeLen = spokeEnd - ro;
    const spokeSegs = RING.spokes * Math.ceil(spokeLen / RING.spoke_segment_length_m);
    const launches = [
      ['modules', N],
      ['hub', RING.hub_modules],
      ['spokes', Math.ceil(spokeSegs / RING.spoke_segments_per_launch)],
    ];
    if (!tilted) launches.push(['nodes', Math.ceil(N / RING.nodes_per_launch)]);
    const nodeVol = (4 / 3) * P * (RING.node_radius_m - 0.1) ** 3;
    const spokeVol = P * (RING.spoke_radius_m - 0.1) ** 2 * spokeLen;
    return {
      tilted, N, perArc, half, rv, rc, floorR, spokeLen, spokeSegs, launches,
      spokeAngle: j => (j * perArc + (tilted ? 0.5 : 0)) * 2 * P / N,   // at node j*6, or at the middle of module j*6
      outerD: 2 * (rc + ro),
      launchTotal: launches.reduce((n, [, k]) => n + k, 0),
      mass: (N + RING.hub_modules) * dryMass + (tilted ? 0 : N * RING.node_mass_t) + spokeSegs * RING.spoke_segment_mass_t,
      volume: (N + RING.hub_modules) * volume + (tilted ? 0 : N * nodeVol) + RING.spokes * spokeVol,
      endSlopeDeg: THREE.MathUtils.radToDeg(Math.atan(halfBarrel / rc)),
    };
  }
  const RG = ringGeom(false), RG3 = ringGeom(true);
  function buildRing(rg) {
    const group = new THREE.Group();
    const spin = new THREE.Group();            // everything that rotates
    group.add(spin);
    const template = buildModule(48, rg.tilted ? rg.half : 0);   // lighter mesh: 25 copies are drawn
    // instance order = assembly order: hub first, then ring modules
    const place = [new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0))];
    // The ring grows as four arcs out from the spoke tips, so everything is
    // always attached. With nodes: a module added at an arc end brings the next
    // corner node and the last module of each arc closes it. Without nodes: the
    // four spoke-tip modules go first, then each arc fills in from both ends.
    const perArc = rg.perArc, fill = [];
    if (!rg.tilted) {
      for (let s2 = 0; s2 < perArc; s2++) for (let a = 0; a < RING.spokes; a++) {
        const left = s2 % 2 === 0, m = left ? s2 / 2 : perArc - 1 - (s2 - 1) / 2, k = a * perArc + m;
        fill.push({ k, node: s2 === perArc - 1 ? -1 : (left ? k + 1 : k) });
      }
    } else {
      for (let a = 0; a < RING.spokes; a++) fill.push({ k: a * perArc, node: -1, tipModule: true });
      for (let s2 = 0; s2 < perArc - 1; s2++) for (let a = 0; a < RING.spokes; a++) {
        const left = s2 % 2 === 0, m = left ? 1 + s2 / 2 : perArc - 1 - (s2 - 1) / 2;
        fill.push({ k: a * perArc + m, node: -1 });
      }
    }
    for (const f of fill) {
      const th = (f.k + 0.5) * 2 * P / rg.N, c = Math.cos(th), sn = Math.sin(th);
      const m4 = new THREE.Matrix4().makeBasis(new THREE.Vector3(sn, -c, 0), new THREE.Vector3(c, sn, 0), new THREE.Vector3(0, 0, 1));
      place.push(m4.setPosition(rg.rc * c, rg.rc * sn, 0));
    }
    const glow = [M.interior, M.interiorWall, M.interiorWallRoof, M.frame, M.hatch, M.well];
    function instancesOf(tpl, places) {        // one instanced draw per material
      return tpl.children.map(mesh => {
        const material = mesh.material.clone();
        if (glow.includes(mesh.material)) material.emissive = new THREE.Color(0x3a352c); // cabin lights, without 25 point lights
        material.clipShadows = true;
        stationMats.push(material);
        const inst = new THREE.InstancedMesh(mesh.geometry, material, Math.max(1, places.length));
        places.forEach((m4, i) => inst.setMatrixAt(i, m4));
        inst.count = places.length;
        inst.castShadow = mesh.castShadow; inst.receiveShadow = true;
        inst.computeBoundingSphere();
        spin.add(inst);
        return inst;
      });
    }
    // design 3's spoke-tip modules are a variant with a roof hatch where the spoke docks
    const isTip = i => i > 0 && fill[i - 1].tipModule;
    const tipTemplate = rg.tilted ? buildModule(48, rg.half, true) : null;
    const modInsts = instancesOf(template, place.filter((m4, i) => !isTip(i)));
    const tipInsts = tipTemplate ? instancesOf(tipTemplate, place.filter((m4, i) => isTip(i))) : [];
    // corner nodes (design 2 only), the four at the spoke tips first
    const nodeOrder = rg.tilted ? [] : [...Array(RING.spokes).keys()].map(a => a * perArc).concat(fill.filter(f => f.node >= 0).map(f => f.node));
    const nodeAt = k => new THREE.Matrix4().makeRotationZ(k * 2 * P / rg.N - P / 2)   // local +y radial (for the approach)
      .setPosition(rg.rv * Math.cos(k * 2 * P / rg.N), rg.rv * Math.sin(k * 2 * P / rg.N), 0);
    const nodePlace = nodeOrder.map(nodeAt);
    const nodeGeo = new THREE.SphereGeometry(RING.node_radius_m, 32, 16);
    const nodeMat = mat({ map: domeTex, roughness: 0.92, metalness: 0 });
    const nodeInst = new THREE.InstancedMesh(nodeGeo, nodeMat, Math.max(1, nodePlace.length));
    nodePlace.forEach((m4, i) => nodeInst.setMatrixAt(i, m4));
    nodeInst.count = nodePlace.length;
    nodeInst.castShadow = nodeInst.receiveShadow = true;
    nodeInst.computeBoundingSphere();
    spin.add(nodeInst);
    // spoke segments; the innermost segment of every spoke first, so all four grow together
    const nSeg = Math.ceil(rg.spokeLen / RING.spoke_segment_length_m), segLen = rg.spokeLen / nSeg;
    const segTube = new THREE.CylinderGeometry(RING.spoke_radius_m, RING.spoke_radius_m, segLen, 32, 1, true);
    const segJoint = new THREE.TorusGeometry(RING.spoke_radius_m + 0.02, 0.06, 8, 32).rotateX(P / 2).translate(0, -segLen / 2, 0);
    const spokeMat = mat({ color: 0xe4dfd4, roughness: 0.9, metalness: 0, side: THREE.DoubleSide });
    const segPlace = [];
    for (let sI = 0; sI < nSeg; sI++) for (let j = 0; j < RING.spokes; j++) {
      segPlace.push(new THREE.Matrix4().makeRotationZ(rg.spokeAngle(j) - P / 2)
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
    let sidePorts = null;
    if (rg.tilted) {                              // side ports where the spokes meet the spoke-tip modules
      sidePorts = new THREE.Group();
      for (let j = 0; j < RING.spokes; j++) {
        const g = new THREE.Group();
        g.rotation.z = rg.spokeAngle(j) - P / 2;
        sidePorts.add(g);
        addMesh(new THREE.CylinderGeometry(1.25, 1.25, 0.5, 32), M.darkMetal, g).position.y = rg.rc - ro - 0.1;
        addMesh(new THREE.TorusGeometry(1.15, 0.08, 8, 32).rotateX(P / 2), M.metal, g).position.y = rg.rc - ro - 0.35;
      }
      mergeByMaterial(sidePorts);
      spin.add(sidePorts);
    }
    // one crew member standing on the floor of ring module 0, head toward the hub
    const crewHolder = new THREE.Group();
    crewHolder.matrixAutoUpdate = false;
    crewHolder.matrix.copy(place[1 + fill.findIndex(f => f.k === 0)]);
    const person = makeHuman('stand');
    const z = -0.6;
    person.rotation.z = P;
    person.position.set(1.0, Math.sqrt(ri * ri - z * z) - 0.93, z);
    crewHolder.add(person);
    spin.add(crewHolder);
    return { rg, group, spin, template, tipTemplate, tipInsts, place, fill, nodeOrder, modInsts, nodeInst, nodePlace, nodeGeo, nodeMat,
      segInsts, segPlace, segTube, segJoint, spokeMat, crewHolder, sidePorts };
  }

  // ---------- design 4: the gravity drum ----------
  // A wide cylinder spinning about its axis (z), built from repeating 100 m
  // sections. Each section is a single-storey city (station/city.json: a strip
  // 1,407 m around x 100 m across, wrapped round the floor) under its own glass
  // barrel vault, 30 m high, that comes down to the floor at the section edges.
  // The floor is the outer hull, 8 m x 16.7 m panels flat-packed in a Starship
  // bay. A hub runs along the axis; in every section six lift shafts (spokes)
  // come down to the lift plazas at each side of the strip.
  // Two drums share this code: design 4 (station/drum.json + city.json) and
  // design 5 (drum5.json + city5.json). useDrum() points the globals below at
  // one of them; only one drum is on screen at a time, and the caches are per drum.
  const DRUM_KITS = { drum: { DR: DRUM, CT: CITY }, drum5: { DR: DRUM5, CT: CITY5 } };
  let DKEY = null, DR, DV, DC, CT, CITY_L, CITY_W, CITY_NB, CITY_TYPES, SPOKES, SPIN_W;
  function useDrum(key) {
    if (key === DKEY) return;
    DKEY = key; ({ DR, CT } = DRUM_KITS[key]); DV = DR.vault; DC = DR.city;
    CITY_L = CT.strip.length_m; CITY_W = CT.strip.width_m; CITY_NB = CT.layout.neighbourhood_length_m;
    CITY_TYPES = Object.keys(CT.types); SPOKES = DR.spokes_per_section_end; SPIN_W = DR.spin_rpm * 2 * Math.PI / 60;
  }
  useDrum('drum');
  // The glass vault: one arch per 100 m section (design 4), or one arch over the
  // whole drum (design 5, "spans_drum"), as wide as the drum is long. A half
  // circle has the smallest radius for its span, so the least cable tension.
  function vaultOf(n) {
    const span = DV.spans_drum ? n * DR.section_length_m : DR.section_length_m;
    const rise = DV.shape === 'semicircle' ? span / 2 : DV.rise_m;
    const r = (span / 2) ** 2 / (2 * rise) + rise / 2, phi = Math.asin(Math.min(1, span / 2 / r));
    const area = r * r / 2 * (2 * phi - Math.sin(2 * phi));                     // the arch's cross-section above the floor
    const hc = 4 * r * Math.sin(phi) ** 3 / (3 * (2 * phi - Math.sin(2 * phi))) - (r - rise);   // its centroid's height
    const arches = DV.spans_drum ? 1 : n, R0 = DR.radius_m;
    const volume = arches * area * 2 * P * (R0 - hc), rhoAir = DR.atmosphere_kpa * 1000 * 0.0291 / (8.314 * 293);
    return { span, rise, r, phi, arches, area, volume, airT: volume * rhoAir / 1000, arc: 2 * r * phi,
      tension: DR.atmosphere_kpa * 1000 * r, pt: ph => ({ z: span / 2 + r * Math.sin(ph), h: r * Math.cos(ph) - (r - rise) }) };
  }
  const GREEN = new Set(['park', 'lawn', 'allot', 'housing']);   // housing land is mostly gardens and front yards
  // ---------- the procedural city (station/city.json, made by plan/make_city.py) ----------
  // Each 100 m section has its own strip: land use as drawing operations
  // (rectangles, paths with a width, ellipses) rasterised here on the same
  // 0.5 m grid with the same rules as the generator, so both agree; gentle
  // terrain; sunken plazas, terraces, stairs, ramps, walls and hills; every
  // house and tree. Heights are metres above the floor deck.
  const CELL = 0.5;
  const strip = sec => CT.strips[sec % CT.strips.length];
  function terrainAt(x, z, sec) {
    const T = CT.terrain, k2 = 2 * P / CITY_L;
    let v = T.off;
    for (const [k, a, p] of T.x) v += a * Math.sin(k2 * k * x + p);
    const zs = Math.sin(P * Math.min(CITY_W, Math.max(0, z)) / CITY_W);
    if (zs > 0) for (const [k, a, p] of T.z[sec % T.z.length]) v += zs * a * Math.sin(k2 * k * x + p);
    return v;
  }
  const wrapX = x => ((x % CITY_L) + CITY_L) % CITY_L;
  const inRect = (f, x, z) => {                 // x already wrapped; features may straddle x = 0
    if (z < f.z0 || z > f.z1) return false;
    return (x >= f.x0 && x <= f.x1) || (x - CITY_L >= f.x0 && x - CITY_L <= f.x1) || (x + CITY_L >= f.x0 && x + CITY_L <= f.x1);
  };
  const along = (f, x, z) => {                  // 0 at the low end of a stair or ramp, 1 at the top
    const xx = x < f.x0 - 1 ? x + CITY_L : x > f.x1 + 1 ? x - CITY_L : x;
    const u = f.ax === 'z' ? (z - f.z0) / (f.z1 - f.z0) : (xx - f.x0) / (f.x1 - f.x0);
    return Math.min(1, Math.max(0, f.top === 'z1' || f.top === 'x1' ? u : 1 - u));
  };
  // level offset at a point: stairs and ramps blend between their levels, plazas and terraces are flat
  function featureDh(L, x, z) {
    const b = L.bins[Math.floor(x / 10) % L.bins.length];
    for (const f of b.slopes) if (inRect(f, x, z)) return f.dh0 + (f.dh1 - f.dh0) * along(f, x, z);
    for (const f of b.levels) if (inRect(f, x, z)) return f.dh;
    return 0;
  }
  function moundAt(L, x, z) {
    let v = 0;
    for (const m of L.bins[Math.floor(x / 10) % L.bins.length].mounds) {
      const dx = Math.abs(x - m.x) > CITY_L / 2 ? CITY_L - Math.abs(x - m.x) : x - m.x, d = Math.hypot(dx, z - m.z);
      if (d < m.r) v = Math.max(v, m.h * Math.cos(P * d / (2 * m.r)) ** 2);
    }
    return v;
  }
  function groundAt(sec, x, z) {               // the walking surface
    const L = cityLayout(sec), xw = wrapX(x);
    return terrainAt(xw, z, sec) + featureDh(L, xw, z) + moundAt(L, xw, z);
  }
  // the city on a 0.5 m grid per section: land use, which named zone, the level
  // feature, ground tiles (merged up to 8 m, never across a level change), halls,
  // and a grid of where a walker cannot go (buildings, trunks, water, lift shafts)
  const cityCache = {};
  function cityLayout(sec = 0) {
    const key = DKEY + ':' + (sec % CT.strips.length);
    if (cityCache[key]) return cityCache[key];
    const S = strip(sec);
    const NX = Math.round(CITY_L / CELL), NZ = Math.round(CITY_W / CELL), cx = CITY_L / NX, cz = CITY_W / NZ;
    const grid = new Uint8Array(NX * NZ).fill(CITY_TYPES.indexOf('park')), zoneOf = new Int16Array(NX * NZ).fill(-1);
    const lvl = new Int16Array(NX * NZ).fill(-1);
    const cell = (i, j) => j * NX + ((i % NX) + NX) % NX;
    const segDist = (px, pz, ax, az, bx, bz) => { const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1e-9;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / L2)), ex = px - ax - t * dx, ez = pz - az - t * dz; return Math.sqrt(ex * ex + ez * ez); };   // (Math.hypot is several times slower, and this runs a few million times)
    S.ops.forEach((op, oi) => {
      const t = CITY_TYPES.indexOf(op.t), nm = op.n ? oi : -1;
      const put = (i, j) => { const k = cell(i, j); grid[k] = t; zoneOf[k] = nm; };
      if (op.k === 'r') {
        const i0 = Math.round(op.x0 / cx), i1 = Math.round(op.x1 / cx), j0 = Math.max(0, Math.round(op.z0 / cz)), j1 = Math.min(NZ, Math.round(op.z1 / cz));
        for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) put(i, j);
      } else if (op.k === 'e') {
        for (let j = Math.max(0, Math.floor((op.z - op.rz) / cz)); j <= Math.min(NZ - 1, Math.floor((op.z + op.rz) / cz)); j++)
          for (let i = Math.floor((op.x - op.rx) / cx); i <= Math.floor((op.x + op.rx) / cx); i++)
            if ((((i + 0.5) * cx - op.x) / op.rx) ** 2 + (((j + 0.5) * cz - op.z) / op.rz) ** 2 <= 1) put(i, j);
      } else {
        const hw = op.w / 2;
        for (let s = 0; s + 1 < op.pts.length; s++) {
          const [ax, az] = op.pts[s], [bx, bz] = op.pts[s + 1];
          for (let j = Math.max(0, Math.floor((Math.min(az, bz) - hw) / cz)); j <= Math.min(NZ - 1, Math.floor((Math.max(az, bz) + hw) / cz)); j++)
            for (let i = Math.floor((Math.min(ax, bx) - hw) / cx); i <= Math.floor((Math.max(ax, bx) + hw) / cx); i++)
              if (segDist((i + 0.5) * cx, (j + 0.5) * cz, ax, az, bx, bz) <= hw) put(i, j);
        }
      }
    });
    // features: flat levels, then stairs and ramps on top (ids: level k, 1000 + stair, 2000 + ramp)
    const stamp = (f, id) => {
      for (let j = Math.max(0, Math.round(f.z0 / cz)); j < Math.min(NZ, Math.round(f.z1 / cz)); j++)
        for (let i = Math.round(f.x0 / cx); i < Math.round(f.x1 / cx); i++) lvl[cell(i, j)] = id;
    };
    S.levels.forEach((f, k) => stamp(f, k));
    S.stairs.forEach((f, k) => stamp(f, 1000 + k));
    S.ramps.forEach((f, k) => stamp(f, 2000 + k));
    const used = new Uint8Array(NX * NZ), tiles = [], maxI = Math.round(DC.tile_max_m / cx);
    for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
      const k = j * NX + i;
      if (used[k] || lvl[k] >= 1000) continue;  // stairs and ramps are their own geometry
      const t = grid[k], l = lvl[k];
      let w = 1, h = 1;
      while (i + w < NX && w < maxI && !used[k + w] && grid[k + w] === t && lvl[k + w] === l) w++;
      grow: while (j + h < NZ && h < maxI) { const r = (j + h) * NX + i; for (let q = 0; q < w; q++) if (used[r + q] || grid[r + q] !== t || lvl[r + q] !== l) break grow; h++; }
      for (let jj = j; jj < j + h; jj++) used.fill(1, jj * NX + i, jj * NX + i + w);
      tiles.push({ type: CITY_TYPES[t], x0: i * cx, x1: (i + w) * cx, z0: j * cz, z1: (j + h) * cz, dh: l >= 0 ? S.levels[l].dh : 0 });
    }
    const halls = [];
    for (const op of S.ops) if (op.k === 'r' && (op.t === 'centre' || op.t === 'utility')) {
      const ins = op.inset ?? DC.building_inset_m, x0 = op.x0 + ins, x1 = op.x1 - ins;
      if (x1 - x0 < 2 || op.z1 - op.z0 - 2 * ins < 2) continue;
      const nC = Math.max(1, Math.round((x1 - x0) / DC.building_chunk_m)), w = (x1 - x0) / nC;
      for (let c = 0; c < nC; c++) halls.push({ kind: op.t, name: op.n, x0: x0 + c * w, x1: x0 + (c + 1) * w, z0: op.z0 + ins, z1: op.z1 - ins });
    }
    // features binned every 10 m along the circumference, for fast height lookups
    const bins = Array.from({ length: Math.ceil(CITY_L / 10) }, () => ({ slopes: [], levels: [], mounds: [] }));
    const binAdd = (list, f, x0, x1) => { for (let b = Math.floor(x0 / 10); b <= Math.floor(x1 / 10); b++) bins[((b % bins.length) + bins.length) % bins.length][list].push(f); };
    S.stairs.forEach(f => binAdd('slopes', f, f.x0, f.x1));
    S.ramps.forEach(f => binAdd('slopes', f, f.x0, f.x1));
    S.levels.forEach(f => binAdd('levels', f, f.x0, f.x1));
    S.mounds.forEach(m => binAdd('mounds', m, m.x - m.r, m.x + m.r));
    const blocked = new Uint8Array(NX * NZ);
    const block = (x0, x1, z0, z1) => {
      for (let j = Math.max(0, Math.floor(z0 / cz)); j < Math.min(NZ, Math.ceil(z1 / cz)); j++)
        for (let i = Math.floor(x0 / cx); i < Math.ceil(x1 / cx); i++) blocked[cell(i, j)] = 1;
    };
    const blockBox = (x, z, rot, w, d) => {     // a rotated footprint
      const c = Math.cos(rot), s = Math.sin(rot), r = Math.hypot(w, d) / 2 + 0.3;
      for (let j = Math.max(0, Math.floor((z - r) / cz)); j < Math.min(NZ, Math.ceil((z + r) / cz)); j++)
        for (let i = Math.floor((x - r) / cx); i < Math.ceil((x + r) / cx); i++) {
          const px = (i + 0.5) * cx - x, pz = (j + 0.5) * cz - z, u = px * c - pz * s, v = px * s + pz * c;
          if (Math.abs(u) <= w / 2 + 0.25 && Math.abs(v) <= d / 2 + 0.25) blocked[cell(i, j)] = 1;
        }
    };
    for (const h of S.houses) {
      blockBox(h.x, h.z, h.rot, h.w, h.d);
      if (h.wing) { const c = Math.cos(h.rot), s = Math.sin(h.rot), [ox, oz, ww, wd] = h.wing; blockBox(h.x + ox * c + oz * s, h.z - ox * s + oz * c, h.rot, ww, wd); }
    }
    halls.forEach(b => block(b.x0 - 0.2, b.x1 + 0.2, b.z0 - 0.2, b.z1 + 0.2));
    S.landings.forEach(l => block(l.x - DR.spoke_radius_m - 0.3, l.x + DR.spoke_radius_m + 0.3, l.z - DR.spoke_radius_m - 0.3, l.z + DR.spoke_radius_m + 0.3));
    S.trees.forEach(tr => block(tr.x - 0.35, tr.x + 0.35, tr.z - 0.35, tr.z + 0.35));
    const water = CITY_TYPES.indexOf('water');
    for (let k = 0; k < grid.length; k++) if (grid[k] === water) blocked[k] = 1;
    const cellAt = (x, z) => cell(Math.floor(x / cx), Math.min(NZ - 1, Math.max(0, Math.floor(z / cz))));
    return (cityCache[key] = { S, NX, NZ, cx, cz, grid, zoneOf, lvl, tiles, halls, blocked, cellAt, bins });
  }
  // every part of a drum of n sections, in build order, as plain numbers
  // (placement and mass); buildDrum turns them into instances, drumGeom
  // weighs them and packs them into launches, the timeline flies them
  const specCache = {};
  const perSecEarly = (n, fn) => [...Array(n).keys()].flatMap(fn);
  const NB_OF = x => Math.floor(wrapX(x) / CITY_NB);     // the neighbourhood (level of detail chunk) a point is in
  function drumSpecs(n) {
    if (specCache[DKEY + n]) return specCache[DKEY + n];
    const R = DR.radius_m, len = n * DR.section_length_m;
    const secZ = s => -len / 2 + s * DR.section_length_m;           // world z of a section's edge (city z = 0)
    const T = {};
    const add = (type, cap, items) => { T[type] = { cap, items }; };
    const RIM = DR.hub_link === 'rim';
    if (!RIM) {
      // hub: 16 m segments along the axis, built from the middle outwards
      const hubLen = len + 60, nHub = Math.ceil(hubLen / 16), hubSeg = hubLen / nHub;
      add('hub', 12, [...Array(nHub).keys()].sort((a, b) => Math.abs(a - (nHub - 1) / 2) - Math.abs(b - (nHub - 1) / 2))
        .map(i => ({ z: -hubLen / 2 + (i + 0.5) * hubSeg, len: hubSeg, mass: 40 })));
      // spokes: lift shafts from the hub down to the lift plazas, innermost segments first
      const spokeLen = R - DR.hub_radius_m, nSpk = Math.ceil(spokeLen / 14.5), spkSeg = spokeLen / nSpk;
      const spkMass = spkSeg * 2 * P * DR.spoke_radius_m * 40 / 1000;
      const spokes = [];
      for (let s2 = 0; s2 < nSpk; s2++) for (let sec = 0; sec < n; sec++) for (const l of strip(sec).landings)
        spokes.push({ a: l.x / R, z: secZ(sec) + l.z, r: DR.hub_radius_m + (s2 + 0.5) * spkSeg, len: spkSeg, mass: spkMass });
      add('spoke', 12, spokes);
    } else {
      // no hub and no spokes: ships are caught by cradles on the outside of the rim, spread round for balance
      const B = DR.rim_berths;
      add('berth', 1, [...Array(B.count).keys()].map(k => ({ a: (k + 0.25) * 2 * P / B.count, z: 0, mass: B.cradle_t + B.tank_t })));
    }
    // floor = outer hull: rings of panels from the middle of the drum outwards
    const panelsAround = Math.round(2 * P * R / DR.panel_width_m), panelRings = Math.round(DR.section_length_m / DR.panel_length_m);
    const plen = DR.section_length_m / panelRings, dA = 2 * P / panelsAround;
    const floorMass = 2 * P * R / panelsAround * plen * (DR.hull.outer_kg_m2 + DR.hull.floor_deck_kg_m2) / 1000;
    const rowsZ = [...Array(panelRings * n).keys()].map(i => -len / 2 + (i + 0.5) * plen).sort((a, b) => Math.abs(a) - Math.abs(b));
    // glass floor viewpoints (city zones of type 'view', section 1): exactly one hull panel each, glass instead of hull
    const views = strip(0).ops.filter(op => op.t === 'view').map(op => ({
      k: ((Math.round((op.x0 + op.x1) / 2 / (2 * P * R / panelsAround)) % panelsAround) + panelsAround) % panelsAround,
      row: Math.floor((op.z0 + op.z1) / 2 / plen) }));
    const isView = (k, z) => { const row = Math.round((z + len / 2) / plen - 0.5); return views.some(v => v.k === k && v.row === row); };
    const floor = [];
    for (const z of rowsZ) for (let k = 0; k < panelsAround; k++) if (!isView(k, z)) floor.push({ a: k * dA, z, mass: floorMass });
    add('floor', 12, floor);
    add('window', 1, views.map(v => ({ sec: 0, a: v.k * dA, z: secZ(0) + (v.row + 0.5) * plen,
      mass: 2 * P * R / panelsAround * plen * (DV.glass_kg_m2 + 60) / 1000 })));
    // the city, section by section
    const perSec = (fn) => { const out = []; for (let sec = 0; sec < n; sec++) fn(sec, out); return out; };
    const fill = DC.fill_kg_m3;                    // lightweight fill under the terrain (EPS geofoam)
    const tileOf = (sec, t, kg) => { const xc = (t.x0 + t.x1) / 2, zc = (t.z0 + t.z1) / 2, a = (t.x1 - t.x0) * (t.z1 - t.z0),
      top = terrainAt(xc, zc, sec) + t.dh;
      return { sec, z0w: secZ(sec), x0: t.x0, x1: t.x1, z0: t.z0, z1: t.z1, type: t.type, dh: t.dh, top, nb: NB_OF(xc),
        mass: a * (kg + Math.max(0, top) * fill) / 1000 }; };
    const tilesOf = pred => (sec, out) => cityLayout(sec).tiles.forEach(t => { if (pred(t.type)) out.push(t); });
    add('paving', 1000, perSec((sec, out) => cityLayout(sec).tiles.forEach(t => { if (!GREEN.has(t.type) && t.type !== 'water' && t.type !== 'view') out.push(tileOf(sec, t, DC.paving_kg_m2)); })));
    add('soil', 1000, perSec((sec, out) => cityLayout(sec).tiles.forEach(t => { if (GREEN.has(t.type)) out.push(tileOf(sec, t, DC.soil_kg_m2)); })));
    add('water', 1000, perSec((sec, out) => cityLayout(sec).tiles.forEach(t => { if (t.type === 'water') out.push(tileOf(sec, t, DC.pond_kg_m2)); })));
    add('mound', 6, perSec((sec, out) => strip(sec).mounds.forEach(m => out.push({ sec, z0w: secZ(sec), ...m, nb: NB_OF(m.x),
      base: terrainAt(m.x, m.z, sec), mass: (P * m.r * m.r * m.h * 0.5 * fill + P * m.r * m.r * DC.soil_kg_m2) / 1000 }))));
    const wallMass = w => Math.hypot(w.x1 - w.x0, w.z1 - w.z0) * (w.hi - w.lo + 0.4) * DC.wall_kg_m2 / 1000;
    add('wall', 20, perSec((sec, out) => strip(sec).walls.forEach(w => out.push({ sec, z0w: secZ(sec), ...w, nb: NB_OF((w.x0 + w.x1) / 2),
      base: terrainAt((w.x0 + w.x1) / 2, (w.z0 + w.z1) / 2, sec), rail: w.rail || w.hi - w.lo >= 0.5, mass: wallMass(w) }))));
    add('step', 40, perSec((sec, out) => strip(sec).stairs.forEach(f => { for (let i = 0; i < f.n; i++) out.push({ sec, z0w: secZ(sec), f, i,
      nb: NB_OF((f.x0 + f.x1) / 2), base: terrainAt((f.x0 + f.x1) / 2, (f.z0 + f.z1) / 2, sec), mass: (f.x1 - f.x0) * (f.z1 - f.z0) / f.n * 0.25 }); })));
    add('ramp', 12, perSec((sec, out) => strip(sec).ramps.forEach(f => out.push({ sec, z0w: secZ(sec), f, nb: NB_OF((f.x0 + f.x1) / 2),
      base: terrainAt((f.x0 + f.x1) / 2, (f.z0 + f.z1) / 2, sec), mass: (f.x1 - f.x0) * (f.z1 - f.z0) * 0.3 }))));
    add('hall', 12, perSec((sec, out) => cityLayout(sec).halls.forEach(b => out.push({ sec, z0w: secZ(sec), ...b, nb: NB_OF((b.x0 + b.x1) / 2),
      base: groundAt(sec, (b.x0 + b.x1) / 2, (b.z0 + b.z1) / 2),
      mass: (b.x1 - b.x0) * (b.z1 - b.z0) * (b.kind === 'utility' ? DC.utility_kg_m2 : DC.centre_kg_m2) / 1000 }))));
    add('house', DC.houses_per_launch, perSec((sec, out) => strip(sec).houses.forEach(h => out.push({ sec, z0w: secZ(sec), ...h, nb: NB_OF(h.x),
      base: groundAt(sec, h.x, h.z), mass: (h.w * h.d + (h.wing ? h.wing[2] * h.wing[3] : 0)) * DC.house_kg_per_m2_floor / 1000 }))));
    // the glass vault: one pane per item, 2.5 m around the drum between two cables, up to 16 m along the arch
    const VT = vaultOf(n), rows = Math.max(1, Math.round(VT.arc / DV.pane_m[1]));
    const bays = Math.round(2 * P * R / DV.cable_spacing_m), dPhi = 2 * VT.phi / rows;
    const rowsUp = [...Array(rows).keys()].sort((a, b) => Math.abs(a - (rows - 1) / 2) - Math.abs(b - (rows - 1) / 2)).reverse();
    const vault = [];
    for (const row of rowsUp) for (let sec = 0; sec < VT.arches; sec++) for (let k = 0; k < bays; k++) {
      const p0 = VT.pt(-VT.phi + row * dPhi), p1 = VT.pt(-VT.phi + (row + 1) * dPhi);
      const L = Math.hypot(p1.z - p0.z, p1.h - p0.h), hm = (p0.h + p1.h) / 2, w = 2 * P * (R - hm) / bays;
      vault.push({ sec, a: (k + 0.5) * 2 * P / bays, zm: -len / 2 + sec * VT.span + (p0.z + p1.z) / 2, hm, L, w,
        dz: (p1.z - p0.z) / L, dh: (p1.h - p0.h) / L, mass: w * L * (DV.glass_kg_m2 + DV.frames_kg_m2 + DV.cables_kg_m2) / 1000 });
    }
    add('vault', DV.panels_per_launch, vault);
    // trees: planted after spin-up (not flown by the tugs)
    add('tree', 60, perSec((sec, out) => strip(sec).trees.forEach(tr => out.push({ sec, z0w: secZ(sec), ...tr, nb: NB_OF(tr.x),
      base: groundAt(sec, tr.x, tr.z), mass: DC.tree_t }))));
    // street furniture along the promenade and park paths, hedges or fences in front of houses,
    // bushes in parks and front yards, flower beds on the squares (seeded, the same every time)
    const promZ = x => CITY_W / 2 + (CT.promenade || []).reduce((v, [k, a, p]) => v + a * Math.sin(2 * P * k * x / CITY_L + p), 0);
    const furn = [], grn = [];
    for (let sec = 0; sec < n; sec++) {
      const S = strip(sec), z0w = secZ(sec), rnd = seeded(sec * 131 + 7), L = cityLayout(sec);
      const put = (list, it) => { if (it.z < 1 || it.z > CITY_W - 1) return; const x = wrapX(it.x);
        list.push({ sec, z0w, nb: NB_OF(x), ...it, x, base: groundAt(sec, x, it.z), mass: 0.1 }); };
      const free = (x, z) => { const k = L.cellAt(wrapX(x), z); return !L.blocked[k] && L.lvl[k] < 1000; };
      for (let x = 5, i = 0; x < CITY_L; x += 24, i++) {
        const zp = promZ(x), ang = Math.atan2(promZ(x + 1) - promZ(x - 1), 2);
        for (const sd of [-1, 1]) {
          put(furn, { kind: 'lamp', x, z: zp + sd * 7.6, rot: -ang + (sd > 0 ? P : 0) });
          if (i % 2 === 0) { put(furn, { kind: 'bench', x: x + 9, z: zp + sd * 4.5, rot: -ang + (sd > 0 ? 0 : P) }); put(furn, { kind: 'bin', x: x + 10.6, z: zp + sd * 4.4, rot: 0 }); }
        }
      }
      for (const op of S.ops) {
        if (op.k === 'p' && op.n && / path$/.test(op.n) && !/Green lane/.test(op.n)) {        // park paths: a bench now and then
          for (let q = 1; q < op.pts.length - 1; q += 3) {
            const [ax, az] = op.pts[q], [bx, bz] = op.pts[q + 1], ang = Math.atan2(bz - az, bx - ax), sd = rnd() < 0.5 ? -1 : 1;
            const x = ax - Math.sin(ang) * sd * 1.9, z = az + Math.cos(ang) * sd * 1.9;
            if (free(x, z)) put(furn, { kind: 'bench', x, z, rot: -ang + (sd > 0 ? 0 : P) });
          }
        }
        if (op.k === 'r' && op.t === 'park') {                                            // bushes in parks, near the edges
          const nB = Math.floor((op.x1 - op.x0) * (op.z1 - op.z0) / 160);
          for (let q = 0; q < nB; q++) {
            const edge = rnd() < 0.7, x = op.x0 + 1.5 + rnd() * (op.x1 - op.x0 - 3);
            const z = edge ? (rnd() < 0.5 ? op.z0 + 1.2 + rnd() * 2 : op.z1 - 1.2 - rnd() * 2) : op.z0 + 2 + rnd() * (op.z1 - op.z0 - 4);
            if (free(x, z) && CITY_TYPES[L.grid[L.cellAt(wrapX(x), z)]] === 'park') put(grn, { kind: 'bush', x, z, rot: rnd() * 6.28, s: 0.7 + rnd() * 0.9 });
          }
        }
        if (op.k === 'r' && op.t === 'plaza') {                                           // flower beds and benches on the squares
          const cx = (op.x0 + op.x1) / 2, cz = (op.z0 + op.z1) / 2;
          for (const sd of [-1, 1]) {
            const x = cx + sd * (op.x1 - op.x0) * 0.3;
            if (free(x, cz)) put(grn, { kind: 'flower', x, z: cz, rot: 0, len: 2.4 });
            if (free(x, cz + 1.6)) put(furn, { kind: 'bench', x, z: cz + 1.6, rot: P });
          }
        }
      }
      for (const h of S.houses) {                                                         // the front line: a hedge or a fence, a gap at the door
        const sn = Math.sin(h.rot), cs = Math.cos(h.rot), fd = h.d / 2 + 1.3, kind = rnd() < 0.6 ? 'hedge' : 'fence';
        const fx = h.x - sn * fd, fz = h.z - cs * fd, half = (h.w + 0.6 - 1.4) / 4;
        for (const sd of [-1, 1]) {
          const ox = cs * sd * (0.7 + half), oz = -sn * sd * (0.7 + half);
          if (free(fx + ox, fz + oz)) put(grn, { kind, x: fx + ox, z: fz + oz, rot: h.rot, len: half * 2 });
        }
        if (rnd() < 0.5) { const bx = h.x - sn * (h.d / 2 + 0.7) + cs * (rnd() - 0.5) * h.w * 0.6, bz = h.z - cs * (h.d / 2 + 0.7) - sn * (rnd() - 0.5) * h.w * 0.6;
          if (free(bx, bz)) put(grn, rnd() < 0.5 ? { kind: 'bush', x: bx, z: bz, rot: rnd() * 6.28, s: 0.5 + rnd() * 0.5 } : { kind: 'flower', x: bx, z: bz, rot: h.rot, len: 1.6 }); }
      }
    }
    add('furniture', 100, furn);
    add('green', 100, grn);
    const order = [...(RIM ? ['berth'] : ['hub', 'spoke']), 'floor', 'window', 'paving', 'soil', 'water', 'mound', 'wall', 'step', 'ramp', 'hall', 'house', 'vault'];
    return (specCache[DKEY + n] = { T, order, panelsAround, panelRings, plen, dA, bays, rowsZ });
  }
  // launches: each part type packs on its own (at most 90 t, and at most `cap`
  // parts that fit the bay), so a launch never mixes, e.g., glass and soil
  function packLaunches(items, cap) {
    const out = [];
    let cur = null;
    for (const it of items) {
      if (!cur || cur.mass + it.mass > DR.launch_payload_t || cur.items.length >= cap) { cur = { mass: 0, items: [] }; out.push(cur); }
      cur.items.push(it); cur.mass += it.mass;
    }
    return out;
  }
  // the drum sized with its shield (station/drum*.json "sized", from sim/shield_power.py), by number of sections
  const drumSized = n => (DR.sized && DR.sized.by_sections[String(n)]) || null;
  function drumGeom(n) {
    const R = DR.radius_m, len = n * DR.section_length_m;
    const w = DR.spin_rpm * 2 * P / 60;
    const sp = drumSpecs(n), sum = type => sp.T[type] ? sp.T[type].items.reduce((s, it) => s + it.mass, 0) : 0;
    const structure = sum('hub') + sum('spoke') + sum('berth') + sum('floor') + sum('window') + sum('vault');
    const city = sum('paving') + sum('hall') + sum('house') + sum('wall') + sum('step') + sum('ramp') + sum('water'), soil = sum('soil') + sum('mound'), trees = sum('tree');
    const launchesOf = type => packLaunches(sp.T[type].items, sp.T[type].cap).length;
    const launchBy = Object.fromEntries([...sp.order, 'tree'].map(t => [t, launchesOf(t)]));
    // with the 5 m water-equivalent shield always on (sim/shield_power.py): what the sized design carries beyond
    // the parts drawn here (the water, the heavier hull and cables, cell walls, edge rings, collar, batteries,
    // a year of spare panes) flies after the parts as bulk cargo
    const sz = drumSized(n), partsT = structure + city + soil + trees;
    const shield = sz ? (() => {
      const cargo = Math.max(0, sz.total_t - sz.air_t + sz.spares_first_year_t - partsT);
      const extraStruct = Math.max(0, cargo - sz.water_t - sz.spares_first_year_t);
      return { sz, cargo, water: sz.water_t, waterFloor: sz.water_floor_t, waterVault: sz.water_vault_t, rVault: sz.r_vault_water_m,
        tankR: R + sz.water_floor_m / 2, extraStruct, spares: sz.spares_first_year_t, launches: Math.ceil(cargo / DR.launch_payload_t) };
    })() : null;
    return {
      n, R, len, w, g: w * w * R / 9.80665, floorArea: 2 * P * R * len, sectionFloor: 2 * P * R * DR.section_length_m, shield,
      volume: vaultOf(n).volume, airT: vaultOf(n).airT, people: n * CT.population, vault: vaultOf(n),
      structure, city, soil, trees, vaultMass: sum('vault'), mass: structure + city + soil + trees,
      launches: Object.values(launchBy).reduce((a, b) => a + b, 0), launchBy,
      panelsAround: sp.panelsAround, panelRings: sp.panelRings, floorPanels: sp.T.floor.items.length,
      vaultPanels: sp.T.vault.items.length, rimSpeed: w * R,
    };
  }
  let drumSections = DR.sections_options[0];
  let lastDrumKey = null;
  function drumTexture(lineColor, fill, ru, rv) {
    return canvasTexture(256, 256, (g, w, h) => {
      g.fillStyle = fill; g.fillRect(0, 0, w, h);
      g.strokeStyle = lineColor; g.globalAlpha = 0.55; g.lineWidth = 3; g.strokeRect(0, 0, w, h);
      g.globalAlpha = 0.3; g.beginPath(); g.moveTo(w / 2, 0); g.lineTo(w / 2, h); g.stroke();   // a stiffener down each panel
      g.globalAlpha = 1;
    }, ru, rv);
  }
  // tileable value noise (two octaves), for grass, soil and paving variation
  const cityNoiseTex = (() => {
    const N = 128, data = new Uint8Array(N * N * 4), rnd = seeded(4242);
    const layer = (g) => { const v = Array.from({ length: g * g }, rnd); return (x, y) => {
      const fx = x * g / N, fy = y * g / N, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
      const s = u => u * u * (3 - 2 * u), at = (i, j) => v[((j % g) + g) % g * g + ((i % g) + g) % g];
      const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * s(tx), b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * s(tx);
      return a + (b - a) * s(ty); }; };
    const l1 = layer(8), l2 = layer(32), l3 = layer(128);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const v = 0.5 * l1(x, y) + 0.3 * l2(x, y) + 0.2 * l3(x, y), k = (y * N + x) * 4;
      data[k] = data[k + 1] = data[k + 2] = Math.round(255 * v); data[k + 3] = 255;
    }
    const t = new THREE.DataTexture(data, N, N);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true; t.needsUpdate = true;
    return t;
  })();
  // ground material: per-instance colour (land use), broken up by noise laid in
  // drum coordinates (metres around, metres along) so it is seamless round the
  // drum; soil can be bare (brown) until the lawns are sown (uGreen)
  function groundMat(green) {
    const m = mat({ color: 0xffffff, roughness: green ? 0.95 : 0.85, metalness: 0 });
    // photo detail by place in the city (metres round the drum and along it), so it runs on across the tiles:
    // lawn, or soil for allotments (aKind 1) and before sowing; slab paving, or cobbles on the plazas (aKind 1)
    const phA = photo(green ? 'grass' : 'slabs'), phB = photo(green ? 'soil' : 'cobbles'), phNB = photo(green ? 'soil' : 'cobbles', 'normal');
    const rpA = green ? 1 / 2.0 : 1 / 1.3, rpB = green ? 1 / 3.0 : 1 / 1.4;
    m.normalMap = photo(green ? 'grass' : 'slabs', 'normal'); m.normalScale = new THREE.Vector2(green ? 0.5 : 0.45, green ? 0.5 : 0.45);
    m.userData.uGreen = { value: 1 };
    m.customProgramCacheKey = () => 'cityground' + green + CITY_L;
    const period = CITY_L;                     // noise periods divide the circumference: no seam
    m.onBeforeCompile = sh => {
      sh.uniforms.cityNoise = { value: cityNoiseTex };
      sh.uniforms.uGreen = m.userData.uGreen;
      Object.assign(sh.uniforms, { uPhA: { value: phA }, uPhB: { value: phB }, uPhKA: { value: phA.userData.k }, uPhKB: { value: phB.userData.k }, uPhNB: { value: phNB } });
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vCity;\nattribute float aKind;\nvarying float vKind;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
  vec4 cityP = instanceMatrix * vec4(transformed, 1.0);
#else
  vec4 cityP = vec4(transformed, 1.0);
#endif
  vCity = vec2((atan(cityP.y, cityP.x) / 6.2831853 + 0.5) * ${period.toFixed(3)}, cityP.z);
  vKind = aKind;
#ifdef USE_NORMALMAP
  vNormalMapUv = vCity;
#endif`);
      const other = green ? 'max(vKind, 1.0 - uGreen)' : 'vKind';      // how much of the second texture
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vCity;\nvarying float vKind;\nuniform sampler2D cityNoise, uPhA, uPhB, uPhNB;\nuniform vec3 uPhKA, uPhKB;\nuniform float uGreen;')
        .replace('#include <normal_fragment_maps>', THREE.ShaderChunk.normal_fragment_maps.replace('texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0',
          `mix(texture2D(normalMap, vCity * ${rpA.toFixed(4)}).xyz, texture2D(uPhNB, vCity * ${rpB.toFixed(4)}).xyz, ${other}) * 2.0 - 1.0`))
        .replace('#include <color_fragment>', `#include <color_fragment>
  ${green ? 'diffuseColor.rgb = mix(vec3(0.30, 0.22, 0.15), diffuseColor.rgb, uGreen);' : ''}
  float cn = texture2D(cityNoise, vCity * vec2(${(176 / period).toFixed(6)}, 0.125)).r * 0.55
           + texture2D(cityNoise, vCity * vec2(${(704 / period).toFixed(6)}, 0.5)).r * 0.45;
  diffuseColor.rgb *= ${green ? '0.62 + 0.75 * cn' : '0.82 + 0.36 * cn'};
  ${green ? `float fn = texture2D(cityNoise, vCity * vec2(0.83, 0.83)).r;
  diffuseColor.rgb *= 0.86 + 0.28 * fn;
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.18, 1.1, 0.68), smoothstep(0.58, 0.82, cn) * 0.55 * uGreen);`
  : ''}
  diffuseColor.rgb *= mix(texture2D(uPhA, vCity * ${rpA.toFixed(4)}).rgb * uPhKA, texture2D(uPhB, vCity * ${rpB.toFixed(4)}).rgb * uPhKB, ${other});`);
    };
    return glow(m);
  }
  // ---------- contact shading (ambient occlusion) ----------
  // Ground next to a wall, a hedge or under a tree sees less of the sky and of the lit town round
  // about, so less of the light from round about reaches it: at the foot of a wall about half (the
  // wall hides half the sky), recovering over a few metres. That light is the bounce light and the
  // earthshine here, not the Sun, so only that part is darkened; the Sun's own shadows come from the
  // shadow maps. The ground's share is baked once per drum into a map of the whole town, 2 pixels a
  // metre: every house, hall, hedge, bush and tree crown drawn from above and blurred twice (2 m and
  // 0.5 m). The foot of every house and hall wall is darkened by its height above the ground.
  function contactAOMap(R, len, sp) {
    const px = Math.min(2, renderer.capabilities.maxTextureSize / CITY_L), W = Math.round(CITY_L * px), Hh = Math.round(len * px);
    const cov = document.createElement('canvas'); cov.width = W; cov.height = Hh;
    const g = cov.getContext('2d');
    g.fillStyle = '#000';
    const put = (x, z0w, z, rot, fn) => {          // at a place in the town (wrapping round the drum), in metres, turned like the thing
      for (const dx of [0, -CITY_L, CITY_L]) {
        const cx = (x + dx) * px;
        if (cx < -80 || cx > W + 80) continue;
        g.save(); g.translate(cx, (z0w + z + len / 2) * px); g.scale(px, px); g.rotate(-rot); fn(); g.restore();
      }
    };
    const disc = r => { g.beginPath(); g.arc(0, 0, r, 0, 2 * P); g.fill(); };
    for (const h of sp.T.house.items) put(h.x, h.z0w, h.z, h.rot, () => {
      g.globalAlpha = 1; g.fillRect(-h.w / 2, -h.d / 2, h.w, h.d);
      if (h.wing) g.fillRect(h.wing[0] - h.wing[2] / 2, h.wing[1] - h.wing[3] / 2, h.wing[2], h.wing[3]); });
    for (const b of sp.T.hall.items) put((b.x0 + b.x1) / 2, b.z0w, (b.z0 + b.z1) / 2, 0, () => {
      g.globalAlpha = 1; g.fillRect(-(b.x1 - b.x0) / 2, -(b.z1 - b.z0) / 2, b.x1 - b.x0, b.z1 - b.z0); });
    for (const t of sp.T.tree.items) put(t.x, t.z0w, t.z, 0, () => { g.globalAlpha = 0.4; disc(0.9 * t.r); g.globalAlpha = 0.8; disc(0.45); });
    for (const it of sp.T.green.items) put(it.x, it.z0w, it.z, it.rot || 0, () => {
      if (it.kind === 'hedge') { g.globalAlpha = 0.8; g.fillRect(-it.len / 2, -0.33, it.len, 0.66); }
      else if (it.kind === 'bush') { g.globalAlpha = 0.5; disc(0.6 * it.s); } });
    const out = document.createElement('canvas'); out.width = W; out.height = Hh;
    const o = out.getContext('2d');
    o.fillStyle = '#fff'; o.fillRect(0, 0, W, Hh);
    o.globalAlpha = 0.6; o.filter = `blur(${(2 * px).toFixed(1)}px)`; o.drawImage(cov, 0, 0);
    o.globalAlpha = 0.4; o.filter = `blur(${(0.5 * px).toFixed(1)}px)`; o.drawImage(cov, 0, 0);
    const tex = new THREE.CanvasTexture(out);
    tex.flipY = false; tex.wrapS = THREE.RepeatWrapping; tex.wrapT = THREE.ClampToEdgeWrapping; tex.anisotropy = maxAniso;
    return { tex: { value: tex }, dim: { value: new THREE.Vector3(2 * P * R / CITY_L, len / 2, 1 / len) } };
  }
  // the ground's light from round about, darkened by the map (instanced ground pieces, in the drum's frame)
  function contactGround(m, ao) {
    const prev = m.onBeforeCompile, key = m.customProgramCacheKey;
    m.onBeforeCompile = (sh, r) => {
      prev.call(m, sh, r);
      sh.uniforms.uCityAO = ao.tex; sh.uniforms.uAoDim = ao.dim;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vAoP;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
  vAoP = (instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
  vAoP = transformed;
#endif`);
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vAoP;\nuniform sampler2D uCityAO;\nuniform vec3 uAoDim;')
        .replace('#include <aomap_fragment>', `#include <aomap_fragment>
  float cAo = texture2D(uCityAO, vec2(fract(atan(vAoP.y, vAoP.x) / 6.2831853) * uAoDim.x, (vAoP.z + uAoDim.y) * uAoDim.z)).r;
  reflectedLight.indirectDiffuse *= cAo; reflectedLight.indirectSpecular *= cAo; totalEmissiveRadiance *= cAo;`);
    };
    m.customProgramCacheKey = () => key.call(m) + '+aoground';
    return m;
  }
  // a wall's light from round about, darker toward its foot (unit boxes standing on y = 0, sunk `sink` metres)
  function contactWall(m, sink) {
    const prev = m.onBeforeCompile, key = m.customProgramCacheKey;
    m.onBeforeCompile = (sh, r) => {
      prev.call(m, sh, r);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vAoH;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
  vAoH = position.y * length(instanceMatrix[1].xyz) - ${sink.toFixed(2)};
#else
  vAoH = 9.0;
#endif`);
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vAoH;')
        .replace('#include <aomap_fragment>', `#include <aomap_fragment>
  float cAo = mix(0.55, 1.0, smoothstep(0.0, 0.8, vAoH));
  reflectedLight.indirectDiffuse *= cAo; reflectedLight.indirectSpecular *= cAo; totalEmissiveRadiance *= cAo;`);
    };
    m.customProgramCacheKey = () => key.call(m) + '+aowall' + sink;
    return m;
  }
  function facadeTexture(kind) {
    return canvasTexture(256, 128, (g, w, h) => {
      g.fillStyle = '#f2efe8'; g.fillRect(0, 0, w, h);
      const glass = (x, y, ww, hh) => {
        const gr = g.createLinearGradient(x, y, x, y + hh);
        gr.addColorStop(0, '#5b7890'); gr.addColorStop(1, '#2a3a48');
        g.fillStyle = gr; g.fillRect(x, y, ww, hh);
        g.strokeStyle = '#d8d4cc'; g.lineWidth = 3; g.strokeRect(x, y, ww, hh);
      };
      if (kind === 'front') {                     // a house front: door, two windows
        glass(22, 50, 56, 46); glass(170, 50, 64, 46);                       // 0.9-2.2 m
        g.fillStyle = '#6d4c33'; g.fillRect(110, 53, 34, 75);                 // 2.1 m door
      } else if (kind === 'back') {               // garden side: a glazed door and a wide window
        glass(30, 53, 90, 75); glass(150, 50, 80, 46);                       // glazed garden door 2.1 m
      } else {                                    // halls: a ribbon of glass with mullions
        glass(0, 28, w, 64);
        g.fillStyle = '#d8d4cc'; for (let x = 0; x < w; x += 32) g.fillRect(x, 28, 4, 64);
      }
    }, 1, 1);
  }
  function roofGeometry(w, d, rise, overX, overZ = overX) {     // a gable roof: ridge along x, slopes to the front and the back
    const x0 = -w / 2 - overX, x1 = w / 2 + overX, z0 = -d / 2 - overZ, z1 = d / 2 + overZ;
    const v = [
      [x0, 0, z0], [x1, 0, z0], [x1, rise, 0], [x0, 0, z0], [x1, rise, 0], [x0, rise, 0],   // front slope
      [x1, 0, z1], [x0, 0, z1], [x0, rise, 0], [x1, 0, z1], [x0, rise, 0], [x1, rise, 0],   // back slope
      [x0, 0, z1], [x0, 0, z0], [x0, rise, 0], [x1, 0, z0], [x1, 0, z1], [x1, rise, 0],     // gables
    ].flat();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Array(v.length / 3 * 2).fill(0), 2));
    g.computeVertexNormals();
    return g;
  }
  function mergeGeos(geos) {                    // non-indexed concatenation (position, normal, uv)
    const gs = geos.map(g => (g.index ? g.toNonIndexed() : g));
    const out = new THREE.BufferGeometry();
    for (const name of ['position', 'normal', 'uv']) {
      const size = gs[0].attributes[name].itemSize, arr = new Float32Array(gs.reduce((s, g) => s + g.attributes[name].array.length, 0));
      let off = 0;
      for (const g of gs) { arr.set(g.attributes[name].array, off); off += g.attributes[name].array.length; }
      out.setAttribute(name, new THREE.BufferAttribute(arr, size));
    }
    return out;
  }
  // One vault panel is one pane, 2.5 m around the drum by up to 16 m along the
  // arch, cold-bent to the arch: its long edges sit on two main cables 2.5 m
  // apart (the cable is drawn as its own mesh), its short ends meet the next
  // pane in a slim frame with a dark gasket. The frames and gaskets are opaque
  // in the alpha, so they cast thin shadows. Each edge carries half a joint.
  const glassNetTex = canvasTexture(64, 512, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    const sky = g.createLinearGradient(0, 0, w, h);                  // faint tint and a soft reflection
    sky.addColorStop(0, 'rgba(214, 230, 242, 0.13)'); sky.addColorStop(0.5, 'rgba(190, 210, 228, 0.05)'); sky.addColorStop(1, 'rgba(214, 230, 242, 0.11)');
    g.fillStyle = sky; g.fillRect(0, 0, w, h);
    const bar = (x0, y0, x1, y1, half) => {                           // frame + gaskets, as a filled band
      const wd = half ? 1 : 2, gk = 1;
      const horiz = y0 === y1;
      const rect = (off, size, col) => { g.fillStyle = col; horiz ? g.fillRect(x0, y0 + off, x1 - x0, size) : g.fillRect(x0 + off, y0, size, y1 - y0); };
      const a0 = half && (horiz ? y0 > 0 : x0 > 0) ? -wd : half ? 0 : -wd / 2;
      rect(a0 - gk, wd + 2 * gk, 'rgba(18, 20, 23, 0.75)');
      rect(a0, wd, 'rgba(70, 74, 80, 0.85)');
    };
    bar(0, 0, 0, h, true); bar(w, 0, w, h, true);          // gaskets on the cables
    bar(0, 0, w, 0, true); bar(0, h, w, h, true);          // cross joints, every 16 m
  }, 1, 1);
  const floorNetTex = canvasTexture(256, 512, (g, w, h) => {      // 8 m x 16.7 m: beams every 2 m around and 2.08 m along
    g.clearRect(0, 0, w, h);
    g.fillStyle = 'rgba(200, 220, 235, 0.10)'; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(70, 74, 80, 0.97)';
    for (let i = 0; i <= 4; i++) g.fillRect(Math.min(w - 4, Math.max(0, i * w / 4 - 2)), 0, 4, h);
    for (let i = 0; i <= 8; i++) g.fillRect(0, Math.min(h - 4, Math.max(0, i * h / 8 - 2)), w, 4);
  }, 1, 1);
  const layersTex = canvasTexture(64, 64, (g, w, h) => {          // seen at the edge: growing medium, deck, hull
    g.fillStyle = '#4a3726'; g.fillRect(0, 0, w, h * 0.76);
    g.fillStyle = '#9aa0a6'; g.fillRect(0, h * 0.76, w, h * 0.1);
    g.fillStyle = '#2b2e33'; g.fillRect(0, h * 0.86, w, h * 0.14);
  }, 1, 1);
  // Light inside is the Sun's, straight through the glass: the drum's own
  // floor, its far side and the hub shade the city as the Sun moves round
  // the orbit and the drum turns, and in Earth's shadow it is night. Light
  // bounced off sunlit lawns, walls and glass fills the shade, so walls and
  // the undersides of trees are never black: a soft glow on the city's
  // materials stands in for that bounce light and follows the sunlight
  // (with a little street and window light at night).
  const cityGlow = [];
  // bounce light: adds the surface's own colour (map and per-instance colour
  // included) times a shared factor, so shade is lit, never black
  const bounceU = { value: 0.2 };
  // Every ray of sunlight that reaches the town has first crossed the water
  // shield in the vault (5 m of clear water takes most of the red, see "the
  // water shield" below), so everything inside the air is lit by that dimmer,
  // aqua light: sunlight, earthshine and the bounce light alike.
  const inTintU = { value: new THREE.Color(1, 1, 1) }, airU = { value: new THREE.Vector2(700, 150) };
  function inAir(m) {
    const prev = m.onBeforeCompile, key = m.customProgramCacheKey;
    m.onBeforeCompile = (sh, r) => {
      prev.call(m, sh, r);
      sh.uniforms.uInTint = inTintU; sh.uniforms.uAir = airU;
      // haze only where there is air: a sight line stays under the vault for at most uAir.x metres; anything
      // farther is on the other side of the drum, seen across its empty middle, with air only at the two ends
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec3 uInTint;\nuniform vec2 uAir;')
        .replace('#include <fog_fragment>', `#ifdef USE_FOG
  float airDepth = min(vFogDepth, uAir.x) - smoothstep(uAir.x, 1.3 * uAir.x, vFogDepth) * (uAir.x - uAir.y);
#endif
` + THREE.ShaderChunk.fog_fragment.replace(/vFogDepth/g, 'airDepth'))
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
  reflectedLight.directDiffuse *= uInTint; reflectedLight.directSpecular *= uInTint;
  reflectedLight.indirectDiffuse *= uInTint; reflectedLight.indirectSpecular *= uInTint;`);
    };
    m.customProgramCacheKey = () => key.call(m) + '+inair';
    return m;
  }
  function glow(m) {
    inAir(m);
    const prev = m.onBeforeCompile, key = m.customProgramCacheKey;
    m.onBeforeCompile = (sh, r) => {
      prev.call(m, sh, r);
      sh.uniforms.uBounce = bounceU;
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uBounce;')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n  totalEmissiveRadiance += diffuseColor.rgb * uBounce * uInTint;');
    };
    m.customProgramCacheKey = () => key.call(m) + '+bounce';
    cityGlow.push(m);
    return m;
  }
  function setCityLight(f) { bounceU.value = f; }
  // ---------- natural details: wind in the foliage, roof tiles, a fade for far glass ----------
  const windU = { value: 0 };                    // seconds; a gentle breeze from the ventilation
  function foliageMat(rough = 0.85) {
    const m = mat({ color: 0xffffff, vertexColors: true, roughness: rough, metalness: 0 });
    m.onBeforeCompile = sh => {
      sh.uniforms.uWind = windU;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uWind;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
  float ph = instanceMatrix[3].x * 0.07 + instanceMatrix[3].y * 0.05 + instanceMatrix[3].z * 0.11;
#else
  float ph = 0.0;
#endif
  float sway = max(0.0, position.y - 1.8) * 0.014;
  transformed.x += sin(uWind * 1.3 + ph) * sway;
  transformed.z += cos(uWind * 0.9 + ph * 1.7) * sway * 0.6;`);
    };
    m.customProgramCacheKey = () => 'foliage';
    return glow(m);
  }
  // leaves on a crown: the leaf photo as detail, darker in the gaps between the leaves (its opacity map)
  // (three layers of the sheet, turned and scaled against each other, so its 3 x 3 rows of leaves do not show as a grid)
  const leafMat = uv => photoDetail(foliageMat(), { names: [['leaves', 1]], uv, gain: 'mix(0.5, 1.1, max(max(texture2D(uPhOp, vPhUv).r, texture2D(uPhOp, mat2(0.80, -0.60, 0.60, 0.80) * vPhUv * 1.37 + 0.31).r), texture2D(uPhOp, mat2(0.33, -0.95, 0.95, 0.33) * vPhUv * 0.71 + 0.67).r))', extra: { uPhOp: photo('leaves', 'opacity') } });
  // a crown of several foliage clusters, lumpy (displaced by a hash of the position, so
  // shared corners stay together) with ambient occlusion baked into the vertex colours
  function crownGeo(kind, detail = 1) {        // detail 0: the simple crown for trees beyond 100 m of the walker (a quarter of the triangles)
    const rnd = seeded({ round: 11, conifer: 23, column: 37, bush: 51 }[kind]), geos = [];
    if (kind === 'round') for (let i = 0; i < 7; i++) {
      const a = i * 2.4 + rnd(), r = i ? 1.1 + rnd() * 0.7 : 0, sz = (i ? 1.2 : 1.6) + rnd() * 0.5;
      geos.push(new THREE.IcosahedronGeometry(sz, detail).translate(Math.cos(a) * r, 4.8 + (i ? rnd() * 1.4 : 1.0), Math.sin(a) * r));
    } else if (kind === 'conifer') for (let i = 0; i < 5; i++) {
      geos.push(new THREE.ConeGeometry(2.2 * (1 - i / 5.5) + 0.25, 2.7, detail ? 10 : 6, 1).translate((rnd() - 0.5) * 0.2, 2.7 + i * 1.25, (rnd() - 0.5) * 0.2));
    } else if (kind === 'column') for (let i = 0; i < 6; i++) {
      geos.push(new THREE.IcosahedronGeometry(1.05 - i * 0.07, detail).scale(1, 1.3, 1).translate((rnd() - 0.5) * 0.45, 2.8 + i * 1.15, (rnd() - 0.5) * 0.45));
    } else for (let i = 0; i < 4; i++) {
      const a = i * 1.9 + rnd();
      geos.push(new THREE.IcosahedronGeometry(0.55 + rnd() * 0.25, detail).translate(Math.cos(a) * 0.35 * (i > 0), 0.5 + rnd() * 0.25, Math.sin(a) * 0.35 * (i > 0)));
    }
    const g = mergeGeos(geos), pos = g.attributes.position, col = [], v = new THREE.Vector3();
    let y0 = Infinity, y1 = -Infinity, rMax = 0;
    for (let i = 0; i < pos.count; i++) { y0 = Math.min(y0, pos.getY(i)); y1 = Math.max(y1, pos.getY(i)); rMax = Math.max(rMax, Math.hypot(pos.getX(i), pos.getZ(i))); }
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      const h = Math.sin(v.x * 12.9898 + v.y * 78.233 + v.z * 37.719) * 43758.5453, n = (h - Math.floor(h)) - 0.5;
      const up = (v.y - y0) / (y1 - y0 || 1), out = Math.min(1, Math.hypot(v.x, v.z) / (rMax || 1));
      v.x *= 1 + n * 0.2; v.z *= 1 + n * 0.2; v.y += n * 0.28;
      pos.setXYZ(i, v.x, v.y, v.z);
      const ao = Math.min(1.05, 0.42 + 0.38 * up + 0.3 * out + n * 0.12);
      col.push(ao, ao * (0.97 + n * 0.08), ao);
    }
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    return g;
  }
  const withWhite = g => { g.setAttribute('color', new THREE.Float32BufferAttribute(new Array(g.attributes.position.count * 3).fill(1), 3)); return g; };
  const fadeU = { near: { value: 1e6 }, far: { value: 2e6 } };   // walking: far glass and cables fade out (no moire grid)
  function fadeFar(m) {
    const prev = m.onBeforeCompile, key = m.customProgramCacheKey;
    m.onBeforeCompile = (sh, r) => {
      prev.call(m, sh, r);
      sh.uniforms.uFadeNear = fadeU.near; sh.uniforms.uFadeFar = fadeU.far;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vFade;')
        .replace('#include <project_vertex>', '#include <project_vertex>\n  vFade = -mvPosition.z;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vFade;\nuniform float uFadeNear, uFadeFar;')
        .replace('#include <dithering_fragment>', '#include <dithering_fragment>\n  gl_FragColor.a *= clamp(1.0 - (vFade - uFadeNear) / (uFadeFar - uFadeNear), 0.05, 1.0);');
    };
    m.customProgramCacheKey = () => key.call(m) + '+fade';
    m.transparent = true; m.depthWrite = false;
    return m;
  }

  // ---------- the water shield: one optical model for every view (drum.json "shield") ----------
  // The vault is two glass skins with clear water between them, and the floor has water tanks
  // under it: the radiation shield. What that does to the picture comes from one piece of optics,
  // the same for every view, worked out per pixel after the scene is drawn (waterPass):
  // - The shield's water layers are described in the data ("shield.layers") as solids of
  //   revolution round the drum's axis: an "arch" (the vault's layer: between two circles round the
  //   arch's centre line, above the floor) and a "band" (the tanks under the floor). A round tube,
  //   a torus cross-section, is an arch without the floor limit ("tube").
  // - Each pixel's ray is rebuilt from the camera and the depth picture and followed through those
  //   solids (sphere tracing on their exact distance functions): at every surface it crosses, Fresnel
  //   reflection for unpolarised light at glass and water (two interfaces per skin), refraction into
  //   and out of the water (index from the data; total internal reflection where it happens), and
  //   Beer-Lambert absorption over the path it actually takes in the water (red 0.26, green 0.05,
  //   blue 0.012 per metre). It ends where the picture has something solid, or goes on to space.
  // - What it sees is read from the picture drawn so far, where the bent ray ends; what the skins
  //   mirror is the cube picture of the surroundings (reflections) in the mirrored direction.
  // So one layer, two layers (the far side of the town), grazing views from outside, the Sun, the
  // Earth and the view down through the glass floor all come out of the same few lines, and the
  // sunlight that lights the town is the same function run on the CPU (waterTraceJS).
  const WATER_MAX_LAYERS = 4;
  const waterU = {
    tColor: { value: null }, tDepth: { value: null }, uEnv: { value: null }, uEnvOn: { value: 0 },
    uProjInv: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() }, uViewProj: { value: new THREE.Matrix4() },
    uSpin: { value: new THREE.Vector2(1, 0) },                   // cos, sin of the drum's turn: world = turn(drum)
    uNL: { value: 0 }, uBound: { value: new THREE.Vector4(1e9, -1e9, 1e9, 0) },   // a cylinder round the axis (radius, z from, z to) that holds all the water
    uLA: { value: [...Array(WATER_MAX_LAYERS)].map(() => new THREE.Vector4()) },   // arch: centre-line radius, (unused), inner radius, water thickness; band: inner, outer radius, z0, z1
    uLB: { value: [...Array(WATER_MAX_LAYERS)].map(() => new THREE.Vector4()) },   // kind (0 arch, 1 band), smallest and largest distance from the axis, (unused)
    uLC: { value: [...Array(WATER_MAX_LAYERS)].map(() => new THREE.Vector4()) },   // arch: z of the first arch's centre, arch spacing, number of arches
    uAbs: { value: new THREE.Vector3(0.26, 0.05, 0.012) }, uIor: { value: 1.33 }, uGlass: { value: 1.5 }, uClipZ: { value: 1e9 },
    uSunW: { value: new THREE.Vector3(0, 0, 1) }, uSunCol: { value: new THREE.Color(1, 1, 1) }, uLit: { value: 1 }, uReach: { value: 4000 },
    uScreen: { value: 1 }, uExposure: { value: 1 }, uPixAng: { value: 0.001 },
    uGrid2: { value: new THREE.Vector4(1686, 1.57, 20, 0.0545) },   // cables round the drum, half the arch's angle, panes up the arch, (unused)
    uGrid3: { value: new THREE.Vector2(0.0545, 0.03) },              // half widths in metres: a cable, a cross joint
    uCableIn: { value: new THREE.Color(0.02, 0.02, 0.02) }, uCableOut: { value: new THREE.Color(0.1, 0.1, 0.1) },
  };
  // The optics of one skin, the same text in the shader and on the CPU (fresnelJS, skinT below):
  // Fresnel reflection for unpolarised light at the two interfaces of a skin (outside to glass, glass
  // to water; the glass is 50 mm, so no path of its own), and Beer-Lambert in the water.
  const WATER_OPTICS = `
uniform vec3 uAbs; uniform float uGlass, uIor;
float fresnel(float ci, float n1, float n2) {                  // unpolarised light, ci = cosine of the angle of incidence
  float s2 = (n1 / n2) * (n1 / n2) * (1.0 - ci * ci);
  if (s2 >= 1.0) return 1.0;
  float ct = sqrt(1.0 - s2), rs = (n1 * ci - n2 * ct) / (n1 * ci + n2 * ct), rp = (n1 * ct - n2 * ci) / (n1 * ct + n2 * ci);
  return 0.5 * (rs * rs + rp * rp);
}
// what gets through one skin: outside (index 1) to glass to water, met at cosine co on the outside
float skinT(float co) { float cg = sqrt(1.0 - (1.0 - co * co) / (uGlass * uGlass)); return (1.0 - fresnel(co, 1.0, uGlass)) * (1.0 - fresnel(cg, uGlass, uIor)); }
// a flat layer W metres thick, met at cosine ci: in, through, out (the reference case of the check)
vec3 slabT(float ci, float W) { float cw = sqrt(1.0 - (1.0 - ci * ci) / (uIor * uIor)); return exp(-uAbs * W / cw) * skinT(ci) * skinT(ci); }
`;
  // The water layers and the ray through them, in the drum's own turning frame (z along the axis).
  const WATER_TRACE = `
uniform int uNL; uniform vec4 uLA[${WATER_MAX_LAYERS}], uLB[${WATER_MAX_LAYERS}], uLC[${WATER_MAX_LAYERS}], uBound; uniform float uClipZ;
// signed distance to one layer's water (negative inside); exact for the arch's ring of water and the band
float layerD(int i, vec3 p) {
  vec4 A = uLA[i], B = uLB[i], C = uLC[i];
  float rho = length(p.xy), s;
  if (B.x < 0.5) {
    float zc = C.x + clamp(floor((p.z - C.x) / C.y + 0.5), 0.0, C.z - 1.0) * C.y;
    float q = length(vec2(rho - A.x, p.z - zc));
    s = max(abs(q - A.z - 0.5 * A.w) - 0.5 * A.w, C.w - p.z);    // C.w: a lowest z (a tube glazed on one side only)
  } else {
    s = max(max(A.x - rho, rho - A.y), max(A.z - p.z, p.z - A.w));
  }
  return max(max(s, max(rho - B.z, B.y - rho)), p.z - uClipZ);
}
bool inBand(int i, vec3 p) { vec4 A = uLA[i]; float rho = length(p.xy); return rho >= A.x && rho <= A.y && p.z >= A.z && p.z <= A.w && p.z <= uClipZ; }
bool inLayer(int i, vec3 p) { return uLB[i].x < 0.5 ? layerD(i, p) < 0.0 : inBand(i, p); }
bool cutFace(int i, vec3 p) {                                  // on an arch's cut (not on one of its skins)
  if (uLB[i].x > 0.5) return false;
  vec4 A = uLA[i], B = uLB[i], C = uLC[i];
  float rho = length(p.xy), zc = C.x + clamp(floor((p.z - C.x) / C.y + 0.5), 0.0, C.z - 1.0) * C.y, q = length(vec2(rho - A.x, p.z - zc));
  return abs(abs(q - A.z - 0.5 * A.w) - 0.5 * A.w) > 0.02 && max(max(rho - B.z, B.y - rho), C.w - p.z) > -0.02;
}
vec3 waterN(int i, vec3 p) {                                   // outward normal of the surface of a layer the point is on
  vec4 A = uLA[i], B = uLB[i], C = uLC[i];
  float rho = max(length(p.xy), 1.0e-4), best; vec3 rad = vec3(p.xy / rho, 0.0), n;
  if (B.x < 0.5) {                                               // the arch: away from the arch's centre line, or toward it
    float zc = C.x + clamp(floor((p.z - C.x) / C.y + 0.5), 0.0, C.z - 1.0) * C.y;
    vec2 m = vec2(rho - A.x, p.z - zc); float q = max(length(m), 1.0e-4), sh = q - A.z - 0.5 * A.w;
    best = abs(sh) - 0.5 * A.w; n = sign(sh) * (rad * (m.x / q) + vec3(0.0, 0.0, m.y / q));
    if (C.w - p.z > best) { best = C.w - p.z; n = vec3(0.0, 0.0, -1.0); }
  } else {                                                       // the band: its inner or outer cylinder, or an end
    best = A.x - rho; n = -rad;
    if (rho - A.y > best) { best = rho - A.y; n = rad; }
    if (A.z - p.z > best) { best = A.z - p.z; n = vec3(0.0, 0.0, -1.0); }
    if (p.z - A.w > best) { best = p.z - A.w; n = vec3(0.0, 0.0, 1.0); }
  }
  if (rho - B.z > best) { best = rho - B.z; n = rad; }          // the limits: the floor under the arch, the cutaway
  if (B.y - rho > best) { best = B.y - rho; n = -rad; }
  if (p.z - uClipZ > best) n = vec3(0.0, 0.0, 1.0);
  return n;
}
// The surfaces are met exactly, not by sphere tracing (which took up to a hundred steps a pixel where a
// ray runs nearly along a curved skin): an arch's skins are tori round the drum's axis (a quartic), the
// floor under it and the tanks are cylinders, the ends planes.
// real roots of x^4 + a x^3 + b x^2 + c x + d (Ferrari, through the resolvent cubic); returns how many
int quartic(float a, float b, float c, float d, out vec4 x) {
  x = vec4(1.0e9);
  float a2 = a * a, p = b - 0.375 * a2, q = c - 0.5 * a * b + 0.125 * a2 * a, r = d - 0.25 * a * c + 0.0625 * a2 * b - 0.01171875 * a2 * a2;
  float sh = -0.25 * a; int n = 0;
  // the resolvent m^3 + p m^2 + (p^2/4 - r) m - q^2/8 = 0: its largest root
  float A = p, B = 0.25 * p * p - r, C = -0.125 * q * q;
  float Q = (A * A - 3.0 * B) / 9.0, R3 = (2.0 * A * A * A - 9.0 * A * B + 27.0 * C) / 54.0, m;
  if (R3 * R3 < Q * Q * Q) { float th = acos(clamp(R3 / sqrt(Q * Q * Q), -1.0, 1.0)); m = -2.0 * sqrt(Q) * cos(th / 3.0) - A / 3.0;
    m = max(m, max(-2.0 * sqrt(Q) * cos((th + 6.2831853) / 3.0) - A / 3.0, -2.0 * sqrt(Q) * cos((th - 6.2831853) / 3.0) - A / 3.0)); }
  else { float E = -sign(R3) * pow(abs(R3) + sqrt(R3 * R3 - Q * Q * Q), 1.0 / 3.0); m = E + (E != 0.0 ? Q / E : 0.0) - A / 3.0; }
  if (m <= 1.0e-6) {                                             // q is (nearly) nothing (a ray square across the arch's middle): a quadratic in y^2
    float dd = p * p - 4.0 * r; if (dd < 0.0) return 0;
    float z1 = 0.5 * (-p + sqrt(dd)), z2 = 0.5 * (-p - sqrt(dd));
    if (z1 >= 0.0) { x[n++] = sqrt(z1) + sh; x[n++] = -sqrt(z1) + sh; }
    if (z2 >= 0.0) { x[n++] = sqrt(z2) + sh; x[n++] = -sqrt(z2) + sh; }
    return n;
  }
  float s2 = sqrt(2.0 * m), h = q / (2.0 * s2);
  float d1 = 2.0 * m - 4.0 * (0.5 * p + m - h), d2 = 2.0 * m - 4.0 * (0.5 * p + m + h);
  if (d1 >= 0.0) { x[n++] = 0.5 * (-s2 + sqrt(d1)) + sh; x[n++] = 0.5 * (-s2 - sqrt(d1)) + sh; }
  if (d2 >= 0.0) { x[n++] = 0.5 * (s2 + sqrt(d2)) + sh; x[n++] = 0.5 * (s2 - sqrt(d2)) + sh; }
  return n;
}
// where the ray o + t d meets the torus round the axis (centre line radius rc at height zc, tube radius a):
// solved in units of rc from the point of the ray nearest the axis's middle, then polished on the true distance
int torusHits(vec3 o, vec3 d, float rc, float zc, float a, out vec4 ts) {
  vec3 c = vec3(0.0, 0.0, zc); float t0 = dot(c - o, d); vec3 oo = (o + d * t0 - c) / rc; float aa = a / rc;
  float B = 2.0 * dot(oo, d), C = dot(oo, oo) + 1.0 - aa * aa, k = 4.0, dxy = dot(d.xy, d.xy), oxy = dot(oo.xy, d.xy), cxy = dot(oo.xy, oo.xy);
  int n = quartic(2.0 * B, B * B + 2.0 * C - k * dxy, 2.0 * B * C - 2.0 * k * oxy, C * C - k * cxy, ts);
  for (int i = 0; i < 4; i++) {
    if (i >= n) break;
    float t = ts[i] * rc + t0;
    for (int j = 0; j < 2; j++) {                                // Newton on the distance to the tube's surface
      vec3 q = o + d * t; float rho = max(length(q.xy), 1.0e-6); vec2 m = vec2(rho - rc, q.z - zc); float L = max(length(m), 1.0e-6);
      float g = (m.x * dot(q.xy, d.xy) / rho + m.y * d.z) / L;
      if (abs(g) > 1.0e-4) t -= (L - a) / g;
    }
    ts[i] = t;
  }
  return n;
}
// the nearest place ahead (within lim) where the ray goes into or out of some layer, and which layer
int nextSurface(vec3 p, vec3 d, float lim, out float tn) {
  tn = lim; int ln = -1;
  float a = dot(d.xy, d.xy), b = dot(p.xy, d.xy), c0 = dot(p.xy, p.xy);
  for (int i = 0; i < ${WATER_MAX_LAYERS}; i++) {
    if (i >= uNL) break;
    vec4 A = uLA[i], Bq = uLB[i], C = uLC[i];
    float t[16]; for (int k = 0; k < 16; k++) t[k] = -1.0;
    float cyl0 = Bq.x < 0.5 ? Bq.z : A.x, cyl1 = Bq.x < 0.5 ? Bq.y : A.y;   // an arch's floor limit; a band's two cylinders
    for (int k = 0; k < 2; k++) { float r = k == 0 ? cyl0 : cyl1, disc = b * b - a * (c0 - r * r);
      if (a > 1.0e-9 && disc >= 0.0 && r > 0.0) { float q = sqrt(disc); t[2 * k] = (-b - q) / a; t[2 * k + 1] = (-b + q) / a; } }
    if (abs(d.z) > 1.0e-9) { t[4] = (uClipZ - p.z) / d.z; if (Bq.x > 0.5) { t[5] = (A.z - p.z) / d.z; t[6] = (A.w - p.z) / d.z; } else if (C.w > -1.0e8) t[5] = (C.w - p.z) / d.z; }
    if (Bq.x < 0.5) {
      // the arch nearest along the drum where the ray is (and the next ones), each with its two skins
      for (int k = 0; k < 4; k++) {
        if (float(k) >= C.z) break;
        vec4 r1 = vec4(-1.0), r2; float zc = C.x + float(k) * C.y;
        int n2 = torusHits(p, d, A.x, zc, A.z + A.w, r2), n1 = 0;   // the inner skin only if the outer one is met (it lies inside it)
        if (n2 > 0) n1 = torusHits(p, d, A.x, zc, A.z, r1);
        if (k == 0) { for (int j = 0; j < 4; j++) { if (j < n1) t[7 + j] = r1[j]; } for (int j = 0; j < 4; j++) { if (j < n2) t[11 + j] = r2[j]; } }
        else for (int j = 0; j < 4; j++) {                       // further arches: keep only what is nearer than found so far
          if (j < n1 && r1[j] > 1.0e-3 && r1[j] < tn && inLayer(i, p + d * (r1[j] - 1.0e-3)) != inLayer(i, p + d * (r1[j] + 1.0e-3))) { tn = r1[j]; ln = i; }
          if (j < n2 && r2[j] > 1.0e-3 && r2[j] < tn && inLayer(i, p + d * (r2[j] - 1.0e-3)) != inLayer(i, p + d * (r2[j] + 1.0e-3))) { tn = r2[j]; ln = i; }
        }
      }
    }
    for (int k = 0; k < 16; k++) if (t[k] > 1.0e-3 && t[k] < tn && inLayer(i, p + d * (t[k] - 1.0e-3)) != inLayer(i, p + d * (t[k] + 1.0e-3))) { tn = t[k]; ln = i; }
  }
  return ln;
}
// The skins crossed are noted too (up to 4: where, what had got through before it, and which skin: 0 the
// arch's inner, 1 its outer, 2 a tank's), for the cables on them.
float skinOf(int i, vec3 p) {
  vec4 A = uLA[i], C = uLC[i];
  if (uLB[i].x > 0.5) return 2.0;
  float zc = C.x + clamp(floor((p.z - C.x) / C.y + 0.5), 0.0, C.z - 1.0) * C.y;
  return length(vec2(length(p.xy) - A.x, p.z - zc)) < A.z + 0.5 * A.w ? 0.0 : 1.0;
}
// Follow a ray from o along d for tEnd metres (path length): T is what gets through, Rk the share mirrored
// back toward the viewer at the first surface (in the direction Rdir), Rw at the later ones; p and d come
// back as where the bent ray ends and where it then points.
// (with each skin: the path so far, and the ray's slant to the skin and to its two grid directions, for
// how much of the skin one pixel covers)
vec4 slant(vec3 p, vec3 d, vec3 n, float tr) {
  vec3 ea = normalize(vec3(-p.y, p.x, 0.0)), eb = normalize(cross(n, ea));
  return vec4(tr, max(abs(dot(d, n)), 0.02), dot(d, ea), dot(d, eb));
}
// A ray whose straight run from o to e cannot touch any water is left alone, without solving for its
// surfaces (walking, most of the picture is the street and houses round about: that was most of the
// pass's cost). Exact, not a guess: for a band, the distance from the axis along a straight line is
// largest at its ends, so both ends inside the band's inner cylinder keep the whole line inside it. For
// an arch, a ball round a point free of that arch's water (inside its inner skin, or outside its outer
// one) holds none of it, so the line is followed in steps of that ball's radius (a long street under the
// vault in about ten steps); if it gets near any water, the full trace decides.
float archOne(vec4 A, float rx, float dz) { float q = length(vec2(rx - A.x, dz)); return max(A.z - q, q - A.z - A.w); }
float archMargin(vec3 x) {                                       // distance to the nearest arch water: the arch the point is
  float m = 1.0e9, rx = length(x.xy);                            // over and its two neighbours (the others lie beyond those)
  for (int i = 0; i < ${WATER_MAX_LAYERS}; i++) {
    if (i >= uNL) break;
    if (uLB[i].x > 0.5) continue;
    vec4 A = uLA[i], C = uLC[i];
    float k = clamp(floor((x.z - C.x) / C.y + 0.5), 0.0, C.z - 1.0), dz = x.z - C.x - k * C.y;
    m = min(m, archOne(A, rx, dz));
    if (k > 0.5) m = min(m, archOne(A, rx, dz + C.y));
    if (k < C.z - 1.5) m = min(m, archOne(A, rx, dz - C.y));
    if (C.z > 2.5) m = min(m, max(0.0, 1.5 * C.y - A.z - A.w));   // no farther than the next arch but one can be
  }
  return m;
}
bool segmentClear(vec3 o, vec3 d, float len) {
  vec3 e = o + d * len; float ro = length(o.xy), re = length(e.xy);
  for (int i = 0; i < ${WATER_MAX_LAYERS}; i++) {
    if (i >= uNL) break;
    if (uLB[i].x > 0.5 && max(ro, re) >= uLA[i].x - 0.01) return false;
  }
  float t = 0.0;
  for (int s = 0; s < 16; s++) {
    float m = archMargin(o + d * t);
    if (m < 0.05) return false;
    t += m;
    if (t >= len) return true;
  }
  return false;
}
void waterTrace(vec3 o, inout vec3 d, float tEnd, out vec3 T, out vec3 Rw, out vec3 p, out float nIn, out vec3 Rdir, out vec3 Rk,
                out vec4 cP[4], out vec3 cT[4], out vec4 cF[4], out int nC) {
  T = vec3(1.0); Rw = vec3(0.0); Rk = vec3(0.0); Rdir = d; p = o; nIn = 0.0; nC = 0;
  for (int k = 0; k < 4; k++) { cP[k] = vec4(0.0, 0.0, 0.0, -1.0); cT[k] = vec3(0.0); cF[k] = vec4(0.0); }
  if (uNL == 0) { p = o + d * tEnd; return; }
  { // the water all lies within a cylinder round the axis between two ends: a ray that misses that before its
    // end (most of the picture from outside: the hull, space) has nothing more to do
    float a = dot(d.xy, d.xy), b = dot(o.xy, d.xy), c = dot(o.xy, o.xy) - uBound.x * uBound.x, disc = b * b - a * c;
    float t0 = 0.0, t1 = tEnd;
    if (a > 1.0e-9) { if (disc < 0.0) { p = o + d * tEnd; return; } float q = sqrt(disc); t0 = max(t0, (-b - q) / a); t1 = min(t1, (-b + q) / a); }
    else if (c > 0.0) { p = o + d * tEnd; return; }
    if (abs(d.z) > 1.0e-9) { float za = (uBound.y - o.z) / d.z, zb = (uBound.z - o.z) / d.z; t0 = max(t0, min(za, zb)); t1 = min(t1, max(za, zb)); }
    else if (o.z < uBound.y || o.z > uBound.z) { p = o + d * tEnd; return; }
    if (t0 > t1 - 0.25) { p = o + d * tEnd; return; }
  }
  if (segmentClear(o, d, tEnd)) { p = o + d * tEnd; return; }
  float tr = 0.0; int cur = -1;                                  // cur: the layer the ray is in (-1: none)
  for (int i = 0; i < ${WATER_MAX_LAYERS}; i++) { if (i >= uNL) break; if (inLayer(i, p)) cur = i; }
  for (int i = 0; i < 10; i++) {
    float rem = tEnd - tr;
    if (rem <= 0.0) break;
    float tn; int ev = nextSurface(p, d, rem, tn);
    if (cur >= 0) T *= exp(-uAbs * tn);
    p += d * tn; tr += tn;
    if (ev < 0) break;
    vec3 n = waterN(ev, p);                                      // out of the water
    // where a layer is cut (the floor under an arch, a lowest z) the water ends against the structure that
    // holds it, a sill or the crown's edge: opaque, not a face of clear water
    if (cutFace(ev, p) && !(cur < 0 && tEnd - tr < 0.25)) { T = vec3(0.0); break; }
    if (cur < 0) {                                               // into the water
      if (tEnd - tr < 0.25) { p += d * (tEnd - tr); tr = tEnd; break; }   // the solid thing seen is the surface itself
      float ci = max(1.0e-3, -dot(d, n)), t = skinT(ci);
      if (nC < 4) { cP[nC] = vec4(p, skinOf(ev, p)); cT[nC] = T; cF[nC] = slant(p, d, n, tr); nC++; }
      if (nIn < 0.5) { Rdir = reflect(d, n); Rk = T * (1.0 - t); } else Rw += T * (1.0 - t);
      T *= t; d = refract(d, n, 1.0 / uIor); cur = ev; nIn += 1.0;
    } else {                                                     // out of it
      vec3 e = refract(d, -n, uIor);
      if (dot(e, e) < 0.5) d = reflect(d, -n);                  // held in the water: mirrored inside
      else { float ce = max(1.0e-3, dot(e, n));
        if (nC < 4) { cP[nC] = vec4(p, skinOf(ev, p)); cT[nC] = T; cF[nC] = slant(p, e, n, tr); nC++; }
        Rw += T * (1.0 - skinT(ce)); T *= skinT(ce); d = e; cur = -1; }
    }
    p += d * 0.002; tr += 0.002;
  }
}
`;
  // the full-screen pass: the picture (bg, then the scene) and its depth in, the finished picture out
  const SCREEN_FNS = `// the picture is drawn in linear light; the screen gets it through the ACES film curve (three.js's own fit) and sRGB
vec3 acesFit(vec3 v) { vec3 a = v * (v + 0.0245786) - 0.000090537, b = v * (0.983729 * v + 0.4329510) + 0.238081; return a / b; }
vec3 aces(vec3 c) {
  c = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777)) * (c * uExposure / 0.6);
  return clamp(mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602)) * acesFit(c), 0.0, 1.0);
}
vec3 toScreen(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
// Edges smoothed on the picture itself (FXAA, the short form): where the brightness changes across a pixel,
// it is blended along the edge. Brightness for finding edges is taken after a soft curve (the picture is HDR).
vec3 sceneAA(vec2 uv) {
  vec2 px = 1.0 / vec2(textureSize(tColor, 0));
  vec3 cM = texture2D(tColor, uv).rgb, cNW = texture2D(tColor, uv + vec2(-1.0, -1.0) * px).rgb, cNE = texture2D(tColor, uv + vec2(1.0, -1.0) * px).rgb;
  vec3 cSW = texture2D(tColor, uv + vec2(-1.0, 1.0) * px).rgb, cSE = texture2D(tColor, uv + vec2(1.0, 1.0) * px).rgb;
  vec3 W = vec3(0.299, 0.587, 0.114);
  float lM = dot(cM / (1.0 + cM), W), lNW = dot(cNW / (1.0 + cNW), W), lNE = dot(cNE / (1.0 + cNE), W), lSW = dot(cSW / (1.0 + cSW), W), lSE = dot(cSE / (1.0 + cSE), W);
  float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE))), lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
  if (lMax - lMin < max(0.0312, lMax * 0.125)) return cM;       // no edge here
  vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
  float red = max((lNW + lNE + lSW + lSE) * 0.03125, 1.0 / 128.0), rcp = 1.0 / (min(abs(dir.x), abs(dir.y)) + red);
  dir = clamp(dir * rcp, -8.0, 8.0) * px;
  vec3 a = 0.5 * (texture2D(tColor, uv - dir / 6.0).rgb + texture2D(tColor, uv + dir / 6.0).rgb);
  vec3 b = 0.5 * a + 0.25 * (texture2D(tColor, uv - 0.5 * dir).rgb + texture2D(tColor, uv + 0.5 * dir).rgb);
  float lB = dot(b / (1.0 + b), W);
  return (lB < lMin || lB > lMax) ? a : b;
}
`;
  const WATER_PASS_HEAD = `uniform sampler2D tColor, tDepth; uniform samplerCube uEnv; uniform float uEnvOn, uLit, uReach, uScreen, uExposure, uPixAng;
uniform mat4 uProjInv, uCamWorld, uViewProj; uniform vec2 uSpin; uniform vec3 uSunW, uSunCol;
varying vec2 vUv;
vec2 pUv;                                                       // the pixel being traced (in the half-size pass, a full-size one)
${WATER_OPTICS}${WATER_TRACE}
vec3 toDrum(vec3 v) { return vec3(uSpin.x * v.x + uSpin.y * v.y, -uSpin.y * v.x + uSpin.x * v.y, v.z); }
vec3 toWorld(vec3 v) { return vec3(uSpin.x * v.x - uSpin.y * v.y, uSpin.y * v.x + uSpin.x * v.y, v.z); }
uniform vec4 uGrid2; uniform vec2 uGrid3; uniform vec3 uCableIn, uCableOut;
// the share of a pixel covered by lines of half width hw (in grid units) at every whole grid coordinate,
// each axis exact while a pixel spans less than half a spacing, its mean when it spans more
float cableCover(vec2 g, vec2 hw, vec2 fw) {
  fw = max(fw, vec2(1.0e-5)); vec2 f = abs(fract(g + 0.5) - 0.5);
  vec2 exact = max(vec2(0.0), min(f + 0.5 * fw, hw) - max(f - 0.5 * fw, -hw)) / fw;   // the pixel's box over the line
  vec2 c = mix(exact, 2.0 * hw, smoothstep(0.25, 0.5, fw));
  return 1.0 - (1.0 - c.x) * (1.0 - c.y);
}
vec2 uvOf(vec4 c) { return c.w > 0.0 ? clamp(c.xy / c.w * 0.5 + 0.5, 0.0005, 0.9995) : pUv; }
// how far the thing seen at uv is (the sky: as far as a half float holds), to match traced pixels by depth
float viewDist(vec2 uv, float z) {
  if (z >= 0.999999) return 6.0e4;
  vec4 vp = uProjInv * vec4(uv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0);
  return min(6.0e4, length(vp.xyz / vp.w));
}
${SCREEN_FNS}// The water's effect on one pixel, as  picture(uvR) * M + Add : M what gets through the water (less the cables'
// share), Add the light the water adds (the Sun's core, the cables, what the skins mirror). traced = 0: no water
// on this pixel's line of sight, the picture as it is.
void waterAt(float z, out vec3 M, out vec3 Add, out vec2 uvR, out float traced) {
  M = vec3(1.0); Add = vec3(0.0); uvR = pUv; traced = 0.0;
  if (uNL > 0) {
    bool sky = z >= 0.999999;
    vec4 vp = uProjInv * vec4(pUv * 2.0 - 1.0, sky ? 1.0 : z * 2.0 - 1.0, 1.0);
    vec3 v = vp.xyz / vp.w, dv = normalize(v);
    vec3 oW = uCamWorld[3].xyz, dW = normalize(mat3(uCamWorld) * dv);
    float tEnd = sky ? uReach : length(v);
    vec3 o = toDrum(oW), d = toDrum(dW), T, Rw, p, Rd, Rk; float nIn; vec4 cP[4], cF[4]; vec3 cT[4]; int nC;
    waterTrace(o, d, tEnd, T, Rw, p, nIn, Rd, Rk, cP, cT, cF, nC);
    if (nIn > 0.5) {
      traced = 1.0;
      uvR = sky ? uvOf(uViewProj * vec4(toWorld(d), 0.0)) : uvOf(uViewProj * vec4(toWorld(p), 1.0));
      M = T;
      if (sky) {                                                 // the Sun: the picture holds it only as its sprite, but its core is
        float sd = max(0.0, dot(toWorld(d), uSunW));             // far brighter, so after the water it is still white with an aqua glare
        Add = uSunCol * T * uLit * (400.0 * smoothstep(0.999975, 0.999992, sd) + 6.0 * pow(sd, 4000.0) + 1.2 * pow(sd, 400.0) + 0.3 * pow(sd, 40.0));
      }
      // the cables on the skins crossed, farthest first: each hides what is behind it by the share of the pixel
      // it covers, worked out from its true width and the pixel's footprint on the skin (a pixel seen at a slant
      // covers more of the skin across the slant), where a pixel holds several, their mean share
      for (int k = 3; k >= 0; k--) {
        if (k >= nC || cP[k].w > 1.5) continue;
        vec3 q = cP[k].xyz; float rho = length(q.xy);
        float zc = uLC[0].x + clamp(floor((q.z - uLC[0].x) / uLC[0].y + 0.5), 0.0, uLC[0].z - 1.0) * uLC[0].y;
        float rs = uLA[0].z + (cP[k].w > 0.5 ? uLA[0].w : 0.0);
        vec2 sp = vec2(6.2831853 * rho / uGrid2.x, rs * 2.0 * uGrid2.y / uGrid2.z);   // the spacings in metres
        vec2 g = vec2(atan(q.y, q.x) / 6.2831853 * uGrid2.x, (atan(q.z - zc, uLA[0].x - rho) + uGrid2.y) / (2.0 * uGrid2.y) * uGrid2.z);
        vec4 F = cF[k]; float foot = F.x * uPixAng;
        vec2 fw = foot * sqrt(1.0 + (F.zw / F.y) * (F.zw / F.y)) / sp;
        float c = cableCover(g, uGrid3 / sp, fw);
        M *= 1.0 - c; Add = mix(Add, (cP[k].w > 0.5 ? uCableOut : uCableIn) * cT[k], c);
      }
      if (uEnvOn > 0.5) {                                        // what the skins mirror: the surroundings, and the Sun's glint
        vec3 rw = toWorld(Rd), env = textureCube(uEnv, rw).rgb;
        float g = 14.0 * uLit * smoothstep(0.9990, 0.99988, dot(rw, uSunW));
        Add += Rk * (env + uSunCol * g) + Rw * env * 0.5;
      }
    }
  }
}
`;
  // The full-screen pass: the picture (bg, then the scene) and its depth in, the finished picture out. On the
  // screen it runs in two steps: the water is traced for every other pixel each way (a quarter of them: the
  // trace is most of the cost, two quartics per skin crossed, and what it gives, the water's colour, the
  // bending and the mirrored light, changes smoothly across the picture), then every pixel takes the result
  // of whichever of its four nearest traced pixels lies at its own depth, so edges stay sharp. The cables
  // on the skins are worked out for those traced pixels' size, a softer line than before, the same share.
  const waterHalfMat = new THREE.ShaderMaterial({
    uniforms: waterU, depthTest: false, depthWrite: false, glslVersion: THREE.GLSL3,
    vertexShader: 'out vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy * 2.0, 0.0, 1.0); }',
    fragmentShader: WATER_PASS_HEAD + `layout(location = 0) out vec4 oM;
layout(location = 1) out vec4 oAdd;
layout(location = 2) out vec4 oUv;
void main() {
  // this half-size pixel stands for the full-size one at its corner; its depth goes along, to match it later
  ivec2 fp = min(ivec2(gl_FragCoord.xy) * 2, textureSize(tDepth, 0) - 1);
  pUv = (vec2(fp) + 0.5) / vec2(textureSize(tDepth, 0));
  float z = texelFetch(tDepth, fp, 0).x;
  vec3 M, Add; vec2 uvR; float traced;
  waterAt(z, M, Add, uvR, traced);
  oM = vec4(M, viewDist(pUv, z)); oAdd = vec4(Add, traced); oUv = vec4(uvR - pUv, 0.0, 1.0);
}`,
  });
  const waterReady = { at: 0, on: false };       // the trace compiled (see the start, at the end of this file)
  const waterJoinU = { tColor: waterU.tColor, tDepth: waterU.tDepth, tM: { value: null }, tAdd: { value: null }, tUv: { value: null },
    uExposure: waterU.uExposure, uScreen: waterU.uScreen, uProjInv: waterU.uProjInv, uNL: waterU.uNL, uFade: { value: 0 } };
  const waterJoinMat = new THREE.ShaderMaterial({
    uniforms: waterJoinU, depthTest: false, depthWrite: false,
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy * 2.0, 0.0, 1.0); }',
    fragmentShader: `uniform sampler2D tColor, tDepth, tM, tAdd, tUv; uniform float uExposure, uScreen, uFade; uniform mat4 uProjInv; uniform int uNL;
varying vec2 vUv;
// how far the thing seen at uv is (the sky: as far as a half float holds), to match traced pixels by depth
float viewDist(vec2 uv, float z) {
  if (z >= 0.999999) return 6.0e4;
  vec4 vp = uProjInv * vec4(uv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0);
  return min(6.0e4, length(vp.xyz / vp.w));
}
${SCREEN_FNS}
void main() {
  if (uNL == 0 || uFade <= 0.0) { vec3 c0 = sceneAA(vUv); gl_FragColor = vec4(uScreen > 0.5 ? toScreen(aces(c0)) : c0, 1.0); return; }
  ivec2 fp = ivec2(gl_FragCoord.xy), hs = textureSize(tM, 0);
  float z = viewDist(vUv, texelFetch(tDepth, fp, 0).x);
  // the traced pixels round this one: the one at the nearest depth (relative, so far and near both work)
  ivec2 b = fp / 2, best = b; float bd = 1.0e9;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    ivec2 h = clamp(b + ivec2(i, j), ivec2(0), hs - 1);
    float zh = texelFetch(tM, h, 0).w, e = abs(zh - z) / max(z, zh) + 0.001 * float(abs(i) + abs(j));
    if (e < bd) { bd = e; best = h; }
  }
  vec4 A = texelFetch(tAdd, best, 0);
  vec3 col;
  col = sceneAA(vUv);
  if (A.w > 0.5) col = mix(col, texture2D(tColor, vUv + texelFetch(tUv, best, 0).xy).rgb * texelFetch(tM, best, 0).rgb + A.rgb, uFade);
  gl_FragColor = vec4(uScreen > 0.5 ? toScreen(aces(col)) : col, 1.0);
}`,
  });
  // the same two steps for a face of the reflections' cube: linear light out, nothing mirrored (it is the
  // mirror); clones, so the same two programs (the trace takes the development laptop's driver many seconds to compile)
  const envU = { ...waterU, tColor: { value: null }, tDepth: { value: null }, uEnvOn: { value: 0 }, uScreen: { value: 0 }, uPixAng: { value: 0.03 },
    uEnv: { value: null },                       // (never the cube it draws into: a texture read while drawn to draws nothing)
    uProjInv: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() }, uViewProj: { value: new THREE.Matrix4() } };
  const waterEnvHalfMat = waterHalfMat.clone(); waterEnvHalfMat.uniforms = envU;
  const waterEnvJoinMat = waterJoinMat.clone();
  waterEnvJoinMat.uniforms = { tColor: envU.tColor, tDepth: envU.tDepth, tM: { value: null }, tAdd: { value: null }, tUv: { value: null },
    uExposure: envU.uExposure, uScreen: envU.uScreen, uProjInv: envU.uProjInv, uNL: envU.uNL, uFade: waterJoinU.uFade };
  const waterQuad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), waterJoinMat);
  waterQuad.frustumCulled = false;
  const waterScene = new THREE.Scene(); waterScene.add(waterQuad);
  const waterCam = new THREE.Camera();
  // the picture is drawn into this (with its depth), then the pass draws it to the screen
  // (one target per picture size, the last three kept: walking draws a smaller picture, and making a new
  // 5 million pixel target each time Walk was left cost a frame of 170 ms at 2880 x 1800)
  // Compile for the target a thing is really drawn into: three.js makes a program per output (the screen:
  // tone-mapped sRGB; a target: linear light), so compiling with the screen as the output, as before, made
  // every program again at its first real draw, in one blocking frame (1.7 s at the start of a drum, 4 s
  // when the water's trace was first used).
  function compileInto(rt, obj, cam) {
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(rt);
    try { return renderer.compileAsync(obj, cam); } finally { renderer.setRenderTarget(prev); }
  }
  const sceneRTs = [];
  const _rtSize = new THREE.Vector2();
  function sceneTarget() {
    renderer.getDrawingBufferSize(_rtSize);
    // (not multisampled: 4x on a half-float target cost the development laptop's graphics 5 ms walking and halved the
    // frame rate at 2880 x 1800; the pass smooths the edges instead, see sceneAA)
    let k = sceneRTs.findIndex(t => t.width === _rtSize.x && t.height === _rtSize.y);
    if (k < 0) {
      sceneRTs.unshift(new THREE.WebGLRenderTarget(_rtSize.x, _rtSize.y, { type: THREE.HalfFloatType,
        depthTexture: new THREE.DepthTexture(_rtSize.x, _rtSize.y, THREE.UnsignedIntType) }));
      if (sceneRTs.length > 3) { const old = sceneRTs.pop(); old.depthTexture.dispose(); old.dispose(); }
    } else if (k > 0) sceneRTs.unshift(sceneRTs.splice(k, 1)[0]);
    return sceneRTs[0];
  }
  const _vp = new THREE.Matrix4();
  function setPassCamera(u, cam, heightPx) {     // the matrices of the camera the picture was drawn with
    cam.updateMatrixWorld();
    u.uPixAng.value = 2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2) / heightPx;   // one pixel's angle
    u.uProjInv.value.copy(cam.projectionMatrixInverse);
    u.uCamWorld.value.copy(cam.matrixWorld);
    u.uViewProj.value.multiplyMatrices(cam.projectionMatrix, _vp.copy(cam.matrixWorld).invert());
  }
  // draw the frame: the background and the scene into the target, then the pass to the screen
  function drawFrame() {
    const rt = sceneTarget();
    renderer.setRenderTarget(rt);
    renderer.clear();
    renderer.render(bg, bgCamera);
    renderer.clearDepth();
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    waterU.tColor.value = rt.texture; waterU.tDepth.value = rt.depthTexture;
    if (waterU.uNL.value && waterReady.on) {                  // (no water, or its program still compiling: the join only smooths edges and tone-maps)
      const ht = halfTarget(rt.width, rt.height);
      setPassCamera(waterU, camera, ht.height);                // (a traced pixel stands for four: the cables' share is for that size)
      halfPass(waterHalfMat, ht, waterJoinU);
    }
    waterQuad.material = waterJoinMat;
    renderer.render(waterScene, waterCam);
  }
  function halfPass(mat, ht, joinU) {             // the trace, for every other pixel each way
    waterQuad.material = mat;
    renderer.setRenderTarget(ht);
    renderer.render(waterScene, waterCam);
    renderer.setRenderTarget(null);
    joinU.tM.value = ht.textures[0]; joinU.tAdd.value = ht.textures[1]; joinU.tUv.value = ht.textures[2];
  }
  const halfRTs = [];                           // one per picture size, the last three kept (as the scene's targets)
  function halfTarget(w, h) {
    const hw = Math.ceil(w / 2), hh = Math.ceil(h / 2);
    let k = halfRTs.findIndex(t => t.width === hw && t.height === hh);
    if (k < 0) {
      halfRTs.unshift(new THREE.WebGLRenderTarget(hw, hh, { count: 3, type: THREE.HalfFloatType, depthBuffer: false,
        minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }));
      if (halfRTs.length > 3) halfRTs.pop().dispose();
    } else if (k > 0) halfRTs.unshift(halfRTs.splice(k, 1)[0]);
    return halfRTs[0];
  }
  // one face of the reflections' cube: drawn into a small target, then through the water into the face
  let envTmp = null;
  function envFaceThroughWater(cube, face, bgCam, nearCam) {
    if (!envTmp) envTmp = new THREE.WebGLRenderTarget(cube.width, cube.width, { type: THREE.HalfFloatType,
      depthTexture: new THREE.DepthTexture(cube.width, cube.width, THREE.UnsignedIntType) });
    renderer.setRenderTarget(envTmp);
    renderer.clear();
    renderer.render(bg, bgCam);
    renderer.clearDepth();
    renderer.render(scene, nearCam);
    envU.tColor.value = envTmp.texture; envU.tDepth.value = envTmp.depthTexture;
    envU.uNL.value = waterU.uNL.value;
    const ht = halfTarget(envTmp.width, envTmp.height);
    setPassCamera(envU, nearCam, ht.height);
    if (envU.uNL.value) halfPass(waterEnvHalfMat, ht, waterEnvJoinMat.uniforms);
    waterQuad.material = waterEnvJoinMat;
    renderer.setRenderTarget(cube, face);
    renderer.render(waterScene, waterCam);
    waterQuad.material = waterJoinMat;
  }

  // ---- the same optics on the CPU: the sunlight in the town, and the check against a reference ----
  const fresnelJS = (ci, n1, n2) => { const s2 = (n1 / n2) ** 2 * (1 - ci * ci); if (s2 >= 1) return 1;
    const ct = Math.sqrt(1 - s2), rs = (n1 * ci - n2 * ct) / (n1 * ci + n2 * ct), rp = (n1 * ct - n2 * ci) / (n1 * ct + n2 * ci); return 0.5 * (rs * rs + rp * rp); };
  const skinT = (co, ior, glass) => (1 - fresnelJS(co, 1, glass)) * (1 - fresnelJS(Math.sqrt(1 - (1 - co * co) / (glass * glass)), glass, ior));
  const slabT = (ci, W, abs, ior, glass) => { const path = W / Math.sqrt(1 - (1 - ci * ci) / (ior * ior)), t = skinT(ci, ior, glass) ** 2; return abs.map(a => Math.exp(-a * path) * t); };
  // the layers as plain numbers (what the shader gets in uLA, uLB, uLC)
  const waterLayers = [];
  function layerDJS(L, x, y, z) {
    const rho = Math.hypot(x, y);
    let s;
    if (L.kind === 0) {
      const zc = L.z0 + Math.min(L.count - 1, Math.max(0, Math.floor((z - L.z0) / L.span + 0.5))) * L.span;
      s = Math.max(Math.abs(Math.hypot(rho - L.rc, z - zc) - L.r - 0.5 * L.w) - 0.5 * L.w, (L.zMin ?? -1e9) - z);
    } else s = Math.max(L.a - rho, rho - L.b, L.za - z, z - L.zb);
    return Math.max(s, rho - L.rhoMax, L.rhoMin - rho, z - waterU.uClipZ.value);
  }
  const inBandJS = (L, p) => { const rho = Math.hypot(p[0], p[1]); return rho >= L.a && rho <= L.b && p[2] >= L.za && p[2] <= L.zb && p[2] <= waterU.uClipZ.value; };
  const inLayerJS = (L, p) => L.kind === 0 ? layerDJS(L, p[0], p[1], p[2]) < 0 : inBandJS(L, p);
  function cutFaceJS(L, p) {                     // the same as cutFace in the shader
    if (L.kind !== 0) return false;
    const rho = Math.hypot(p[0], p[1]), zc = L.z0 + Math.min(L.count - 1, Math.max(0, Math.floor((p[2] - L.z0) / L.span + 0.5))) * L.span;
    const q = Math.hypot(rho - L.rc, p[2] - zc);
    return Math.abs(Math.abs(q - L.r - 0.5 * L.w) - 0.5 * L.w) > 0.02 && Math.max(rho - L.rhoMax, L.rhoMin - rho, (L.zMin ?? -1e9) - p[2]) > -0.02;
  }
  function quarticJS(a, b, c, d) {               // the same Ferrari as quartic() in the shader
    const a2 = a * a, p = b - 0.375 * a2, q = c - 0.5 * a * b + 0.125 * a2 * a, r = d - 0.25 * a * c + 0.0625 * a2 * b - 0.01171875 * a2 * a2, sh = -0.25 * a, x = [];
    const A = p, B = 0.25 * p * p - r, C = -0.125 * q * q, Q = (A * A - 3 * B) / 9, R3 = (2 * A * A * A - 9 * A * B + 27 * C) / 54;
    let m;
    if (R3 * R3 < Q * Q * Q) { const th = Math.acos(Math.max(-1, Math.min(1, R3 / Math.sqrt(Q * Q * Q)))), sq = Math.sqrt(Q);
      m = Math.max(...[th, th + 2 * P, th - 2 * P].map(u => -2 * sq * Math.cos(u / 3) - A / 3)); }
    else { const E = -Math.sign(R3) * Math.cbrt(Math.abs(R3) + Math.sqrt(R3 * R3 - Q * Q * Q)); m = E + (E !== 0 ? Q / E : 0) - A / 3; }
    if (m <= 1e-6) {
      const dd = p * p - 4 * r; if (dd < 0) return x;
      for (const z of [0.5 * (-p + Math.sqrt(dd)), 0.5 * (-p - Math.sqrt(dd))]) if (z >= 0) x.push(Math.sqrt(z) + sh, -Math.sqrt(z) + sh);
      return x;
    }
    const s2 = Math.sqrt(2 * m), h = q / (2 * s2), d1 = 2 * m - 4 * (0.5 * p + m - h), d2 = 2 * m - 4 * (0.5 * p + m + h);
    if (d1 >= 0) x.push(0.5 * (-s2 + Math.sqrt(d1)) + sh, 0.5 * (-s2 - Math.sqrt(d1)) + sh);
    if (d2 >= 0) x.push(0.5 * (s2 + Math.sqrt(d2)) + sh, 0.5 * (s2 - Math.sqrt(d2)) + sh);
    return x;
  }
  function torusHitsJS(o, d, rc, zc, a) {
    const c = [0, 0, zc], t0 = dot3(c.map((v, i) => v - o[i]), d), oo = [0, 1, 2].map(i => (o[i] + d[i] * t0 - c[i]) / rc), aa = a / rc;
    const B = 2 * dot3(oo, d), C = dot3(oo, oo) + 1 - aa * aa, dxy = d[0] * d[0] + d[1] * d[1], oxy = oo[0] * d[0] + oo[1] * d[1], cxy = oo[0] * oo[0] + oo[1] * oo[1];
    return quarticJS(2 * B, B * B + 2 * C - 4 * dxy, 2 * B * C - 8 * oxy, C * C - 4 * cxy).map(u => {
      let t = u * rc + t0;
      for (let j = 0; j < 2; j++) {
        const q = o.map((v, i) => v + d[i] * t), rho = Math.max(Math.hypot(q[0], q[1]), 1e-6), mx = rho - rc, mz = q[2] - zc, L = Math.max(Math.hypot(mx, mz), 1e-6);
        const g = (mx * (q[0] * d[0] + q[1] * d[1]) / rho + mz * d[2]) / L;
        if (Math.abs(g) > 1e-4) t -= (L - a) / g;
      }
      return t;
    });
  }
  function nextSurfaceJS(p, d, lim) {             // the same as nextSurface in the shader
    let tn = lim, ln = -1;
    const a = d[0] * d[0] + d[1] * d[1], b = p[0] * d[0] + p[1] * d[1], c0 = p[0] * p[0] + p[1] * p[1], at = s => p.map((v, k) => v + d[k] * s);
    waterLayers.forEach((L, i) => {
      const t = [];
      for (const r of L.kind === 0 ? [L.rhoMax, L.rhoMin] : [L.a, L.b]) { const disc = b * b - a * (c0 - r * r);
        if (a > 1e-9 && disc >= 0 && r > 0 && r < 1e8) { const q = Math.sqrt(disc); t.push((-b - q) / a, (-b + q) / a); } }
      if (Math.abs(d[2]) > 1e-9) { t.push((waterU.uClipZ.value - p[2]) / d[2]); if (L.kind === 1) t.push((L.za - p[2]) / d[2], (L.zb - p[2]) / d[2]);
        else if ((L.zMin ?? -1e9) > -1e8) t.push((L.zMin - p[2]) / d[2]); }
      if (L.kind === 0) for (let k = 0; k < Math.min(4, L.count); k++) { const zc = L.z0 + k * L.span; t.push(...torusHitsJS(p, d, L.rc, zc, L.r), ...torusHitsJS(p, d, L.rc, zc, L.r + L.w)); }
      for (const tk of t) if (tk > 1e-3 && tk < tn && inLayerJS(L, at(tk - 1e-3)) !== inLayerJS(L, at(tk + 1e-3))) { tn = tk; ln = i; }
    });
    return [tn, ln];
  }
  function waterNJS(L, p) {                     // the same as waterN in the shader
    const [x, y, z] = p, rho = Math.max(Math.hypot(x, y), 1e-4), rad = [x / rho, y / rho, 0];
    let best, n;
    if (L.kind === 0) {
      const zc = L.z0 + Math.min(L.count - 1, Math.max(0, Math.floor((z - L.z0) / L.span + 0.5))) * L.span;
      const mx = rho - L.rc, mz = z - zc, q = Math.max(Math.hypot(mx, mz), 1e-4), sh = q - L.r - 0.5 * L.w, sg = Math.sign(sh);
      best = Math.abs(sh) - 0.5 * L.w; n = [sg * rad[0] * mx / q, sg * rad[1] * mx / q, sg * mz / q];
      if ((L.zMin ?? -1e9) - z > best) { best = L.zMin - z; n = [0, 0, -1]; }
    } else {
      best = L.a - rho; n = rad.map(v => -v);
      if (rho - L.b > best) { best = rho - L.b; n = rad; }
      if (L.za - z > best) { best = L.za - z; n = [0, 0, -1]; }
      if (z - L.zb > best) { best = z - L.zb; n = [0, 0, 1]; }
    }
    if (rho - L.rhoMax > best) { best = rho - L.rhoMax; n = rad; }
    if (L.rhoMin - rho > best) { best = L.rhoMin - rho; n = rad.map(v => -v); }
    if (z - waterU.uClipZ.value > best) n = [0, 0, 1];
    return n;
  }
  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  function refractJS(d, n, eta) {               // GLSL's refract (n against d); null where it is held
    const c = dot3(n, d), k = 1 - eta * eta * (1 - c * c);
    if (k < 0) return null;
    const f = eta * c + Math.sqrt(k); return d.map((v, i) => eta * v - f * n[i]);
  }
  const reflectJS = (d, n) => { const c = 2 * dot3(n, d); return d.map((v, i) => v - c * n[i]); };
  // the same steps as waterTrace in the shader: T, the share mirrored, where it ends and its direction
  function waterTraceJS(o, d0, tEnd) {            // the same steps as waterTrace in the shader
    const abs = waterU.uAbs.value.toArray(), ior = waterU.uIor.value, glass = waterU.uGlass.value;
    const T = [1, 1, 1]; let Rk = [0, 0, 0], Rw = [0, 0, 0], p = [...o], d = [...d0], tr = 0, nIn = 0, cur = -1;
    if (!waterLayers.length) return { T, Rk, Rw, p: o.map((v, i) => v + d[i] * tEnd), d, nIn };
    const go = s => { p = p.map((v, k) => v + d[k] * s); tr += s; };
    waterLayers.forEach((L, i) => { if (inLayerJS(L, p)) cur = i; });
    for (let i = 0; i < 10; i++) {
      const rem = tEnd - tr;
      if (rem <= 0) break;
      const [tn, ev] = nextSurfaceJS(p, d, rem);
      if (cur >= 0) for (let k = 0; k < 3; k++) T[k] *= Math.exp(-abs[k] * tn);
      go(tn);
      if (ev < 0) break;
      const n = waterNJS(waterLayers[ev], p);
      if (cutFaceJS(waterLayers[ev], p) && !(cur < 0 && tEnd - tr < 0.25)) { T[0] = T[1] = T[2] = 0; break; }   // the water's end: opaque
      if (cur < 0) {
        if (tEnd - tr < 0.25) { go(tEnd - tr); break; }
        const ci = Math.max(1e-3, -dot3(d, n)), t = skinT(ci, ior, glass);
        if (nIn < 0.5) Rk = T.map(v => v * (1 - t)); else Rw = Rw.map((v, k) => v + T[k] * (1 - t));
        for (let k = 0; k < 3; k++) T[k] *= t;
        d = refractJS(d, n, 1 / ior); cur = ev; nIn++;
      } else {
        const nn = n.map(v => -v), e = refractJS(d, nn, ior);
        if (!e) d = reflectJS(d, nn);
        else { const t = skinT(Math.max(1e-3, dot3(e, n)), ior, glass); Rw = Rw.map((v, k) => v + T[k] * (1 - t)); for (let k = 0; k < 3; k++) T[k] *= t; d = e; cur = -1; }
      }
      go(0.002);
    }
    return { T, Rk, Rw, p, d, nIn };
  }
  // The sunlight in the town: sunlight followed from points spread over the floor toward the Sun,
  // through whatever water is on the way; light that runs into the drum's own floor on the far side
  // is the shadow map's business, not counted. The mean of what gets through is the colour and
  // strength of all light in the air (sunlight, earthshine, the bounce light).
  const _sunTint = new THREE.Color(1, 1, 1), _sunTintAt = new THREE.Vector3(9, 9, 9);
  function sunTintTrace(sunD, R, z0, len) {     // sunD: toward the Sun, in the drum's frame
    if (_sunTintAt.distanceToSquared(sunD) < 1e-5) return _sunTint;
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < 24; i++) for (let j = 0; j < 3; j++) {
      const a = (i + 0.5) / 24 * 2 * P, z = z0 + (j + 0.5) / 3 * len, o = [Math.cos(a) * (R - 2), Math.sin(a) * (R - 2), z];
      const res = waterTraceJS(o, [sunD.x, sunD.y, sunD.z], 2.2 * R);
      // blocked: the sunlight's last straight run meets the floor between the drum's two ends
      const p = res.p, d = res.d, A = d[0] * d[0] + d[1] * d[1], B = p[0] * d[0] + p[1] * d[1], Cc = p[0] * p[0] + p[1] * p[1] - R * R;
      if (A > 1e-9) { const s = (-B + Math.sqrt(Math.max(0, B * B - A * Cc))) / A, zf = p[2] + d[2] * s;
        if (s > 0 && zf > z0 && zf < z0 + len && Math.hypot(p[0], p[1]) < R) continue; }
      if (res.nIn < 0.5) continue;                // light that came in past the vault (none in these drums)
      r += res.T[0]; g += res.T[1]; b += res.T[2]; n++;
    }
    if (n) _sunTint.setRGB(r / n, g / n, b / n);
    _sunTintAt.copy(sunD);
    return _sunTint;
  }
  // for the check (tools/test_page.py): the shader's own slabT for a few angles, and the CPU's
  function waterProbe(cosines) {
    const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: false });
    const m = new THREE.ShaderMaterial({ uniforms: { uAbs: waterU.uAbs, uIor: waterU.uIor, uGlass: waterU.uGlass, uC: { value: 1 }, uW: { value: DR.shield ? DR.shield.water_m : 5 } },
      vertexShader: 'void main() { gl_Position = vec4(position.xy * 2.0, 0.0, 1.0); }',
      fragmentShader: `uniform float uC, uW;${WATER_OPTICS}\nvoid main() { gl_FragColor = vec4(slabT(uC, uW), 1.0); }` });
    const sc = new THREE.Scene(), cam = new THREE.Camera(), buf = new Float32Array(4), out = [];
    sc.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m));
    for (const c of cosines) {
      m.uniforms.uC.value = c;
      renderer.setRenderTarget(rt); renderer.render(sc, cam); renderer.readRenderTargetPixels(rt, 0, 0, 1, 1, buf); renderer.setRenderTarget(null);
      out.push({ cos: c, shader: [buf[0], buf[1], buf[2]], cpu: slabT(c, DR.shield.water_m, waterU.uAbs.value.toArray(), waterU.uIor.value, waterU.uGlass.value) });
    }
    rt.dispose(); m.dispose();
    return out;
  }
  // for the check: whole rays (origin, direction, length, in the drum's frame) through the shader's
  // waterTrace and the CPU's, with the layers as they are now
  function waterRays(rays) {
    const rt = new THREE.WebGLRenderTarget(4, 1, { type: THREE.FloatType, depthBuffer: false });
    const m = new THREE.ShaderMaterial({ uniforms: { ...waterU, uO: { value: new THREE.Vector3() }, uD: { value: new THREE.Vector3() }, uT: { value: 1 } },
      vertexShader: 'void main() { gl_Position = vec4(position.xy * 2.0, 0.0, 1.0); }',
      fragmentShader: `uniform vec3 uO, uD; uniform float uT;${WATER_OPTICS}${WATER_TRACE}
void main() { vec3 d = normalize(uD), T, Rw, p, Rd, Rk; float nIn; vec4 cP[4], cF[4]; vec3 cT[4]; int nC; waterTrace(uO, d, uT, T, Rw, p, nIn, Rd, Rk, cP, cT, cF, nC);
  int k = int(gl_FragCoord.x); gl_FragColor = k == 0 ? vec4(T, nIn) : k == 1 ? vec4(Rk, 0.0) : k == 2 ? vec4(d, 0.0) : vec4(p, 0.0); }` });
    const sc = new THREE.Scene(), cam = new THREE.Camera(), buf = new Float32Array(16), out = [];
    sc.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m));
    for (const r of rays) {
      const dn = new THREE.Vector3(...r.d).normalize();
      m.uniforms.uO.value.set(...r.o); m.uniforms.uD.value.copy(dn); m.uniforms.uT.value = r.t;
      renderer.setRenderTarget(rt); renderer.render(sc, cam); renderer.readRenderTargetPixels(rt, 0, 0, 4, 1, buf); renderer.setRenderTarget(null);
      const cpu = waterTraceJS(r.o, dn.toArray(), r.t);
      out.push({ shader: { T: [buf[0], buf[1], buf[2]], nIn: buf[3], Rk: [buf[4], buf[5], buf[6]], d: [buf[8], buf[9], buf[10]], p: [buf[12], buf[13], buf[14]] },
        cpu: { T: cpu.T, nIn: cpu.nIn, Rk: cpu.Rk, d: cpu.d, p: cpu.p } });
    }
    rt.dispose(); m.dispose();
    return out;
  }
  // The layers from the data: the vault's arch of water (or a round tube), the tanks under the floor.
  function setWaterLayers(built, fill) {
    waterLayers.length = 0;
    const SH = DR.shield;
    if (built && SH && SH.layers) {
      const d = built.drum, V = d.vault, z0 = -d.len / 2, vaultDone = built.parts.vault.meshes[1].count >= built.parts.vault.place.length;
      for (const spec of SH.layers) {
        if (spec.shape === 'arch' && vaultDone)          // between the arch's two skins, above the floor
          waterLayers.push({ kind: 0, rc: d.R - (V.rise - V.r), r: V.r, w: SH.water_m, z0: z0 + V.span / 2, span: V.span, count: V.arches, rhoMin: 0, rhoMax: d.R });
        else if (spec.shape === 'tube')                  // a round tube of habitat: water all round it (no floor limit)
          waterLayers.push({ kind: 0, rc: d.R - spec.tube_radius_m, r: spec.tube_radius_m, w: SH.water_m, z0: 0, span: 1, count: 1, rhoMin: 0, rhoMax: 1e9 });
        else if (spec.shape === 'band' && built.tankCaps.every(r => r.visible))   // the tanks under the floor, once the floor is whole
          waterLayers.push({ kind: 1, a: d.R, b: d.R + SH.tank_depth_m, za: z0, zb: -z0, rhoMin: 0, rhoMax: 1e9 });
      }
    }
    uploadWaterLayers(SH, fill);
  }
  function uploadWaterLayers(SH, fill) {        // the layers in waterLayers, and the water's optics, to the shader
    waterLayers.splice(WATER_MAX_LAYERS);
    waterU.uNL.value = waterLayers.length;
    { let rb = 0, z0 = 1e9, z1 = -1e9;
      for (const L of waterLayers) {
        if (L.kind === 0) { rb = Math.max(rb, Math.min(L.rhoMax, L.rc + L.r + L.w)); z0 = Math.min(z0, L.z0 - L.r - L.w); z1 = Math.max(z1, L.z0 + (L.count - 1) * L.span + L.r + L.w); }
        else { rb = Math.max(rb, L.b); z0 = Math.min(z0, L.za); z1 = Math.max(z1, L.zb); }
      }
      waterU.uBound.value.set(rb + 0.01, z0 - 0.01, z1 + 0.01, 0); }
    waterLayers.forEach((L, i) => {
      if (L.kind === 0) { waterU.uLA.value[i].set(L.rc, 0, L.r, L.w); waterU.uLC.value[i].set(L.z0, L.span, L.count, L.zMin ?? -1e9); }
      else { waterU.uLA.value[i].set(L.a, L.b, L.za, L.zb); waterU.uLC.value[i].set(0, 1, 1, 0); }
      waterU.uLB.value[i].set(L.kind, L.rhoMin, L.rhoMax, 0);
    });
    if (SH) {
      waterU.uAbs.value.fromArray(SH.absorption_per_m_rgb.map(a => a * fill));
      waterU.uIor.value = 1 + (SH.refractive_index - 1) * fill; waterU.uGlass.value = SH.glass_index;
    }
  }
  // once a frame: the layers (they fill during construction, while the air goes in), where the drum
  // has turned to, the Sun, and the light in the town
  const _sunD = new THREE.Vector3(), _camD = new THREE.Vector3();
  function waterFrame(built, lit) {
    const d = built ? built.drum : null;
    waterU.uExposure.value = renderer.toneMappingExposure;
    if (!d || !DR.shield) { waterLayers.length = 0; waterU.uNL.value = 0; inTintU.value.setRGB(1, 1, 1); return; }
    const V = d.vault;
    const fill = build.on && build.drum && build.tl ? build.tl.waterFill(build.t) : 1;
    setWaterLayers(built, fill);
    if (feat.water === false) waterU.uNL.value = 0;           // for checks: the picture without the water's optics
    waterU.uClipZ.value = cutaway ? 0 : 1e9;
    waterU.uSpin.value.set(Math.cos(spinAngle), Math.sin(spinAngle));
    waterU.uSunW.value.copy(sunDir); waterU.uSunCol.value.copy(sun.color); waterU.uLit.value = lit;
    waterU.uReach.value = camera.position.length() + 3 * (d.R + DR.shield.tank_depth_m);
    waterU.uEnv.value = envCube.texture; waterU.uEnvOn.value = feat.env ? 1 : 0; waterU.uExposure.value = renderer.toneMappingExposure;
    airU.value.set(2 * Math.sqrt(2 * d.R * V.rise), 1.5 * V.rise);   // the longest sight line under the vault; the air at the two ends of one across the drum
    built.parts.vault.meshes[0].visible = build.on;      // the cables are part of the pane's own picture (4.4 % of it); as tubes only while being built
    // (the layers are the same all round the axis, so only the Sun's angle from the axis matters)
    _sunD.copy(sunDir).applyAxisAngle(zAxis, -spinAngle); _sunD.set(Math.hypot(_sunD.x, _sunD.y), 0, _sunD.z);
    inTintU.value.copy(sunTintTrace(_sunD, d.R, -d.len / 2, d.len));
    frameU.uGrid.value.set(DV.cable_diameter_m / 2 / DV.cable_spacing_m, DR.shield.cross_joint_m / 2 / DV.pane_m[1]);
    // the frames are grey metal (albedo about 0.3) in the light that falls on the side seen: from the town,
    // the side facing it, lit only by light bounced off the town (so they are dark lines against the sky);
    // from outside, the side facing space, in sunlight
    const cam = _camD.copy(camera.position).applyAxisAngle(zAxis, -spinAngle), rhoC = Math.hypot(cam.x, cam.y);
    const inTown = rhoC < d.R && Math.hypot(rhoC - (d.R - (V.rise - V.r)), cam.z - (-d.len / 2 + (Math.floor(Math.min(V.arches - 0.001, Math.max(0, (cam.z + d.len / 2) / V.span))) + 0.5) * V.span)) < V.r;
    waterU.uCableIn.value.copy(inTintU.value).multiplyScalar(0.3 * bounceU.value);
    waterU.uCableOut.value.setScalar(0.3 * 0.5 * lit + 0.003);
    frameU.uFrame.value.copy(inTown ? waterU.uCableIn.value : waterU.uCableOut.value);
    { const VT = vaultOf(d.n), rows = Math.max(1, Math.round(VT.arc / DV.pane_m[1]));
      waterU.uGrid2.value.set(Math.round(2 * P * d.R / DV.cable_spacing_m), VT.phi, rows, 0);
      waterU.uGrid3.value.set(DV.cable_diameter_m / 2, DR.shield.cross_joint_m / 2); }
    // the panes' frames as geometry only while the vault is being built: once it is whole, the pass draws them
    built.parts.vault.meshes[1].visible = built.parts.vault.meshes[2].visible = !waterU.uNL.value || !waterLayers.some(L => L.kind === 0);
    if (scene.fog) scene.fog.color.multiply(inTintU.value);                       // the haze is that same light, scattered
    // the rings that close the tanks at the drum's two ends: there once the floor is whole
    const fl = built.parts.floor;
    built.tankCaps.forEach(r => { r.visible = fl.meshes[0].count >= fl.place.length; });
  }
  // The skins' frames: a 109 mm cable along each long edge of a pane (the panes are 2.5 m wide, so the
  // cables hide 4.4 % of the view) and a 60 mm joint across every 16 m. How much of each pixel they cover
  // is worked out exactly, so far away they are a faint even veil instead of a flickering pattern. The
  // glass itself is clear: what it does to the light is the water pass's. Lit by the town's light on the
  // town side, by sunlight on the side toward space.
  const frameU = { uFrame: { value: new THREE.Color(0.1, 0.1, 0.1) },
    uGrid: { value: new THREE.Vector2(0.02, 0.002) } };
  function frameMat() {
    const m = new THREE.ShaderMaterial({
      uniforms: frameU, transparent: true, depthWrite: false, side: THREE.DoubleSide, clipping: true,
      vertexShader: `varying vec2 vUv;
#include <clipping_planes_pars_vertex>
void main() { vUv = uv; vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mvPosition;
  #include <clipping_planes_vertex>
}`,
      fragmentShader: `uniform vec3 uFrame; uniform vec2 uGrid; varying vec2 vUv;
#include <clipping_planes_pars_fragment>
void main() {
  #include <clipping_planes_fragment>
  vec2 fw = min(fwidth(vUv), vec2(1.0)), hw = uGrid;
  vec2 cv = clamp((hw - (vUv - 0.5 * fw)) / fw, 0.0, 1.0) + clamp(((vUv + 0.5 * fw) - (1.0 - hw)) / fw, 0.0, 1.0);
  float line = min(1.0, cv.x + cv.y);
  if (line < 0.01) discard;
  gl_FragColor = vec4(uFrame, line);
}`,
    });
    stationMats.push(m);                        // the cutaway clips it like every other part
    return m;
  }

  // ---------- house facades: one texture atlas, chosen per house ----------
  // 7 columns (4 front layouts of door and windows, 2 garden sides, 1 plain
  // side wall) x 3 rows (render, timber boards, brick), light greys so the
  // per-house colour tints them. Each house picks its column and row through
  // an instanced attribute (aHouse = front layout, garden layout, cladding).
  const facadeAtlas = canvasTexture(7 * 128, 3 * 64, (g, w, h) => {
    const TW = 128, TH = 64;
    for (let row = 0; row < 3; row++) for (let col = 0; col < 7; col++) {
      const x0 = col * TW, y0 = (2 - row) * TH;         // the texture is flipped: row 0 at the bottom
      g.save(); g.beginPath(); g.rect(x0, y0, TW, TH); g.clip();
      g.fillStyle = ['#f2f2f0', '#e2ddd6', '#dcd3cc'][row]; g.fillRect(x0, y0, TW, TH);
      const glass = (x, y, ww, hh) => {               // in metres-ish units of the 128 x 64 tile (wall 3.6 m: 1 m = 17.8 px)
        const gr = g.createLinearGradient(0, y0 + y, 0, y0 + y + hh);   // the sky reflected at the top, the room behind lower down
        gr.addColorStop(0, '#a9c2d4'); gr.addColorStop(0.35, '#5b7890'); gr.addColorStop(1, '#22303c');
        g.fillStyle = gr; g.fillRect(x0 + x, y0 + y, ww, hh);
        g.strokeStyle = '#efeae2'; g.lineWidth = 2; g.strokeRect(x0 + x, y0 + y, ww, hh);
      };
      const door = (x, glazed) => { g.fillStyle = glazed ? '#33424f' : ['#6d4c33', '#2f4a5c', '#8a3b2e', '#3c5a3a'][(col + row) % 4]; g.fillRect(x0 + x, y0 + 27, 16, 37); g.strokeStyle = '#efeae2'; g.lineWidth = 2; g.strokeRect(x0 + x, y0 + 27, 16, 37); };
      if (col === 0) { door(56, false); glass(12, 26, 30, 22); glass(86, 26, 30, 22); }
      else if (col === 1) { door(14, false); glass(46, 22, 70, 26); }
      else if (col === 2) { door(98, false); glass(10, 26, 26, 22); glass(50, 26, 26, 22); }
      else if (col === 3) { door(56, false); glass(76, 27, 8, 37); glass(14, 18, 18, 30); glass(96, 18, 18, 30); }
      else if (col === 4) { glass(14, 27, 44, 37); glass(76, 22, 38, 26); }
      else if (col === 5) { glass(10, 27, 30, 37); glass(46, 27, 30, 37); glass(86, 24, 30, 24); }
      else { glass(52, 26, 22, 18); }
      g.restore();
    }
  }, 1, 1);
  function atlasMat(mode) {                     // mode 0: front, 1: garden side, 2: plain side wall
    const m = mat({ map: facadeAtlas, roughness: 0.82, metalness: 0 });
    m.onBeforeCompile = sh => {
      const col = mode === 0 ? 'aHouse.x' : mode === 1 ? '(4.0 + aHouse.y)' : '6.0';
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 aHouse;')
        .replace('#include <uv_vertex>', `#include <uv_vertex>\n  vMapUv = vMapUv * vec2(${(1 / 7).toFixed(6)}, ${(1 / 3).toFixed(6)}) + vec2(${col} / 7.0, aHouse.z / 3.0);`);
      // window glass (the blue-grey of the atlas, far bluer than any wall or frame) is smooth: it mirrors the street
      sh.fragmentShader = sh.fragmentShader.replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  roughnessFactor = mix(roughnessFactor, 0.05, step(0.02, sampledDiffuseColor.b) * smoothstep(1.3, 1.6, sampledDiffuseColor.b / max(sampledDiffuseColor.r, 0.001)));`);
    };
    m.customProgramCacheKey = () => 'atlas' + mode;
    m.userData.windows = true;
    // the cladding itself is a photo (render, timber boards, brick: aHouse.z), tinted by the house's colour; not on glass and doors
    return photoDetail(glow(m), { names: [['plaster', 1 / 2.5], ['boards', 1 / 2.0], ['brick', 1 / 1.0]], pick: 'aHouse.z', normal: 0.8,
      mask: 'smoothstep(0.56, 0.64, texture2D(map, vMapUv).g)' });
  }
  // roofs and other unit shapes (bottom at y = 0, footprint -0.5..0.5)
  const triGeo = v => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(v.flat(), 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Array(v.length * 2).fill(0), 2)); g.computeVertexNormals(); return g; };
  const quad = (a, b, c, d) => [a, b, c, a, c, d];
  const hipRoofGeo = triGeo([
    ...quad([-0.5, 0, -0.5], [0.5, 0, -0.5], [0.25, 1, 0], [-0.25, 1, 0]), ...quad([0.5, 0, 0.5], [-0.5, 0, 0.5], [-0.25, 1, 0], [0.25, 1, 0]),
    [-0.5, 0, 0.5], [-0.5, 0, -0.5], [-0.25, 1, 0], [0.5, 0, -0.5], [0.5, 0, 0.5], [0.25, 1, 0]]);
  const shedRoofGeo = triGeo([                   // mono-pitch: high at the front (local -z), down to the garden
    ...quad([-0.5, 1, -0.5], [-0.5, 0, 0.5], [0.5, 0, 0.5], [0.5, 1, -0.5]).map(p => p), ...quad([-0.5, 0, -0.5], [-0.5, 1, -0.5], [0.5, 1, -0.5], [0.5, 0, -0.5]),
    [-0.5, 0, -0.5], [-0.5, 0, 0.5], [-0.5, 1, -0.5], [0.5, 0, 0.5], [0.5, 0, -0.5], [0.5, 1, -0.5]]);
  const wedgeGeo = triGeo([                      // a ramp: 0 at z = -0.5 rising to 1 at z = +0.5
    ...quad([-0.5, 0, -0.5], [0.5, 0, -0.5], [0.5, 1, 0.5], [-0.5, 1, 0.5]), ...quad([0.5, 0, 0.5], [-0.5, 0, 0.5], [-0.5, 1, 0.5], [0.5, 1, 0.5]),
    [-0.5, 0, -0.5], [-0.5, 1, 0.5], [-0.5, 0, 0.5], [0.5, 0, -0.5], [0.5, 0, 0.5], [0.5, 1, 0.5]]);
  const moundGeo = new THREE.LatheGeometry([...Array(13).keys()].map(i => { const r = 1 - i / 12; return new THREE.Vector2(Math.max(0.001, r), Math.cos(P * r / 2) ** 2); }), 20);
  const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

  function buildDrum(n) {
    const d = drumGeom(n), sp = drumSpecs(n), R = d.R;
    const ao = contactAOMap(R, d.len, sp), aoG = m => contactGround(m, ao);     // contact shading on the ground (see "contact shading")
    const group = new THREE.Group(), spin = new THREE.Group();
    group.add(spin);
    const parts = {}, built0 = {};            // type -> { meshes: [InstancedMesh], place: [Matrix4], places: per mesh, ... }
    function part(type, geos, mats, place, extra = {}) {
      const meshes = geos.map((g, i) => {
        const im = new THREE.InstancedMesh(g, mats[i], Math.max(1, place.length));
        im.count = place.length;
        im.castShadow = extra.shadow ? extra.shadow(i) : i === 0; im.receiveShadow = true;
        if (extra.attrs && extra.attrs[i]) g.setAttribute(extra.attrs[i].name, new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, place.length) * extra.attrs[i].size), extra.attrs[i].size));
        spin.add(im);
        return im;
      });
      parts[type] = { type, meshes, place, geo: geos[0], mat: mats[0], items: sp.T[type] ? sp.T[type].items : [], ...extra };
      setPartOrder(parts[type], place.map((_, k) => k));
      meshes.forEach(im => im.computeBoundingSphere());
      if (extra.split) {                       // a second set of meshes: while walking, the instances near enough to cast a shadow (see lodApply)
        parts[type].cast0 = meshes.map(im => im.castShadow);
        parts[type].full = meshes.map(im => im.geometry);       // and extra.low: simpler shapes for the rest (beyond 100 m), by mesh
        parts[type].twins = meshes.map(im => { const t = new THREE.InstancedMesh(im.geometry, im.material, Math.max(1, place.length));
          t.count = 0; t.castShadow = im.castShadow; t.receiveShadow = true; t.frustumCulled = false; spin.add(t); return t; });
      }
    }
    // the frame of a point on the floor: x around (with the spin), y up toward the axis, z along the axis
    const floorFrame = (a, z, r = R) => { const c = Math.cos(a), s = Math.sin(a);
      return new THREE.Matrix4().makeBasis(new THREE.Vector3(-s, c, 0), new THREE.Vector3(-c, -s, 0), new THREE.Vector3(0, 0, 1)).setPosition(c * r, s * r, z); };
    const scaled = (m4, sx, sy, sz) => m4.multiply(new THREE.Matrix4().makeScale(sx, sy, sz));
    const DECK = R - 0.08;                      // heights in the city are metres above this deck
    const at = (x, z0w, z, y = 0) => floorFrame(x / R, z0w + z, DECK).multiply(new THREE.Matrix4().makeTranslation(0, y, 0));
    const vary = (hex, k, amt) => { const r = seeded(k * 7919 + 13); return new THREE.Color(hex).offsetHSL((r() - 0.5) * amt * 0.1, (r() - 0.5) * amt * 0.2, (r() - 0.5) * amt * 0.12); };
    const up = m4 => new THREE.Vector3().setFromMatrixColumn(m4, 1).normalize();
    const unitBox = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    if (sp.T.hub) {
      part('hub', [new THREE.CylinderGeometry(DR.hub_radius_m, DR.hub_radius_m, sp.T.hub.items[0].len - 0.2, 40).rotateX(P / 2)],
        [mat({ map: domeTex, roughness: 0.9, metalness: 0, side: THREE.DoubleSide })],
        sp.T.hub.items.map(it => new THREE.Matrix4().makeTranslation(0, 0, it.z)),
        { label: 'hub segment', approach: () => new THREE.Vector3(0, 0, 1), radius: DR.hub_radius_m, center: new THREE.Vector3() });
      part('spoke', [new THREE.CylinderGeometry(DR.spoke_radius_m, DR.spoke_radius_m, sp.T.spoke.items[0].len - 0.15, 20)],
        [mat({ color: 0xe4dfd4, roughness: 0.9, metalness: 0, side: THREE.DoubleSide })],
        sp.T.spoke.items.map(it => new THREE.Matrix4().makeTranslation(0, 0, it.z).multiply(new THREE.Matrix4().makeRotationZ(it.a - P / 2))
          .multiply(new THREE.Matrix4().makeTranslation(0, it.r, 0))),
        { label: 'spoke segment', approach: m4 => new THREE.Vector3(0, 0, Math.sign(new THREE.Vector3().setFromMatrixPosition(m4).z) || 1),
          radius: DR.spoke_radius_m, center: new THREE.Vector3() });
    }
    // floor = outer hull, a bare deck inside until the city is laid on it
    const panelGeo = (r, arc) => new THREE.CylinderGeometry(r, r, sp.plen, 3, 1, true, -arc / 2, arc).rotateX(P / 2);
    const radialOut = m4 => { const p3 = new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().copy(m4).multiply(new THREE.Matrix4().makeTranslation(0, -1, 0))); p3.z = 0; return p3.normalize(); };
    // under the floor: the water shield. Each hull panel carries its own tank, 5 m deep (the shield's
    // water, in cells, so a leak or a hit empties one cell): the panel's outer face is the tank's bottom
    // (only that bottom is drawn per panel, facing out: tank walls under the whole floor would be
    // drawn, hidden, under every walking frame; the open ends of the tanks are closed by two rings)
    const SH = DR.shield, TD = SH.tank_depth_m, RO = R + TD;
    const hullMat = mat({ map: drumTexture('#9aa1aa', '#d9dce0', 1, 1), roughness: 0.7, metalness: 0.2, side: THREE.FrontSide });
    {
      const capTex = drumTexture('#9aa1aa', '#d9dce0', sp.panelsAround, 1), capMat = mat({ map: capTex, roughness: 0.7, metalness: 0.2, side: THREE.DoubleSide });
      built0.tankCaps = [-1, 1].map(sd => { const ring = new THREE.Mesh(new THREE.CylinderGeometry(RO, R, 0.05, 256, 1, true).rotateX(P / 2), capMat);
        ring.position.z = sd * d.len / 2; ring.castShadow = false; ring.receiveShadow = true; spin.add(ring); return ring; });
    }
    part('floor', [panelGeo(RO, sp.dA), panelGeo(R - 0.03, sp.dA)],
      [hullMat,
       inAir(mat({ map: drumTexture('#8a8f96', '#b4b8bd', 1, 1), roughness: 0.9, metalness: 0.1, side: THREE.BackSide }))],
      sp.T.floor.items.map(it => new THREE.Matrix4().makeRotationZ(it.a + P / 2).setPosition(0, 0, it.z)),
      { label: 'floor panel', approach: m4 => radialOut(m4), radius: 1, center: new THREE.Vector3(0, -R, 0) });
    if (sp.T.berth) {                            // rim catch berths: a cradle with damped catch arms under the floor, a ballast tank beside it
      const B = DR.rim_berths;
      const cradle = mergeGeos([new THREE.BoxGeometry(B.cradle_len_m, 1.2, 10).translate(0, -1.0, 0),
        ...[-1, 1].flatMap(sx => [-18, 0, 18].map(x => new THREE.BoxGeometry(1.0, 6, 1.0).translate(x, -4.0, sx * 5.2)))]);
      const tank = new THREE.CylinderGeometry(3, 3, 20, 16).rotateZ(P / 2).translate(0, -3.5, -12);
      // painted, like the hull (bare dark metal mirrored black space and read as holes in the rim)
      part('berth', [cradle, tank], [mat({ color: 0xa3a9b0, roughness: 0.7, metalness: 0.15 }), mat({ color: 0xdcdfe2, roughness: 0.55, metalness: 0.1 })],
        sp.T.berth.items.map(it => floorFrame(it.a, it.z, RO)),
        { label: 'catch berth', approach: m4 => radialOut(m4), radius: 6, center: new THREE.Vector3(0, -3, 0), shadow: () => false });   // no shadow: the Sun skims the hull, and at 0.7 m a pixel the shadow map smeared a cradle's long shadow into streaks
      parts.berth.meshes.forEach(im => { im.receiveShadow = false; });
    }
    // ground: tiles from the deck up to the terrain, tilted with its slope, coloured by land use
    const LAND = { park: 0x5b8a3a, lawn: 0x679a41, allot: 0x6e6a34, housing: 0x6c9446, centre: 0xcac3b5, utility: 0x9c9b96,
      path: 0xcfc6b4, plaza: 0xddd5c4, service: 0x7f8084, water: 0x2f5f7f, view: 0x5b8a3a };
    const tileM = (t, sink = 0) => {
      const xc = (t.x0 + t.x1) / 2, zc = (t.z0 + t.z1) / 2, w = t.x1 - t.x0, dd = t.z1 - t.z0;
      const gx = (terrainAt(xc + 1, zc, t.sec) - terrainAt(xc - 1, zc, t.sec)) / 2, gz = (terrainAt(xc, zc + 1, t.sec) - terrainAt(xc, zc - 1, t.sec)) / 2;
      const y0 = (Math.abs(gx) * w + Math.abs(gz) * dd) / 2, H = Math.max(0.04, t.top - sink - y0);
      const sh = new THREE.Matrix4().set(w, 0, 0, 0, gx * w, H, gz * dd, y0, 0, 0, dd, 0, 0, 0, 0, 1);   // the top follows the slope
      return at(xc, t.z0w, zc).multiply(sh);
    };
    part('paving', [unitBox.clone()], [aoG(groundMat(false))], sp.T.paving.items.map(t => tileM(t)),
      { label: 'paving and fill', approach: up, radius: 1, center: new THREE.Vector3(0, 0.5, 0), shadow: () => false, lod: true,
        attrs: [{ name: 'aKind', size: 1, values: sp.T.paving.items.map(t => [t.type === 'plaza' ? 1 : 0]) }],
        colors: [sp.T.paving.items.map((t, k) => vary(LAND[t.type], k, 0.4))] });
    part('soil', [unitBox.clone()], [aoG(groundMat(true))], sp.T.soil.items.map(t => tileM(t)),
      { label: 'growing medium and fill', approach: up, radius: 1, center: new THREE.Vector3(0, 0.5, 0), shadow: () => false, lod: true,
        attrs: [{ name: 'aKind', size: 1, values: sp.T.soil.items.map(t => [t.type === 'allot' ? 1 : 0]) }],
        colors: [sp.T.soil.items.map((t, k) => vary(LAND[t.type], k, 0.6))] });
    part('water', [unitBox], [aoG(pondMat())], sp.T.water.items.map(t => tileM(t, 0.25)),
      { label: 'pond liner and water', approach: up, radius: 1, center: new THREE.Vector3(0, 0.5, 0), shadow: () => false, lod: true,
        colors: [sp.T.water.items.map((t, k) => vary(LAND.water, k, 0.15))] });
    part('mound', [moundGeo], [aoG(groundMat(true))], sp.T.mound.items.map(m => scaled(at(m.x, m.z0w, m.z, m.base - 0.3), m.r, m.h + 0.3, m.r)),
      { label: 'hill', approach: up, radius: 4, center: new THREE.Vector3(0, 0.5, 0), shadow: () => false, lod: true,
        colors: [sp.T.mound.items.map((m, k) => vary(LAND.park, k + 5, 0.5))] });
    // retaining walls (with a railing where the drop is 0.5 m or more), steps, ramps
    const wallMat = photoDetail(glow(mat({ color: 0xb9b4aa, roughness: 0.9, metalness: 0 })), { names: [['concrete', 1 / 2.5]] });
    const railMat = inAir(mat({ color: 0x3a3f45, roughness: 0.5, metalness: 0.6 }));
    const wallM = (w, rail) => {
      const xm = (w.x0 + w.x1) / 2, zm = (w.z0 + w.z1) / 2, len = Math.hypot(w.x1 - w.x0, w.z1 - w.z0) + 0.3, alongX = Math.abs(w.x1 - w.x0) > Math.abs(w.z1 - w.z0);
      const m4 = at(xm, w.z0w, zm, w.base + (rail ? w.hi : w.lo - 0.2));
      if (!alongX) m4.multiply(new THREE.Matrix4().makeRotationY(P / 2));
      return rail ? scaled(m4, len, 1.0, 0.06) : scaled(m4, len, w.hi - w.lo + 0.3, 0.3);
    };
    part('wall', [unitBox, unitBox], [wallMat, railMat], sp.T.wall.items.map(w => wallM(w, false)),
      { label: 'retaining wall', approach: up, radius: 2, center: new THREE.Vector3(0, 0.5, 0), shadow: () => true, lod: true,
        places: [null, sp.T.wall.items.map(w => w.rail ? wallM(w, true) : ZERO)] });
    const stepM = s => {
      const f = s.f, u0 = s.i / f.n, u1 = (s.i + 1) / f.n, top = f.dh0 + (f.dh1 - f.dh0) * (s.i + 1) / f.n;
      const fromTop = f.top === 'z1' || f.top === 'x1';
      let x0 = f.x0, x1 = f.x1, z0 = f.z0, z1 = f.z1;
      if (f.ax === 'z') { const L = f.z1 - f.z0; [z0, z1] = fromTop ? [f.z0 + u0 * L, f.z0 + u1 * L] : [f.z1 - u1 * L, f.z1 - u0 * L]; }
      else { const L = f.x1 - f.x0; [x0, x1] = fromTop ? [f.x0 + u0 * L, f.x0 + u1 * L] : [f.x1 - u1 * L, f.x1 - u0 * L]; }
      const bottom = Math.min(f.dh0, f.dh1) - 0.3;
      return scaled(at((x0 + x1) / 2, s.z0w, (z0 + z1) / 2, s.base + bottom), x1 - x0, top - bottom, z1 - z0);
    };
    part('step', [unitBox], [aoG(photoDetail(glow(mat({ color: 0xc9c3b6, roughness: 0.85 })), { names: [['concrete', 1 / 2.5]] }))], sp.T.step.items.map(stepM),
      { label: 'steps', approach: up, radius: 1, center: new THREE.Vector3(0, 0.5, 0), shadow: () => true, lod: true });
    const rampM = r => {
      const f = r.f, xm = (f.x0 + f.x1) / 2, zm = (f.z0 + f.z1) / 2, lo = Math.min(f.dh0, f.dh1), hi = Math.max(f.dh0, f.dh1);
      const rot = { z1: 0, z0: P, x1: P / 2, x0: -P / 2 }[f.top];
      const across = f.ax === 'z' ? f.x1 - f.x0 : f.z1 - f.z0, long = f.ax === 'z' ? f.z1 - f.z0 : f.x1 - f.x0;
      return scaled(at(xm, r.z0w, zm, r.base + lo).multiply(new THREE.Matrix4().makeRotationY(rot)), across, hi - lo, long);
    };
    part('ramp', [wedgeGeo], [aoG(photoDetail(glow(mat({ color: 0xd3cdbf, roughness: 0.9 })), { names: [['concrete', 1 / 2.5]] }))], sp.T.ramp.items.map(rampM),
      { label: 'ramp', approach: up, radius: 1, center: new THREE.Vector3(0, 0.5, 0), shadow: () => true, lod: true });
    // halls: neighbourhood centres and utility plant rooms, one storey, built from 4 m modules (on a plinth)
    const hallTex = facadeTexture('hall'), hallWall = photoDetail(glow(mat({ map: hallTex, roughness: 0.6, metalness: 0.05 })), { names: [['concrete', 1 / 2.5]], mask: 'smoothstep(0.5, 0.8, texture2D(map, vMapUv).g)' });   // not on the glass
    contactWall(hallWall, 0.5);
    const hallRoof = glow(mat({ color: 0xd0d2d4, roughness: 0.75, metalness: 0.2 }));
    part('hall', [unitBox], [[hallWall, hallWall, hallRoof, hallRoof, hallWall, hallWall]],
      sp.T.hall.items.map(b => scaled(at((b.x0 + b.x1) / 2, b.z0w, (b.z0 + b.z1) / 2, b.base - 0.5), b.x1 - b.x0 - 0.05,
        (b.kind === 'utility' ? DC.utility_height_m : DC.centre_height_m) + 0.5, b.z1 - b.z0)),
      { label: 'hall module', approach: up, radius: 4, center: new THREE.Vector3(0, 0.5, 0), lod: true,
        colors: [sp.T.hall.items.map((b, k) => vary(b.kind === 'utility' ? 0xb9bcc0 : 0xf1e6d2, k, 0.3))] });
    // houses: a body (and an L-wing), one of four roof shapes, facade from the atlas, colours from the plan
    const frontMat = contactWall(atlasMat(0), 0.4), backMat = contactWall(atlasMat(1), 0.4), sideMat = contactWall(atlasMat(2), 0.4);
    // roof tiles: rows along the eaves, by the distance down the slope from the ridge (flat roofs: straight across)
    const roofMat = photoDetail(glow(mat({ color: 0xffffff, roughness: 0.7, metalness: 0.05, side: THREE.DoubleSide })), { names: [['roof', 1 / 2.4]], normal: 0.9,
      uv: `abs(normal.y) > 0.9 ? phL.xz : (abs(normal.x) > abs(normal.z) ? vec2(phL.z, (1.0 - position.y) * length(vec2(phS.y, 0.25 * phS.x))) : vec2(phL.x, (1.0 - position.y) * length(vec2(phS.y, 0.5 * phS.z))))` });
    const H = sp.T.house.items;
    const hFrame = h => at(h.x, h.z0w, h.z, h.base).multiply(new THREE.Matrix4().makeRotationY(h.rot));
    const body = h => scaled(hFrame(h).multiply(new THREE.Matrix4().makeTranslation(0, -0.4, 0)), h.w, h.h + 0.4, h.d);
    const wing = h => h.wing ? scaled(hFrame(h).multiply(new THREE.Matrix4().makeTranslation(h.wing[0], -0.4, h.wing[1])), h.wing[2], h.h - 0.25 + 0.4, h.wing[3]) : ZERO;
    const roof = (h, kind) => {
      if (h.roof !== kind) return ZERO;
      const m4 = hFrame(h).multiply(new THREE.Matrix4().makeTranslation(0, h.h, 0));
      if (kind === 'flat') return scaled(m4, h.w + 0.1, h.pitch, h.d + 0.1);
      if (kind === 'gable' && h.ridge) return scaled(m4.multiply(new THREE.Matrix4().makeRotationY(P / 2)), h.d + 0.5, h.pitch, h.w + 0.4);
      return scaled(m4, h.w + 0.5, h.pitch, h.d + 0.5);
    };
    const wingRoof = h => h.wing ? scaled(hFrame(h).multiply(new THREE.Matrix4().makeTranslation(h.wing[0], h.h - 0.25, h.wing[1])), h.wing[2] + 0.2, 0.3, h.wing[3] + 0.2) : ZERO;
    const gableGeo = roofGeometry(1, 1, 1, 0, 0);
    const wallCol = H.map(h => new THREE.Color(h.wall)), roofCol = H.map((h, k) => vary(new THREE.Color(h.roofc).getHex(), k, 0.25));
    const houseAttr = H.map(h => [h.lay, h.back, h.mat]);
    part('house', [unitBox.clone(), unitBox.clone(), gableGeo, hipRoofGeo, shedRoofGeo, unitBox, unitBox],
      [[sideMat, sideMat, roofMat, roofMat, frontMat, backMat], [sideMat, sideMat, roofMat, roofMat, sideMat, backMat], roofMat, roofMat, roofMat, roofMat, roofMat],
      H.map(body),
      { label: 'house kit', approach: up, radius: 4, center: new THREE.Vector3(0, 0.5, 0), shadow: () => true, lod: true,
        places: [null, H.map(wing), H.map(h => roof(h, 'gable')), H.map(h => roof(h, 'hip')), H.map(h => roof(h, 'shed')), H.map(h => roof(h, 'flat')), H.map(wingRoof)],
        colors: [wallCol, wallCol, roofCol, roofCol, roofCol, roofCol, roofCol],
        attrs: [{ name: 'aHouse', size: 3, values: houseAttr }, { name: 'aHouse', size: 3, values: houseAttr }] });
    // the vault: glass on a cable net, a cable along one long edge of each pane
    // (gap: the second skin, that far out from the first, toward the axis; its panes are longer along the
    // arch, which is wider there, and narrower round the drum, which is smaller there)
    const VR = vaultOf(n).r, GAP = SH.skin_gap_m;
    const vaultFrame = (it, gap = 0) => {
      const c = Math.cos(it.a), s = Math.sin(it.a), rho = R - it.hm;
      const X = new THREE.Vector3(-s, c, 0), U = new THREE.Vector3(-c, -s, 0), Z = new THREE.Vector3(0, 0, 1);
      const Tp = U.clone().multiplyScalar(it.dh).addScaledVector(Z, it.dz), Y = U.clone().multiplyScalar(it.dz).addScaledVector(Z, -it.dh);
      return new THREE.Matrix4().makeBasis(X, Y, Tp).setPosition(new THREE.Vector3(c * rho, s * rho, it.zm).addScaledVector(Y, gap))
        .multiply(new THREE.Matrix4().makeScale(it.w * (rho - gap * it.dz) / rho, 1, (VR + gap) / VR));
    };
    const L0 = sp.T.vault.items[0].L;
    const glassGeo = new THREE.PlaneGeometry(1, L0).rotateX(-P / 2);
    const cableGeo = new THREE.CylinderGeometry(DV.cable_diameter_m / 2 / DV.cable_spacing_m, DV.cable_diameter_m / 2 / DV.cable_spacing_m, L0 + 0.05, 4, 1, true)
      .rotateX(P / 2).translate(-0.5, -0.12, 0);           // the main cable along the pane's long edge, just outside the glass (x is scaled by the bay width)
    // two skins with the water between them: meshes 0 and 1 are the first skin (cables, glass), 2 and 3 the second
    const cableMat = () => { const m = fadeFar(mat({ color: 0x17191c, roughness: 0.5, metalness: 0.3 })); m.userData.noMirror = true; return m; };
    const outerM = sp.T.vault.items.map(it => vaultFrame(it, GAP));
    // (the second skin's cables are the dark lines along its panes' long edges, in the pane's own
    // picture: as a tube each is 11 cm thick, 5 m further out and behind water, and 34,000 of them cost frames)
    part('vault', [cableGeo, glassGeo, glassGeo], [cableMat(), frameMat(), frameMat()],
      sp.T.vault.items.map(it => vaultFrame(it)),
      { label: 'vault panel', approach: up, radius: 2, center: new THREE.Vector3(), shadow: () => false,     // cast while walking (thin frames, too fine for the overview)
        places: [null, null, outerM] });
    parts.vault.meshes.forEach((im, i) => { im.renderOrder = i ? 11 : 13; });        // the frames after the solid scene, the cables last
    // Only the pane frames and cables cast shadows (while walking): a copy of the first skin's panes
    // drawn into the shadow map only, with a material that cuts the clear glass out. (A custom depth
    // material on the glass itself does not work: three.js copies the glass's own map and alpha test
    // onto it, so every pane cast a solid shadow and the whole town lay in shade, but for lines of light.)
    const frameCast = new THREE.InstancedMesh(glassGeo, new THREE.MeshBasicMaterial({ map: glassNetTex, alphaTest: 0.5, colorWrite: false, depthWrite: false }), parts.vault.place.length);
    frameCast.instanceMatrix = parts.vault.meshes[1].instanceMatrix; frameCast.count = 0;
    frameCast.castShadow = false; frameCast.receiveShadow = false; frameCast.frustumCulled = false;
    { const keep = { n: 0 };
      frameCast.onBeforeRender = (r, s, c, g) => { keep.n = g.drawRange.count; g.drawRange.count = 0; };   // never on screen
      frameCast.onAfterRender = (r, s, c, g) => { g.drawRange.count = keep.n; }; }
    spin.add(frameCast); built0.frameCast = frameCast;
    parts.vault.meshes[1].receiveShadow = false;     // clear glass shows no shadow of its own (saves shading every pane)
    // the glass floor viewpoint: framed glass in place of one hull panel, the layers shown round its edge
    const wGlass = mat({ map: floorNetTex, color: 0xffffff, transparent: true, roughness: 0.05, metalness: 0, side: THREE.DoubleSide, depthWrite: false });
    const pw = 2 * P * R / sp.panelsAround;
    const rimB = [[pw, 0.1, 0, -sp.plen / 2], [pw, 0.1, 0, sp.plen / 2], [0.1, sp.plen, -pw / 2, 0], [0.1, sp.plen, pw / 2, 0]]
      .map(([x, z, px, pz]) => new THREE.BoxGeometry(x, 0.33, z).translate(px, -R + 0.165, pz));
    // under the glass there is the shield's water too, with a second pane at the bottom of the tank (what
    // the water does to the view down through it is the water pass's, like everywhere)
    const cellGeo = (() => {                     // the walls of the water cell under the glass, floor to tank bottom
      const pos = [], uv = [], z0 = -sp.plen / 2, z1 = sp.plen / 2, t0 = -sp.dA / 2, t1 = sp.dA / 2;
      const pt = (r, th, z) => [r * Math.sin(th), -r * Math.cos(th), z];
      const face = (p0, p1, p2, p3) => { pos.push(...p0, ...p1, ...p2, ...p0, ...p2, ...p3); uv.push(0, 0, 1, 0, 1, 0.3, 0, 0, 1, 0.3, 0, 0.3); };
      face(pt(R, t0, z0), pt(R, t1, z0), pt(RO, t1, z0), pt(RO, t0, z0)); face(pt(R, t0, z1), pt(R, t1, z1), pt(RO, t1, z1), pt(RO, t0, z1));
      for (const t of [t0, t1]) face(pt(R, t, z0), pt(R, t, z1), pt(RO, t, z1), pt(RO, t, z0));
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.computeVertexNormals();
      return g;
    })();
    const cellMat = mat({ map: drumTexture('#9aa1aa', '#d9dce0', 1, 1), roughness: 0.7, metalness: 0.2, side: THREE.DoubleSide });
    part('window', [mergeGeos(rimB), panelGeo(R - 0.03, sp.dA), panelGeo(RO, sp.dA), cellGeo], [mat({ map: layersTex, roughness: 0.9 }), wGlass, wGlass, cellMat],
      sp.T.window.items.map(it => new THREE.Matrix4().makeRotationZ(it.a + P / 2).setPosition(0, 0, it.z)),
      { label: 'glass floor', approach: m4 => radialOut(m4), radius: 1, center: new THREE.Vector3(0, -R, 0),
        shadow: i => i === 0 });
    // solar panels: a flat collar hanging out from the rim at the end that faces the Sun, square to the axis, so
    // it faces the Sun (8 to 32 degrees off square) the whole year and turns with the drum. No mirrors. Its width
    // is sized for the town's electricity (station/drum*.json sized, sim/shield_power.py); its back is pale, with ribs
    {
      const szn = drumSized(n), BW = szn ? szn.power.collar_width_m : SH.solar_band_m, zS = d.len / 2 + 0.6, pos = [], uv = [], seg = 2, FL = 0;
      const pt = (r, th) => [r * Math.sin(th), -r * Math.cos(th), (r - RO) * Math.tan(FL)];
      const RB = RO + BW * Math.cos(FL);
      for (let i = 0; i < seg; i++) {
        const t0 = -sp.dA / 2 + sp.dA * i / seg, t1 = -sp.dA / 2 + sp.dA * (i + 1) / seg;
        pos.push(...pt(RO, t0), ...pt(RB, t0), ...pt(RB, t1), ...pt(RO, t0), ...pt(RB, t1), ...pt(RO, t1));
        uv.push(i / seg, 0, i / seg, 1, (i + 1) / seg, 1, i / seg, 0, (i + 1) / seg, 1, (i + 1) / seg, 0);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.computeVertexNormals();
      const tex = solarTex.clone(); tex.repeat.set(2, Math.round(BW / 4)); tex.needsUpdate = true;
      const backTex = radiatorTex.clone(); backTex.repeat.set(1, 4); backTex.needsUpdate = true;
      part('solar', [g, g], [mat({ map: tex, roughness: 0.22, metalness: 0.35, side: THREE.FrontSide }), mat({ map: backTex, roughness: 0.6, metalness: 0.1, side: THREE.BackSide })],
        [...Array(sp.panelsAround).keys()].map(k => new THREE.Matrix4().makeRotationZ((k + 0.5) * sp.dA + P / 2).setPosition(0, 0, zS)),
        { label: 'solar panel', approach: () => new THREE.Vector3(0, 0, 1), radius: 2, center: new THREE.Vector3(0, -RO, 0), shadow: () => false });
    }
    parts.window.meshes[1].customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: floorNetTex, alphaTest: 0.5 });
    // trees: three kinds (round broadleaf, conifer, columnar), sizes and greens varied
    const TR = sp.T.tree.items;
    const trunkGeo = withWhite(mergeGeos([new THREE.CylinderGeometry(0.13, 0.27, 3.8, 7).translate(0, 1.9, 0),
      ...[0, 2.1, 4.2].map(a => new THREE.CylinderGeometry(0.045, 0.1, 2.0, 5).translate(0, 1.0, 0).rotateZ(0.8).rotateY(a).translate(0, 3.1, 0))]));
    const crowns = { round: crownGeo('round'), conifer: crownGeo('conifer'), column: crownGeo('column') };
    const GREENS = { round: [0x3f6e2f, 0x4c7d34, 0x5a8a3a, 0x6b8f3d, 0x7a8f35], conifer: [0x2c4f2a, 0x35602a, 0x29452c], column: [0x4f7d34, 0x5d8a3a] };
    const treeM = (tr, k) => { const sc = tr.r / 2.5 * (0.85 + 0.3 * seeded(k + 7)());
      return scaled(at(tr.x, tr.z0w, tr.z, tr.base - 0.1).multiply(new THREE.Matrix4().makeRotationY(k * 2.4)), sc, sc, sc); };
    const tm = TR.map(treeM);
    part('tree', [trunkGeo, crowns.round, crowns.conifer, crowns.column],
      [photoDetail(foliageMat(0.95), { names: [['bark', 1]], uv: 'uv * vec2(1.0, 3.0)', normal: 1 }), leafMat('uv * vec2(36.0, 18.0)'), leafMat('uv * vec2(30.0, 30.0)'), leafMat('uv * vec2(30.0, 15.0)')],
      tm, { label: 'tree', shadow: i => i > 0, lod: true, split: true,
        low: [withWhite(new THREE.CylinderGeometry(0.13, 0.27, 3.8, 5).translate(0, 1.9, 0)), crownGeo('round', 0), crownGeo('conifer', 0), crownGeo('column', 0)],
        places: [null, ...['round', 'conifer', 'column'].map(s => TR.map((tr, k) => (tr.s || 'round') === s ? tm[k] : ZERO))],
        colors: [TR.map(() => new THREE.Color(0x5b4636)), ...[0, 1, 2].map(() => TR.map((t, k) => { const g = GREENS[t.s || 'round']; return vary(g[k % g.length], k, 0.5); }))] });
    // street furniture and garden greenery, put in place with the trees at the end
    const FU = sp.T.furniture.items, GR = sp.T.green.items;
    const fM = it => at(it.x, it.z0w, it.z, it.base).multiply(new THREE.Matrix4().makeRotationY(it.rot || 0));
    const benchGeo = mergeGeos([new THREE.BoxGeometry(1.8, 0.07, 0.45).translate(0, 0.45, 0), new THREE.BoxGeometry(1.8, 0.4, 0.05).translate(0, 0.72, -0.21),
      ...[-0.8, 0.8].flatMap(x => [new THREE.BoxGeometry(0.06, 0.45, 0.4).translate(x, 0.22, 0)])]);
    const lampGeo = mergeGeos([new THREE.CylinderGeometry(0.05, 0.08, 4.2, 6).translate(0, 2.1, 0), new THREE.BoxGeometry(0.55, 0.12, 0.28).translate(0.18, 4.2, 0)]);
    const binGeo = new THREE.CylinderGeometry(0.24, 0.22, 0.9, 10).translate(0, 0.45, 0);
    const lampMat = glow(mat({ color: 0x3d4248, roughness: 0.5, metalness: 0.5, emissive: 0xffe2a8, emissiveIntensity: 0 }));
    part('furniture', [benchGeo, lampGeo, binGeo], [glow(mat({ color: 0x8a6a4a, roughness: 0.8 })), lampMat, glow(mat({ color: 0x4a5a50, roughness: 0.6, metalness: 0.3 }))],
      FU.map(fM), { label: 'street furniture', shadow: () => true, lod: true, finish: true,
        places: [FU.map(it => it.kind === 'bench' ? fM(it) : ZERO), FU.map(it => it.kind === 'lamp' ? fM(it) : ZERO), FU.map(it => it.kind === 'bin' ? fM(it) : ZERO)] });
    const gM = (it, kind) => it.kind !== kind ? ZERO : kind === 'bush' ? scaled(fM(it), it.s, it.s, it.s)
      : scaled(fM(it), it.len, kind === 'hedge' ? 1.1 : kind === 'fence' ? 1.0 : 0.28, kind === 'fence' ? 0.05 : kind === 'hedge' ? 0.65 : 1.1);
    const hedgeGeo = withWhite(new THREE.BoxGeometry(1, 1, 1, 4, 2, 1).translate(0, 0.5, 0));
    part('green', [crownGeo('bush'), hedgeGeo, unitBox, unitBox], [leafMat('uv * vec2(16.0, 8.0)'), leafMat('phWall * 4.0'), glow(mat({ color: 0xffffff, roughness: 0.7 })), aoG(groundMat(true))],
      GR.map(fM), { label: 'garden greenery', shadow: i => i < 3, lod: true, finish: true, split: true, low: [crownGeo('bush', 0)],
        places: ['bush', 'hedge', 'fence', 'flower'].map(k => GR.map(it => gM(it, k))),
        colors: [GR.map((it, k) => vary(0x4f7d34, k + 3, 0.7)), GR.map((it, k) => vary(0x3f6a2c, k + 5, 0.3)),
          GR.map((it, k) => new THREE.Color([0xf4f2ec, 0xe8e2d4, 0x6d5a45][k % 3])),
          GR.map((it, k) => new THREE.Color([0xd0413a, 0xe6b422, 0x8a4fb8, 0xe07aa8, 0xf0f0f0][k % 5]))] });
    built0.lampMat = lampMat;
    // one person standing on the promenade next to where the ride-along camera stands
    const person = makeHuman('stand');
    const holder = new THREE.Group();
    const th0 = -P / 2 + 0.012;
    const xp = (th0 + 2 * P) % (2 * P) * R, gp = groundAt(0, xp, 44);
    holder.position.set(Math.cos(th0) * (DECK - gp - 1.07), Math.sin(th0) * (DECK - gp - 1.07), -d.len / 2 + 44);
    holder.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(-Math.cos(th0), -Math.sin(th0), 0));
    holder.add(person);
    spin.add(holder);
    const built = Object.assign(built0, { group, spin, drum: d, parts, order: sp.order, person: holder });
    built.fountains = fountainsFor(built);
    built.crowd = crowdBuild(built);
    built.lod = buildLod(built, n, spin, floorFrame, DECK);
    return built;
  }
  // write a part's instances in the given order of its places (so that a count reveals the first ones)
  function setPartOrder(pt, idxs, meshes = pt.meshes) {
    meshes.forEach((im, i) => {
      const cols = pt.colors && pt.colors[i], pl = (pt.places && pt.places[i]) || pt.place, at = pt.attrs && pt.attrs[i];
      const buf = at ? im.geometry.getAttribute(at.name) : null;
      idxs.forEach((src, k) => {
        im.setMatrixAt(k, pl[src]);
        if (cols) im.setColorAt(k, cols[src]);
        if (buf) buf.array.set(at.values[src], k * at.size);
      });
      im.instanceMatrix.needsUpdate = true;
      if (cols && im.instanceColor) im.instanceColor.needsUpdate = true;
      if (buf) buf.needsUpdate = true;
    });
  }

  // ---------- level of detail, per neighbourhood ----------
  // Near the camera every chunk (one neighbourhood of one section) is drawn in
  // full from the instanced parts. Farther away a chunk is a coloured ground
  // strip following the terrain (a top-down texture of its land use, trees as
  // dots) with merged blocks for the buildings and, at middle distance, merged
  // low-poly tree clumps; far away only ground and blocks, casting no shadows.
  // A chunk switches with a margin (hysteresis) so it does not flicker.
  const LOD_NEAR = [260, 330], LOD_MID = [1100, 1350];
  function buildLod(built, n, spin, floorFrame, DECK) {
    const R = built.drum.R, NB = CT.layout.neighbourhoods, chunks = [];
    const LANDC = { park: '#5b8a3a', lawn: '#679a41', allot: '#7a7340', housing: '#6c9446', centre: '#cac3b5', utility: '#9c9b96',
      path: '#d9d2c3', plaza: '#e3ddcf', service: '#85868a', water: '#2f5f7f', view: '#5b8a3a' };
    const root = new THREE.Group(); spin.add(root);
    const groundMatL = mat({ roughness: 0.95, metalness: 0 });
    const blockMat = inAir(mat({ vertexColors: true, roughness: 0.8, metalness: 0 }));
    const clumpMat = inAir(mat({ vertexColors: true, roughness: 0.9, metalness: 0, flatShading: true }));
    const envBlockMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    for (let sec = 0; sec < n; sec++) {
      const L = cityLayout(sec), S = L.S, z0w = -built.drum.len / 2 + sec * DR.section_length_m;
      // one texture per section: 1 px per metre, land use, houses as roofs, trees as dots
      const cv = document.createElement('canvas'); cv.width = Math.round(CITY_L); cv.height = CITY_W;
      const g = cv.getContext('2d'), img = g.createImageData(cv.width, cv.height), rgb = {};
      for (const t of CITY_TYPES) { const c = new THREE.Color(LANDC[t] || '#5b8a3a'); rgb[t] = [c.r * 255, c.g * 255, c.b * 255]; }
      for (let j = 0; j < cv.height; j++) for (let i = 0; i < cv.width; i++) {
        const c = rgb[CITY_TYPES[L.grid[L.cellAt(i + 0.5, j + 0.5)]]], k = ((cv.height - 1 - j) * cv.width + i) * 4;
        img.data[k] = c[0]; img.data[k + 1] = c[1]; img.data[k + 2] = c[2]; img.data[k + 3] = 255;
      }
      g.putImageData(img, 0, 0);
      g.fillStyle = '#3f6a2f';
      for (const tr of S.trees) { g.beginPath(); g.arc(tr.x, cv.height - tr.z, tr.r * 0.8, 0, 2 * P); g.fill(); }
      const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = maxAniso;
      const gm = inAir(groundMatL.clone()); gm.map = tex; stationMats.push(gm);
      const envGround = new THREE.MeshLambertMaterial({ map: tex });       // the same ground in the reflections' picture
      for (let nb = 0; nb < NB; nb++) {
        const xa = nb * CITY_NB, xb = (nb + 1) * CITY_NB, nx = Math.max(2, Math.round((xb - xa) / 6)), nz = 10;
        // ground strip following the terrain
        const pos = [], uv = [], idx = [];
        for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
          const x = xa + (xb - xa) * i / nx, z = CITY_W * j / nz, hgt = terrainAt(x, z, sec) + 0.02, a = x / R, r = DECK - hgt;
          pos.push(Math.cos(a) * r, Math.sin(a) * r, z0w + z); uv.push(x / CITY_L, 1 - z / CITY_W);
        }
        for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, dd = c + 1; idx.push(a, c, b, b, c, dd); }
        const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); gg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
        gg.setIndex(idx); gg.computeVertexNormals();
        const ground = new THREE.Mesh(gg, gm); ground.receiveShadow = true;
        // merged blocks for houses and halls, coloured walls and roofs
        const bp = [], bc = [], box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0).toNonIndexed(), bpos = box.attributes.position, bn = box.attributes.normal;
        const addBox = (m4, wall, roofc) => { const v = new THREE.Vector3(); for (let q = 0; q < bpos.count; q++) {
          v.fromBufferAttribute(bpos, q).applyMatrix4(m4); bp.push(v.x, v.y, v.z); const c = bn.getY(q) > 0.5 ? roofc : wall; bc.push(c.r, c.g, c.b); } };
        const atL = (x, z, y) => floorFrame(x / R, z0w + z, DECK).multiply(new THREE.Matrix4().makeTranslation(0, y, 0));
        for (const h of S.houses) if (h.x >= xa && h.x < xb) {
          const m4 = atL(h.x, h.z, groundAt(sec, h.x, h.z) - 0.4).multiply(new THREE.Matrix4().makeRotationY(h.rot)).multiply(new THREE.Matrix4().makeScale(h.w, h.h + 0.4 + h.pitch * 0.5, h.d));
          addBox(m4, new THREE.Color(h.wall), new THREE.Color(h.roofc));
        }
        for (const b of L.halls) { const xc = (b.x0 + b.x1) / 2; if (xc < xa || xc >= xb) continue;
          addBox(atL(xc, (b.z0 + b.z1) / 2, groundAt(sec, xc, (b.z0 + b.z1) / 2) - 0.5).multiply(new THREE.Matrix4().makeScale(b.x1 - b.x0, (b.kind === 'utility' ? DC.utility_height_m : DC.centre_height_m) + 0.5, b.z1 - b.z0)),
            new THREE.Color(b.kind === 'utility' ? 0xb9bcc0 : 0xf1e6d2), new THREE.Color(0xd0d2d4)); }
        const bg = new THREE.BufferGeometry(); bg.setAttribute('position', new THREE.Float32BufferAttribute(bp, 3)); bg.setAttribute('color', new THREE.Float32BufferAttribute(bc, 3)); bg.computeVertexNormals();
        const blocks = new THREE.Mesh(bg, blockMat); blocks.receiveShadow = true;
        // merged tree clumps: one low-poly crown per tree
        const cp = [], cc = [], oct = new THREE.OctahedronGeometry(1, 0), op = oct.attributes.position;
        for (const tr of S.trees) if (tr.x >= xa && tr.x < xb) {
          const sc = tr.r / 2.5, m4 = atL(tr.x, tr.z, groundAt(sec, tr.x, tr.z)).multiply(new THREE.Matrix4().makeTranslation(0, 5 * sc, 0))
            .multiply(new THREE.Matrix4().makeScale(2.4 * sc, (tr.s === 'column' ? 4 : tr.s === 'conifer' ? 3.6 : 2.8) * sc, 2.4 * sc));
          const col = new THREE.Color(tr.s === 'conifer' ? 0x2f552c : 0x4c7d34), v = new THREE.Vector3();
          for (let q = 0; q < op.count; q++) { v.fromBufferAttribute(op, q).applyMatrix4(m4); cp.push(v.x, v.y, v.z); cc.push(col.r, col.g, col.b); }
        }
        const cg = new THREE.BufferGeometry(); cg.setAttribute('position', new THREE.Float32BufferAttribute(cp, 3)); cg.setAttribute('color', new THREE.Float32BufferAttribute(cc, 3)); cg.computeVertexNormals();
        const clumps = new THREE.Mesh(cg, clumpMat); clumps.receiveShadow = true;
        const grp = new THREE.Group(); grp.add(ground, blocks, clumps); root.add(grp);
        // the reflections' picture of the town round about (see "reflections"): the same simple shapes, on their own layer
        for (const [geo, m] of [[gg, envGround], [bg, envBlockMat], [cg, envBlockMat]]) { const e = new THREE.Mesh(geo, m); e.layers.set(ENV_LAYER); root.add(e); }
        const ca = (xa + xb) / 2 / R;
        chunks.push({ id: sec * NB + nb, sec, nb, grp, ground, blocks, clumps, state: 2,
          center: new THREE.Vector3(Math.cos(ca) * R, Math.sin(ca) * R, z0w + CITY_W / 2) });
      }
    }
    // shadow stand-ins for the far shadow map: every block and tree crown of the whole town in one
    // mesh, drawn only into that map (never on screen: a zero draw range for the picture itself)
    {
      const geos = chunks.flatMap(c => [c.blocks.geometry, c.clumps.geometry]), n3 = geos.reduce((s, g) => s + g.attributes.position.count, 0);
      const pos = new Float32Array(n3 * 3); let o = 0;
      for (const g of geos) { pos.set(g.attributes.position.array, o); o += g.attributes.position.array.length; }
      const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const stand = new THREE.Mesh(sg, new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
      stand.castShadow = true; stand.receiveShadow = false; stand.frustumCulled = false; stand.userData.farCast = true;
      const keep = { n: 0 };
      stand.onBeforeRender = (r, s, c, g) => { keep.n = g.drawRange.count; g.drawRange.count = 0; };
      stand.onAfterRender = (r, s, c, g) => { g.drawRange.count = keep.n; };
      root.add(stand);
    }
    const lod = { chunks, root, near: new Set(), on: true, frame: 0 };
    lodApply(built, lod, true);
    return lod;
  }
  const _lodCam = new THREE.Vector3();
  // decide each chunk's level from the camera, then show proxies and rewrite the near instances if that set changed
  function lodUpdate(built, force = false) {
    const lod = built.lod;
    if (!lod || !lod.on) return;
    if (!force && ++lod.frame % 10) return;
    _lodCam.copy(camera.position).applyAxisAngle(zAxis, -spinAngle);     // the camera in the drum's own (turning) frame
    let changed = force;
    for (const c of lod.chunks) {
      const dd = c.center.distanceTo(_lodCam) - CITY_NB / 2;
      let s = c.state;
      if (s === 0 && dd > LOD_NEAR[1]) s = dd > LOD_MID[1] ? 2 : 1;
      else if (s > 0 && dd < LOD_NEAR[0]) s = 0;
      else if (s === 1 && dd > LOD_MID[1]) s = 2;
      else if (s === 2 && dd < LOD_MID[0]) s = 1;
      if (s !== c.state) { if ((s === 0) !== (c.state === 0)) changed = true; c.state = s; }
    }
    // the shadow casters follow the walker: split again after every 12 m, and when walking starts or stops
    const resplit = !changed && (walk.on !== !!lod.split || (walk.on && Math.hypot(wrapDx(walk.x - lod.split.x), (walk.sec - lod.split.sec) * CITY_W + walk.z - lod.split.z) > 12));
    lodApply(built, lod, changed || resplit, resplit);
  }
  // While walking the shadow map covers 45 m round the walker, but an instanced
  // mesh is drawn whole into it: every tree and bush of the near neighbourhoods,
  // about a third of the frame. So trees and garden greenery are split in two
  // sets: those within SHADOW_NEAR of the walker (the Sun is low: a 10 m tree
  // throws a 40 m shadow) cast shadows, the rest are only drawn.
  const SHADOW_NEAR = 100;
  const wrapDx = dx => { dx = ((dx % CITY_L) + CITY_L) % CITY_L; return dx > CITY_L / 2 ? dx - CITY_L : dx; };
  function lodApply(built, lod, rewrite, splitOnly = false) {
    for (const c of lod.chunks) {
      c.grp.visible = c.state > 0;
      c.clumps.visible = c.state === 1;
      c.blocks.castShadow = false;               // far and middle distance: no shadows (the near chunks cast)
    }
    if (!rewrite) return;
    const near = new Set(lod.chunks.filter(c => c.state === 0).map(c => c.id)), NB = CT.layout.neighbourhoods;
    lod.split = walk.on ? { x: walk.x, z: walk.z, sec: walk.sec } : null;
    for (const pt of Object.values(built.parts)) if (pt.lod && (pt.twins || !splitOnly)) {
      let idxs = [];
      pt.items.forEach((it, k) => { if (near.has(it.sec * NB + (it.nb ?? 0))) idxs.push(k); });
      if (pt.twins) {
        const cast = [];
        if (lod.split) {
          const rest = [];
          for (const k of idxs) { const it = pt.items[k];
            (Math.hypot(wrapDx(it.x - walk.x), (it.sec - walk.sec) * CITY_W + it.z - walk.z) < SHADOW_NEAR ? cast : rest).push(k); }
          idxs = rest;
        }
        setPartOrder(pt, cast, pt.twins);
        pt.twins.forEach(t => { t.count = cast.length; });
        pt.meshes.forEach((im, i) => { im.castShadow = lod.split ? false : pt.cast0[i]; if (pt.low && pt.low[i]) im.geometry = lod.split ? pt.low[i] : pt.full[i]; });
      }
      setPartOrder(pt, idxs);
      pt.meshes.forEach(im => { im.count = idxs.length; });
    }
  }
  function lodEnable(built, on) {               // off during construction (every instance, in placement order)
    if (!built.lod) return;
    built.lod.on = on;
    built.lod.root.visible = on;
    if (!on) for (const pt of Object.values(built.parts)) if (pt.twins) {       // one set again, all casting
      pt.twins.forEach(t => { t.count = 0; }); pt.meshes.forEach((im, i) => { im.castShadow = pt.cast0[i]; im.geometry = pt.full[i]; }); built.lod.split = null; }
    if (on) { built.lod.chunks.forEach(c => { c.state = 2; }); lodUpdate(built, true); }
  }

  // ---------- design 6: a torus with a valley town (station/drum6.json, station/city6.json) ----------
  // The living space is one round tube, 100 m across, bent into a ring 500 m across its centre line
  // (600 m outside): one open space all the way round, no bulkheads (the author, 2026-12-12). Across the
  // tube, as an angle round its centre (0 at the valley floor, + toward the Sun's end, +z): glass from
  // 30 to 180 degrees (the sunward side and the crown, two skins with 4.7 m of clear water between),
  // the valley town on the floor (-30 to 30), terraced housing up the anti-sunward wall (-115 to -30)
  // and stacked farm decks under the crown. Town coordinates (city6.json): x round the ring along the
  // valley's middle line (r = 300 m), z across the tube, h above the floor's lowest line; a point is
  // at radius 300 - h from the axis, at the angle x / 300, at z along the axis. "Up" is toward the axis.
  const T6 = DRUM6, C6 = CITY6, G6 = C6.geometry;
  const T6R = T6.radius_m, T6RC = T6.tube_centre_radius_m, T6A = T6.tube_radius_m, T6L = G6.ring_length_m;
  const T6W = T6.spin_rpm * 2 * P / 60, T6OUT = T6A + T6.shield.skin_gap_m;   // the shield's outside, 54.7 m from the tube's centre
  const T6DEG = P / 180, T6GLASS0 = T6.zones_deg.glass[0] * T6DEG;           // the glass starts 30 degrees up the sunward side
  const t6Floor = z => T6A - Math.sqrt(Math.max(0, T6A * T6A - z * z));       // the tube wall's height at z: the valley floor
  const t6NightU = { value: 0 };                                               // lit windows when the Sun is gone (eclipse season)
  const _t6x = new THREE.Vector3(), _t6y = new THREE.Vector3(), _t6z = new THREE.Vector3(0, 0, 1);
  function t6Frame(x, z, h) {                    // the frame of a town point: x along the ring, y up (to the axis), z across
    const a = x / T6R, c = Math.cos(a), s = Math.sin(a), r = T6R - h;
    return new THREE.Matrix4().makeBasis(_t6x.set(-s, c, 0), _t6y.set(-c, -s, 0), _t6z).setPosition(c * r, s * r, z);
  }
  const t6Box = (x, z, y0, w, hgt, dd) => t6Frame(x, z, y0).multiply(new THREE.Matrix4().makeScale(w, hgt, dd));
  // A piece of the tube's wall: angles th0..th1 round the tube's centre, at distance r from it, from
  // the ring angle ph0 to ph1. The ring angle is the outer loop, so drawing the first part of the index
  // list builds it up round the ring (construction). uv in metres: along the ring (at the floor's
  // radius) and across the tube.
  function t6Shell(r, th0, th1, nTh, inward, ph0 = 0, ph1 = 2 * P, nPhi = 360, tint = null) {
    const pos = [], nrm = [], uv = [], col = [], idx = [];
    for (let i = 0; i <= nPhi; i++) {
      const ph = ph0 + (ph1 - ph0) * i / nPhi, c = Math.cos(ph), s = Math.sin(ph);
      for (let j = 0; j <= nTh; j++) {
        const th = th0 + (th1 - th0) * j / nTh, rho = T6RC + r * Math.cos(th), sg = inward ? -1 : 1;
        pos.push(rho * c, rho * s, r * Math.sin(th));
        nrm.push(sg * Math.cos(th) * c, sg * Math.cos(th) * s, sg * Math.sin(th));
        uv.push(ph * T6R, r * th);
        if (tint) { const t = tint(ph * T6R, r * Math.sin(th)); col.push(t.r, t.g, t.b); }
      }
    }
    for (let i = 0; i < nPhi; i++) for (let j = 0; j < nTh; j++) {
      const a = i * (nTh + 1) + j, b = a + nTh + 1;
      if (inward) idx.push(a, a + 1, b, b, a + 1, b + 1); else idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
    return t6Geo(pos, nrm, uv, idx, col);
  }
  function t6Geo(pos, nrm, uv, idx, col) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    if (col && col.length) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeBoundingSphere();
    return g;
  }
  // a flat ring square to the axis (normal +z if up), and a cylinder round the axis (normal toward it if
  // inward); uv in metres round the ring and across
  function t6Annulus(r0, r1, z, up, nPhi = 360) {
    const pos = [], nrm = [], uv = [], idx = [];
    for (let i = 0; i <= nPhi; i++) { const ph = 2 * P * i / nPhi, c = Math.cos(ph), s = Math.sin(ph);
      for (const r of [r0, r1]) { pos.push(r * c, r * s, z); nrm.push(0, 0, up ? 1 : -1); uv.push(ph * r1, r - r0); } }
    for (let i = 0; i < nPhi; i++) { const a = 2 * i, b = a + 2; if (up) idx.push(a, a + 1, b, b, a + 1, b + 1); else idx.push(a, b, a + 1, b, b + 1, a + 1); }
    return t6Geo(pos, nrm, uv, idx);
  }
  function t6Band(rho, z0, z1, inward, nPhi = 360) {
    const pos = [], nrm = [], uv = [], idx = [];
    for (let i = 0; i <= nPhi; i++) { const ph = 2 * P * i / nPhi, c = Math.cos(ph), s = Math.sin(ph), sg = inward ? -1 : 1;
      for (const z of [z0, z1]) { pos.push(rho * c, rho * s, z); nrm.push(sg * c, sg * s, 0); uv.push(ph * rho, z - z0); } }
    for (let i = 0; i < nPhi; i++) { const a = 2 * i, b = a + 2; if (inward) idx.push(a, a + 1, b, b, a + 1, b + 1); else idx.push(a, b, a + 1, b, b + 1, a + 1); }
    return t6Geo(pos, nrm, uv, idx);
  }
  // Building walls with windows, worked out on the wall itself: one storey every 3.2 m above the
  // building's own floor (aWin.x: how much of the box is plinth below it), a window every aWin.y
  // metres along the wall, shopfronts on the ground storey (aWin.z), no windows above aWin.w (the roof
  // line; -1: a blank retaining wall). The wall is a photo (aPick: render, brick, boards, concrete),
  // tinted per building; the glass is smooth, so it mirrors the street; some windows lit at night.
  function t6WallMat() {
    const m = mat({ color: 0xffffff, roughness: 0.85, metalness: 0 });
    m.userData.windows = true;
    m.onBeforeCompile = sh => {
      sh.uniforms.uNightWin = t6NightU;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 aWin;\nattribute float aPick;\nvarying vec4 vWin;\nvarying vec3 vWall;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
  vWin = aWin;
  { vec3 sc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz)), Lw = position * sc;
    vWall = vec3(abs(normal.x) > abs(normal.z) ? Lw.z : Lw.x, Lw.y, abs(normal.y)); }`);
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec4 vWin;\nvarying vec3 vWall;\nuniform float uNightWin;')
        .replace('#include <color_fragment>', `#include <color_fragment>
  float wy = vWall.y - vWin.x, st = floor(wy / 3.2), fy = fract(wy / 3.2), fx = fract(vWall.x / vWin.y + 0.5);
  float shop = vWin.z * (1.0 - step(0.5, st)), col = floor(vWall.x / vWin.y + 0.5);
  float wx0 = mix(0.22, 0.04, shop), wy0 = mix(0.3, 0.05, shop), wy1 = mix(0.84, 0.72, shop);
  float win = step(0.0, wy) * (1.0 - step(0.5, vWall.z)) * step(wx0, fx) * step(fx, 1.0 - wx0) * step(wy0, fy) * step(fy, wy1) * step(wy, vWin.w);
  float hA = fract(sin(dot(vec2(col, st), vec2(12.9898, 78.233))) * 43758.5453), hB = fract(sin(dot(vec2(col, st + 7.0), vec2(39.346, 11.135))) * 24634.6345);
  float hBld = fract(sin(vWin.y * 91.7 + vWin.w * 13.1) * 4375.85);        // one per building kind and height: frame colour
  float lit = step(0.55, hA);
  // where in the opening: u across, v up (0..1)
  float u = (fx - wx0) / (1.0 - 2.0 * wx0), v = (fy - wy0) / (wy1 - wy0);
  float bw = mix(0.07, 0.025, shop), fr = 1.0 - step(bw, u) * step(u, 1.0 - bw) * step(bw * 1.6, v) * step(v, 1.0 - bw * 1.6);
  fr = max(fr, (1.0 - shop) * (step(abs(u - 0.5), 0.022) + step(abs(v - 0.66), 0.025)));          // a mullion and a transom
  fr = max(fr, shop * step(abs(fract(u * 2.0) - 0.5), 0.012));                                       // shop glazing in two panes
  float pane = win * (1.0 - fr);
  vec3 frameC = mix(vec3(0.86, 0.85, 0.81), vec3(0.22, 0.24, 0.26), step(0.55, hBld));
  // behind the glass: a dark room, or curtains drawn to the sides, or a blind half down; a shop's displays
  vec3 room = vec3(0.045, 0.06, 0.075);
  vec3 cloth = vec3(0.62, 0.52, 0.40) * (0.7 + 0.5 * hB);
  if (hB < 0.33) cloth = vec3(0.70, 0.70, 0.66);
  float curtain = (1.0 - shop) * step(0.45, hB) * (step(u, 0.2) + step(0.8, u));
  float blind = (1.0 - shop) * step(hB, 0.18) * step(1.0 - 0.45 * hA, v);
  room = mix(room, cloth * 0.55, clamp(curtain + blind, 0.0, 1.0));
  vec3 shopIn = mix(vec3(0.30, 0.24, 0.18), vec3(0.05, 0.045, 0.04), smoothstep(0.12, 0.7, v));       // displays low, the shop dark behind
  shopIn *= 0.75 + 0.5 * step(0.5, fract(v * 5.5)) * step(v, 0.6);                                   // shelves
  shopIn = mix(shopIn, vec3(0.75, 0.30, 0.25) * hA + vec3(0.2, 0.35, 0.45) * hB, 0.25 * step(v, 0.3)); // goods on show
  room = mix(room, shopIn, shop);
  // the shop's sign over its window, in its own colour, with lighter lettering
  float sign = shop * step(0.0, wy) * step(0.77, fy) * step(fy, 0.93) * step(0.06, fx) * step(fx, 0.94);
  vec3 signC = mix(mix(vec3(0.55, 0.12, 0.10), vec3(0.10, 0.28, 0.42), step(0.33, hA)), vec3(0.12, 0.36, 0.20), step(0.7, hA));
  float letters = step(0.5, fract(vWall.x * 2.7)) * step(abs(fy - 0.85), 0.035) * step(0.25, fx) * step(fx, 0.75);
  signC = mix(signC, vec3(0.92, 0.88, 0.78), letters);
  float sill = (1.0 - shop) * step(0.0, wy) * step(wy0 - 0.035, fy) * step(fy, wy0) * step(wx0 - 0.03, fx) * step(fx, 1.0 - wx0 + 0.03) * step(wy, vWin.w);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.80, 0.79, 0.75), sill);
  diffuseColor.rgb = mix(diffuseColor.rgb, frameC, win * fr);
  diffuseColor.rgb = mix(diffuseColor.rgb, room, pane);
  diffuseColor.rgb = mix(diffuseColor.rgb, signC, sign);`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n  roughnessFactor = mix(roughnessFactor, mix(0.05, 0.22, shop), pane * (1.0 - 0.6 * curtain));\n  roughnessFactor = mix(roughnessFactor, 0.5, win * fr);')
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n  metalnessFactor = mix(metalnessFactor, 0.25 * (1.0 - shop), pane);')   // glass mirrors the sky more than a wall does
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n  totalEmissiveRadiance += pane * (lit * uNightWin * mix(vec3(1.0, 0.76, 0.48), cloth * 1.3, curtain) + 0.09 * shop * vec3(1.0, 0.82, 0.6)) + sign * signC * (0.15 + 0.6 * uNightWin);');   // shops lit inside by day too; signs lit at night
    };
    m.customProgramCacheKey = () => 't6wall';
    return photoDetail(glow(m), { names: [['plaster', 1 / 2.5], ['brick', 1 / 1.0], ['boards', 1 / 2.0], ['concrete', 1 / 3.0]], pick: 'aPick', normal: 0.6 });
  }
  // glass houses: greenhouses, the market halls' roofs, terrace greenhouses: clear glass on a white frame every 3 m
  function t6GlassMat() {
    const m = mat({ color: 0xe4f0ea, roughness: 0.05, metalness: 0, transparent: true, opacity: 0.32, depthWrite: false, side: THREE.DoubleSide });
    m.userData.mirrorGlass = true;
    m.onBeforeCompile = sh => {
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vGl;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
  { vec3 sc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz)); vGl = position * sc; }
#else
  vGl = position;
#endif`);
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vGl;')
        .replace('#include <color_fragment>', `#include <color_fragment>
  vec3 gq = abs(fract(vGl / 3.0 + 0.5) - 0.5) * 3.0;
  float frame = 1.0 - step(0.07, min(min(gq.x, gq.z), gq.y + 9.0 * step(0.5, abs(vNormal.y))));
  diffuseColor = mix(diffuseColor, vec4(0.93, 0.94, 0.94, 1.0), frame);`);
    };
    m.customProgramCacheKey = () => 't6glass';
    return glow(m);
  }
  // the town's ground: lawn, or paving (photo detail on uv metres), tinted per district by vertex colour
  function t6GroundMat(green) {
    const m = glow(mat({ color: 0xffffff, vertexColors: true, roughness: green ? 0.95 : 0.85, metalness: 0 }));
    return photoDetail(m, { names: [[green ? 'grass' : 'slabs', green ? 1 / 2.0 : 1 / 1.3]], uv: 'uv', normal: 0.45 });
  }

  function buildTorus() {
    const group = new THREE.Group(), spin = new THREE.Group();
    group.add(spin);
    const rnd = seeded(6006), C = hex => new THREE.Color(hex);
    const vary = (hex, k, amt) => { const r = seeded(k * 7919 + 61); return C(hex).offsetHSL((r() - 0.5) * amt * 0.08, (r() - 0.5) * amt * 0.2, (r() - 0.5) * amt * 0.14); };
    const built = { group, spin, torus: true, reveal: [] };   // reveal: what construction shows bit by bit
    const add = (o, phase, kind) => { spin.add(o); if (phase) built.reveal.push({ o, phase, kind }); return o; };
    const mesh = (g, m, cast = true) => { const o = new THREE.Mesh(g, m); o.castShadow = cast; o.receiveShadow = true; return o; };
    // instanced boxes and kits, in order round the ring (so construction can reveal the first ones)
    function inst(geo, material, items, opts = {}) {
      items.sort((a, b) => a.x - b.x);
      const im = new THREE.InstancedMesh(geo, material, Math.max(1, items.length));
      im.count = items.length;
      items.forEach((it, i) => { im.setMatrixAt(i, it.m4); if (it.col) im.setColorAt(i, it.col); });
      for (const [name, size] of opts.attrs || []) {
        const arr = new Float32Array(Math.max(1, items.length) * size);
        items.forEach((it, i) => arr.set(it[name], i * size));
        geo.setAttribute(name, new THREE.InstancedBufferAttribute(arr, size));
      }
      im.castShadow = opts.cast !== false; im.receiveShadow = true;
      im.computeBoundingSphere();
      im.userData.xs = items.map(it => it.x);
      return add(im, opts.phase || 'town', 'inst');
    }
    const unitBox = () => new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);

    // ---- the hull: inside face behind the terraces and the farms, the carbon outside, the polyethylene, the ends
    const glass0 = T6GLASS0, ZV = T6.zones_deg.valley.map(v => v * T6DEG);
    const hullIn = glow(mat({ color: 0xc4c8cc, roughness: 0.86, metalness: 0.05 }));
    photoDetail(hullIn, { names: [['concrete', 1 / 4.0]], uv: 'uv', normal: 0.4 });
    add(mesh(t6Shell(T6A, -P, ZV[0], 70, true, 0, 2 * P, 360), hullIn), 'hull', 'range');
    const carbon = mat({ color: 0x2f3237, roughness: 0.55, metalness: 0.25 });
    built.carbon = add(mesh(t6Shell(T6A + 0.05, -P, glass0, 90, false), carbon), 'hull', 'range');
    // polyethylene blanket outside the hull (white thermal cover), to the shield's outer surface; at the
    // glass's edge it stops where the water does (the water layer ends on the cylinder r = 293.3 m)
    const blanketTex = mmodTex.clone(); blanketTex.repeat.set(1 / 12, 1 / 12); blanketTex.needsUpdate = true;
    const peOut = mat({ map: blanketTex, roughness: 0.92, metalness: 0 });
    const thOut = Math.acos((T6A * Math.cos(glass0)) / T6OUT);                 // where the outer surface meets that cylinder
    built.pe = add(mesh(t6Shell(T6OUT, -P, thOut, 100, false), peOut), 'pe', 'range');
    const endMat = mat({ color: 0x5a5f66, roughness: 0.7, metalness: 0.15, side: THREE.DoubleSide });   // the glass's sill and the crown's edge
    add(mesh(t6Band(T6RC + T6A * Math.cos(glass0), T6A * Math.sin(glass0), T6OUT * Math.sin(thOut), false), endMat), 'hull', 'range');
    add(mesh(t6Annulus(T6RC - T6OUT, T6RC - T6A, 0, true), endMat), 'hull', 'range');
    // the glass while it is built (afterwards the water pass draws the skins, their cables and joints)
    built.glassBuild = add(mesh(t6Shell(T6A, glass0, P, 40, true), mat({ color: 0xbfd6e6, roughness: 0.05, transparent: true, opacity: 0.18, depthWrite: false, side: THREE.DoubleSide }), false), 'glass', 'range');
    built.glassBuild.visible = false; built.carbon.visible = false;   // both only while it is built (the polyethylene covers the carbon)
    // the solar collar at the sunward end (square to the axis), and the radiator fins in its shade
    const sTex = solarTex.clone(); sTex.repeat.set(1 / 8, 1 / 13); sTex.needsUpdate = true;
    const rTex = radiatorTex.clone(); rTex.repeat.set(1 / 4, 1 / 6); rTex.needsUpdate = true;
    const cw = T6.solar_collar.width_m, r0 = T6R + T6.shield.skin_gap_m + 1;
    add(mesh(t6Annulus(r0, r0 + cw, 3, true), mat({ map: sTex, roughness: 0.22, metalness: 0.35 })), 'collar', 'range');
    add(mesh(t6Annulus(r0, r0 + cw, 2.6, false), mat({ color: 0xc9cdd2, roughness: 0.6, metalness: 0.3 })), 'collar', 'range');
    add(mesh(t6Annulus(r0, r0 + cw, -3, false), mat({ map: rTex, roughness: 0.45, metalness: 0 })), 'collar', 'range');
    add(mesh(t6Annulus(r0, r0 + cw, -2.6, true), mat({ map: rTex, roughness: 0.45, metalness: 0 })), 'collar', 'range');
    // the four catch berths under the valley
    { const B = T6.rim_berths, items = [];
      for (let k = 0; k < B.count; k++) { const x = (k + 0.25) * T6L / B.count, dh = B.cradle_radius_m - T6R;
        items.push({ x, m4: t6Box(x, 0, -dh - 2, 60, dh - T6.shield.skin_gap_m + 2, 12) }); }
      inst(unitBox(), mat({ color: 0x3d4248, roughness: 0.5, metalness: 0.6 }), items, { phase: 'hull' }); }

    // ---- the valley floor: lawn or paving by district, a promenade all round, woodland paths
    const KIND_GROUND = { park: 0x62a83e, forest: 0x3a5a2a, rows: 0x6a9547, courts: 0x739c4c, campus: 0x6f9a4b, food: 0x8d8a4c,
      street: 0xd3cbbb, mall: 0xcfc8ba, towers: 0xc9c3b6 };
    const PAVED = new Set(['street', 'mall', 'towers']);
    const dOf = x => C6.districts.find(d => x >= d.x0 && x < d.x1) || C6.districts[C6.districts.length - 1];
    for (const paved of [false, true]) {
      const geos = C6.districts.filter(d => PAVED.has(d.kind) === paved).map(d => t6Shell(T6A, ZV[0], ZV[1], 16, true, d.x0 / T6R, d.x1 / T6R,
        Math.max(2, Math.round((d.x1 - d.x0) / 4)), (x, z) => C(KIND_GROUND[d.kind]).multiplyScalar(0.92 + 0.16 * hash01(Math.round(x * 3), Math.round(z * 3)))));
      add(mesh(mergeIndexed(geos), t6GroundMat(!paved), false), 'hull', 'range');
    }
    function strip(x0, x1, zf, w, lift, n) {      // a path following the floor: centre zf(x), width w
      const pos = [], nrm = [], uv = [], idx = [];
      for (let i = 0; i <= n; i++) { const x = x0 + (x1 - x0) * i / n, zc = zf(x);
        for (const s of [-0.5, 0.5]) { const z = zc + s * w, h = t6Floor(z) + lift, a = x / T6R, r = T6R - h, th = Math.asin(z / T6A);
          pos.push(Math.cos(a) * r, Math.sin(a) * r, z); nrm.push(-Math.cos(th) * Math.cos(a), -Math.cos(th) * Math.sin(a), -Math.sin(th)); uv.push(x, s * w); } }
      for (let i = 0; i < n; i++) { const a = 2 * i, b = a + 2; idx.push(a, a + 1, b, b, a + 1, b + 1); }
      return t6Geo(pos, nrm, uv, idx);
    }
    const pathMat = photoDetail(glow(mat({ color: 0xd8d0c0, roughness: 0.85 })), { names: [['slabs', 1 / 1.3]], uv: 'uv', normal: 0.4 });
    const dirtMat = photoDetail(glow(mat({ color: 0x8a7a62, roughness: 0.95 })), { names: [['soil', 1 / 2.0]], uv: 'uv', normal: 0.4 });
    for (const pth of C6.paths) {
      if (pth.kind === 'promenade') add(mesh(strip(0, T6L, () => pth.z, pth.w, 0.03, 900), pathMat, false), 'town', 'range');
      else add(mesh(strip(pth.x0, pth.x1, x => 2 + pth.wiggle * Math.sin(x / 13) + 0.5 * pth.wiggle * Math.sin(x / 5.3), 1.6, 0.03, 120), dirtMat, false), 'town', 'range');
    }
    // ponds and fish ponds: still water, level, in a hollow
    // (the floor rises across a pond's planned area, 1.4 to 3.4 m at the glass side, and still water is
    // level: each pond is dug into the slope, its water 0.45 m above the floor on its lower side behind a
    // stone kerb, meeting the rising bank where the floor reaches that height; the rest is a grass bank)
    { const geom = w => { const sg = Math.sign(w.z) || 1, zl = Math.max(Math.abs(w.z) - w.dd / 2, 0), lvl = t6Floor(zl) + 0.45;
        const zh = Math.min(Math.abs(w.z) + w.dd / 2, Math.sqrt(Math.max(0, T6A * T6A - (T6A - lvl) ** 2)));
        return { sg, zl, zh, lvl, zc: sg * (zl + zh) / 2, dz: zh - zl }; };
      const rims = [], items = C6.water.map(w => { const g = geom(w), lo = t6Floor(g.zl) - 0.4;
        for (const [dx, zz, ww, dd] of [[0, g.sg * (g.zl - 0.2), w.w + 0.8, 0.4], [-w.w / 2 - 0.2, g.zc, 0.4, g.dz], [w.w / 2 + 0.2, g.zc, 0.4, g.dz]])
          rims.push({ x: w.x + dx, m4: t6Box(w.x + dx, zz, lo, ww, g.lvl + 0.12 - lo, dd), col: C(0xbdb6a8) });
        return { x: w.x, m4: t6Box(w.x, g.zc + g.sg * 0.3, lo, w.w, g.lvl - lo, g.dz + 0.6), col: C(w.kind === 'pond' ? 0x2c5266 : 0x3a5a52) }; });
      inst(unitBox(), pondMat(), items, { cast: false });
      inst(unitBox(), glow(mat({ color: 0xffffff, roughness: 0.9 })), rims);
      built.pondAt = w => { const g = geom(w); return [g.zc, g.lvl]; }; }

    // ---- buildings of the valley
    const walls = [], flat = [], gable = [], shed = [], glassB = [], glassRoof = [], tanks = [], pads = [], tables = [], crops = [], awnings = [];
    const T6PZ = (C6.paths.find(q => q.kind === 'promenade') || { z: 6 }).z;
    const PAL = { 'row house': [0xe9e2d4, 0xd9c7a7, 0xc98f6b, 0xe6d9c3, 0xb5654a, 0xf0ece4, 0xa9b8a0], 'shop and flats': [0xefe6d6, 0xd8cfc0, 0xc9b49a, 0xe3d2b8, 0xb8a28a],
      'courtyard block': [0xcfc4b6, 0xb9a48e, 0xd7d0c6, 0xa8826b, 0xc2b8a8], tower: [0xe8ecef, 0xd4dadf, 0xc9cfd4, 0xdcd6cc], school: [0xe2d6c2], clinic: [0xf2f0ea],
      library: [0xc7b9a5], cafe: [0xe8dccb], 'grown-meat plant': [0xeef0f2], 'market hall': [0xd9cdb8] };
    const PICK = { 'row house': k => [0, 1, 2][k % 3], 'shop and flats': () => 0, 'courtyard block': k => [1, 0][k % 2], tower: k => [3, 0][k % 2], school: () => 1,
      clinic: () => 0, library: () => 1, cafe: () => 2, 'grown-meat plant': () => 3, 'market hall': () => 1 };
    const ROOFC = [0x9c4a32, 0x7a3b2b, 0x5d5f63, 0x8a8f94, 0xa65a3a];
    C6.buildings.forEach((b, k) => {
      const zNear = Math.max(Math.abs(b.z) - b.dd / 2, 0) * Math.sign(b.z), y0 = t6Floor(zNear) - 0.3, plinth = b.base - y0;
      if (b.storeys > 0 && b.kind !== 'greenhouse') {
        const spacing = b.kind === 'tower' ? 2.4 : b.kind === 'grown-meat plant' ? 6.5 : b.kind === 'market hall' ? 4.0 : b.kind === 'row house' ? 2.8 : 3.0;
        const shop = ['shop and flats', 'cafe', 'market hall'].includes(b.kind) ? 1 : 0, pal = PAL[b.kind] || [0xdddddd];
        walls.push({ x: b.x, m4: t6Box(b.x, b.z, y0, b.w, plinth + b.h, b.dd), col: vary(pal[k % pal.length], k, 0.5), aWin: [plinth, spacing, shop, b.h], aPick: [(PICK[b.kind] || (() => 0))(k)] });
        if (b.roof === 'gable') gable.push({ x: b.x, m4: t6Frame(b.x, b.z, b.base + b.h).multiply(new THREE.Matrix4().makeScale(b.w + 0.4, Math.min(3.2, 0.32 * b.dd), b.dd + 0.5)), col: vary(ROOFC[k % ROOFC.length], k, 0.4) });
        else if (b.roof === 'shed') shed.push({ x: b.x, m4: t6Frame(b.x, b.z, b.base + b.h).multiply(new THREE.Matrix4().makeRotationY(b.z > 0 ? 0 : P)).multiply(new THREE.Matrix4().makeScale(b.w + 0.3, 1.4, b.dd + 0.4)), col: vary(ROOFC[(k + 2) % ROOFC.length], k, 0.4) });
        else if (b.roof === 'glass') glassRoof.push({ x: b.x, m4: t6Frame(b.x, b.z, b.base + b.h).multiply(new THREE.Matrix4().makeScale(b.w, Math.min(5, 0.3 * b.dd), b.dd)) });
        else flat.push({ x: b.x, m4: t6Box(b.x, b.z, b.base + b.h, b.w + 0.3, 0.35, b.dd + 0.3), col: vary(0x6b6f73, k, 0.4) });
        if (shop && b.kind !== 'market hall') {          // an awning over the shop's window on the side toward the promenade
          const sg = Math.sign(T6PZ - b.z) || 1, zc = b.z + sg * (b.dd / 2 + 0.8);
          awnings.push({ x: b.x, m4: t6Frame(b.x, zc, Math.max(b.base, t6Floor(zc)) + 2.85).multiply(new THREE.Matrix4().makeRotationX(0.32 * sg))
            .multiply(new THREE.Matrix4().makeScale(b.w * 0.86, 0.06, 1.7)), col: C([0xb8342c, 0x2f6e8c, 0x3d7a46, 0xd9a23a, 0x6b4a8a, 0xe8e2d6][k % 6]) });
        }
        if (b.kind === 'grown-meat plant') {            // bioreactor tanks on the roof
          for (let i = 0, n = Math.floor(b.w / 7); i < n; i++) for (const dz of b.dd > 12 ? [-b.dd / 4, b.dd / 4] : [0])
            tanks.push({ x: b.x, m4: t6Frame(b.x - b.w / 2 + 3.5 + i * 7, b.z + dz, b.base + b.h + 0.35).multiply(new THREE.Matrix4().makeScale(2.1, 5.5, 2.1)) });
        }
      } else if (b.kind === 'greenhouse') {
        glassB.push({ x: b.x, m4: t6Box(b.x, b.z, y0, b.w, plinth + b.h, b.dd) });
        for (let i = 0, n = Math.floor(b.dd / 2.2); i < n; i++)       // crop beds inside, along the house
          crops.push({ x: b.x, m4: t6Box(b.x, b.z - b.dd / 2 + 1.1 + i * 2.2, b.base, b.w - 2, 0.9, 1.2), col: vary(0x4e7d32, k + i, 0.6) });
      } else if (b.kind === 'cafe tables') {
        for (let i = 0; i < Math.max(1, Math.floor(b.w / 3)); i++) for (let j = 0; j < Math.max(1, Math.floor(b.dd / 3)); j++) {
          const x = b.x - b.w / 2 + 1.5 + i * 3, z = b.z - b.dd / 2 + 1.5 + j * 3;
          tables.push({ x, z, m4: t6Frame(x, z, t6Floor(z)), col: C([0xd0413a, 0xf2efe6, 0x2f6e8c, 0xe6b422][(i + j + k) % 4]) });
        }
      } else {                                         // play area, sports field: surfaces
        pads.push({ x: b.x, m4: t6Box(b.x, b.z, b.base - 0.25, b.w, 0.3, b.dd), col: C(b.kind === 'sports field' ? 0x3f8a3a : 0xb5523b) });
      }
    });

    // ---- the terraces up the anti-sunward wall: four levels of two storeys, each on a fill with a
    // retaining wall, a garden terrace on the roof in front of the level above; greenhouses above the
    // food districts, orchards above the forests
    const gardens = [], bushes = [], orchard = [], balcony = [], rails = [], t6Gardens = [];
    built.t6Gardens = t6Gardens;
    const LV = C6.terrace_levels;
    // Each district's terraces have their own look: a palette of render colours, a cladding, a window
    // rhythm; along a level the blocks come in lengths of 8 to 16 m, some one storey with a bigger roof
    // garden, some with balconies, and now and then a gap with a garden and steps up to the next level.
    const TPAL = [[0xe9c7a0, 0xd99a74, 0xf2e3c6, 0xc9d4bd, 0xe4b48c], [0xd5dee6, 0xb6c7d6, 0xeef0ef, 0xc4b8d2, 0xa9bccc],
      [0xf1d8a2, 0xe3b685, 0xd8e3c6, 0xf4ece0, 0xd6a26e], [0xcfdac4, 0xa8c0a1, 0xe8e2cf, 0xd9c2a2, 0xb8cfb3], [0xe7d0d0, 0xd3a9a3, 0xf2e6dc, 0xc7c1d8, 0xe0bfa8]];
    C6.terraces.forEach((t, k) => {
      const lv = LV[t.level], nxt = LV[t.level + 1], rs = seeded(t.d * 131 + t.level * 17 + 5);
      const zb = lv.z_back - 1.5, zf = lv.z_front, dd = zf - zb, zc = (zb + zf) / 2, g0 = t6Floor(zf) - 0.3;
      const pal = TPAL[t.d % TPAL.length], spacing = [2.6, 3.0, 3.4, 2.8, 3.2][t.d % 5], clad = [0, 2, 1, 0, 2][(t.d + t.level) % 5];
      const gz0 = nxt ? nxt.z_front : zb;
      for (let x0 = t.x0; x0 < t.x1 - 0.5;) {
        const sl = Math.min(t.x1 - x0, 8 + rs() * 8), x = x0 + sl / 2, ki = k * 131 + Math.round(x0);
        const kind = t.use !== 'housing' ? t.use : rs() < 0.12 ? 'gap' : rs() < 0.18 ? 'low' : 'full';
        walls.push({ x, m4: t6Box(x, zc, g0, sl + 0.02, lv.h_floor - g0, dd), col: vary(0xb9b4aa, ki, 0.3), aWin: [0, 3, 0, -1], aPick: [3] });
        let top = lv.h_top;
        if (kind === 'full' || kind === 'low') {
          const hh = kind === 'low' ? 3.2 : lv.h_top - lv.h_floor;
          top = lv.h_floor + hh;
          walls.push({ x, m4: t6Box(x, zc - (kind === 'low' ? 0 : rs() * 0.8), lv.h_floor, sl + 0.02, hh, dd), col: vary(pal[Math.floor(rs() * pal.length)], ki, 0.35),
            aWin: [0, spacing, 0, hh - 0.3], aPick: [rs() < 0.25 ? (clad + 1) % 3 : clad] });
          if (kind === 'full' && rs() < 0.55) for (let st = 1; st < 2; st++) {    // balconies on the upper storey's front
            const y = lv.h_floor + 3.2 * st - 0.12;
            balcony.push({ x, m4: t6Box(x, zf + 0.65, y, sl - 1.2, 0.18, 1.3), col: vary(0xe9e6e0, ki, 0.2) });
            rails.push({ x, m4: t6Box(x, zf + 1.27, y + 0.18, sl - 1.2, 1.0, 0.05), col: C([0x3a3f45, 0x5b6f5a, 0x8a5a3c][t.d % 3]) });
          }
        } else if (kind === 'greenhouse') {
          glassB.push({ x, m4: t6Box(x, zc, lv.h_floor, sl, lv.h_top - lv.h_floor, dd) });
          crops.push({ x, m4: t6Box(x, zc, lv.h_floor, sl - 1, 0.9, dd - 2), col: vary(0x507f33, ki, 0.6) });
        } else {                                       // an orchard, or a gap: a low wall, a garden, steps
          top = lv.h_floor + (kind === 'gap' ? 0 : 1.1);
          if (kind !== 'gap') walls.push({ x, m4: t6Box(x, zc, lv.h_floor, sl + 0.02, 1.1, dd), col: vary(0xb9b4aa, ki, 0.3), aWin: [0, 3, 0, -1], aPick: [3] });
          else for (let sp = 0; sp < 8; sp++)          // steps up the retaining wall toward the next level
            walls.push({ x: x - sl / 2 + 1.2, m4: t6Box(x - sl / 2 + 1.2, zf - 0.6 - sp * 0.35, top + sp * 1.0, 1.6, 1.0, 0.4), col: vary(0xcac4b8, ki + sp, 0.2), aWin: [0, 3, 0, -1], aPick: [3] });
        }
        const gz = kind === 'full' || kind === 'greenhouse' ? gz0 : zb;
        if (zf - gz > 2.4 && kind !== 'greenhouse' && t.use !== 'orchard') t6Gardens.push({ x0: x - sl / 2, x1: x + sl / 2, z0: gz + 0.7, z1: zf - 1.2, h: top + 0.35 });   // people on the roof gardens
        if (zf - gz > 1) {
          gardens.push({ x, m4: t6Box(x, (gz + zf) / 2, top, sl + 0.02, 0.35, zf - gz), col: vary(t.use === 'orchard' ? 0x5c7f38 : 0x64913f, ki, 0.5) });
          for (let j = 0; j < Math.round(sl / 2.6); j++) {
            const xb = x - sl / 2 + 1.3 + j * 2.6;
            if (t.use === 'orchard' || kind === 'gap') orchard.push({ x: xb, s: 'round', r: 1.3 + rs() * 0.6, z: (gz + zf) / 2 + (rs() - 0.5) * 3, base: top + 0.35 });
            else if (rs() < 0.75) bushes.push({ x: xb, m4: t6Frame(xb, zf - 0.8 - rs() * 2, top + 0.35).multiply(new THREE.Matrix4().makeScale(1.1, 0.8 + rs() * 0.8, 1.1)),
              col: vary([0x4f7d34, 0x6a8a3a, 0x8a5a7a, 0xb06a4a][Math.floor(rs() * 4)], ki + j, 0.6) });   // hedges and flowering shrubs
          }
        }
        x0 += sl;
      }
    });
    // ---- the districts' own dressing: tree clusters and flower beds in the parks, undergrowth in the forests
    { const rp = seeded(60061), pz = (C6.paths.find(q => q.kind === 'promenade') || { z: 6 }).z;
      T6_EXTRA_TREES.length = 0; t6Blocks = null;
      for (const d of C6.districts) {
        if (d.kind === 'park') for (let i = 0; i < 70; i++) {
          const cx = d.x0 + 6 + rp() * (d.x1 - d.x0 - 12), cz = -11 + rp() * 33;
          if (Math.abs(cz - pz) < 4.5 || t6Blocked(cx, cz)) continue;
          if (i % 3) { T6_EXTRA_TREES.push({ x: cx, z: cz, r: 1.8 + rp() * 1.6, s: ['round', 'round', 'column', 'conifer'][i % 4], base: t6Floor(cz) });
            if (T6_EXTRA_TREES.length > 400) break; }
          else pads.push({ x: cx, m4: t6Box(cx, cz, t6Floor(Math.abs(cz) - 0.6) - 0.35, 2.5 + rp() * 3, 0.6, 1.2), col: C([0xd0413a, 0xe6b422, 0x8a4fb8, 0xe07aa8, 0xf2efe6][i % 5]) });   // flower beds
        }
        if (d.kind === 'forest') for (let i = 0; i < 160; i++) {
          const cx = d.x0 + 2 + rp() * (d.x1 - d.x0 - 4), cz = -12 + rp() * 35;
          if (Math.abs(cz - pz) < 3.5) continue;
          bushes.push({ x: cx, m4: t6Frame(cx, cz, t6Floor(cz)).multiply(new THREE.Matrix4().makeScale(1.2 + rp(), 0.9 + rp() * 0.8, 1.2 + rp())), col: vary([0x2f5226, 0x3d6a2e, 0x4a5f2a][i % 3], i, 0.6) });
        }
      }
      t6Blocks = null;                                 // the new trees stop the walker too
    }

    // ---- the kits
    const WALL_ATTRS = [['aWin', 4], ['aPick', 1]];
    inst(unitBox(), t6WallMat(), walls, { attrs: WALL_ATTRS });
    const roofMat = photoDetail(glow(mat({ color: 0xffffff, roughness: 0.7, metalness: 0.05, side: THREE.DoubleSide })), { names: [['roof', 1 / 2.4]], normal: 0.9,
      uv: `abs(normal.y) > 0.9 ? phL.xz : (abs(normal.x) > abs(normal.z) ? vec2(phL.z, (1.0 - position.y) * length(vec2(phS.y, 0.25 * phS.x))) : vec2(phL.x, (1.0 - position.y) * length(vec2(phS.y, 0.5 * phS.z))))` });   // tiles, as on the drums' houses
    inst(roofGeometry(1, 1, 1, 0, 0), roofMat, gable);
    inst(shedRoofGeo.clone(), roofMat, shed);
    inst(unitBox(), photoDetail(glow(mat({ color: 0xffffff, roughness: 0.9 })), { names: [['concrete', 1 / 3.0]] }), flat);
    const gm = t6GlassMat();
    inst(unitBox(), gm, glassB, { cast: false });
    inst(roofGeometry(1, 1, 1, 0, 0), gm, glassRoof, { cast: false });
    inst(new THREE.CylinderGeometry(1, 1, 1, 16).translate(0, 0.5, 0), mat({ color: 0xdfe3e7, roughness: 0.3, metalness: 0.7 }), tanks);
    inst(unitBox(), glow(mat({ color: 0xffffff, roughness: 0.9 })), pads, { cast: false });
    inst(withWhite(unitBox()), foliageMat(), crops, { cast: false });
    { // a cafe table under its parasol: 0.9 m table, the canopy 2.3 m across at 2.2-2.6 m, eight panels
      const tbl = mergeGeos([new THREE.CylinderGeometry(0.45, 0.45, 0.05, 10).translate(0, 0.75, 0), new THREE.CylinderGeometry(0.035, 0.035, 2.6, 5).translate(0, 1.3, 0),
        new THREE.ConeGeometry(1.15, 0.42, 8, 1, true).translate(0, 2.42, 0)]);
      inst(tbl, glow(mat({ color: 0xffffff, roughness: 0.85, side: THREE.DoubleSide, flatShading: true })), tables);
      const awTex = canvasTexture(64, 8, (g, w, h) => { for (let i = 0; i < 8; i++) { g.fillStyle = i % 2 ? '#ffffff' : '#d8d4cc'; g.fillRect(i * 8, 0, 8, h); } }, 1, 1);
      inst(unitBox(), glow(mat({ map: awTex, color: 0xffffff, roughness: 0.9, side: THREE.DoubleSide })), awnings); }
    inst(unitBox(), photoDetail(glow(mat({ color: 0xffffff, roughness: 0.95 })), { names: [['grass', 1 / 2.0]], normal: 0.4 }), gardens, { cast: false });
    built.treeMeshes = [inst(crownGeo('bush', 0), foliageMat(), bushes)];
    inst(unitBox(), glow(mat({ color: 0xffffff, roughness: 0.8 })), balcony);
    inst(unitBox(), glow(mat({ color: 0xffffff, roughness: 0.5, metalness: 0.4 })), rails, { cast: false });

    // ---- trees: three kinds, sizes and greens varied; orchards on the terraces above the forests
    { const all = [...C6.trees, ...T6_EXTRA_TREES, ...orchard];
      const trunkGeo = withWhite(mergeGeos([new THREE.CylinderGeometry(0.13, 0.27, 3.8, 7).translate(0, 1.9, 0),
        ...[0, 2.1, 4.2].map(a => new THREE.CylinderGeometry(0.045, 0.1, 2.0, 5).translate(0, 1.0, 0).rotateZ(0.8).rotateY(a).translate(0, 3.1, 0))]));
      const GREENS = { round: [0x3f6e2f, 0x4c7d34, 0x5a8a3a, 0x6b8f3d, 0x7a8f35], conifer: [0x2c4f2a, 0x35602a, 0x29452c], column: [0x4f7d34, 0x5d8a3a] };
      const tm = all.map((tr, k) => { const sc = tr.r / 2.5 * (0.85 + 0.3 * seeded(k + 7)());
        return { x: tr.x, s: tr.s || 'round', k, m4: t6Frame(tr.x, tr.z, tr.base - 0.1).multiply(new THREE.Matrix4().makeRotationY(k * 2.4)).multiply(new THREE.Matrix4().makeScale(sc, sc, sc)) }; });
      built.treeMeshes.push(inst(trunkGeo, foliageMat(0.95), tm.map(t => ({ ...t, col: C(0x5b4636) })), { phase: 'plant' }));
      for (const s of ['round', 'conifer', 'column'])
        built.treeMeshes.push(inst(crownGeo(s, 1), foliageMat(), tm.filter(t => t.s === s).map(t => ({ ...t, col: vary(GREENS[s][t.k % GREENS[s].length], t.k, 0.5) })), { phase: 'plant' }));
      built.trees = all; }

    // ---- the farm decks under the crown: six decks 3 m apart, crops under lamps; their fronts glow
    { // the decks step back toward the crown, the lowest the narrowest, so from the town they read as lit shelves;
      // their undersides carry the grow lamps of the deck below (a row every 2.4 m), their fronts the crops
      // Seen from the valley 70 to 90 m below, a deck's underside is its steel: beams every 8 m round the ring,
      // purlins across, and the grow lamps of the deck below as short bars (2 m of lamp, 2 m gap, a row every
      // 2.4 m): close to, lamps and steel; far off they average to a soft glow, never lines round the ring.
      // Its front is a 1 m lip of crops in trays, lit pink-white by the lamps above them, with a rail.
      const TW = 128, TH = 48;                     // one tile: 8 m round the ring by 2.4 m across (16 px a metre)
      const steelTex = canvasTexture(TW, TH, (g, w, h) => {
        g.fillStyle = '#7c8288'; g.fillRect(0, 0, w, h);
        g.fillStyle = '#5d6268'; g.fillRect(0, 0, 6, h);                       // a main beam across the deck every 8 m
        g.fillStyle = '#6a7076'; g.fillRect(0, h / 2 - 1, w, 2);               // a purlin round the ring
        g.fillStyle = '#d9d4cf'; for (const x of [16, 80]) g.fillRect(x, 6, 32, 8);   // the lamp housings
      }, 1 / 8, 1 / 2.4);
      const glowTex = canvasTexture(TW, TH, (g, w, h) => {
        g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
        g.fillStyle = '#fff'; for (const x of [16, 80]) g.fillRect(x + 1, 7, 30, 6);
      }, 1 / 8, 1 / 2.4);
      const cropTex = canvasTexture(128, 32, (g, w, h) => {                   // 8 m of the deck's front: crop trays and a rail
        g.fillStyle = '#2f3a2c'; g.fillRect(0, 0, w, h);
        const rc = seeded(77);
        for (let i = 0; i < 90; i++) { const x = rc() * w, y = 4 + rc() * 16, r = 1.5 + rc() * 3;
          g.fillStyle = ['#4f8a34', '#6a9b3c', '#3d6f2c', '#8aa84a', '#b9a23c'][i % 5]; g.beginPath(); g.arc(x, y, r, 0, 2 * P); g.fill(); }
        g.fillStyle = '#c9ccd0'; g.fillRect(0, 22, w, 3); g.fillRect(0, 0, w, 2);   // tray edge and rail
        g.fillStyle = '#9aa0a6'; for (let x = 0; x < w; x += 16) g.fillRect(x, 0, 2, 24);
      }, 1 / 8, 1);
      const deckMat = glow(mat({ map: steelTex, color: 0xffffff, roughness: 0.75, metalness: 0.25, emissive: 0xffe6f2, emissiveMap: glowTex, emissiveIntensity: 0.8, side: THREE.DoubleSide }));
      const steelMat = glow(mat({ map: steelTex, color: 0xb8bcc0, roughness: 0.7, metalness: 0.3, side: THREE.DoubleSide }));
      const lipMat = glow(mat({ map: cropTex, color: 0xffffff, roughness: 0.85, emissive: 0xf2c6ff, emissiveMap: cropTex, emissiveIntensity: 0.18, side: THREE.DoubleSide }));
      const ND = C6.farms.decks, posts = [], gLamp = [], gSteel = [], gLip = [];   // one mesh per material (fewer draw calls)
      for (let k = 0; k < ND; k++) {
        const h = 73 + 3 * k, rho = T6R - h, zw = -Math.sqrt(Math.max(0, T6A * T6A - (T6A - h) ** 2)), edge = -1.5 - 3.5 * (ND - 1 - k);
        // grow lamps hang only over the deck below; where this deck reaches out past it (the step the town
        // sees from the valley) its underside is bare steel
        const below = k > 0 ? -1.5 - 3.5 * (ND - k) : zw;
        if (k > 0) gLamp.push(t6Band(rho, zw, below, true, 240));
        gSteel.push(t6Band(rho, below, edge, true, 240));
        gLip.push(t6Annulus(rho - 1.0, rho, edge, true, 240));
        if (k < ND - 1) for (let x = 3; x < T6L; x += 8)                        // columns up to the deck above, on the beams
          posts.push({ x, m4: t6Box(x, edge - 0.4, h, 0.35, 3, 0.35) });
      }
      add(mesh(mergeIndexed(gLamp), deckMat), 'town', 'range');
      add(mesh(mergeIndexed(gSteel), steelMat), 'town', 'range');
      add(mesh(mergeIndexed(gLip), lipMat, false), 'town', 'range');
      inst(unitBox(), mat({ color: 0x8a9096, roughness: 0.6, metalness: 0.4 }), posts, { cast: false });
    }

    // a person on the promenade, as in the drums
    const person = makeHuman('stand'), holder = new THREE.Group();
    holder.matrixAutoUpdate = false;
    { const xp = 236, pz = (C6.paths.find(p => p.kind === 'promenade') || { z: 6 }).z;
      holder.matrix.copy(t6Frame(xp, pz + 1.5, t6Floor(pz + 1.5) + 1.07)); }
    holder.add(person);
    spin.add(holder);
    built.person = holder;
    built.t6Tables = tables.map(t => ({ x: t.x, z: t.z }));
    built.fountains = fountainsFor(built);
    built.crowd = crowdBuild(built);
    return built;
  }
  // indexed geometries merged into one (position, normal, uv, colour if all have it)
  function mergeIndexed(geos) {
    const names = ['position', 'normal', 'uv', ...(geos.every(g => g.getAttribute('color')) ? ['color'] : [])], out = {}, idx = [];
    names.forEach(n => { out[n] = []; });
    let base = 0;
    for (const g of geos) {
      names.forEach(n => out[n].push(...g.getAttribute(n).array));
      for (const i of g.index.array) idx.push(i + base);
      base += g.getAttribute('position').count;
    }
    return t6Geo(out.position, out.normal, out.uv, idx, out.color);
  }

  // ---- design 6 walking: the valley floor; the glass's foot, the terraces' front wall and the buildings stop you
  let t6Blocks = null;
  const T6_EXTRA_TREES = [];                     // park trees added by the viewer (city6.json has few there)
  function t6BlockList() {
    if (t6Blocks) return t6Blocks;
    const buckets = new Map(), put = (x0, x1, z0, z1) => {
      for (let b = Math.floor(x0 / 10); b <= Math.floor(x1 / 10); b++) { const k = ((b % 189) + 189) % 189; if (!buckets.has(k)) buckets.set(k, []); buckets.get(k).push([x0, x1, z0, z1]); } };
    for (const b of C6.buildings) if (b.storeys > 0 || b.kind === 'greenhouse') put(b.x - b.w / 2, b.x + b.w / 2, b.z - b.dd / 2, b.z + b.dd / 2);
    for (const w of C6.water) put(w.x - w.w / 2, w.x + w.w / 2, w.z - w.dd / 2, w.z + w.dd / 2);
    for (const t of [...C6.trees, ...T6_EXTRA_TREES]) put(t.x - 0.4, t.x + 0.4, t.z - 0.4, t.z + 0.4);
    return (t6Blocks = buckets);
  }
  function t6Blocked(x, z) {
    if (z > G6.valley_half_width_m - 0.8 || z < C6.terrace_levels[0].z_front + 0.4) return true;   // the glass's foot; the terraces
    x = ((x % T6L) + T6L) % T6L;
    const list = t6BlockList().get(Math.floor(x / 10) % 189) || [];
    for (const [x0, x1, z0, z1] of list) if (x >= x0 - 0.25 && x <= x1 + 0.25 && z >= z0 - 0.25 && z <= z1 + 0.25) return true;
    return false;
  }
  function t6Place(x) {
    x = ((x % T6L) + T6L) % T6L;
    const d = C6.districts.find(dd => x >= dd.x0 && x < dd.x1) || C6.districts[0];
    return `${d.label}, district ${d.id + 1} of ${C6.districts.length}`;
  }
  function t6WalkStart() {                       // on the promenade in the first shopping street, facing along it
    const d = C6.districts.find(dd => dd.kind === 'street') || C6.districts[0], pz = (C6.paths.find(p => p.kind === 'promenade') || { z: 6 }).z;
    for (let x = d.x0 + 12; x < d.x1; x += 1) if (!t6Blocked(x, pz)) return [x, pz];
    return [d.x0 + 12, pz];
  }


  // ---------- life in the towns: residents walking, standing and sitting; ponds that move ----------
  // People are one instanced mesh per town: a low figure (about 600 triangles) whose legs and arms
  // swing in the vertex shader, so a walk costs nothing on the CPU but the figure's place. They live
  // round the walker only (a window of 220 m each way along the ring), at the density the town's
  // population gives: about a quarter of the residents outdoors, more of them where the plan puts
  // paths, squares and centres, children in the parks and play areas, some on benches and at cafe
  // tables, on design 6 also on the terraces' roof gardens. Walkers keep to free ground (the same
  // grid that stops the visitor), prefer paths and squares, step round each other and the visitor,
  // and climb only what a person climbs. Design 6 has night in the eclipse season: then most are
  // indoors. Spin gravity is in the floor they stand on (0.75 g); at 1.4 m/s Coriolis is a few
  // per cent of a step's sideways sway and is not drawn.
  const crowdU = { value: 0 };                   // seconds, real time
  const CROWD_WIN = 220, CROWD_SHOW = 200, CROWD_MAX = 170;
  function personGeo() {
    const parts = [], add = (g, part, m) => { const ng = g.index ? g.toNonIndexed() : g; parts.push([ng, part, m]); };
    const cap = (r, len, x, y, z, part, m, sx = 1, sz = 1) => add(new THREE.CapsuleGeometry(r, len, 2, 6).scale(sx, 1, sz).translate(x, y, z), part, m);
    // feet at y = 0, 1.75 m tall; hip at 0.92, knee 0.50, shoulder 1.42; it faces +z
    cap(0.17, 0.34, 0, 1.19, 0, 0, 1, 1.15, 0.7);                                   // torso (shirt)
    cap(0.15, 0.10, 0, 0.95, 0, 0, 2, 1.15, 0.78);                                  // hips (trousers)
    add(new THREE.SphereGeometry(0.105, 9, 7).scale(0.9, 1.1, 1).translate(0, 1.62, 0.01), 0, 0);      // head
    add(new THREE.SphereGeometry(0.112, 9, 5, 0, 2 * P, 0, P * 0.55).scale(0.92, 1.1, 1.02).translate(0, 1.635, 0), 0, 3);   // hair
    add(new THREE.CylinderGeometry(0.05, 0.055, 0.1, 6).translate(0, 1.5, 0.01), 0, 0);                // neck
    for (const sx of [-1, 1]) {
      const L = sx < 0 ? 0 : 1;
      cap(0.074, 0.30, sx * 0.095, 0.71, 0, 1 + L, 2);                              // thigh
      cap(0.058, 0.34, sx * 0.095, 0.29, 0, 3 + L, 2);                              // shin
      add(new THREE.BoxGeometry(0.1, 0.07, 0.25).translate(sx * 0.095, 0.035, 0.045), 3 + L, 4);       // shoe
      cap(0.048, 0.46, sx * 0.235, 1.16, 0, 5 + L, 1);                              // arm (sleeve)
      add(new THREE.SphereGeometry(0.043, 6, 5).scale(0.7, 1.2, 1).translate(sx * 0.24, 0.87, 0.01), 5 + L, 0);   // hand
    }
    add(new THREE.CylinderGeometry(0.2, 0.2, 0.05, 10).translate(0, 0.44, -0.05), 7, 5);        // a cafe stool (only when sitting at a table)
    add(new THREE.CylinderGeometry(0.03, 0.04, 0.42, 5).translate(0, 0.21, -0.05), 7, 5);
    const out = new THREE.BufferGeometry(), n = parts.reduce((s, [g]) => s + g.attributes.position.count, 0);
    const pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3), pa = new Float32Array(n), ma = new Float32Array(n);
    let o = 0;
    for (const [g, part, m] of parts) {
      const c = g.attributes.position.count;
      pos.set(g.attributes.position.array, o * 3); nrm.set(g.attributes.normal.array, o * 3);
      pa.fill(part, o, o + c); ma.fill(m, o, o + c); o += c;
    }
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    out.setAttribute('aPart', new THREE.BufferAttribute(pa, 1)); out.setAttribute('aMat', new THREE.BufferAttribute(ma, 1));
    return out;
  }
  // the pose, in the figure's own frame: walking swings legs and arms (the knee bends as the leg
  // comes forward), standing sways a little, sitting folds the thighs forward onto a seat 0.45 m high
  const CROWD_GLSL = `
attribute float aPart; attribute float aMat;
uniform float uCrowdT; uniform highp sampler2D uCrowdTex;
mat4 crM; vec4 aAnim; vec3 aShirt, aPants, aSkin;
void crowdFetch() {                                  // this person's place, pose and colours: one row of the crowd's texture
  int id = gl_InstanceID;
  crM = mat4(texelFetch(uCrowdTex, ivec2(0, id), 0), texelFetch(uCrowdTex, ivec2(1, id), 0), texelFetch(uCrowdTex, ivec2(2, id), 0), texelFetch(uCrowdTex, ivec2(3, id), 0));
  aAnim = texelFetch(uCrowdTex, ivec2(4, id), 0);
  aShirt = texelFetch(uCrowdTex, ivec2(5, id), 0).rgb; aPants = texelFetch(uCrowdTex, ivec2(6, id), 0).rgb; aSkin = texelFetch(uCrowdTex, ivec2(7, id), 0).rgb;
}
vec3 crRotX(vec3 v, vec3 piv, float a, float dir) { vec3 q = v - piv * (1.0 - dir); float c = cos(a), s = sin(a);
  return vec3(q.x, q.y * c - q.z * s, q.y * s + q.z * c) + piv * (1.0 - dir); }
vec3 crowdPose(vec3 v, float dir) {
  int part = int(aPart + 0.5);
  float pose = aAnim.z, ph = 6.2832 * (uCrowdT * aAnim.y + aAnim.x);
  float left = (part == 1 || part == 3 || part == 5) ? 1.0 : -1.0;
  if (part == 7) return (pose > 1.5 && aAnim.w > 0.5) ? v : vec3(0.0);
  if (pose < 0.5) {                                   // walking
    float sw = 0.42 * sin(ph) * left;
    if (part == 3 || part == 4) v = crRotX(v, vec3(0.0, 0.50, 0.0), 0.75 * max(0.0, sin(ph * 1.0 + (left > 0.0 ? 0.0 : 3.1416) + 1.4)), dir);
    if (part >= 1 && part <= 4) v = crRotX(v, vec3(0.0, 0.92, 0.0), sw, dir);
    if (part == 5 || part == 6) v = crRotX(v, vec3(0.0, 1.42, 0.0), -0.55 * sw, dir);
    if (dir < 0.5) v.y += 0.028 * abs(cos(ph));
  } else if (pose < 1.5) {                           // standing
    if (part == 5 || part == 6) v = crRotX(v, vec3(0.0, 1.42, 0.0), 0.06 * sin(uCrowdT * 0.7 + aAnim.x * 6.0), dir);
  } else {                                           // sitting
    if (part == 1 || part == 2) v = crRotX(v, vec3(0.0, 0.92, 0.0), -1.5708, dir);
    if ((part == 3 || part == 4) && dir < 0.5) v += vec3(0.0, 0.42, 0.42);
    if (part == 5 || part == 6) v = crRotX(v, vec3(0.0, 1.42, 0.0), -0.5, dir);
    if (dir < 0.5) v.y -= 0.47;
  }
  return v;
}`;
  function crowdShader(sh, withColour) {
    sh.uniforms.uCrowdT = crowdU; sh.uniforms.uCrowdTex = crowdTexU;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n' + CROWD_GLSL + (withColour ? '\nvarying vec3 vCrowdCol;' : ''));
    if (sh.vertexShader.includes('#include <beginnormal_vertex>'))
      sh.vertexShader = sh.vertexShader.replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n  crowdFetch(); objectNormal = mat3(crM) * crowdPose(objectNormal, 1.0);');
    sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
  crowdFetch(); transformed = (crM * vec4(crowdPose(transformed, 0.0), 1.0)).xyz;` + (withColour ? `
  int cm = int(aMat + 0.5);
  vCrowdCol = cm == 0 ? aSkin : cm == 1 ? aShirt : cm == 2 ? aPants : cm == 3 ? aSkin * vec3(0.32, 0.25, 0.2) : cm == 4 ? vec3(0.09) : vec3(0.36, 0.27, 0.19);` : ''));
    if (withColour) sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vCrowdCol;')
      .replace('#include <color_fragment>', '#include <color_fragment>\n  diffuseColor.rgb *= vCrowdCol;');
  }
  // Where everyone is, how they move and their colours go to the graphics card each frame as one small
  // float texture (8 texels a person), read in the vertex shader. Updating instanced vertex buffers
  // every frame instead cost about 6 ms a frame on this driver (ANGLE on Direct3D 11), even with
  // three copies used in turn.
  const crowdTexU = { value: null }, crowdMatCache = {};
  const CROWD_ID = new THREE.Matrix4();
  function crowdMesh(parent) {
    const geo = personGeo();
    const m = crowdMatCache.m || (crowdMatCache.m = mat({ color: 0xffffff, roughness: 0.82, metalness: 0 }));
    if (crowdMatCache.done) return crowdInst(parent, geo, m, crowdMatCache.dm);
    m.onBeforeCompile = sh => crowdShader(sh, true);
    m.customProgramCacheKey = () => 'crowd';
    glow(m);
    const dm = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    dm.onBeforeCompile = sh => crowdShader(sh, false); dm.customProgramCacheKey = () => 'crowd-depth';
    crowdMatCache.dm = dm; crowdMatCache.done = true;
    return crowdInst(parent, geo, m, dm);
  }
  function crowdInst(parent, geo, m, dm) {
    const im = new THREE.InstancedMesh(geo, m, CROWD_MAX);
    for (let i = 0; i < CROWD_MAX; i++) im.setMatrixAt(i, CROWD_ID);   // the real place is in the texture
    im.customDepthMaterial = dm;
    im.castShadow = true; im.receiveShadow = true; im.frustumCulled = false;
    im.count = 1;                                // drawn from the start (one person at scale 0), so the walk's warm-up compiles it
    parent.add(im);
    return im;
  }
  const SHIRTS = [0x2f5d8a, 0xb23a3a, 0xe0d6c2, 0x3f6e46, 0xd9a43a, 0x6b4f8a, 0x1f2a36, 0xe8e8e8, 0xc65f86, 0x4a8fb0, 0x8a5a3c, 0x93a67a];
  const PANTS = [0x2b3442, 0x3a3a3a, 0x5a4a3a, 0x203050, 0x6b6b60, 0xc8bba0, 0x4a2f2a, 0x1c1c22];
  const SKINS = [0xf1c9a5, 0xe0ac86, 0xc68c64, 0x9c6a48, 0x6e4a32, 0xf5d6be, 0xd5a07a];
  function crowdLook(k, child) {
    const r = seeded(k * 9301 + 49297);
    return { shirt: new THREE.Color(SHIRTS[Math.floor(r() * SHIRTS.length)]).offsetHSL(0, 0, (r() - 0.5) * 0.08),
      pants: new THREE.Color(PANTS[Math.floor(r() * PANTS.length)]), skin: new THREE.Color(SKINS[Math.floor(r() * SKINS.length)]),
      scale: child ? 0.55 + r() * 0.15 : 0.9 + r() * 0.13, phase: r(), rate: child ? 2.3 : 1.75 + r() * 0.25 };
  }
  // one town's crowd: the kit for its geometry (drum or torus), the residents, the mesh
  function crowdKit(built) {
    if (design.torus) {
      const pz = (C6.paths.find(q => q.kind === 'promenade') || { z: 6 }).z, woods = C6.paths.filter(q => q.kind !== 'promenade');
      const plays = C6.buildings.filter(b => b.kind === 'play area' || b.kind === 'sports field');
      return { L: T6L, torus: true, pop: C6.population.total,
        blocked: (x, z) => t6Blocked(x, z), ground: (x, z) => t6Floor(z),
        weight: (x, z) => { if (Math.abs(z - pz) < 2.6) return 3; for (const w of woods) if (x > w.x0 && x < w.x1 && Math.abs(z - (2 + w.wiggle * Math.sin(x / 13) + 0.5 * w.wiggle * Math.sin(x / 5.3))) < 1.2) return 3;
          const d = C6.districts.find(dd => x >= dd.x0 && x < dd.x1); return d && (d.kind === 'street' || d.kind === 'mall' || d.kind === 'towers') ? 2 : 1; },
        zRange: [C6.terrace_levels[0].z_front + 0.6, G6.valley_half_width_m - 1.2],
        frame: (a, m4) => t6Frame(a.x, a.z, a.h),
        kids: () => { const b = plays[Math.floor(Math.random() * plays.length)]; return b ? [b.x + (Math.random() - 0.5) * b.w * 0.8, b.z + (Math.random() - 0.5) * b.dd * 0.8] : null; },
        seats: (built.t6Tables || []).flatMap(t => [[t.x, t.z + 0.72, P, true], [t.x, t.z - 0.72, 0, true], [t.x + 0.72, t.z, -P / 2, true]].map(([x, z, yaw, stool]) =>
          ({ x, z, yaw, stool, m4: t6Frame(x, z, t6Floor(z)).multiply(new THREE.Matrix4().makeRotationY(yaw)) }))),
        gardens: built.t6Gardens || [] };
    }
    const d = built.drum, R = d.R, DECK = R - 0.08, n = d.n, z0 = s => -d.len / 2 + s * DR.section_length_m;
    const W = { path: 3, plaza: 3, centre: 2.2, lawn: 1.4, park: 1.2, housing: 0.5, allot: 0.4 };
    const benches = [];
    for (const it of (drumSpecs(n).T.furniture || { items: [] }).items) if (it.kind === 'bench')
      for (const ox of [-0.45, 0.45]) benches.push({ x: wrapX(it.x + Math.cos(it.rot || 0) * ox), z: it.z, sec: it.sec, yaw: it.rot || 0, stool: false,
        m4: lifeFrame(R, it.x / R, it.z0w + it.z, DECK).multiply(new THREE.Matrix4().makeTranslation(0, it.base, 0)).multiply(new THREE.Matrix4().makeRotationY(it.rot || 0))
          .multiply(new THREE.Matrix4().makeTranslation(ox, 0, 0.06)) });
    return { L: CITY_L, torus: false, pop: CT.population * n, n,
      blocked: (x, z, sec) => walkBlocked(x, z, sec), ground: (x, z, sec) => walkGround(x, z, sec),
      weight: (x, z, sec) => { if (z < 0 || z > CITY_W) return 0.5; const C = cityLayout(sec); return W[CITY_TYPES[C.grid[C.cellAt(wrapX(x), z)]]] || 0.2; },
      park: (x, z, sec) => { if (z < 0 || z > CITY_W) return false; const C = cityLayout(sec); const t = CITY_TYPES[C.grid[C.cellAt(wrapX(x), z)]]; return t === 'park' || t === 'lawn'; },
      zRange: [1.2, CITY_W - 1.2],
      frame: a => lifeFrame(R, a.x / R, z0(a.sec) + a.z, DECK - a.h),
      seats: benches, gardens: [] };
  }
  function lifeFrame(R, ang, zw, r) {
    const c = Math.cos(ang), s = Math.sin(ang);
    return new THREE.Matrix4().makeBasis(_t6x.set(-s, c, 0), _t6y.set(-c, -s, 0), _t6z).setPosition(c * r, s * r, zw);
  }
  const wrapD = (dx, L) => ((dx % L) + 1.5 * L) % L - L / 2;     // shortest signed distance round the ring
  function crowdSpawn(cr, a, edge) {
    const K = cr.kit, wx = walk.x;
    for (let tries = 0; tries < 40; tries++) {
      const off = edge ? (Math.random() < 0.5 ? -1 : 1) * (0.72 + 0.26 * Math.random()) * CROWD_WIN : (Math.random() * 2 - 1) * CROWD_WIN;
      let x = ((wx + off) % K.L + K.L) % K.L, z, sec = K.torus ? 0 : Math.floor(Math.random() * K.n);
      if (a.child && K.kids) { const p = K.kids(); if (!p) continue; [x, z] = p; if (Math.abs(wrapD(x - wx, K.L)) > CROWD_WIN) continue; }
      else z = K.zRange[0] + Math.random() * (K.zRange[1] - K.zRange[0]);
      if (K.blocked(x, z, sec)) continue;
      if (a.child && !K.torus && !K.park(x, z, sec)) continue;
      if (Math.random() * 3 > K.weight(x, z, sec)) continue;      // more people where paths and squares are
      Object.assign(a, { x, z, sec, h: K.ground(x, z, sec), yaw: Math.random() * 2 * P, v: 0, turnAt: 0, seat: null, garden: null });
      return true;
    }
    return false;
  }
  function crowdBuild(built) {
    const kit = crowdKit(built), im = crowdMesh(built.spin);
    const data = new Float32Array(8 * 4 * CROWD_MAX), tex = new THREE.DataTexture(data, 8, CROWD_MAX, THREE.RGBAFormat, THREE.FloatType);
    tex.minFilter = tex.magFilter = THREE.NearestFilter; tex.needsUpdate = true;
    crowdTexU.value = tex;
    const cr = { kit, mesh: im, data, tex, agents: [], seatsTaken: new Set(), t: 0 };
    const perM = kit.pop * 0.25 / kit.L, n = Math.min(CROWD_MAX, Math.round(perM * 2 * CROWD_WIN));
    for (let k = 0; k < n; k++) {
      const r = (k * 0.6180339) % 1, child = r < 0.12;
      const a = { k, child, look: crowdLook(k, child), mode: child ? 'walk' : r < 0.62 ? 'walk' : r < 0.8 ? 'stand' : r < 0.92 ? 'sit' : 'garden', hidden: true };
      if (a.mode === 'garden' && !kit.gardens.length) a.mode = 'stand';
      cr.agents.push(a);
    }
    cr.placed = false;                           // placed round the walker on the first walking frame
    return cr;
  }
  function crowdPlace(cr, a, edge) {
    const K = cr.kit;
    if (a.seat) cr.seatsTaken.delete(a.seat);
    a.seat = null; a.garden = null; a.hidden = false;
    if (a.mode === 'sit') {
      const free = K.seats.filter(s => !cr.seatsTaken.has(s) && Math.abs(wrapD(s.x - walk.x, K.L)) < CROWD_WIN * (edge ? 1 : 0.95) && (!edge || Math.abs(wrapD(s.x - walk.x, K.L)) > CROWD_WIN * 0.6));
      if (free.length) { const s = free[Math.floor(Math.random() * free.length)]; cr.seatsTaken.add(s); Object.assign(a, { seat: s, x: s.x, z: s.z, sec: s.sec || 0 }); return; }
    }
    if (a.mode === 'garden') {
      const free = K.gardens.filter(g => Math.abs(wrapD((g.x0 + g.x1) / 2 - walk.x, K.L)) < CROWD_WIN);
      if (free.length) { const g = free[Math.floor(Math.random() * free.length)];
        Object.assign(a, { garden: g, x: g.x0 + 0.6 + Math.random() * (g.x1 - g.x0 - 1.2), z: g.z0 + Math.random() * (g.z1 - g.z0), sec: 0, h: g.h, yaw: Math.random() * 2 * P, v: 0 }); return; }
    }
    if (!crowdSpawn(cr, a, edge)) a.hidden = true;
  }
  const _cm = new THREE.Matrix4(), _cr = new THREE.Matrix4(), _cs = new THREE.Matrix4();
  // one step of everyone near the walker, then their places into the mesh (only within 200 m)
  function crowdFrame(built, dt, light) {
    if (!built.crowd) built.crowd = crowdBuild(built);
    const cr = built.crowd, K = cr.kit, A = cr.agents;
    if (!cr.placed || cr.hidden || Math.abs(wrapD(walk.x - cr.lastX, K.L)) > 30) {   // first time, back after a while, or moved far: a fresh street
      const t0 = performance.now(); A.forEach(a => crowdPlace(cr, a, false)); cr.placed = true; perf.crowdPlaceMs = Math.round(performance.now() - t0); }
    cr.lastX = walk.x; cr.hidden = false;
    const im = cr.mesh, D = cr.data;
    im.visible = true; crowdTexU.value = cr.tex;
    crowdU.value += dt;
    const active = K.torus ? Math.round(A.length * (0.3 + 0.7 * light)) : A.length;    // design 6: most go indoors in the eclipse
    const cells = new Map(), cellOf = (x, sec) => (sec || 0) * 4096 + (Math.floor(x / 2) % 4096 + 4096) % 4096;   // who is near whom: 2 m cells along the ring
    for (let i = 0; i < Math.min(active, A.length); i++) { const b = A[i]; if (b.hidden || b.garden || b.seat) continue;
      const k = cellOf(b.x, b.sec); (cells.get(k) || cells.set(k, []).get(k)).push(b); }
    for (let i = 0; i < A.length; i++) {
      const a = A[i];
      a.off = i >= active;
      if (a.off || a.hidden) { if (a.hidden && Math.random() < 0.02) crowdPlace(cr, a, true); continue; }
      if (Math.abs(wrapD(a.x - walk.x, K.L)) > CROWD_WIN) { crowdPlace(cr, a, true); continue; }   // left the window: someone new at its far edge
      if (a.seat || a.mode === 'stand') { if (a.mode === 'stand' && Math.random() < dt / 40) { a.mode = 'walk'; } continue; }
      if (a.mode === 'walk' && !a.child && Math.random() < dt / 90) { a.mode = 'stand'; continue; }
      const sp = a.child ? 1.6 : 1.25 + 0.25 * a.look.phase, g = a.garden;
      if (g) {                                       // a stroll along a roof garden
        a.v = 0.6; const nx = a.x + Math.cos(a.yaw) * a.v * dt;
        if (Math.random() < dt / 8 || nx < g.x0 + 0.5 || nx > g.x1 - 0.5) a.yaw = nx < g.x0 + 0.5 ? 0 : nx > g.x1 - 0.5 ? P : Math.random() < 0.5 ? 0 : P;
        else a.x = nx;
        continue;
      }
      a.turnAt -= dt;
      if (a.turnAt <= 0) {                           // look ahead: the freest, most path-like way, without turning back
        let best = a.yaw, bs = -1e9;
        for (let q = -3; q <= 3; q++) {
          const yw = a.yaw + q * (a.child ? 0.5 : 0.32), cx = Math.cos(yw), cz = Math.sin(yw);
          let s = Math.cos(yw - a.yaw) * 1.2 + Math.random() * 0.6;
          for (const dd of [2, 5]) { const x = a.x + cx * dd, z = a.z + cz * dd;
            if (K.blocked(x, z, a.sec)) { s -= dd === 2 ? 100 : 3; break; } s += K.weight(x, z, a.sec) * (dd === 2 ? 1 : 0.6); }
          if (s > bs) { bs = s; best = yw; }
        }
        if (bs < -50) best = a.yaw + P * (0.6 + 0.8 * Math.random());     // boxed in: turn round
        a.yaw = best; a.turnAt = 1.2 + Math.random() * 2.5;
      }
      // keep apart from the others and from the visitor
      let px = 0, pz = 0;
      const push = (ox, oz, r) => { const dx = wrapD(a.x - ox, K.L), dz = a.z - oz, d2 = dx * dx + dz * dz; if (d2 < r * r && d2 > 1e-6) { const d = Math.sqrt(d2), f = (r - d) / d; px += dx * f; pz += dz * f; } };
      for (const dk of [-1, 0, 1]) for (const b of cells.get(cellOf(a.x + dk * 2, a.sec)) || []) if (b !== a) push(b.x, b.z, 0.75);
      if ((walk.sec || 0) === (a.sec || 0)) push(walk.x, walk.z, 1.1);
      a.v += (sp - a.v) * Math.min(1, dt * 1.5);
      const dx = Math.cos(a.yaw) * a.v * dt + px * dt * 2, dz = Math.sin(a.yaw) * a.v * dt + pz * dt * 2;
      const x1 = ((a.x + dx) % K.L + K.L) % K.L, z1 = a.z + dz;
      const ahead = K.blocked(a.x + Math.cos(a.yaw) * 0.6, a.z + Math.sin(a.yaw) * 0.6, a.sec);
      const g1 = ahead || K.blocked(x1, z1, a.sec) ? null : K.ground(x1, z1, a.sec);
      if (g1 === null || Math.abs(g1 - a.h) > 0.36) { a.turnAt = 0; a.v *= 0.3; a.yaw += (Math.random() < 0.5 ? 1 : -1) * 0.9; continue; }
      a.x = x1; a.z = z1; a.h = g1;
      if (!K.torus) { if (a.z < 0 && a.sec > 0) { a.sec--; a.z += CITY_W; } else if (a.z > CITY_W && a.sec < K.n - 1) { a.sec++; a.z -= CITY_W; } }
    }
    // into the mesh: nearest first, those within 200 m of the eye
    let c = 0;
    for (const a of A) {
      if (a.off || a.hidden || c >= CROWD_MAX) continue;
      const dxw = wrapD(a.x - walk.x, K.L), dzw = K.torus ? a.z - walk.z : (a.sec - walk.sec) * CITY_W + a.z - walk.z;
      if (dxw * dxw + dzw * dzw > CROWD_SHOW * CROWD_SHOW) continue;
      if (a.seat) _cm.copy(a.seat.m4);
      else { _cm.copy(K.frame(a)); _cm.multiply(_cr.makeRotationY(P / 2 - a.yaw)); }    // the figure faces +z; its heading is along x (yaw 0) or z
      _cm.multiply(_cs.makeScale(a.look.scale, a.look.scale, a.look.scale));
      const o = c * 32, L = a.look, pose = a.seat ? 2 : a.mode === 'stand' || a.v < 0.25 ? 1 : 0;
      D.set(_cm.elements, o);
      D[o + 16] = L.phase; D[o + 17] = L.rate * Math.max(0.6, a.v / 1.35); D[o + 18] = pose; D[o + 19] = a.seat && a.seat.stool ? 1 : 0;
      D[o + 20] = L.shirt.r; D[o + 21] = L.shirt.g; D[o + 22] = L.shirt.b;
      D[o + 24] = L.pants.r; D[o + 25] = L.pants.g; D[o + 26] = L.pants.b;
      D[o + 28] = L.skin.r; D[o + 29] = L.skin.g; D[o + 30] = L.skin.b;
      c++;
    }
    im.count = c;
    cr.tex.needsUpdate = true;
  }
  function crowdHide(built) { if (built && built.crowd) { built.crowd.hidden = true; built.crowd.mesh.visible = false; } }

  // Ponds: still water moves a little in the ventilation's breeze: small ripples bend the reflection
  // of the sky and the town (the reflections' cube picture) and the sun's glint; deep and dark where
  // you look straight down, a mirror at a low angle (Fresnel, from the standard material).
  function pondMat() {
    const m = mat({ color: 0xffffff, roughness: 0.04, metalness: 0 });
    m.onBeforeCompile = sh => {
      sh.uniforms.uRipT = crowdU;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vRipW;')
        .replace('#include <project_vertex>', `#include <project_vertex>
#ifdef USE_INSTANCING
  vRipW = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
  vRipW = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif`);
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vRipW;\nuniform float uRipT;')
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  {
    vec3 g = vec3(0.0), p = vRipW;
    vec3 k1 = vec3(0.83, 0.41, 0.38) * 2.3, k2 = vec3(-0.35, 0.72, 0.6) * 3.7, k3 = vec3(0.5, -0.6, 0.62) * 6.1, k4 = vec3(-0.7, -0.2, 0.68) * 9.3;
    g += k1 * cos(dot(p, k1) + uRipT * 1.3); g += k2 * cos(dot(p, k2) - uRipT * 1.9) * 0.7;
    g += k3 * cos(dot(p, k3) + uRipT * 2.6) * 0.45; g += k4 * cos(dot(p, k4) - uRipT * 3.4) * 0.3;
    vec3 gv = (viewMatrix * vec4(g * 0.0065, 0.0)).xyz;
    normal = normalize(normal - (gv - dot(gv, normal) * normal));
  }`);
    };
    m.customProgramCacheKey = () => 'pond';
    return reflective(glow(m));
  }
  // a fountain in the larger ponds: a jet and its falling sheet of spray, drawn with streaks that
  // run down the sheet
  const fountainMat = (() => {
    const m = new THREE.MeshStandardMaterial({ color: 0xe8f2f6, roughness: 0.2, metalness: 0, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide });
    m.onBeforeCompile = sh => {
      sh.uniforms.uRipT = crowdU;
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uRipT;')
        .replace('#include <dithering_fragment>', `#include <dithering_fragment>
#ifdef USE_UV
  float st = fract(vUv.y * 6.0 + uRipT * 2.2 + sin(vUv.x * 50.0) * 0.15);
  gl_FragColor.a *= 0.35 + 0.65 * smoothstep(0.2, 0.9, st);
#endif`);
    };
    m.customProgramCacheKey = () => 'fountain';
    m.map = null; m.defines = { USE_UV: '' };
    return glow(m);
  })();
  function fountainGeo() {
    const jet = new THREE.CylinderGeometry(0.04, 0.07, 2.4, 8, 1, true).translate(0, 1.2, 0);
    const pts = []; for (let i = 0; i <= 10; i++) { const u = i / 10; pts.push(new THREE.Vector2(0.06 + 0.95 * u, 2.4 - 2.55 * u * u)); }
    const sheet = new THREE.LatheGeometry(pts, 20);
    return mergeGeos([jet, sheet]);
  }
  function fountainsFor(built) {
    const m4s = [];
    if (design.torus) {
      for (const w of C6.water) if (w.kind === 'pond') { const [zc, lvl] = built.pondAt(w); m4s.push(t6Frame(w.x, zc, lvl - 0.1)); }
    } else {
      const d = built.drum, R = d.R;
      for (let sec = 0; sec < d.n; sec++) for (const op of strip(sec).ops) if (op.t === 'water' && op.k === 'e' && Math.min(op.rx, op.rz) > 3) {
        const lvl = groundAt(sec, op.x, op.z);
        m4s.push(lifeFrame(R, op.x / R, -d.len / 2 + sec * DR.section_length_m + op.z, R - 0.08 - lvl + 0.15));
      }
    }
    if (!m4s.length) return null;
    const im = new THREE.InstancedMesh(fountainGeo(), fountainMat, m4s.length);
    m4s.forEach((m4, i) => im.setMatrixAt(i, m4));
    im.castShadow = false; im.receiveShadow = false; im.computeBoundingSphere();
    built.spin.add(im);
    return im;
  }

  // ---- the water shield of design 6 in the optics: one layer, the glass side of the tube
  const _t6Tint = new THREE.Color(1, 1, 1), _t6TintAt = new THREE.Vector3(9, 9, 9);
  function t6SunTint(sunD) {                     // sunD: toward the Sun in the torus's frame, turned so it has no y
    if (!waterLayers.length) { _t6Tint.setRGB(1, 1, 1); _t6TintAt.set(9, 9, 9); return _t6Tint; }
    if (_t6TintAt.distanceToSquared(sunD) < 1e-5) return _t6Tint;
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < 24; i++) {
      const a = (i + 0.5) / 24 * 2 * P, c = Math.cos(a), s = Math.sin(a);
      if (c * sunD.x + s * sunD.y > 0.02) continue;         // the Sun under this part of the floor: the hull shades it
      for (const [h, z] of [[2, 5], [16, -18]]) {           // the valley floor and a terrace's front
        const rho = T6R - h, res = waterTraceJS([c * rho, s * rho, z], [sunD.x, sunD.y, sunD.z], 400);
        if (res.nIn < 0.5) continue;
        r += res.T[0]; g += res.T[1]; b += res.T[2]; n++;
      }
    }
    if (n) _t6Tint.setRGB(r / n, g / n, b / n);
    _t6TintAt.copy(sunD);
    return _t6Tint;
  }
  function torusWaterFrame(built, lit) {
    const SH = T6.shield, GS = T6.glass_side;
    if (built) for (const m of built.treeMeshes) m.castShadow = walk.on;   // trees and shrubs cast only while walking (from outside they are a few pixels)
    waterU.uExposure.value = renderer.toneMappingExposure;
    waterLayers.length = 0;
    const tl = build.on && build.torus ? build.tl : null;
    if (built && (!tl || build.t >= tl.tGlass))      // the water between the skins: the glass side only (from 30 degrees over the crown)
      waterLayers.push({ kind: 0, rc: T6RC, r: T6A, w: SH.skin_gap_m, z0: 0, span: 1, count: 1, rhoMin: 0, rhoMax: T6RC + T6A * Math.cos(T6GLASS0), zMin: 0 });
    uploadWaterLayers(SH, tl ? tl.waterFill(build.t) : 1);
    if (feat.water === false) waterU.uNL.value = 0;
    waterU.uClipZ.value = cutaway ? 0 : 1e9;
    waterU.uSpin.value.set(Math.cos(spinAngle), Math.sin(spinAngle));
    waterU.uSunW.value.copy(sunDir); waterU.uSunCol.value.copy(sun.color); waterU.uLit.value = lit;
    waterU.uReach.value = camera.position.length() + 3 * (T6R + 100);
    waterU.uEnv.value = envCube.texture; waterU.uEnvOn.value = feat.env ? 1 : 0;
    airU.value.set(450, 120);                    // the longest sight line inside the tube (it curves away); across the ring's hole, the air in two tubes
    _sunD.copy(sunDir).applyAxisAngle(zAxis, -spinAngle); _sunD.set(Math.hypot(_sunD.x, _sunD.y), 0, _sunD.z);
    inTintU.value.copy(t6SunTint(_sunD));
    // the cables along the skins every pane width round the ring, the joints every pane length across
    const cableD = 2 * Math.sqrt(GS.cables_cm2_per_m.meridional * 1e-4 * GS.pane_m[0] / P);   // one cable's diameter from its share of the cross-section
    waterU.uGrid2.value.set(Math.round(2 * P * T6RC / GS.pane_m[0]), P, Math.max(1, Math.round(2 * P * T6A / GS.pane_m[1])), 0);
    waterU.uGrid3.value.set(cableD / 2, (SH.cross_joint_m || 0.06) / 2);
    waterU.uCableIn.value.copy(inTintU.value).multiplyScalar(0.3 * bounceU.value);
    waterU.uCableOut.value.setScalar(0.3 * 0.5 * lit + 0.003);
    if (scene.fog) scene.fog.color.multiply(inTintU.value);
  }

  // ---- design 6 construction: 18 m Starships (assumed vehicle) at ten a day; the tube is built as
  // segments joined into one open tube round the ring, then the glass, the town, the collar, the
  // polyethylene; it is spun up before the air goes in (the shell model's rule), and the water is
  // pumped between the skins as it arrives. Each phase gets launches in proportion to its mass.
  const T6_PHASES = [
    ['hull', 'hull segments joined into one open tube', ['hull carbon (x1.5 stiffeners)', 'deck', 'catch berths (4 cradles, ballast)', 'joints and seals']],
    ['glass', 'glass skins, cell walls and cables', ['glass skins and frames', 'glass cell walls', 'glass-side cables']],
    ['town', 'the valley town, the terraces and the farm decks', ['town and farms: valley', 'town and farms: terraces', 'town and farms: farms', 'pumped heat loops in the shield']],
    ['collar', 'the solar collar and the radiator fins', ['solar collar', 'radiator fins']],
    ['pe', 'the polyethylene shield under the town', ['polyethylene under the town']],
    ['water', 'water between the glass skins', ['water over the glass', 'air']],
  ];
  // design 6's build budget beyond its parts (build_physics): spin-up of everything aboard, tug trips from
  // the nearest berth, berth trusses, and what free-floating berths would have cost instead
  const T6_BERTHS = 10;                         // one parking spot per launch of the day: the ten arrive within minutes
  function torusBerths() {                      // on short trusses beside the tube's flank, nose away from the ring
    return [...Array(T6_BERTHS).keys()].map(b => {
      const a = (b + 0.5) * 2 * P / T6_BERTHS, zs = b % 2 ? 1 : -1, rad = new THREE.Vector3(Math.cos(a), Math.sin(a), 0);
      const y = new THREE.Vector3(0, 0, zs), zd = rad.clone().negate(), x = new THREE.Vector3().crossVectors(y, zd);
      const at = rad.clone().multiplyScalar(T6RC).setZ(zs * (T6OUT + 12));      // the 18 m ship (drawn at twice V3's size) starts 12 m off the shield
      return { a, zs, rad, pose: new THREE.Matrix4().makeBasis(x, y, zd).setPosition(at).multiply(new THREE.Matrix4().makeScale(2, 2, 2)), at,
        bay: at.clone().addScaledVector(rad, -18).setZ(zs * (T6OUT + 12 + 2 * BAY_Y)),
        freeAt: rad.clone().multiplyScalar(T6R + 140).setZ(zs * 70) };          // where a free-floating berth would be, for the comparison
    });
  }
  let t6Budget = null;
  function torusBudget() {
    if (t6Budget) return t6Budget;
    const M = T6.masses_t, Z = T6.zones_deg, SH = T6.shield, deg = P / 180;
    // mean r^2 of a shell at distance rho from the tube's centre line, over the angles [a0, a1] (0 at the valley
    // floor, outermost), weighted by its area element (RC + rho cos phi)
    const shellR2 = (a0, a1, rho) => { let num = 0, den = 0; for (let k = 0; k < 360; k++) {
      const ph = (a0 + (a1 - a0) * (k + 0.5) / 360) * deg, r = T6RC + rho * Math.cos(ph); num += r * r * r; den += r; } return num / den; };
    const ALL = [-180, 180], GL = Z.glass, NOTGL = [-180, Z.glass[0]];
    const parts = [
      ['hull carbon (x1.5 stiffeners)', ALL, T6A], ['joints and seals', ALL, T6A], ['deck', Z.valley, T6A - 1], ['pumped heat loops in the shield', ALL, T6A + 2],
      ['glass skins and frames', GL, T6A + SH.skin_gap_m / 2], ['glass cell walls', GL, T6A + SH.skin_gap_m / 2], ['glass-side cables', GL, T6A + SH.skin_gap_m / 2],
      ['water over the glass', GL, T6A + SH.skin_gap_m / 2], ['polyethylene under the town', NOTGL, T6A + SH.polyethylene_m / 2],
      ['town and farms: valley', Z.valley, T6A - 8], ['town and farms: terraces', Z.terraces, T6A - 10], ['town and farms: farms', Z.farms, T6A - 15]];
    let I = 0, counted = 0;
    for (const [k, [a0, a1], rho] of parts) { I += M[k] * 1000 * shellR2(a0, a1, rho); counted += M[k]; }
    const cr = T6.solar_collar.inner_radius_m + T6.solar_collar.width_m / 2;      // the collar and the fins: a flat ring at the ends
    I += (M['solar collar'] + M['radiator fins']) * 1000 * cr * cr;
    I += M['catch berths (4 cradles, ballast)'] * 1000 * T6.rim_berths.cradle_radius_m ** 2;
    I += M.air * 1000 * (T6RC * T6RC + T6A * T6A / 4);                          // a full disc of air
    counted += M['solar collar'] + M['radiator fins'] + M['catch berths (4 cradles, ballast)'] + M.air;
    const spin = spinUpKg(I, T6R, T6W);
    // tugs: every tonne carried in 25 t trips from the nearest berth to a point on the tube, and back empty
    const berths = torusBerths(), trip = BP.tug_trip_t * 1000, B0 = berths[0], half = P / T6_BERTHS;
    let perTrip = 0, n = 0;
    for (let i = 0; i < 24; i++) for (let j = 0; j < 24; j++) {
      const a = B0.a - half + 2 * half * (i + 0.5) / 24, ph = (-180 + 360 * (j + 0.5) / 24) * deg, rr = T6RC + T6OUT * Math.cos(ph);
      const tgt = new THREE.Vector3(Math.cos(a) * rr, Math.sin(a) * rr, T6OUT * Math.sin(ph) * B0.zs * -1);
      perTrip += rocket(TUG.dry + trip, legDv(B0.bay, tgt, 0.45, DFINAL + DBERTH), TUG.isp) + rocket(TUG.dry, legDv(tgt, B0.bay, 0.9), TUG.isp); n++;
    }
    perTrip /= n;
    const trips = Math.ceil((T6.total_t - M.air) * 1000 / trip), tug = trips * perTrip;
    const truss = T6_BERTHS * BP.berth_truss_t * 1000, propKg = spin + tug, pack = T6.launch_payload_t * 1000;
    const shipKg = (4 * SHIP.dry_t + T6.launch_payload_t) * 1000;                // the 18 m ship assumed at four times V3's dry mass, loaded
    const freePerHour = berths.reduce((s, B) => s + rocket(shipKg, tideAcc(B.freeAt) * 3600, BP.starship_rcs_isp_s), 0) / berths.length;
    const launches = Math.ceil(propKg / pack) + Math.ceil(truss / pack);
    const V18 = LAUNCH.vehicles.starship_18m, cost = {};
    for (const sc of Object.keys(COSTS.scenarios)) cost[sc] = launches * V18.launch_usd[sc] + propKg * COSTS.scenarios[sc].propellant_ground_usd_per_kg
      + truss * T6.structure_usd_per_kg[sc];
    t6Budget = { I, counted, spin, tug, trips, perTrip, truss, freePerHour, propKg, launches, cost };
    return t6Budget;
  }
  function makeTorusTimeline() {
    const budget = torusBudget();
    const N = T6.launches.starship_18m + budget.launches, per = T6.launches_per_day, ARR = 5 * 3600;   // insertion and phasing: about 5 h from liftoff to the ring
    const arr = new Float64Array(N);
    for (let k = 0, day = 0; k < N; day++) for (let j = 0; j < per && k < N; j++) if (hash01(day + 6006, j) >= 0.2) arr[k++] = day * 86400 + 6 * 3600 + j * 60 + ARR;
    const total_t = T6_PHASES.reduce((s, [, , ks]) => s + ks.reduce((a, k) => a + (T6.masses_t[k] || 0), 0), 0);
    let cum = 0;
    const ph = T6_PHASES.map(([key, label, ks]) => { const m = ks.reduce((a, k) => a + (T6.masses_t[k] || 0), 0), L0 = Math.round(N * cum / total_t);
      cum += m; return { key, label, mass: m, L0, L1: Math.round(N * cum / total_t) }; });
    const P_ = Object.fromEntries(ph.map(p => [p.key, p]));
    const done = t => { let lo = 0, hi = N; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] <= t) lo = m + 1; else hi = m; } return lo; };
    const frac = (key, t) => { const p = P_[key], n = done(t); return clamp01((n - p.L0) / Math.max(1, p.L1 - p.L0)); };
    const tGlass = arr[Math.max(0, P_.glass.L1 - 1)], tSpin = arr[Math.max(0, P_.pe.L1 - 1)] + 3600, tLeak = tSpin + DSPINUP, tPress = tLeak + LEAKTEST;
    const tLast = arr[N - 1], total = Math.max(tLast, tPress + PRESSURISE) + PLANT;
    const pr = sc => T6.costs_usd[sc].total_18m + budget.cost[sc];
    // drag on what is there: the hull goes round the ring first (side on, the ring's width by the tube's); each
    // arrival adds its payload; the arriving ships reboost the ring when it has sunk too far
    const dr = dragOfDesign('drum6'), alt = makeAltitude(0, 0), pay = T6.launch_payload_t * 1000;
    let reboostKg = 0;
    for (let k = 0; k < N; k++) {
      const hullF = clamp01((k + 1 - P_.hull.L0) / Math.max(1, P_.hull.L1 - P_.hull.L0));
      alt.setBody(arr[k], dr.area * hullF, (k + 1) * pay);
      const b = alt.reboostIfLow(arr[k], (k + 1) * pay + 4 * SHIP.dry_t * 1000);
      if (b) reboostKg += b.kg;
    }
    // the joining front: crawler robots pin and bolt each fresh hull segment and test it under a hood; the front
    // trails the placing by the time one panel takes (sim/joints.py), as an angle round the ring
    const hullS = Math.max(1, arr[Math.max(0, P_.hull.L1 - 1)] - arr[P_.hull.L0]);
    const seamLag = Math.max(0.004, 2 * P * (T6.joints ? T6.joints.join_s_per_hull_panel : 7200) / hullS);
    return { torus: true, N, arr, ph, P: P_, done, frac, tGlass, tSpin, tLeak, tPress, tLast, total, cal: t => t, holds: [], costEv: [], seamLag,
      alt, budget, reboostKg,
      waterFill: t => t < tPress ? 0 : frac('water', t),
      propAt: t => budget.tug * Math.min(1, done(t) / N) + budget.spin * clamp01((t - tSpin) / DSPINUP),
      cost: (t, sc) => pr(sc) * Math.min(1, done(t) / N) };
  }
  function setupTorusBuild() {
    const built = builtCache.drum6;
    if (!built.buildRoot) {
      const root = new THREE.Group();
      built.ships = [...Array(T6_BERTHS).keys()].map(() => { const S1 = buildMergedShip(); root.add(S1.ship); return S1; });
      built.tugs = [...Array(T6_BERTHS).keys()].map(() => { const T = buildSimpleTug(); root.add(T.g); return T; });
      built.berths = torusBerths();             // on trusses beside the tube, alternately on its two sides
      // the seam being joined: a ring round the tube's cross-section at the joining front (amber), and the one
      // behind it under its leak test (green); crawler robots as points on the amber ring
      const loop = col => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(3 * 65), 3));
        const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: col, toneMapped: false, depthTest: false })); l.frustumCulled = false; l.renderOrder = 20; root.add(l); return l; };
      const bg = new THREE.BufferGeometry(); bg.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(3 * 6), 3));
      const bots = new THREE.Points(bg, new THREE.PointsMaterial({ color: 0xffc24a, size: 5, sizeAttenuation: false, toneMapped: false, depthTest: false }));
      bots.frustumCulled = false; bots.renderOrder = 20; root.add(bots);
      built.seamFx = { join: loop(0xffc24a), test: loop(0x3ad16a), bots };
      built.group.add(root);
      built.buildRoot = root;
      // what construction reveals: draw ranges of the meshes built round the ring, counts of the instanced kits
      for (const r of built.reveal) r.full = r.kind === 'range' ? r.o.geometry.index.count : r.o.count;
    }
    built.buildRoot.visible = true;
    build.key = 'drum6'; build.drum = false; build.torus = true; build.tl = makeTorusTimeline();
    slider.max = String(Math.ceil(build.tl.total / 10));
  }
  function torusFinish(built) {                  // every part in place again
    for (const r of built.reveal) { if (r.kind === 'range') r.o.geometry.setDrawRange(0, Infinity); else r.o.count = r.full ?? r.o.count; }
    if (built.glassBuild) built.glassBuild.visible = false;
    if (built.carbon) built.carbon.visible = false;
    built.person.visible = true;
    if (built.buildRoot) built.buildRoot.visible = false;
  }
  function torusStateAt(t) {
    const tl = build.tl, built = builtCache.drum6;
    const upTo = (xs, xMax) => { let lo = 0, hi = xs.length; while (lo < hi) { const m = (lo + hi) >> 1; if (xs[m] <= xMax) lo = m + 1; else hi = m; } return lo; };
    const plantU = clamp01((t - tl.tPress - PRESSURISE) / PLANT);
    for (const r of built.reveal) {
      const u = r.phase === 'plant' ? plantU : tl.frac(r.phase, t);
      if (r.kind === 'range') { r.o.geometry.setDrawRange(0, Math.floor(r.full * u / 6) * 6); r.o.visible = u > 0; }
      else r.o.count = upTo(r.o.userData.xs, u * T6L);
    }
    built.glassBuild.visible = t < tl.tGlass;
    built.person.visible = t >= tl.tPress + PRESSURISE;
    { const u = (t - tl.tSpin) / DSPINUP;
      ringSpin.rotation.z = spinAngle = t < tl.tSpin ? 0 : u < 1 ? T6W * DSPINUP * u * u / 2 : T6W * DSPINUP / 2 + T6W * (t - tl.tSpin - DSPINUP); }
    // Starships: each arrives from its own launch, parks off the ring for 6 hours while the tugs unload it, and leaves
    const STAY = 6 * 3600, FLY = 1800;
    built.ships.forEach(S1 => { S1.ship.visible = false; S1.plume.visible = false; });
    const n = tl.done(t + FLY);
    let parked = 0;
    for (let k = Math.max(0, n - 40); k < n; k++) {
      const ta = tl.arr[k], b = k % T6_BERTHS, B = built.berths[b], S1 = built.ships[b];
      if (t < ta - FLY || t > ta + STAY + FLY || S1.ship.visible) continue;
      const u = t < ta ? (ta - t) / FLY : t > ta + STAY ? (t - ta - STAY) / FLY : 0;   // 1 far away, 0 parked
      const away = B.at.clone().addScaledVector(B.rad, 2500 * u * u).setZ(B.at.z + 400 * u * u * B.zs);
      S1.ship.matrix.copy(B.pose).setPosition(away);
      S1.ship.visible = true;
      S1.plume.visible = u > 0.02 && u < 0.6; S1.plume.material.opacity = 0.7;
      const open = t >= ta && t <= ta + STAY ? 1 : 0;
      S1.doors.forEach(dd => { dd.pivot.rotation.y = dd.side * 2.0 * open; });
      if (!u) parked++;
    }
    // tugs: from the parked ships to where the work is, and back
    const cur = tl.ph.find(p => tl.frac(p.key, t) < 1 && tl.done(t) >= p.L0) || null;
    const front = cur ? tl.frac(cur.key, t) * 2 * P : 0;
    built.tugs.forEach((T, k) => {
      const B = built.berths[k], s = (t / 2400 + k / T6_BERTHS) % 1, go = s < 0.5 ? s * 2 : 2 - s * 2;
      const tgt = new THREE.Vector3(Math.cos(front + k * 0.05) * (T6R + 8), Math.sin(front + k * 0.05) * (T6R + 8), (k % 2 ? 1 : -1) * 20);
      const pos = bezier(B.bay, new THREE.Vector3().addVectors(B.bay, tgt).multiplyScalar(0.5).setZ(B.zs * 90), tgt, ease(go));
      T.g.visible = !!cur && t < tl.tSpin;
      T.g.position.copy(pos); T.g.up.set(0, 0, 1); T.g.lookAt(go > 0.5 ? tgt : B.bay); T.g.rotateX(-P / 2);
      T.nav.forEach(n2 => { n2.visible = (performance.now() % 1500) < 250; });
    });
    // the joining front on the hull, while the hull goes round
    { const F = built.seamFx, onHull = cur && cur.key === 'hull' && t < tl.tSpin, r = T6A + 0.6;
      F.join.visible = F.test.visible = F.bots.visible = !!onHull;
      if (onHull) {
        const ring = (L, phi) => { const a = L.geometry.attributes.position.array;
          for (let i = 0; i <= 64; i++) { const th = 2 * P * i / 64, rr = T6RC + r * Math.cos(th); a[3 * i] = Math.cos(phi) * rr; a[3 * i + 1] = Math.sin(phi) * rr; a[3 * i + 2] = r * Math.sin(th); }
          L.geometry.attributes.position.needsUpdate = true; };
        const phi = Math.max(0, front - tl.seamLag);
        ring(F.join, phi); ring(F.test, Math.max(0, phi - tl.seamLag));
        const b = F.bots.geometry.attributes.position.array, sweep = (t / 900) % 1;
        for (let i = 0; i < 6; i++) { const th = 2 * P * ((i + sweep) / 6), rr = T6RC + r * Math.cos(th); b[3 * i] = Math.cos(phi) * rr; b[3 * i + 1] = Math.sin(phi) * rr; b[3 * i + 2] = r * Math.sin(th); }
        F.bots.geometry.attributes.position.needsUpdate = true;
      } }
    // label
    const launched = tl.done(t);
    let phase;
    if (t >= tl.total) phase = `complete: ${fmt(T6.people, 0)} people, ${T6.gravity_g} g at ${fmt(T6.spin_rpm, 2)} rpm, one open tube`;
    else if (t >= tl.tPress + PRESSURISE && t >= tl.tLast) phase = `planting trees and sowing lawns ${Math.round(plantU * 100)} %`;
    else if (t >= tl.tPress && t < tl.tPress + PRESSURISE) phase = `letting the air in to ${T6.atmosphere_kpa} kPa (spun up first, so the shell stays in tension)`;
    else if (t >= tl.tLeak && t < tl.tPress) phase = `whole-tube leak test at a tenth of cabin pressure, 24 h`;
    else if (t >= tl.tSpin && t < tl.tPress) phase = `spinning up to ${fmt(T6.spin_rpm, 2)} rpm before the air goes in`;
    else { const p = cur || tl.ph[tl.ph.length - 1]; phase = `${p.label} ${Math.round(100 * tl.frac(p.key, t))} %${p.key === 'water' && t >= tl.tPress ? ' (pumped in as it arrives)' : ''}`
      + (p.key === 'hull' ? ' (each segment clamped, then pinned through fibre loops round the ring, bolted across and leak-tested under a hood by crawler robots: the amber ring is the seam being joined, the green one under test)'
        : p.key === 'glass' ? ' (panes set on silicone gaskets under clamp plates; cables pinned in their sockets)' : ''); }
    const head = t < tl.tLast ? `Launch ${fmt(launched, 0)} of ${fmt(tl.N, 0)} · ${parked} Starship${parked === 1 ? '' : 's'} at the ring (18 m Starship, an assumed vehicle: ${T6.launch_payload_t} t a launch, ${T6.launches_per_day} a day)` : 'Torus, 600 m';
    build.fuel = null; build.shipProp = null;
    return `${head} · ${phase} · ${fmtUTC(t)} · ${fmt(tl.alt.at(t) / 1000, 2)} km${dragNote(tl.alt, t)} · ${propNote(tl.propAt(t))}`;
  }

  // ---------- lights ----------
  const SUN_WHITE = new THREE.Color(0xfff5e8), SUN_RED = new THREE.Color(0xff6a2a);
  const sun = new THREE.DirectionalLight(0xfff5e8, 3.4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -12, right: 12, top: 12, bottom: -12, near: 1, far: 120 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  scene.add(sun, sun.target);
  // The far shadow map (walking only): the same Sun, its light used beyond about 35 m from the eye
  // (see the lights patch at the top). It covers 700 m x 700 m round the walker at about 0.34 m a
  // texel, and only the town's simple stand-ins are drawn into it (houses and halls as blocks, trees
  // as one crown each, made with the level of detail): the Sun is never more than 32 degrees above
  // the floor here, so a house throws a shadow 10 to 50 m long, and those long shadows across lawns
  // and streets are what the town looked flat without. The near map, 45 m round the walker, keeps
  // the real geometry; the stand-ins are kept out of it, and everything else out of this one.
  const FAR_HALF = 350, FAR_DIST = 900;
  const farSun = new THREE.DirectionalLight(0xfff5e8, 3.4);
  farSun.castShadow = true; farSun.visible = false;
  farSun.shadow.mapSize.set(2048, 2048);
  Object.assign(farSun.shadow.camera, { left: -FAR_HALF, right: FAR_HALF, top: FAR_HALF, bottom: -FAR_HALF, near: 1, far: 2 * FAR_DIST });
  farSun.shadow.bias = -0.0006;
  farSun.shadow.normalBias = 0.45;
  scene.add(farSun, farSun.target);
  let farFrame = 0;
  // which shadow map an object is drawn into: a stand-in (userData.farCast) only into the far one,
  // everything else only into the near one; done by drawing nothing (a zero draw range) for the rest
  const _skip = { geo: null, n: 0 };
  THREE.Mesh.prototype.onBeforeShadow = function (r, o, cam, shadowCam, geo) {
    if ((shadowCam === farSun.shadow.camera) !== !!this.userData.farCast) { _skip.geo = geo; _skip.n = geo.drawRange.count; geo.drawRange.count = 0; }
  };
  THREE.Mesh.prototype.onAfterShadow = function (r, o, cam, shadowCam, geo) {
    if (_skip.geo === geo) { geo.drawRange.count = _skip.n; _skip.geo = null; }
  };
  const earthshine = new THREE.HemisphereLight(0x000000, 0x5d7fa8, 0.5);
  scene.add(earthshine);
  // Night fill: in Earth's shadow real hardware is lit only by its own lights and
  // starlight; a soft cool fill keeps shapes readable while it still reads as night.
  const nightFill = new THREE.AmbientLight(0x8fa6c8, 0.03);
  scene.add(nightFill);

  // ---------- reflections: a small picture of the surroundings ----------
  // Shiny surfaces (metal, solar cells, glass, house windows, ponds) mirror what is round them: a
  // cube picture of the surroundings, 32 pixels a side, taken where the camera is (the walker's eye
  // in the drum, the station's middle from outside), one face a frame, then blurred for every
  // roughness (three.js PMREM). From outside it holds the Earth, the stars and the Sun; walking, also
  // the town round about, as its simple level-of-detail ground, blocks and tree crowns, lit by the
  // Sun (the Sun's own glint comes from the sunlight itself, as with every light). Inside the air the water's colour is then applied to it like to all light in the town
  // (inAir). Only the mirror part is used: what a rough surface gets from round about stays the
  // town's bounce light, so nothing is lit twice.
  const ENV_LAYER = 7, ENV_SIZE = 64;
  const envCube = new THREE.WebGLCubeRenderTarget(ENV_SIZE, { type: THREE.HalfFloatType, generateMipmaps: false });
  const envBgCam = new THREE.CubeCamera(1e4, 4e8, envCube), envNearCam = new THREE.CubeCamera(0.3, 4000, envCube);
  for (const cc of [envBgCam, envNearCam]) { cc.coordinateSystem = renderer.coordinateSystem; cc.updateCoordinateSystem(); }
  envNearCam.children.forEach(c => c.layers.set(ENV_LAYER));
  [sun, earthshine, nightFill].forEach(l => l.layers.enable(ENV_LAYER));
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envPM = pmrem.fromCubemap(envCube.texture);
  const envState = { face: 0 }, feat = { far: true, env: true, farEvery: 1 };     // feat: switches for checks (window.__stationPerf.feat)
  const _envAt = new THREE.Vector3();
  function envFrame() {
    const f = envState.face, inside = walk.on && !!walk.eye && !!(design.drum || design.torus);
    const pos = inside ? walk.eye : _envAt.set(0, 0, 0);
    envBgCam.position.copy(pos); envBgCam.updateMatrixWorld(true);
    if (inside && waterLayers.length && waterReady.on) {   // walking under the vault: the surroundings as seen through the water
      envNearCam.position.copy(pos); envNearCam.updateMatrixWorld(true);
      envFaceThroughWater(envCube, f, envBgCam.children[f], envNearCam.children[f]);
    } else {
      renderer.setRenderTarget(envCube, f);
      renderer.clear();
      renderer.render(bg, envBgCam.children[f]);
      if (inside) {
        envNearCam.position.copy(pos); envNearCam.updateMatrixWorld(true);
        renderer.clearDepth();
        renderer.render(scene, envNearCam.children[f]);
      }
    }
    renderer.setRenderTarget(null);
    envState.face = (f + 1) % 6;
    if (envState.face === 0) pmrem.fromCubemap(envCube.texture, envPM);
  }
  // a shiny material takes its mirror image from the cube (not the diffuse light from round about)
  function reflective(m) {
    m.envMap = envPM.texture;
    const prev = m.onBeforeCompile, key = m.customProgramCacheKey;
    m.onBeforeCompile = (sh, r) => {
      prev.call(m, sh, r);
      sh.fragmentShader = sh.fragmentShader.replace('#include <lights_fragment_maps>',
        THREE.ShaderChunk.lights_fragment_maps.replace('iblIrradiance += getIBLIrradiance( geometryNormal );', ''));
    };
    m.customProgramCacheKey = () => key.call(m) + '+mirror';
    return m;
  }
  // every material in a design that is metal or smooth gets it (the vault's water skins have their own optics)
  function addReflections(root) {
    root.traverse(o => {
      if (!o.isMesh) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (!m || !m.isMeshStandardMaterial || m.userData.mirror !== undefined) continue;
        m.userData.mirror = !m.userData.noMirror && (!m.transparent || !!m.userData.mirrorGlass) && (m.metalness >= 0.3 || m.roughness <= 0.3 || !!m.userData.windows);
        if (m.userData.mirror) reflective(m);
      }
    });
  }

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
    return { texture: rt.texture, steps, compile: () => compileInto(rt, s, cam.children[0]) };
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
        vec3 col = surf * (diffuse * 1.5 + 0.03);   // a faint night side, as the eye sees it under starlight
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
  onOrbit(() => earthPivot.position.set(0, -A, 0));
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
    // (not in the reflections' picture: 1.6 pixels a star on a 32 pixel cube face filled it with noise)
    const stars = new THREE.Points(g, new THREE.PointsMaterial({
      size: 1.6, sizeAttenuation: false, vertexColors: true, depthWrite: false, toneMapped: false }));
    stars.layers.set(1); bg.add(stars);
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
    if (walk.on) {                             // walking: drag to look (or click to capture the mouse)
      walk.yaw += (e.clientX - px) * 0.004;
      walk.pitch = THREE.MathUtils.clamp(walk.pitch - (e.clientY - py) * 0.004, -1.4, 1.4);
      return;
    }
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
    if (walk.on) return;                       // walking uses the arrow keys itself
    const k = { ArrowLeft: () => view.az += 0.08, ArrowRight: () => view.az -= 0.08,
      ArrowUp: () => view.el = Math.min(1.5, view.el + 0.08), ArrowDown: () => view.el = Math.max(-1.5, view.el - 0.08),
      '+': () => zoom(0.9), '-': () => zoom(1.1) }[e.key];
    if (k) { k(); e.preventDefault(); }
  });

  // ---------- UI ----------
  let warp = 60, cutaway = false, paused = false, driftT = 0;   // one speed for everything: orbit and construction playback
  const btnPause = document.getElementById('btn-pause');
  function setPaused(p) {
    paused = p;
    btnPause.setAttribute('aria-pressed', String(p));
    btnPause.textContent = p ? 'Play' : 'Pause';
    srEl.textContent = p ? 'Paused' : 'Playing';
  }
  btnPause.addEventListener('click', () => setPaused(!paused));
  window.addEventListener('keydown', e => {
    if (e.key !== ' ' || (e.target.closest && e.target.closest('button, input, a')) || walk.on) return;   // Space on a focused button keeps its own meaning; walking, it jumps
    e.preventDefault();
    setPaused(!paused);
  });
  const warpBtns = [...document.querySelectorAll('[data-warp]')];
  function setWarp(w) { warp = w; warpBtns.forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.warp === w))); }
  warpBtns.forEach(b => b.addEventListener('click', () => setWarp(walk.on ? 1 : +b.dataset.warp)));   // walking is always real time
  setWarp(1);                                   // the page opens in real time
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
    ring: { title: 'Gravity ring with corner nodes', status: RING.status, rg: RG,
      view: { r: 340, az: 0.5, el: 0.55 }, shadowHalf: 86, shadowDist: 220, build: () => buildRing(RG) },
    drum: { title: 'Gravity drum', status: DRUM.status, drum: true, orbit: 'sso', extent: 1600,
      view: { r: 1150, az: 0.55, el: 0.32 }, shadowHalf: 300, shadowDist: 800, build: () => buildDrum(drumSections) },
    drum5: { title: 'Gravity drum, 1 rpm', status: DRUM5.status, drum: true, orbit: 'sso', extent: 4400,
      view: { r: 3300, az: 0.55, el: 0.32 }, shadowHalf: 850, shadowDist: 2000, build: () => buildDrum(drumSections) },
    drum6: { title: 'Torus, 600 m', status: DRUM6.status, torus: true, orbit: 'sso', extent: 1700,
      view: { r: 1150, az: 0.55, el: 0.45 }, shadowHalf: 430, shadowDist: 900, build: () => buildTorus() },
    ring2: { title: 'Gravity ring, tilted ports', status: '24 modules docked straight to each other, no corner nodes', rg: RG3,
      view: { r: 300, az: 0.5, el: 0.55 }, shadowHalf: 74, shadowDist: 200, build: () => buildRing(RG3) },
  };
  function prebuildRing() {
    for (const k of ['ring', 'ring2']) {
      if (!builtCache[k]) builtCache[k] = DESIGNS[k].build();
      { const prev = renderer.getRenderTarget(); renderer.setRenderTarget(sceneTarget());   // (into the scene's target: see compileInto)
        try { renderer.compileAsync(builtCache[k].group, camera, scene).catch(() => {}); } finally { renderer.setRenderTarget(prev); } }
    }
  }
  function cabinLight() { interiorLight.intensity = design === DESIGNS.module ? (cutaway ? 30 : 12) : 0; }
  function selectDesign(key) {
    if (build.on) setBuild(false, false);
    if (walk.on) setWalk(false);
    designKey = key;
    design = DESIGNS[key];
    setOrbit(design.orbit || 'leo');
    if (design.drum) {
      useDrum(key);
      if (key !== lastDrumKey) { lastDrumKey = key; drumSections = DR.default_sections ?? DR.sections_options[0]; }   // each drum opens with its own default
      if (!DR.sections_options.includes(drumSections)) drumSections = DR.sections_options[0];
      secBtns.forEach(b => { b.hidden = !DR.sections_options.includes(+b.dataset.sections); b.setAttribute('aria-pressed', String(+b.dataset.sections === drumSections)); });
      if (builtCache[key] && builtCache[key].drum.n !== drumSections) builtCache[key] = null;
    }
    const built = builtCache[key] || (builtCache[key] = design.build());
    stationRoot.clear();
    stationRoot.add(built.group);
    addReflections(scene);
    if ((design.drum || design.torus) && !built.walkWarm) { perf.walkWarm = false; if (perf.firstFrameMs) setTimeout(() => warmWalk(built), 0); }
    ringSpin = built.spin;
    DEFAULT_VIEW = { ...design.view };
    Object.assign(view, DEFAULT_VIEW);
    const sc = sun.shadow.camera, h = design.shadowHalf;
    Object.assign(sc, { left: -h, right: h, top: h, bottom: -h, near: 1, far: design.shadowDist * 2 });
    sc.updateProjectionMatrix();
    sun.shadow.normalBias = design.drum || design.torus ? 0.6 : 0.02;
    sun.shadow.bias = design.drum || design.torus ? -0.002 : -0.0004;
    titleEl.textContent = design.title;
    statusText = design.status;
    if (!bakeSteps.length) statusLine.textContent = statusText;
    btnEnv.hidden = key !== 'module';
    btnBuild.hidden = key === 'none';
    if (key !== 'module') { envelope.visible = false; btnEnv.setAttribute('aria-pressed', 'false'); }
    spinGroup.hidden = !DESIGNS[key].rg && !DESIGNS[key].drum;
    spinGroup.querySelectorAll('[data-rpm]').forEach(b => { b.hidden = !!DESIGNS[key].drum; });
    sectionsGroup.hidden = !DESIGNS[key].drum && !DESIGNS[key].torus;
    if (DESIGNS[key].torus) secBtns.forEach(b => { b.hidden = true; });   // one open tube: no sections to choose
    sectionsGroup.querySelector('.label').hidden = !!DESIGNS[key].torus;
    if (dock.on) setDock(false);
    if (btnDock) btnDock.hidden = !(DESIGNS[key].drum && DRUM_KITS[key] && DRUM_KITS[key].DR.rim_berths);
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
  const sectionsGroup = document.getElementById('sections-group');
  const secBtns = [...document.querySelectorAll('[data-sections]')];
  function setSections(n) {
    drumSections = n;
    secBtns.forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.sections === n)));
    secBtns.forEach(b => { b.hidden = !DR.sections_options.includes(+b.dataset.sections); });
    if (builtCache[DKEY] && builtCache[DKEY].drum.n !== n) {
      builtCache[DKEY] = null;
      if (design && design.drum) { const r = ride; selectDesign(DKEY); if (r) setRide(true); }
    }
  }
  secBtns.forEach(b => b.addEventListener('click', () => setSections(+b.dataset.sections)));
  const rpmBtns = [...document.querySelectorAll('[data-rpm]')];
  // Ride along: the camera turns with the ring and looks at the first module,
  // with "up" toward the hub, so the standing crew member is upright on screen.
  let ride = false, viewBeforeRide = null;
  const btnRide = document.getElementById('btn-ride');
  function setRide(on) {
    if (on === ride) return;
    ride = on;
    btnRide.setAttribute('aria-pressed', String(on));
    if (on) { viewBeforeRide = { ...view }; Object.assign(view, design.drum ? { r: 2, az: 0, el: 0.12 } : { r: 16, az: 0.35, el: 0.12 }); }
    else { if (viewBeforeRide) Object.assign(view, viewBeforeRide); camera.up.set(0, 1, 0); }
  }
  btnRide.addEventListener('click', () => setRide(!ride));
  // ---------- walk: first person on the drum floor ----------
  // You stand 1.7 m tall on the city floor and turn with the drum: "down" is
  // outward, away from the axis, so the street curves up ahead and the far
  // side of the city hangs overhead. W/A/S/D or the arrow keys walk (Shift
  // runs), the mouse looks around (click to capture it), Escape stops.
  // Houses, halls, lift shafts and tree trunks block the way, and so does
  // the vault where it comes down to the floor at the section edges.
  const walk = { on: false, x: 0, z: 44, sec: 0, yaw: 0, pitch: 0, keys: new Set(), place: '', saidAt: 0, locked: false };
  let viewBeforeWalk = null;
  const btnWalk = document.getElementById('btn-walk');
  // A person 1.75 m tall, eyes at 1.65 m. Walking 1.35 m/s at about 1.9 steps
  // a second, Shift jogs at 3.8 m/s (about 2.7 steps a second); speeding up
  // takes about 1.2 s and stopping about 0.6 s, never instantly. The head bobs
  // a little with each step, more when jogging (B turns it off). A jump leaves
  // the ground at 2.4 m/s: about 0.29 m in 1 g, 0.39 m in 0.75 g; you keep the
  // speed you had and cannot steer in the air. Everything here runs on real
  // time (the frame's own seconds), never on the time warp.
  const EYE = 1.65, WALK_V = 1.35, RUN_V = 3.8, JUMP_V = 2.4, WALK_FOV = 62, LOOK = 0.0018;
  const ACC_T = 1.2, DECEL = 2.4, STEP_UP = 0.25, STEP_DOWN = 0.35;
  function walkBuilt() { return !design ? null : design.torus ? builtCache.drum6 || null : design.drum ? builtCache[DKEY] || null : null; }
  function walkPlace(x, z) {                   // what is here: the zone and the neighbourhood, for the screen reader
    if (design && design.torus) return t6Place(x);
    const C = cityLayout(walk.sec), k = C.cellAt(((x % CITY_L) + CITY_L) % CITY_L, z), zi = C.zoneOf[k];
    const type = CITY_TYPES[C.grid[k]], nb = Math.floor((((x % CITY_L) + CITY_L) % CITY_L) / CITY_NB) + 1;
    const lv = C.lvl[k], f = lv >= 2000 ? 'on a ramp' : lv >= 1000 ? 'on steps' : '';
    const what = (zi >= 0 ? C.S.ops[zi].n : CT.types[type].label.replace(/ \(.*\)$/, '')) + (f ? `, ${f}` : '');
    const extra = type === 'view' ? `: glass underfoot, 5 cm thick on steel beams; you look straight down into space and the Earth goes by every ${fmt(60 / DR.spin_rpm, 0)} seconds. At the edge you see the layers: 25 cm of growing medium, the 2 cm deck and the ${fmt(DR.hull.outer_kg_m2 / 1.5 / 16, 0)} cm hull` : '';
    return `${what}${extra}, neighbourhood ${nb}${builtCache[DKEY] && builtCache[DKEY].drum.n > 1 ? `, section ${walk.sec + 1}` : ''}`;
  }
  function walkBlocked(x, z, sec = walk.sec) {
    if (design && design.torus) return t6Blocked(x, z);
    const n = builtCache[DKEY] ? builtCache[DKEY].drum.n : 1;
    if (DV.spans_drum) {                                       // one vault over the whole drum: walk on into the next section
      if (z < 0 && sec > 0) return walkBlocked(x, z + CITY_W, sec - 1);
      if (z > CITY_W && sec < n - 1) return walkBlocked(x, z - CITY_W, sec + 1);
    }
    if ((z < 1.0 && (!DV.spans_drum || sec === 0)) || (z > CITY_W - 1.0 && (!DV.spans_drum || sec === n - 1))) return true;   // the vault meets the floor here
    const C = cityLayout(sec);
    return C.blocked[C.cellAt(((x % CITY_L) + CITY_L) % CITY_L, z)] === 1;
  }
  // the ground under a point, across section joints too
  function walkGround(x, z, sec = walk.sec) {
    if (design && design.torus) return t6Floor(z);
    if (z < 0 && sec > 0) return groundAt(sec - 1, x, z + CITY_W);
    if (z > CITY_W && sec < (builtCache[DKEY] ? builtCache[DKEY].drum.n : 1) - 1) return groundAt(sec + 1, x, z - CITY_W);
    return groundAt(sec, x, Math.min(CITY_W, Math.max(0, z)));
  }
  function setWalk(on) {
    if (on === walk.on) return;
    if (on && !walkBuilt()) return;
    if (!on) crowdHide(walkBuilt());
    if (on) {
      if (build.on) setBuild(false);
      setRide(false);
      viewBeforeWalk = { ...view };
      setWarp(1);                              // strictly real time: the true spin, 1.4 m/s, the sky at its true pace
      camera.fov = WALK_FOV; camera.updateProjectionMatrix();   // a human field of view: wider feels like running, narrower like a telescope
      const x0 = CITY_L * 0.7475, z0 = CT.promenade ? CITY_W / 2 + CT.promenade.reduce((v, [k, a, p]) => v + a * Math.sin(2 * P * k * x0 / CITY_L + p), 0) + 6 : 44;   // on the promenade path, beside the tree lawn
      Object.assign(walk, { x: x0, z: z0, sec: 0, yaw: 0, pitch: 0.05, place: '', h: 0, vh: 0, vx: 0, vz: 0, air: false, phase: 0, bobY: 0, bobX: 0 });   // on the promenade, facing along it
      if (design.torus) [walk.x, walk.z] = t6WalkStart();
      walk.g = walkGround(walk.x, walk.z);
      view.r = 2;
    } else {
      if (document.pointerLockElement === canvas) document.exitPointerLock();
      if (viewBeforeWalk) Object.assign(view, viewBeforeWalk);
      camera.up.set(0, 1, 0);
      camera.fov = 45; camera.updateProjectionMatrix();
      walk.keys.clear();
    }
    walk.on = on;
    if (design.drum && builtCache[DKEY]) { const b = builtCache[DKEY]; b.frameCast.castShadow = on; b.frameCast.count = on ? b.parts.vault.meshes[1].count : 0; }   // the pane frames cast thin shadows while walking
    // inside the air: a faint haze, so the town fades as it curves up and away (about 20 % over a kilometre)
    scene.fog = on ? new THREE.FogExp2(0x9fb4c6, 0.00042) : null;
    fadeU.near.value = on ? 60 : 1e6; fadeU.far.value = on ? 520 : 2e6;
    renderer.shadowMap.type = on ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    resize();                                  // walking draws fewer pixels on a large screen (see prCap)
    if (!on) walk.eye = null;
    btnWalk.setAttribute('aria-pressed', String(on));
    document.body.classList.toggle('walking', on);
    srEl.textContent = on ? `Walking in the drum city, on the promenade. W A S D or the arrow keys to walk, Shift to jog, Space to jump, B for head bob on or off, click and move the mouse to look, Escape to stop. ${walkPlace(walk.x, walk.z)}.`
      : 'Stopped walking';
  }
  btnWalk.addEventListener('click', () => setWalk(!walk.on));
  // Walking switches to soft shadows and turns the haze on, and both are part of
  // every shader: without this, pressing Walk compiled some 25 programs in one
  // frame (half a second frozen). Compile those variants when the drum is first
  // shown, in the background; each material keeps both, so the switch is free.
  // It starts with the first frame, so it does not compete with the shaders
  // that frame needs, and mostly runs while the Earth is still being prepared.
  let warmDraw = null, warmBusy = false;
  function warmWalk(built) {
    if (built.walkWarm || walk.on || walkBuilt() !== built || !stationRoot.children.includes(built.group)) return;
    built.walkWarm = true;
    const glass = built.frameCast || { castShadow: false }, haze = new THREE.FogExp2(0x9fb4c6, 0.00042);
    const asWalking = fn => {                  // run fn with the walking render state, then put everything back
      const fog0 = scene.fog, type0 = renderer.shadowMap.type, cast0 = glass.castShadow, far0 = farSun.visible;
      scene.fog = haze; renderer.shadowMap.type = THREE.PCFSoftShadowMap; glass.castShadow = true; farSun.visible = !!design.drum && feat.far;   // and the far shadow map's second Sun (the drums only: the torus walks with one wider map)
      const tms = built.treeMeshes || [], tc0 = tms.map(m => m.castShadow); tms.forEach(m => { m.castShadow = true; });   // the torus's trees cast only while walking
      try { return fn(); } finally { scene.fog = fog0; renderer.shadowMap.type = type0; glass.castShadow = cast0; farSun.visible = far0; tms.forEach((m, i) => { m.castShadow = tc0[i]; }); }
    };
    perf.walkWarm = false; warmBusy = true;
    asWalking(() => Promise.all([compileInto(sceneTarget(), scene, camera), compileInto(sceneTarget(), scene, envNearCam.children[0])])).catch(() => {}).then(() => {   // and the reflections' town
      // the programs are linked; drawing them once, into a single pixel at the start of a frame
      // (the frame then draws over it), makes the driver finish them, so the first walking
      // frame has nothing left to do
      warmDraw = () => {
        if (!walk.on && stationRoot.children.includes(built.group)) {
          asWalking(() => {
            renderer.shadowMap.needsUpdate = true;
            renderer.setScissor(0, 0, 1, 1); renderer.setScissorTest(true);
            renderer.render(scene, camera);
            renderer.setScissorTest(false);
            renderer.setRenderTarget(envCube, 0); renderer.render(scene, envNearCam.children[0]); renderer.setRenderTarget(null);
          });
          shadowDirty = true;
        }
        perf.walkWarm = true; warmBusy = false;
      };
    });
  }
  // ---------- design 5: a Starship caught on the outside of the rim ----------
  // No hub, no spokes. A ship waits at rest beside the drum, burns to the
  // rim's speed (w r = 71 m/s at the cradle's radius) and coasts on a straight
  // line that just touches the circle the cradles run on. At the touching point
  // ship and cradle move exactly alike; a moment later the gap opens as x^2/2r
  // (3.7 m after one second), so the catch is a fly-by grab: damped arms take
  // hold within half a second and swing the ship into the spin over a few
  // seconds. From then on the cradle holds it inward with 0.75 g (about 1.9 MN
  // for a 260 t ship). A miss is safe: a straight line touching the outside of
  // a circle never meets it again. Leaving is the same backwards: let go, fly
  // off along the tangent, burn 71 m/s to stop. Water ballast pumped to the
  // opposite tank keeps the drum balanced.
  const dock = { on: false, t: 0, ship: null, said: '' };
  const btnDock = document.getElementById('btn-dock');
  const DOCK_T = { wait: 4, burn: 24, coast: 20, swing: 3, ride: 75, drift: 20, brake: 24 };
  function dockGeom() {
    const B = DR.rim_berths, rc = DR.radius_m + DR.shield.tank_depth_m + 6, w = DR.spin_rpm * 2 * P / 60, v = w * rc;   // 6 m outside the hull, which is the bottom of the water tanks
    const m0 = B.ship_arrival_t, ve = LAUNCH.starship.isp_vac_s * G0;
    const burnIn = m0 * (1 - Math.exp(-v / ve)), mOut = m0 - burnIn - 40, burnOut = mOut * (1 - Math.exp(-v / ve));
    return { rc, w, v, acc: v / DOCK_T.burn, gap1: v * v / (2 * rc), force: m0 * 1000 * w * w * rc, burnIn, burnOut, mOut };
  }
  function setDock(on) {
    if (on === dock.on) return;
    if (on && !(design && design.drum && DR.rim_berths && builtCache[DKEY])) return;
    if (on) {
      if (build.on) setBuild(false);
      if (walk.on) setWalk(false);
      if (!dock.ship) { dock.ship = buildMergedShip(); }
      builtCache[DKEY].group.add(dock.ship.ship);
      dock.viewBefore = { ...view };
      Object.assign(view, { r: 2300, az: 0.0, el: 0.08 });
      dock.t = 0; dock.berth = 0;
    } else {
      dock.ship.ship.removeFromParent();
      if (dock.viewBefore) Object.assign(view, dock.viewBefore);
      camera.up.set(0, 1, 0); dock.pos = null;
      statusLine.textContent = statusText;
    }
    dock.on = on;
    btnDock.setAttribute('aria-pressed', String(on));
  }
  if (btnDock) btnDock.addEventListener('click', () => setDock(!dock.on));
  const _dq = new THREE.Vector3(), _dt = new THREE.Vector3(), _dr = new THREE.Vector3();
  function dockFrame(dt) {
    const G = dockGeom(), T = DOCK_T, S1 = dock.ship, B = DR.rim_berths;
    dock.t += dt;
    const tC = T.wait + T.burn + T.coast, tR = tC + T.swing + T.ride, tEnd = tR + T.drift + T.brake + 4;
    if (dock.t > tEnd) { dock.t = 0; dock.berth = (dock.berth + 3) % B.count; }   // the next ship comes to the opposite berth
    const t = dock.t, berthA = (dock.berth + 0.25) * 2 * P / B.count;
    // where the cradle is now, and where it will be at the catch (the drum keeps turning at w)
    const berthNow = berthA + spinAngle;
    const phiC = berthNow + G.w * (tC - t);              // the touching point, fixed in space
    const tan = a => _dt.set(-Math.sin(a), Math.cos(a), 0);
    const pC = new THREE.Vector3(Math.cos(phiC), Math.sin(phiC), 0).multiplyScalar(G.rc);
    let pos, dir, plume = 0, label;
    const dBurn = 0.5 * G.acc * T.burn ** 2, start = pC.clone().addScaledVector(tan(phiC), -(dBurn + G.v * T.coast));
    if (t < T.wait) { pos = start; dir = tan(phiC).clone(); label = `Starship waiting beside the drum, at rest, ${fmt(dBurn / 1000 + G.v * T.coast / 1000, 1)} km back along the line that touches the rim`; }
    else if (t < T.wait + T.burn) {
      const u = t - T.wait; pos = start.clone().addScaledVector(tan(phiC), 0.5 * G.acc * u * u); dir = tan(phiC).clone(); plume = 0.8;
      label = `burning to the rim's speed: ${fmt(G.acc * u, 0)} of ${fmt(G.v, 0)} m/s (about ${fmt(G.burnIn, 1)} t of propellant)`;
    } else if (t < tC) { pos = pC.clone().addScaledVector(tan(phiC), -G.v * (tC - t)); dir = tan(phiC).clone();
      label = `coasting at ${fmt(G.v, 1)} m/s on a straight line that just touches the cradles' circle; catch in ${fmt(tC - t, 0)} s`; }
    else if (t < tR) {                                    // caught: carried round by the cradle
      const free = pC.clone().addScaledVector(tan(phiC), G.v * (t - tC));
      const cradle = new THREE.Vector3(Math.cos(berthNow), Math.sin(berthNow), 0).multiplyScalar(G.rc);
      const u = ease(clamp01((t - tC) / T.swing));
      pos = free.lerp(cradle, u); dir = tan(berthNow).clone();
      label = t < tC + T.swing ? `caught: damped arms take hold within half a second (the gap would open ${fmt(G.gap1, 1)} m in a second) and swing it into the spin`
        : `in the cradle under the floor, held inward with ${fmt(G.force / 1e6, 1)} MN (0.75 g on ${B.ship_arrival_t} t); ballast pumps move 130 t of water to the opposite tank`;
    } else {                                              // released: straight on along the tangent, then a burn to stop
      const phiR = berthA + spinAngle - G.w * (t - tR), u = t - tR;
      const pR = new THREE.Vector3(Math.cos(phiR), Math.sin(phiR), 0).multiplyScalar(G.rc);
      const d = u < T.drift ? G.v * u : G.v * T.drift + G.v * (u - T.drift) - 0.5 * G.acc * Math.min(T.brake, u - T.drift) ** 2;
      pos = pR.addScaledVector(tan(phiR), d); dir = tan(phiR).clone();
      plume = u > T.drift && u < T.drift + T.brake ? 0.8 : 0;
      label = u < T.drift ? 'released: it flies straight on along the tangent; the rim curves away beneath it, so it can never touch it'
        : u < T.drift + T.brake ? `burning ${fmt(G.v, 0)} m/s to stop (about ${fmt(G.burnOut, 1)} t; ${fmt(2 * G.v, 0)} m/s per visit)` : 'stopped beside the drum';
    }
    // the ship lies along its path, doors toward the drum; its centre on the path
    const Y = dir.normalize(), Zd = _dr.copy(pos).setZ(0).normalize().negate(), X = new THREE.Vector3().crossVectors(Y, Zd);
    const m4 = new THREE.Matrix4().makeBasis(X, Y, Zd);
    S1.ship.matrix.copy(m4).setPosition(pos.clone().addScaledVector(Y, -28));
    dock.pos = pos.clone();
    S1.plume.material.opacity = 0.85 * plume; S1.plume.visible = plume > 0.01;
    S1.doors.forEach(dd => { dd.pivot.rotation.y = 0; });
    const head = `Ship visit, berth ${dock.berth + 1} of ${B.count}: `;
    if (statusLine.textContent !== head + label) statusLine.textContent = head + label;
    const said = label.split(':')[0];
    if (said !== dock.said) { dock.said = said; srEl.textContent = head + label; }
  }

  canvas.addEventListener('click', () => { if (walk.on && document.pointerLockElement !== canvas && canvas.requestPointerLock) canvas.requestPointerLock(); });
  document.addEventListener('pointerlockchange', () => {
    if (document.pointerLockElement === canvas) walk.locked = true;
    else if (walk.locked) { walk.locked = false; if (walk.on) setWalk(false); }   // Escape releases the mouse and ends the walk
  });
  document.addEventListener('mousemove', e => {
    if (!walk.on || document.pointerLockElement !== canvas) return;
    walk.yaw += e.movementX * LOOK;              // 0.1 degree per pixel: a 900 px sweep turns you about 90 degrees
    walk.pitch = THREE.MathUtils.clamp(walk.pitch - e.movementY * LOOK, -1.4, 1.4);
  });
  const WALK_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight']);
  window.addEventListener('keydown', e => {
    if (e.target.closest && e.target.closest('input, textarea, select')) return;
    if (e.code === 'KeyF' && !e.ctrlKey && !e.metaKey && !e.altKey) { setWalk(!walk.on); e.preventDefault(); return; }
    if (!walk.on) return;
    if (e.key === 'Escape') { setWalk(false); e.preventDefault(); return; }
    if (e.code === 'Space') { if (!walk.air) { walk.air = true; walk.vh = JUMP_V; walk.h = 0.001; srEl.textContent = 'Jump'; } e.preventDefault(); return; }
    if (e.code === 'KeyB') { walk.noBob = !walk.noBob; srEl.textContent = walk.noBob ? 'Head bob off' : 'Head bob on'; e.preventDefault(); return; }
    if (WALK_KEYS.has(e.code)) { walk.keys.add(e.code); e.preventDefault(); }
  });
  window.addEventListener('keyup', e => { walk.keys.delete(e.code); });
  window.addEventListener('blur', () => walk.keys.clear());
  function stepWalk(dt) {
    const K = walk.keys, run = K.has('ShiftLeft') || K.has('ShiftRight');
    if (K.has('ArrowLeft')) walk.yaw -= 1.6 * dt;
    if (K.has('ArrowRight')) walk.yaw += 1.6 * dt;
    const fwd = (K.has('KeyW') || K.has('ArrowUp') ? 1 : 0) - (K.has('KeyS') || K.has('ArrowDown') ? 1 : 0);
    const side = (K.has('KeyD') ? 1 : 0) - (K.has('KeyA') ? 1 : 0);
    if (!walk.air) {                              // on the ground: speed up and slow down like a person
      let tx = 0, tz = 0;
      if (fwd || side) {
        const sp = (run ? RUN_V : WALK_V) / Math.hypot(fwd, side), cy = Math.cos(walk.yaw), sy = Math.sin(walk.yaw);
        tx = sp * (fwd * cy - side * sy); tz = sp * (fwd * sy + side * cy);
      }
      const dvx = tx - walk.vx, dvz = tz - walk.vz, dv = Math.hypot(dvx, dvz);
      const speeding = Math.hypot(tx, tz) > Math.hypot(walk.vx, walk.vz) - 0.01;
      const rate = (speeding ? (run ? RUN_V : WALK_V) / ACC_T : DECEL) * dt;
      if (dv > 1e-6) { const k = Math.min(1, rate / dv); walk.vx += dvx * k; walk.vz += dvz * k; }
    } else {                                      // in the air: no control; spin gravity pulls you back, Coriolis nudges you spinward
      const Wsp = design.torus ? T6W : SPIN_W, Rsp = design.torus ? T6R : DR.radius_m - 0.08;
      const g = Wsp * Wsp * (Rsp - walk.g - walk.h - 1) + 2 * Wsp * walk.vx;
      walk.vh -= g * dt; walk.vx += 2 * Wsp * walk.vh * dt; walk.h += walk.vh * dt;
    }
    const speed = Math.hypot(walk.vx, walk.vz);
    if (speed > 1e-4) {
      const dx = walk.vx * dt, dz = walk.vz * dt;
      const feet = walk.g + (walk.air ? walk.h : 0);
      const ok = (x, z) => {                      // a step is fine unless something stands there or the ground jumps (a wall, a ledge)
        if (walkBlocked(x, z)) return false;
        const g1 = walkGround(x, z);
        return walk.air ? g1 <= feet + 0.05 : g1 - walk.g <= STEP_UP && walk.g - g1 <= STEP_DOWN;
      };
      let moved = true;
      if (ok(walk.x + dx, walk.z + dz)) { walk.x += dx; walk.z += dz; }
      else if (ok(walk.x + dx, walk.z)) { walk.x += dx; walk.vz = 0; }          // slide along walls
      else if (ok(walk.x, walk.z + dz)) { walk.z += dz; walk.vx = 0; }
      else { walk.vx = 0; walk.vz = 0; moved = false; }
      if (!design.torus) { if (walk.z < 0) { walk.sec--; walk.z += CITY_W; } else if (walk.z > CITY_W) { walk.sec++; walk.z -= CITY_W; } }
      const Lr = design.torus ? T6L : CITY_L;
      walk.x = ((walk.x % Lr) + Lr) % Lr;
      if (moved && !walk.air) walk.phase += (1.9 + 0.8 * THREE.MathUtils.clamp((speed - WALK_V) / (RUN_V - WALK_V), 0, 1)) * dt * Math.min(1, speed / 0.5);
    }
    const g0 = walk.g;
    walk.g = design.torus ? t6Floor(walk.z) : groundAt(walk.sec, walk.x, walk.z);
    if (walk.air) {
      walk.h += g0 - walk.g;                       // the ground moved under you, your height in space did not
      if (walk.h <= 0) { walk.h = 0; walk.vh = 0; walk.air = false; }
    }
    // head bob: one dip per step, a slight sway per stride; bigger when jogging, fading in with speed
    const amp = walk.noBob || walk.air ? 0 : THREE.MathUtils.lerp(0.022, 0.055, THREE.MathUtils.clamp((speed - WALK_V) / (RUN_V - WALK_V), 0, 1)) * Math.min(1, speed / WALK_V);
    walk.bobY += (amp * Math.cos(2 * P * walk.phase) - walk.bobY) * Math.min(1, dt * 12);
    walk.bobX += (amp * 0.6 * Math.sin(P * walk.phase) - walk.bobX) * Math.min(1, dt * 12);
    walk.speed = speed;
    const now = performance.now(), place = walkPlace(walk.x, walk.z);
    if (place !== walk.place && now - walk.saidAt > 1200) { walk.place = place; walk.saidAt = now; srEl.textContent = place; }
  }
  function walkCamera() {                      // eye in the drum's turning frame, then turned with it
    const tor = design.torus, d = tor ? null : builtCache[DKEY].drum, Rw = tor ? T6R : d.R - 0.08, th = walk.x / (tor ? T6R : d.R) + spinAngle;
    const out = _v1.set(Math.cos(th), Math.sin(th), 0), tan = _v2.set(-Math.sin(th), Math.cos(th), 0);
    const eye = out.clone().multiplyScalar(Rw - walk.g - EYE - (walk.air ? walk.h : 0) - walk.bobY).setZ(tor ? walk.z : -d.len / 2 + walk.sec * DR.section_length_m + walk.z);
    if (walk.track) {                           // for checks: keep looking at the Sun or the Earth as the drum turns
      const w = walk.track === 'sun' ? sunDir : _v3.copy(earthPivot.position).normalize();
      walk.pitch = Math.asin(THREE.MathUtils.clamp(-w.dot(out), -1, 1)); walk.yaw = Math.atan2(w.z, w.dot(tan));
    }
    const cp = Math.cos(walk.pitch);
    const dir = tan.clone().multiplyScalar(Math.cos(walk.yaw) * cp).addScaledVector(zAxis, Math.sin(walk.yaw) * cp).addScaledVector(out, -Math.sin(walk.pitch));
    eye.addScaledVector(tan.clone().multiplyScalar(-Math.sin(walk.yaw)).addScaledVector(zAxis, Math.cos(walk.yaw)), walk.bobX);   // sway sideways with the stride
    walk.eye = eye;
    camera.position.copy(eye);
    camera.up.copy(out).negate();
    camera.lookAt(_tgt.copy(eye).add(dir));
  }
  function setRpm(r) {
    ringRpm = r;
    rpmBtns.forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.rpm === r)));
    if (design && design.rg) renderSpecs();
  }
  rpmBtns.forEach(b => b.addEventListener('click', () => setRpm(+b.dataset.rpm)));
  setRpm(ringRpm);
  setSections(drumSections);
  document.getElementById('btn-reset').addEventListener('click', () => Object.assign(view, DEFAULT_VIEW));

  const lim = S.limits;
  const fmt = (v, d = 1) => v.toLocaleString('en-GB', { minimumFractionDigits: d, maximumFractionDigits: d });
  const okCls = b => (b ? 'ok' : 'warn');
  let metEl, lightEl;
  function landUse() {                        // shares of the city strip by group (station/city.json)
    const tot = Object.values(CT.areas_m2).reduce((x, y) => x + y, 0), g = {};
    for (const [k, v] of Object.entries(CT.areas_m2)) { const n = CT.types[k].group; g[n] = (g[n] || 0) + v; }
    return Object.entries(g).map(([n, v]) => `${n.toLowerCase()} ${fmt(100 * v / tot, 0)} %`).join(' · ');
  }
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
    } else if (design.torus) {
      const T = DRUM6, Cg = CITY6.geometry, pop = CITY6.population, M = T.masses_t, kt = v => `${fmt(v / 1000, 0)} kt`;
      const kinds = Object.values(CITY6.by_kind).map(k => `${k.label.toLowerCase()} ${fmt(100 * k.share_of_ring, 0)} %`).join(' · ');
      rows = `
    <dt>Size</dt><dd>${fmt(T.outer_diameter_m, 0)} m across <small>(tube ${fmt(2 * T.tube_radius_m, 0)} m across on a ring ${fmt(2 * T.tube_centre_radius_m, 0)} m across its centre line)</small></dd>
    <dt>Spin</dt><dd>${fmt(T.spin_rpm, 2)} rpm <small>(floor at ${fmt(T.rim_speed_m_s, 0)} m/s)</small></dd>
    <dt>Gravity</dt><dd>${T.gravity_g} g on the floor <small>(${Cg.gravity_g.tower_top} g on a tower's top, ${T.gravity_crown_g} g at the crown farms)</small></dd>
    <dt>Comfort</dt><dd class="ok">fine for nearly all</dd>
    <dt>Inside</dt><dd><small>one open tube all the way round, no bulkheads; glass on the sunward side and over the crown, the valley town on the floor, terraces up the far wall, farm decks under the crown</small></dd>
    <dt>People</dt><dd>${fmt(pop.total, 0)} <small>(${fmt(pop.valley, 0)} in the valley, ${fmt(pop.terraces, 0)} on the terraces; ${pop.homes_m2_per_person} m² of home and ${pop.green_m2_per_person} m² of green each)</small></dd>
    <dt>Districts</dt><dd><small>${CITY6.districts.length} round the ring: ${kinds}</small></dd>
    <dt>Tallest building</dt><dd>${Cg.tower_max_m} m <small>(at the middle line; never within ${Cg.glass_clearance_m} m of the glass)</small></dd>
    <dt>Food</dt><dd><small>all grown inside, grown meat included: ${fmt(CITY6.farms.grow_m2 / 1000, 0)} thousand m² of farm decks under lamps feed ${fmt(T.farms_feed, 0)} people</small></dd>
    <dt>Daylight</dt><dd><small>${fmt(T.daylight.town_W_m2.June, 0)}-${fmt(T.daylight.town_W_m2.equinox, 0)} W/m² on the town round the clock, aqua, from the sunward side (Earth: 180-200)</small></dd>
    <dt>Power</dt><dd>${fmt(T.power.electric_MW, 1)} MW <small>(solar collar ${fmt(T.solar_collar.width_m, 0)} m wide at the sunward end${T.sized ? `; ${fmt(T.sized.battery_MWh, 1)} MWh of batteries for the ${ORB.eclipse.max_min} min eclipses of May to August` : ''}; heat out ${fmt(T.heat.total_MW, 0)} MW)</small></dd>
    <dt>Shield</dt><dd><small>5 m of water equivalent all round: ${fmt(T.glass_side.water_m, 1)} m of clear water between two glass skins, ${fmt(T.shield.polyethylene_m, 1)} m of polyethylene under the town</small></dd>
    ${T.sized ? doseRow(T.sized.dose) + debrisRow(T.sized.debris, T.sized.glass_m2) : ''}
    <dt>Air</dt><dd>${fmt(T.air_volume_m3 / 1e6, 1)} million m³ at ${T.atmosphere_kpa} kPa, 34 % O₂</dd>
    <dt>Mass (est.)</dt><dd>${fmt(T.total_t / 1e6, 2)} Mt <small>(water ${kt(M['water over the glass'])}, polyethylene ${kt(M['polyethylene under the town'])}, town and farms ${kt(M['town and farms: valley'] + M['town and farms: terraces'] + M['town and farms: farms'])}, structure about ${kt(T.total_t - M['water over the glass'] - M['polyethylene under the town'] - M['town and farms: valley'] - M['town and farms: terraces'] - M['town and farms: farms'] - M.air)})</small></dd>
    <dt>Launches</dt><dd>${fmt(T.launches.starship_18m + torusBudget().launches, 0)} <small>18 m Starships (an assumed vehicle, ${T.launch_payload_t} t a launch; ${torusBudget().launches} of them build propellant and berth trusses); ${fmt(T.launches.starship_v3, 0)} with Starship V3</small></dd>
    <dt>Build time</dt><dd>${fmt(T.build_days.starship_18m / 365.25, 1)} years <small>at ${T.launches_per_day} a day with weather (V3: ${fmt(T.build_days.starship_v3 / 365.25, 1)} years)</small></dd>
    ${T.joints ? `<dt>Joints</dt><dd>${fmt(T.joints.mass_t / 1000, 1)} kt <small>(no welding or curing in orbit: hull segments pinned through carbon-fibre loops at ${fmt(T.joints.hull_line_load_MN_m, 1)} MN/m and bolted across, ${fmt(T.joints.panes, 0)} panes clamped on silicone gaskets, the water in clear ETFE bladders, cables pinned in sockets; ${fmt(T.joints.robot_hours, 0)} robot hours, ${fmt(T.joints.join_s_per_hull_panel / 3600, 1)} h per hull segment with its leak test; a 24 h whole-tube leak test after spin-up)</small></dd>` : ''}
    <dt>Worst breach</dt><dd class="warn"><small>a whole pane pair lost: 13 minutes before the air thins to the limit, so every building is a sealable refuge</small></dd>`;
    } else if (design.drum) {
      const d = builtCache[DKEY].drum, ha = v => `${fmt(v / 10000, 1)} ha`;
      rows = `
    <dt>Diameter</dt><dd>${fmt(2 * d.R, 0)} m</dd>
    <dt>Sections</dt><dd>${d.n} × ${DR.section_length_m} m = ${fmt(d.len, 0)} m long</dd>
    <dt>Spin</dt><dd>${DR.spin_rpm} rpm</dd>
    <dt>Gravity at floor</dt><dd>${fmt(d.g, 2)} g</dd>
    <dt>Comfort</dt><dd class="ok">fine for nearly all</dd>
    <dt>Floor per section</dt><dd>${fmt(2 * P * d.R, 0)} × ${DR.section_length_m} m = ${ha(d.sectionFloor)}</dd>
    <dt>Floor area</dt><dd>${ha(d.floorArea)}</dd>
    <dt>People</dt><dd>${fmt(d.people, 0)} <small>(${fmt(CT.population, 0)} per section, ${CT.housing.homes} single-storey homes each)</small></dd>
    <dt>Land use</dt><dd><small>${landUse()}</small></dd>
    <dt>Per person</dt><dd><small>${CT.per_person.total_m2} m² of city, ${CT.per_person.green_m2} m² green</small></dd>
    <dt>Food grown inside</dt><dd><small>${fmt(100 * CT.food.share_grown_here, 0)} % (allotments); the rest from a farm section</small></dd>
    <dt>Roof</dt><dd><small>${d.vault.arches > 1 ? `${d.vault.arches} glass vaults` : DV.spans_drum ? 'one glass vault over the whole drum' : 'a glass vault'}, ${fmt(d.vault.span, 0)} m wide, ${fmt(d.vault.rise, 0)} m high (arch radius ${fmt(d.vault.r, 1)} m); an inflated tension structure: main cables every ${DV.cable_spacing_m} m along the arch carry ${fmt(d.vault.tension / 1e6, 2)} MN per metre, no ribs; ${DV.pane_m[0]} × ${DV.pane_m[1]} m panes of ${DV.glass_mm} mm laminated glass, cold-bent to the arch, cross joints every ${DV.pane_m[1]} m</small></dd>
    <dt>Air</dt><dd>${fmt(d.volume / 1e6, 1)} million m³, ${fmt(d.airT, 0)} t</dd>
    <dt>Atmosphere</dt><dd>${DR.atmosphere_kpa} kPa, 34 % O₂</dd>
    <dt>Floor speed</dt><dd>${fmt(d.rimSpeed, 1)} m/s</dd>
    <dt>Hull panel</dt><dd>${DR.panel_width_m} × ${DR.panel_length_m} m</dd>
    <dt>Panels per section</dt><dd>${d.panelsAround} around × ${d.panelRings}; ${fmt(d.vaultPanels / d.n, 0)} vault panels</dd>
    ${d.shield ? (() => { const S = d.shield, z = S.sz, bud = drumBudget(builtCache[DKEY]), kt = v => `${fmt(v / 1000, 0)} kt`, yr = v => fmt(v / 365.25, v < 3650 ? 1 : 0);
      return `
    <dt>Mass (est.)</dt><dd>${fmt(z.total_t / 1e6, 2)} Mt with the shield <small>(water ${fmt(z.water_t / 1e6, 2)} Mt; structure ${kt(z.structure_t)}: hull carbon ${kt(z.masses_t['hull carbon (both skins, x1.5)'])}, vault glass ${kt(z.masses_t['vault glass and frames'])}, cables ${kt(z.masses_t['vault cables (meridional and hoop)'])}, edge rings ${kt(z.masses_t['edge rings (beam model)'])}; town ${kt(z.city_t)}; air ${kt(z.air_t)}. The parts drawn here: ${fmt(d.mass, 0)} t)</small></dd>
    <dt>Shield</dt><dd><small>5 m of water equivalent, always on: ${fmt(z.water_floor_m, 2)} m of water in tanks under the floor and ${fmt(z.water_vault_m, 2)} m between the vault's two glass skins; the glass, hull, deck and town make up the rest. Hoop carbon at 800 MPa; edge rings where the vault meets the floor</small></dd>
    <dt>Launches</dt><dd>${fmt(d.launches + S.launches + bud.launches, 0)} <small>(parts ${fmt(d.launches, 0)}: ${Object.entries(d.launchBy).map(([k, v]) => `${v} ${k}`).join(' · ')}; shield and sizing ${fmt(S.launches, 0)}; build propellant and berth trusses ${fmt(bud.launches, 0)}); with the assumed 18 m Starship (200 t) about ${fmt(z.launches.starship_18m, 0)}</small></dd>
    <dt>Build time</dt><dd>about ${yr(z.build_days.v3_with_louisiana)} years <small>with Louisiana (${yr(z.build_days.v3_florida)} from Florida alone); ${yr(z.build_days.starship_18m_10_a_day)} with 18 m ships at 10 a day</small></dd>
    ${z.joints ? `<dt>Joints</dt><dd>${kt(z.joints.mass_t)} <small>(${fmt(100 * z.joints.share_of_structure, 1)} % of the structure; no welding or curing in orbit: hull panels pinned through carbon-fibre loops along ${fmt(z.joints.hull.axial_m / 1000, 0)} km of seams carrying ${fmt(z.joints.hull.line_load_MN_m, 0)} MN/m, bolted across along ${fmt(z.joints.hull.circ_m / 1000, 0)} km; ${fmt(z.joints.vault.panes, 0)} panes clamped on silicone gaskets, the water in ETFE and polyethylene bladders, ${fmt(z.joints.vault.sockets, 0)} cable sockets; ${fmt(z.joints.robot_h, 0)} robot hours, ${fmt(z.joints.hull.join_s_per_panel / 3600, 1)} h per hull panel with its leak test. Spun up before the air goes in, then a 24 h leak test at a tenth of cabin pressure)</small></dd>` : ''}
    ${doseRow(DR.sized.dose)}
    ${debrisRow(z.debris, z.area_vault_m2)}
    <dt>Power</dt><dd>${fmt(z.power.electric_W / 1e6, 1)} MW <small>(${Object.values(z.power.kW_per_person).reduce((a, b) => a + b, 0).toFixed(1)} kW a person, the farm section's lamps included; solar collar ${fmt(z.power.collar_area_m2 / 1000, 0)} thousand m², ${fmt(z.power.collar_width_m, 0)} m wide, square to the axis at the sunward end; ${fmt(z.power.battery_MWh, 1)} MWh of batteries for the ${ORB.eclipse.max_min} min eclipses of May to August)</small></dd>
    <dt>Heat</dt><dd>${fmt(z.power.heat_W / 1e6, 0)} MW out <small>(sunlight on the floor, the electricity, and what the vault water absorbs beyond what its glass radiates; pumped loops through the floor water to the tanks' outer skin, ${fmt(z.power.radiator_skin_m2 / 1000, 0)} thousand m² able to shed ${fmt(z.power.radiator_skin_capacity_W / 1e6, 0)} MW at 300 K${z.power.radiator_fins_m2 > 0 ? `, plus ${fmt(z.power.radiator_fins_m2, 0)} m² of fins` : '; no fins needed'})</small></dd>`; })() : `
    <dt>Mass (est.)</dt><dd>${fmt(d.mass, 0)} t</dd>
    <dt>Launches</dt><dd>${fmt(d.launches + drumBudget(builtCache[DKEY]).launches, 0)}</dd>`}`;
    } else {
      const rg = design.rg;
      const w = ringRpm * 2 * P / 60, gFloor = w * w * rg.floorR / 9.80665;
      const comfy = ringRpm <= RING.comfort.comfortable_rpm;
      rows = `
    <dt>Outer diameter</dt><dd>${fmt(rg.outerD, 0)} m</dd>
    <dt>Modules</dt><dd>${rg.N} + ${RING.hub_modules} hub</dd>
    <dt>Joints</dt><dd>${rg.tilted ? 'tilted ports' : 'corner nodes'}</dd>
    <dt>Spin</dt><dd>${ringRpm} rpm</dd>
    <dt>Gravity at floor</dt><dd>${fmt(gFloor, 2)} g</dd>
    <dt>Comfort</dt><dd class="${okCls(comfy)}">${comfy ? 'fine for nearly all' : 'needs adaptation'}</dd>
    <dt>Floor speed</dt><dd>${fmt(w * rg.floorR, 1)} m/s</dd>
    <dt>Floor slope at ends</dt><dd>${fmt(rg.endSlopeDeg, 1)}°</dd>
    <dt>Head-to-foot drop</dt><dd>${fmt(175 / rg.floorR, 1)} %</dd>
    <dt>Pressurised volume</dt><dd>${fmt(rg.volume, 0)} m³</dd>
    <dt>Dry mass (est.)</dt><dd>${fmt(rg.mass, 0)} t</dd>
    <dt>Launches</dt><dd>${rg.launchTotal}</dd>
    <dt>Launch plan</dt><dd><small>${rg.launches.map(([n, k]) => `${k} ${n}`).join(' · ')}</small></dd>
    <dt>Crew aboard</dt><dd>1</dd>`;
    }
    const pr = prices();
    const rg = design.rg;
    let opsHtml = '';
    if (design.torus) {                         // design 6: the totals worked out in drum6.json (sim/design6.py)
      const c = DRUM6.costs_usd[costScenario], b6 = torusBudget();
      rows += `
    <div class="sep"></div>
    <dt>Cost</dt><dd class="cost-switch" role="group" aria-label="Cost scenario">${Object.entries(COSTS.scenarios).map(([k, v]) =>
      `<button data-cost="${k}" aria-pressed="${k === costScenario}">${v.label}</button>`).join('')}</dd>
    <dt>Hardware</dt><dd>${money(c.hardware)} <small>(structure, glass, collar at $/kg; town; polyethylene and water as bulk; 20 tugs)</small></dd>
    <dt>Launches, 18 m ships</dt><dd>${money(c.total_18m - c.hardware)}</dd>
    <dt>Build propellant</dt><dd>${money(b6.cost[costScenario])} <small>(${buildPropText(b6, DRUM6.launch_payload_t)})</small></dd>
    <dt><strong>Total (est.)</strong></dt><dd><strong>${money(c.total_18m + b6.cost[costScenario])}</strong> <small>(with V3: about ${money(c.total_v3 + b6.cost[costScenario])})</small></dd>
    <dt>Per resident</dt><dd>${money((c.total_18m + b6.cost[costScenario]) / DRUM6.people)}</dd>`;
    } else if (design.drum) {                          // the drum: launches plus structure priced per kg
      const d = builtCache[DKEY].drum, perKg = DR.structure_usd_per_kg[costScenario], cityKg = DR.city_usd_per_kg[costScenario], soilKg = DR.soil_usd_per_kg[costScenario];
      const nTugs = DSHIPS * DTUGS_PER, bud = drumBudget(builtCache[DKEY]);
      const propUsd = bud.launches * pr.launch + bud.propKg * COSTS.scenarios[costScenario].propellant_ground_usd_per_kg + bud.truss * perKg;
      // the shield and the sizing beyond the drawn parts: their launches, the extra structure and spare panes at the structure's $/kg, water as a bulk good
      const S = d.shield, shHw = S ? (S.extraStruct + S.spares) * 1000 * perKg + S.water * 1000 * 0.002 : 0, shUsd = S ? S.launches * pr.launch + shHw : 0;
      const hw = d.structure * 1000 * perKg + d.city * 1000 * cityKg + nTugs * pr.tug + bud.truss * perKg + shHw;
      const tot = d.launches * pr.launch + d.structure * 1000 * perKg + d.city * 1000 * cityKg + nTugs * pr.tug + (d.soil + d.trees) * 1000 * soilKg + propUsd + shUsd;
      opsHtml = opsRows(DKEY, tot, hw);
      rows += `
    <div class="sep"></div>
    <dt>Cost</dt><dd class="cost-switch" role="group" aria-label="Cost scenario">${Object.entries(COSTS.scenarios).map(([k, v]) =>
      `<button data-cost="${k}" aria-pressed="${k === costScenario}">${v.label}</button>`).join('')}</dd>
    <dt>Per launch</dt><dd>${money(pr.launch)} <small>(fuel ${money(pr.launchFuel)} by the one-third rule)</small></dd>
    <dt>Propellant burned</dt><dd><small>${fmt(LAUNCH.starship.stack_propellant_t, 0)} t methalox ≈ ${money(flightPropUsd)} per flight at bulk prices</small></dd>
    <dt>Launches × ${fmt(d.launches, 0)}</dt><dd>${money(d.launches * pr.launch)}</dd>
    <dt>Structure at $${fmt(perKg, 0)}/kg</dt><dd>${money(d.structure * 1000 * perKg)}</dd>
    <dt>City at $${fmt(cityKg, 0)}/kg</dt><dd>${money(d.city * 1000 * cityKg)} <small>(houses, halls, paving)</small></dd>
    <dt>Soil and trees at $${fmt(soilKg, 1)}/kg</dt><dd>${money((d.soil + d.trees) * 1000 * soilKg)}</dd>
    <dt>Assembly tugs × ${nTugs}</dt><dd>${money(nTugs * pr.tug)}</dd>
    <dt>Build propellant</dt><dd>${money(propUsd)} <small>(${buildPropText(bud, DR.launch_payload_t)})</small></dd>
    ${S ? `<dt>Shield and sizing</dt><dd>${money(shUsd)} <small>(${fmt(S.launches, 0)} launches: ${fmt(S.water / 1e6, 2)} Mt of water, ${fmt(S.extraStruct / 1000, 0)} kt of extra structure and ${fmt(S.spares, 0)} t of spare panes at $${fmt(perKg, 0)}/kg)</small></dd>` : ''}
    <dt><strong>Total (est.)</strong></dt><dd><strong>${money(tot)}</strong>${S ? ` <small>(with the assumed 18 m Starship: about ${money(S.sz.costs_usd[costScenario].total_usd_18m)})</small>` : ''}</dd>
    <dt>Per 100 m section</dt><dd>${money(tot / d.n)}</dd>`;
    } else {
    const nLaunch = rg ? rg.launchTotal : 1, nMod = rg ? rg.N + RING.hub_modules : 1;
    const nSeg = rg ? rg.spokeSegs : 0, nNode = rg && !rg.tilted ? rg.N : 0;
    const parts = [
      ['Per launch', `${money(pr.launch)} <small>(fuel ${money(pr.launchFuel)} by the one-third rule)</small>`],
      ['Propellant burned', `<small>${fmt(LAUNCH.starship.stack_propellant_t, 0)} t methalox ≈ ${money(flightPropUsd)} per flight at bulk prices</small>`],
      ['Per module', money(pr.module)],
      [`Launches × ${nLaunch}`, money(nLaunch * pr.launch)],
      [`Modules × ${nMod}`, money(nMod * pr.module)],
    ];
    if (nSeg) parts.push([`Spoke segments × ${nSeg}`, money(nSeg * pr.seg)]);
    if (nNode) parts.push([`Corner nodes × ${nNode}`, money(nNode * pr.node)]);
    if (rg) parts.push(['Assembly tug', money(pr.tug)], ['Spin-up propellant', money(COSTS.spinup_propellant_kg * pr.propKg)]);
    const total = nLaunch * pr.launch + nMod * pr.module + nSeg * pr.seg + nNode * pr.node + (rg ? pr.tug + COSTS.spinup_propellant_kg * pr.propKg : 0);
    opsHtml = opsRows(design === DESIGNS.module ? 'module' : Object.keys(DESIGNS).find(k => DESIGNS[k] === design), total,
      nMod * pr.module + nSeg * pr.seg + nNode * pr.node + (rg ? pr.tug : 0));
    rows += `
    <div class="sep"></div>
    <dt>Cost</dt><dd class="cost-switch" role="group" aria-label="Cost scenario">${Object.entries(COSTS.scenarios).map(([k, v]) =>
      `<button data-cost="${k}" aria-pressed="${k === costScenario}">${v.label}</button>`).join('')}</dd>
    ${parts.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('')}
    <dt><strong>Total (est.)</strong></dt><dd><strong>${money(total)}</strong></dd>`;
    }
    document.getElementById('specs').innerHTML = rows + opsHtml + `
    <div class="sep"></div>
    <dt>Orbit</dt><dd><small>${ORB.label}</small></dd>
    <dt>Altitude</dt><dd>${ORB.altitude_km} km</dd>
    <dt>Inclination</dt><dd>${ORB.inclination_deg}°</dd>
    <dt>Speed</dt><dd>${fmt(SPEED / 1000, 2)} km/s</dd>
    <dt>Period</dt><dd>${fmt(PERIOD / 60)} min</dd>
    ${designDragRow()}
    ${ORB_KEY === 'sso' ? `
    <dt>Launch sites</dt><dd><small>southward only (the orbit is retrograde), on the descending pass: Florida's polar corridor south along the coast with a dogleg past Cuba (not yet approved for Starship), about ${ORB.payload_t} t; Starbase Louisiana (2029+) south over the Gulf, about ${ORB.payload_louisiana_t} t; ${ORB.pack_t} t packed per launch</small></dd>
    <dt>Launch window</dt><dd><small>once a day per pad, ${fmt(WIN_PERIOD / 3600, 2)} h apart: the plane turns ${fmt(THREE.MathUtils.radToDeg(NODE_RATE) * 86400, 2)}°/day with the Sun, so the window comes at the same local time every day</small></dd>
    <dt>Sunlight</dt><dd><small>${floorSunRow()}Sun ${fmt(90 - THREE.MathUtils.radToDeg(Math.abs(BETA)), 0)}° from the orbit normal today (8° at the equinoxes to 32° in June); Earth's shadow only ${ORB.eclipse.season}, up to ${ORB.eclipse.max_min} min per ${fmt(PERIOD / 60, 1)} min orbit</small></dd>
    <dt>Radiation, debris</dt><dd class="warn"><small>higher at 700 km (closer to the inner belt, high latitudes); the 700-850 km band holds the most debris in low orbit${design && (design.torus || (design.drum && DR.sized)) ? '; the dose behind the shield and the panes replaced a year are above. An equatorial orbit near 500 km would need about 2.9 m for the same Earth-like dose, against 6.4 m here (docs/shield-power-2026-12-13.md)' : ''}</small></dd>` : `
    <dt>Launch sites</dt><dd><small>Florida (LC-39A, SLC-37), north-east; Starbase Texas cannot reach ${ORB.inclination_deg}° without flying over the US Gulf coast; Starbase Louisiana (2029+) south-east</small></dd>
    <dt>Launch window</dt><dd><small>once a day per pad, ${fmt(WIN_PERIOD / 3600, 2)} h apart (the plane drifts ${fmt(-THREE.MathUtils.radToDeg(NODE_RATE) * 86400, 1)}°/day)</small></dd>`}
    <dt>Mission time</dt><dd id="met">0:00:00</dd>
    <dt>Lighting</dt><dd id="light">-</dd>`;
    document.querySelectorAll('[data-cost]').forEach(bt => bt.addEventListener('click', () => { costScenario = bt.dataset.cost; costShown = ''; renderSpecs(); }));
    metEl = document.getElementById('met');
    lightEl = document.getElementById('light');
    lastState = '';
  }
  // the build propellant line of the data panel: spin-up, tugs, trusses, and the free berths avoided
  const buildPropText = (b, packT) => `spin-up ${fmt(b.spin / 1000, 0)} t and assembly tugs ${fmt(b.tug / 1000, 0)} t at Isp ${BP.spinup_isp_s} s, `
    + `${fmt(b.launches, 0)} more launches of ${packT} t; berths on ${fmt(b.truss / 1000, 0)} t of trusses, where free-floating ones would burn about `
    + `${fmt(b.freePerHour, 0)} kg an hour per parked ship against the tide`;
  // ---------- long-term cost: a year of operations and the total over 10 and 30 years (costs.json "operations") ----------
  function opsOf(key, sc, buildUsd, hardwareUsd) {
    const O = COSTS.operations, so = O.scenarios[sc], pr = prices(sc);
    const kind = key === 'module' ? 'module' : DESIGNS[key].drum ? 'drum' : 'ring';
    const dr = dragOfDesign(key);
    const people = kind === 'module' ? O.people.module : kind === 'drum' ? CT.population * builtCache[DKEY].drum.n
      : DESIGNS[key].rg.N * O.people.ring_per_module;
    const per = O.resupply_kg_per_person_year, food = Object.entries(per).find(([k]) => k.startsWith('food'))[1];
    const perPerson = Object.values(per).reduce((a, b) => a + b, 0) - (kind === 'drum' ? food * O.drum_food_grown_share : 0);
    // spares are a share of the hardware, not of the shield water or the air; a shielded drum also replaces
    // the outer panes debris cracks each year (sim/shield_power.py, sized.debris)
    const sh = kind === 'drum' && builtCache[DKEY].drum.shield ? builtCache[DKEY].drum.shield.sz : null;
    const hwMassKg = sh ? (sh.total_t - sh.water_t - sh.air_t) * 1000 : dr.mass;
    const paneKg = sh && sh.debris ? sh.debris.spares_t_per_year * 1000 : 0;
    const cargoKg = people * perPerson + hwMassKg * O.spares_share_of_hardware_mass_per_year + paneKg;
    const crewFlights = Math.max(O.min_crew_flights_per_year, Math.ceil(people * O.rotations_per_person_year[kind] / O.seats_per_flight));
    const flights = Math.max(Math.ceil(cargoKg / (ORB_KEY === 'leo' ? COSTS.payload_per_launch_kg : ORB.payload_t * 1000)), crewFlights);
    const reboostKg = rho => { const da = dragRate(dr.area, dr.mass, rho) * 365.25 * 86400, dv = SPEED * da / (2 * A);
      return dr.mass * (1 - Math.exp(-dv / SHIP_VE)); };
    const reb = { quiet: reboostKg(ORB.density_kg_m3.quiet), mean: reboostKg(ORB.density_kg_m3.mean), active: reboostKg(ORB.density_kg_m3.active) };
    const lines = {
      flights: flights * pr.launch,
      supplies: cargoKg * so.supplies_usd_per_kg,
      reboost: reb.mean * pr.methaloxKg,
      maintenance: hardwareUsd * so.maintenance_share,
      ground: so.ground_usd_per_year + so.ground_usd_per_person_year * people,
      insurance: hardwareUsd * so.insurance_share,
    };
    const year = Object.values(lines).reduce((a, b) => a + b, 0);
    const refit = hardwareUsd * O.midlife_refit_share;
    const tco = yrs => buildUsd + yrs * year + (yrs > O.midlife_refit_year ? refit : 0);
    return { people, cargoKg, flights, reb, lines, year, refit, tco10: tco(10), tco30: tco(30), perPersonYear: tco(30) / (people * 30) };
  }
  function opsRows(key, buildUsd, hardwareUsd) {
    const o = opsOf(key, costScenario, buildUsd, hardwareUsd), L = o.lines;
    return `
    <div class="sep"></div>
    <dt><strong>Running it</strong></dt><dd><small>${fmt(o.people, 0)} people, a year at a time</small></dd>
    <dt>Resupply flights</dt><dd>${money(L.flights)} <small>(${o.flights} a year; ${fmt(o.cargoKg / 1000, 0)} t of supplies)</small></dd>
    <dt>Supplies</dt><dd>${money(L.supplies)}</dd>
    <dt>Reboost (drag)</dt><dd>${money(L.reboost)} <small>(${fmt(o.reb.mean / 1000, 1)} t methalox; ${fmt(o.reb.quiet / 1000, 1)}-${fmt(o.reb.active / 1000, 1)} t as the Sun varies)</small></dd>
    <dt>Maintenance, spares</dt><dd>${money(L.maintenance)}</dd>
    <dt>Ground operations</dt><dd>${money(L.ground)}</dd>
    <dt>Insurance</dt><dd>${money(L.insurance)}</dd>
    <dt><strong>Per year</strong></dt><dd><strong>${money(o.year)}</strong></dd>
    <dt>Mid-life refit (year ${COSTS.operations.midlife_refit_year})</dt><dd>${money(o.refit)}</dd>
    <dt>Build cost</dt><dd>${money(buildUsd)}</dd>
    <dt>Total over 10 years</dt><dd>${money(o.tco10)}</dd>
    <dt><strong>Total over 30 years</strong></dt><dd><strong>${money(o.tco30)}</strong></dd>
    <dt>Per person-year</dt><dd>${money(o.perPersonYear)} <small>(30 years)</small></dd>`;
  }
  // Sunlight on a drum's floor: it only gets in through the open end facing the
  // Sun, at an angle a from the axis. Over a drum of length L the light that
  // lands on the floor is about 2 R L sin(a) of sunshine (all of the open end,
  // pi R^2 cos(a), once L tan(a) > 2 R), spread over the floor 2 pi R L.
  // the resident's yearly dose behind the shield (sim/shield_power.py; anchors and sources in docs/shield-power-2026-12-13.md)
  function doseRow(D) {
    const v = D.mSv_per_year, u = D.uncertainty_factor, five = v['5'];
    return `<dt>Radiation dose</dt><dd>about ${fmt(five, 0)} mSv a year <small>(${fmt(five / u, 0)}-${fmt(five * u, 0)}) behind 5 m of water equivalent in this orbit; Earth's natural background averages 2.4, a radiation worker may get 20; an Earth-like dose here would need about ${fmt(D.for_earth_background_m, 1)} m. Behind 0 / 1 / 2 / 3 m: ${['0', '1', '2', '3'].map(k => fmt(v[k], 0)).join(' / ')} mSv</small></dd>`;
  }
  function debrisRow(B, glassM2) {
    return `<dt>Debris</dt><dd>${fmt(B.outer_panes_replaced_per_year, 0)} outer panes a year <small>(of ${fmt(glassM2 / 1000, 0)} thousand m² of glass: hits of 3 mm and more crack an outer pane, ${fmt(B.hits_per_year['1 mm'], 0)} a year of 1 mm leave craters, about ${fmt(B.holed_cells_per_year, 1)} a year of 1 cm hole one; the water behind it is a 5 m deep Whipple shield, so the inner pane and the air are untouched; ${fmt(B.spares_t_per_year, 0)} t of spares a year)</small></dd>`;
  }
  function floorSunRow() {
    if (design && design.torus) return `about ${fmt(DRUM6.daylight.town_W_m2.June, 0)}-${fmt(DRUM6.daylight.town_W_m2.equinox, 0)} W/m² of sunlight on the town averaged round the clock, from one side, through the water; `;
    if (!design || !design.drum || !builtCache[DKEY]) return '';
    const d = builtCache[DKEY].drum, a = P / 2 - Math.abs(BETA);
    // through the vault's 5 m of water: 40 % of the energy, 75 % of the visible light, four surfaces 88 % (sim/shield_power.py)
    const wm2 = 1361 * Math.min(Math.sin(a) / P, d.R * Math.cos(a) / (2 * d.len)) * (DR.sized ? 0.40 * 0.88 : 1);
    return `about ${fmt(wm2, 0)} W/m² of sunlight on the floor on average today${DR.sized ? ', through the water (two thirds of the visible light gets through, aqua)' : ''} (Earth's ground: about 180-200 W/m² averaged over day and night), low sun from the open end, each spot in sun half of every turn; `;
  }
  function designDragRow() {                 // altitude lost to drag, for the design on show
    const key = Object.keys(DESIGNS).find(k => DESIGNS[k] === design);
    if (!key || key === 'none' || (DESIGNS[key].drum && !builtCache[DKEY])) return '';
    const d = dragOfDesign(key), r = dragRate(d.area, d.mass) * 86400;
    const q = ORB.density_kg_m3, dg = r < 10 ? 2 : 0;
    return `<dt>Drag</dt><dd>${fmt(r, dg)} m/day lost <small>(${fmt(d.area, 0)} m² facing the flight, ${fmt(d.mass / 1000, 0)} t; ${fmt(r * q.quiet / q.mean, dg)}-${fmt(r * q.active / q.mean, dg)} m/day as the Sun varies)</small></dd>`;
  }
  const srEl = document.getElementById('sr-status');
  // mission date: starts at the moment the page opened and runs with simulated
  // time (orbit time warp), or with the mission calendar during construction
  const missionStart = Date.now();
  const clockDow = document.getElementById('clock-dow'), clockDate = document.getElementById('clock-date'), clockTime = document.getElementById('clock-time');
  const fmtDow = new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' });
  const fmtDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const fmtTime = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  let clockShown = '';
  function showClock(elapsedS) {
    const d = new Date(missionStart + elapsedS * 1000);
    const key = fmtDate.format(d) + fmtTime.format(d);
    if (key === clockShown) return;
    clockShown = key;
    clockDow.textContent = fmtDow.format(d);
    clockDate.textContent = fmtDate.format(d);
    clockTime.textContent = `${fmtTime.format(d)} UTC`;
  }

  // ---------- start menu: one tile per design ----------
  const menu = document.getElementById('menu');
  const tiles = [...menu.querySelectorAll('[data-design]')];
  document.getElementById('facts-module').textContent =
    `${fmt(totalLength, 0)} m × ${fmt(2 * ro)} m · 1 launch · microgravity`;
  {
    const w = RING.spin_rpm[0] * 2 * P / 60;
    document.getElementById('facts-ring').textContent =
      `${fmt(RG.outerD, 0)} m ring · ${RG.launchTotal} launches · ${fmt(w * w * RG.floorR / 9.80665, 2)} g at ${RING.spin_rpm[0]} rpm`;
    document.getElementById('facts-ring2').textContent =
      `${fmt(RG3.outerD, 0)} m ring · ${RG3.launchTotal} launches · ${fmt(w * w * RG3.floorR / 9.80665, 2)} g at ${RING.spin_rpm[0]} rpm`;
  }
  // the drum tiles' facts need each drum's full parts list (about a quarter of a
  // second): worked out the first time the menu is shown, not on every load
  let drumFactsDone = false;
  function drumFacts() {
    if (drumFactsDone) return;
    drumFactsDone = true;
    const k0 = DKEY;
    useDrum('drum');
    const d1 = drumGeom(1);
    document.getElementById('facts-drum').textContent =
      `${fmt(2 * d1.R, 0)} m drum · ${fmt(d1.g, 2)} g at ${DR.spin_rpm} rpm · ${fmt(d1.sectionFloor / 10000, 1)} ha per 100 m section`;
    useDrum('drum5');
    const d5 = drumGeom(1);
    document.getElementById('facts-drum6').textContent =
      `${fmt(DRUM6.outer_diameter_m, 0)} m torus · ${DRUM6.gravity_g} g at ${fmt(DRUM6.spin_rpm, 2)} rpm · ${fmt(DRUM6.people, 0)} people · ${fmt(DRUM6.launches.starship_18m, 0)} launches of an 18 m Starship`;
    document.getElementById('facts-drum5').textContent =
      `${fmt(2 * d5.R, 0)} m drum · ${fmt(d5.g, 2)} g at ${DR.spin_rpm} rpm · ${fmt(d5.sectionFloor / 10000, 1)} ha per section · ${fmt(d5.launches, 0)} launches`;
    useDrum(k0);
  }
  function openMenu() {
    selectDesign('none');
    drumFacts();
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
  // Planned in real seconds with simple, honest physics, then played back
  // faster. Each Starship makes a slow proximity approach and docks at the hub
  // (the first one parks and the hub flies itself out). A free-flying assembly
  // tug with a robot arm moves every part: it turns the whole stack before a
  // burn, burns, coasts while it flips 180 degrees (a loaded stack turns
  // slowly), brakes, then creeps in on small thrusters and berths. Propellant
  // follows the rocket equation; the tug tops up from every Starship. The
  // ring is finally spun up by thrusters on the rim. Everything is a pure
  // function of time, so the slider scrubs both ways.
  const ease = u => u * u * (3 - 2 * u);
  const clamp01 = u => Math.min(1, Math.max(0, u));
  const G0 = 9.80665;
  const TUG = { dry: 6000, tank: 280, isp: 310, thrust: 1780, vEmpty: 0.8, vLoaded: 0.3, vRcs: 0.1, vFinal: 0.04,
    slewEmpty: 3.0, slewLoaded: 0.5, reach: 5.0 };
  const VE = TUG.isp * G0;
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
    m(new THREE.CylinderGeometry(R, R, 18, 48, 1, true, P / 2, P), steelMat).position.y = BAY_Y;
    m(new THREE.CircleGeometry(R, 48).rotateX(-P / 2), steelMat).position.y = 30.02;
    m(new THREE.CircleGeometry(R, 48).rotateX(P / 2), steelMat).position.y = 47.98;
    const nose = [];
    for (let i = 0; i <= 16; i++) nose.push(new THREE.Vector2(R * Math.sqrt(1 - (i / 16) ** 2) + 0.001, 48 + 9 * (1 - Math.cos(i / 16 * P / 2))));
    m(new THREE.LatheGeometry(nose, 48), steelMat);
    m(new THREE.CylinderGeometry(R + 0.03, R + 0.03, 48, 48, 1, true, P / 2 + 0.3, P - 0.6), tileMat).position.y = 24;
    for (const sx of [-1, 1]) {
      m(new THREE.BoxGeometry(3.6, 9, 0.25), tileMat).position.set(sx * (R + 1.7), 6, -1.2);
      m(new THREE.BoxGeometry(2.0, 5, 0.2), tileMat).position.set(sx * (R * 0.75 + 1.0), 51.5, -1.4);
    }
    for (let i = 0; i < 3; i++) {
      const a = i * 2 * P / 3;
      m(new THREE.ConeGeometry(1.1, 2.4, 24, 1, true), steelMat).position.set(1.6 * Math.cos(a), -1.1, 1.6 * Math.sin(a));
    }
    const plume = m(new THREE.ConeGeometry(3.2, 26, 24, 1, true).translate(0, -13, 0), plumeMat.clone());
    plume.position.y = -2.2;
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
  // assembly tug: thrust along local -y (it pushes the payload held below it),
  // main engine exhaust out of the +y face, arm on the -y face
  const AL1 = 2.6, AL2 = 2.6;
  function buildTug() {
    const g = new THREE.Group(), body = new THREE.Group();
    g.add(body);
    const m = (geo, mt, parent) => { const o = new THREE.Mesh(geo, mt); parent.add(o); return o; };
    m(new THREE.BoxGeometry(2.6, 2.6, 2.6), goldMat, body);
    const panels = [-1, 1].map(sx => { const pm = m(new THREE.BoxGeometry(3.2, 0.06, 1.8), pvMat, body); pm.position.set(sx * 2.9, 0.4, 0); pm.userData.sx = sx; return pm; });
    m(new THREE.ConeGeometry(0.6, 1.2, 16, 1, true), steelMat, body).position.y = 1.9;
    const plume = m(new THREE.ConeGeometry(1.0, 9, 16, 1, true).translate(0, -4.5, 0).rotateX(P), plumeMat.clone(), body);
    plume.position.y = 2.5;
    for (const [x, z] of [[1.35, 1.35], [-1.35, 1.35], [1.35, -1.35], [-1.35, -1.35]]) m(new THREE.BoxGeometry(0.3, 0.3, 0.3), steelMat, body).position.set(x, 1.0, z);
    const navs = [[0xff3b30, -1], [0x34c759, 1]].map(([c, sx]) => {      // port red, starboard green, blinking
      const n = m(new THREE.SphereGeometry(0.12, 8, 6), new THREE.MeshBasicMaterial({ color: c, toneMapped: false }), body);
      n.position.set(sx * 1.35, 1.35, 1.35);
      return n;
    });
    const link = L => new THREE.CylinderGeometry(0.14, 0.14, L, 12).translate(0, L / 2, 0);
    const a1 = m(link(AL1), armMat, g), a2 = m(link(AL2), armMat, g);
    const j0 = m(new THREE.SphereGeometry(0.26, 12, 8), armMat, g), j1 = m(new THREE.SphereGeometry(0.24, 12, 8), armMat, g);
    const grip = m(new THREE.BoxGeometry(0.6, 0.6, 0.45), goldMat, g);
    const arcLine = new THREE.Line(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(65 * 3), 3)),
      new THREE.LineDashedMaterial({ color: 0x9fd0ff, dashSize: 2, gapSize: 1.5, transparent: true, opacity: 0.8 }));
    arcLine.frustumCulled = false;
    arcLine.visible = false;
    const tagCanvas = document.createElement('canvas');
    tagCanvas.width = 256; tagCanvas.height = 72;
    const tagTex = new THREE.CanvasTexture(tagCanvas);
    tagTex.colorSpace = THREE.SRGBColorSpace;
    const tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: tagTex, depthTest: false, depthWrite: false, toneMapped: false, sizeAttenuation: false }));
    tag.scale.set(0.11, 0.031, 1);
    tag.center.set(0.5, -0.4);
    tag.renderOrder = 10;
    g.add(tag);
    return { g, body, plume, a1, a2, j0, j1, grip, arcLine, arcOf: null, tag, tagCanvas, tagTex, tagKg: -1, panels, navs };
  }
  // Capture-and-bolt mechanism shown at each joint while it is berthed:
  // six hooked latches swing over the mating flange and pull it in, then
  // twelve structural bolts drive home; the ring lights green when sealed.
  const latchMat = new THREE.MeshStandardMaterial({ color: 0xd9a43a, metalness: 0.7, roughness: 0.35 });
  const boltMat = new THREE.MeshStandardMaterial({ color: 0xb8bec6, metalness: 0.9, roughness: 0.3 });
  function buildLatchRig() {                // built at radius 1, axis +x; scaled per joint
    const g = new THREE.Group();
    const ringMat = new THREE.MeshStandardMaterial({ color: 0x8a9098, metalness: 0.8, roughness: 0.35, emissive: 0x000000 });
    g.add(new THREE.Mesh(new THREE.TorusGeometry(1.05, 0.05, 8, 48).rotateY(P / 2), ringMat));
    const latches = [], bolts = [];
    for (let i = 0; i < 6; i++) {
      const a = i * P / 3, pivot = new THREE.Group();
      pivot.position.set(-0.08, 1.12 * Math.cos(a), 1.12 * Math.sin(a));
      pivot.rotation.x = a - P / 2;            // local +y points radially outward
      const hook = new THREE.Group();
      hook.add(new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.09, 0.14).translate(0.21, 0, 0), latchMat));
      hook.add(new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.16, 0.14).translate(0.4, -0.08, 0), latchMat));   // the hook tip
      pivot.add(hook); g.add(pivot); latches.push(hook);
    }
    for (let i = 0; i < 12; i++) {
      const a = (i + 0.5) * P / 6;
      const b = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.22, 8).rotateZ(P / 2), boltMat);
      b.position.set(0, 0.96 * Math.cos(a), 0.96 * Math.sin(a));
      g.add(b); bolts.push(b);
    }
    g.visible = false;
    return { g, latches, bolts, ringMat };
  }
  const _Y = new THREE.Vector3(0, 1, 0), _a = new THREE.Vector3(), _e = new THREE.Vector3(), _p = new THREE.Vector3();
  function setLink(mesh, from, to, len) {
    _a.subVectors(to, from);
    mesh.position.copy(from);
    mesh.scale.set(1, Math.max(0.01, _a.length() / len), 1);
    mesh.quaternion.setFromUnitVectors(_Y, _a.normalize());
  }
  function poseArm(T, tugM, grab, stowF = 1) {   // grab: world point, or null for the folded arm (stowF 0 = stowed tight)
    const base = new THREE.Vector3(0, -1.45, 0).applyMatrix4(tugM);
    const target = grab ? grab.clone() : new THREE.Vector3().lerpVectors(new THREE.Vector3(0.5, -1.7, 0.9), new THREE.Vector3(1.1, -2.6, 0.9), stowF).applyMatrix4(tugM);
    const dir = new THREE.Vector3().subVectors(target, base);
    const d = THREE.MathUtils.clamp(dir.length(), 0.5, (AL1 + AL2) * 0.985);
    dir.normalize();
    const tgt = base.clone().addScaledVector(dir, d);
    const along = (AL1 * AL1 - AL2 * AL2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, AL1 * AL1 - along * along));
    const side = new THREE.Vector3(1, 0, 0).transformDirection(tugM);
    const pole = side.addScaledVector(dir, -dir.dot(side)).normalize();
    const elbow = base.clone().addScaledVector(dir, along).addScaledVector(pole, h);
    setLink(T.a1, base, elbow, AL1); setLink(T.a2, elbow, tgt, AL2);
    T.j0.position.copy(base); T.j1.position.copy(elbow); T.grip.position.copy(tgt);
  }

  // ---- planner ----------------------------------------------------------
  // An actor (the tug, or a module flying itself) records time segments; each
  // segment knows how to evaluate position, attitude and propellant at time t.
  function makeActor(pos, quat, opts) {
    return { t: 0, p: pos.clone(), q: quat.clone(), p0: pos.clone(), q0: quat.clone(), fuel: opts.fuel ?? 0, fuel0: opts.fuel ?? 0, dry: opts.dry, held: 0, segs: [], ...opts };
  }
  const mass = A => A.dry + A.fuel + A.held;
  function pushSeg(A, dur, label, evalFn, fuelUse = 0, kind = 'hold') {
    const s = { t0: A.t, t1: A.t + Math.max(dur, 0.001), label, eval: evalFn, f0: A.fuel, f1: A.fuel - fuelUse, kind };
    A.segs.push(s); A.t = s.t1; A.fuel = s.f1;
    return s;
  }
  function slewRate(A) { return A.held > 0 ? THREE.MathUtils.lerp(TUG.slewEmpty, TUG.slewLoaded, Math.min(1, A.held / 40000)) : TUG.slewEmpty; }
  function slewCost(A, deg) { return 0.0004 * (mass(A) / 1000) * deg; }
  function wait(A, dur, label, refuelTo) {
    const p = A.p.clone(), q = A.q.clone();
    const s = pushSeg(A, dur, label, () => ({ p, q }));
    if (refuelTo != null) { s.f1 = refuelTo; A.fuel = refuelTo; }
  }
  function slewTo(A, q1, label) {
    const deg = THREE.MathUtils.radToDeg(A.q.angleTo(q1));
    if (deg < 0.5) { A.q.copy(q1); return; }
    const p = A.p.clone(), q0 = A.q.clone(), qq = q1.clone();
    pushSeg(A, deg / slewRate(A), label, u => ({ p, q: new THREE.Quaternion().slerpQuaternions(q0, qq, ease(u)) }), slewCost(A, deg), 'slew');
    A.q.copy(q1);
  }
  // Relative motion near the station follows the Clohessy-Wiltshire (Hill)
  // equations in the station's orbital frame: +x along the flight path,
  // +y radial (up, away from Earth), +z orbit normal; n = orbital rate.
  // Coasting objects drift on curved arcs; staying put away from the
  // station's centre costs a little thrust all the time.
  function cw(p0, v0, t) {
    const n = OMEGA, s = Math.sin(n * t), c = Math.cos(n * t);
    const r0 = p0.y, a0 = p0.x, c0 = p0.z, dr = v0.y, da = v0.x, dc = v0.z;
    return {
      p: new THREE.Vector3(
        6 * (s - n * t) * r0 + a0 - (2 / n) * (1 - c) * dr + ((4 * s - 3 * n * t) / n) * da,
        (4 - 3 * c) * r0 + (s / n) * dr + (2 / n) * (1 - c) * da,
        c0 * c + (dc / n) * s),
      v: new THREE.Vector3(
        6 * n * (c - 1) * r0 - 2 * s * dr + (4 * c - 3) * da,
        3 * n * s * r0 + c * dr + 2 * s * da,
        -c0 * n * s + dc * c),
    };
  }
  function cwStartVelocity(p0, p1, T) {      // velocity needed at p0 to coast to p1 in time T
    const n = OMEGA, s = Math.sin(n * T), c = Math.cos(n * T);
    const zero = cw(p0, new THREE.Vector3(), T).p;  // where we drift with no push
    const er = p1.y - zero.y, ea = p1.x - zero.x;
    const b11 = s / n, b12 = (2 / n) * (1 - c), b21 = -(2 / n) * (1 - c), b22 = (4 * s - 3 * n * T) / n;
    const det = b11 * b22 - b12 * b21;
    const dr = (er * b22 - b12 * ea) / det, da = (b11 * ea - b21 * er) / det;
    const dc = (p1.z - p0.z * c) * n / s;
    return new THREE.Vector3(da, dr, dc);
  }
  function rcsTo(A, p1, speed, label) {      // slow, actively controlled move on small thrusters
    const d = A.p.distanceTo(p1);
    if (d < 0.01) return;
    const p0 = A.p.clone(), pp = p1.clone(), q = A.q.clone(), dur = d / speed + 10;
    const yAvg = Math.abs((p0.y + pp.y) / 2), zAvg = Math.abs((p0.z + pp.z) / 2);
    const keep = dur * (3 * OMEGA * OMEGA * yAvg + OMEGA * OMEGA * zAvg + 2 * OMEGA * speed);   // fighting the drift
    pushSeg(A, dur, label, u => ({ p: new THREE.Vector3().lerpVectors(p0, pp, ease(u)), q }),
      mass(A) * (1 - Math.exp(-(2 * speed + keep) / VE)), 'rcs');
    A.p.copy(p1);
  }
  function transfer(A, p1, label) {          // two burns with an orbital-arc coast between them
    const dist = A.p.distanceTo(p1);
    if (dist < 18) { rcsTo(A, p1, TUG.vRcs, label + ' (thrusters)'); return; }
    const vmax = A.held > 0 ? TUG.vLoaded : TUG.vEmpty;
    const qFor = (q, dir) => new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0).applyQuaternion(q), dir).multiply(q);
    let T = Math.max(dist / vmax, 90), dv1, dv2, q1, q2, slewT = 0;
    for (let it = 0; it < 3; it++) {           // the coast must leave time to turn the stack between the burns
      dv1 = cwStartVelocity(A.p, p1, T);
      dv2 = cw(A.p, dv1, T).v.negate();
      q1 = qFor(A.q, dv1.clone().normalize());
      q2 = qFor(q1, dv2.clone().normalize());
      slewT = THREE.MathUtils.radToDeg(q1.angleTo(q2)) / slewRate(A);
      if (T >= slewT + 30) break;
      T = slewT + 30;
    }
    const p0 = A.p.clone(), v0 = dv1.clone(), arc = { p0, v0, T };
    slewTo(A, q1, 'turning to burn');
    A.segs[A.segs.length - 1] && (A.segs[A.segs.length - 1].arc = arc);
    const m = mass(A);
    const f1 = m * (1 - Math.exp(-dv1.length() / VE)), f2 = m * (1 - Math.exp(-dv2.length() / VE));
    const tb1 = dv1.length() * m / TUG.thrust, tb2 = dv2.length() * m / TUG.thrust;
    pushSeg(A, tb1, label + `, burn ${(dv1.length() * 100).toFixed(0)} cm/s`, () => ({ p: p0, q: q1 }), f1, 'burn').arc = arc;
    const turnFrac = Math.min(1, slewT / T);
    pushSeg(A, T, label + ', coasting on an orbital arc', u => ({
      p: cw(p0, v0, u * T).p,
      q: new THREE.Quaternion().slerpQuaternions(q1, q2, ease(clamp01((u - (1 - turnFrac) * 0.5) / turnFrac))) }),
      slewCost(A, THREE.MathUtils.radToDeg(q1.angleTo(q2))), 'coast').arc = arc;
    const pe = p1.clone();
    pushSeg(A, tb2, label + `, braking burn ${(dv2.length() * 100).toFixed(0)} cm/s`, () => ({ p: pe, q: q2 }), f2, 'burn').arc = arc;
    A.p.copy(p1); A.q.copy(q2);
  }
  const poseOf = M4 => { const p = new THREE.Vector3(), q = new THREE.Quaternion(), s3 = new THREE.Vector3(); M4.decompose(p, q, s3); return { p, q }; };
  // where the tug holds each kind of item: modules and nodes from their +y side,
  // spoke segments (14.5 m long, lying lengthwise in the bay) from their side (+x)
  const GRAB_DIR = k => (k === 'seg' ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0));
  const GRAB_ROT = k => (k === 'seg' ? new THREE.Matrix4().makeRotationZ(-P / 2) : new THREE.Matrix4());
  const RAD = k => ({ mod: 3.8, single: 3.8, seg: RING.spoke_radius_m, node: RING.node_radius_m })[k];
  const holdM = (k, d) => new THREE.Matrix4().makeTranslation(GRAB_DIR(k).multiplyScalar(d)).multiply(GRAB_ROT(k));
  const tugFrom = (M4, k, d) => new THREE.Matrix4().copy(M4).multiply(holdM(k, d));
  const offsetY = (M4, d) => new THREE.Matrix4().copy(M4).multiply(new THREE.Matrix4().makeTranslation(0, d, 0));

  const SHIP_IN = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0))
    .setPosition(0, BAY_Y, 0);            // payload frame in the bay: its x along the ship, its +y out through the doors
  function slotsHex(n) {
    const out = [new THREE.Vector3(0, 0, 0)];
    for (let i = 0; i < 6; i++) out.push(new THREE.Vector3(0, 2.15 * Math.sin(i * P / 3), 2.15 * Math.cos(i * P / 3)));
    // segments lie along the bay; their own +y (outward along the spoke) points out through the doors
    // a segment's axis (its y) lies along the bay; its side (x) faces the doors, where the tug grips it
    return out.slice(0, n).map(v => new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1)).setPosition(v));
  }
  function slotsNodes(n) {
    const out = [];
    for (let i = 0; i < n; i++) {
      const layer = Math.floor(i / 4), q = i % 4;
      out.push(new THREE.Matrix4().makeTranslation(-6.4 + layer * 3.2, (q < 2 ? -1 : 1) * 1.75, (q % 2 ? -1 : 1) * 1.75));
    }
    return out;
  }
  // ---------- launch windows, phasing, Starship propellant and drag (station/launch.json) ----------
  // A Starship reaches the station's plane only when its pad passes under it:
  // about once a day per pad, and the plane drifts back ~5 deg/day (J2), so
  // the window comes ~24 min earlier each day. Times here are mission calendar
  // seconds; 0 is the first launch from LC-39A, which sets the plane.
  // (all per orbit: recomputed by setOrbit; in the sun-synchronous orbit the
  // plane turns forward 0.9856 deg/day with the Sun and only southward
  // launches on the descending pass can reach it)
  let LI, NODE_RATE, WIN_RATE, WIN_PERIOD, U_REF, PADS;
  const SHIP = LAUNCH.starship, SHIP_VE = SHIP.isp_vac_s * G0;
  const nAt = altKm => Math.sqrt(MU / (RE + altKm * 1000) ** 3);
  const hohmann = (r1, r2) => { const at = (r1 + r2) / 2;
    return Math.abs(Math.sqrt(MU * (2 / r1 - 1 / at)) - Math.sqrt(MU / r1)) + Math.abs(Math.sqrt(MU / r2) - Math.sqrt(MU * (2 / r2 - 1 / at))); };
  const lonOnPlane = u => Math.atan2(Math.cos(LI) * Math.sin(u), Math.cos(u));      // longitude from the node at argument of latitude u
  const uOverPad = (latDeg, pass) => { const s = Math.asin(Math.sin(THREE.MathUtils.degToRad(latDeg)) / Math.sin(LI)); return pass === 'ascending' ? s : P - s; };
  const wrap2P = x => ((x % (2 * P)) + 2 * P) % (2 * P);
  const REF_PAD = LAUNCH.sites.florida.pads[0];
  const DR_ANG = THREE.MathUtils.degToRad(LAUNCH.insertion_downrange_deg);
  function padInfo(siteKey, pad) {
    const site = LAUNCH.sites[siteKey], u = uOverPad(pad.lat_deg, ORB.passes[siteKey]);
    const off = THREE.MathUtils.degToRad(pad.lon_deg - REF_PAD.lon_deg) + lonOnPlane(U_REF) - lonOnPlane(u);
    return { siteKey, site, pad, name: pad.name, u, t0: (wrap2P(-off + P) - P) / WIN_RATE };   // its window on day 0, within half a day of the first launch
  }
  onOrbit(() => {
    LI = THREE.MathUtils.degToRad(ORB.inclination_deg);
    NODE_RATE = -1.5 * OMEGA * LAUNCH.j2 * (LAUNCH.earth_equatorial_radius_m / A) ** 2 * Math.cos(LI);
    WIN_RATE = LAUNCH.earth_rotation_rad_s - NODE_RATE;
    WIN_PERIOD = 2 * P / WIN_RATE;              // about 23 h 36 min at 51.6 deg, 23 h 56 min in the sun-synchronous orbit
    U_REF = uOverPad(REF_PAD.lat_deg, ORB.passes.florida);
    PADS = { fl: LAUNCH.sites.florida.pads.map(p => padInfo('florida', p)), la: padInfo('louisiana', LAUNCH.sites.louisiana.pads[0]) };
  });
  const hash01 = (a, b) => { let h = (a * 374761393 + b * 668265263) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  // window k of a site is lost to weather (seeded, so every replay is the same); the first launch is never scrubbed
  const scrubbed = (siteNo, k, p) => k > 0 && hash01(siteNo + 7, k) < p;
  function makeLaunchPlan(sites, cadence) {
    const used = new Map();
    let cursor = 0;
    function slots(k) {                      // launches possible in daily window k, in time order
      const out = [], fl = PADS.fl[k % PADS.fl.length];
      if (!scrubbed(0, k, LAUNCH.sites.florida.weather_scrub)) out.push({ pi: fl, t: fl.t0 + k * WIN_PERIOD, dt: 0, padName: fl.name });
      if (sites === 'la' && !scrubbed(1, k, LAUNCH.sites.louisiana.weather_scrub)) {
        const L = LAUNCH.sites.louisiana, n = L.launches_per_window;
        for (let j = 0; j < n; j++) {
          const dt = (j - (n - 1) / 2) * L.spacing_s;
          out.push({ pi: PADS.la, t: PADS.la.t0 + k * WIN_PERIOD + dt, dt, padName: `Louisiana pad ${j + 1}` });
        }
      }
      return out.filter(sl => sl.t >= 0).sort((a, b) => a.t - b.t);
    }
    return {
      // the next free launch at or after window minK (cadence: every n-th window);
      // ok(slot) can turn down a slot, e.g. one that would arrive long before it is needed
      take(minK = 0, ok = () => true) {
        let k = Math.ceil(Math.max(cursor, minK) / cadence) * cadence, scrubs = 0;
        for (;;) {
          const s = slots(k);
          if (!s.length) scrubs++;
          for (let i = 0; i < s.length; i++) {
            const key = k * 64 + i;
            if (used.has(key)) continue;
            const slot = { ...s[i], k, scrubs };
            if (!ok(slot)) continue;
            used.set(key, true); cursor = k;
            return slot;
          }
          k += cadence;
        }
      },
    };
  }
  // one Starship's flight: liftoff, insertion at ~220 km, phasing, rendezvous; f.tArr = 2 km behind the station
  function flightOf(slot, first) {
    const tIns = slot.t + LAUNCH.ascent_s, hIns = LAUNCH.insertion_altitude_km;
    const dogleg = SPEED * Math.sin(LI) * LAUNCH.earth_rotation_rad_s * Math.abs(slot.dt);   // plane change for launching off the window
    const f = { slot, tL: slot.t, tIns, phasingS: 0, phaseDeg: 0, hp: hIns, dogleg,
      dvRdv: hohmann(RE + hIns * 1000, A) + dogleg };
    if (first) { f.tArr = tIns + LAUNCH.first_ship_circularise_s; return f; }
    const uSt = U_REF + DR_ANG + OMEGA * (tIns - LAUNCH.ascent_s);                 // the station started where the first ship was inserted
    const theta = wrap2P(uSt - (slot.pi.u + DR_ANG));                              // how far the station is ahead
    const minS = LAUNCH.min_phasing_h * 3600;
    f.phaseDeg = THREE.MathUtils.radToDeg(theta);
    f.phasingS = theta / (nAt(hIns) - OMEGA);
    if (f.phasingS < minS) {                   // small angle: a higher, slower phasing orbit
      f.phasingS = minS;
      f.hp = ((MU / (OMEGA + theta / minS) ** 2) ** (1 / 3) - RE) / 1000;
    }
    f.dvRdv += SHIP.terminal_dv_m_s;
    f.tArr = tIns + f.phasingS + LAUNCH.rendezvous_extra_s;
    return f;
  }
  // Starship propellant, counted back from what it must keep: landing reserve and margin, the deorbit burn,
  // any reboost it gives the station, the terminal approach and the phasing burns (rocket equation, RVac)
  function shipPropellant(f, payloadKg, reboostKg) {
    const dry = SHIP.dry_t * 1000, keep = (SHIP.landing_reserve_t + SHIP.margin_t) * 1000;
    const undock = (dry + keep) * Math.exp(SHIP.deorbit_dv_m_s / SHIP_VE) - dry;
    const dock = undock + reboostKg;
    const at2km = (dry + payloadKg + dock) * Math.exp(SHIP.terminal_dv_m_s / SHIP_VE) - dry - payloadKg;
    const ins = (dry + payloadKg + at2km) * Math.exp((f.dvRdv - SHIP.terminal_dv_m_s) / SHIP_VE) - dry - payloadKg;
    return { ins, at2km, dock, undock, keep };
  }
  const nextWindowAfter = (pi, c) => pi.t0 + Math.ceil((c - pi.t0) / WIN_PERIOD) * WIN_PERIOD;
  // atmospheric drag: altitude lost per second = sqrt(mu a) rho Cd A/m
  const dragRate = (areaM2, massKg, rho = ORB.density_kg_m3.mean) => Math.sqrt(MU * A) * rho * LAUNCH.drag.cd * areaM2 / massKg;
  function dragOfDesign(key) {                 // frontal area along the flight direction (+x) and mass of the finished design
    if (key === 'module') return { area: (totalLength * 2 * H.outer_radius_m + P * H.outer_radius_m ** 2) / 2, mass: dryMass * 1000 };
    if (DESIGNS[key].torus) return { area: 2 * (DRUM6.radius_m + DRUM6.shield.skin_gap_m) * 2 * T6OUT, mass: DRUM6.total_t * 1000 };   // side on: the ring's outer diameter by the tube's
    if (DESIGNS[key].drum) { const d = builtCache[DKEY].drum; return { area: 2 * d.R * d.len, mass: (d.shield ? d.shield.sz.total_t : d.mass) * 1000 }; }   // with its shield, as built
    const rg = DESIGNS[key].rg;
    return { area: rg.outerD * 2 * H.outer_radius_m + 2 * rg.floorR * 2 * RING.spoke_radius_m, mass: rg.mass * 1000 };
  }
  // ---------- build physics (station/launch.json build_physics) ----------
  // Air density follows an 11-year solar cycle over the mission calendar (log-symmetric between the
  // orbit's quiet and active values, maxima at 2025 and 2036), and drag acts on what is built so far.
  const BP = LAUNCH.build_physics, YEAR_MS = 365.25 * 86400 * 1000;
  const yearAt = c => 1970 + (missionStart + c * 1000) / YEAR_MS;
  const solarPhase = c => 0.5 * (1 + Math.cos(2 * P * (yearAt(c) - BP.solar_max_year) / BP.solar_cycle_years));   // 1 at maximum, 0 at minimum
  const rhoAt = c => { const q = ORB.density_kg_m3.quiet, a = ORB.density_kg_m3.active; return q * Math.pow(a / q, solarPhase(c)); };
  // the time integral of density, tabulated every 6 hours from the first launch (rebuilt when the orbit changes)
  const RHO_STEP = 6 * 3600;
  let rhoTab = null;
  function rhoInt(c) {
    c = Math.max(0, c);
    if (!rhoTab || rhoTab.orb !== ORB) rhoTab = { orb: ORB, v: [0] };
    const v = rhoTab.v, k = Math.floor(c / RHO_STEP);
    while (v.length <= k + 1) { const i = v.length - 1; v.push(v[i] + RHO_STEP * rhoAt((i + 0.5) * RHO_STEP)); }   // midpoint rule
    return v[k] + (v[k + 1] - v[k]) * (c / RHO_STEP - k);
  }
  const dragK = (area, mass) => Math.sqrt(MU * A) * LAUNCH.drag.cd * area / Math.max(1, mass);   // sink rate per kg/m3 of air
  // Altitude over the build: the body (area facing the flight, mass) changes as parts arrive; the sink
  // rate is dragK(body) x density at that moment, integrated over the calendar. Docked Starships reboost.
  function makeAltitude(area, mass) {
    const segs = [{ c: 0, k: dragK(area, mass), D0: 0, area, mass }], boosts = [];
    const segAt = c => { let lo = 0, hi = segs.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (segs[m].c <= c) lo = m; else hi = m - 1; } return segs[lo]; };
    const D = c => { const s = segAt(c); return s.D0 + s.k * (rhoInt(c) - rhoInt(s.c)); };   // metres sunk since the first launch, no reboosts
    const lastBoost = c => { let lo = 0, hi = boosts.length; while (lo < hi) { const m = (lo + hi) >> 1; if (boosts[m].c <= c) lo = m + 1; else hi = m; } return lo ? boosts[lo - 1].c : 0; };
    const at = c => ALT - (D(Math.max(0, c)) - D(lastBoost(Math.max(0, c))));
    return { segs, boosts, at,
      rate: c => segAt(c).k * rhoAt(c),        // m/s sinking at calendar time c
      body: c => segAt(c),
      setBody(c, a2, m2) {                     // from calendar time c on, the station is this big and this heavy
        const last = segs[segs.length - 1];
        c = Math.max(c, last.c);
        if (c === last.c) { last.k = dragK(a2, m2); last.area = a2; last.mass = m2; return; }
        segs.push({ c, k: dragK(a2, m2), D0: D(c), area: a2, mass: m2 });
      },
      reboostIfLow(c, stackKg) {
        const h = at(c);
        if (h > ORB.reboost_below_km * 1000) return null;
        const dv = SPEED * (ALT - h) / (2 * A);            // two small burns, Hohmann
        const b = { c, from: h, dv, kg: stackKg * (1 - Math.exp(-dv / SHIP_VE)) };
        boosts.push(b); boosts.sort((x, y) => x.c - y.c);
        return b;
      } };
  }
  // Holding still against the tide next to an unspun station: about n^2 (1.9 |in-plane offset| + |cross-track
  // offset|), the in-plane term averaged over the station's turn relative to the local vertical (3 n^2 x 2/pi).
  const tideAcc = p => OMEGA * OMEGA * (1.9 * Math.hypot(p.x, p.y) + Math.abs(p.z));
  // One tug leg of length d at speed v from p0 to p1 (station frame, axis along the orbit normal): start and
  // stop, the Coriolis term of a straight line through the rotating frame, the tide for the leg's time, and
  // `hold` seconds of holding at p1 (final approach and berthing with the part still free).
  function legDv(p0, p1, v, hold = 0) {
    const d = p0.distanceTo(p1), mid = _legMid.addVectors(p0, p1).multiplyScalar(0.5);
    return 2 * v + 2 * OMEGA * d + tideAcc(mid) * d / v + tideAcc(p1) * hold;
  }
  const _legMid = new THREE.Vector3();
  const rocket = (massKg, dv, isp) => massKg * (Math.exp(dv / (isp * G0)) - 1);   // propellant to give massKg a dv, carried along
  // spin-up: give the finished station (air and water included) its angular momentum with thrusters at radius rT
  const spinUpKg = (inertia, rT, w) => rocket(inertia / (rT * rT), w * rT, BP.spinup_isp_s);
  // what you see: the last 2 km. A Clohessy-Wiltshire arc up from behind and below,
  // a hold 250 m out, 10 cm/s to 30 m, a hold, 5 cm/s to contact. Leaving: back out
  // 30 m, a small retrograde burn, and orbital mechanics carry it down and away.
  const APP_ARC = 2400, APP_H1 = 600, APP_IN1 = 2200, APP_H2 = 300, APP_IN2 = 600;
  const ARRIVE = APP_ARC + APP_H1 + APP_IN1 + APP_H2 + APP_IN2;
  const LEAVE_BACK = 300, LEAVE_DRIFT = 1800, LEAVE = LEAVE_BACK + LEAVE_DRIFT;
  const DOCK = 300, DOORS = 300, GRAPPLE = 300, REFUEL = 900, SPINUP = 5400;
  const BERTH = JOINTS.catalogue.module_port.time_s.capture + JOINTS.catalogue.module_port.time_s.hard_capture;   // IDSS: soft, then hard capture (sim/joints.py)
  function shipPath(pose) {
    const pf = new THREE.Vector3().setFromMatrixPosition(pose);
    const out = new THREE.Vector3().setFromMatrixColumn(pose, 1).negate().normalize();   // nose is local +y; it comes in nose first
    const p250 = pf.clone().addScaledVector(out, 250), p30 = pf.clone().addScaledVector(out, 30);
    const far = p250.clone().add(new THREE.Vector3(-2400, -600, 0));
    return { pf, out, p250, p30, far, v0: cwStartVelocity(far, p250, APP_ARC),
      vLeave: out.clone().multiplyScalar(0.1).add(new THREE.Vector3(-0.4, 0, 0)) };
  }
  function shipApproachAt(S, u, p) {          // u: seconds since the approach began; writes p, returns [plume, label]
    if (u < APP_ARC) {
      p.copy(cw(S.far, S.v0, u).p);
      return [u < 40 || u > APP_ARC - 60 ? 0.5 : 0, u > APP_ARC - 60 ? 'Starship braking 250 m out' : 'Starship closing in on an orbital arc'];
    }
    u -= APP_ARC;
    if (u < APP_H1) { p.copy(S.p250); return [0, 'Starship holding 250 m out, waiting for go'] }
    u -= APP_H1;
    if (u < APP_IN1) { p.lerpVectors(S.p250, S.p30, u / APP_IN1); return [0, 'Starship approaching at 10 cm/s'] }
    u -= APP_IN1;
    if (u < APP_H2) { p.copy(S.p30); return [0, 'Starship holding 30 m out'] }
    u -= APP_H2;
    p.lerpVectors(S.p30, S.pf, ease(clamp01(u / APP_IN2)));
    return [0, 'Starship final approach at 5 cm/s'];
  }
  function shipLeaveAt(S, u, p) {
    if (u < LEAVE_BACK) { p.lerpVectors(S.pf, S.p30, ease(u / LEAVE_BACK)); return [0, 'Starship backing out'] }
    u -= LEAVE_BACK;
    p.copy(cw(S.p30, S.vLeave, u).p);
    return [u < 30 ? 0.35 : 0, 'Starship leaving: a small retrograde burn drops it below and away'];
  }
  // mission day (counted in UTC days from the first launch's date) and UTC time of day
  const fmtUTC = c => { const d = Math.floor(((missionStart % 86400000) / 1000 + Math.max(0, c)) / 86400) + 1;
    return `day ${d}, ${fmtTime.format(new Date(missionStart + c * 1000))} UTC`; };
  const fmtH = s => s >= 86400 * 1.5 ? `${(s / 86400).toFixed(1)} days` : `${Math.round(s / 3600)} h`;
  function launchLine(f, n, c) {               // the spoken story of one flight at calendar time c
    const from = `${f.slot.padName}`, scr = f.slot.scrubs ? `, after ${f.slot.scrubs} weather scrub${f.slot.scrubs > 1 ? 's' : ''}` : '';
    if (c < f.tL) return `Starship ${n} launches from ${from} at ${fmtUTC(f.tL)}${scr}, then ${fmtH(f.phasingS)} of phasing`;
    if (c < f.tIns) return `Starship ${n} climbing from ${from}`;
    return `Starship ${n} launched from ${from} at ${fmtUTC(f.tL)}, ${f.phasingS ? `${fmtH(f.phasingS)} of phasing from ${Math.round(f.hp)} km` : `raising its orbit to ${ORB.altitude_km} km`}`;
  }

  function makeTimeline(key, built) {
    const c = Math.SQRT1_2;
    const docked = new THREE.Matrix4().makeBasis(new THREE.Vector3(-c, c, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(c, c, 0))
      .setPosition(0, 0, -(totalLength / 2 + 57));                   // nose on the hub's lower port, doors facing a gap between spokes
    const parked = new THREE.Matrix4().copy(docked).premultiply(new THREE.Matrix4().makeTranslation(-35, -25, -40));
    const homeM = new THREE.Matrix4().makeRotationX(P).setPosition(0, 0, totalLength / 2 + 6);   // tug berth above the hub
    const launches = [], items = [], segPool = [], nodePool = [], rackSlots = [];
    const costEv = key === 'module' ? [] : [{ t: 0, k: 'tug', q: 1 }];   // start price: the tug, bought before the first launch
    const tug = makeActor(new THREE.Vector3().setFromMatrixPosition(homeM), new THREE.Quaternion().setFromRotationMatrix(homeM),
      { dry: TUG.dry, fuel: TUG.tank });
    const ships = [];
    let clock = 0, launchNo = 0;
    const HOLD = 900, holds = [], bps = [{ t: 0, c: 0 }];
    const plan = makeLaunchPlan(build.sites, build.cadence);
    // drag on what is there: each part adds its mean projected area (surface / 4), scaled so the finished
    // station has the frontal area of dragOfDesign; a docked Starship adds its own area and mass while it stays
    const drag = dragOfDesign(key), alt = makeAltitude(0, 0);
    const cylS = (r, l) => (2 * P * r * l + 2 * P * r * r) / 4;
    const SQ = { mod: cylS(ro, totalLength), single: cylS(ro, totalLength), seg: cylS(RING.spoke_radius_m, RING.spoke_segment_length_m),
      node: P * RING.node_radius_m ** 2 };
    const rgD = built.rg, sAll = rgD ? (rgD.N + RING.hub_modules) * SQ.mod + rgD.spokeSegs * SQ.seg + (rgD.tilted ? 0 : rgD.N) * SQ.node : SQ.single;
    const aScale = drag.area / sAll, SHIP_S = cylS(4.5, 50), SHIP_KG = (SHIP.dry_t + SHIP.landing_reserve_t + SHIP.margin_t) * 1000;
    let delivered = 0, deliveredS = 0, prevShip = null;
    function calOf(t) {                        // mission calendar time for a playback time
      let k = bps.length - 1;
      while (k > 0 && bps[k].t > t) k--;
      const a = bps[k], b = bps[k + 1];
      if (a.hold && b) return a.c + (b.c - a.c) * clamp01((t - a.t) / (b.t - a.t));
      return a.c + (t - a.t);
    }
    const KG = { mod: dryMass * 1000, single: dryMass * 1000, seg: RING.spoke_segment_mass_t * 1000, node: RING.node_mass_t * 1000 };
    const newItem = (kind, obj, slot, launch) => {
      const it = { kind, obj, slot, launch, track: [], placedAt: Infinity, target: null };
      items.push(it); return it;
    };
    // a ship visit: arrive, dock, open; returns when the tug may start
    function shipVisit(label, shipPose, contents) {
      // each Starship takes the next launch window (every `cadence` windows, weather
      // permitting), phases up to the station and is seen from 2 km out; a ship
      // that arrives while the station is busy holds 2 km away. Long waits play
      // as a short hold while the mission calendar jumps ahead.
      const first = launchNo === 0, n = ++launchNo, now = calOf(clock);
      // no point launching to wait days in orbit: earliest window that cannot arrive long before the station is free
      const slot = plan.take(first ? 0 : Math.ceil((now - 40 * 3600) / WIN_PERIOD), sl => first || flightOf(sl, false).tArr >= now - 6 * 3600);
      const f = flightOf(slot, first);
      const payloadKg = contents.reduce((s, it) => s + KG[it.kind], 0);
      let cStart = Math.max(f.tArr, now);
      f.heldS = Math.max(0, now - f.tArr);
      if (first) { bps[0].c = cStart; }
      else if (cStart - now > HOLD) {
        bps.push({ t: clock, c: now, hold: true });
        holds.push({ t0: clock, t1: clock + HOLD, days: (cStart - now) / 86400, f, n });
        clock += HOLD;
        bps.push({ t: clock, c: cStart });
      } else clock += cStart - now;
      const L = { label, t0: clock, pose: shipPose, items: contents, f, n, path: shipPath(shipPose) };
      costEv.push({ t: clock, k: 'launch', q: 1 });                       // each launch: vehicle + fuel (1/3)
      contents.forEach(it => costEv.push({ t: clock, k: it.kind === 'single' ? 'mod' : it.kind, q: 1 }));
      L.tDocked = L.t0 + ARRIVE + DOCK;
      L.tOpen = L.tDocked + DOORS;
      // drag: the body changes as the last ship leaves and this one docks with its parts
      if (prevShip && prevShip.tGone !== undefined) alt.setBody(calOf(prevShip.tGone), deliveredS * aScale, delivered);
      deliveredS += contents.reduce((s, it) => s + SQ[it.kind], 0);
      alt.setBody(calOf(L.tDocked), deliveredS * aScale + SHIP_S, delivered + payloadKg + SHIP_KG);
      prevShip = L;
      // the docked Starship reboosts the station if it has sunk too far
      L.reboost = alt.reboostIfLow(calOf(L.tDocked), delivered + payloadKg + SHIP.dry_t * 1000);
      if (L.reboost) costEv.push({ t: L.tDocked + 600, k: 'reboost', q: L.reboost.kg });
      delivered += payloadKg;
      L.prop = shipPropellant(f, payloadKg, L.reboost ? L.reboost.kg : 0);
      launches.push(L);
      contents.forEach(it => { it.launch = L; it.track.push({ t: L.t0, mode: 'ship' }); });
      return L;
    }
    function shipLeave(L, t) { L.tClose = t; L.tGone = t + DOORS + LEAVE; }
    function itemWorldInShip(it) { return new THREE.Matrix4().multiplyMatrices(it.launch.pose, SHIP_IN).multiply(it.slot); }
    // the tug fetches an item (from a ship bay or from where it sits) and installs it at `target`
    function fetch(it, fromM, refuel, label) {
      const d = RAD(it.kind) + TUG.reach;
      const grabM = tugFrom(fromM, it.kind, d), pre = tugFrom(fromM, it.kind, d + 9);
      const gp = poseOf(grabM), pp = poseOf(pre);
      transfer(tug, pp.p, `tug flying to ${label}`);
      slewTo(tug, gp.q, 'tug turning to line up');
      rcsTo(tug, gp.p, TUG.vFinal, 'tug creeping in');
      wait(tug, GRAPPLE, 'robot arm grappling');
      tug.segs[tug.segs.length - 1].grabbing = it;
      it.track.push({ t: tug.t, mode: 'tug' });
      tug.held = KG[it.kind];
      // top up from the Starship only when below 60 %: a trip uses 5-20 kg, so the tank never runs low
      if (refuel && tug.fuel < 0.6 * TUG.tank) {
        const before = tug.fuel;
        wait(tug, REFUEL, 'tug refuelling from the Starship', TUG.tank);
        costEv.push({ t: tug.t, k: 'tugProp', q: TUG.tank - before });
      }
      rcsTo(tug, poseOf(tugFrom(fromM, it.kind, d + 22)).p, TUG.vRcs, 'pulling it clear');
    }
    function install(it, target, label, finalKind = 'placed') {
      const d = RAD(it.kind) + TUG.reach;
      const tugAt = tugFrom(target, it.kind, d), app = tugFrom(target, it.kind, d + 14);
      const ap = poseOf(app), tp = poseOf(tugAt);
      const way = ap.p.clone().add(new THREE.Vector3(0, 0, 24));
      transfer(tug, way, `carrying ${label}`);
      slewTo(tug, tp.q, 'turning the stack to its docking attitude');
      rcsTo(tug, ap.p, TUG.vRcs, 'descending on thrusters');
      rcsTo(tug, tp.p, TUG.vFinal, 'final approach');
      wait(tug, BERTH, finalKind === 'placed' ? 'berthing and bolting' : 'stowing on the rack');
      if (finalKind === 'placed') tug.segs[tug.segs.length - 1].berth = { it, target: target.clone() };
      it.track.push({ t: tug.t, mode: 'fixed', m: target.clone() });
      if (finalKind === 'placed') it.placedAt = tug.t;
      tug.held = 0;
      rcsTo(tug, poseOf(tugFrom(target, it.kind, d + 10)).p, TUG.vRcs, 'backing off');
    }
    function goHome() {
      const h = poseOf(homeM);
      transfer(tug, h.p.clone().add(new THREE.Vector3(0, 0, 6)), 'tug returning');
      slewTo(tug, h.q, 'tug turning');
      rcsTo(tug, h.p, TUG.vRcs, 'tug parking');
    }
    // a module that flies itself out of the bay to its place (hub, single module)
    let self = null;
    function selfDeploy(it, target, L) {
      const from = itemWorldInShip(it), fp = poseOf(from), tp = poseOf(target);
      self = makeActor(fp.p, fp.q, { dry: KG[it.kind], fuel: 400, t: L.tOpen });
      self.t = L.tOpen;
      self.held = 1;                          // slow, heavy turning
      rcsTo(self, poseOf(offsetY(from, 22)).p, TUG.vRcs, 'module backing out on its own thrusters');
      transfer(self, tp.p.clone().add(new THREE.Vector3(0, 0, 30)), 'module flying itself to its place');
      slewTo(self, tp.q, 'module turning');
      rcsTo(self, tp.p, TUG.vRcs, 'module settling into place');
      it.track.push({ t: self.t0 = L.tOpen, mode: 'self' });
      it.track.push({ t: self.t, mode: 'fixed', m: target.clone() });
      it.placedAt = self.t;
      return self.t;
    }

    let deployT0 = 0, deployT1 = 0, stowLocal = null;
    if (key === 'module') {
      const it = newItem('single', built.moduleObj, new THREE.Matrix4(), null);
      const L = shipVisit('Station module', parked, [it]);
      const tEnd = selfDeploy(it, new THREE.Matrix4(), L);
      shipLeave(L, L.tOpen + 1500);
      clock = Math.max(tEnd, L.tGone);
      launches.forEach(l => { l.t1 = Math.max(l.tGone, tEnd); });
      return finish(null);
    }
    // 1: hub, flying itself out of a parked Starship
    const hub = newItem('mod', built.template, new THREE.Matrix4(), null);
    let L = shipVisit('Hub module', parked, [hub]);
    const tHub = selfDeploy(hub, built.place[0], L);
    shipLeave(L, L.tOpen + 1500);
    L.t1 = Math.max(tHub, L.tGone);
    clock = L.t1;
    // the tug rode up folded on the side of the hub; it releases, unfolds and flies to its berth
    stowLocal = new THREE.Matrix4().makeTranslation(-4, ro + 1.35, 0);
    const stowM = new THREE.Matrix4().multiplyMatrices(built.place[0], stowLocal), sp = poseOf(stowM);
    tug.p.copy(sp.p); tug.q.copy(sp.q); tug.p0.copy(sp.p); tug.q0.copy(sp.q);
    tug.t = tHub;                              // starts as soon as the hub is in place, while the Starship leaves
    const tugAppears = tHub;
    wait(tug, 600, 'assembly tug releasing its launch latches from the hub');
    deployT0 = tug.t;
    wait(tug, 900, 'assembly tug unfolding its solar panels and robot arm');
    deployT1 = tug.t;
    rcsTo(tug, poseOf(new THREE.Matrix4().multiplyMatrices(built.place[0], new THREE.Matrix4().makeTranslation(-4, ro + 10, 0))).p, TUG.vRcs, 'assembly tug backing away from the hub');
    goHome();
    clock = Math.max(tug.t, clock);
    // 2-4: spoke segments
    for (let i = 0; i < built.segPlace.length; i += RING.spoke_segments_per_launch) {
      const n = Math.min(RING.spoke_segments_per_launch, built.segPlace.length - i), slots = slotsHex(n);
      const its = slots.map((sl, k) => { const it = newItem('seg', null, sl, null); it.pool = segPool.length; segPool.push(it); it.target = built.segPlace[i + k]; return it; });
      L = shipVisit(`Spoke segments ${i + 1}-${i + n}`, docked, its);
      tug.t = Math.max(tug.t, L.tOpen);
      its.forEach((it, k) => {
        fetch(it, itemWorldInShip(it), true, 'the Starship bay');
        if (k === its.length - 1) shipLeave(L, tug.t);
        install(it, it.target, `spoke segment ${i + k + 1}`);
      });
      goHome();
      L.t1 = clock = Math.max(tug.t, L.tGone);
    }
    // 5-6: corner nodes; the four at the spoke tips are installed, the rest go on a rack by the hub
    const rg = built.rg;
    for (let r = 0; r < rg.N - RING.spokes; r++) {
      const a = r * 2 * P / (rg.N - RING.spokes) + P / (rg.N - RING.spokes);
      rackSlots.push(new THREE.Matrix4().makeRotationZ(a - P / 2).setPosition(13 * Math.cos(a), 13 * Math.sin(a), totalLength / 2 + 3 + (r % 2) * 3.5));
    }
    let nodeIdx = 0, rackIdx = 0;
    const nodeItems = [];
    for (let i = 0; i < (rg.tilted ? 0 : rg.N); i += RING.nodes_per_launch) {
      const n = Math.min(RING.nodes_per_launch, rg.N - i), slots = slotsNodes(n);
      const its = slots.map(sl => { const it = newItem('node', null, sl, null); it.pool = nodePool.length; nodePool.push(it); nodeItems.push(it); return it; });
      L = shipVisit(`Corner nodes ${i + 1}-${i + n}`, docked, its);
      tug.t = Math.max(tug.t, L.tOpen);
      its.forEach((it, k) => {
        fetch(it, itemWorldInShip(it), true, 'the Starship bay');
        if (k === its.length - 1) shipLeave(L, tug.t);
        if (nodeIdx < RING.spokes) { it.target = built.nodePlace[nodeIdx]; install(it, it.target, `tip node ${nodeIdx + 1}`); nodeIdx++; }
        else { it.rack = rackSlots[rackIdx++]; install(it, it.rack, 'a node to the rack', 'rack'); }
      });
      goHome();
      L.t1 = clock = Math.max(tug.t, L.tGone);
    }
    // 7-30: ring modules, each followed by the node for its far end (from the rack)
    let rackTake = 0;
    built.fill.forEach((f, idx) => {
      const it = newItem('mod', f.tipModule ? built.tipTemplate : built.template, new THREE.Matrix4(), null);
      it.fillRef = f;
      if (f.tipModule) it.set = 'tip';
      L = shipVisit(`Ring module ${idx + 1}`, docked, [it]);
      tug.t = Math.max(tug.t, L.tOpen);
      fetch(it, itemWorldInShip(it), true, 'the Starship bay');
      shipLeave(L, tug.t);
      install(it, built.place[idx + 1], `ring module ${idx + 1}`);
      if (f.node >= 0) {
        const nd = nodeItems[RING.spokes + rackTake++];
        nd.target = built.nodePlace[RING.spokes + rackTake - 1];
        fetch(nd, nd.rack, false, 'the node rack');
        install(nd, nd.target, 'a corner node');
      }
      goHome();
      L.t1 = clock = Math.max(tug.t, L.tGone);
    });
    return finish({ t0: clock, dur: SPINUP });

    function finish(spin) {
      let total = clock + (spin ? spin.dur : 0);
      if (prevShip && prevShip.tGone !== undefined) alt.setBody(calOf(prevShip.tGone), deliveredS * aScale, delivered);
      if (spin) costEv.push({ t: spin.t0, k: 'spinProp', q: COSTS.spinup_propellant_kg });
      costEv.sort((a, b) => a.t - b.t);
      const done = { mod: [], tip: [], seg: [], node: [], single: [] };
      items.forEach(it => { if (isFinite(it.placedAt)) done[it.set || it.kind].push(it.placedAt); });
      Object.values(done).forEach(a => a.sort((x, y) => x - y));
      return { launches, items, done, total, spin, tug, self, segPool, nodePool, holds, cal: calOf, alt, tugAppears: built.rg ? tugAppears : Infinity,
        deploy: built.rg ? { t0: deployT0, t1: deployT1, stowLocal } : null, costEv };
    }
  }

  const build = { on: false, t: 0, playing: false, cadence: 1, sites: 'fl', tl: null, key: null, parts: null, lastLabel: '', shipProp: null };
  function segAt(A, t) {                    // the actor's segment at time t (binary search)
    const s = A.segs;
    if (!s.length || t < s[0].t0) return null;
    let lo = 0, hi = s.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (s[mid].t0 <= t) lo = mid; else hi = mid - 1; }
    return s[lo];
  }
  function actorAt(A, t) {
    const sg = segAt(A, t);
    if (!sg) return { p: A.p0, q: A.q0, fuel: A.fuel0, seg: { kind: 'hold', label: '' }, u: 0, active: false };
    const u = clamp01((t - sg.t0) / (sg.t1 - sg.t0));
    const r = sg.eval(u);
    return { p: r.p, q: r.q, fuel: sg.f0 + (sg.f1 - sg.f0) * u, seg: sg, u, active: t <= sg.t1 };
  }
  function setupBuild(key) {
    build.torus = false;
    if (DESIGNS[key] && DESIGNS[key].torus) { setupTorusBuild(); return; }
    if (DESIGNS[key] && DESIGNS[key].drum) { setupDrumBuild(); return; }
    build.drum = false;
    const built = builtCache[key];
    const host = built.group;
    if (!build.parts || build.parts.host !== host) {
      if (build.parts) build.parts.root.removeFromParent();
      const root = new THREE.Group();
      const S1 = buildShip(), T = buildTug();
      S1.ship.matrixAutoUpdate = false;
      root.add(S1.ship, T.g, T.arcLine);
      T.rigs = [buildLatchRig(), buildLatchRig(), buildLatchRig()];
      T.rigs.forEach(r => root.add(r.g));
      if (built.rg) {
        built.segMeshes = [];
        for (let i = 0; i < built.segPlace.length; i++) {
          const g = new THREE.Group();
          g.add(new THREE.Mesh(built.segTube, built.spokeMat), new THREE.Mesh(built.segJoint, M.metal));
          g.matrixAutoUpdate = false; root.add(g); built.segMeshes.push(g);
        }
        built.nodeMeshes = [];
        for (let i = 0; i < built.nodePlace.length; i++) {
          const g = new THREE.Mesh(built.nodeGeo, built.nodeMat);
          g.matrixAutoUpdate = false; root.add(g); built.nodeMeshes.push(g);
        }
        built.template.matrixAutoUpdate = false;
        root.add(built.template);
        if (built.tipTemplate) { built.tipTemplate.matrixAutoUpdate = false; root.add(built.tipTemplate); }
      } else {
        built.moduleObj = moduleDesign.children[0];
        built.moduleObj.matrixAutoUpdate = false;
      }
      host.add(root);
      build.parts = { host, root, ship: S1, tug: T };
    }
    build.key = key;
    build.tl = makeTimeline(key, built);
    slider.max = String(Math.ceil(build.tl.total / 10));
    const fuels = build.tl.tug.segs.flatMap(sg => [sg.f0, sg.f1]);   // for checks: the plan's propellant range
    perf.tugFuel = fuels.length ? { min: Math.min(...fuels), max: Math.max(...fuels),
      refuels: build.tl.tug.segs.filter(sg => sg.f1 > sg.f0 + 1).length } : null;
  }
  const PORT_X = halfBarrel + H.dome_depth_m + H.docking_port_length_m;
  function jointsOf(it, built) {
    const J = (x, y, z, ax, ay, az, r) => ({ p: new THREE.Vector3(x, y, z), a: new THREE.Vector3(ax, ay, az), r });
    if (it.kind === 'seg') return [J(0, -built.segTube.parameters.height / 2, 0, 0, -1, 0, 1.12)];
    if (it.kind === 'node') return [J(RING.node_radius_m, 0, 0, 1, 0, 0, 1.0), J(-RING.node_radius_m, 0, 0, -1, 0, 0, 1.0)];
    const out = [J(PORT_X - 0.3, 0, 0, 1, 0, 0, 1.0), J(-PORT_X + 0.3, 0, 0, -1, 0, 0, 1.0)];
    if (built.rg && built.rg.tilted && built.fill && it.fillRef && it.fillRef.tipModule) out.push(J(0, -ro, 0, 0, -1, 0, 1.3));  // the spoke's roof port
    return out;
  }
  function costAt(tl, t, sc) {               // money spent up to time t
    const pr = prices(sc), unit = { tug: pr.tug, launch: pr.launch, mod: pr.module, seg: pr.seg, node: pr.node, tugProp: pr.propKg, spinProp: pr.propKg, reboost: pr.methaloxKg };
    let sum = 0;
    if (tl.torus) return tl.cost(t, sc);
    for (const e of tl.costEv) { if (e.t > t) break; sum += unit[e.k] * e.q; }
    return sum;
  }
  function stateAt(t) {
    if (build.torus) return torusStateAt(t);
    if (build.drum) return drumStateAt(t);
    const tl = build.tl, B = build.parts, built = builtCache[build.key];
    const count = arr => { let n = 0; while (n < arr.length && arr[n] <= t) n++; return n; };
    if (!!builtCache[build.key].rg) {
      const nMod = count(tl.done.mod), nTip = count(tl.done.tip);
      built.modInsts.forEach(m => { m.count = nMod; });
      built.tipInsts.forEach(m => { m.count = nTip; });
      built.nodeInst.count = count(tl.done.node);
      built.segInsts.forEach(m => { m.count = count(tl.done.seg); });
      built.crewHolder.visible = count([...tl.done.mod, ...tl.done.tip].sort((a, b) => a - b)) > 1 + built.fill.findIndex(f => f.k === 0);
      if (built.sidePorts) built.sidePorts.visible = nTip >= RING.spokes;
      if (t < tl.spin.t0) ringSpin.rotation.z = spinAngle = 0;
      else if (t < tl.total) {             // spin-up by rim thrusters: rpm ramps linearly from 0
        const u = (t - tl.spin.t0) / tl.spin.dur, w = RING.spin_rpm[0] * 2 * P / 60;
        ringSpin.rotation.z = spinAngle = w * tl.spin.dur * u * u / 2;
      }
    } else {
      crew.visible = count(tl.done.single) > 0;
    }
    // Starship of the current (or departing) visit
    let L = null;
    for (const x of tl.launches) if (t >= x.t0 && t < x.tGone) { L = x; }
    const S1 = B.ship;
    S1.ship.visible = !!L;
    let shipLabel = '';
    let shipProp = null;
    if (L) {
      const pose = L.pose.clone();
      const p = new THREE.Vector3().copy(L.path.pf);
      let plume = 0;
      if (t < L.t0 + ARRIVE) [plume, shipLabel] = shipApproachAt(L.path, t - L.t0, p);
      else if (t < L.tDocked) shipLabel = L === tl.launches[0] ? 'Starship parking' : 'Starship docking at the hub';
      if (L.tClose != null && t > L.tClose + DOORS) {
        [plume, shipLabel] = shipLeaveAt(L.path, t - L.tClose - DOORS, p);
        const land = nextWindowAfter(L.f.slot.pi, tl.cal(L.tGone) + 1800) + 3600;
        shipLabel += `; lands at ${L.f.slot.pi.siteKey === 'louisiana' ? 'Starbase Louisiana' : L.f.slot.padName} on ${fmtUTC(land)}`;
      }
      // its propellant: terminal approach burns, then any reboost, then what it keeps for deorbit and landing
      const pr = L.prop;
      const kg = t < L.tDocked ? pr.at2km + (pr.dock - pr.at2km) * clamp01((t - L.t0) / ARRIVE)
        : L.reboost && t < L.tDocked + 600 + 900 ? pr.dock - (pr.dock - pr.undock) * clamp01((t - L.tDocked - 600) / 900) : pr.undock;
      shipProp = { kg, max: pr.ins, keep: pr.keep };
      if (L.reboost && t >= L.tDocked + 600 && t < L.tDocked + 1500) shipLabel = `docked Starship reboosting the station from ${fmt(L.reboost.from / 1000, 1)} km to ${ORB.altitude_km} km (drag)`;
      S1.ship.matrix.copy(pose.setPosition(p));
      S1.plume.material.opacity = 0.85 * plume;
      S1.plume.visible = plume > 0.01;
      const open = clamp01((t - L.tDocked) / DOORS) * (L.tClose != null ? 1 - clamp01((t - L.tClose) / DOORS) : 1);
      S1.doors.forEach(d => { d.pivot.rotation.y = d.side * 2.0 * ease(open); });
      if (!shipLabel && open > 0 && open < 1 && t < L.tOpen) shipLabel = 'opening payload doors';
      if (!shipLabel && L.tClose != null && t >= L.tClose && t < L.tClose + DOORS) shipLabel = 'Starship closing its doors';
      if (!shipLabel && t >= L.tOpen) shipLabel = 'Starship docked, doors open';
    }
    // tug
    const T = B.tug, tugS = t >= tl.tugAppears ? actorAt(tl.tug, t) : null;
    T.rigs.forEach(r => { r.g.visible = false; });
    T.g.visible = !!tugS;
    if (!tugS) T.arcLine.visible = false;
    let tugM = null, tugLabel = '', fuel = null;
    const deployF = tl.deploy ? clamp01((t - tl.deploy.t0) / (tl.deploy.t1 - tl.deploy.t0)) : 1;
    T.panels.forEach(pm => { const f = 0.12 + 0.88 * ease(deployF); pm.scale.x = f; pm.position.x = pm.userData.sx * (1.3 + 1.6 * f); });
    if (tugS) {
      tugM = new THREE.Matrix4().compose(tugS.p, tugS.q, new THREE.Vector3(1, 1, 1));
      T.body.position.copy(tugS.p); T.body.quaternion.copy(tugS.q);
      T.plume.visible = tugS.seg.kind === 'burn' && tugS.active;
      T.navs.forEach(n => { n.visible = (performance.now() % 1500) < 250; });
      T.plume.material.opacity = 0.8;
      fuel = tugS.fuel;
      if (tugS.active) tugLabel = tugS.seg.label;
      T.tag.position.copy(tugS.p);
      const kg = Math.round(fuel);
      if (kg !== T.tagKg) {                        // redraw the tag only when the number changes
        T.tagKg = kg;
        const g2 = T.tagCanvas.getContext('2d'), f = kg / TUG.tank;
        g2.clearRect(0, 0, 256, 72);
        g2.fillStyle = 'rgba(8,12,20,0.78)'; g2.beginPath(); g2.roundRect(2, 2, 252, 68, 12); g2.fill();
        g2.fillStyle = '#9fb0c6'; g2.font = '600 20px Segoe UI, system-ui, sans-serif'; g2.fillText('TUG FUEL', 14, 28);
        g2.fillStyle = '#e8eef6'; g2.textAlign = 'right'; g2.fillText(`${kg} kg`, 242, 28); g2.textAlign = 'left';
        g2.fillStyle = 'rgba(255,255,255,0.15)'; g2.fillRect(14, 40, 228, 18);
        g2.fillStyle = f > 0.5 ? '#5fd38b' : f > 0.25 ? '#f0b35a' : '#ff6b6b'; g2.fillRect(14, 40, 228 * f, 18);
        T.tagTex.needsUpdate = true;
      }
    }
    // self-flying module
    const selfS = tl.self && t >= tl.self.t0 ? actorAt(tl.self, t) : null;
    // items
    if (!!builtCache[build.key].rg) {
      built.template.visible = false;
      if (built.tipTemplate) built.tipTemplate.visible = false;
      built.segMeshes.forEach(m => { m.visible = false; });
      built.nodeMeshes.forEach(m => { m.visible = false; });
    }
    let grabPoint = null, hubW = null, berthPhase = '';
    for (const it of tl.items) {
      if (t < it.track[0].t || t >= it.placedAt && !!builtCache[build.key].rg) continue;
      let mode = it.track[0];
      for (const tr of it.track) if (tr.t <= t) mode = tr;
      const obj = it.obj || (it.kind === 'seg' ? built.segMeshes[it.pool] : built.nodeMeshes[it.pool]);
      let W;
      if (mode.mode === 'ship') W = new THREE.Matrix4().multiplyMatrices(S1.ship.matrix, SHIP_IN).multiply(it.slot);
      else if (mode.mode === 'tug' && tugM) {
        W = new THREE.Matrix4().copy(tugM).multiply(holdM(it.kind, RAD(it.kind) + TUG.reach).invert());
        grabPoint = GRAB_DIR(it.kind).multiplyScalar(RAD(it.kind)).applyMatrix4(W);
      } else if (mode.mode === 'self' && selfS) W = new THREE.Matrix4().compose(selfS.p, selfS.q, new THREE.Vector3(1, 1, 1));
      else W = mode.m ? mode.m : new THREE.Matrix4();
      obj.visible = true;
      obj.matrix.copy(W);
      if (it === tl.items[0]) hubW = W;
    }
    if (build.key === 'module' && t >= tl.total) built.moduleObj.matrix.identity();
    if (!tugS && tl.deploy && hubW) {          // still stowed: riding on the side of the hub
      const m4 = new THREE.Matrix4().multiplyMatrices(hubW, tl.deploy.stowLocal), pp = poseOf(m4);
      T.g.visible = true; T.plume.visible = false; T.arcLine.visible = false;
      T.body.position.copy(pp.p); T.body.quaternion.copy(pp.q);
      T.tag.position.copy(pp.p);
      poseArm(T, m4, null, 0);
    }
    if (tugS) {
      const sg = tugS.seg;
      let grab = grabPoint;
      if (!grab && sg.grabbing && tugS.active) {  // arm reaching out while grappling
        const ahead = new THREE.Vector3(0, -TUG.reach, 0).applyMatrix4(tugM);
        const folded = new THREE.Vector3(1.1, -2.6, 0.9).applyMatrix4(tugM);
        grab = folded.lerp(ahead, ease(clamp01(tugS.u * 1.6)));
      }
      poseArm(T, tugM, grab, ease(deployF));
      const bth = tugS.active ? tugS.seg.berth : null;
      if (bth) {
        const u = tugS.u, close = ease(clamp01(u / 0.35)), drive = clamp01((u - 0.35) / 0.5), sealed = u > 0.85;
        jointsOf(bth.it, built).forEach((j, i) => {
          const r = T.rigs[i]; if (!r) return;
          r.g.visible = true;
          r.g.matrixAutoUpdate = false;
          r.g.matrix.copy(bth.target).multiply(new THREE.Matrix4().compose(j.p,
            new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), j.a), new THREE.Vector3(j.r, j.r, j.r)));
          r.latches.forEach(h => { h.rotation.z = 1.25 * (1 - close); });          // swing from open to over the flange
          r.bolts.forEach((b, k) => { b.position.x = 0.3 * (1 - ease(drive)); b.rotation.x = drive * 40 + k; });
          r.ringMat.emissive.setHex(sealed ? 0x1f8a3a : 0x000000);
        });
        berthPhase = u < 0.35 ? 'IDSS soft capture: the latches close on the mating ring' : u < 0.85 ? 'hard capture: 12 hooks pull the two seals together' : 'sealed; a 2 h vestibule leak check by pressure decay follows after the tug lets go';
      }
      const arc = tugS.active ? tugS.seg.arc : null;   // dashed line: the orbital arc of the current transfer
      T.arcLine.visible = !!arc;
      if (arc && T.arcOf !== arc) {
        T.arcOf = arc;
        const pos = T.arcLine.geometry.attributes.position;
        for (let i = 0; i <= 64; i++) { const q = cw(arc.p0, arc.v0, arc.T * i / 64).p; pos.setXYZ(i, q.x, q.y, q.z); }
        pos.needsUpdate = true;
        T.arcLine.geometry.computeBoundingSphere();
        T.arcLine.computeLineDistances();
      }
    }
    // label
    let phase = '';
    if (selfS && selfS.active) phase = selfS.seg.label;
    else if (berthPhase) phase = tugLabel.replace('berthing and bolting', 'berthing') + ': ' + berthPhase;
    else if (tugLabel) phase = tugLabel;
    else if (shipLabel) phase = shipLabel;
    const hold = tl.holds.find(h => t >= h.t0 && t < h.t1);
    if (hold) phase = `waiting ${fmtH(hold.days * 86400 * (hold.t1 - t) / (hold.t1 - hold.t0))}: ${launchLine(hold.f, hold.n, tl.cal(t))}`;
    else if (tl.spin && t >= tl.spin.t0 && t < tl.total) phase = `rim thrusters spinning the ring up to ${RING.spin_rpm[0]} rpm`;
    else if (t >= tl.total) phase = 'complete';
    const Lnow = tl.launches.filter(x => t >= x.t0).pop();
    const idx = Lnow ? tl.launches.indexOf(Lnow) + 1 : 0;
    const head = Lnow && t < tl.total && !(tl.spin && t >= tl.spin.t0) ? `Launch ${idx} of ${tl.launches.length} · ${Lnow.label}` : (t >= tl.total ? 'Station complete' : 'Spin-up');
    build.fuel = fuel;
    build.shipProp = shipProp;
    if (L && !hold && t < L.t0 + ARRIVE) phase += ` (${launchLine(L.f, L.n, tl.cal(L.t0))}${L.f.heldS > 600 ? `, held 2 km out for ${fmtH(L.f.heldS)}` : ''})`;
    return `${head} · ${phase} · ${fmtUTC(tl.cal(t))} · ${fmt(tl.alt.at(tl.cal(t)) / 1000, 2)} km${dragNote(tl.alt, tl.cal(t))}`;
  }

  // ---------- construction of the gravity drum ----------
  // Starships park at ten berths around the open ends of the drum, each arriving
  // alone from its own launch window (one a day from Florida); each berth has
  // two assembly tugs. Parts are flown from the bays to their
  // places: hub, lift shafts, the floor ring by ring, then the city of each
  // section (paving, dry growing medium, halls, flat-packed houses) and last
  // the glass vault from the edges up to the crown. Then the vaults are
  // pressurised, the drum spun up, and trees planted and lawns sown.
  const DSHIPS = 10, DTUGS_PER = 2;
  const DDOORS = 300, DGRAB = 240, DFINAL = 200, DBERTH = 300;
  const PRESSURISE = 6 * 3600, DSPINUP = 24 * 3600, PLANT = DC.planting_days * 86400;
  const LEAKTEST = JOINTS.catalogue.hull_leak.time_s.whole;   // the whole hull at a tenth of cabin pressure, after spin-up (sim/joints.py)
  const SHIELD_PLAY = 6 * 3600;                  // playback seconds for the whole shield delivery (decades of calendar)
  function buildSimpleTug() {
    const g = new THREE.Group();
    const add = (geo, m, x, y, z) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); g.add(o); return o; };
    add(new THREE.BoxGeometry(2.6, 2.6, 2.6), goldMat, 0, 0, 0);
    add(new THREE.BoxGeometry(3.2, 0.06, 1.8), pvMat, 2.9, 0.4, 0);
    add(new THREE.BoxGeometry(3.2, 0.06, 1.8), pvMat, -2.9, 0.4, 0);
    add(new THREE.CylinderGeometry(0.14, 0.14, 3.2, 8), armMat, 0, -2.9, 0);    // arm reaching to the part
    const nav = [add(new THREE.SphereGeometry(0.14, 8, 6), new THREE.MeshBasicMaterial({ color: 0xff3b30, toneMapped: false }), -1.35, 1.35, 1.35),
      add(new THREE.SphereGeometry(0.14, 8, 6), new THREE.MeshBasicMaterial({ color: 0x34c759, toneMapped: false }), 1.35, 1.35, 1.35)];
    return { g, nav };
  }
  function buildMergedShip() {                 // one Starship in a handful of draw calls
    const S1 = buildShip();
    const keep = [...S1.doors.map(dd => dd.pivot), S1.plume];
    keep.forEach(o => S1.ship.remove(o));
    mergeByMaterial(S1.ship, false);
    keep.forEach(o => S1.ship.add(o));
    S1.ship.matrixAutoUpdate = false;
    return S1;
  }
  // berths: ten parking spots at the two open ends, spread round the drum, each on a short truss from the
  // floor's end ring (build_physics: a parked ship beside an unspun drum would have to thrust against the
  // tide the whole time; on a truss it costs nothing to hold). Nose toward the drum, doors toward the axis.
  function drumBerths(d) {
    const endZ = d.len / 2;
    return [...Array(DSHIPS).keys()].map(b => {
      const a = (b + 0.5) * 2 * P / DSHIPS, zs = b % 2 ? 1 : -1;
      const rad = new THREE.Vector3(Math.cos(a), Math.sin(a), 0);
      const y = new THREE.Vector3(0, 0, -zs), zd = rad.clone().negate(), x = new THREE.Vector3().crossVectors(y, zd);
      const pose = new THREE.Matrix4().makeBasis(x, y, zd).setPosition(rad.clone().multiplyScalar(d.R - 20).setZ(zs * (endZ + 62)));
      const bay = new THREE.Vector3(0, BAY_Y, 0).applyMatrix4(pose);
      const tugHome = [0, 1].map(k => bay.clone().addScaledVector(zd, 14).addScaledVector(x, k ? 9 : -9));
      // where a free-floating berth used to be (0.62 R off the axis, 100 m past the end): for the comparison only
      const freeAt = rad.clone().multiplyScalar(d.R * 0.62).setZ(zs * (endZ + 100 - 25));
      return { a, zs, rad, pose, bay, tugHome, freeAt, q: new THREE.Quaternion().setFromRotationMatrix(pose) };
    });
  }
  // the drum's build budget beyond its parts: spin-up, tug propellant per part (the mean over the berths it
  // may come from), berth trusses, and what free-floating berths would have cost instead (build_physics)
  function drumBudget(built) {
    if (built.budget) return built.budget;
    const d = built.drum, sp = drumSpecs(d.n), berths = drumBerths(d), R = d.R;
    // moment of inertia of everything aboard when finished: parts at their radius, the vault's panes at their
    // height, the air at the centroid of the vault's cross-section, trees on the floor
    let I = 0;
    for (const type of Object.keys(sp.T)) for (const it of sp.T[type].items) {
      const r = type === 'vault' ? R - it.hm : type === 'spoke' ? it.r : type === 'hub' ? DR.hub_radius_m : R;
      I += it.mass * 1000 * r * r;
    }
    const rAir = R - 4 * d.vault.r / (3 * P);
    I += d.airT * 1000 * rAir * rAir;
    // the shield and the sizing beyond the drawn parts: floor water in its tanks, vault water at its own
    // radius, the rest (heavier hull and cables, rings, collar, spares) at the floor
    const S = d.shield;
    if (S) I += (S.waterFloor * S.tankR * S.tankR + S.waterVault * S.rVault * S.rVault + (S.extraStruct + S.spares) * R * R) * 1000;
    const spin = spinUpKg(I, R, d.w);
    // tugs: out loaded at 0.45 m/s (500 s of final approach and berthing on arrival), back empty at 0.9 m/s
    const tugIsp = TUG.isp, perItem = new Map();
    let tug = 0;
    for (const type of built.order) {
      const pt = built.parts[type];
      pt.place.forEach((m4, i) => {
        const tc = pt.center.clone().applyMatrix4(m4), app = tc.clone().addScaledVector(pt.approach(m4).normalize(), 16);
        const mKg = sp.T[type].items[i].mass * 1000;
        let kg = 0;
        for (const B of berths) kg += rocket(TUG.dry + mKg, legDv(B.bay, app, 0.45, DFINAL + DBERTH), tugIsp) + rocket(TUG.dry, legDv(app, B.bay, 0.9), tugIsp);
        kg /= berths.length;
        perItem.set(type + ':' + i, kg);
        tug += kg;
      });
    }
    // trusses for the berths, against holding the ships free (per hour parked, a loaded ship)
    const truss = DSHIPS * BP.berth_truss_t * 1000;
    const shipKg = (SHIP.dry_t + DR.launch_payload_t + SHIP.landing_reserve_t + SHIP.margin_t) * 1000;
    const freePerHour = berths.reduce((s, B) => s + rocket(shipKg, tideAcc(B.freeAt) * 3600, BP.starship_rcs_isp_s), 0) / berths.length;
    const propKg = spin + tug, pack = DR.launch_payload_t * 1000;
    built.budget = { I, spin, tug, perItem, truss, freePerHour, propKg,
      launches: Math.ceil(propKg / pack) + Math.ceil(truss / pack) };
    return built.budget;
  }
  // how long the crawler robots take to join and test a part once the tug has clamped it (sim/joints.py,
  // station/joints.json): hull panels are pinned through fibre loops and bolted, panes clamped, segments bolted
  function drumJoinS(d) {
    const J = d.shield && d.shield.sz && d.shield.sz.joints, C = JOINTS.catalogue;
    const hull = J ? J.hull.join_s_per_panel : 2 * 3600, pane = J ? J.vault.join_s_per_pane : 2400;
    const seg = C.spoke_segment.time_s.bolting + C.spoke_segment.time_s.leak_test;
    return type => type === 'floor' || type === 'window' ? hull : type === 'vault' ? pane : type === 'berth' ? C.berth.time_s.bolting
      : type === 'hub' || type === 'spoke' ? seg : C.city.time_s.clips;
  }
  const SEAM_TYPES = new Set(['floor', 'window', 'vault', 'berth', 'hub', 'spoke']);
  // the joining shown at a part: the seam (a line along the part's long edge), drawn bright behind a crawler
  // robot (a point a few pixels wide, so it reads at any distance), then green while its leak test runs
  function makeSeamFx() {
    const g = new THREE.Group();
    const lineGeo = () => { const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3)); return gg; };
    const done = new THREE.Line(lineGeo(), new THREE.LineBasicMaterial({ color: 0xffc24a, toneMapped: false, transparent: true, opacity: 0.95, depthTest: false }));
    const todo = new THREE.Line(lineGeo(), new THREE.LineBasicMaterial({ color: 0x6d7580, toneMapped: false, transparent: true, opacity: 0.7, depthTest: false }));
    const bot = new THREE.Points(lineGeo(), new THREE.PointsMaterial({ color: 0xffc24a, size: 5, sizeAttenuation: false, toneMapped: false, depthTest: false }));
    [done, todo, bot].forEach(o => { o.frustumCulled = false; o.renderOrder = 20; g.add(o); });
    g.visible = false;
    return { g, done, todo, bot };
  }
  const _sa = new THREE.Vector3(), _sb = new THREE.Vector3(), _sc = new THREE.Vector3();
  function seamEnds(it, pt) {                    // the part's long edge, in the drum's frame (cached on the item)
    if (it.seam) return it.seam;
    const geo = pt.geo;
    if (!geo.boundingBox) geo.computeBoundingBox();
    const bb = geo.boundingBox, c = bb.getCenter(new THREE.Vector3()), sz = bb.getSize(new THREE.Vector3()).multiply(it.sc);
    const ax = [0, 1, 2].sort((a, b) => sz.getComponent(b) - sz.getComponent(a));   // longest, then second
    const half = bb.getSize(new THREE.Vector3()).multiplyScalar(0.5);
    // of the four long edges, the one nearest the drum's axis: the air side, where the seal strip goes
    let best = null, bestR = Infinity;
    for (const s1 of [-1, 1]) for (const s2 of [-1, 1]) {
      const a = c.clone(), b = c.clone();
      a.setComponent(ax[0], c.getComponent(ax[0]) - half.getComponent(ax[0])); b.setComponent(ax[0], c.getComponent(ax[0]) + half.getComponent(ax[0]));
      for (const v of [a, b]) { v.setComponent(ax[1], c.getComponent(ax[1]) + s1 * half.getComponent(ax[1])); v.setComponent(ax[2], c.getComponent(ax[2]) + s2 * half.getComponent(ax[2])); v.applyMatrix4(it.m4); }
      const r = Math.hypot(a.x, a.y) + Math.hypot(b.x, b.y);
      if (r < bestR) { bestR = r; best = [a, b]; }
    }
    it.seam = best;
    return it.seam;
  }
  function seamFxAt(fx, A, B, u, testing) {     // u: 0..1 along the seam
    const set = (o, p, q) => { const ar = o.geometry.attributes.position.array; ar[0] = p.x; ar[1] = p.y; ar[2] = p.z; ar[3] = q.x; ar[4] = q.y; ar[5] = q.z; o.geometry.attributes.position.needsUpdate = true; };
    _sc.lerpVectors(A, B, testing ? 1 : u);
    set(fx.done, A, _sc); set(fx.todo, _sc, B); set(fx.bot, _sc, _sc);
    fx.done.material.color.setHex(testing ? 0x3ad16a : 0xffc24a);
    fx.bot.visible = !testing; fx.todo.visible = !testing;
    fx.g.visible = true;
  }
  function makeDrumTimeline(built) {
    const d = built.drum, endZ = d.len / 2;
    const sp = drumSpecs(d.n), launches = [], items = [];
    for (const type of built.order) {
      const pt = built.parts[type], its = [];
      pt.place.forEach((m4, i) => {
        const pos = new THREE.Vector3(), tq = new THREE.Quaternion(), sc = new THREE.Vector3();
        m4.decompose(pos, tq, sc);
        const tc = pt.center.clone().applyMatrix4(m4);
        const it = { type, i, m4, tq, sc, tc, appr: pt.approach(m4).normalize(), mass: sp.T[type].items[i].mass, placedAt: Infinity };
        items.push(it); its.push(it);
      });
      launches.push(...packLaunches(its, sp.T[type].cap));   // each type packs on its own (mass, and what fits the bay)
    }
    // young trees in crates: unloaded into the hub airlock, planted after spin-up
    packLaunches(sp.T.tree.items, sp.T.tree.cap).forEach(L => launches.push({ mass: L.mass, items: [], crates: L.items.length }));
    // build propellant and berth trusses (drumBudget): the trusses come first, tug propellant tankers are spread
    // through the build, spin-up propellant comes last
    const budget = drumBudget(built), packKg = DR.launch_payload_t * 1000;
    const nTruss = Math.ceil(budget.truss / packKg), nSpin = Math.ceil(budget.spin / packKg), nTug = Math.max(0, budget.launches - nTruss - nSpin);
    const tanker = kind => ({ mass: DR.launch_payload_t, items: [], tanker: kind });
    for (let k = 0; k < nTug; k++) launches.splice(Math.round((k + 1) * launches.length / (nTug + 1)), 0, tanker('tug propellant'));
    for (let k = 0; k < nSpin; k++) launches.push(tanker('spin-up propellant'));
    for (let k = 0; k < nTruss; k++) launches.unshift(tanker('berth trusses'));
    const berths = drumBerths(d);
    const tugs = [...Array(DSHIPS * DTUGS_PER).keys()].map(k => ({ berth: Math.floor(k / DTUGS_PER), jobs: [] }));
    // every launch takes the next window (one a day from Florida; ten more from
    // Louisiana in that scenario). Flights are planned first; the ship that
    // arrives first carries the next parts in build order. Up to ten Starships
    // can be parked at the berths at once; a ship with no free berth holds 2 km out.
    const plan = makeLaunchPlan(build.sites, build.cadence);
    const flights = launches.map((L, n) => flightOf(plan.take(0), n === 0)).sort((a, b) => a.tArr - b.tArr);
    // drag on what is there: the floor hoop seen side on (2 R x len) as its panels go up, the hub along the axis
    const alt = makeAltitude(0, 0);
    const nFloor = sp.T.floor.items.length, hubLen = sp.T.hub ? sp.T.hub.items.reduce((s, it) => s + it.len, 0) : 0;
    const nHub = sp.T.hub ? sp.T.hub.items.length : 0;
    let floorDone = 0, hubDone = 0;
    const areaNow = () => Math.max(2 * d.R * d.len * floorDone / nFloor, nHub ? 2 * DR.hub_radius_m * hubLen * hubDone / nHub : 0);
    const ships = [], holds = [], bps = [{ t: 0, c: flights[0].tArr }];
    const calOf = t => {
      let k = bps.length - 1;
      while (k > 0 && bps[k].t > t) k--;
      const a = bps[k], b = bps[k + 1];
      if (a.hold && b) return a.c + (b.c - a.c) * clamp01((t - a.t) / (b.t - a.t));
      return a.c + (t - a.t);
    };
    const playOf = c => { const a = bps[bps.length - 1]; return a.t + Math.max(0, c - a.c); };
    const berthFree = berths.map(() => 0), tugFree = tugs.map(() => 0);
    let endAll = 0, delivered = 0, endJoin = 0;
    const joins = [], joinS = drumJoinS(d);
    flights.forEach((f, n) => {
      const L = launches[n], cEnd = calOf(endAll);
      if (n > 0 && f.tArr - cEnd > 900) {             // nothing happening: jump the calendar ahead
        bps.push({ t: endAll, c: cEnd, hold: true }); holds.push({ t0: endAll, t1: endAll + 900, days: (f.tArr - cEnd) / 86400, f, n: n + 1 });
        bps.push({ t: endAll + 900, c: f.tArr });
      }
      const tArr = playOf(f.tArr);
      let b = 0;
      for (let k = 1; k < berths.length; k++) if (berthFree[k] < berthFree[b]) b = k;
      const B = berths[b];
      const sh = { b, n: n + 1, f, t0: Math.max(tArr, berthFree[b]), path: shipPath(B.pose), items: L.items };
      f.heldS = sh.t0 - tArr;
      sh.tDocked = sh.t0 + ARRIVE; sh.tOpen = sh.tDocked + DDOORS;
      let lastLeave = sh.tOpen;
      L.items.forEach((it, k) => {
        const tk = k % DTUGS_PER, ti = b * DTUGS_PER + tk, tug = tugs[ti];
        const approach = it.tc.clone().addScaledVector(it.appr, 16);
        const dist = B.bay.distanceTo(approach);
        const j = { it, b, tGrab: Math.max(tugFree[ti], sh.tOpen) };
        j.tLeave = j.tGrab + DGRAB;
        j.tArrive = j.tLeave + 120 + dist / 0.45;
        j.tPlaced = j.tArrive + DFINAL + DBERTH;
        j.tFree = j.tPlaced + 60 + dist / 0.9;
        j.from = B.bay.clone(); j.approach = approach;
        j.home = B.tugHome[tk];
        it.placedAt = j.tPlaced;
        j.tJoined = j.tPlaced + joinS(it.type);          // the crawler robots pin, bolt and test behind the tug
        it.joinedAt = j.tJoined;
        endJoin = Math.max(endJoin, j.tJoined);
        joins.push(j);
        tug.jobs.push(j);
        tugFree[ti] = j.tFree;
        lastLeave = Math.max(lastLeave, j.tLeave);
        endAll = Math.max(endAll, j.tFree);
      });
      sh.crates = L.crates || 0; sh.tanker = L.tanker || null;
      sh.tClose = sh.crates || sh.tanker ? sh.tOpen + 3600 : lastLeave + 120; sh.tGone = sh.tClose + DDOORS + LEAVE;   // an hour to unload crates, pump propellant or hand over a truss
      berthFree[b] = sh.tGone;
      endAll = Math.max(endAll, sh.tGone);
      for (const it of L.items) { if (it.type === 'floor') floorDone++; else if (it.type === 'hub') hubDone++; }
      alt.setBody(calOf(sh.tDocked), areaNow(), delivered + L.mass * 1000);
      sh.reboost = alt.reboostIfLow(calOf(sh.tDocked), delivered + L.mass * 1000 + SHIP.dry_t * 1000);
      delivered += L.mass * 1000;
      sh.prop = shipPropellant(f, L.mass * 1000, sh.reboost ? sh.reboost.kg : 0);
      ships.push(sh);
    });
    tugs.forEach(tug => tug.jobs.sort((a, b) => a.tGrab - b.tGrab));
    ships.sort((a, b) => a.t0 - b.t0);
    // the shield: water for the vault cells and the floor tanks, the sized hull's extra carbon and cables, the
    // collar, batteries and a year of spare panes, as bulk cargo at the pads' own rate after the parts. Played
    // compressed (SHIELD_PLAY of playback for the whole span of the calendar), like the waits between launches
    const S = d.shield, tShield0 = endAll;
    let tShield1 = endAll, shieldPer = 0;
    if (S && S.launches) {
      const c0 = calOf(endAll);
      let first = null, last = null;
      for (let k = 0; k < 400; k++) { const sl = plan.take(0); if (first === null) first = sl.t; last = sl.t; }
      shieldPer = Math.max(60, (last - first) / 399);              // seconds between launches at these pads and this cadence
      tShield1 = endAll + SHIELD_PLAY;
      bps.push({ t: endAll, c: c0, hold: true }, { t: tShield1, c: c0 + S.launches * shieldPer });
      // the drum grows heavier as the cargo arrives (in 40 steps), and the cargo ships reboost it when it has sunk
      for (let k = 1; k <= 40; k++) {
        const c = c0 + S.launches * shieldPer * k / 40, m = delivered + S.cargo * 1000 * k / 40;
        alt.setBody(c, areaNow(), m);
        alt.reboostIfLow(c, m + SHIP.dry_t * 1000);
      }
      delivered += S.cargo * 1000;
    }
    // spun up before the air goes in (the shell model: pressurised first, the floor's ends are overloaded): the
    // water is in its bladders already (held in place by them, unspun), then spin-up, a whole-hull leak test at a
    // tenth of cabin pressure, then the air; the last seams' joining and tests finish before spin-up
    const clock = Math.max(tShield1, endJoin);
    const tSpin = clock, tLeak = tSpin + DSPINUP, tPress = tLeak + LEAKTEST, tPlant = tPress + PRESSURISE, total = tPlant + PLANT;
    const waterFill = t => S && S.launches ? clamp01((t - tShield0) / (tShield1 - tShield0)) : clamp01((t - tSpin) / DSPINUP);
    const placed = {};
    for (const type of built.order) placed[type] = items.filter(it => it.type === type).map(it => it.placedAt).sort((a, b) => a - b);
    const nTree = built.parts.tree.place.length;      // planted evenly through the planting days
    placed.tree = [...Array(nTree).keys()].map(k => tPlant + (k + 1) / nTree * PLANT * 0.9);
    // tug propellant as the parts are placed (playback time, sorted), for the label
    const tugProp = items.filter(it => isFinite(it.placedAt)).map(it => [it.placedAt, budget.perItem.get(it.type + ':' + it.i) || 0]).sort((a, b) => a[0] - b[0]);
    for (let k = 1; k < tugProp.length; k++) tugProp[k][1] += tugProp[k - 1][1];
    const reboostKg = ships.reduce((s, sh) => s + (sh.reboost ? sh.reboost.kg : 0), 0);
    return { items, launches, berths, tugs, ships, flights, holds, cal: calOf, alt, tPress, tSpin, tLeak, tPlant, total, placed, costEv: [], budget, tugProp, reboostKg,
      waterFill, tShieldEnd: tShield1, joins, endJoin,
      shield: S && S.launches ? { t0: tShield0, t1: tShield1, n: S.launches, per: shieldPer, cargo: S.cargo, water: S.water } : null };
  }
  function setupDrumBuild() {
    const built = builtCache[DKEY];
    if (!built.buildRoot) {
      const root = new THREE.Group();
      built.ships = [...Array(DSHIPS).keys()].map(() => { const S1 = buildMergedShip(); root.add(S1.ship); return S1; });
      built.tugs = [...Array(DSHIPS * DTUGS_PER).keys()].map(() => { const T = buildSimpleTug(); root.add(T.g); return T; });
      built.carried = built.tugs.map(() => { const m = new THREE.Mesh(built.parts.floor.geo, built.parts.floor.mat); m.matrixAutoUpdate = false; m.visible = false; root.add(m); return m; });
      built.seamFx = built.tugs.map(() => { const fx = makeSeamFx(); root.add(fx.g); return fx; });
      built.group.add(root);
      built.buildRoot = root;
    }
    built.buildRoot.visible = true;
    lodEnable(built, false);                     // every instance during the build, in placement order
    const tl = makeDrumTimeline(built);
    for (const ty of ['tree', 'furniture', 'green']) setPartOrder(built.parts[ty], built.parts[ty].place.map((_, k) => k));
    // instances in placement order, so a count reveals what exists at time t
    for (const type of built.order) {
      const pt = built.parts[type];
      setPartOrder(pt, tl.items.filter(it => it.type === type).sort((a, b) => a.placedAt - b.placedAt).map(it => it.i));
    }
    build.key = DKEY; build.drum = true; build.tl = tl;
    slider.max = String(Math.ceil(tl.total / 10));
  }
  function bezier(a, c, b, u) {
    const v = 1 - u;
    return new THREE.Vector3().copy(a).multiplyScalar(v * v).addScaledVector(c, 2 * v * u).addScaledVector(b, u * u);
  }
  function drumStateAt(t) {
    const tl = build.tl, built = builtCache[DKEY], d = built.drum;
    const count = arr => { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] <= t) lo = m + 1; else hi = m; } return lo; };
    const counts = {};
    for (const type of [...built.order, 'tree']) { counts[type] = count(tl.placed[type]); built.parts[type].meshes.forEach(im => { im.count = counts[type]; }); }
    for (const ty of ['furniture', 'green']) { const pt = built.parts[ty]; pt.meshes.forEach(im => { im.count = t >= tl.tPlant ? pt.place.length : 0; }); }
    // the water shield (shown, not yet counted as launches): the tanks come with the hull panels; the vault's
    // second skin follows a little behind the first; the water is pumped in while the air goes in (see
    // waterFrame), and the solar panels are hung on the rim in those hours too
    { const v = built.parts.vault, nV = v.place.length, outer = t >= tl.tShieldEnd ? nV : Math.max(0, counts.vault - Math.round(nV * 0.06));
      v.meshes[2].count = outer;
      const so = built.parts.solar; so.meshes.forEach(im => { im.count = Math.round(so.place.length * tl.waterFill(t)); }); }   // the collar comes with the shield cargo
    built.person.visible = t >= tl.tPress;
    built.parts.soil.mat.userData.uGreen.value = clamp01((t - tl.tPlant) / (PLANT * 0.9));     // lawns sown with the trees
    { const w = DR.spin_rpm * 2 * P / 60, u = (t - tl.tSpin) / DSPINUP;
      ringSpin.rotation.z = spinAngle = t < tl.tSpin ? 0 : u < 1 ? w * DSPINUP * u * u / 2 : w * DSPINUP / 2 + w * (t - tl.tSpin - DSPINUP); }
    // Starships: each arrives alone from its own launch window
    built.ships.forEach(S1 => { S1.ship.visible = false; });
    let shipsActive = 0, shipLabel = '', shipProp = null, newest = null;
    for (const sh of tl.ships) {
      if (sh.t0 > t) break;
      if (t >= sh.tGone) continue;
      const B = tl.berths[sh.b], S1 = built.ships[sh.b];
      const p = new THREE.Vector3().copy(sh.path.pf);
      let plume = 0, lab = '';
      if (t < sh.t0 + ARRIVE) [plume, lab] = shipApproachAt(sh.path, t - sh.t0, p);
      if (t > sh.tClose + DDOORS) [plume, lab] = shipLeaveAt(sh.path, t - sh.tClose - DDOORS, p);
      const pr = sh.prop;
      const kg = t < sh.tDocked ? pr.at2km + (pr.dock - pr.at2km) * clamp01((t - sh.t0) / ARRIVE)
        : sh.reboost && t < sh.tDocked + 1500 ? pr.dock - (pr.dock - pr.undock) * clamp01((t - sh.tDocked - 600) / 900) : pr.undock;
      if (sh.reboost && t >= sh.tDocked + 600 && t < sh.tDocked + 1500) lab = `parked Starship reboosting the drum from ${fmt(sh.reboost.from / 1000, 1)} km (drag)`;
      newest = sh; shipProp = { kg, max: pr.ins, keep: pr.keep };
      if (lab) shipLabel = `Starship ${sh.n}: ${lab}`;
      S1.ship.matrix.copy(B.pose).setPosition(p);
      S1.ship.visible = true;
      S1.plume.material.opacity = 0.85 * plume; S1.plume.visible = plume > 0.01;
      const open = clamp01((t - sh.tDocked) / DDOORS) * (1 - clamp01((t - sh.tClose) / DDOORS));
      S1.doors.forEach(dd => { dd.pivot.rotation.y = dd.side * 2.0 * ease(open); });
      shipsActive++;
    }
    // tugs and the parts they carry
    let busy = 0;
    const blink = (performance.now() % 1500) < 250;
    let joining = 0;
    for (const j of tl.joins) if (t >= j.tPlaced && t < j.tJoined) joining++;
    tl.tugs.forEach((tug, k) => {
      const T = built.tugs[k], C = built.carried[k], FX = built.seamFx[k];
      FX.g.visible = false;
      { // the newest part this tug clamped, still being joined: crawler along the seam, then its leak test
        const js = tug.jobs;
        let lo = 0, hi = js.length;
        while (lo < hi) { const m = (lo + hi) >> 1; if (js[m].tPlaced <= t) lo = m + 1; else hi = m; }
        const jj = lo ? js[lo - 1] : null;
        if (jj && t < jj.tJoined && SEAM_TYPES.has(jj.it.type)) {
          const [A, B] = seamEnds(jj.it, built.parts[jj.it.type]), span = jj.tJoined - jj.tPlaced;
          const test = jj.it.type === 'floor' || jj.it.type === 'window' ? JOINTS.catalogue.hull_leak.time_s.panel : jj.it.type === 'vault' ? 1200 : 0;
          const u = (t - jj.tPlaced) / Math.max(1, span - test);
          seamFxAt(FX, A, B, clamp01(u), u >= 1);
        }
      }
      T.nav.forEach(n2 => { n2.visible = blink; });
      C.visible = false;
      const jobs = tug.jobs;
      let lo = 0, hi = jobs.length - 1, jIdx = -1;
      while (lo <= hi) { const m = (lo + hi) >> 1; if (jobs[m].tGrab <= t) { jIdx = m; lo = m + 1; } else hi = m - 1; }
      const B = tl.berths[tug.berth];
      let pos, look;
      const j = jIdx >= 0 ? jobs[jIdx] : null;
      if (!j || t >= j.tFree) {                        // parked by its berth
        pos = B.tugHome[k % DTUGS_PER]; look = B.bay;
      } else if (t >= j.tPlaced) {                     // flying back for the next part
        const u = ease((t - j.tPlaced) / (j.tFree - j.tPlaced));
        const back = j.approach.clone().addScaledVector(j.it.appr, 6);
        pos = bezier(back, new THREE.Vector3().addVectors(back, j.home).multiplyScalar(0.5).setZ(j.home.z), j.home, u);
        look = j.home; busy++;
      } else {                                          // carrying the part
        busy++;
        const it = j.it, pt = built.parts[it.type];
        let c, q;
        const qBay = B.q;
        if (t < j.tLeave) { c = j.from.clone(); q = qBay; }
        else if (t < j.tArrive) {
          const u = ease((t - j.tLeave) / (j.tArrive - j.tLeave));
          const ctrl = j.approach.clone().setZ(j.from.z);                 // out through the open end, then in
          c = bezier(j.from, ctrl, j.approach, u);
          q = new THREE.Quaternion().slerpQuaternions(qBay, it.tq, u);
        } else {
          const u = ease(clamp01((t - j.tArrive) / DFINAL));
          c = new THREE.Vector3().lerpVectors(j.approach, it.tc, u); q = it.tq;
        }
        const centerLocal = new THREE.Vector3().copy(it.tc).sub(new THREE.Vector3().setFromMatrixPosition(it.m4)).applyQuaternion(it.tq.clone().invert());
        const origin = c.clone().sub(centerLocal.applyQuaternion(q));
        C.geometry = pt.geo; C.material = pt.mat;
        C.matrix.compose(origin, q, it.sc);
        C.visible = true;
        pos = c.clone().addScaledVector(it.appr, (pt.radius || 1) + 4);
        look = c;
      }
      T.g.position.copy(pos);
      T.g.up.set(0, 0, 1);
      T.g.lookAt(look);
      T.g.rotateX(-P / 2);                             // its arm (-y) points at what it is looking at
    });
    // label
    const N = type => tl.placed[type].length;
    let phase;
    const SHd = tl.shield, inShield = SHd && t >= SHd.t0 && t < SHd.t1;
    if (t >= tl.total) phase = `complete: ${fmt(d.people, 0)} people, ${fmt(d.g, 2)} g at ${DR.spin_rpm} rpm`;
    else if (inShield) phase = `the 5 m water-equivalent shield: ${fmt(SHd.water / 1e6, 2)} Mt of water for the vault cells and the floor tanks, the sized hull's extra carbon and cables, the solar collar, batteries and a year of spare panes, ${fmt(SHd.cargo / 1e6, 2)} Mt in all; about ${fmt(86400 / SHd.per, 1)} launches a day, ${fmt(SHd.n * SHd.per / 86400 / 365.25, 1)} years`;
    else if (t >= tl.tPlant) phase = `planting trees and sowing lawns ${counts.tree}/${N('tree')}`;
    else if (t >= tl.tPress) phase = `letting the air in to ${DR.atmosphere_kpa} kPa (spun up first, so the floor's ends stay in tension)`;
    else if (t >= tl.tLeak) phase = `whole-hull leak test at a tenth of cabin pressure, 24 h`;
    else if (t >= tl.tSpin) phase = `spinning up to ${DR.spin_rpm} rpm with no air yet (the vault hangs on its hoop cables, the water is in its bladders)`;
    else {
      const LBL = { hub: 'hub', spoke: 'lift shafts', berth: 'catch berths under the rim', floor: 'floor panels', window: 'glass floor', paving: 'paving and terrain fill',
        soil: 'growing medium, laid dry', water: 'pond liners', mound: 'hills', wall: 'retaining walls', step: 'steps', ramp: 'ramps',
        hall: 'centres and utility halls', house: 'houses', vault: 'glass vault panels' };
      const ty = built.order.find(k => counts[k] < N(k));
      phase = ty ? `${LBL[ty] || ty} ${counts[ty]}/${N(ty)}` : joining ? 'the last seams being pinned, bolted and leak-tested'
        : built.parts.hub ? 'tree crates into the hub' : 'tree crates in through the floor hatches';
      if (ty === 'floor' || ty === 'window') phase += ' (clamped by the tug, then pinned through fibre loops, bolted across and leak-tested under a hood by crawler robots)';
      else if (ty === 'vault') phase += ' (set on gaskets and clamp plates, the water bladder fitted and pressure-tested)';
    }
    const hold = tl.holds.find(h => t >= h.t0 && t < h.t1);
    const c = tl.cal(t);
    let launched = 0;
    for (const f of tl.flights) if (f.tL <= c) launched++;
    const head = inShield ? `Shield launch ${fmt(Math.min(SHd.n, Math.floor(SHd.n * (t - SHd.t0) / (SHd.t1 - SHd.t0)) + 1), 0)} of ${fmt(SHd.n, 0)} (after ${fmt(tl.flights.length, 0)} for the parts)`
      : hold ? `Waiting ${fmtH(hold.days * 86400 * (hold.t1 - t) / (hold.t1 - hold.t0))} · ${launchLine(hold.f, hold.n, c)}`
      : t < tl.tSpin ? `Launch ${launched} of ${tl.flights.length} · ${shipsActive} Starship${shipsActive === 1 ? '' : 's'} at the drum · ${busy} of ${tl.tugs.length} tugs working · ${joining} seam${joining === 1 ? '' : 's'} being pinned, bolted or leak-tested` : 'Gravity drum';
    if (inShield) { /* bulk cargo: no single ship to follow */ }
    else if (shipLabel && !hold && t < tl.tSpin) phase = `${shipLabel}; ${phase}`;
    else if (!hold && t < tl.tSpin && tl.ships.some(sh => sh.crates && t >= sh.tOpen && t < sh.tClose)) phase = `unloading tree crates into the hub airlock; ${phase}`;
    else if (!hold && t < tl.tSpin) { const tk = tl.ships.find(sh => sh.tanker && t >= sh.tOpen && t < sh.tClose);
      if (tk) phase = `${tk.tanker === 'berth trusses' ? 'mounting a berth truss on the end ring' : `pumping ${tk.tanker} into the tugs' and thrusters' tanks`}; ${phase}`; }
    else if (newest && !hold && t < newest.tDocked) phase += ` (${launchLine(newest.f, newest.n, tl.cal(newest.t0))})`;
    build.fuel = null;
    build.shipProp = shipProp;
    return `${head} · ${phase} · ${fmtUTC(c)} · ${fmt(tl.alt.at(c) / 1000, 2)} km${dragNote(tl.alt, c)} · ${propNote(drumPropAt(tl, t))}`;
  }

  // build propellant spent by playback time t: tugs as parts are placed, spin-up over the spin-up
  function drumPropAt(tl, t) {
    const tp = tl.tugProp;
    let lo = 0, hi = tp.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (tp[m][0] <= t) lo = m + 1; else hi = m; }
    return (lo ? tp[lo - 1][1] : 0) + tl.budget.spin * clamp01((t - tl.tSpin) / DSPINUP);
  }
  // the sink rate now and the Sun's part in it (solar maximum 1, minimum 0)
  const dragNote = (alt, c) => { const r = alt.rate(c) * 86400; return r > 0 ? ` (sinking ${fmt(r, r < 10 ? 2 : 0)} m/day, Sun ${solarPhase(c) > 0.5 ? 'active' : 'quiet'})` : ''; };
  const propNote = kg => `build propellant ${fmt(kg / 1000, kg < 1e5 ? 1 : 0)} t`;

  // construction UI -------------------------------------------------------
  const btnBuild = document.getElementById('btn-build');
  const buildbar = document.getElementById('buildbar');
  const controlsEl = document.getElementById('controls');
  const slider = document.getElementById('bb-slider');
  const bbPlay = document.getElementById('bb-play');
  const bbLabel = document.getElementById('bb-label');
  const bbFuel = document.getElementById('bb-fuel');
  const fuelFill = bbFuel.querySelector('.fuel-fill'), fuelVal = bbFuel.querySelector('.fuel-val');
  let fuelShown = null, costShown = '', shipPropShown = null;
  const bbShip = document.getElementById('bb-ship');
  const bbCost = document.getElementById('bb-cost');
  const bbCostVal = bbCost.querySelector('.fuel-val'), bbCostFill = bbCost.querySelector('.fuel-fill');
  let designKey = null, dragging = false, lastLaunchSaid = '', drumFrame = 0;
  const BUILD_VIEW = { drum6: { r: 1500, az: 0.55, el: 0.45 }, drum: { r: 1300, az: 0.55, el: 0.35 }, drum5: { r: 3600, az: 0.55, el: 0.35 }, ring: { r: 330, az: 0.32, el: 0.5 }, ring2: { r: 300, az: 0.32, el: 0.5 }, module: { r: 175, az: 0.32, el: 0.42 } };
  function playLabel() { bbPlay.textContent = build.playing ? 'Pause' : 'Play'; }
  const cadBtns = [...document.querySelectorAll('[data-cadence]')];
  function replan() {                          // re-plan, keeping the same point of the build
    if (!build.on) return;
    const frac = build.t / build.tl.total;
    setupBuild(designKey);
    build.t = frac * build.tl.total;
  }
  function setCadence(days) {
    build.cadence = days;
    cadBtns.forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.cadence === days)));
    replan();
  }
  cadBtns.forEach(b => b.addEventListener('click', () => setCadence(+b.dataset.cadence)));
  const siteBtns = [...document.querySelectorAll('[data-sites]')];
  function setSites(k) {
    build.sites = k;
    siteBtns.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.sites === k)));
    replan();
  }
  siteBtns.forEach(b => b.addEventListener('click', () => setSites(b.dataset.sites)));
  setSites('fl');
  setCadence(1);
  bbPlay.addEventListener('click', () => {
    if (!build.playing && build.t >= build.tl.total) build.t = 0;   // play again from the start
    build.playing = !build.playing;
    playLabel();
  });
  slider.addEventListener('input', () => { build.t = Math.min(build.tl.total, +slider.value * 10); });   // slider steps are 10 s
  slider.addEventListener('pointerdown', () => { dragging = true; });
  slider.addEventListener('pointerup', () => { dragging = false; });
  function setBuild(on, touchUrl = true) {
    if (on && !builtCache[designKey]) return;
    btnBuild.setAttribute('aria-pressed', String(on));
    buildbar.hidden = !on;
    controlsEl.classList.toggle('building', on);
    document.body.classList.toggle('building', on);
    if (on) {
      if (!build.on) {
        setRide(false);
        setWalk(false);
        setupBuild(designKey);
        addReflections(scene);                  // the Starships, tugs and parts in flight
        setWarp(3000);                          // construction is days to months long; start it at the fastest speed
        build.on = true; build.t = 0; build.playing = true;
        Object.assign(view, BUILD_VIEW[designKey]);
      }
    } else if (build.on) {
      build.on = false; build.playing = false;
      const built = builtCache[build.key];
      if (build.parts) build.parts.root.visible = false;
      if (build.torus) { torusFinish(built); build.torus = false; }
      else if (build.drum) {                          // the finished drum again: every part in place
        for (const pt of Object.values(built.parts)) pt.meshes.forEach(im => { im.count = pt.place.length; });
        lodEnable(built, true);
        built.parts.soil.mat.userData.uGreen.value = 1; built.person.visible = true;
        if (built.buildRoot) built.buildRoot.visible = false;
        build.drum = false;
      } else if (!!builtCache[build.key].rg) {
        built.modInsts.forEach(m => { m.count = built.place.length - (built.tipTemplate ? RING.spokes : 0); });
        built.tipInsts.forEach(m => { m.count = RING.spokes; });
        built.nodeInst.count = built.nodePlace.length;
        if (built.sidePorts) built.sidePorts.visible = true;
        built.segInsts.forEach(m => { m.count = built.segPlace.length; });
        built.crewHolder.visible = true;
        built.template.visible = false;
        if (built.tipTemplate) built.tipTemplate.visible = false;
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
      build.t = Math.min(build.tl.total, build.t + dt * warp);
      if (build.t >= build.tl.total) { build.playing = false; playLabel(); }
    }
    const label = stateAt(build.t);
    const spent = costAt(build.tl, build.t, costScenario), totalCost = costAt(build.tl, Infinity, costScenario);
    const costTxt = `${money(spent)} of ${money(totalCost)}`;
    bbCost.hidden = !(totalCost > 0);
    if (totalCost > 0 && costTxt !== costShown) { costShown = costTxt; bbCostVal.textContent = costTxt; bbCostFill.style.width = `${(100 * spent / totalCost).toFixed(1)}%`; }
    const kg = build.fuel == null ? null : Math.round(build.fuel);
    if (kg !== fuelShown) {
      fuelShown = kg;
      bbFuel.hidden = kg == null;
      if (kg != null) {
        fuelFill.style.width = `${(100 * kg / TUG.tank).toFixed(1)}%`;
        fuelVal.textContent = `${kg} / ${TUG.tank} kg`;
        bbFuel.setAttribute('aria-valuenow', String(kg));
        bbFuel.classList.toggle('low', kg < TUG.tank * 0.5);
      }
    }
    const sp = build.shipProp, spTxt = sp ? `${fmt(sp.kg / 1000, 1)} t of ${fmt(sp.max / 1000, 0)} t at orbit insertion; ${fmt(sp.keep / 1000, 0)} t is kept for landing and margin` : '';
    if (spTxt !== shipPropShown) {
      shipPropShown = spTxt;
      bbShip.hidden = !sp;
      if (sp) {
        bbShip.querySelector('.fuel-fill').style.width = `${(100 * sp.kg / sp.max).toFixed(1)}%`;
        bbShip.querySelector('.fuel-val').textContent = spTxt;
        bbShip.setAttribute('aria-valuenow', String(Math.round(sp.kg / 1000)));
      }
    }
    if (!dragging) slider.value = String(Math.round(build.t / 10));
    if (label !== build.lastLabel) {
      build.lastLabel = label;
      bbLabel.textContent = label;
      const said = label.split(' · ').slice(0, 2).join(', ');
      if (said !== lastLaunchSaid) { lastLaunchSaid = said; srEl.textContent = said; }
    }
    shadowDirty = build.drum ? (++drumFrame % 3 === 0) : true;
  }

  // ---------- simulation ----------
  let simT = PERIOD * 0.08;  // start shortly after orbital sunrise
  const simT0 = simT;
  const ORBIT_WARP_MAX = 300;   // one orbit takes at least ~18 s on screen
  let missionT = 0, twilight = false;
  const sunDir0 = new THREE.Vector3(Math.cos(BETA), 0, Math.sin(BETA));
  const zAxis = new THREE.Vector3(0, 0, 1);
  const sunDir = new THREE.Vector3();
  const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _tgt = new THREE.Vector3();
  const qOrbit = new THREE.Quaternion();
  const earthC = earthPivot.position;
  let last = performance.now(), lastHud = 0, lastState = '';
  let shadowDirty = true, shadowSkip = 0;
  const shadowSun = new THREE.Vector3();
  const SHADOW_STEP = Math.cos(THREE.MathUtils.degToRad(0.3));
  // Adaptive resolution. Each second, look at the mean frame time. If it is slow,
  // try a lower pixel ratio, and keep it only if frames actually got faster:
  // a browser frame cap (Chrome caps at 30 fps on battery) looks slow but does
  // not improve at lower resolution, so the sharp image is restored.
  const adapt = { start: 0, frames: 0, trial: null, lockedUntil: 0 };
  const perf = { fps: 0, pixelRatio };
  window.__stationPerf = perf;
  perf.renderer = renderer; perf.scene = scene;
  perf.info = renderer.info;                                       // for checks: draw calls, triangles, programs
  // frame-time recorder for the test harness (tools/test_page.py): begin(), then end() gives the phase's numbers
  const frameLog = new Float32Array(120000);
  let frameLogN = -1;                                              // -1: not recording
  perf.begin = () => { frameLogN = 0; };
  perf.end = () => {
    const n = Math.max(0, frameLogN); frameLogN = -1;
    if (!n) return { frames: 0 };
    const slow = [];                                               // [frame number, ms] of the frames over 25 ms, to place a hitch
    for (let i = 0; i < n && slow.length < 40; i++) if (frameLog[i] > 25) slow.push([i, Math.round(frameLog[i])]);
    const a = Array.from(frameLog.subarray(0, n)).sort((x, y) => x - y), sum = a.reduce((v, x) => v + x, 0), p99 = a[Math.min(n - 1, Math.floor(n * 0.99))];
    return { frames: n, avgMs: sum / n, medMs: a[n >> 1], p99Ms: p99, worstMs: a[n - 1], fps: 1000 * n / sum, low1: 1000 / p99,
      calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, programs: renderer.info.programs.length, pixelRatio, slow };
  };
  perf.build = () => build;                                        // for checks: the construction playback
  perf.dock = () => dock;
  perf.parts = () => builtCache[DKEY] && builtCache[DKEY].parts;   // for checks: toggle drum parts to profile them
  perf.walk = () => walk;                                          // for checks: place the walker
  perf.waterProbe = c => waterProbe(c);                            // for checks: the shader's optics against a reference
  perf.waterRays = r => waterRays(r);                              // for checks: whole rays through the water layers, shader and CPU
  perf.waterLayers = () => waterLayers.map(L => ({ ...L }));       // for checks: the layers as the page has them
  perf.sunSpot = () => {                                           // for checks: move the walker along to where nothing stands between them and the Sun's end of the drum
    for (let k = 0; k < 200; k++) {
      const x = (walk.x + k * 7) % CITY_L;
      let clear = !walkBlocked(x, walk.z);
      for (let s = 2; clear && s < 110; s += 1.5) if (walk.z + s < 2 * CITY_W - 2 && walkBlocked(x, walk.z + s)) clear = false;
      if (clear) { walk.x = x; return true; }
    }
    return false;
  };
  perf.view = () => view;                                          // for checks: point the camera
  perf.sun = () => sun;
  perf.spin = () => spinAngle;
  perf.buildPhysics = () => ({ drum: builtCache[DKEY] ? { ...(({ perItem, ...b }) => b)(drumBudget(builtCache[DKEY])), d: (({ R, len, w, mass, structure, vaultMass, city, soil, trees, airT, n }) =>
      ({ R, len, w, mass, structure, vaultMass, city, soil, trees, airT, n, vaultR: builtCache[DKEY].drum.vault.r, shield: builtCache[DKEY].drum.shield && (({ sz, ...rest }) => rest)(builtCache[DKEY].drum.shield) }))(builtCache[DKEY].drum) } : null, torus: torusBudget(),
    omega: OMEGA, alt: ALT, a: A, mu: MU, cd: LAUNCH.drag.cd, orbit: ORB.label, missionStart });
  perf.build = () => build;
  perf.rhoAt = rhoAt; perf.dragK = dragK;
  perf.feat = feat;
  perf.crowd = () => { const b = walkBuilt(); return b && b.crowd; };   // for checks: the crowd and its mesh
  perf.sunUp = () => {                           // how high the Sun stands over the walker's floor (sine of its elevation; below 0: the floor is in its own shade)
    if (!walk.eye) return null;
    const up = _v1.set(-walk.eye.x, -walk.eye.y, 0).normalize();
    return sunDir.dot(up);
  };

  // The picture is drawn with at most so many pixels: the cost of a frame is
  // mostly per pixel, and on a large or high-density screen walking in the city
  // (shadows every frame, the whole vault overhead) fell to 21 to 24 fps at
  // 2880 x 1800, and at full HD it sat right at the 60 Hz limit, so every other
  // program on the machine cost a frame. Walking draws about 1.6 million pixels
  // (1690 x 950 on a 16:9 screen) and the browser scales the picture up; from
  // outside, where a frame is cheaper, up to 5.6 million.
  const PX_WALK = 1.6e6, PX_VIEW = 5.6e6;
  const prCap = () => Math.min(MAX_PR, Math.sqrt((walk.on ? PX_WALK : PX_VIEW) / Math.max(1, window.innerWidth * window.innerHeight)));
  function fitPixelRatio() {                    // on a resize and when walking starts or stops
    const pr = prCap();
    if (pr === pixelRatio) return;
    pixelRatio = perf.pixelRatio = pr; renderer.setPixelRatio(pr);
    adapt.trial = null; adapt.start = performance.now(); adapt.frames = 0;
  }
  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    fitPixelRatio();
    renderer.setSize(w, h, false);
    camera.aspect = bgCamera.aspect = w / h;
    camera.updateProjectionMatrix();
    bgCamera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  resize();

  function frame(now) {
    renderer.info.reset();
    if (waterReady.at) {                         // the water's trace is compiled: fade it in over a second
      if (!waterReady.on) { waterReady.on = true; perf.waterReadyMs = Math.round(now); }
      waterJoinU.uFade.value = perf.waterFade = Math.min(1, (now - waterReady.at) / 1000);
    }
    const rawMs = Math.max(0, now - last);
    if (frameLogN >= 0 && frameLogN < frameLog.length) frameLog[frameLogN++] = rawMs;
    const dt = paused ? 0 : Math.min(0.1, rawMs / 1000);   // paused: everything holds still
    last = now;
    if (bakeSteps.length || warmBusy) { adapt.start = now; adapt.frames = 0; }   // preparing: slow frames here say nothing about the picture
    else if (++adapt.frames && now - adapt.start > 1000) {
      const ms = (now - adapt.start) / adapt.frames;
      adapt.start = now; adapt.frames = 0;
      perf.fps = Math.round(1000 / ms);
      const setPR = pr => { pixelRatio = pr; renderer.setPixelRatio(pr); resize(); };
      if (adapt.trial) {
        if (ms > adapt.trial.ms * 0.88) { setPR(adapt.trial.pr); adapt.lockedUntil = now + 30000; } // no real gain: undo
        adapt.trial = null;
      } else if (ms > 24 && pixelRatio > 0.75 * prCap() && now > adapt.lockedUntil) {
        adapt.trial = { ms, pr: pixelRatio };
        setPR(Math.max(0.75 * prCap(), pixelRatio - 0.25));
      } else if (ms < 18 && pixelRatio < prCap()) {
        setPR(Math.min(prCap(), pixelRatio + 0.1));
      }
      perf.pixelRatio = pixelRatio;
    }
    // The Sun and Earth run on their own continuous clock, never on the mission
    // calendar: the calendar jumps up to a day in a second or two between
    // launches, which spun the Sun round ~15 times and strobed the lighting.
    // Their rate is also capped, so at high speed day and night still last
    // a few seconds each instead of flickering.
    simT += dt * Math.min(warp, ORBIT_WARP_MAX) * (twilight ? 0.25 : 1);   // linger over sunset and sunrise
    missionT += dt * warp;                      // the true mission clock, uncapped

    // slow microgravity drift of the astronaut (real time, not warped)
    driftT += dt;
    const ts = driftT;
    if (design === DESIGNS.none) view.az += dt * 0.03;   // slow drift behind the menu
    if (build.on) buildFrame(dt);
    if (dock.on) dockFrame(Math.min(0.1, rawMs / 1000) * (paused ? 0 : 1));
    if (ringSpin && (!build.on || build.t >= build.tl.total)) {   // spin is shown in real time, independent of the orbit time warp
      spinAngle += dt * (design.torus ? DRUM6.spin_rpm : design.drum ? DR.spin_rpm : ringRpm) * 2 * P / 60;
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
    BETA = betaOn(missionStart + 1000 * (build.on ? build.tl.cal(build.t) : missionT));   // the season (sun-synchronous orbit)
    sunDir0.set(Math.cos(BETA), 0, Math.sin(BETA));
    earth.quaternion.copy(qOrbit).multiply(tilt);
    sunDir.copy(sunDir0).applyQuaternion(qOrbit);
    earthUniforms.sunDir.value.copy(sunDir);
    earthUniforms.cloudSpin.value = simT * 2e-5; // clouds drift slowly against the ground

    // eclipse: does the ray toward the Sun hit the Earth?
    const sc = sunDir.dot(earthC);
    const miss = Math.sqrt(Math.max(0, earthC.lengthSq() - sc * sc));
    // Orbital sunset/sunrise: the light reaching the station skims the
    // atmosphere first, so it dims gradually (refraction lets a little through
    // even just below the limb) and reddens before it goes.
    const h = sc <= 0 ? 1e9 : miss - RE;             // height of the sunlight ray's closest pass above the surface
    // (widened beyond the physical ~100 km band so the change plays over a few
    // seconds on screen instead of a single frame at high speed)
    const lit = THREE.MathUtils.smoothstep(h, -60e3, 260e3);
    const clear = THREE.MathUtils.smoothstep(h, 20e3, 400e3);
    sun.intensity = 3.4 * lit;
    sun.color.copy(SUN_WHITE).lerp(SUN_RED, 1 - clear);
    twilight = clear < 0.999 && sc > 0 && h > -150e3;
    {
      const sc = sun.shadow.camera, near = walk.on && walk.eye ? (design.torus ? 110 : 45) : design.shadowHalf;   // the torus has no far shadow map: one wider near one
      if (sc.right !== near) {
        Object.assign(sc, { left: -near, right: near, top: near, bottom: -near }); sc.updateProjectionMatrix();
        sun.shadow.normalBias = walk.on ? (design.torus ? 0.06 : 0.03) : design.drum || design.torus ? 0.6 : 0.02;
        sun.shadow.bias = walk.on ? -0.0003 : design.drum || design.torus ? -0.002 : -0.0004;
      }
      const c0 = walk.on && walk.eye ? walk.eye : _v3.set(0, 0, 0);
      sun.target.position.copy(c0);
      sun.position.copy(sunDir).multiplyScalar(design.shadowDist).add(c0);
      if (walk.on) shadowDirty = true;
      const farOn = walk.on && !!design.drum && feat.far;      // from the very first walking frame (the eye is placed later in it): otherwise that frame needs one-Sun shaders that were never prepared
      farSun.visible = farOn;
      if (farOn) {
        farSun.color.copy(sun.color); farSun.intensity = sun.intensity;
        farSun.target.position.copy(c0);
        farSun.position.copy(sunDir).multiplyScalar(FAR_DIST).add(c0);
        farSun.shadow.autoUpdate = false; farSun.shadow.needsUpdate = (++farFrame % feat.farEvery) === 0;
      }
    }
    sunSprite.position.copy(sunDir).multiplyScalar(1.5e8);
    earthshine.intensity = 0.05 + 0.75 * Math.max(0, sunDir.y);
    nightFill.intensity = 0.03 + 0.5 * (1 - lit) * (1 - lit);   // eases in as the last light goes
    if (design.drum || design.torus) setCityLight(0.03 + 0.19 * lit);
    t6NightU.value = 1.5 * (1 - lit);      // light bounced off the sunlit drum; streets and windows at night
    windU.value = driftT;
    if (design.drum && builtCache[DKEY] && builtCache[DKEY].lampMat) builtCache[DKEY].lampMat.emissiveIntensity = 2.5 * (1 - lit);
    if (scene.fog) scene.fog.color.setRGB(0.16 + 0.46 * lit, 0.19 + 0.52 * lit, 0.25 + 0.55 * lit);

    // camera
    const ce = Math.cos(view.el);
    if (walk.on && walkBuilt()) {
      stepWalk(Math.min(0.1, rawMs / 1000));
      walkCamera();
      if (feat.crowd !== false) { const tc = performance.now(); crowdFrame(walkBuilt(), paused ? 0 : Math.min(0.1, rawMs / 1000), lit); perf.crowdMs = 0.95 * (perf.crowdMs || 0) + 0.05 * (performance.now() - tc); } else crowdHide(walkBuilt());
    } else if (dock.on && dock.pos) {                    // follow the ship from outside the rim, a little off to the side
      const out = _v1.copy(dock.pos).setZ(0).normalize();
      camera.position.copy(dock.pos).addScaledVector(out, 170 * view.r / 2300).add(_v2.set(0, 0, 150 * view.r / 2300));
      camera.up.copy(out);
      camera.lookAt(_tgt.copy(dock.pos).addScaledVector(out, -40));
    } else if (ride && ringSpin && design.drum) {        // standing on the promenade, looking along the street
      const d = builtCache[DKEY].drum, th = spinAngle - P / 2;
      const out = _v1.set(Math.cos(th), Math.sin(th), 0), tan = _v2.set(-Math.sin(th), Math.cos(th), 0);
      const eye = out.clone().multiplyScalar(d.R - 0.08 - groundAt(0, 1.5 * P * d.R, 44) - 1.7).addScaledVector(tan, -3).setZ(-d.len / 2 + 44);
      const dir = tan.clone().multiplyScalar(Math.cos(view.az) * Math.cos(view.el))
        .addScaledVector(zAxis, Math.sin(view.az) * Math.cos(view.el)).addScaledVector(out, -Math.sin(view.el));
      camera.position.copy(eye);
      camera.up.copy(out).negate();
      camera.lookAt(_tgt.copy(eye).add(dir));
    } else if (ride && ringSpin) {
      const th = spinAngle + P / design.rg.N;              // middle of module 0 as it turns
      const out = _v1.set(Math.cos(th), Math.sin(th), 0);  // outward = floor direction
      const tan = _v2.set(-Math.sin(th), Math.cos(th), 0);
      _tgt.copy(out).multiplyScalar(design.rg.rc);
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
    if (design.drum && builtCache[DKEY] && !build.on) lodUpdate(builtCache[DKEY]);
    if (design.torus) torusWaterFrame(builtCache.drum6, lit); else waterFrame(design.drum ? builtCache[DKEY] : null, lit);
    // near plane: as far out as the view allows, so the city 3 cm inside the drum hull never bleeds through it (depth precision)
    const big = design.drum || design.torus;
    const near = walk.on || ride ? 0.05 : THREE.MathUtils.clamp(view.r * (big ? 0.02 : 0.004), 0.05, big ? 30 : 10);
    const far = view.r + (design.extent || 400);
    if (near !== camera.near || far !== camera.far) { camera.near = near; camera.far = far; camera.updateProjectionMatrix(); }
    bgCamera.position.copy(camera.position);
    bgCamera.quaternion.copy(camera.quaternion);

    if (!bakeSteps.length && feat.env) envFrame();          // one face of the reflections' picture a frame (before the shadow maps are asked for)
    // the spinning drum re-renders its shadows; seen from outside every 4th
    // frame is plenty (the drum turns 0.5 degree in that time), walking every frame
    if ((shadowDirty || sunDir.dot(shadowSun) < SHADOW_STEP) && (!(design.drum || design.torus) || walk.on || build.on || ++shadowSkip % 4 === 0)) {
      renderer.shadowMap.needsUpdate = true;
      shadowSun.copy(sunDir);
      shadowDirty = false;
    }

    if (now - lastHud > 250) showClock(build.on ? build.tl.cal(build.t) : missionT);
    if (now - lastHud > 250 && metEl) {
      lastHud = now;
      const s = Math.floor(build.on ? build.tl.cal(build.t) : missionT);
      metEl.textContent = `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
      const state = lit > 0.99 ? 'Sunlight' : lit < 0.01 ? 'Eclipse' : 'Terminator';
      lightEl.textContent = state;
      lightEl.className = state === 'Sunlight' ? 'ok' : 'warn';
      if (state !== lastState) { srEl.textContent = `Station is in ${state.toLowerCase()}`; lastState = state; }
    }
    if (photoWanted) { photoWanted = false; loadPhotos(); }
    if (photoQueue.length) applyPhoto();
    if (warmDraw) { const w = warmDraw; warmDraw = null; w(); renderer.shadowMap.needsUpdate = true; }
    drawFrame();
    requestAnimationFrame(frame);
  }
  // compile every shader off the main thread where the browser allows it, then start
  let fadeStart = 0;
  // the Earth's shaders start compiling first, in the background, while the design is built
  const earthCompiled = Promise.all([compileInto(sceneTarget(), bg, bgCamera), surfaceBake.compile(), cloudBake.compile()]);
  routeFromHash();
  statusLine.textContent = 'Preparing Earth...';
  // The water's trace is a large program: the development laptop's driver takes 4 to 30 s to compile it, and the first
  // frame used to wait for it. Now the picture starts at once without the water's optics (the glass is
  // clear, the town already in the water's light), the trace compiles in the background (the browser's
  // parallel compile), and when it is ready the water fades in over a second.
  const waterWarm = new THREE.Scene();
  { const q = new THREE.Mesh(waterQuad.geometry, waterHalfMat); q.frustumCulled = false; waterWarm.add(q); }
  const joinWarm = new THREE.Scene();
  { const q = new THREE.Mesh(waterQuad.geometry, waterJoinMat); q.frustumCulled = false; joinWarm.add(q); }
  Promise.all([compileInto(sceneTarget(), scene, camera), earthCompiled, compileInto(null, joinWarm, waterCam)])
    .catch(() => {})
    .then(() => { last = performance.now(); perf.firstFrameMs = Math.round(last); requestAnimationFrame(frame);
      { const rt = sceneTarget(); compileInto(halfTarget(rt.width, rt.height), waterWarm, waterCam).catch(() => {}).then(() => { waterReady.at = performance.now(); }); }
      if (walkBuilt()) warmWalk(walkBuilt()); });
})();
