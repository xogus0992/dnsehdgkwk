import { db, auth } from './firebase-service.js';
import { ref, push, onValue, remove } from "https://www.gstatic.com/firebasejs/10.13.2/firebase-database.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.13.2/firebase-auth.js";

const KEY_ORS = 'eyJvcmciOiI1YjNjZTM1OTc4NTExMTAwMDFjZjYyNDgiLCJpZCI6Ijk3NTU2OTk1ODQ1NjQ0YWE5NzA3ZTM1OWExMGE3NTU4IiwiaCI6Im11cm11cjY0In0=';

const ALL_LANDMARKS = [];
if (typeof STATIONS_DATA !== 'undefined') ALL_LANDMARKS.push(...STATIONS_DATA);
if (typeof CAMPUS_DATA !== 'undefined') ALL_LANDMARKS.push(...CAMPUS_DATA);

// 거리 등급별 포켓몬 풀 (현재 위치 기준 멀수록 희귀 포켓몬 드랍율 상승)
const POKEMON_TIERS = {
    normal: [
        { id: 25, name: '피카츄', baseCp: 580, hp: 130, atk: 24, catchBonus: 0.05 },
        { id: 7, name: '꼬부기', baseCp: 540, hp: 128, atk: 21, catchBonus: 0.05 },
        { id: 1, name: '이상해씨', baseCp: 560, hp: 132, atk: 22, catchBonus: 0.05 },
        { id: 133, name: '이브이', baseCp: 610, hp: 135, atk: 23, catchBonus: 0.05 }
    ],
    rare: [
        { id: 59, name: '윈디', baseCp: 1340, hp: 170, atk: 32, catchBonus: 0.0 },
        { id: 131, name: '라프라스', baseCp: 1390, hp: 190, atk: 29, catchBonus: 0.0 },
        { id: 94, name: '팬텀', baseCp: 1380, hp: 162, atk: 36, catchBonus: 0.0 }
    ],
    epic: [
        { id: 6, name: '리자몽', baseCp: 1480, hp: 178, atk: 35, catchBonus: -0.05 },
        { id: 448, name: '루카리오', baseCp: 1520, hp: 172, atk: 37, catchBonus: -0.05 },
        { id: 143, name: '잠만보', baseCp: 1590, hp: 225, atk: 31, catchBonus: -0.05 }
    ],
    legendary: [
        { id: 149, name: '망나뇽', baseCp: 1760, hp: 198, atk: 40, catchBonus: -0.08 },
        { id: 150, name: '뮤츠', baseCp: 1980, hp: 210, atk: 45, catchBonus: -0.10 }
    ]
};

const getPokeSprite = (id) => `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/${id}.png`;

let map, polylineLayer;
let startMarker, endMarker;
let userLoc = { lat: 37.5665, lng: 126.9780 };
let startPoint = null;
let endPoint = null;
let routeCoords = [];
let rotationCount = 0;
let currentUser = null;
let ps;

let wildPokemonMarkers = [];
let selectedMapPokemon = null;
let targetRunPokemon = null;

const loadingOverlay = document.getElementById('loadingOverlay');
const loadModal = document.getElementById('loadModal');
const goalInput = document.getElementById('goalDistInput');
const searchOverlay = document.getElementById('searchOverlay');
const searchSuggestions = document.getElementById('searchSuggestions');

window.addEventListener('load', () => {
    initMap();
    getUserLocation((loc) => {
        spawnWildPokemonOnMap(loc || userLoc);
    });

    onAuthStateChanged(auth, (user) => {
        if (user) currentUser = user;
    });
});

function initMap() {
    map = L.map('map', { zoomControl: false }).setView([userLoc.lat, userLoc.lng], 14);

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, attribution: '&copy; OpenStreetMap'
    }).addTo(map);

    map.on('click', (e) => {
        selectedMapPokemon = null;
        document.getElementById('selectedPokeCard')?.classList.add('hidden');
        endPoint = { lat: e.latlng.lat, lng: e.latlng.lng, name: '지도 선택 지점' };
        const endIn = document.getElementById('endInput');
        if (endIn) endIn.value = '지도 선택 지점';
        setMapMarker('end', e.latlng.lat, e.latlng.lng, '지도 선택 지점');
    });

    if (typeof kakao !== 'undefined' && kakao.maps) {
        kakao.maps.load(() => {
            ps = new kakao.maps.services.Places();
            setupAutocomplete('startInput', true);
            setupAutocomplete('endInput', false);
        });
    }
}

