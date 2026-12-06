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

// 포켓몬 월드 & 도로·네비 통합 상태
let routeLatLngs = [];
let routeWorldPts = [];
let realRoads = [];
let realBuildings = [];
let targetPokemon = null;
let autoEncounterTriggered = false;
let isSimulating = false;
let simProgressM = 0;

// 카카오 로드뷰 객체
let kakaoRoadview = null;
let kakaoRvClient = null;
let lastRvLatLng = null;

// 트레이너 및 자유 시점 카메라 상태
let trainer = { x: 0, z: 0, facing: 0, walkCycle: 0, moving: false, lastMoveAt: 0 };
let camYaw = 0;
let targetCamYaw = 0;
let autoAlignCam = true;
let isUserDragging = false;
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
    initKakaoRoadview();
    setupGeolocation();
    setupSlideNavigation();
    setupCanvasControls();
    resizeWorldCanvas();
    requestAnimationFrame(worldLoop);

    onAuthStateChanged(auth, (user) => {
        if (user) currentUser = user;
        else alert("로그인이 필요합니다. 로그인 페이지로 이동해주세요.");
    });
});

function initKakaoRoadview() {
    const rvContainer = document.getElementById('kakaoRoadview');
    const statusEl = document.getElementById('worldBuildingStatus');
    if (window.kakao && window.kakao.maps && rvContainer) {
        try {
            kakaoRoadview = new kakao.maps.Roadview(rvContainer);
            kakaoRvClient = new kakao.maps.RoadviewClient();
            if (statusEl) statusEl.innerText = '🏙️ 카카오 로드뷰 + 3D 네비 도로 연동 완료 (드래그로 시점 회전)';
        } catch (e) {
            if (statusEl) statusEl.innerText = '🎮 3D 네비 도로 월드 (마우스 드래그로 360° 주변 회전)';
        }
    } else if (statusEl) {
        statusEl.innerText = '🎮 3D 네비 도로 월드 (마우스 드래그로 360° 주변 회전)';
    }
}

function updateKakaoRoadviewPosition(lat, lng) {
    if (!kakaoRoadview || !kakaoRvClient || !window.kakao?.maps) return;
    if (lastRvLatLng && Math.hypot(lat - lastRvLatLng[0], lng - lastRvLatLng[1]) < 0.00018) return;
    lastRvLatLng = [lat, lng];

    const pos = new kakao.maps.LatLng(lat, lng);
    kakaoRvClient.getNearestPanoId(pos, 60, (panoId) => {
        const rvEl = document.getElementById('kakaoRoadview');
        if (panoId) {
            kakaoRoadview.setPanoId(panoId, pos);
            if (rvEl) rvEl.style.opacity = '0.35';
        } else {
            if (rvEl) rvEl.style.opacity = '0';
        }
    });
}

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
    if (pageIndex === 1) {
        resizeWorldCanvas();
        setTimeout(resizeWorldCanvas, 60);
    } else {
        setTimeout(() => map?.invalidateSize(), 120);
    }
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

