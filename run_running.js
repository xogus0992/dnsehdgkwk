import { db, auth } from './firebase-service.js';
import { ref, push } from "https://www.gstatic.com/firebasejs/10.13.2/firebase-database.js";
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

// [추가] 3D 포켓몬 세상 & 포획 상태
let routeLatLngs = [];
let routeWorldPts = [];
let targetPokemon = null;
let encounterDone = false;
let isSimulating = false;
let simProgressM = 0;
let trainer = { x: 0, z: 0, facing: 0, walkCycle: 0, moving: false };
let camYaw = 0;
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
    setupViewTabs();
    setupWorldControls();
    resizeWorldCanvas();
    requestAnimationFrame(worldLoop);

    onAuthStateChanged(auth, (user) => {
        if (user) currentUser = user;
        else alert("로그인이 필요합니다. 로그인 페이지로 이동해주세요.");
    });
});

function latLngToWorld(lat, lng) {
    const origin = routeLatLngs.length > 0 ? { lat: routeLatLngs[0][0], lng: routeLatLngs[0][1] } : { lat: 37.5665, lng: 126.9780 };
    return {
        x: (lng - origin.lng) * (111320 * Math.cos((origin.lat * Math.PI) / 180)),
        z: (lat - origin.lat) * 110540
    };
}

function worldToLatLng(x, z) {
    const origin = routeLatLngs.length > 0 ? { lat: routeLatLngs[0][0], lng: routeLatLngs[0][1] } : { lat: 37.5665, lng: 126.9780 };
    return [
        origin.lat + z / 110540,
        origin.lng + x / (111320 * Math.cos((origin.lat * Math.PI) / 180))
    ];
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
            }
        }
        if (els.dist) els.dist.innerText = startTargetKm.toFixed(2);
    } else {
        startTargetKm = 0;
        targetDistance = 0;
        if (els.dist) els.dist.innerText = "0.00";
    }

    if (savedPoke) {
        targetPokemon = JSON.parse(savedPoke);
    } else if (routeLatLngs.length > 0) {
        const endLL = routeLatLngs[routeLatLngs.length - 1];
        targetPokemon = { id: 25, name: '피카츄', cp: 600, hp: 130, atk: 24, lat: endLL[0], lng: endLL[1] };
    }

    if (targetPokemon) {
        targetSpriteImg.crossOrigin = 'anonymous';
        targetSpriteImg.src = getPokeSprite(targetPokemon.id);
        const lbl = document.getElementById('targetPokeLabel');
        if (lbl) lbl.innerText = `🎯 목표: ${targetPokemon.name} (CP ${targetPokemon.cp})`;
    }
}

function setupViewTabs() {
    const worldPane = document.getElementById('worldPane');
    const mapPane = document.getElementById('mapPane');
    const setActive = (mode) => {
        ['btnViewSplit', 'btnViewWorld', 'btnViewMap'].forEach(id => {
            document.getElementById(id)?.classList.toggle('active', id === mode);
        });
        worldPane.classList.toggle('hidden', mode === 'btnViewMap');
        mapPane.classList.toggle('hidden', mode === 'btnViewWorld');
        resizeWorldCanvas();
        setTimeout(() => map?.invalidateSize(), 60);
    };
    document.getElementById('btnViewSplit')?.addEventListener('click', () => setActive('btnViewSplit'));
    document.getElementById('btnViewWorld')?.addEventListener('click', () => setActive('btnViewWorld'));
    document.getElementById('btnViewMap')?.addEventListener('click', () => setActive('btnViewMap'));
}

function setupGeolocation() {
    if (!navigator.geolocation) return;
    watchId = navigator.geolocation.watchPosition(
        (pos) => {
            updatePosition(pos);
            if (isRunning && !isPaused && !isSimulating) processRunningData(pos);
        },
        () => {
            if (els.gpsStatus) els.gpsStatus.innerText = "실내/시뮬레이션 가능";
        },
        { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 }
    );
}

function updatePosition(pos) {
    const latlng = [pos.coords.latitude, pos.coords.longitude];
    if (!isSimulating) userMarker.setLatLng(latlng);
    if (!isFirstGpsLock) {
        isFirstGpsLock = true;
        if (!coursePolyline) map.setView(latlng, 17);
    }
    if (isRunning && !isSimulating) map.panTo(latlng, { animate: true, duration: 0.5 });
    if (els.gpsStatus) {
        els.gpsStatus.innerText = "GPS 수신중";
        els.gpsStatus.style.background = "rgba(0,200,100,0.8)";
    }
}