function pickPokemonByDistanceDropRate(distKm) {
    const roll = Math.random();
    let tierKey = 'normal';
    let dropRatePercent = 70;

    if (distKm >= 1.8) {
        if (roll < 0.35) { tierKey = 'legendary'; dropRatePercent = 35; }
        else if (roll < 0.75) { tierKey = 'epic'; dropRatePercent = 40; }
        else { tierKey = 'rare'; dropRatePercent = 25; }
    } else if (distKm >= 1.0) {
        if (roll < 0.12) { tierKey = 'legendary'; dropRatePercent = 12; }
        else if (roll < 0.48) { tierKey = 'epic'; dropRatePercent = 36; }
        else if (roll < 0.85) { tierKey = 'rare'; dropRatePercent = 37; }
        else { tierKey = 'normal'; dropRatePercent = 15; }
    } else if (distKm >= 0.5) {
        if (roll < 0.15) { tierKey = 'epic'; dropRatePercent = 15; }
        else if (roll < 0.60) { tierKey = 'rare'; dropRatePercent = 45; }
        else { tierKey = 'normal'; dropRatePercent = 40; }
    } else {
        if (roll < 0.20) { tierKey = 'rare'; dropRatePercent = 20; }
        else { tierKey = 'normal'; dropRatePercent = 80; }
    }

    const list = POKEMON_TIERS[tierKey];
    const picked = list[Math.floor(Math.random() * list.length)];
    const distanceMultiplier = 1 + Math.min(0.45, distKm * 0.15);

    return {
        ...picked,
        tier: tierKey.toUpperCase(),
        dropRatePercent,
        cp: Math.round(picked.baseCp * distanceMultiplier * (0.9 + Math.random() * 0.2))
    };
}

function spawnWildPokemonOnMap(centerLoc) {
    wildPokemonMarkers.forEach(m => map.removeLayer(m));
    wildPokemonMarkers = [];
    const base = startPoint || centerLoc || userLoc;
    const goalKm = Math.max(0.5, Math.min(5.0, parseFloat(goalInput?.value) || 2.5));

    const distanceBands = [
        0.25 + Math.random() * 0.25,
        0.30 + Math.random() * 0.30,
        0.65 + Math.random() * 0.45,
        0.80 + Math.random() * 0.55,
        Math.max(1.2, goalKm * (0.55 + Math.random() * 0.35)),
        Math.max(1.8, goalKm * (0.75 + Math.random() * 0.45))
    ];

    distanceBands.forEach((bandDistKm) => {
        const randomBearing = Math.random() * 360;
        const pt = getPointByBearing(base, randomBearing, bandDistKm);
        const actualDistFromUser = calcDist(userLoc.lat, userLoc.lng, pt.lat, pt.lng);
        const rolledPoke = pickPokemonByDistanceDropRate(actualDistFromUser);

        const wp = {
            id: rolledPoke.id,
            name: rolledPoke.name,
            tier: rolledPoke.tier,
            dropRatePercent: rolledPoke.dropRatePercent,
            cp: rolledPoke.cp,
            hp: rolledPoke.hp,
            atk: rolledPoke.atk,
            catchBonus: rolledPoke.catchBonus,
            distKm: actualDistFromUser,
            lat: pt.lat,
            lng: pt.lng
        };

        const tierClass = `tier-${wp.tier.toLowerCase()}`;
        const icon = L.divIcon({
            className: 'poke-map-pin',
            html: `
                <div class="poke-pin-bubble ${tierClass}">
                    <img src="${getPokeSprite(wp.id)}" style="width:34px;height:34px;object-fit:contain;">
                    <span class="poke-tier-tag">${wp.tier}</span>
                </div>`,
            iconSize: [44, 48],
            iconAnchor: [22, 24]
        });

        const marker = L.marker([wp.lat, wp.lng], { icon }).addTo(map);
        marker.on('click', (ev) => {
            L.DomEvent.stopPropagation(ev);
            selectedMapPokemon = wp;
            const dKm = calcDist(userLoc.lat, userLoc.lng, wp.lat, wp.lng);
            document.getElementById('spcImg').src = getPokeSprite(wp.id);
            document.getElementById('spcName').innerText = wp.name;
            document.getElementById('spcTier').innerText = `${wp.tier} · 드랍 ${wp.dropRatePercent}%`;
            document.getElementById('spcDist').innerText = `현재 위치에서 ${dKm.toFixed(2)}km · CP ${wp.cp}`;
            document.getElementById('selectedPokeCard')?.classList.remove('hidden');
        });
        wildPokemonMarkers.push(marker);
    });
}

