import { db, auth } from './firebase-service.js';
import { ref, push, set } from "https://www.gstatic.com/firebasejs/10.13.2/firebase-database.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.13.2/firebase-auth.js";

let map, userMarker;
let coursePolyline = null;
let userPathLines = [];
let currentSegment = [];

let watchId = null;
let timerId = null;
let isRunning = false;
let isPaused = false;
let isFirstGpsLock = false;
let currentUser = null;

let elapsedTime = 0;
let totalDistance = 0;
let targetDistance = 0;
let startTargetKm = 0;
let lastPos = null;

// 포켓몬 월드 & 실제 건물 & 도감 상태
let routeLatLngs = [];
let routeWorldPts = [];
let worldBuildings = [];
let targetPokemon = null;
let autoEncounterTriggered = false;
let isSimulating = false;
let simProgressM = 0;

// 오직 GPS 수신(또는 실내 자동 테스트) 이동에 의해서만 움직이는 트레이너 상태
let trainer = { x: 0, z: 0, facing: 0, walkCycle: 0, moving: false, lastMoveAt: 0 };
let camYaw = 0;
let pokeScreenHitBox = null;
let bag = { ball: 20, berry: 5, berryActive: false };

const getPokeSprite = (id) => `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/${id}.png`;
const targetSpriteImg = new Image();

const els = {
    dist: document.getElementById('displayDist'),
    time: document.getElementById('valTime'),
    pace: document.getElementById('valPace'),
    cal: document.getElementById('valCal'),
    speed: document.getElementById('valSpeed'),
    avgSpeed: document.getElementById('valAvgSpeed'),
    cadence: document.getElementById('valCadence'),
    gpsStatus: document.getElementById('gpsStatus'),
    ready: document.getElementById('controlReady'),
    running: document.getElementById('controlRunning'),
    paused: document.getElementById('controlPaused'),
    btnStart: document.getElementById('btnStart'),
    btnPause: document.getElementById('btnPause'),
    btnResume: document.getElementById('btnResume'),
    btnStopRun: document.getElementById('btnStopRun'),
    btnStopPaused: document.getElementById('btnStopPaused'),
    btnLoad: document.getElementById('btnLoad')
};

window.addEventListener('load', () => {
    initMap();
    setupGeolocation();
    setupSlideNavigation();
    setupCanvasPokemonClick();
    resizeWorldCanvas();
    requestAnimationFrame(worldLoop);

    onAuthStateChanged(auth, (user) => {
        if (user) currentUser = user;
        else alert("로그인이 필요합니다. 로그인 페이지로 이동해주세요.");
    });
});

function latLngToWorld(lat, lng) {
    const origin = routeLatLngs.length > 0
        ? { lat: routeLatLngs[0][0], lng: routeLatLngs[0][1] }
        : { lat: 37.5665, lng: 126.9780 };
    return {
        x: (lng - origin.lng) * (111320 * Math.cos((origin.lat * Math.PI) / 180)),
        z: (lat - origin.lat) * 110540
    };
}

function worldToLatLng(x, z) {
    const origin = routeLatLngs.length > 0
        ? { lat: routeLatLngs[0][0], lng: routeLatLngs[0][1] }
        : { lat: 37.5665, lng: 126.9780 };
    return [
        origin.lat + z / 110540,
        origin.lng + x / (111320 * Math.cos((origin.lat * Math.PI) / 180))
    ];
}

function goToSlidePage(pageIndex) {
    const track = document.getElementById('slideTrack');
    const btnMap = document.getElementById('btnSlideMap');
    const btnWorld = document.getElementById('btnSlideWorld');
    if (track) track.style.transform = pageIndex === 1 ? 'translateX(-50%)' : 'translateX(0%)';
    btnMap?.classList.toggle('active', pageIndex === 0);
    btnWorld?.classList.toggle('active', pageIndex === 1);
    if (pageIndex === 1) resizeWorldCanvas();
    else setTimeout(() => map?.invalidateSize(), 120);
}

function setupSlideNavigation() {
    document.getElementById('btnSlideMap')?.addEventListener('click', () => goToSlidePage(0));
    document.getElementById('btnSlideWorld')?.addEventListener('click', () => goToSlidePage(1));
    document.getElementById('btnQuickToWorld')?.addEventListener('click', () => goToSlidePage(1));
    document.getElementById('btnQuickToMap')?.addEventListener('click', () => goToSlidePage(0));
}

function initMap() {
    map = L.map('map', { zoomControl: false, attributionControl: false }).setView([37.5665, 126.9780], 17);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(map);

    const icon = L.divIcon({
        className: 'user-marker',
        html: '<div style="width:18px;height:18px;background:#3586ff;border:3px solid white;border-radius:50%;box-shadow:0 0 8px rgba(0,0,0,0.4);"></div>',
        iconSize: [20, 20], iconAnchor: [10, 10]
    });
    userMarker = L.marker([37.5665, 126.9780], { icon, zIndexOffset: 1000 }).addTo(map);

    setTimeout(() => {
        if (map) {
            map.invalidateSize();
            checkLocalStorage();
        }
    }, 250);
}