async function loadRealCityFeatures(centerLat, centerLng) {
    try {
        const query = `[out:json][timeout:6];(way["highway"~"primary|secondary|tertiary|residential|footway|pedestrian"](around:500,${centerLat},${centerLng});way["building"](around:450,${centerLat},${centerLng}););out body;>;out skel qt;`;
        const res = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: query });
        if (res.ok) {
            const data = await res.json();
            const nodes = new Map();
            data.elements.forEach(el => { if (el.type === 'node') nodes.set(el.id, { lat: el.lat, lng: el.lon }); });

            const roads = [];
            const blds = [];
            data.elements.forEach(el => {
                if (el.type === 'way' && Array.isArray(el.nodes) && el.nodes.length >= 2) {
                    const pts = el.nodes.map(nid => nodes.get(nid)).filter(Boolean).map(pt => latLngToWorld(pt.lat, pt.lng));
                    if (el.tags?.highway && pts.length >= 2) {
                        roads.push({ pts, width: 11 });
                    } else if (el.tags?.building && pts.length >= 3) {
                        const levels = parseInt(el.tags['building:levels']) || (2 + (el.id % 4));
                        blds.push({ poly: pts, height: Math.min(34, levels * 6), style: el.id % 4 });
                    }
                }
            });
            realRoads = roads.slice(0, 90);
            realBuildings = blds.slice(0, 50);
        }
    } catch (e) {}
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
                const initYaw = Math.atan2(routeWorldPts[1].x - routeWorldPts[0].x, routeWorldPts[1].z - routeWorldPts[0].z);
                trainer.facing = initYaw;
                camYaw = initYaw;
                targetCamYaw = initYaw;
            }
            loadRealCityFeatures(routeLatLngs[0][0], routeLatLngs[0][1]);
            updateKakaoRoadviewPosition(routeLatLngs[0][0], routeLatLngs[0][1]);
        }
        if (els.dist) els.dist.innerText = startTargetKm.toFixed(2);
    } else {
        startTargetKm = 0;
        targetDistance = 0;
        if (els.dist) els.dist.innerText = "0.00";
        routeWorldPts = [{ x: 0, z: -20 }, { x: 0, z: 360 }];
        loadRealCityFeatures(37.5665, 126.9780);
        updateKakaoRoadviewPosition(37.5665, 126.9780);
    }

    if (savedPoke) {
        targetPokemon = JSON.parse(savedPoke);
    } else if (routeLatLngs.length > 0) {
        const endLL = routeLatLngs[routeLatLngs.length - 1];
        targetPokemon = { id: 25, name: '피카츄', tier: 'NORMAL', cp: 600, hp: 130, atk: 24, lat: endLL[0], lng: endLL[1] };
    } else {
        const frontLL = worldToLatLng(0, 75);
        targetPokemon = { id: 94, name: '팬텀', tier: 'EPIC', cp: 1570, hp: 165, atk: 34, lat: frontLL[0], lng: frontLL[1] };
    }

    // 목표 포켓몬 위치를 경로의 끝점(도로 끝)에 정확히 일치시켜 도로와 네비, 목적지가 하나로 이어지게 함
    if (targetPokemon && routeWorldPts.length >= 2) {
        const endPt = routeWorldPts[routeWorldPts.length - 1];
        const endLL = worldToLatLng(endPt.x, endPt.z);
        targetPokemon.lat = endLL[0];
        targetPokemon.lng = endLL[1];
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
        if (!coursePolyline) {
            map.setView(latlng, 17);
            loadRealCityFeatures(latlng[0], latlng[1]);
            updateKakaoRoadviewPosition(latlng[0], latlng[1]);
        }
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
                if (autoAlignCam && !isUserDragging) targetCamYaw = trainer.facing;
            }
            trainer.x = w.x;
            trainer.z = w.z;
            trainer.moving = true;
            trainer.lastMoveAt = performance.now();

            totalDistance += dist;
            currentSegment.push(currentLatLng);
            updatePolyline();
            updateKakaoRoadviewPosition(currentLatLng[0], currentLatLng[1]);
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
        // 사용자가 마우스로 시점을 돌렸으면 강제로 되돌리지 않음
        if (autoAlignCam && !isUserDragging) targetCamYaw = trainer.facing;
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
        updateKakaoRoadviewPosition(ll[0], ll[1]);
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
    if (getDistanceToTargetPokemon() <= 30) {
        autoEncounterTriggered = true;
        isSimulating = false;
        trainer.moving = false;
        openEncounterModal(targetPokemon);
    }
}