function processRunningData(pos) {
    const currentLatLng = [pos.coords.latitude, pos.coords.longitude];
    const w = latLngToWorld(currentLatLng[0], currentLatLng[1]);
    trainer.x = w.x;
    trainer.z = w.z;
    trainer.moving = true;

    if (lastPos) {
        const dist = map.distance(lastPos, currentLatLng);
        if (dist > 0.8) {
            totalDistance += dist;
            currentSegment.push(currentLatLng);
            updatePolyline();
            lastPos = currentLatLng;
        }
    } else {
        lastPos = currentLatLng;
        currentSegment.push(currentLatLng);
    }
    checkTargetPokemonArrival();
    updateUI(pos.coords.speed);
}

function advanceTrainerByWorld(nx, nz, stepM) {
    const dx = nx - trainer.x;
    const dz = nz - trainer.z;
    if (Math.hypot(dx, dz) > 0.05) trainer.facing = Math.atan2(dx, dz);
    trainer.x = nx;
    trainer.z = nz;
    trainer.moving = true;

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

function checkTargetPokemonArrival() {
    if (!targetPokemon || encounterDone) return;
    const tw = latLngToWorld(targetPokemon.lat, targetPokemon.lng);
    if (Math.hypot(tw.x - trainer.x, tw.z - trainer.z) <= 24) {
        encounterDone = true;
        isSimulating = false;
        openEncounterModal(targetPokemon);
    }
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
    trainer.x = 0;
    trainer.z = 0;

    const startLL = routeLatLngs.length > 0 ? routeLatLngs[0] : [userMarker.getLatLng().lat, userMarker.getLatLng().lng];
    lastPos = startLL;
    currentSegment = [startLL];

    const newPoly = L.polyline(currentSegment, { color: '#ff4d4d', weight: 6, opacity: 0.9 }).addTo(map);
    userPathLines.push(newPoly);

    els.ready.classList.add('hidden');
    els.running.classList.remove('hidden');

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

// --- 포켓몬 포획 오버레이 ---
function openEncounterModal(wp) {
    bag.berryActive = false;
    document.getElementById('encName').innerText = wp.name;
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
        const chance = bag.berryActive ? 0.92 : 0.78;
        if (Math.random() <= chance) {
            const caught = { id: targetPokemon.id, name: targetPokemon.name, cp: targetPokemon.cp, hp: targetPokemon.hp || 130, atk: targetPokemon.atk || 24, caughtAt: Date.now() };
            const localList = JSON.parse(localStorage.getItem('pokerun_caught_pokemon') || '[]');
            localList.unshift(caught);
            localStorage.setItem('pokerun_caught_pokemon', JSON.stringify(localList));
            if (currentUser) {
                push(ref(db, `users/${currentUser.uid}/caughtPokemon`), caught);
            }
            alert(`🎊 ${caught.name} (CP ${caught.cp}) 포획 성공! 내 파티에 등록되었습니다.`);
            document.getElementById('encounterOverlay')?.classList.add('hidden');
        } else {
            document.getElementById('encMsg').innerText = "앗! 볼에서 빠져나왔다! 다시 던져보세요!";
        }
    }, 400);
});

// --- 3D 포켓몬 세상 렌더링 & 조이스틱 ---
const worldCanvas = document.getElementById('worldCanvas');
const ctx = worldCanvas.getContext('2d');
let joyVec = { x: 0, y: 0 };

function resizeWorldCanvas() {
    const pane = document.getElementById('worldPane');
    if (!pane || !worldCanvas) return;
    worldCanvas.width = pane.clientWidth || 400;
    worldCanvas.height = pane.clientHeight || 220;
}

function setupWorldControls() {
    const zone = document.getElementById('joystickZone');
    const knob = document.getElementById('joystickKnob');
    let ptr = null;
    zone?.addEventListener('pointerdown', (e) => { ptr = e.pointerId; zone.setPointerCapture(ptr); });
    zone?.addEventListener('pointermove', (e) => {
        if (e.pointerId !== ptr) return;
        const r = zone.getBoundingClientRect();
        let dx = e.clientX - (r.left + r.width / 2);
        let dy = e.clientY - (r.top + r.height / 2);
        const maxR = r.width * 0.34;
        const d = Math.hypot(dx, dy);
        if (d > maxR) { dx = (dx / d) * maxR; dy = (dy / d) * maxR; }
        knob.style.transform = `translate(${dx}px, ${dy}px)`;
        joyVec = { x: dx / maxR, y: -dy / maxR };
    });
    const endJoy = (e) => {
        if (e.pointerId !== ptr) return;
        ptr = null; joyVec = { x: 0, y: 0 }; knob.style.transform = 'translate(0,0)';
    };
    zone?.addEventListener('pointerup', endJoy);
    zone?.addEventListener('pointercancel', endJoy);
}