async function loadNearbyBuildings(centerLat, centerLng) {
    const statusEl = document.getElementById('worldBuildingStatus');
    try {
        const query = `[out:json][timeout:6];way["building"](around:450,${centerLat},${centerLng});out body;>;out skel qt;`;
        const res = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: query });
        if (res.ok) {
            const data = await res.json();
            const nodes = new Map();
            data.elements.forEach(el => { if (el.type === 'node') nodes.set(el.id, { lat: el.lat, lng: el.lon }); });
            const parsed = [];
            data.elements.forEach(el => {
                if (el.type === 'way' && Array.isArray(el.nodes) && el.nodes.length >= 4) {
                    const poly = el.nodes.map(nid => nodes.get(nid)).filter(Boolean).map(pt => latLngToWorld(pt.lat, pt.lng));
                    if (poly.length >= 3) {
                        const levels = parseInt(el.tags?.['building:levels']) || (2 + (el.id % 3));
                        parsed.push({ poly, height: Math.min(38, levels * 7) });
                    }
                }
            });
            if (parsed.length > 0) {
                worldBuildings = parsed.slice(0, 40);
                if (statusEl) statusEl.innerText = `🏢 주변 실제 건물 ${worldBuildings.length}채 동기화 · 도착 후 포켓몬 클릭!`;
                return;
            }
        }
    } catch (e) {}

    worldBuildings = [];
    for (let i = 0; i < 16; i++) {
        const refPt = routeWorldPts.length > 0
            ? routeWorldPts[Math.floor((i / 16) * routeWorldPts.length)]
            : { x: (i - 8) * 35, z: i * 40 };
        const sideSign = i % 2 === 0 ? 1 : -1;
        const offset = 32 + (i % 3) * 18;
        const cx = refPt.x + sideSign * offset;
        const cz = refPt.z + ((i % 3) - 1) * 20;
        const hw = 9 + (i % 3) * 3;
        worldBuildings.push({
            poly: [
                { x: cx - hw, z: cz - hw },
                { x: cx + hw, z: cz - hw },
                { x: cx + hw, z: cz + hw },
                { x: cx - hw, z: cz + hw }
            ],
            height: 15 + (i % 3) * 6
        });
    }
    if (statusEl) statusEl.innerText = '🌿 무한 평야맵 · 도착 후 포켓몬을 클릭해서 포획하세요!';
}

function checkLocalStorage() {
    const savedRoute = localStorage.getItem('currentRunRoute');
    const savedDist = localStorage.getItem('currentRunDist');
    const savedPoke = localStorage.getItem('currentRunTargetPokemon');

    if (savedRoute && savedDist) {
        startTargetKm = parseFloat(savedDist);
        targetDistance = startTargetKm * 1000;
        routeLatLngs = JSON.parse(savedRoute);
        routeWorldPts = routeLatLngs.map(([la, ln]) => latLngToWorld(la, ln));

        if (routeLatLngs.length > 0) {
            if (coursePolyline) map.removeLayer(coursePolyline);
            coursePolyline = L.polyline(routeLatLngs, {
                color: '#3586ff', weight: 7, dashArray: '8, 8', opacity: 0.9
            }).addTo(map);
            map.fitBounds(coursePolyline.getBounds(), { padding: [30, 30] });
            userMarker.setLatLng(routeLatLngs[0]);
            if (routeWorldPts.length >= 2) {
                camYaw = Math.atan2(routeWorldPts[1].x, routeWorldPts[1].z);
                trainer.facing = camYaw;
            }
            loadNearbyBuildings(routeLatLngs[0][0], routeLatLngs[0][1]);
        }
        if (els.dist) els.dist.innerText = startTargetKm.toFixed(2);
    } else {
        startTargetKm = 0;
        targetDistance = 0;
        if (els.dist) els.dist.innerText = "0.00";
        loadNearbyBuildings(37.5665, 126.9780);
    }

    if (savedPoke) {
        targetPokemon = JSON.parse(savedPoke);
    } else if (routeLatLngs.length > 0) {
        const endLL = routeLatLngs[routeLatLngs.length - 1];
        targetPokemon = { id: 25, name: '피카츄', tier: 'NORMAL', cp: 600, hp: 130, atk: 24, lat: endLL[0], lng: endLL[1] };
    }

    if (targetPokemon) {
        targetSpriteImg.crossOrigin = 'anonymous';
        targetSpriteImg.src = getPokeSprite(targetPokemon.id);
        const lbl = document.getElementById('targetPokeLabel');
        if (lbl) lbl.innerText = `🎯 목표: ${targetPokemon.name} (CP ${targetPokemon.cp})`;
    }
}