document.getElementById('respawnPokeBtn')?.addEventListener('click', () => {
    spawnWildPokemonOnMap(startPoint || userLoc);
});

document.getElementById('routeToPokeBtn')?.addEventListener('click', async () => {
    if (!selectedMapPokemon) return;
    targetRunPokemon = selectedMapPokemon;
    endPoint = {
        lat: selectedMapPokemon.lat,
        lng: selectedMapPokemon.lng,
        name: `${selectedMapPokemon.name} (${selectedMapPokemon.tier})`
    };
    const endIn = document.getElementById('endInput');
    if (endIn) endIn.value = endPoint.name;

    const origin = startPoint || userLoc;
    const straightKm = calcDist(origin.lat, origin.lng, endPoint.lat, endPoint.lng);
    const searchDistDisp = document.getElementById('searchDistDisplay');
    if (searchDistDisp) searchDistDisp.innerText = straightKm.toFixed(2) + ' km';

    setMapMarker('end', endPoint.lat, endPoint.lng, endPoint.name);
    document.getElementById('createCourseBtn')?.click();
});

function getUserLocation(callback) {
    if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
            pos => {
                userLoc = { lat: pos.coords.latitude, lng: pos.coords.longitude };
                map.setView([userLoc.lat, userLoc.lng], 15);
                if (callback) callback(userLoc);
            },
            () => { if (callback) callback(null); },
            { enableHighAccuracy: true, timeout: 10000 }
        );
    } else if (callback) callback(null);
}

document.getElementById('myLocationBtn')?.addEventListener('click', () => {
    if (loadingOverlay) loadingOverlay.classList.remove('hidden');
    getUserLocation((loc) => {
        if (loadingOverlay) loadingOverlay.classList.add('hidden');
        if (!loc) return alert("내 위치 정보를 가져올 수 없습니다. 위치 권한을 확인해주세요.");
        const startIn = document.getElementById('startInput');
        if (startIn) startIn.value = "내 위치 (GPS)";
        startPoint = { lat: loc.lat, lng: loc.lng, name: "내 위치" };
        const startBadge = document.getElementById('startDistBadge');
        if (startBadge) startBadge.style.display = 'none';
        setMapMarker('start', loc.lat, loc.lng, "내 위치");
        spawnWildPokemonOnMap(loc);
    });
});

document.getElementById('resetBtn')?.addEventListener('click', () => {
    startPoint = null; endPoint = null; routeCoords = [];
    selectedMapPokemon = null; targetRunPokemon = null;
    document.getElementById('selectedPokeCard')?.classList.add('hidden');
    const startIn = document.getElementById('startInput');
    const endIn = document.getElementById('endInput');
    if (startIn) startIn.value = '';
    if (endIn) endIn.value = '';
    if (goalInput) goalInput.value = '3.00';

    const startBadge = document.getElementById('startDistBadge');
    const endBadge = document.getElementById('endDistBadge');
    if (startBadge) startBadge.style.display = 'none';
    if (endBadge) endBadge.style.display = 'none';

    const searchDistDisp = document.getElementById('searchDistDisplay');
    const actualDistDisp = document.getElementById('actualDistDisplay');
    if (searchDistDisp) searchDistDisp.innerText = '0.00 km';
    if (actualDistDisp) actualDistDisp.innerText = '0.00 km';

    if (polylineLayer) map.removeLayer(polylineLayer);
    if (startMarker) map.removeLayer(startMarker);
    if (endMarker) map.removeLayer(endMarker);
    startMarker = null; endMarker = null;
    map.setView([userLoc.lat, userLoc.lng], 15);
    rotationCount = 0;
});

