import { CONFIG } from "./config.js";
import { createScene } from "./scene.js";
import { createGlobe } from "./globe.js";
import { createMarkers } from "./markers.js";
import { createFeatures } from "./features.js";
import { createUI } from "./ui.js";
import { createAudio } from "./audio.js";
import { createMinigame } from "./minigame.js";
import { createMapView } from "./map.js";
import { initParticles } from "./particles-bg.js";
import { vectorToAngles, animateOrbit, shortestAngleDelta } from "./utils.js";
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(CONFIG.supabase.url, CONFIG.supabase.publishableKey);

async function init() {
  const container = document.getElementById("globe-container");

  // Load sticker data
  let stickerData = [];
  try {
    const { data, error } = await supabase
      .from('stickers')
      .select('lat, lng, title, date, link, image_url, like_count')
      .order('id', { ascending: true });
    if (error) throw error;
    stickerData = data.map((s) => ({
      lat: s.lat,
      lng: s.lng,
      title: s.title,
      date: s.date,
      link: s.link,
      imageUrl: s.image_url,
      likeCount: String(s.like_count)
    }));
  } catch (error) {
    console.error("Error loading stickers:", error);
  }

  // Special markers — added before UI/markers so they appear in the sidebar
  stickerData.push({
    title: 'UFO',
    date: '???',
    link: 'https://www.shroomsquad.co.uk',
    imageUrl: 'UFOSticker.png',
    likeCount: '∞',
    isUfo: true
  });
  stickerData.push({
    title: 'The Moon',
    date: '???',
    link: 'https://www.shroomsquad.co.uk',
    imageUrl: 'MoonSticker.png',
    likeCount: '∞',
    isMoon: true
  });

  // Start particle background behind the loading overlay
  const particlesBg = document.getElementById('particles-bg');
  const particles = particlesBg ? initParticles(particlesBg, {
    particleCount: 800,
    particleSpread: 30,
    speed: 0.1,
    particleColors: ['#9eefd5', '#ffffff', '#7dd3c8'],
    moveParticlesOnHover: true,
    particleHoverFactor: 0.3,
    alphaParticles: false,
    particleBaseSize: 100,
    sizeRandomness: 1,
    cameraDistance: 20,
    disableRotation: false,
  }) : null;

  // Setup loading manager
  const loadingManager = new THREE.LoadingManager();
  const textureLoader = new THREE.TextureLoader(loadingManager);
  const gltfLoader = new GLTFLoader(loadingManager);

  // Create UI early to control loading overlay
  const sceneSetup = createScene(container);
  const ui = createUI(
    stickerData,
    container,
    sceneSetup.camera,
    sceneSetup.orbit,
    sceneSetup
  );

  loadingManager.onStart = () => ui.loading.show();
  loadingManager.onError = (url) => console.error(`Error loading ${url}`);

  // Warm the browser cache with sticker photos in the background, so the
  // popout shows them instantly on click. Not tied to loadingManager —
  // this must not hold up the loading overlay.
  stickerData.forEach((s) => {
    if (!s.imageUrl) return;
    const src = /^https?:\/\//.test(s.imageUrl)
      ? s.imageUrl
      : `./assets/stickers/${s.imageUrl}`;
    new Image().src = src;
  });

  // Create globe and markers
  const globeSetup = createGlobe(sceneSetup.scene, textureLoader, gltfLoader);
  sceneSetup.setOutlineTargets([globeSetup.globe, globeSetup.celestial.mars.mesh]);
  const markerSetup = createMarkers(
    globeSetup.globe,
    stickerData,
    textureLoader,
    sceneSetup.camera,
    container
  );

  const moonIndex = stickerData.length - 1;
  const ufoIndex = stickerData.length - 2;

  markerSetup.addMoonMarker(
    globeSetup.celestial.moon.mesh,
    stickerData[moonIndex],
    moonIndex
  );

  const featureSetup = createFeatures({
    scene:      sceneSetup.scene,
    globe:      globeSetup.globe,
    renderer:   sceneSetup.renderer,
    sunDirection: globeSetup.sunDirection
  });
  ui.settings.addFeatures([markerSetup.markerFeature, ...featureSetup.features]);

  // Audio
  const audio = createAudio();
  const soundToggleBtn = document.getElementById('sound-toggle');
  soundToggleBtn?.addEventListener('click', () => {
    const on = audio.toggle();
    soundToggleBtn.classList.toggle('active', on);
  });

  // Mini-game
  const minigame = createMinigame({
    globe: globeSetup.globe,
    getUfo: () => globeSetup.ufo,
    getCow: () => globeSetup.getNamedModel('cow'),
    audio
  });

  // ── Ground-level map view (Google Earth style dive) ─────────────────────
  const mapView = createMapView(container, stickerData, {
    onEnter: () => audio.playSelect(),
    onMarkerSelect: (index) => {
      if (index === null) { deselectSticker(); return; }
      audio.playSelect();
      ui.sidebar.reveal(index);
      ui.sidebar.setActive(index);
      ui.sidebar.scrollTo(index);
      // Keep the globe's marker highlight in sync for when the user re-emerges
      markerSetup.highlightMarker(index);
    },
    onExit: (index) => {
      // Pull the camera back out so the user re-emerges in orbit, not jammed
      // against the surface (which would immediately re-trigger the dive).
      sceneSetup.orbit.radius = 1.8;
      sceneSetup.velocity.theta = sceneSetup.velocity.phi = 0;
      sceneSetup.updateCamera();
      markerSetup.updateScales(sceneSetup.orbit.radius);
      // Carry the ground-view selection back up to orbit
      if (index === null) deselectSticker();
      else selectSticker(index);
    }
  });

  // Accumulated zoom-in intent while already at minimum orbit radius.
  // Once it passes the threshold, we dive into the map view.
  let diveCharge = 0;
  const DIVE_THRESHOLD = 150;

  function chargeDive(amount) {
    diveCharge += amount;
    if (diveCharge >= DIVE_THRESHOLD) {
      diveCharge = 0;
      enterMapView();
    }
  }

  function enterMapView() {
    if (mapView.isActive() || minigame.isActive()) return;
    // Keep the selection if its pin is what the user is zooming in on
    const keep = selectedPinInView() ? selectedIndex : null;
    if (keep === null) deselectSticker();
    cancelFlight();
    sceneSetup.orbit.lockedMarker = null;
    ui.popout.hide();

    // Lat/lng of the surface point currently under the camera, accounting
    // for globe rotation (inverse of latLngToVector3 in globe-local space).
    const local = globeSetup.globe
      .worldToLocal(sceneSetup.camera.position.clone())
      .normalize();
    const lat = 90 - (Math.acos(THREE.MathUtils.clamp(local.y, -1, 1)) * 180) / Math.PI;
    let lng = (Math.atan2(local.z, -local.x) * 180) / Math.PI - 180;
    if (lng < -180) lng += 360;
    if (lng > 180) lng -= 360;

    // Final camera push toward the surface while the map crossfades in
    const r0 = sceneSetup.orbit.radius;
    const t0 = performance.now();
    (function push() {
      const t = Math.min((performance.now() - t0) / 700, 1);
      sceneSetup.orbit.radius = r0 + (1.04 - r0) * t;
      sceneSetup.updateCamera();
      if (t < 1 && mapView.isActive()) requestAnimationFrame(push);
    })();

    if (keep === null) mapView.show(lat, lng);
    else mapView.show(stickerData[keep].lat, stickerData[keep].lng, keep);
  }

  let preGameRadius = CONFIG.orbit.radius;

  const _sidebarEl  = document.querySelector('.sidebar');
  const _sidebarBtn = document.getElementById('sidebar-toggle');

  function setGameUI(gameActive) {
    markerSetup.setVisible(!gameActive);
    if (gameActive) {
      _sidebarEl?.classList.add('collapsed');
      _sidebarBtn?.setAttribute('aria-expanded', 'false');
    } else {
      _sidebarEl?.classList.remove('collapsed');
      _sidebarBtn?.setAttribute('aria-expanded', 'true');
    }
  }

  ui.gameBtn?.addEventListener('click', () => {
    deselectSticker(); // a locked marker would hold the chase camera
    preGameRadius = sceneSetup.orbit.radius;
    sceneSetup.orbit.radius = 4.5;
    globeSetup.setGameMode(true);
    setGameUI(true);
    minigame.start();
  });

  // Re-enable game mode when player hits "PLAY AGAIN" (minigame.js calls start() directly)
  document.getElementById('mg-restart')?.addEventListener('click', () => {
    deselectSticker();
    globeSetup.setGameMode(true);
    sceneSetup.orbit.radius = 4.5;
    setGameUI(true);
  });

  // Restore normal orbit when game ends (timer or ESC)
  minigame.onEnd(() => {
    globeSetup.setGameMode(false);
    sceneSetup.orbit.radius = preGameRadius;
    setGameUI(false);
  });
  const _origStop = minigame.stop;
  minigame.stop = function() {
    _origStop();
    globeSetup.setGameMode(false);
    sceneSetup.orbit.radius = preGameRadius;
    setGameUI(false);
  };

  // UFO GLTF is async — add its marker once everything has loaded
  loadingManager.onLoad = () => {
    // Reset scaleAnim so all markers grow in after the overlay disappears
    markerSetup.markers.forEach(m => { m.userData.scaleAnim = 0; m.visible = false; });
    if (globeSetup.ufo) {
      markerSetup.addUfoMarker(globeSetup.ufo, stickerData[ufoIndex], ufoIndex);
    }
    // Hold for 2s, then fade out over 1s, then release the WebGL context
    setTimeout(() => {
      ui.loading.hide();
      setTimeout(() => particles?.destroy(), 1000);
    }, 1500);
  };
  setupControls(container, sceneSetup, markerSetup, ui, minigame, {
    isMapActive: () => mapView.isActive(),
    chargeDive,
    resetDive: () => { diveCharge = 0; },
    cancelFlight
  });

  // ── Ripple system ────────────────────────────────────────────────────────
  const rippleRings = [];
  const MAX_RIPPLES = 3;

  for (let i = 0; i < MAX_RIPPLES; i++) {
    const mesh = new THREE.Mesh(
      new THREE.RingGeometry(0.04, 0.05, 32),
      new THREE.MeshBasicMaterial({
        color: 0xe74c3c,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      })
    );
    mesh.visible = false;
    globeSetup.globe.add(mesh);
    rippleRings.push({ mesh, active: false, life: 0, normal: new THREE.Vector3() });
  }

  function triggerRipple(worldPos) {
    const ring = rippleRings.find(r => !r.active);
    if (!ring) return;
    // Convert world pos to globe-local
    const localPos = globeSetup.globe.worldToLocal(worldPos.clone());
    ring.normal.copy(localPos).normalize();
    ring.mesh.position.copy(ring.normal).multiplyScalar(1.005);
    ring.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), ring.normal);
    ring.mesh.scale.setScalar(1);
    ring.mesh.material.opacity = 0.8;
    ring.mesh.visible = true;
    ring.active = true;
    ring.life = 0;
  }

  function updateRipples(dt) {
    rippleRings.forEach(r => {
      if (!r.active) return;
      r.life += dt;
      const t = r.life / 1.2;
      r.mesh.scale.setScalar(1 + t * 3);
      r.mesh.material.opacity = 0.5 * (1 - t);
      if (t >= 1) {
        r.active = false;
        r.mesh.visible = false;
      }
    });
  }

  // ── Tooltip ──────────────────────────────────────────────────────────────
  const tooltip = document.getElementById('marker-tooltip');
  let _lastHoverIndex = null;

  container.addEventListener('mousemove', (e) => {
    if (minigame.isActive() || mapView.isActive()) return;
    const rect = container.getBoundingClientRect();
    const idx = markerSetup.getHovered(e.clientX, e.clientY, rect);
    if (idx !== _lastHoverIndex) {
      _lastHoverIndex = idx;
      if (idx !== null && tooltip) {
        const s = stickerData[idx];
        tooltip.textContent = s?.title || 'Sticker';
        tooltip.style.left = `${e.clientX - rect.left}px`;
        tooltip.style.top = `${e.clientY - rect.top}px`;
        tooltip.classList.remove('hidden');
      } else {
        tooltip?.classList.add('hidden');
      }
    } else if (idx !== null && tooltip) {
      tooltip.style.left = `${e.clientX - rect.left}px`;
      tooltip.style.top = `${e.clientY - rect.top}px`;
    }
  });

  container.addEventListener('mouseleave', () => {
    _lastHoverIndex = null;
    tooltip?.classList.add('hidden');
  });

  // Selection logic
  let currentAnimation = null;
  let selectedIndex = null;

  // At dive height the screen only spans a few degrees of the globe
  function selectedPinInView() {
    const pin = selectedIndex === null ? null : markerSetup.markerGroup.children[selectedIndex];
    if (!pin) return false; // nothing selected, or Moon/UFO (not on the map)
    const angle = pin.getWorldPosition(new THREE.Vector3()).angleTo(sceneSetup.camera.position);
    return angle < THREE.MathUtils.degToRad(6);
  }

  function cancelFlight() {
    if (currentAnimation) currentAnimation.token.cancel = true;
  }

  function selectSticker(index) {
    if (minigame.isActive()) return;
    cancelFlight();
    sceneSetup.orbit.lockedMarker = null;
    selectedIndex = index;

    ui.sidebar.reveal(index);
    ui.sidebar.setActive(index);
    markerSetup.highlightMarker(index);
    featureSetup.onSelect(index);

    const s = stickerData[index];
    if (s?.isMoon || s?.isUfo) {
      audio.playSecret();
      markerSetup.revealMarker(index);
    } else {
      audio.playSelect();
    }

    // Moon marker (and any future noFly markers): show popout, skip camera fly
    const marker = markerSetup.markers[index];
    if (marker && marker.userData.noFly) {
      ui.popout.show(index);
      return;
    }

    const markerContainer = markerSetup.markerGroup.children[index];
    const worldPos = new THREE.Vector3();
    markerContainer.getWorldPosition(worldPos);

    triggerRipple(worldPos);

    const { theta: targetTheta, phi: targetPhiRaw } = vectorToAngles(worldPos);
    const targetPhi = THREE.MathUtils.clamp(
      targetPhiRaw,
      sceneSetup.orbit.minPhi,
      sceneSetup.orbit.maxPhi
    );

    currentAnimation = animateOrbit(
      sceneSetup.orbit,
      targetTheta,
      targetPhi,
      () => {
        sceneSetup.updateCamera();
        markerSetup.updateScales(sceneSetup.orbit.radius);
      }
    );

    currentAnimation.done.then((token) => {
      if (!token.cancel) {
        sceneSetup.orbit.lockedMarker = markerContainer;
        ui.popout.show(index);
      }
    });
  }

  function deselectSticker() {
    cancelFlight();
    selectedIndex = null;
    sceneSetup.orbit.lockedMarker = null;
    markerSetup.highlightMarker(null);
    ui.sidebar.setActive(null);
    ui.popout.hide();
  }

  markerSetup.onSelect((index) => {
    if (mapView.isActive()) return; // clicks in ground view belong to the map
    if (minigame.isActive()) return; // hidden pins still catch rays
    if (index === null) { deselectSticker(); return; }
    selectSticker(index);
    ui.sidebar.scrollTo(index);
  });

  ui.sidebar.onClick((index) => {
    const s = stickerData[index];
    if (mapView.isActive() && !s?.isUfo && !s?.isMoon) {
      // Stay in ground view: fly the map to the pin instead of moving the globe
      audio.playSelect();
      ui.sidebar.setActive(index);
      markerSetup.highlightMarker(index);
      mapView.focusSticker(index);
      return;
    }
    if (mapView.isActive()) mapView.hide(); // UFO/Moon live in orbit — surface first
    selectSticker(index);
  });

  // On mobile the logo sits over the globe, so fade it while they overlap
  const logoEl = container.querySelector('.logo');
  const mobileQuery = window.matchMedia('(max-width: 768px)');
  let logoOpacity = 1;

  function updateLogo() {
    if (!logoEl) return;
    let opacity = 1;
    if (mobileQuery.matches) {
      const halfH = container.clientHeight / 2;
      const halfFov = THREE.MathUtils.degToRad(sceneSetup.camera.fov / 2);
      const globeAngle = Math.asin(Math.min(1, 1 / sceneSetup.orbit.radius));
      const globeTop = halfH * (1 - Math.tan(globeAngle) / Math.tan(halfFov));
      const overlap = logoEl.offsetTop + logoEl.offsetHeight - globeTop;
      opacity = THREE.MathUtils.clamp(1 - (overlap - 10) / 30, 0, 1); // 10px touch is fine
    }
    if (opacity === logoOpacity) return;
    logoOpacity = opacity;
    logoEl.style.opacity = opacity;
  }

  // Animation loop
  let fpsFrames = 0;
  let fpsTimeAnchor = performance.now();
  let fpsLastSample = fpsTimeAnchor;
  let prevTime = performance.now();

  function animate() {
    requestAnimationFrame(animate);

    const now = performance.now();
    const dt = Math.min((now - prevTime) / 1000, 0.1); // seconds, capped at 100 ms
    prevTime = now;
    fpsFrames += 1;
    if (now - fpsLastSample >= 250) {
      const elapsed = now - fpsTimeAnchor;
      const fps = (fpsFrames * 1000) / Math.max(elapsed, 1);
      ui.settings.setFps(fps);
      fpsFrames = 0;
      fpsTimeAnchor = now;
      fpsLastSample = now;
    }

    if (!minigame.isActive()) {
      globeSetup.rotate(0.0005);
    }
    globeSetup.sun.update();
    globeSetup.celestial.moon.update();
    globeSetup.celestial.mars.update();
    globeSetup.updateOrbitingModels();

    minigame.update(dt);
    updateRipples(dt);

    // Camera lerps toward UFO during mini-game
    if (minigame.isActive()) {
      const ufo = globeSetup.ufo;
      if (ufo) {
        const ufoWorld = new THREE.Vector3();
        ufo.getWorldPosition(ufoWorld);
        const { theta: tgtTheta, phi: tgtPhi } = vectorToAngles(ufoWorld);
        // Tilt the chase camera below the UFO so its beam and the ground
        // contact point are visible (instead of looking straight down on it)
        const GAME_CAM_TILT = 0.38;
        const clampedPhi = THREE.MathUtils.clamp(tgtPhi + GAME_CAM_TILT, sceneSetup.orbit.minPhi, sceneSetup.orbit.maxPhi);
        const t = 1 - Math.pow(0.15, dt); // ~85% closed per second — cinematic lag
        sceneSetup.orbit.theta += shortestAngleDelta(sceneSetup.orbit.theta, tgtTheta) * t;
        sceneSetup.orbit.phi   += (clampedPhi - sceneSetup.orbit.phi) * t;
      }
    }

    // Track locked marker
    if (sceneSetup.orbit.lockedMarker) {
      const worldPos = new THREE.Vector3();
      sceneSetup.orbit.lockedMarker.getWorldPosition(worldPos);
      const { theta, phi } = vectorToAngles(worldPos);
      sceneSetup.orbit.theta = theta;
      sceneSetup.orbit.phi = THREE.MathUtils.clamp(
        phi,
        sceneSetup.orbit.minPhi,
        sceneSetup.orbit.maxPhi
      );
      ui.popout.updatePosition();
    }

    // Apply inertia
    if (!sceneSetup.velocity._paused) {
      sceneSetup.orbit.theta += sceneSetup.velocity.theta;
      sceneSetup.orbit.phi += sceneSetup.velocity.phi;
      sceneSetup.orbit.phi = Math.max(
        sceneSetup.orbit.minPhi,
        Math.min(sceneSetup.orbit.maxPhi, sceneSetup.orbit.phi)
      );

      sceneSetup.velocity.theta *= CONFIG.orbit.damping;
      sceneSetup.velocity.phi *= CONFIG.orbit.damping;

      if (Math.abs(sceneSetup.velocity.theta) < 0.00001)
        sceneSetup.velocity.theta = 0;
      if (Math.abs(sceneSetup.velocity.phi) < 0.00001)
        sceneSetup.velocity.phi = 0;
    }

    sceneSetup.updateCamera();
    updateLogo();
    markerSetup.updateScales(sceneSetup.orbit.radius, dt);
    markerSetup.updateSway(performance.now() / 1000);
    featureSetup.update(now / 1000, dt);
    if (!mapView.isCovering()) sceneSetup.render();
  }

  animate();
}