function setupGeolocation() {
    if (!navigator.geolocation) return;
    watchId = navigator.geolocation.watchPosition(
        (pos) => {
            updatePosition(pos);
            if (isRunning && !isPaused && !isSimulating) {
                processRunningData(pos);
            }
        },
        () => {
            if (els.gpsStatus) els.gpsStatus.innerText = "GPS 신호 대기중 (실내 👟자동 가능)";
        },
        { enableHighAccuracy: true, maximumAge: 500, timeout: 15000 }
    );
}

function updatePosition(pos) {
    const latlng = [pos.coords.latitude, pos.coords.longitude];
    if (!isSimulating) userMarker.setLatLng(latlng);
    if (!isFirstGpsLock) {
        isFirstGpsLock = true;
        if (!coursePolyline) map.setView(latlng, 17);
    }
    if (isRunning && !isSimulating) map.panTo(latlng, { animate: true, duration: 0.4 });
    if (els.gpsStatus) {
        els.gpsStatus.innerText = "GPS 실시간 동기화 중";
        els.gpsStatus.style.background = "rgba(0,200,100,0.8)";
    }
}

function processRunningData(pos) {
    const currentLatLng = [pos.coords.latitude, pos.coords.longitude];
    const w = latLngToWorld(currentLatLng[0], currentLatLng[1]);

    if (lastPos) {
        const dist = map.distance(lastPos, currentLatLng);
        if (dist > 0.8) {
            const dx = w.x - trainer.x;
            const dz = w.z - trainer.z;
            if (Math.hypot(dx, dz) > 0.1) {
                trainer.facing = Math.atan2(dx, dz);
                camYaw = trainer.facing;
            }
            trainer.x = w.x;
            trainer.z = w.z;
            trainer.moving = true;
            trainer.lastMoveAt = performance.now();

            totalDistance += dist;
            currentSegment.push(currentLatLng);
            updatePolyline();
            lastPos = currentLatLng;
        } else {
            trainer.moving = false;
        }
    } else {
        lastPos = currentLatLng;
        trainer.x = w.x;
        trainer.z = w.z;
        currentSegment.push(currentLatLng);
    }

    checkTargetPokemonArrival();
    updateUI(pos.coords.speed);
}

function advanceTrainerBySimulation(nx, nz, stepM) {
    const dx = nx - trainer.x;
    const dz = nz - trainer.z;
    if (Math.hypot(dx, dz) > 0.05) {
        trainer.facing = Math.atan2(dx, dz);
        camYaw = trainer.facing;
    }
    trainer.x = nx;
    trainer.z = nz;
    trainer.moving = true;
    trainer.lastMoveAt = performance.now();

    if (isRunning && !isPaused) {
        totalDistance += stepM;
        const ll = worldToLatLng(nx, nz);
        currentSegment.push(ll);
        updatePolyline();
        userMarker.setLatLng(ll);
        map.panTo(ll, { animate: false });
        updateUI(3.2);
    }
    checkTargetPokemonArrival();
}

function getDistanceToTargetPokemon() {
    if (!targetPokemon) return Infinity;
    const tw = latLngToWorld(targetPokemon.lat, targetPokemon.lng);
    return Math.hypot(tw.x - trainer.x, tw.z - trainer.z);
}

function checkTargetPokemonArrival() {
    if (!targetPokemon || autoEncounterTriggered) return;
    if (getDistanceToTargetPokemon() <= 35) {
        autoEncounterTriggered = true;
        isSimulating = false;
        trainer.moving = false;
        openEncounterModal(targetPokemon);
    }
}

function setupCanvasPokemonClick() {
    const canvas = document.getElementById('worldCanvas');
    canvas?.addEventListener('pointerdown', (e) => {
        if (!targetPokemon || !pokeScreenHitBox) return;
        const rect = canvas.getBoundingClientRect();
        const scaleX = canvas.width / rect.width;
        const scaleY = canvas.height / rect.height;
        const cx = (e.clientX - rect.left) * scaleX;
        const cy = (e.clientY - rect.top) * scaleY;

        const { x, y, w, h } = pokeScreenHitBox;
        if (cx >= x - 14 && cx <= x + w + 14 && cy >= y - 14 && cy <= y + h + 14) {
            const distM = getDistanceToTargetPokemon();
            if (distM <= 65) {
                isSimulating = false;
                trainer.moving = false;
                openEncounterModal(targetPokemon);
            } else {
                alert(`포켓몬까지 약 ${Math.round(distM)}m 남았습니다! 조금 더 가까이 이동해 주세요.`);
            }
        }
    });
}