function setMapMarker(type, lat, lng, name) {
    const latLng = [lat, lng];
    if (type === 'start') {
        if (startMarker) map.removeLayer(startMarker);
        startMarker = L.marker(latLng).addTo(map).bindPopup(`<b>출발</b><br>${name}`).openPopup();
    } else if (type === 'end') {
        if (endMarker) map.removeLayer(endMarker);
        endMarker = L.marker(latLng).addTo(map).bindPopup(`<b>도착</b><br>${name}`).openPopup();
    }
}

function setupAutocomplete(inputId, isStart) {
    const input = document.getElementById(inputId);
    if (!input) return;
    const openHandler = () => { if (input.value.trim() === "") showLandmarkRecommendations(isStart); };
    input.addEventListener('focus', openHandler);
    input.addEventListener('click', openHandler);

    input.addEventListener('input', (e) => {
        const val = e.target.value.trim();
        if (val.length > 0) {
            const localMatches = ALL_LANDMARKS.filter(lm => {
                const dist = calcDist(userLoc.lat, userLoc.lng, lm.lat, lm.lng);
                return lm.name.includes(val) && dist <= 30.0;
            }).map(lm => ({ ...lm, source: 'landmark', dist: calcDist(userLoc.lat, userLoc.lng, lm.lat, lm.lng) }));

            if (ps) {
                ps.keywordSearch(val, (data, status) => {
                    let kakaoMatches = [];
                    if (status === kakao.maps.services.Status.OK) {
                        kakaoMatches = data.map(item => ({
                            name: item.place_name,
                            address: item.address_name,
                            lat: parseFloat(item.y),
                            lng: parseFloat(item.x),
                            source: 'kakao',
                            dist: calcDist(userLoc.lat, userLoc.lng, parseFloat(item.y), parseFloat(item.x))
                        }));
                    }
                    mergeAndRenderList(localMatches, kakaoMatches, isStart);
                }, { location: new kakao.maps.LatLng(userLoc.lat, userLoc.lng), radius: 20000, sort: kakao.maps.services.SortBy.DISTANCE });
            } else {
                renderList(localMatches, isStart);
            }
        } else {
            showLandmarkRecommendations(isStart);
        }
    });
}

document.addEventListener('click', (e) => {
    const startIn = document.getElementById('startInput');
    const endIn = document.getElementById('endInput');
    if (searchOverlay && e.target !== startIn && e.target !== endIn && !searchOverlay.contains(e.target)) {
        searchOverlay.classList.add('hidden');
    }
});

function showLandmarkRecommendations(isStart) {
    if (!searchSuggestions) return;
    const filtered = ALL_LANDMARKS
        .map(lm => ({ ...lm, source: 'landmark', dist: calcDist(userLoc.lat, userLoc.lng, lm.lat, lm.lng) }))
        .filter(lm => lm.dist <= 30.0)
        .sort((a, b) => a.dist - b.dist);
    if (filtered.length > 0) renderList(filtered, isStart);
    else if (searchOverlay) searchOverlay.classList.add('hidden');
}

function mergeAndRenderList(localItems, kakaoItems, isStart) {
    const combined = [...localItems, ...kakaoItems].sort((a, b) => a.dist - b.dist);
    renderList(combined, isStart);
}

