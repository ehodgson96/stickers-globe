import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

export function createFeatures({ scene, globe, renderer, sunDirection }) {

  // ── 3. Atmosphere Glow ─────────────────────────────────────────────────
  // Back faces of a slightly larger sphere: the globe hides the middle, so only
  // the thin band of air around the limb shows. Brightness follows how high
  // above the ground the view ray passes, and which side the sun is on.
  function makeAtmosphereGlow() {
    const RADIUS = 1.12;
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(RADIUS, 96, 64),
      new THREE.ShaderMaterial({
        vertexShader: `
          varying vec3 vWorldPos;
          void main() {
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vWorldPos = wp.xyz;
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: `
          uniform vec3  uSunDirection;
          uniform float uIntensity;
          uniform float uPower;
          varying vec3  vWorldPos;
          void main() {
            vec3  dir     = normalize(vWorldPos - cameraPosition);
            vec3  closest = cameraPosition + dir * max(-dot(cameraPosition, dir), 0.0);
            float height  = clamp((length(closest) - 1.0) / ${(RADIUS - 1).toFixed(3)}, 0.0, 1.0);
            float air     = exp(-height * uPower) * (1.0 - height);
            float sun     = dot(normalize(closest), uSunDirection);
            float lit     = smoothstep(-0.18, 0.5, sun);
            vec3  color   = mix(vec3(0.9, 0.45, 0.25), vec3(0.35, 0.62, 1.0), smoothstep(-0.25, 0.2, sun));
            gl_FragColor  = vec4(color, air * uIntensity * lit);
          }
        `,
        uniforms: {
          uSunDirection: { value: sunDirection },
          uIntensity:    { value: 0.4 },
          uPower:        { value: 6 }
        },
        side:        THREE.BackSide,
        transparent: true,
        blending:    THREE.AdditiveBlending,
        depthWrite:  false
      })
    );
    globe.add(mesh);

    return {
      id: 'atmosphereGlow',
      label: 'Atmosphere Glow',
      getEnabled: () => mesh.visible,
      setEnabled: (v) => { mesh.visible = Boolean(v); },
      controls: [
        {
          id: 'intensity',
          label: 'Intensity',
          type: 'range',
          min: 0,
          max: 2,
          step: 0.05,
          get: () => mesh.material.uniforms.uIntensity.value,
          set: (v) => { mesh.material.uniforms.uIntensity.value = Number(v); }
        },
        {
          id: 'power',
          label: 'Tightness',
          type: 'range',
          min: 1,
          max: 12,
          step: 0.5,
          get: () => mesh.material.uniforms.uPower.value,
          set: (v) => { mesh.material.uniforms.uPower.value = Number(v); }
        }
      ],
      _update() {}
    };
  }

  // ── 4. Clouds ──────────────────────────────────────────────────────────
  // The cloud map is generated once on the GPU at startup (nothing to
  // download), then drawn as a normal texture on a sphere just above the globe.
  function bakeCloudTexture() {
    const width = window.matchMedia('(max-width: 768px), (pointer: coarse)').matches ? 1024 : 2048;
    const target = new THREE.WebGLRenderTarget(width, width / 2, {
      depthBuffer: false,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      wrapS: THREE.RepeatWrapping,
      anisotropy: 4
    });
    const quad = new FullScreenQuad(new THREE.ShaderMaterial({
      vertexShader: `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
      `,
      fragmentShader: `
        precision highp float;
        varying vec2 vUv;

        float hash(vec3 p) {
          p = fract(p * 0.1031);
          p += dot(p, p.zyx + 31.32);
          return fract((p.x + p.y) * p.z);
        }
        float noise(vec3 p) {
          vec3 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x),
                mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
            mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
                mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
        }
        float fbm(vec3 p) {
          float sum = 0.0, amp = 0.5;
          for (int i = 0; i < 6; i++) { sum += amp * noise(p); p = p * 2.03 + 17.0; amp *= 0.5; }
          return sum;
        }

        void main() {
          // Sample on the sphere, so there is no seam and no pinching at the poles
          float lng = vUv.x * 6.2831853, lat = (vUv.y - 0.5) * 3.1415927;
          vec3 p = vec3(cos(lat) * cos(lng), sin(lat), cos(lat) * sin(lng)) + 20.0;
          p.y *= 1.5; // weather stretches east-west

          vec3 swirl = vec3(fbm(p * 2.0), fbm(p * 2.0 + 5.2), fbm(p * 2.0 + 9.7)) - 0.5;
          float n = fbm(p * 2.6 + swirl * 2.4) * 0.7 + fbm(p * 9.0 + swirl * 5.0) * 0.3;
          n += 0.035 * cos(lat * 6.0); // wetter at the equator and 60 deg, drier at 30 deg
          gl_FragColor = vec4(vec3(smoothstep(0.5, 0.74, n)), 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false
    }));
    renderer.setRenderTarget(target);
    quad.render(renderer);
    renderer.setRenderTarget(null);
    quad.material.dispose();
    quad.dispose();
    return target.texture;
  }

  function makeClouds() {
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(1.008, 96, 64),
      new THREE.ShaderMaterial({
        vertexShader: `
          varying vec2 vUv;
          varying vec3 vNormalWorld;
          void main() {
            vUv = uv;
            vNormalWorld = (modelMatrix * vec4(normal, 0.0)).xyz;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform sampler2D uClouds;
          uniform vec3  uSunDirection;
          uniform float uOpacity;
          varying vec2  vUv;
          varying vec3  vNormalWorld;
          void main() {
            float sun   = dot(normalize(vNormalWorld), uSunDirection);
            float day   = smoothstep(-0.12, 0.35, sun);
            vec3  tint  = mix(vec3(1.0, 0.68, 0.48), vec3(1.0), smoothstep(0.0, 0.35, sun));
            vec3  color = mix(vec3(0.012, 0.016, 0.028), tint, day);
            // Thin out as the camera comes down, so the ground stays readable
            float near  = mix(0.25, 1.0, smoothstep(1.1, 1.7, length(cameraPosition)));
            gl_FragColor = vec4(color, texture2D(uClouds, vUv).r * uOpacity * near * mix(0.6, 1.0, day));
          }
        `,
        uniforms: {
          uClouds:       { value: bakeCloudTexture() },
          uSunDirection: { value: sunDirection },
          uOpacity:      { value: 0.85 }
        },
        transparent: true,
        depthWrite:  false
      })
    );
    globe.add(mesh);
    let speed = 1;

    return {
      id: 'clouds',
      label: 'Clouds',
      getEnabled: () => mesh.visible,
      setEnabled: (v) => { mesh.visible = Boolean(v); },
      controls: [
        {
          id: 'opacity',
          label: 'Opacity',
          type: 'range',
          min: 0,
          max: 1,
          step: 0.05,
          get: () => mesh.material.uniforms.uOpacity.value,
          set: (v) => { mesh.material.uniforms.uOpacity.value = Number(v); }
        },
        {
          id: 'speed',
          label: 'Drift',
          type: 'range',
          min: 0,
          max: 10,
          step: 0.5,
          get: () => speed,
          set: (v) => { speed = Number(v); }
        }
      ],
      _update(_time, dt) { mesh.rotation.y += dt * 0.004 * speed; }
    };
  }

  // ── 7. Asteroid Belt ───────────────────────────────────────────────────
  function makeAsteroidBelt() {
    let count    = 50;
    let instMesh = null;
    let angle    = 0;

    function build(n) {
      if (instMesh) {
        scene.remove(instMesh);
        instMesh.geometry.dispose();
        instMesh.material.dispose();
      }
      const geo = new THREE.IcosahedronGeometry(0.008, 0);
      const mat = new THREE.MeshStandardMaterial({
        color: 0x888888, roughness: 1, metalness: 0.2
      });
      instMesh = new THREE.InstancedMesh(geo, mat, n);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + (Math.random() - 0.5) * 0.3;
        const r = 1.65 + Math.random() * 0.25;
        const y = (Math.random() - 0.5) * 0.12;
        dummy.position.set(Math.cos(a) * r, y, Math.sin(a) * r);
        dummy.scale.setScalar(0.5 + Math.random() * 1.0);
        dummy.rotation.set(
          Math.random() * Math.PI * 2,
          Math.random() * Math.PI * 2,
          0
        );
        dummy.updateMatrix();
        instMesh.setMatrixAt(i, dummy.matrix);
      }
      instMesh.instanceMatrix.needsUpdate = true;
      instMesh.visible = true;
      scene.add(instMesh);
    }

    build(count);

    return {
      id: 'asteroidBelt',
      label: 'Asteroid Belt',
      getEnabled: () => instMesh.visible,
      setEnabled: (v) => { instMesh.visible = Boolean(v); },
      controls: [
        {
          id: 'count',
          label: 'Count',
          type: 'range',
          min: 10,
          max: 300,
          step: 10,
          get: () => count,
          set: (v) => { count = Math.round(v); build(count); }
        }
      ],
      _update(_time, dt) {
        if (!instMesh.visible) return;
        angle += dt * 0.05;
        instMesh.rotation.y = angle;
      }
    };
  }

  // ── 8. Parallax Stars ──────────────────────────────────────────────────
  function makeParallaxStars() {
    function buildLayer(n, r, size, brightness) {
      const positions = new Float32Array(n * 3);
      const colors    = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const theta = Math.random() * Math.PI * 2;
        const phi   = Math.acos(2 * Math.random() - 1);
        positions[i * 3]     = r * Math.sin(phi) * Math.cos(theta);
        positions[i * 3 + 1] = r * Math.cos(phi);
        positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
        const b = brightness * (0.4 + Math.random() * 0.6);
        colors[i * 3]     = b;
        colors[i * 3 + 1] = b;
        colors[i * 3 + 2] = b * (0.8 + Math.random() * 0.2);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setAttribute('color',    new THREE.BufferAttribute(colors,    3));
      const mat = new THREE.PointsMaterial({
        size,
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        sizeAttenuation: false,
        alphaTest: 0.01,
        blending: THREE.AdditiveBlending
      });
      return new THREE.Points(geo, mat);
    }

    const mid   = buildLayer(2000, 62, 1.4, 0.45);
    const close = buildLayer(1000, 40, 2.0, 0.30);
    mid.visible   = true;
    close.visible = true;
    scene.add(mid);
    scene.add(close);

    return {
      id: 'parallaxStars',
      label: 'Parallax Stars',
      getEnabled: () => mid.visible,
      setEnabled: (v) => { mid.visible = close.visible = Boolean(v); },
      controls: [],
      _update() {}
    };
  }

  // ── 9. Shooting Stars ─────────────────────────────────────────────────
  function makeShootingStars() {
    let enabled = true;
    const MAX_ACTIVE = 3;
    let timeSinceLastSpawn = 0;
    let nextSpawnIn = 5 + Math.random() * 5;

    const stars = [];
    for (let i = 0; i < MAX_ACTIVE; i++) {
      const geo = new THREE.BufferGeometry();
      const positions = new Float32Array(6); // 2 vertices * 3 components
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      const mat = new THREE.LineBasicMaterial({
        color: 0xffffff,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      const line = new THREE.Line(geo, mat);
      line.visible = false;
      scene.add(line);
      stars.push({
        line,
        geo,
        mat,
        active: false,
        life: 0,
        maxLife: 1,
        origin: new THREE.Vector3(),
        direction: new THREE.Vector3(),
        speed: 20
      });
    }

    function spawnStar() {
      const inactive = stars.filter(s => !s.active);
      if (inactive.length === 0) return;
      const star = inactive[Math.floor(Math.random() * inactive.length)];

      const u = Math.random();
      const v = Math.random();
      const theta = 2 * Math.PI * u;
      const phi = Math.acos(2 * v - 1);
      const r = 75;
      star.origin.set(
        r * Math.sin(phi) * Math.cos(theta),
        r * Math.cos(phi),
        r * Math.sin(phi) * Math.sin(theta)
      );

      const rand = new THREE.Vector3(
        Math.random() - 0.5,
        Math.random() - 0.5,
        Math.random() - 0.5
      );
      star.direction.crossVectors(star.origin, rand).normalize();

      star.speed = 18 + Math.random() * 14;
      star.maxLife = 0.9 + Math.random() * 0.8;
      star.life = 0;
      star.active = true;
      star.line.visible = true;
    }

    function updateStar(star, dt) {
      star.life += dt;
      const t = star.life / star.maxLife;
      const trailLen = 10;
      const headDist = star.life * star.speed;
      const tailDist = Math.max(0, headDist - trailLen);

      const head = star.origin.clone().addScaledVector(star.direction, headDist);
      const tail = star.origin.clone().addScaledVector(star.direction, tailDist);

      const positions = star.geo.attributes.position.array;
      positions[0] = tail.x;
      positions[1] = tail.y;
      positions[2] = tail.z;
      positions[3] = head.x;
      positions[4] = head.y;
      positions[5] = head.z;
      star.geo.attributes.position.needsUpdate = true;

      star.mat.opacity = Math.sin(t * Math.PI) * 0.8;

      if (star.life >= star.maxLife) {
        star.active = false;
        star.line.visible = false;
      }
    }

    return {
      id: 'shootingStars',
      label: 'Shooting Stars',
      getEnabled: () => enabled,
      setEnabled: (v) => {
        enabled = Boolean(v);
        if (!enabled) {
          stars.forEach(s => {
            s.active = false;
            s.line.visible = false;
          });
        }
      },
      controls: [],
      _update(_time, dt) {
        if (!enabled) return;

        timeSinceLastSpawn += dt;
        if (timeSinceLastSpawn >= nextSpawnIn) {
          spawnStar();
          timeSinceLastSpawn = 0;
          nextSpawnIn = 7 + Math.random() * 10;
        }

        stars.forEach(s => {
          if (s.active) updateStar(s, dt);
        });
      }
    };
  }

  // ── Assemble ──────────────────────────────────────────────────────────
  const features = [
    makeAtmosphereGlow(),
    makeClouds(),
    makeAsteroidBelt(),
    makeParallaxStars(),
    makeShootingStars()
  ];

  return {
    features,
    update(time, dt) {
      features.forEach((f) => { if (f._update) f._update(time, dt); });
    },
    onSelect(index) {
      features.forEach((f) => { if (f._onSelect) f._onSelect(index); });
    }
  };
}