function updatePolyline() {
    if (userPathLines.length > 0 && currentSegment.length > 0) {
        userPathLines[userPathLines.length - 1].setLatLngs(currentSegment);
    }
}

function updateUI(currentSpeedMs) {
    if (targetDistance > 0) {
        const remainM = Math.max(0, targetDistance - totalDistance);
        if (els.dist) els.dist.innerText = (remainM / 1000).toFixed(2);
    } else if (els.dist) {
        els.dist.innerText = (totalDistance / 1000).toFixed(2);
    }

    const totalSeconds = Math.floor(elapsedTime / 1000);
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    if (els.time) els.time.innerText = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;

    const speedKmh = (currentSpeedMs || 0) * 3.6;
    if (els.speed) els.speed.innerText = speedKmh.toFixed(1);

    const hours = totalSeconds / 3600;
    const avgSpeed = hours > 0 ? (totalDistance / 1000) / hours : 0;
    if (els.avgSpeed) els.avgSpeed.innerText = isNaN(avgSpeed) ? "0.0" : avgSpeed.toFixed(1);

    if (els.pace) {
        if (totalDistance > 5) {
            const paceMin = (elapsedTime / 1000 / 60) / (totalDistance / 1000);
            if (paceMin > 30 || isNaN(paceMin)) els.pace.innerText = "-'--\"";
            else els.pace.innerText = `${Math.floor(paceMin)}'${String(Math.floor((paceMin % 1) * 60)).padStart(2, '0')}"`;
        } else els.pace.innerText = "-'--\"";
    }

    if (els.cal) els.cal.innerText = Math.floor((totalDistance / 1000) * 60);
    let estCadence = speedKmh > 2 ? Math.min(200, 120 + speedKmh * 6) : 0;
    if (els.cadence) els.cadence.innerText = speedKmh < 1 ? 0 : Math.floor(estCadence);
}

function startRunSession(simMode = false) {
    isRunning = true;
    isPaused = false;
    isSimulating = simMode;
    simProgressM = 0;
    autoEncounterTriggered = false;
    trainer.x = 0;
    trainer.z = 0;

    const startLL = routeLatLngs.length > 0 ? routeLatLngs[0] : [userMarker.getLatLng().lat, userMarker.getLatLng().lng];
    lastPos = startLL;
    currentSegment = [startLL];

    const newPoly = L.polyline(currentSegment, { color: '#ff4d4d', weight: 6, opacity: 0.9 }).addTo(map);
    userPathLines.push(newPoly);

    els.ready.classList.add('hidden');
    els.running.classList.remove('hidden');

    if (simMode) goToSlidePage(1);

    clearInterval(timerId);
    timerId = setInterval(() => {
        if (!isPaused) {
            elapsedTime += 1000;
            updateUI(isSimulating ? 3.2 : 0);
        }
    }, 1000);
}

els.btnStart?.addEventListener('click', () => startRunSession(false));
document.getElementById('btnSimStart')?.addEventListener('click', () => startRunSession(true));
document.getElementById('btnToggleSim')?.addEventListener('click', () => { isSimulating = !isSimulating; });

els.btnPause?.addEventListener('click', () => {
    isPaused = true;
    trainer.moving = false;
    els.running.classList.add('hidden');
    els.paused.classList.remove('hidden');
});

els.btnResume?.addEventListener('click', () => {
    isPaused = false;
    els.paused.classList.add('hidden');
    els.running.classList.remove('hidden');
    const ll = worldToLatLng(trainer.x, trainer.z);
    lastPos = ll;
    currentSegment = [ll];
    userPathLines.push(L.polyline(currentSegment, { color: '#ff4d4d', weight: 6, opacity: 0.9 }).addTo(map));
});

function stopRun() {
    if (!currentUser) return alert("로그인 정보가 없습니다. 저장할 수 없습니다.");
    if (!confirm("러닝을 종료하고 기록을 저장하시겠습니까?")) return;

    isRunning = false;
    isPaused = false;
    isSimulating = false;
    clearInterval(timerId);
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);

    const finalDist = (totalDistance / 1000).toFixed(2);
    const pathData = userPathLines.map(line => line.getLatLngs().map(ll => [ll.lat, ll.lng]));
    const targetRouteRaw = localStorage.getItem('currentRunRoute');

    const record = {
        id: Date.now(),
        date: new Date().toLocaleString('ko-KR'),
        timestamp: Date.now(),
        dist: finalDist,
        time: els.time ? els.time.innerText : "00:00",
        pace: els.pace ? els.pace.innerText : "-'--\"",
        cal: els.cal ? els.cal.innerText : "0",
        path: pathData,
        targetPath: targetRouteRaw ? JSON.parse(targetRouteRaw) : null
    };

    push(ref(db, `users/${currentUser.uid}/history`), record)
        .then(() => {
            alert(`러닝 기록이 저장되었습니다! (${finalDist} km)`);
            window.location.href = 'run_record.html';
        })
        .catch((err) => alert("기록 저장 중 오류 발생: " + err.message));
}