function renderList(items, isStart) {
    if (!searchSuggestions) return;
    searchSuggestions.innerHTML = '';
    if (searchOverlay) searchOverlay.classList.remove('hidden');
    if (items.length === 0) {
        searchSuggestions.innerHTML = '<li class="suggestion-item" style="color:#999">검색 결과 없음</li>';
        return;
    }
    items.forEach(item => {
        const isPriority = (item.source === 'landmark' && item.dist <= 5.0);
        const li = document.createElement('li');
        li.className = 'suggestion-item';
        const tag = isPriority ? `<span class="landmark-tag">추천</span>` : ``;
        const addr = item.address || (item.type === 'station' ? '지하철역' : '캠퍼스');
        li.innerHTML = `<div><div class="sug-name">${tag}${item.name}</div><div class="sug-addr">${addr}</div></div><div class="sug-dist">${item.dist.toFixed(1)}km</div>`;
        li.addEventListener('click', (e) => { e.stopPropagation(); selectPlace(item, isStart); });
        searchSuggestions.appendChild(li);
    });
}

function selectPlace(place, isStart) {
    const input = document.getElementById(isStart ? 'startInput' : 'endInput');
    const badge = document.getElementById(isStart ? 'startDistBadge' : 'endDistBadge');
    if (input) input.value = place.name;
    const dist = calcDist(userLoc.lat, userLoc.lng, place.lat, place.lng);
    if (badge) { badge.innerText = dist.toFixed(1) + 'km'; badge.style.display = 'block'; }
    if (searchOverlay) searchOverlay.classList.add('hidden');

    if (isStart) {
        startPoint = place;
        setMapMarker('start', place.lat, place.lng, place.name);
        spawnWildPokemonOnMap(place);
    } else {
        endPoint = place;
        targetRunPokemon = null;
        setMapMarker('end', place.lat, place.lng, place.name);
    }

    if (startPoint && endPoint) {
        const d = calcDist(startPoint.lat, startPoint.lng, endPoint.lat, endPoint.lng);
        const searchDistDisp = document.getElementById('searchDistDisplay');
        if (searchDistDisp) searchDistDisp.innerText = d.toFixed(2) + ' km';
    }
}

async function resolvePlaceByName(query) {
    return new Promise((resolve) => {
        if (!ps || !query) return resolve(null);
        ps.keywordSearch(query, (data, status) => {
            if (status === kakao.maps.services.Status.OK && data.length > 0) {
                resolve({ name: data[0].place_name, address: data[0].address_name, lat: parseFloat(data[0].y), lng: parseFloat(data[0].x) });
            } else resolve(null);
        });
    });
}

document.getElementById('createCourseBtn')?.addEventListener('click', async () => {
    if (loadingOverlay) loadingOverlay.classList.remove('hidden');
    try {
        const startVal = document.getElementById('startInput')?.value.trim();
        const endVal = document.getElementById('endInput')?.value.trim();

        if (!startPoint) {
            if (startVal && startVal !== "내 위치 (GPS)") {
                const res = await resolvePlaceByName(startVal);
                if (res) startPoint = res;
            }
            if (!startPoint) startPoint = { ...userLoc, name: "내 위치" };
            setMapMarker('start', startPoint.lat, startPoint.lng, startPoint.name);
        }

        if (endVal && !endPoint) {
            const res = await resolvePlaceByName(endVal);
            if (res) {
                endPoint = res;
                setMapMarker('end', endPoint.lat, endPoint.lng, endPoint.name);
            }
        }

        let goalKm = parseFloat(goalInput?.value) || 3.0;
        if (goalKm <= 0) goalKm = 3.0;

        await generateAndCheckRoute(goalKm);
    } catch (e) {
        alert("코스 생성 실패.\n경로를 도보로 찾을 수 없거나 목적지 위치를 확인해주세요.");
    } finally {
        if (loadingOverlay) loadingOverlay.classList.add('hidden');
        rotationCount++;
    }
});