function project3D(wx, wy, wz, w, h) {
    const camDist = 85, camH = 72, pitch = 0.55;
    const camX = trainer.x - Math.sin(camYaw) * camDist;
    const camZ = trainer.z - Math.cos(camYaw) * camDist;
    const dx = wx - camX, dy = wy - camH, dz = wz - camZ;
    const rx = dx * Math.cos(-camYaw) - dz * Math.sin(-camYaw);
    const rz = dx * Math.sin(-camYaw) + dz * Math.cos(-camYaw);
    const camY = dy * Math.cos(pitch) + rz * Math.sin(pitch);
    const depth = -dy * Math.sin(pitch) + rz * Math.cos(pitch);
    if (depth <= 6) return null;
    const fov = Math.min(w, h) * 0.85;
    const scale = fov / depth;
    return { sx: w * 0.5 + rx * scale, sy: h * 0.44 - camY * scale, scale };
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
                advanceTrainerByWorld(nx, nz, Math.hypot(nx - trainer.x, nz - trainer.z));
                camYaw = trainer.facing;
                moved = true;
                break;
            }
            acc += len;
        }
        if (!moved) isSimulating = false;
    } else if (Math.hypot(joyVec.x, joyVec.y) > 0.1) {
        const vx = joyVec.x * Math.cos(camYaw) + joyVec.y * Math.sin(camYaw);
        const vz = -joyVec.x * Math.sin(camYaw) + joyVec.y * Math.cos(camYaw);
        trainer.walkCycle += dt;
        advanceTrainerByWorld(trainer.x + vx * 24 * dt, trainer.z + vz * 24 * dt, 24 * dt);
    } else {
        trainer.moving = false;
    }

    render3DWorld(now);
    requestAnimationFrame(worldLoop);
}

function render3DWorld(now) {
    const w = worldCanvas.width, h = worldCanvas.height;
    if (!w || !h) return;
    const horizon = h * 0.28;

    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(0, 0, w, horizon);
    ctx.fillStyle = '#4ade80';
    ctx.fillRect(0, horizon, w, h - horizon);

    // 노란 네비게이션 길 렌더링
    for (let i = 0; i < routeWorldPts.length - 1; i++) {
        const a = routeWorldPts[i], b = routeWorldPts[i + 1];
        const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz) || 1;
        const nx = (-dz / len) * 9, nz = (dx / len) * 9;
        const pts = [
            project3D(a.x + nx, 0, a.z + nz, w, h),
            project3D(b.x + nx, 0, b.z + nz, w, h),
            project3D(b.x - nx, 0, b.z - nz, w, h),
            project3D(a.x - nx, 0, a.z - nz, w, h)
        ];
        if (pts.every(Boolean)) {
            ctx.beginPath();
            ctx.moveTo(pts[0].sx, pts[0].sy);
            pts.slice(1).forEach(p => ctx.lineTo(p.sx, p.sy));
            ctx.closePath();
            ctx.fillStyle = '#facc15';
            ctx.fill();
        }
    }

    // 목표 포켓몬 3D 표시
    if (targetPokemon) {
        const tw = latLngToWorld(targetPokemon.lat, targetPokemon.lng);
        const p = project3D(tw.x, 12 + Math.sin(now * 0.005) * 3, tw.z, w, h);
        if (p && targetSpriteImg.complete && targetSpriteImg.naturalWidth > 0) {
            const sz = Math.max(34, Math.min(76, p.scale * 20));
            ctx.drawImage(targetSpriteImg, p.sx - sz / 2, p.sy - sz / 2, sz, sz);
        }
    }

    // 트레이너 아바타
    const tp = project3D(trainer.x, 0, trainer.z, w, h);
    if (tp) {
        const bob = trainer.moving ? Math.abs(Math.sin(trainer.walkCycle * 11)) * 4 : 0;
        ctx.fillStyle = '#3586ff';
        ctx.fillRect(tp.sx - 8, tp.sy - 26 - bob, 16, 16);
        ctx.fillStyle = '#fed7aa';
        ctx.beginPath(); ctx.arc(tp.sx, tp.sy - 32 - bob, 7, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#ef4444';
        ctx.beginPath(); ctx.arc(tp.sx, tp.sy - 34 - bob, 7.5, Math.PI, 0); ctx.fill();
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