els.btnStopRun?.addEventListener('click', stopRun);
els.btnStopPaused?.addEventListener('click', stopRun);

function registerPokemonToPokedex(caughtPoke) {
    const pokedex = JSON.parse(localStorage.getItem('pokerun_pokedex') || '{}');
    const prev = pokedex[caughtPoke.id];
    pokedex[caughtPoke.id] = {
        id: caughtPoke.id,
        name: caughtPoke.name,
        tier: caughtPoke.tier || 'NORMAL',
        bestCp: Math.max(prev?.bestCp || 0, caughtPoke.cp),
        count: (prev?.count || 0) + 1,
        lastCaughtAt: Date.now()
    };
    localStorage.setItem('pokerun_pokedex', JSON.stringify(pokedex));

    if (currentUser) {
        set(ref(db, `users/${currentUser.uid}/pokedex/${caughtPoke.id}`), pokedex[caughtPoke.id]);
        push(ref(db, `users/${currentUser.uid}/caughtPokemon`), caughtPoke);
    }
}

function openEncounterModal(wp) {
    bag.berryActive = false;
    document.getElementById('encName').innerText = `${wp.name} (${wp.tier || 'NORMAL'})`;
    document.getElementById('encCp').innerText = wp.cp;
    document.getElementById('encImg').src = getPokeSprite(wp.id);
    document.getElementById('berryCount').innerText = bag.berry;
    document.getElementById('ballCount').innerText = bag.ball;
    document.getElementById('encounterOverlay')?.classList.remove('hidden');
}

document.getElementById('btnCloseEncounter')?.addEventListener('click', () => {
    document.getElementById('encounterOverlay')?.classList.add('hidden');
});

document.getElementById('btnUseBerry')?.addEventListener('click', () => {
    if (bag.berry <= 0 || bag.berryActive) return;
    bag.berry -= 1;
    bag.berryActive = true;
    document.getElementById('berryCount').innerText = bag.berry;
    document.getElementById('encMsg').innerText = "🍓 라즈열매 효과! 포획률이 올랐습니다!";
});

document.getElementById('btnThrowBall')?.addEventListener('click', () => {
    if (!targetPokemon || bag.ball <= 0) return;
    bag.ball -= 1;
    document.getElementById('ballCount').innerText = bag.ball;
    const img = document.getElementById('encImg');
    img.style.transform = 'scale(0.35) rotate(360deg)';

    setTimeout(() => {
        img.style.transform = 'scale(1) rotate(0deg)';
        const baseChance = 0.80 + (targetPokemon.catchBonus || 0);
        const chance = bag.berryActive ? Math.min(0.96, baseChance + 0.16) : baseChance;
        if (Math.random() <= chance) {
            const caught = {
                id: targetPokemon.id,
                name: targetPokemon.name,
                tier: targetPokemon.tier || 'NORMAL',
                cp: targetPokemon.cp,
                hp: targetPokemon.hp || 130,
                atk: targetPokemon.atk || 24,
                caughtAt: Date.now()
            };
            registerPokemonToPokedex(caught);
            alert(`🎊 ${caught.name} (CP ${caught.cp}) 포획 성공!\n📖 포켓몬 도감에 등록되었습니다!`);
            document.getElementById('encounterOverlay')?.classList.add('hidden');
        } else {
            document.getElementById('encMsg').innerText = "앗! 볼에서 빠져나왔다! 다시 던져보세요!";
        }
    }, 400);
});

const worldCanvas = document.getElementById('worldCanvas');
const ctx = worldCanvas.getContext('2d');

function resizeWorldCanvas() {
    const pane = document.getElementById('worldPane');
    if (!pane || !worldCanvas) return;
    worldCanvas.width = pane.clientWidth || 400;
    worldCanvas.height = pane.clientHeight || 280;
}

function toCameraLocal(wx, wy, wz) {
    const camDist = 68;
    const camH = 54;
    const camX = trainer.x - Math.sin(camYaw) * camDist;
    const camZ = trainer.z - Math.cos(camYaw) * camDist;
    const dx = wx - camX;
    const dz = wz - camZ;
    const rx = dx * Math.cos(-camYaw) - dz * Math.sin(-camYaw);
    const rz = dx * Math.sin(-camYaw) + dz * Math.cos(-camYaw);
    return { rx, dy: wy - camH, rz };
}