async function generateAndCheckRoute(targetKm) {
    let scale = 1.0;
    let bestResult = null;
    let attempts = 0;

    // 포켓몬을 목적지로 선택한 경우 도보/인도 기준 가장 빠른 경로 우선 탐색
    if (targetRunPokemon && endPoint) {
        bestResult = await fetchRouteData(toCoords([startPoint, endPoint]));
    }

    while (!bestResult && attempts < 3) {
        let waypoints = createWaypoints(targetKm, scale);
        let result = await fetchRouteData(waypoints);
        if (result) {
            let actualKm = parseFloat(result.dist);
            bestResult = result;
            if (Math.abs(actualKm - targetKm) / targetKm <= 0.1) break;
            let ratio = Math.min(1.5, Math.max(0.6, targetKm / (actualKm || 1)));
            scale *= ratio;
        }
        attempts++;
    }

    if (!bestResult && endPoint) {
        bestResult = await fetchRouteData(toCoords([startPoint, endPoint]));
    }

    if (bestResult) {
        drawPolyline(bestResult.coords);
        const actualDistDisp = document.getElementById('actualDistDisplay');
        if (actualDistDisp) actualDistDisp.innerText = bestResult.dist + " km";
        routeCoords = bestResult.coords;

        if (!targetRunPokemon && routeCoords.length > 0) {
            const endLL = routeCoords[routeCoords.length - 1];
            const distKm = parseFloat(bestResult.dist) || 1.0;
            const rolled = pickPokemonByDistanceDropRate(distKm);
            targetRunPokemon = { ...rolled, lat: endLL[0], lng: endLL[1] };
        }
    } else {
        throw new Error("No Valid Route Found");
    }
}

function createWaypoints(goalKm, scale) {
    const checkedTrip = document.querySelector('input[name="tripType"]:checked');
    const mode = checkedTrip ? checkedTrip.value : '편도';
    const geoKm = (goalKm / 1.3) * scale;

    if (!endPoint) {
        const side = geoKm / 4;
        const baseBearing = 45 + (rotationCount * 45);
        const p1 = getPointByBearing(startPoint, baseBearing, side);
        const p2 = getPointByBearing(p1, baseBearing + 90, side);
        const p3 = getPointByBearing(p2, baseBearing + 90, side);
        return toCoords([startPoint, p1, p2, p3, startPoint]);
    } else {
        const straight = calcDist(startPoint.lat, startPoint.lng, endPoint.lat, endPoint.lng);
        const bear = getBearing(startPoint, endPoint);
        const midLat = (startPoint.lat + endPoint.lat) / 2;
        const midLng = (startPoint.lng + endPoint.lng) / 2;
        const remain = Math.max(0, geoKm - straight);
        let width = Math.max(0.2, remain / 3);
        const pattern = rotationCount % 3;

        if (mode === '편도') {
            if (pattern === 0) {
                const z1 = getPointByBearing(getIntermediatePoint(startPoint, endPoint, 0.33), bear + 90, width);
                const z2 = getPointByBearing(getIntermediatePoint(startPoint, endPoint, 0.66), bear - 90, width);
                return toCoords([startPoint, z1, z2, endPoint]);
            } else if (pattern === 1) {
                const z1 = getPointByBearing(getIntermediatePoint(startPoint, endPoint, 0.33), bear + 90, width);
                const z2 = getPointByBearing(getIntermediatePoint(startPoint, endPoint, 0.66), bear + 90, width);
                return toCoords([startPoint, z1, z2, endPoint]);
            } else {
                const h = Math.sqrt(Math.max(0, Math.pow(geoKm / 2, 2) - Math.pow(straight / 2, 2))) || width;
                const wp = getPointByBearing({ lat: midLat, lng: midLng }, bear - 90, h);
                return toCoords([startPoint, wp, endPoint]);
            }
        } else {
            const wp1 = getPointByBearing({ lat: midLat, lng: midLng }, bear + 90, width);
            const wp2 = getPointByBearing({ lat: midLat, lng: midLng }, bear - 90, width);
            return toCoords([startPoint, wp1, endPoint, wp2, startPoint]);
        }
    }
}

function getIntermediatePoint(start, end, fraction) {
    return { lat: start.lat + ((end.lat - start.lat) * fraction), lng: start.lng + ((end.lng - start.lng) * fraction) };
}
function toCoords(points) { return points.map(p => [p.lng, p.lat]); }