function setupControls(container, sceneSetup, markerSetup, ui, minigame, mapHooks) {
  let isDragging = false;
  let previousPos = { x: 0, y: 0 };
  let lastMoveTime = 0;
  let touchStartDistance = 0;
  let touchMoved = false;

  const { orbit, velocity, updateCamera } = sceneSetup;

  function onDragStart() {
    isDragging = true;
    velocity.theta = velocity.phi = 0;
    velocity._paused = true;
  }

  function releaseMarker() {
    mapHooks.cancelFlight();
    orbit.lockedMarker = null;
    ui.popout.hide();
  }

  function onDragEnd() {
    isDragging = false;
    velocity._paused = false;
  }


  function isFrom(el, selector) {
    return el && el.closest && el.closest(selector);
  }

  // Mouse
  container.addEventListener("mousedown", (e) => {
    if (minigame.isActive() || mapHooks.isMapActive()) return;
    if (isFrom(e.target, '#map-view')) return;
    if (isFrom(e.target, '#sticker-popout')) return;
    if (isFrom(e.target, '.controls')) return;
    if (isFrom(e.target, '#settings-panel')) return;
    if (isFrom(e.target, '#settings-cog')) return;
    if (isFrom(e.target, '#sidebar-toggle')) return;
    if (isFrom(e.target, '#about-btn')) return;
    if (isFrom(e.target, '#sound-toggle')) return;
    onDragStart();
    releaseMarker();
    previousPos = { x: e.clientX, y: e.clientY };
    lastMoveTime = performance.now();
  });

  container.addEventListener("mousemove", (e) => {
    if (!isDragging) return;

    const now = performance.now();
    const deltaTime = now - lastMoveTime;
    lastMoveTime = now;

    const dx = e.clientX - previousPos.x;
    const dy = e.clientY - previousPos.y;
    const scale = (orbit.radius / CONFIG.marker.referenceRadius) ** 2;
    const s = CONFIG.orbit.dragSensitivity * scale;

    orbit.theta -= dx * s;
    orbit.phi -= dy * s;
    orbit.phi = Math.max(orbit.minPhi, Math.min(orbit.maxPhi, orbit.phi));

    velocity.theta = (-dx * s) / Math.max(deltaTime, 16);
    velocity.phi = (-dy * s) / Math.max(deltaTime, 16);

    updateCamera();
    previousPos = { x: e.clientX, y: e.clientY };
  });

  container.addEventListener("mouseup", onDragEnd);
  container.addEventListener("mouseleave", onDragEnd);

  // Touch
  function getTouchDistance(touches) {
    const dx = touches[0].clientX - touches[1].clientX;
    const dy = touches[0].clientY - touches[1].clientY;
    return Math.hypot(dx, dy);
  }

  container.addEventListener("touchstart", (e) => {
    if (minigame.isActive() || mapHooks.isMapActive()) return;
    if (isFrom(e.target, '#map-view')) return;
    if (isFrom(e.target, '#sticker-popout')) return;
    if (isFrom(e.target, '.controls')) return;
    if (isFrom(e.target, '#settings-panel')) return;
    if (isFrom(e.target, '#settings-cog')) return;
    if (isFrom(e.target, '#sidebar-toggle')) return;
    if (isFrom(e.target, '#about-btn')) return;
    if (isFrom(e.target, '#sound-toggle')) return;
    if (e.touches.length === 1) {
      touchMoved = false;
      onDragStart();
      previousPos = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      lastMoveTime = performance.now();
    } else if (e.touches.length === 2) {
      touchStartDistance = getTouchDistance(e.touches);
    }
  });

  container.addEventListener("touchmove", (e) => {
    if (mapHooks.isMapActive()) return;
    if (isFrom(e.target, '#map-view')) return;
    if (isFrom(e.target, '#sticker-popout')) return;
    if (isFrom(e.target, '.controls')) return;
    if (isFrom(e.target, '#settings-panel')) return;
    if (isFrom(e.target, '#settings-cog')) return;
    if (e.touches.length === 1 && isDragging) {
      const touch = e.touches[0];
      // Let a tap wobble: preventDefault here would stop its click event
      if (!touchMoved && Math.hypot(touch.clientX - previousPos.x, touch.clientY - previousPos.y) <= CONFIG.orbit.clickSlop) return;
      // Release only on a real drag: a pinch also starts with one finger, and
      // zooming must not drop the selected pin
      if (!touchMoved) releaseMarker();
      touchMoved = true;
      const now = performance.now();
      const deltaTime = now - lastMoveTime;
      lastMoveTime = now;

      const dx = touch.clientX - previousPos.x;
      const dy = touch.clientY - previousPos.y;

      const scale = (orbit.radius / CONFIG.marker.referenceRadius) ** 2;
      const s = CONFIG.orbit.dragSensitivity * scale;

      orbit.theta -= dx * s;
      orbit.phi -= dy * s;
      orbit.phi = Math.max(orbit.minPhi, Math.min(orbit.maxPhi, orbit.phi));

      // Keep inertia in the same units:
      velocity.theta = (-dx * s) / Math.max(deltaTime, 16);
      velocity.phi = (-dy * s) / Math.max(deltaTime, 16);

      updateCamera();
      previousPos = { x: touch.clientX, y: touch.clientY };
    } else if (e.touches.length === 2) {
      const newDist = getTouchDistance(e.touches);
      const delta = (touchStartDistance - newDist) * 0.005;
      // Pinching in while already at closest orbit charges the map dive
      if (delta < 0 && orbit.radius <= orbit.minRadius + 1e-6) {
        mapHooks.chargeDive(-delta * 2000);
      } else if (delta > 0) {
        mapHooks.resetDive();
      }
      orbit.radius = Math.max(
        orbit.minRadius,
        Math.min(orbit.maxRadius, orbit.radius + delta)
      );
      updateCamera();
      markerSetup.updateScales(orbit.radius);
      touchStartDistance = newDist;
    }
    e.preventDefault();
  });

  container.addEventListener("touchend", onDragEnd);

  // Wheel zoom
  container.addEventListener("wheel",(e) => {
    if (minigame.isActive() || mapHooks.isMapActive()) return;
    if (isFrom(e.target, '#map-view')) return;
    if (isFrom(e.target, '#sticker-popout')) return;
      if (isFrom(e.target, '.controls')) return;
      if (isFrom(e.target, '#settings-panel')) return;
      if (isFrom(e.target, '#settings-cog')) return;
      e.preventDefault();
      // Scrolling in while already at closest orbit charges the map dive
      if (e.deltaY < 0 && orbit.radius <= orbit.minRadius + 1e-6) {
        mapHooks.chargeDive(-e.deltaY);
      } else if (e.deltaY > 0) {
        mapHooks.resetDive();
      }
      orbit.radius = Math.max(
        orbit.minRadius,
        Math.min(orbit.maxRadius, orbit.radius + e.deltaY * 0.0015)
      );
      updateCamera();
      markerSetup.updateScales(orbit.radius);
    },
    { passive: false }
  );
}

document.addEventListener("DOMContentLoaded", init);