function projectFromCameraLocal(c, w, h) {
    const pitch = 0.46;
    const camY = c.dy * Math.cos(pitch) + c.rz * Math.sin(pitch);
    const depth = -c.dy * Math.sin(pitch) + c.rz * Math.cos(pitch);
    if (depth <= 4) return null;
    const fov = Math.min(w, h) * 0.92;
    const scale = fov / depth;
    return {
        sx: w * 0.5 + c.rx * scale,
        sy: h * 0.34 - camY * scale,
        scale,
        depth
    };
}

function project3D(wx, wy, wz, w, h) {
    return projectFromCameraLocal(toCameraLocal(wx, wy, wz), w, h);
}

function clipSegmentNear(p1, p2, nearZ = 8) {
    const c1 = toCameraLocal(p1.x, 0, p1.z);
    const c2 = toCameraLocal(p2.x, 0, p2.z);
    if (c1.rz < nearZ && c2.rz < nearZ) return null;
    if (c1.rz < nearZ) {
        const t = (nearZ - c1.rz) / (c2.rz - c1.rz);
        c1.rx = c1.rx + (c2.rx - c1.rx) * t;
        c1.rz = nearZ;
    } else if (c2.rz < nearZ) {
        const t = (nearZ - c2.rz) / (c1.rz - c2.rz);
        c2.rx = c2.rx + (c1.rx - c2.rx) * t;
        c2.rz = nearZ;
    }
    return [c1, c2];
}

let lastT = performance.now();
function worldLoop(now) {
    const dt = Math.min(0.05, (now - lastT) / 1000);
    lastT = now;

    if (isRunning && !isPaused && isSimulating && routeWorldPts.length >= 2) {
        const speedMs = Math.max(16, targetDistance / 20);
        simProgressM += speedMs * dt;
        trainer.walkCycle += dt;
        let acc = 0, moved = false;
        for (let i = 0; i < routeWorldPts.length - 1; i++) {
            const a = routeWorldPts[i], b = routeWorldPts[i + 1];
            const len = Math.hypot(b.x - a.x, b.z - a.z) || 0.01;
            if (acc + len >= simProgressM) {
                const f = (simProgressM - acc) / len;
                const nx = a.x + (b.x - a.x) * f, nz = a.z + (b.z - a.z) * f;
                advanceTrainerBySimulation(nx, nz, Math.hypot(nx - trainer.x, nz - trainer.z));
                moved = true;
                break;
            }
            acc += len;
        }
        if (!moved) {
            isSimulating = false;
            trainer.moving = false;
        }
    } else if (trainer.moving) {
        if (now - trainer.lastMoveAt > 900) {
            trainer.moving = false;
        } else {
            trainer.walkCycle += dt;
        }
    }

    render3DWorld(now);
    requestAnimationFrame(worldLoop);
}