async function fetchRouteData(coords) {
    if (!coords.every(pt => !isNaN(pt[0]) && !isNaN(pt[1]))) return null;
    try {
        const res = await fetch('https://api.openrouteservice.org/v2/directions/foot-walking/geojson', {
            method: 'POST',
            headers: { 'Authorization': KEY_ORS, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                coordinates: coords,
                preference: 'fastest',
                instructions: false
            })
        });
        if (res.ok) {
            const data = await res.json();
            const lineCoords = data.features[0].geometry.coordinates.map(c => [c[1], c[0]]);
            let distM = 0;
            for (let i = 0; i < lineCoords.length - 1; i++) distM += map.distance(lineCoords[i], lineCoords[i + 1]);
            return { coords: lineCoords, dist: (distM / 1000).toFixed(2) };
        }
    } catch (e) {}

    try {
        const coordStr = coords.map(pt => `${pt[0]},${pt[1]}`).join(';');
        const res = await fetch(`https://router.project-osrm.org/route/v1/foot/${coordStr}?overview=full&geometries=geojson`);
        if (res.ok) {
            const data = await res.json();
            if (data.routes && data.routes.length > 0) {
                const route = data.routes[0];
                return { coords: route.geometry.coordinates.map(c => [c[1], c[0]]), dist: (route.distance / 1000).toFixed(2) };
            }
        }
    } catch (e) {}
    return null;
}

function drawPolyline(coords) {
    if (polylineLayer) map.removeLayer(polylineLayer);
    polylineLayer = L.polyline(coords, { color: '#3586ff', weight: 6, opacity: 0.8 }).addTo(map);
    const bounds = polylineLayer.getBounds();
    if (startMarker) bounds.extend(startMarker.getLatLng());
    if (endMarker) bounds.extend(endMarker.getLatLng());
    map.fitBounds(bounds, { padding: [40, 40] });
}