// 이동 중에도 마우스/터치로 360도 부드럽게 주변을 둘러볼 수 있는 시점 컨트롤
function setupCanvasControls() {
    const canvas = document.getElementById('worldCanvas');
    if (!canvas) return;
    canvas.style.touchAction = 'none';
    canvas.style.cursor = 'grab';

    let lastClientX = 0;
    let movedPx = 0;

    const handleStart = (clientX, clientY) => {
        const rect = canvas.getBoundingClientRect();
        const scaleX = canvas.width / rect.width;
        const scaleY = canvas.height / rect.height;
        const cx = (clientX - rect.left) * scaleX;
        const cy = (clientY - rect.top) * scaleY;

        // 우측 상단 나침반 버튼 클릭 시 진행 방향으로 카메라 복귀
        if (cx >= canvas.width - 56 && cy >= 36 && cy <= 88) {
            autoAlignCam = true;
            isUserDragging = false;
            targetCamYaw = trainer.facing;
            return;
        }

        isUserDragging = true;
        lastClientX = clientX;
        movedPx = 0;
        canvas.style.cursor = 'grabbing';
    };

    const handleMove = (clientX) => {
        if (!isUserDragging) return;
        const dx = clientX - lastClientX;
        movedPx += Math.abs(dx);
        autoAlignCam = false;
        camYaw += dx * 0.011;
        targetCamYaw = camYaw;
        lastClientX = clientX;
    };

    const handleEnd = (clientX, clientY) => {
        if (!isUserDragging) return;
        isUserDragging = false;
        canvas.style.cursor = 'grab';

        if (movedPx < 8 && targetPokemon && pokeScreenHitBox) {
            const rect = canvas.getBoundingClientRect();
            const scaleX = canvas.width / rect.width;
            const scaleY = canvas.height / rect.height;
            const cx = (clientX - rect.left) * scaleX;
            const cy = (clientY - rect.top) * scaleY;

            const { x, y, w, h } = pokeScreenHitBox;
            if (cx >= x - 24 && cx <= x + w + 24 && cy >= y - 24 && cy <= y + h + 24) {
                const distM = getDistanceToTargetPokemon();
                if (distM <= 95) {
                    isSimulating = false;
                    trainer.moving = false;
                    openEncounterModal(targetPokemon);
                } else {
                    alert(`포켓몬까지 약 ${Math.round(distM)}m 남았습니다! 길을 따라 조금 더 이동해 주세요.`);
                }
            }
        }
    };

    canvas.addEventListener('mousedown', (e) => {
        e.preventDefault();
        handleStart(e.clientX, e.clientY);
    });
    window.addEventListener('mousemove', (e) => handleMove(e.clientX));
    window.addEventListener('mouseup', (e) => handleEnd(e.clientX, e.clientY));

    canvas.addEventListener('touchstart', (e) => {
        if (e.touches.length > 0) handleStart(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: true });
    window.addEventListener('touchmove', (e) => {
        if (e.touches.length > 0) handleMove(e.touches[0].clientX);
    }, { passive: true });
    window.addEventListener('touchend', (e) => {
        const t = e.changedTouches[0];
        if (t) handleEnd(t.clientX, t.clientY);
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
    autoAlignCam = true;
    isUserDragging = false;
    simProgressM = 0;
    autoEncounterTriggered = false;
    trainer.x = 0;
    trainer.z = 0;

    if (simMode && routeWorldPts.length < 2) {
        const tw = targetPokemon ? latLngToWorld(targetPokemon.lat, targetPokemon.lng) : { x: 0, z: 75 };
        routeWorldPts = [{ x: 0, z: 0 }, tw];
        const initYaw = Math.atan2(tw.x, tw.z);
        trainer.facing = initYaw;
        targetCamYaw = initYaw;
    }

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
document.getElementById('btnToggleSim')?.addEventListener('click', () => {
    if (!isSimulating && routeWorldPts.length < 2) {
        const tw = targetPokemon ? latLngToWorld(targetPokemon.lat, targetPokemon.lng) : { x: 0, z: 75 };
        routeWorldPts = [{ x: trainer.x, z: trainer.z }, tw];
    }
    isSimulating = !isSimulating;
});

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

    const encRvBg = document.getElementById('encRoadviewBg');
    if (encRvBg && window.kakao?.maps) {
        try {
            const rv = new kakao.maps.Roadview(encRvBg);
            const rvc = new kakao.maps.RoadviewClient();
            const pos = new kakao.maps.LatLng(wp.lat, wp.lng);
            rvc.getNearestPanoId(pos, 70, (panoId) => {
                if (panoId) rv.setPanoId(panoId, pos);
            });
        } catch (e) {}
    }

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
    img.style.transform = 'translateY(-40px) scale(0.3) rotate(360deg)';

    setTimeout(() => {
        img.style.transform = 'translateY(0) scale(1) rotate(0deg)';
        const baseChance = 0.85 + (targetPokemon.catchBonus || 0);
        const chance = bag.berryActive ? Math.min(0.98, baseChance + 0.14) : baseChance;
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
            alert(`🎊 ${caught.name} (CP ${caught.cp}) 포획 성공!\n📖 프로필 도감에 등록되었습니다!`);
            document.getElementById('encounterOverlay')?.classList.add('hidden');
        } else {
            document.getElementById('encMsg').innerText = "앗! 볼에서 빠져나왔다! 다시 던져보세요!";
        }
    }, 420);
});

// =========================================================================
// 길 위에 딱 겹쳐 깔리는 황금 네비 도로 + 360도 자유 시점 렌더러
// =========================================================================
const worldCanvas = document.getElementById('worldCanvas');
const ctx = worldCanvas.getContext('2d');

function resizeWorldCanvas() {
    const pane = document.getElementById('worldPane');
    if (!pane || !worldCanvas) return;
    const rect = pane.getBoundingClientRect();
    worldCanvas.width = Math.max(300, Math.round(rect.width || pane.clientWidth || 393));
    worldCanvas.height = Math.max(200, Math.round(rect.height || pane.clientHeight || 320));
}

function toCameraLocal(wx, wy, wz) {
    const dx = wx - trainer.x;
    const dz = wz - trainer.z;
    const cosY = Math.cos(camYaw);
    const sinY = Math.sin(camYaw);
    const rx = dx * cosY - dz * sinY;
    const forward = dx * sinY + dz * cosY;
    return { rx, dy: wy - 62, rz: forward + 50 };
}

function projectFromCameraLocal(c, w, h) {
    const pitch = 0.70;
    const camY = c.dy * Math.cos(pitch) + c.rz * Math.sin(pitch);
    const depth = -c.dy * Math.sin(pitch) + c.rz * Math.cos(pitch);
    if (depth <= 6) return null;
    const fov = Math.min(w, h) * 0.96;
    const scale = fov / depth;
    return {
        sx: w * 0.5 + c.rx * scale,
        sy: h * 0.23 - camY * scale,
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

function drawRoadRibbon(pts, halfWidth, fillStyle, strokeStyle, w, h) {
    for (let i = 0; i < pts.length - 1; i++) {
        const seg = clipSegmentNear(pts[i], pts[i + 1], 8);
        if (!seg) continue;
        const [c1, c2] = seg;
        const dx = c2.rx - c1.rx;
        const dz = c2.rz - c1.rz;
        const len = Math.hypot(dx, dz) || 1;
        const nx = (-dz / len) * halfWidth;
        const nz = (dx / len) * halfWidth;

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
            ctx.fillStyle = fillStyle;
            ctx.fill();
            if (strokeStyle) {
                ctx.strokeStyle = strokeStyle;
                ctx.lineWidth = 1.2;
                ctx.stroke();
            }
        }
    }
}

// 점과 러닝 경로(도로) 사이의 최단 거리를 계산해 건물이 절대 도로/네비 위를 침범하지 못하게 방지
function distToRoutePath(px, pz) {
    if (routeWorldPts.length < 2) return Infinity;
    let minD = Infinity;
    for (let i = 0; i < routeWorldPts.length - 1; i++) {
        const a = routeWorldPts[i];
        const b = routeWorldPts[i + 1];
        const vx = b.x - a.x;
        const vz = b.z - a.z;
        const len2 = vx * vx + vz * vz || 1;
        const t = Math.max(0, Math.min(1, ((px - a.x) * vx + (pz - a.z) * vz) / len2));
        const projX = a.x + t * vx;
        const projZ = a.z + t * vz;
        const d = Math.hypot(px - projX, pz - projZ);
        if (d < minD) minD = d;
    }
    return minD;
}

// 도로 양옆에 배치되는 건물·가로수 생성 (도로/네비 경로 위는 완전히 비워둠)
function getRoadsideCityObjects() {
    const cellSize = 64;
    const gxCenter = Math.floor(trainer.x / cellSize);
    const gzCenter = Math.floor(trainer.z / cellSize);
    const buildings = [];
    const trees = [];

    for (let gx = gxCenter - 3; gx <= gxCenter + 3; gx++) {
        for (let gz = gzCenter - 3; gz <= gzCenter + 3; gz++) {
            const hash = Math.abs((gx * 73856093) ^ (gz * 19349663));
            const cx = gx * cellSize + cellSize * 0.5;
            const cz = gz * cellSize + cellSize * 0.5;
            const hw = 13 + (hash % 4);

            // 도로 중심에서 28m 이상 떨어진 곳에만 건물/가로수를 세워 길과 네비 위가 겹치지 않게 보장
            if (distToRoutePath(cx, cz) < hw + 16) continue;

            if (hash % 4 === 0) {
                trees.push({ x: cx - 8, z: cz - 6 });
                trees.push({ x: cx + 8, z: cz + 6 });
            } else {
                buildings.push({
                    poly: [
                        { x: cx - hw, z: cz - hw },
                        { x: cx + hw, z: cz - hw },
                        { x: cx + hw, z: cz + hw },
                        { x: cx - hw, z: cz + hw }
                    ],
                    height: 14 + (hash % 4) * 6,
                    style: hash % 4
                });
            }
        }
    }
    return { buildings, trees };
}

let lastT = performance.now();
function worldLoop(now) {
    const dt = Math.min(0.05, (now - lastT) / 1000);
    lastT = now;

    if (autoAlignCam && !isUserDragging) {
        let diff = targetCamYaw - camYaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        camYaw += diff * Math.min(1, dt * 6);
    }

    if (isRunning && !isPaused && isSimulating && routeWorldPts.length >= 2) {
        const speedMs = Math.max(14, targetDistance / 22);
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

function drawPoGoTrainer(sx, sy, walkPhase, isMoving, now) {
    const swing = isMoving ? Math.sin(walkPhase * 12) : 0;
    const bounce = isMoving ? Math.abs(Math.sin(walkPhase * 12)) * 3.5 : 0;

    ctx.save();
    ctx.translate(sx, sy);

    const pulse = (now * 0.0012) % 1;
    ctx.strokeStyle = `rgba(125, 211, 252, ${0.88 * (1 - pulse)})`;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.ellipse(0, 2, 16 + pulse * 34, 6 + pulse * 13, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(224, 242, 254, 0.95)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(0, 2, 21, 8, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = 'rgba(15, 23, 42, 0.35)';
    ctx.beginPath();
    ctx.ellipse(0, 2, 13, 5, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.translate(0, -bounce);

    const leftLegY = swing * 4.5;
    const rightLegY = -swing * 4.5;

    ctx.fillStyle = '#1e293b';
    ctx.beginPath(); ctx.roundRect(-8, -24 + leftLegY, 6.5, 18, 3); ctx.fill();
    ctx.fillStyle = '#dc2626';
    ctx.beginPath(); ctx.roundRect(-9.5, -8 + leftLegY, 8.5, 6.5, 2.5); ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(-9.5, -3 + leftLegY, 8.5, 2);

    ctx.fillStyle = '#334155';
    ctx.beginPath(); ctx.roundRect(1.5, -24 + rightLegY, 6.5, 18, 3); ctx.fill();
    ctx.fillStyle = '#ef4444';
    ctx.beginPath(); ctx.roundRect(1, -8 + rightLegY, 8.5, 6.5, 2.5); ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(1, -3 + rightLegY, 8.5, 2);

    const leftArmY = -swing * 5;
    const rightArmY = swing * 5;

    ctx.fillStyle = '#2563eb';
    ctx.beginPath(); ctx.roundRect(-14.5, -43 + leftArmY, 5, 8.5, 2); ctx.fill();
    ctx.fillStyle = '#fed7aa';
    ctx.beginPath(); ctx.roundRect(-14, -34.5 + leftArmY, 4.5, 7.5, 2); ctx.fill();

    ctx.fillStyle = '#2563eb';
    ctx.beginPath(); ctx.roundRect(9.5, -43 + rightArmY, 5, 8.5, 2); ctx.fill();
    ctx.fillStyle = '#fed7aa';
    ctx.beginPath(); ctx.roundRect(9.5, -34.5 + rightArmY, 4.5, 7.5, 2); ctx.fill();

    ctx.fillStyle = '#1d4ed8';
    ctx.beginPath(); ctx.roundRect(-10.5, -44, 21, 23, 5); ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(-8, -42, 2.2, 19);
    ctx.fillRect(5.8, -42, 2.2, 19);

    ctx.fillStyle = '#15803d';
    ctx.beginPath(); ctx.roundRect(-8, -42, 16, 17, 4.5); ctx.fill();
    ctx.fillStyle = '#facc15';
    ctx.fillRect(-4.5, -34, 9, 2.8);

    ctx.fillStyle = '#0f172a';
    ctx.beginPath(); ctx.arc(0, -51, 9.2, 0, Math.PI * 2); ctx.fill();

    ctx.fillStyle = '#ef4444';
    ctx.beginPath(); ctx.arc(0, -52.5, 9.2, Math.PI, 0); ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(0, -52.5, 5.8, Math.PI * 1.15, Math.PI * 1.85); ctx.fill();
    ctx.fillStyle = '#dc2626';
    ctx.beginPath(); ctx.ellipse(0, -52, 10.2, 2.6, 0, 0, Math.PI); ctx.fill();

    ctx.restore();
}

function render3DWorld(now) {
    const w = worldCanvas.width;
    const h = worldCanvas.height;
    if (!w || !h) return;

    ctx.clearRect(0, 0, w, h);
    const horizonY = Math.round(h * 0.16);

    // 1. 하늘 (카카오 로드뷰가 비칠 수 있도록 반투명 처리)
    const skyGrad = ctx.createLinearGradient(0, 0, 0, horizonY);
    skyGrad.addColorStop(0, 'rgba(12, 74, 110, 0.85)');
    skyGrad.addColorStop(1, 'rgba(125, 211, 252, 0.78)');
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, w, horizonY);

    // 2. 잔디/도시 지면
    const groundGrad = ctx.createLinearGradient(0, horizonY, 0, h);
    groundGrad.addColorStop(0, 'rgba(110, 231, 183, 0.85)');
    groundGrad.addColorStop(0.35, 'rgba(52, 211, 153, 0.88)');
    groundGrad.addColorStop(1, 'rgba(16, 185, 129, 0.92)');
    ctx.fillStyle = groundGrad;
    ctx.fillRect(0, horizonY, w, h - horizonY);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, horizonY, w, h - horizonY);
    ctx.clip();

    // 3. 실제 주변 OSM 도로망 (회색 아스팔트 도로)
    realRoads.forEach(road => {
        drawRoadRibbon(road.pts, 6.2, '#94a3b8', null, w, h);
        drawRoadRibbon(road.pts, 4.8, '#334155', null, w, h);
    });

    // 4. 내가 달릴 메인 경로: [보도블록 갓길] -> [아스팔트 도로] -> [길 정중앙 노란 네비게이션 라인]
    if (routeWorldPts.length >= 2) {
        // 4-1. 가장 넓은 외곽 보도블록 갓길
        drawRoadRibbon(routeWorldPts, 11.5, '#cbd5e1', null, w, h);
        // 4-2. 실제 아스팔트 차도 (진회색)
        drawRoadRibbon(routeWorldPts, 9.2, '#1e293b', null, w, h);
        // 4-3. 길 위에 딱 겹쳐 깔리는 노란 네비게이션 경로 (목적지까지 이어짐)
        drawRoadRibbon(routeWorldPts, 4.2, '#eab308', null, w, h);
        drawRoadRibbon(routeWorldPts, 2.8, '#fef08a', null, w, h);
    }

    // 5. 도로 밖 양옆에 배치되는 3D 건물 & 가로수 (길·네비 위에는 절대 겹치지 않음)
    const roadside = getRoadsideCityObjects();
    const filteredRealBlds = realBuildings.filter(bld => {
        const cx = bld.poly.reduce((s, p) => s + p.x, 0) / bld.poly.length;
        const cz = bld.poly.reduce((s, p) => s + p.z, 0) / bld.poly.length;
        return distToRoutePath(cx, cz) > 18;
    });
    const allBuildings = [...roadside.buildings, ...filteredRealBlds];

    const palettes = [
        { side: 'rgba(30, 58, 95, 0.72)', roof: 'rgba(224, 242, 254, 0.94)' },
        { side: 'rgba(51, 65, 85, 0.75)', roof: 'rgba(241, 245, 249, 0.95)' },
        { side: 'rgba(15, 118, 110, 0.68)', roof: 'rgba(204, 251, 241, 0.94)' },
        { side: 'rgba(67, 56, 202, 0.64)', roof: 'rgba(224, 231, 255, 0.94)' }
    ];

    const sortedBlds = allBuildings.map(bld => {
        const cx = bld.poly.reduce((s, p) => s + p.x, 0) / bld.poly.length;
        const cz = bld.poly.reduce((s, p) => s + p.z, 0) / bld.poly.length;
        const loc = toCameraLocal(cx, 0, cz);
        return { bld, rz: loc.rz };
    }).filter(item => item.rz > 8 && item.rz < 320).sort((a, b) => b.rz - a.rz);

    sortedBlds.forEach(({ bld }) => {
        const padPts = bld.poly.map(p => project3D(p.x, 0, p.z, w, h));
        const topPts = bld.poly.map(p => project3D(p.x, bld.height, p.z, w, h));
        if (!padPts.every(Boolean) || !topPts.every(Boolean)) return;

        ctx.fillStyle = 'rgba(203, 213, 225, 0.78)';
        ctx.beginPath();
        ctx.moveTo(padPts[0].sx, padPts[0].sy);
        padPts.slice(1).forEach(p => ctx.lineTo(p.sx, p.sy));
        ctx.closePath();
        ctx.fill();

        const pal = palettes[bld.style || 0];
        ctx.fillStyle = pal.side;
        ctx.strokeStyle = 'rgba(186, 230, 253, 0.85)';
        ctx.lineWidth = 1.1;
        for (let i = 0; i < padPts.length; i++) {
            const j = (i + 1) % padPts.length;
            ctx.beginPath();
            ctx.moveTo(padPts[i].sx, padPts[i].sy);
            ctx.lineTo(padPts[j].sx, padPts[j].sy);
            ctx.lineTo(topPts[j].sx, topPts[j].sy);
            ctx.lineTo(topPts[i].sx, topPts[i].sy);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
        }

        ctx.fillStyle = pal.roof;
        ctx.beginPath();
        ctx.moveTo(topPts[0].sx, topPts[0].sy);
        topPts.slice(1).forEach(p => ctx.lineTo(p.sx, p.sy));
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
    });

    roadside.trees.forEach(tr => {
        const g = project3D(tr.x, 0, tr.z, w, h);
        const top = project3D(tr.x, 9, tr.z, w, h);
        if (!g || !top || g.depth > 280) return;
        const r = Math.max(3, g.scale * 4.2);
        ctx.fillStyle = '#78350f';
        ctx.fillRect(g.sx - r * 0.25, top.sy, r * 0.5, g.sy - top.sy);
        ctx.fillStyle = '#15803d';
        ctx.beginPath();
        ctx.arc(top.sx, top.sy, r, 0, Math.PI * 2);
        ctx.fill();
    });

    ctx.restore();

    // 6. 길 끝 목적지 포켓몬
    pokeScreenHitBox = null;
    if (targetPokemon) {
        const tw = latLngToWorld(targetPokemon.lat, targetPokemon.lng);
        const groundP = project3D(tw.x, 0, tw.z, w, h);
        const p = project3D(tw.x, 10 + Math.sin(now * 0.005) * 2.5, tw.z, w, h);
        if (p && p.sx >= 0 && p.sx <= w && p.sy >= horizonY && p.sy <= h && targetSpriteImg.complete && targetSpriteImg.naturalWidth > 0) {
            const sz = Math.max(50, Math.min(92, p.scale * 24));
            const drawX = p.sx - sz / 2;
            const drawY = p.sy - sz / 2;

            if (groundP) {
                ctx.strokeStyle = '#facc15';
                ctx.lineWidth = 3;
                ctx.beginPath();
                ctx.ellipse(groundP.sx, groundP.sy, sz * 0.42, sz * 0.16, 0, 0, Math.PI * 2);
                ctx.stroke();
            }

            ctx.drawImage(targetSpriteImg, drawX, drawY, sz, sz);
            pokeScreenHitBox = { x: drawX, y: drawY, w: sz, h: sz };

            if (getDistanceToTargetPokemon() <= 95) {
                ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
                ctx.beginPath();
                ctx.roundRect(p.sx - 48, drawY - 22, 96, 19, 9.5);
                ctx.fill();
                ctx.fillStyle = '#fde047';
                ctx.font = 'bold 11px "Noto Sans KR", sans-serif';
                ctx.textAlign = 'center';
                ctx.fillText('👆 터치해서 포획!', p.sx, drawY - 9);
            }
        } else {
            const distM = Math.round(getDistanceToTargetPokemon());
            ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
            ctx.beginPath();
            ctx.roundRect(12, 42, 136, 24, 12);
            ctx.fill();
            ctx.fillStyle = '#fde047';
            ctx.font = 'bold 11px "Noto Sans KR", sans-serif';
            ctx.textAlign = 'left';
            ctx.fillText(`🎯 목표까지 ${distM}m`, 22, 58);
        }
    }

    // 7. 3D 트레이너
    const tp = project3D(trainer.x, 0, trainer.z, w, h);
    const tx = tp ? tp.sx : w * 0.5;
    const ty = tp ? tp.sy : h * 0.76;
    drawPoGoTrainer(tx, ty, trainer.walkCycle, trainer.moving, now);

    // 8. 우측 상단 나침반 (정면 시점 복귀) 버튼
    const btnX = w - 32;
    const btnY = 62;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
    ctx.beginPath();
    ctx.arc(btnX, btnY, 18, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.save();
    ctx.translate(btnX, btnY);
    ctx.rotate(-camYaw);
    ctx.fillStyle = '#ef4444';
    ctx.beginPath(); ctx.moveTo(0, -10); ctx.lineTo(4, 0); ctx.lineTo(-4, 0); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#94a3b8';
    ctx.beginPath(); ctx.moveTo(0, 10); ctx.lineTo(4, 0); ctx.lineTo(-4, 0); ctx.closePath(); ctx.fill();
    ctx.restore();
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