function draw3DTrainer(sx, sy, walkPhase, isMoving) {
    const swing = isMoving ? Math.sin(walkPhase * 11) : 0;
    const bounce = isMoving ? Math.abs(Math.sin(walkPhase * 11)) * 3.5 : 0;

    ctx.save();
    ctx.translate(sx, sy);

    ctx.fillStyle = 'rgba(15, 23, 42, 0.28)';
    ctx.beginPath();
    ctx.ellipse(0, 2, 16, 6, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.translate(0, -bounce);

    const leftLegY = swing * 4;
    const rightLegY = -swing * 4;

    ctx.fillStyle = '#334155';
    ctx.beginPath();
    ctx.roundRect(-8, -22 + leftLegY, 6.5, 17, 3);
    ctx.fill();
    ctx.fillStyle = '#dc2626';
    ctx.beginPath();
    ctx.roundRect(-9.5, -7 + leftLegY, 8.5, 6, 2.5);
    ctx.fill();
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(-9.5, -2.5 + leftLegY, 8.5, 2);

    ctx.fillStyle = '#1e293b';
    ctx.beginPath();
    ctx.roundRect(1.5, -22 + rightLegY, 6.5, 17, 3);
    ctx.fill();
    ctx.fillStyle = '#ef4444';
    ctx.beginPath();
    ctx.roundRect(1, -7 + rightLegY, 8.5, 6, 2.5);
    ctx.fill();
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(1, -2.5 + rightLegY, 8.5, 2);

    ctx.fillStyle = '#1d4ed8';
    ctx.beginPath();
    ctx.roundRect(-10.5, -42, 21, 22, 5);
    ctx.fill();

    ctx.fillStyle = '#0f172a';
    ctx.fillRect(-2, -41, 4, 20);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(-8, -40, 2.2, 18);
    ctx.fillRect(5.8, -40, 2.2, 18);
    ctx.fillRect(-10.5, -22.5, 21, 2.5);

    const leftArmY = -swing * 4.5;
    const rightArmY = swing * 4.5;

    ctx.fillStyle = '#2563eb';
    ctx.beginPath(); ctx.roundRect(-14.5, -41 + leftArmY, 5, 8, 2); ctx.fill();
    ctx.fillStyle = '#fed7aa';
    ctx.beginPath(); ctx.roundRect(-14, -33 + leftArmY, 4.5, 7, 2); ctx.fill();
    ctx.fillStyle = '#1e293b';
    ctx.beginPath(); ctx.arc(-11.8, -25.5 + leftArmY, 3, 0, Math.PI * 2); ctx.fill();

    ctx.fillStyle = '#2563eb';
    ctx.beginPath(); ctx.roundRect(9.5, -41 + rightArmY, 5, 8, 2); ctx.fill();
    ctx.fillStyle = '#fed7aa';
    ctx.beginPath(); ctx.roundRect(9.5, -33 + rightArmY, 4.5, 7, 2); ctx.fill();
    ctx.fillStyle = '#1e293b';
    ctx.beginPath(); ctx.arc(11.8, -25.5 + rightArmY, 3, 0, Math.PI * 2); ctx.fill();

    ctx.fillStyle = '#fed7aa';
    ctx.beginPath();
    ctx.arc(0, -49, 8.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(0, -50, 9.2, Math.PI * 0.85, Math.PI * 2.15);
    ctx.fill();

    ctx.fillStyle = '#ef4444';
    ctx.beginPath();
    ctx.arc(0, -51.5, 9.2, Math.PI, 0);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(0, -51.5, 6.2, Math.PI * 1.15, Math.PI * 1.85);
    ctx.fill();
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(0, -52.5, 3, Math.PI, 0);
    ctx.stroke();

    ctx.fillStyle = '#dc2626';
    ctx.beginPath();
    ctx.ellipse(0, -51.5, 10.5, 2.6, 0, 0, Math.PI);
    ctx.fill();

    ctx.restore();
}

function render3DWorld(now) {
    const w = worldCanvas.width;
    const h = worldCanvas.height;
    if (!w || !h) return;

    const horizonY = Math.round(h * 0.34);

    const skyGrad = ctx.createLinearGradient(0, 0, 0, horizonY);
    skyGrad.addColorStop(0, '#0284c7');
    skyGrad.addColorStop(1, '#7dd3fc');
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, w, horizonY);

    const groundGrad = ctx.createLinearGradient(0, horizonY, 0, h);
    groundGrad.addColorStop(0, '#4ade80');
    groundGrad.addColorStop(1, '#16a34a');
    ctx.fillStyle = groundGrad;
    ctx.fillRect(0, horizonY, w, h - horizonY);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, horizonY, w, h - horizonY);
    ctx.clip();

    const step = 45;
    const gx0 = Math.floor((trainer.x - 320) / step) * step;
    const gz0 = Math.floor((trainer.z - 320) / step) * step;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.lineWidth = 1;
    for (let gx = gx0; gx <= trainer.x + 320; gx += step) {
        const seg = clipSegmentNear({ x: gx, z: trainer.z - 320 }, { x: gx, z: trainer.z + 320 }, 6);
        if (seg) {
            const p1 = projectFromCameraLocal(seg[0], w, h);
            const p2 = projectFromCameraLocal(seg[1], w, h);
            if (p1 && p2) { ctx.beginPath(); ctx.moveTo(p1.sx, p1.sy); ctx.lineTo(p2.sx, p2.sy); ctx.stroke(); }
        }
    }
    for (let gz = gz0; gz <= trainer.z + 320; gz += step) {
        const seg = clipSegmentNear({ x: trainer.x - 320, z: gz }, { x: trainer.x + 320, z: gz }, 6);
        if (seg) {
            const p1 = projectFromCameraLocal(seg[0], w, h);
            const p2 = projectFromCameraLocal(seg[1], w, h);
            if (p1 && p2) { ctx.beginPath(); ctx.moveTo(p1.sx, p1.sy); ctx.lineTo(p2.sx, p2.sy); ctx.stroke(); }
        }
    }

    for (let i = 0; i < routeWorldPts.length - 1; i++) {
        const a = routeWorldPts[i];
        const b = routeWorldPts[i + 1];
        const seg = clipSegmentNear(a, b, 6);
        if (!seg) continue;

        const [c1, c2] = seg;
        const dx = c2.rx - c1.rx;
        const dz = c2.rz - c1.rz;
        const len = Math.hypot(dx, dz) || 1;
        const nx = (-dz / len) * 8.5;
        const nz = (dx / len) * 8.5;

        const q1 = projectFromCameraLocal({ rx: c1.rx + nx, dy: c1.dy, rz: c1.rz + nz }, w, h);
        const q2 = projectFromCameraLocal({ rx: c2.rx + nx, dy: c2.dy, rz: c2.rz + nz }, w, h);
        const q3 = projectFromCameraLocal({ rx: c2.rx - nx, dy: c2.dy, rz: c2.rz - nz }, w, h);
        const q4 = projectFromCameraLocal({ rx: c1.rx - nx, dy: c1.dy, rz: c1.rz - nz }, w, h);

        if (q1 && q2 && q3 && q4) {
            ctx.beginPath();
            ctx.moveTo(q1.sx, q1.sy);
            ctx.lineTo(q2.sx, q2.sy);
            ctx.lineTo(q3.sx, q3.sy);
            ctx.lineTo(q4.sx, q4.sy);
            ctx.closePath();
            ctx.fillStyle = '#facc15';
            ctx.fill();
            ctx.strokeStyle = '#eab308';
            ctx.lineWidth = 1.5;
            ctx.stroke();
        }
    }

    worldBuildings.forEach(bld => {
        const basePts = bld.poly.map(p => project3D(p.x, 0, p.z, w, h));
        const topPts = bld.poly.map(p => project3D(p.x, bld.height, p.z, w, h));
        if (!basePts.every(Boolean) || !topPts.every(Boolean)) return;

        ctx.fillStyle = 'rgba(148, 163, 184, 0.78)';
        ctx.strokeStyle = 'rgba(71, 85, 105, 0.7)';
        ctx.lineWidth = 1;
        for (let i = 0; i < basePts.length; i++) {
            const j = (i + 1) % basePts.length;
            ctx.beginPath();
            ctx.moveTo(basePts[i].sx, basePts[i].sy);
            ctx.lineTo(basePts[j].sx, basePts[j].sy);
            ctx.lineTo(topPts[j].sx, topPts[j].sy);
            ctx.lineTo(topPts[i].sx, topPts[i].sy);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
        }

        ctx.fillStyle = 'rgba(241, 245, 249, 0.92)';
        ctx.beginPath();
        ctx.moveTo(topPts[0].sx, topPts[0].sy);
        topPts.slice(1).forEach(p => ctx.lineTo(p.sx, p.sy));
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
    });

    ctx.restore();

    pokeScreenHitBox = null;
    if (targetPokemon) {
        const tw = latLngToWorld(targetPokemon.lat, targetPokemon.lng);
        const groundP = project3D(tw.x, 0, tw.z, w, h);
        const p = project3D(tw.x, 12 + Math.sin(now * 0.005) * 2.5, tw.z, w, h);
        if (p && targetSpriteImg.complete && targetSpriteImg.naturalWidth > 0) {
            const sz = Math.max(46, Math.min(92, p.scale * 22));
            const drawX = p.sx - sz / 2;
            const drawY = p.sy - sz / 2;

            if (groundP) {
                ctx.strokeStyle = '#facc15';
                ctx.lineWidth = 2.5;
                ctx.beginPath();
                ctx.ellipse(groundP.sx, groundP.sy, sz * 0.38, sz * 0.14, 0, 0, Math.PI * 2);
                ctx.stroke();
            }

            ctx.drawImage(targetSpriteImg, drawX, drawY, sz, sz);
            pokeScreenHitBox = { x: drawX, y: drawY, w: sz, h: sz };

            if (getDistanceToTargetPokemon() <= 65) {
                ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
                ctx.beginPath();
                ctx.roundRect(p.sx - 44, drawY - 22, 88, 18, 9);
                ctx.fill();
                ctx.fillStyle = '#fde047';
                ctx.font = 'bold 10px "Noto Sans KR", sans-serif';
                ctx.textAlign = 'center';
                ctx.fillText('👆 터치해서 포획!', p.sx, drawY - 10);
            }
        }
    }

    const tp = project3D(trainer.x, 0, trainer.z, w, h);
    if (tp) {
        draw3DTrainer(tp.sx, tp.sy, trainer.walkCycle, trainer.moving);
    }
}

const loadModal = document.getElementById('loadModal');
els.btnLoad?.addEventListener('click', () => {
    const list = JSON.parse(localStorage.getItem('myCourses') || "[]");
    const listEl = document.getElementById('savedList');
    if (!listEl) return;
    listEl.innerHTML = list.length === 0 ? '<li style="padding:20px;text-align:center;color:#999;">저장된 코스가 없습니다.</li>' : '';
    list.forEach(c => {
        const li = document.createElement('li'); li.className = 'saved-item';
        li.innerHTML = `<div><div style="font-weight:bold;">${c.name}</div><div style="font-size:13px;color:#888;">${c.dist}</div></div>`;
        li.onclick = () => {
            localStorage.setItem('currentRunRoute', JSON.stringify(c.path));
            localStorage.setItem('currentRunDist', c.dist.replace(' km', ''));
            checkLocalStorage();
            loadModal?.classList.add('hidden');
        };
        listEl.appendChild(li);
    });
    loadModal?.classList.remove('hidden');
});
document.getElementById('closeLoadBtn')?.addEventListener('click', () => loadModal?.classList.add('hidden'));