function calcDist(lat1, lon1, lat2, lon2) {
    const R = 6371; const dLat = deg2rad(lat2 - lat1), dLon = deg2rad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(deg2rad(lat1)) * Math.cos(deg2rad(lat2)) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
function getPointByBearing(pt, bearing, distKm) {
    const R = 6371; const lat1 = deg2rad(pt.lat), lon1 = deg2rad(pt.lng), brng = deg2rad(bearing);
    const lat2 = Math.asin(Math.sin(lat1) * Math.cos(distKm / R) + Math.cos(lat1) * Math.sin(distKm / R) * Math.cos(brng));
    const lon2 = lon1 + Math.atan2(Math.sin(brng) * Math.sin(distKm / R) * Math.cos(lat1), Math.cos(distKm / R) - Math.sin(lat1) * Math.sin(lat2));
    return { lat: rad2deg(lat2), lng: rad2deg(lon2) };
}
function getBearing(start, end) {
    const y = Math.sin(deg2rad(end.lng - start.lng)) * Math.cos(deg2rad(end.lat));
    const x = Math.cos(deg2rad(start.lat)) * Math.sin(deg2rad(end.lat)) - Math.sin(deg2rad(start.lat)) * Math.cos(deg2rad(end.lat)) * Math.cos(deg2rad(end.lng - start.lng));
    return (rad2deg(Math.atan2(y, x)) + 360) % 360;
}
function deg2rad(d) { return d * (Math.PI / 180); }
function rad2deg(r) { return r * (180 / Math.PI); }

function renderSavedCourses() {
    if (!currentUser) return alert("로그인 정보가 없습니다.");
    const listEl = document.getElementById('savedList');
    if (!listEl) return;
    listEl.innerHTML = '<li style="padding:15px;text-align:center;">불러오는 중...</li>';

    onValue(ref(db, `users/${currentUser.uid}/myCourses`), (snapshot) => {
        listEl.innerHTML = '';
        const data = snapshot.val();
        if (!data) {
            listEl.innerHTML = '<li style="padding:15px;text-align:center;">저장된 코스 없음</li>';
            return;
        }
        Object.entries(data).map(([key, value]) => ({ ...value, key })).forEach(c => {
            const li = document.createElement('li'); li.className = 'saved-item';
            const lats = c.path.map(p => p[0]), lngs = c.path.map(p => p[1]);
            const minLat = Math.min(...lats), maxLat = Math.max(...lats), minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
            let d = "";
            c.path.forEach((p, i) => {
                const y = 50 - ((p[0] - minLat) / (maxLat - minLat || 1)) * 50, x = ((p[1] - minLng) / (maxLng - minLng || 1)) * 50;
                d += `${i === 0 ? 'M' : 'L'} ${x} ${y} `;
            });
            const svg = `<svg class="mini-map" viewBox="0 0 50 50" style="margin-left:10px;"><path d="${d}" fill="none" stroke="#3586ff" stroke-width="2"/></svg>`;
            const infoMapWrapper = document.createElement('div');
            infoMapWrapper.style.cssText = 'display:flex;align-items:center;flex-grow:1;padding-right:10px;';
            infoMapWrapper.innerHTML = `<div><div style="font-weight:bold;">${c.name}</div><div style="font-size:12px;color:#888;">${c.date} | ${c.dist}</div></div>${svg}`;
            infoMapWrapper.onclick = () => {
                if (polylineLayer) map.removeLayer(polylineLayer);
                routeCoords = c.path;
                polylineLayer = L.polyline(c.path, { color: '#3586ff', weight: 6 }).addTo(map);
                map.fitBounds(polylineLayer.getBounds(), { padding: [40, 40] });
                const actualDistDisp = document.getElementById('actualDistDisplay');
                if (actualDistDisp) actualDistDisp.innerText = c.dist;
                if (loadModal) loadModal.classList.add('hidden');
            };
            li.appendChild(infoMapWrapper);

            const deleteBtn = document.createElement('button');
            deleteBtn.className = 'delete-course-btn';
            deleteBtn.innerHTML = '<span class="material-icons">delete</span>';
            deleteBtn.onclick = (e) => {
                e.stopPropagation();
                if (confirm(`"${c.name}" 코스를 삭제하시겠습니까?`)) {
                    remove(ref(db, `users/${currentUser.uid}/myCourses/${c.key}`));
                }
            };
            li.appendChild(deleteBtn);
            listEl.appendChild(li);
        });
    });
}

document.getElementById('startRunningBtn')?.addEventListener('click', () => {
    if (routeCoords.length === 0) return alert("코스 생성 필요");

    localStorage.setItem('currentRunRoute', JSON.stringify(routeCoords));
    const actualDistDisp = document.getElementById('actualDistDisplay');
    localStorage.setItem('currentRunDist', actualDistDisp ? actualDistDisp.innerText : '0.00 km');

    if (targetRunPokemon) {
        localStorage.setItem('currentRunTargetPokemon', JSON.stringify(targetRunPokemon));
    } else {
        localStorage.removeItem('currentRunTargetPokemon');
    }

    window.location.href = 'run_running.html';
});

document.getElementById('saveBtn')?.addEventListener('click', () => {
    if (!currentUser) return alert("로그인이 필요합니다.");
    if (routeCoords.length === 0) return alert("저장할 코스 없음");
    const name = prompt("코스 이름");
    if (!name) return;
    const actualDistDisp = document.getElementById('actualDistDisplay');
    push(ref(db, `users/${currentUser.uid}/myCourses`), {
        name, date: new Date().toLocaleDateString(),
        dist: actualDistDisp ? actualDistDisp.innerText : '0.00 km',
        path: routeCoords, createdAt: Date.now()
    }).then(() => alert("클라우드에 저장 완료!")).catch((e) => alert("저장 실패: " + e.message));
});

document.getElementById('loadBtn')?.addEventListener('click', () => { renderSavedCourses(); loadModal?.classList.remove('hidden'); });
document.getElementById('closeLoadBtn')?.addEventListener('click', () => loadModal?.classList.add('hidden'));
