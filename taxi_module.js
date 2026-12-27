/**
 * تكسي هلا بيك — النسخة الاحترافية المطوّرة (Uber / Careem / Baly UX)
 * - بدون ذهاب وإياب (رحلة اعتيادية اتجاه واحد فقط)
 * - فتح الخارطة مباشرة على موقع الراكب الحقيقي عبر GPS بدقة عالية
 * - حصر الخارطة داخل حدود محافظة البصرة حصراً (maxBounds + minZoom: 10)
 * - ألوان خريطة حيوية وواضحة (CartoDB Voyager مجاني) ومساحة عرض أكبر
 * - بدون أزرار (+) و (-) مع دعم Pinch to Zoom + شريط Taxi Hala Bek
 * - فصل كامل: تسجيل كابتن هلا بيك (سائق ذاتي ← لوحة السائق) + كابتن ميداني (تسجيل سائقين جدد ومتابعة حالتهم)
 * - رفع صورة البطاقة الوطنية (الوجه الأمامي + الوجه الخلفي) إجبارياً في جميع نماذج التسجيل
 * - أيقونة سيارة متحركة صغيرة (28×28) بحركة ناعمة وتوجيه حسب الاتجاه
 * - إشعار تلقائي بالمسافة الجغرافية (Geofence ≤ 100م): «السائق أمام المنزل» دون ضغط يدوي
 * - خريطة تفاعلية للسائق بعد قبول الرحلة (الانطلاق، الوصول، المسار، وموقعه الحي)
 * - إعادة تهيئة واجهة الراكب تلقائياً عند انتهاء أو إلغاء الرحلة بدون إعادة فتح التطبيق
 * - تعديل حر لنقطة الانطلاق والوجهة قبل الضغط على «اطلب تكسي هلا بيك الآن»
 * - جدول التسعير العادل المعتمد لمحافظة البصرة (0–5 كم: 1,500 | 10 كم: 3,000 | 20 كم: 6,000 | 30 كم: 9,500 | 40 كم: 13,000 | 60 كم: 20,000 | 80 كم: 27,500 | 100+ كم: 35,000 د.ع)
 */
import {
  collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  query, where, onSnapshot, runTransaction, serverTimestamp, increment
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

let ctx = null;
let taxiMap = null;
let driverMap = null;
let pickupMarker = null;
let destMarker = null;
let driverMarker = null;
let routeLayer = null;
let driverRouteLayer = null;

let drvPickupMarker = null;
let drvDestMarker = null;
let drvSelfMarker = null;
let drvRouteLayer = null;

let taxiConfigCache = {
  serviceActive: true,
  activeGovs: ['البصرة'],
  minFare: 1500,
  tenKmFare: 3000,
  maxFare: 35000,
  officialLaunchDate: '2026-12-23'
};

let taxiAdminSubTab = 'drivers_pending';
let myDriverRecord = null;
let taxiViewTab = 'map'; // 'map' | 'history' (passenger ONLY)
let mapPickMode = 'pickup'; // 'pickup' | 'dest'
let searchDebounceTimer = null;

let pickupPt = null; // { lat, lng, label }
let destPt = null;   // { lat, lng, label }
let lastQuote = null; // { distanceKm, durationMin, fare }
let lastNotifiedStatusByRide = {};
let lastDriverRoutePush = 0;
let prevPassengerActiveRideId = null;
let lastDriverCarPos = null;
let lastDriverHeadingDeg = 0;
let autoArrivedRideIds = new Set();

let unsubMyRide = null;
let unsubOpenRides = null;
let unsubDriverActiveRide = null;
let unsubLiveDriver = null;
let activeRide = null;
let driverActiveRide = null;
let openRidesList = [];
let gpsWatchId = null;
let wakeLockRef = null;

const DEFAULT_BASRA_CENTER = [30.5085, 47.7804];
// حدود محافظة البصرة الجغرافية حصراً
const BASRA_BOUNDS = [[29.85, 46.40], [31.35, 48.65]];
const OSM_TILE_URL = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
const VOYAGER_TILE_URL = 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png';
let searchAbortCtrl = null;
let routeAbortCtrl = null;
let myFieldCaptainRecord = null;
let acceptedMetaByRide = {}; // { [rideId]: { atMs, startPos, closeHits } }
let driverMapRouteKey = '';
let gpsBackupIntervalId = null;

function updateCarMarkerHeadingOnly(marker, headingDeg) {
  try {
    const el = marker?.getElement?.()?.querySelector?.('.taxi-car-bubble');
    if (el) el.style.transform = `rotate(${headingDeg}deg)`;
  } catch (_) {}
}

export function initTaxiModule(sharedCtx) {
  ctx = sharedCtx;
}

function esc(v) {
  return ctx?.escapeHtml ? ctx.escapeHtml(v) : String(v || '');
}
function toast(msg, type = 'info') {
  ctx?.showToast?.(msg, type);
}
function isAdmin() {
  return Boolean(ctx?.isAdminUser?.());
}

function roundTo250(n) {
  return Math.round(n / 250) * 250;
}

function isWithinBasra(lat, lng) {
  return lat >= BASRA_BOUNDS[0][0] && lat <= BASRA_BOUNDS[1][0] &&
         lng >= BASRA_BOUNDS[0][1] && lng <= BASRA_BOUNDS[1][1];
}

function clampToBasra(lat, lng) {
  return {
    lat: Math.min(BASRA_BOUNDS[1][0] - 0.01, Math.max(BASRA_BOUNDS[0][0] + 0.01, lat)),
    lng: Math.min(BASRA_BOUNDS[1][1] - 0.01, Math.max(BASRA_BOUNDS[0][1] + 0.01, lng))
  };
}

function haversineKm(a, b) {
  const R = 6371;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLng = (b.lng - a.lng) * Math.PI / 180;
  const x = Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) *
    Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

function calcHeadingDeg(fromPt, toPt) {
  if (!fromPt || !toPt) return 0;
  if (haversineKm(fromPt, toPt) < 0.005) return lastDriverHeadingDeg;
  const y = Math.sin((toPt.lng - fromPt.lng) * Math.PI / 180) * Math.cos(toPt.lat * Math.PI / 180);
  const x = Math.cos(fromPt.lat * Math.PI / 180) * Math.sin(toPt.lat * Math.PI / 180) -
            Math.sin(fromPt.lat * Math.PI / 180) * Math.cos(toPt.lat * Math.PI / 180) *
            Math.cos((toPt.lng - fromPt.lng) * Math.PI / 180);
  return Math.round(((Math.atan2(y, x) * 180 / Math.PI) + 360) % 360);
}

// جدول التسعير المتدرج العادل المعتمد لمحافظة البصرة:
// 0-5 كم = 1,500 | 10 كم = 3,000 | 15 كم = 4,500 | 20 كم = 6,000
// 30 كم = 9,500 | 40 كم = 13,000 | 60 كم = 20,000 | 80 كم = 27,500 | 100+ كم = 35,000 د.ع
function computeTieredFare(distanceKm) {
  const minF = Number(taxiConfigCache.minFare || 1500);
  const maxF = Number(taxiConfigCache.maxFare || 35000);
  const km = Math.max(0, Number(distanceKm || 0));

  let raw = minF;
  if (km <= 5) {
    raw = minF;
  } else if (km <= 20) {
    raw = 1500 + (km - 5) * 300;
  } else if (km <= 60) {
    raw = 6000 + (km - 20) * 350;
  } else if (km <= 100) {
    raw = 20000 + (km - 60) * 375;
  } else {
    raw = maxF;
  }
  return Math.min(maxF, Math.max(minF, roundTo250(raw)));
}

async function fetchRouteAndQuote(a, b) {
  try {
    if (routeAbortCtrl) routeAbortCtrl.abort();
    routeAbortCtrl = new AbortController();
    const url = `https://router.project-osrm.org/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=full&geometries=geojson`;
    const res = await fetch(url, { signal: routeAbortCtrl.signal });
    const data = await res.json();
    const r = data?.routes?.[0];
    if (r) {
      const distanceKm = Number((r.distance / 1000).toFixed(2));
      const durationMin = Math.max(2, Math.round(r.duration / 60));
      const fare = computeTieredFare(distanceKm);
      return { distanceKm, durationMin, fare, geojson: r.geometry };
    }
  } catch (_) {}
  const airKm = haversineKm(a, b);
  const distanceKm = Number((airKm * 1.28).toFixed(2));
  const durationMin = Math.max(3, Math.round(distanceKm * 2.2));
  const fare = computeTieredFare(distanceKm);
  return { distanceKm, durationMin, fare, geojson: null };
}

async function reverseGeocodeName(lat, lng) {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=17&accept-language=ar`;
    const res = await fetch(url);
    const data = await res.json();
    if (data?.address) {
      const a = data.address;
      const parts = [a.road || a.neighbourhood || a.suburb, a.city_district || a.town || a.city].filter(Boolean);
      if (parts.length) return parts.join(' - ');
    }
    if (data?.display_name) return data.display_name.split(',').slice(0, 2).join(' - ');
  } catch (_) {}
  return 'موقع محدد داخل البصرة';
}

function sendPassengerNotification(title, body) {
  try {
    if (!('Notification' in window)) return;
    const fire = () => {
      if (navigator.serviceWorker?.controller) {
        navigator.serviceWorker.ready.then(reg => {
          reg.showNotification(title, {
            body,
            icon: 'icon-192.png',
            badge: 'icon-192.png',
            tag: 'hala_taxi_' + Date.now()
          }).catch(() => {});
        }).catch(() => {});
      } else {
        new Notification(title, { body, icon: 'icon-192.png' });
      }
    };
    if (Notification.permission === 'granted') fire();
    else if (Notification.permission === 'default') {
      Notification.requestPermission().then(p => { if (p === 'granted') fire(); }).catch(() => {});
    }
  } catch (_) {}
}

function computeFreeYearDates(launchDateStr) {
  const startStr = launchDateStr || taxiConfigCache.officialLaunchDate || new Date().toISOString().slice(0, 10);
  const startDate = new Date(startStr + 'T00:00:00Z');
  if (Number.isNaN(startDate.getTime())) {
    const now = new Date();
    const end = new Date(now);
    end.setFullYear(end.getFullYear() + 1);
    return { start: now.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
  }
  const endDate = new Date(startDate);
  endDate.setUTCFullYear(endDate.getUTCFullYear() + 1);
  return { start: startDate.toISOString().slice(0, 10), end: endDate.toISOString().slice(0, 10) };
}

function rideStateLabel(s) {
  const m = {
    searching: 'جاري البحث عن سائق...',
    accepted: 'تم قبول الطلب، السائق في الطريق إليك',
    arriving: 'السائق في الطريق إليك',
    arrived: 'السائق أمام المنزل',
    started: 'الرحلة بدأت',
    completed: 'الرحلة انتهت (دفع نقدي)',
    cancelled: 'تم إلغاء الرحلة'
  };
  return m[s] || s;
}

function statusBadgeHtml(status) {
  const map = {
    approved: { lbl: 'مقبول ومفعّل', cls: 'taxi-badge-ok' },
    pending: { lbl: 'قيد المراجعة', cls: 'taxi-badge-wait' },
    rejected: { lbl: 'مرفوض', cls: 'taxi-badge-err' },
    needs_edit: { lbl: 'يحتاج تعديلات', cls: 'taxi-badge-edit' }
  };
  const info = map[status] || map.pending;
  return `<span class="taxi-badge ${info.cls}">${info.lbl}</span>`;
}

function sourceLabel(src, delName) {
  if (src === 'delegate') return `كابتن ميداني${delName ? ` (${esc(delName)})` : ''}`;
  if (src === 'admin') return 'الإدارة مباشرة';
  return 'تسجيل ذاتي';
}

async function compressImg(file, maxW = 900, q = 0.72) {
  if (!file) return '';
  if (ctx?.compressImageFile) return ctx.compressImageFile(file, maxW, q);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = ev => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxW / img.width);
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/jpeg', q));
      };
      img.onerror = reject;
      img.src = ev.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function makeCarDivIcon(headingDeg = 0) {
  return window.L.divIcon({
    className: 'taxi-live-car-icon',
    html: `<div class="taxi-car-bubble" style="transform:rotate(${headingDeg}deg);"><svg viewBox="0 0 24 24" width="19" height="19" fill="currentColor"><path d="M18.92 6.01C18.72 5.42 18.16 5 17.5 5h-11c-.66 0-1.21.42-1.42 1.01L3 12v8c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1h12v1c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-8l-2.08-5.99zM6.85 7h10.29l1.04 3H5.81l1.04-3zM19 17H5v-4.66l.12-.34h13.77l.11.34V17z"/><circle cx="7.5" cy="14.5" r="1.4"/><circle cx="16.5" cy="14.5" r="1.4"/></svg></div>`,
    iconSize: [32, 32],
    iconAnchor: [16, 16]
  });
}

function smoothMoveMarker(marker, toLat, toLng, durationMs = 1500) {
  if (!marker) return;
  const from = marker.getLatLng();
  if (!from) { marker.setLatLng([toLat, toLng]); return; }
  const distM = haversineKm({ lat: from.lat, lng: from.lng }, { lat: toLat, lng: toLng }) * 1000;
  if (distM < 1 || distM > 2000) { marker.setLatLng([toLat, toLng]); return; }
  const start = performance.now();
  const step = now => {
    const t = Math.min(1, (now - start) / durationMs);
    const lat = from.lat + (toLat - from.lat) * t;
    const lng = from.lng + (toLng - from.lng) * t;
    try { marker.setLatLng([lat, lng]); } catch (_) { return; }
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function attachReliableTileLayer(mapInstance) {
  if (!mapInstance || typeof window.L === 'undefined') return;
  const primary = window.L.tileLayer(OSM_TILE_URL, { maxZoom: 19, minZoom: 10 }).addTo(mapInstance);
  let switched = false;
  let errorCount = 0;
  primary.on('tileerror', () => {
    errorCount += 1;
    if (!switched && errorCount >= 3) {
      switched = true;
      window.L.tileLayer(VOYAGER_TILE_URL, { subdomains: 'abcd', maxZoom: 19, minZoom: 10 }).addTo(mapInstance);
    }
  });
}

function makeLabeledPin(label, colorCls, dotColor) {
  return window.L.divIcon({
    className: 'taxi-pin-wrap',
    html: `<div class="taxi-pin-pill ${colorCls}"><span>${esc(label)}</span><i style="background:${dotColor};"></i></div><div class="taxi-pin-stem"></div>`,
    iconSize: [120, 38],
    iconAnchor: [60, 38]
  });
}

async function acquireTaxiWakeLock() {
  try {
    if ('wakeLock' in navigator && !wakeLockRef) {
      wakeLockRef = await navigator.wakeLock.request('screen');
    }
  } catch (_) {}
}
function releaseTaxiWakeLock() {
  try { if (wakeLockRef) { wakeLockRef.release(); wakeLockRef = null; } } catch (_) {}
}
function stopDriverGpsWatch() {
  if (gpsWatchId !== null && navigator.geolocation) {
    navigator.geolocation.clearWatch(gpsWatchId);
    gpsWatchId = null;
  }
  if (gpsBackupIntervalId !== null) {
    clearInterval(gpsBackupIntervalId);
    gpsBackupIntervalId = null;
  }
  releaseTaxiWakeLock();
}
function startDriverGpsWatch() {
  if (!navigator.geolocation || !ctx?.state?.user?.uid) return;
  if (gpsWatchId !== null) return;
  acquireTaxiWakeLock();
  const uid = ctx.state.user.uid;
  let lastPush = 0;
  const handleDriverPosition = pos => {
    const carPos = { lat: pos.coords.latitude, lng: pos.coords.longitude };
    const computedH = calcHeadingDeg(lastDriverCarPos, carPos);
    const h = (pos.coords.heading && !Number.isNaN(pos.coords.heading) && pos.coords.heading >= 0)
      ? Math.round(pos.coords.heading)
      : computedH;
    lastDriverCarPos = carPos;
    lastDriverHeadingDeg = h;

    if (myDriverRecord) {
      myDriverRecord.currentLat = carPos.lat;
      myDriverRecord.currentLng = carPos.lng;
      myDriverRecord.heading = h;
    }
    if (driverMap) {
      if (drvSelfMarker) {
        smoothMoveMarker(drvSelfMarker, carPos.lat, carPos.lng, 1600);
        updateCarMarkerHeadingOnly(drvSelfMarker, h);
      } else {
        drvSelfMarker = window.L.marker([carPos.lat, carPos.lng], { icon: makeCarDivIcon(h) }).addTo(driverMap);
      }
    }

    // تحديث تلقائي لحالة الوصول فقط عند اقتراب حقيقي ومستقر (≤ 60 متر لقراءتين متتاليتين وبعد 12 ثانية على الأقل من القبول)
    if (
      driverActiveRide &&
      driverActiveRide.pickup &&
      ['accepted', 'arriving'].includes(driverActiveRide.status) &&
      !autoArrivedRideIds.has(driverActiveRide.id)
    ) {
      const rid = driverActiveRide.id;
      if (!acceptedMetaByRide[rid]) {
        acceptedMetaByRide[rid] = { atMs: Date.now(), startPos: carPos, closeHits: 0 };
      }
      const meta = acceptedMetaByRide[rid];
      const elapsedMs = Date.now() - meta.atMs;
      const movedM = haversineKm(meta.startPos, carPos) * 1000;
      const distToPickupM = haversineKm(carPos, driverActiveRide.pickup) * 1000;
      if (distToPickupM <= 60 && (elapsedMs >= 12000 || movedM >= 25)) {
        meta.closeHits += 1;
      } else {
        meta.closeHits = 0;
      }
      if (meta.closeHits >= 2) {
        autoArrivedRideIds.add(rid);
        updateDoc(doc(ctx.db, 'taxi_rides', rid), {
          status: 'arrived',
          arrivedAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        }).then(() => {
          toast('تم إشعار الراكب تلقائياً: السائق أمام المنزل');
        }).catch(() => {
          autoArrivedRideIds.delete(rid);
          meta.closeHits = 0;
        });
      }
    }

    const now = Date.now();
    if (now - lastPush < 1800) return;
    lastPush = now;
    updateDoc(doc(ctx.db, 'taxi_drivers', uid), {
      currentLat: carPos.lat,
      currentLng: carPos.lng,
      heading: h,
      lastLocAt: serverTimestamp()
    }).catch(() => {});
  };

  gpsWatchId = navigator.geolocation.watchPosition(handleDriverPosition, () => {}, {
    enableHighAccuracy: true, maximumAge: 1500, timeout: 10000
  });
  if (gpsBackupIntervalId === null) {
    gpsBackupIntervalId = setInterval(() => {
      if (!driverActiveRide && !myDriverRecord?.isOnline) return;
      navigator.geolocation.getCurrentPosition(handleDriverPosition, () => {}, {
        enableHighAccuracy: true, maximumAge: 0, timeout: 8000
      });
    }, 3000);
  }
}

export async function loadTaxiConfig() {
  if (!ctx?.db) return taxiConfigCache;
  try {
    const snap = await getDoc(doc(ctx.db, 'taxi_config', 'settings'));
    if (snap.exists()) taxiConfigCache = { ...taxiConfigCache, ...snap.data() };
  } catch (_) {}
  return taxiConfigCache;
}

export async function syncCaptainButtonLabel() {
  const lbl = document.getElementById('captainBtnLabel');
  if (!lbl || !ctx?.state?.user?.uid) return;
  try {
    const dSnap = await getDoc(doc(ctx.db, 'taxi_drivers', ctx.state.user.uid));
    const approved = dSnap.exists() && dSnap.data()?.status === 'approved';
    lbl.textContent = approved ? 'لوحة السائق' : 'تسجيل كابتن هلا بيك';
  } catch (_) {
    lbl.textContent = 'تسجيل كابتن هلا بيك';
  }
}

function updatePickModeButtons() {
  const pBtn = document.getElementById('taxiModePickupBtn');
  const dBtn = document.getElementById('taxiModeDestBtn');
  if (pBtn) pBtn.classList.toggle('active', mapPickMode === 'pickup');
  if (dBtn) dBtn.classList.toggle('active', mapPickMode === 'dest');
}

function updateMapOverlays() {
  if (!taxiMap || typeof window.L === 'undefined') return;
  const canDrag = !activeRide;
  if (pickupPt) {
    if (pickupMarker) {
      pickupMarker.setLatLng([pickupPt.lat, pickupPt.lng]);
      if (pickupMarker.dragging) canDrag ? pickupMarker.dragging.enable() : pickupMarker.dragging.disable();
    } else {
      pickupMarker = window.L.marker([pickupPt.lat, pickupPt.lng], {
        icon: makeLabeledPin('نقطة الانطلاق', 'taxi-pin-start', '#16a34a'),
        draggable: true
      }).addTo(taxiMap);
      pickupMarker.on('dragend', async ev => {
        if (activeRide) return;
        const ll = ev.target.getLatLng();
        const clamped = clampToBasra(ll.lat, ll.lng);
        pickupPt = { lat: Number(clamped.lat.toFixed(6)), lng: Number(clamped.lng.toFixed(6)), label: 'نقطة الانطلاق' };
        ev.target.setLatLng([pickupPt.lat, pickupPt.lng]);
        const nm = await reverseGeocodeName(pickupPt.lat, pickupPt.lng);
        if (pickupPt && !activeRide) pickupPt.label = nm;
        if (pickupPt && destPt) recalcAndRenderQuote();
      });
    }
  }
  if (destPt) {
    if (destMarker) {
      destMarker.setLatLng([destPt.lat, destPt.lng]);
      if (destMarker.dragging) canDrag ? destMarker.dragging.enable() : destMarker.dragging.disable();
    } else {
      destMarker = window.L.marker([destPt.lat, destPt.lng], {
        icon: makeLabeledPin('نقطة الوصول', 'taxi-pin-end', '#2563eb'),
        draggable: true
      }).addTo(taxiMap);
      destMarker.on('dragend', async ev => {
        if (activeRide) return;
        const ll = ev.target.getLatLng();
        const clamped = clampToBasra(ll.lat, ll.lng);
        const nm = await reverseGeocodeName(clamped.lat, clamped.lng);
        destPt = { lat: Number(clamped.lat.toFixed(6)), lng: Number(clamped.lng.toFixed(6)), label: nm };
        ev.target.setLatLng([destPt.lat, destPt.lng]);
        const dInp = document.getElementById('taxiDestInput');
        if (dInp) dInp.value = nm;
        if (pickupPt && destPt) recalcAndRenderQuote();
      });
    }
  }
}

function drawRouteOnMap(geojson, a, b) {
  if (!taxiMap || typeof window.L === 'undefined') return;
  if (routeLayer) { try { taxiMap.removeLayer(routeLayer); } catch (_) {} routeLayer = null; }
  if (geojson) {
    routeLayer = window.L.geoJSON(geojson, {
      style: { color: '#7a0e2b', weight: 5, opacity: 0.92 }
    }).addTo(taxiMap);
    try { taxiMap.fitBounds(routeLayer.getBounds(), { padding: [36, 36] }); } catch (_) {}
  } else if (a && b) {
    routeLayer = window.L.polyline([[a.lat, a.lng], [b.lat, b.lng]], {
      color: '#7a0e2b', weight: 4, dashArray: '6 6'
    }).addTo(taxiMap);
    try { taxiMap.fitBounds(routeLayer.getBounds(), { padding: [36, 36] }); } catch (_) {}
  }
}

async function recalcAndRenderQuote() {
  const box = document.getElementById('taxiQuoteBox');
  if (!box) return;
  if (!pickupPt || !destPt) {
    box.classList.add('hidden');
    lastQuote = null;
    return;
  }
  box.classList.remove('hidden');
  box.innerHTML = `<div style="text-align:center; font-weight:700;">جاري حساب المسافة والوقت والسعر...</div>`;
  const rawQ = await fetchRouteAndQuote(pickupPt, destPt);
  const distKm = Number(rawQ.distanceKm.toFixed(2));
  const durMin = Math.round(rawQ.durationMin);
  const fare = computeTieredFare(distKm);
  lastQuote = { distanceKm: distKm, durationMin: durMin, fare };
  drawRouteOnMap(rawQ.geojson, pickupPt, destPt);
  box.innerHTML = `
    <div class="taxi-quote-grid">
      <div><span>المسافة</span><strong>${distKm} كم</strong></div>
      <div><span>الوقت المتوقع</span><strong>${durMin} دقيقة</strong></div>
      <div><span>السعر النقدي</span><strong style="color:#7a0e2b;">${fare.toLocaleString()} د.ع</strong></div>
    </div>
    <button id="taxiRequestRideBtn" type="button" class="btn-primary full-w">اطلب تكسي هلا بيك الآن</button>
  `;
  document.getElementById('taxiRequestRideBtn')?.addEventListener('click', submitPassengerRideRequest);
}

async function submitPassengerRideRequest() {
  if (!ctx?.state?.user?.uid) { toast('يرجى تسجيل الدخول أولاً', 'error'); return; }
  if (!pickupPt || !destPt || !lastQuote) { toast('حدد نقطة الانطلاق ونقطة الوصول أولاً', 'error'); return; }
  const btn = document.getElementById('taxiRequestRideBtn');
  if (btn) btn.disabled = true;
  try {
    const uid = ctx.state.user.uid;
    const passengerName = ctx.state.userProfile?.name || ctx.state.user?.displayName || 'راكب';
    const passengerPhone = ctx.state.userProfile?.phone || '';
    await addDoc(collection(ctx.db, 'taxi_rides'), {
      patientUid: uid,
      patientName: passengerName,
      patientPhone: passengerPhone,
      driverUid: null,
      driverName: null,
      driverPhone: null,
      carInfo: null,
      plateNumber: null,
      pickup: pickupPt,
      destination: destPt,
      distanceKm: lastQuote.distanceKm,
      durationMin: lastQuote.durationMin,
      fare: lastQuote.fare,
      paymentMethod: 'cash',
      tripType: 'one_way',
      status: 'searching',
      cancelReason: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    toast('تم إرسال طلب الرحلة — جاري البحث عن أقرب سائق');
    listenToPassengerActiveRide(uid);
  } catch (err) {
    toast('تعذر إرسال الطلب: ' + (err.code || err.message), 'error');
    if (btn) btn.disabled = false;
  }
}

function listenToLiveDriverLocation(driverUid, ridePickup) {
  if (unsubLiveDriver) { unsubLiveDriver(); unsubLiveDriver = null; }
  if (!driverUid) return;
  unsubLiveDriver = onSnapshot(doc(ctx.db, 'taxi_drivers', driverUid), async snap => {
    if (!snap.exists()) return;
    const d = snap.data();
    if (!d.currentLat || !d.currentLng || !taxiMap || typeof window.L === 'undefined') return;
    const carPos = { lat: d.currentLat, lng: d.currentLng };
    const heading = (typeof d.heading === 'number' && !Number.isNaN(d.heading))
      ? d.heading
      : calcHeadingDeg(lastDriverCarPos, carPos);
    lastDriverCarPos = carPos;
    lastDriverHeadingDeg = heading;
    if (driverMarker) {
      smoothMoveMarker(driverMarker, carPos.lat, carPos.lng, 1600);
      updateCarMarkerHeadingOnly(driverMarker, heading);
    } else {
      driverMarker = window.L.marker([carPos.lat, carPos.lng], { icon: makeCarDivIcon(heading) }).addTo(taxiMap);
    }

    const target = ridePickup || pickupPt;
    if (target) {
      const kmLeft = haversineKm(carPos, target);
      const etaEl = document.getElementById('taxiLiveEtaTxt');
      if (etaEl) etaEl.textContent = kmLeft <= 0.1
        ? 'السائق أمام المنزل الآن'
        : `يبعد السائق عنك ${kmLeft.toFixed(1)} كم — الوقت التقريبي: ${Math.max(1, Math.round(kmLeft * 2.5))} دقيقة`;
      const now = Date.now();
      if (now - lastDriverRoutePush > 7000) {
        lastDriverRoutePush = now;
        try {
          const url = `https://router.project-osrm.org/route/v1/driving/${carPos.lng},${carPos.lat};${target.lng},${target.lat}?overview=full&geometries=geojson`;
          const res = await fetch(url);
          const data = await res.json();
          const geo = data?.routes?.[0]?.geometry;
          if (driverRouteLayer) { try { taxiMap.removeLayer(driverRouteLayer); } catch (_) {} }
          if (geo && taxiMap) {
            driverRouteLayer = window.L.geoJSON(geo, {
              style: { color: '#16a34a', weight: 4, opacity: 0.9, dashArray: '8 6' }
            }).addTo(taxiMap);
            try {
              const b = window.L.latLngBounds([[carPos.lat, carPos.lng], [target.lat, target.lng]]);
              taxiMap.fitBounds(b, { padding: [42, 42] });
            } catch (_) {}
          }
        } catch (_) {}
      }
    }
  });
}

function listenToPassengerActiveRide(uid) {
  if (unsubMyRide) { unsubMyRide(); unsubMyRide = null; }
  const q = query(collection(ctx.db, 'taxi_rides'), where('patientUid', '==', uid));
  unsubMyRide = onSnapshot(q, snap => {
    const rides = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    const live = rides.find(r => !['completed', 'cancelled'].includes(r.status));
    const latestDone = rides
      .filter(r => r.status === 'completed' && !r.ratedByPatient)
      .sort((a, b) => (b.updatedAt?.seconds || 0) - (a.updatedAt?.seconds || 0))[0];

    if (live) {
      const prevStatus = lastNotifiedStatusByRide[live.id];
      if (prevStatus !== live.status) {
        lastNotifiedStatusByRide[live.id] = live.status;
        if (live.status === 'accepted') {
          sendPassengerNotification('تكسي هلا بيك', 'تم قبول الطلب، السائق في الطريق إليك');
        } else if (live.status === 'arrived') {
          sendPassengerNotification('تكسي هلا بيك', 'السائق أمام المنزل');
        }
      }
    }

    const hadActiveBefore = Boolean(prevPassengerActiveRideId);
    prevPassengerActiveRideId = live ? live.id : null;
    activeRide = live || null;

    // إعادة ضبط واجهة الراكب تلقائياً وفورياً عند انتهاء أو إلغاء الرحلة
    if (hadActiveBefore && !live) {
      resetBookingUiForNewRide();
      recenterPassengerGps(false);
    }

    if (live?.driverUid && ['accepted', 'arriving', 'arrived', 'started'].includes(live.status)) {
      if (taxiMap) setTimeout(() => { try { taxiMap.invalidateSize(); } catch (_) {} }, 120);
      listenToLiveDriverLocation(live.driverUid, live.pickup);
    } else if (unsubLiveDriver) {
      unsubLiveDriver(); unsubLiveDriver = null;
      lastDriverCarPos = null;
      if (driverMarker && taxiMap) { try { taxiMap.removeLayer(driverMarker); } catch (_) {} driverMarker = null; }
      if (driverRouteLayer && taxiMap) { try { taxiMap.removeLayer(driverRouteLayer); } catch (_) {} driverRouteLayer = null; }
    }
    updateMapOverlays();
    renderPassengerRideStatusCard(live, latestDone);
  });
}

function resetBookingUiForNewRide() {
  destPt = null;
  lastQuote = null;
  mapPickMode = 'dest';
  lastDriverCarPos = null;
  const dInp = document.getElementById('taxiDestInput');
  if (dInp) dInp.value = '';
  const sugg = document.getElementById('taxiDestSuggestions');
  if (sugg) { sugg.classList.add('hidden'); sugg.innerHTML = ''; }
  const qBox = document.getElementById('taxiQuoteBox');
  if (qBox) { qBox.classList.add('hidden'); qBox.innerHTML = ''; }
  if (destMarker && taxiMap) { try { taxiMap.removeLayer(destMarker); } catch (_) {} destMarker = null; }
  if (routeLayer && taxiMap) { try { taxiMap.removeLayer(routeLayer); } catch (_) {} routeLayer = null; }
  if (driverMarker && taxiMap) { try { taxiMap.removeLayer(driverMarker); } catch (_) {} driverMarker = null; }
  if (driverRouteLayer && taxiMap) { try { taxiMap.removeLayer(driverRouteLayer); } catch (_) {} driverRouteLayer = null; }
  updatePickModeButtons();
  updateMapOverlays();
  if (taxiMap) setTimeout(() => { try { taxiMap.invalidateSize(); } catch (_) {} }, 150);
}

function renderPassengerRideStatusCard(live, toRate) {
  const box = document.getElementById('taxiActiveRideBox');
  const bookingControls = document.getElementById('taxiBookingControls');
  if (!box) return;

  if (!live && !toRate) {
    box.classList.add('hidden');
    if (bookingControls) bookingControls.classList.remove('hidden');
    if (taxiMap) setTimeout(() => { try { taxiMap.invalidateSize(); } catch (_) {} }, 120);
    return;
  }

  if (!live && toRate) {
    if (bookingControls) bookingControls.classList.remove('hidden');
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="card-box" style="margin-bottom:10px; border:1.5px solid #d4af37;">
        <strong style="display:block; color:#7a0e2b; margin-bottom:6px;">تم إنهاء رحلتك — المبلغ النقدي: ${Number(toRate.fare || 0).toLocaleString()} د.ع</strong>
        <p class="hint-text" style="margin:0 0 8px;">قيّم السائق (${esc(toRate.driverName || '')}):</p>
        <div style="display:flex; gap:6px; justify-content:center; margin-bottom:8px;">
          ${[1, 2, 3, 4, 5].map(n => `<button type="button" class="btn-gold taxi-rate-btn" data-rid="${esc(toRate.id)}" data-duid="${esc(toRate.driverUid || '')}" data-star="${n}" style="padding:6px 12px;">${n} ★</button>`).join('')}
        </div>
        <button type="button" class="btn-secondary full-w" id="taxiSkipRateBtn">تخطي وطلب رحلة جديدة</button>
      </div>
    `;
    box.querySelectorAll('.taxi-rate-btn').forEach(b => {
      b.addEventListener('click', async () => {
        try {
          await addDoc(collection(ctx.db, 'taxi_ratings'), {
            rideId: b.dataset.rid, driverUid: b.dataset.duid,
            patientUid: ctx.state.user.uid, stars: Number(b.dataset.star),
            createdAt: serverTimestamp()
          });
          await updateDoc(doc(ctx.db, 'taxi_rides', b.dataset.rid), { ratedByPatient: true });
          toast('شكراً لك، تم تسجيل تقييمك بنجاح');
        } catch (err) { toast('تعذر التقييم: ' + (err.code || err.message), 'error'); }
      });
    });
    document.getElementById('taxiSkipRateBtn')?.addEventListener('click', async () => {
      await updateDoc(doc(ctx.db, 'taxi_rides', toRate.id), { ratedByPatient: true }).catch(() => {});
    });
    return;
  }

  if (bookingControls) bookingControls.classList.add('hidden');
  box.classList.remove('hidden');
  box.innerHTML = `
    <div class="card-box" style="margin-bottom:10px; border:1.5px solid #7a0e2b;">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
        <strong style="color:#7a0e2b;">${rideStateLabel(live.status)}</strong>
        <span class="taxi-badge taxi-badge-ok">${Number(live.fare || 0).toLocaleString()} د.ع (نقداً)</span>
      </div>
      <div class="taxi-info-lines">
        <div>الانطلاق: <strong>${esc(live.pickup?.label || 'نقطة الانطلاق')}</strong></div>
        <div>الوجهة: <strong>${esc(live.destination?.label || 'نقطة الوصول')}</strong></div>
        <div>المسافة: <strong>${live.distanceKm || '-'} كم</strong> • المدة: <strong>${live.durationMin || '-'} دقيقة</strong></div>
      </div>
      ${live.driverUid ? `
        <div class="taxi-driver-card-mini">
          <div>السائق: <strong>${esc(live.driverName || '')}</strong></div>
          <div>السيارة: <strong>${esc(live.carInfo || '')} — لوحة: ${esc(live.plateNumber || '')}</strong></div>
          <div id="taxiLiveEtaTxt" style="font-size:12px; color:#15803d; font-weight:800; margin-top:4px;">جاري تتبع حركة السيارة مباشرة...</div>
          ${live.driverPhone ? `<a href="tel:${esc(live.driverPhone)}" class="btn-book full-w" style="margin-top:6px; text-align:center; text-decoration:none; display:block;">اتصال بالسائق (${esc(live.driverPhone)})</a>` : ''}
        </div>
      ` : `<p class="hint-text" style="margin:6px 0;">بانتظار قبول أقرب سائق معتمد...</p>`}
      <div style="display:flex; gap:6px; margin-top:8px;">
        <button type="button" class="btn-gold" id="taxiChangeDestBtn" style="flex:1;">تغيير الوجهة</button>
        <button type="button" class="btn-danger-soft" id="taxiCancelRideBtn" style="flex:1;">إلغاء الرحلة</button>
      </div>
      <button type="button" class="btn-secondary full-w" id="taxiReportIssueBtn" style="margin-top:6px; font-size:12px;">تقديم شكوى</button>
    </div>
  `;

  document.getElementById('taxiCancelRideBtn')?.addEventListener('click', async () => {
    const reason = prompt('سبب إلغاء الرحلة (اختياري):', 'تغيير في الخطة');
    if (reason === null) return;
    try {
      await updateDoc(doc(ctx.db, 'taxi_rides', live.id), {
        status: 'cancelled', cancelReason: reason, cancelledBy: 'patient', updatedAt: serverTimestamp()
      });
      resetBookingUiForNewRide();
      toast('تم إلغاء الرحلة');
    } catch (err) { toast('تعذر الإلغاء: ' + (err.code || err.message), 'error'); }
  });

  document.getElementById('taxiChangeDestBtn')?.addEventListener('click', async () => {
    const queryTxt = prompt('أدخل اسم الوجهة الجديدة في البصرة:');
    if (!queryTxt) return;
    const r = await searchNominatim(queryTxt);
    if (!r) { toast('لم يتم العثور على الوجهة الجديدة داخل البصرة', 'warn'); return; }
    const q = await fetchRouteAndQuote(live.pickup, r);
    const newDist = Number(q.distanceKm.toFixed(2));
    const newFare = computeTieredFare(newDist);
    await updateDoc(doc(ctx.db, 'taxi_rides', live.id), {
      destination: r, distanceKm: newDist, durationMin: Math.round(q.durationMin),
      fare: newFare, updatedAt: serverTimestamp()
    });
    destPt = r;
    updateMapOverlays();
    drawRouteOnMap(q.geojson, live.pickup, r);
    toast('تم تحديث الوجهة والسعر الجديد');
  });

  document.getElementById('taxiReportIssueBtn')?.addEventListener('click', () => reportTaxiIssue(live, 'complaint'));
}

async function reportTaxiIssue(ride, type = 'complaint') {
  const txt = prompt('اكتب تفاصيل الشكوى أو البلاغ:');
  if (!txt) return;
  try {
    await addDoc(collection(ctx.db, 'taxi_issues'), {
      rideId: ride?.id || '',
      reporterUid: ctx.state.user.uid,
      reporterName: ctx.state.userProfile?.name || ctx.state.user?.displayName || 'مستخدم',
      type, details: txt, createdAt: serverTimestamp()
    });
    toast('تم إرسال البلاغ للإدارة بنجاح');
  } catch (err) { toast('تعذر الإرسال: ' + (err.code || err.message), 'error'); }
}

async function searchNominatim(qText) {
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=iq&viewbox=46.40,31.35,48.65,29.85&bounded=1&accept-language=ar&q=${encodeURIComponent(qText + ' البصرة')}`;
  const res = await fetch(url);
  const arr = await res.json();
  if (arr && arr[0]) {
    const lat = Number(arr[0].lat);
    const lng = Number(arr[0].lon);
    if (!isWithinBasra(lat, lng)) return null;
    return {
      lat, lng,
      label: qText.trim() || arr[0].display_name.split(',').slice(0, 2).join(' - ')
    };
  }
  return null;
}

function recenterPassengerGps(showToastOnFail = true) {
  if (!navigator.geolocation) {
    if (showToastOnFail) toast('المتصفح لا يدعم تحديد الموقع GPS', 'warn');
    return;
  }
  navigator.geolocation.getCurrentPosition(async pos => {
    const rawLat = Number(pos.coords.latitude.toFixed(6));
    const rawLng = Number(pos.coords.longitude.toFixed(6));
    const within = isWithinBasra(rawLat, rawLng);
    const target = within ? { lat: rawLat, lng: rawLng } : { lat: DEFAULT_BASRA_CENTER[0], lng: DEFAULT_BASRA_CENTER[1] };
    if (!activeRide) {
      pickupPt = { lat: target.lat, lng: target.lng, label: 'نقطة الانطلاق' };
      mapPickMode = 'dest';
      updatePickModeButtons();
    }
    if (taxiMap) taxiMap.setView([target.lat, target.lng], 15);
    updateMapOverlays();
    if (!within && showToastOnFail) {
      toast('الخدمة متاحة حالياً داخل محافظة البصرة فقط', 'warn');
    } else if (!activeRide) {
      const nm = await reverseGeocodeName(target.lat, target.lng);
      if (pickupPt && !activeRide) pickupPt.label = nm;
    }
    if (!activeRide && pickupPt && destPt) recalcAndRenderQuote();
  }, () => {
    if (showToastOnFail) toast('يرجى تفعيل GPS لتحديد موقعك الحالي بدقة', 'warn');
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 });
}

function ensureLeafletMap() {
  const el = document.getElementById('taxiMapCanvas');
  if (!el) return;
  if (typeof window.L === 'undefined') {
    el.innerHTML = `<div class="taxi-map-fallback">تعذر تحميل مكتبة الخريطة حالياً؛ تأكد من اتصال الإنترنت.</div>`;
    return;
  }
  if (taxiMap && taxiMap.getContainer() !== el) {
    try { taxiMap.remove(); } catch (_) {}
    taxiMap = null;
    pickupMarker = null; destMarker = null; driverMarker = null; routeLayer = null; driverRouteLayer = null;
  }
  if (taxiMap) {
    setTimeout(() => { try { taxiMap.invalidateSize(); } catch (_) {} }, 150);
    return;
  }

  taxiMap = window.L.map(el, {
    zoomControl: false,
    attributionControl: false,
    touchZoom: true,
    doubleClickZoom: true,
    scrollWheelZoom: true,
    minZoom: 10,
    maxZoom: 19,
    maxBounds: BASRA_BOUNDS,
    maxBoundsViscosity: 1.0
  }).setView(pickupPt ? [pickupPt.lat, pickupPt.lng] : DEFAULT_BASRA_CENTER, 15);

  attachReliableTileLayer(taxiMap);
  setTimeout(() => { try { taxiMap?.invalidateSize(); } catch (_) {} }, 100);
  setTimeout(() => { try { taxiMap?.invalidateSize(); } catch (_) {} }, 400);

  taxiMap.on('click', async ev => {
    if (activeRide) return; // تقفل الإحداثيات بعد طلب الرحلة
    const clamped = clampToBasra(ev.latlng.lat, ev.latlng.lng);
    const lat = Number(clamped.lat.toFixed(6));
    const lng = Number(clamped.lng.toFixed(6));
    if (mapPickMode === 'pickup') {
      pickupPt = { lat, lng, label: 'نقطة الانطلاق' };
      updateMapOverlays();
      const nm = await reverseGeocodeName(lat, lng);
      if (pickupPt && !activeRide) pickupPt.label = nm;
      mapPickMode = 'dest';
      updatePickModeButtons();
      if (destPt) recalcAndRenderQuote();
    } else {
      const placeName = await reverseGeocodeName(lat, lng);
      destPt = { lat, lng, label: placeName };
      const dInp = document.getElementById('taxiDestInput');
      if (dInp) dInp.value = placeName;
      updateMapOverlays();
      if (pickupPt && destPt) recalcAndRenderQuote();
    }
  });

  if (!pickupPt) {
    recenterPassengerGps(false);
  } else {
    updateMapOverlays();
  }
}

// ---------------- واجهة الراكب فقط (أيقونتان فقط: اطلب تكسي + رحلاتي) ----------------
export async function openTaxiView() {
  const wrap = document.getElementById('taxiViewBody');
  if (!wrap) return;
  await loadTaxiConfig();
  taxiViewTab = 'map';
  renderPassengerTaxiShell();
}

function renderPassengerTaxiShell() {
  const wrap = document.getElementById('taxiViewBody');
  if (!wrap) return;
  wrap.innerHTML = `

    <div id="taxiTabMap" class="${taxiViewTab === 'map' ? '' : 'hidden'}">
      <div class="card-box" style="padding:10px; margin-bottom:10px;">
        <div class="taxi-map-shell">
          <div id="taxiMapCanvas" class="taxi-map-canvas taxi-osm-vivid"></div>
          <button type="button" id="taxiRecenterGpsBtn" class="taxi-recenter-btn" title="موقعي الحالي" aria-label="تحديد موقعي الحالي">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/></svg>
          </button>
          <div class="taxi-brand-wm">Taxi Hala Bek • <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OSM</a></div>
        </div>

        <div id="taxiActiveRideBox" class="hidden" style="margin-top:8px;"></div>

        <div id="taxiBookingControls" style="margin-top:8px;">
          <div style="display:flex; gap:6px; margin-bottom:8px;">
            <button type="button" id="taxiModePickupBtn" class="taxi-pick-btn ${mapPickMode === 'pickup' ? 'active' : ''}">تحديد / تعديل الانطلاق</button>
            <button type="button" id="taxiModeDestBtn" class="taxi-pick-btn ${mapPickMode === 'dest' ? 'active' : ''}">تحديد / تعديل الوصول</button>
          </div>

          <div style="display:flex; gap:6px;">
            <input id="taxiDestInput" type="text" placeholder="ابحث عن نقطة الوصول داخل البصرة..." value="${esc(destPt?.label || '')}" autocomplete="off" style="flex:1;" />
            <button type="button" id="taxiSearchDestBtn" class="btn-gold" style="padding:0 14px;">بحث</button>
          </div>
          <div id="taxiDestSuggestions" class="taxi-suggestions-list hidden"></div>

          <div id="taxiQuoteBox" class="hidden" style="margin-top:10px; padding:10px; border-radius:12px; background:rgba(122,14,43,0.06); border:1px solid rgba(122,14,43,0.2);"></div>
        </div>
      </div>
    </div>

    <div id="taxiTabHistory" class="${taxiViewTab === 'history' ? '' : 'hidden'}">
      <div id="taxiHistoryBox" class="card-box" style="text-align:center;">جاري تحميل سجل الرحلات...</div>
    </div>
  `;

  wrap.querySelectorAll('.taxi-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      taxiViewTab = btn.dataset.txTab;
      renderPassengerTaxiShell();
    });
  });

  if (taxiViewTab === 'map') {
    ensureLeafletMap();
    document.getElementById('taxiRecenterGpsBtn')?.addEventListener('click', () => recenterPassengerGps(true));
    document.getElementById('taxiModePickupBtn')?.addEventListener('click', () => {
      mapPickMode = 'pickup';
      updatePickModeButtons();
      toast('اضغط على الخريطة أو اسحب العلامة الخضراء لتعديل نقطة الانطلاق');
    });
    document.getElementById('taxiModeDestBtn')?.addEventListener('click', () => {
      mapPickMode = 'dest';
      updatePickModeButtons();
      toast('اضغط على الخريطة أو اسحب العلامة الزرقاء لتعديل نقطة الوصول');
    });

    document.getElementById('taxiDestInput')?.addEventListener('input', ev => {
      const val = (ev.target.value || '').trim();
      const box = document.getElementById('taxiDestSuggestions');
      if (!box) return;
      if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
      if (val.length < 2) { box.classList.add('hidden'); box.innerHTML = ''; return; }
      searchDebounceTimer = setTimeout(async () => {
        try {
          if (searchAbortCtrl) searchAbortCtrl.abort();
          searchAbortCtrl = new AbortController();
          const url = `https://nominatim.openstreetmap.org/search?format=json&limit=5&countrycodes=iq&viewbox=46.40,31.35,48.65,29.85&bounded=1&accept-language=ar&q=${encodeURIComponent(val + ' البصرة')}`;
          const res = await fetch(url, { signal: searchAbortCtrl.signal });
          const arr = await res.json();
          const inBasra = (arr || []).filter(it => isWithinBasra(Number(it.lat), Number(it.lon)));
          if (!inBasra.length) { box.classList.add('hidden'); return; }
          box.classList.remove('hidden');
          box.innerHTML = inBasra.map((it, i) => `<button type="button" class="taxi-sugg-item" data-sidx="${i}">${esc(it.display_name.split(',').slice(0, 3).join(' - '))}</button>`).join('');
          box.querySelectorAll('.taxi-sugg-item').forEach(b => {
            b.addEventListener('click', () => {
              const pick = inBasra[Number(b.dataset.sidx)];
              if (!pick) return;
              destPt = { lat: Number(pick.lat), lng: Number(pick.lon), label: val };
              document.getElementById('taxiDestInput').value = val;
              box.classList.add('hidden');
              updateMapOverlays();
              recalcAndRenderQuote();
            });
          });
        } catch (_) { box.classList.add('hidden'); }
      }, 380);
    });

    document.getElementById('taxiSearchDestBtn')?.addEventListener('click', async () => {
      const val = (document.getElementById('taxiDestInput')?.value || '').trim();
      if (!val) { toast('اكتب اسم نقطة الوصول أولاً', 'warn'); return; }
      const res = await searchNominatim(val);
      if (!res) { toast('لم يتم العثور على المكان داخل البصرة؛ يمكنك الضغط مباشرة على الخريطة', 'warn'); return; }
      destPt = res;
      document.getElementById('taxiDestInput').value = res.label;
      updateMapOverlays();
      recalcAndRenderQuote();
    });

    if (ctx?.state?.user?.uid) listenToPassengerActiveRide(ctx.state.user.uid);
    if (pickupPt && destPt && !activeRide) recalcAndRenderQuote();
  } else {
    renderTaxiHistoryTab();
  }
}

async function renderTaxiHistoryTab() {
  const box = document.getElementById('taxiHistoryBox');
  if (!box || !ctx?.state?.user?.uid) return;
  const uid = ctx.state.user.uid;
  try {
    const pSnap = await getDocs(query(collection(ctx.db, 'taxi_rides'), where('patientUid', '==', uid)));
    const list = pSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    if (!list.length) { box.innerHTML = 'لا توجد رحلات مسجلة بعد.'; return; }
    box.style.textAlign = 'right';
    box.innerHTML = list.map(r => `
      <div class="doc-card" style="padding:10px; margin-bottom:8px;">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <strong>${esc(r.destination?.label || 'رحلة')}</strong>
          <span class="taxi-badge taxi-badge-ok">${Number(r.fare || 0).toLocaleString()} د.ع</span>
        </div>
        <div style="font-size:12px; opacity:0.85; margin-top:4px;">الحالة: ${rideStateLabel(r.status)}${r.cancelReason ? ` — السبب: ${esc(r.cancelReason)}` : ''}</div>
      </div>
    `).join('');
  } catch (err) {
    box.innerHTML = 'تعذر تحميل السجل: ' + esc(err.code || err.message);
  }
}

// ---------------- خريطة السائق بعد قبول الطلب ----------------
async function ensureDriverRideMap(active) {
  const el = document.getElementById('taxiDriverMapCanvas');
  if (!el || typeof window.L === 'undefined' || !active?.pickup || !active?.destination) return;
  if (driverMap && driverMap.getContainer() !== el) {
    try { driverMap.remove(); } catch (_) {}
    driverMap = null;
    drvPickupMarker = null; drvDestMarker = null; drvSelfMarker = null; drvRouteLayer = null;
  }
  if (!driverMap) {
    driverMap = window.L.map(el, {
      zoomControl: false,
      attributionControl: false,
      touchZoom: true,
      minZoom: 10,
      maxZoom: 19,
      maxBounds: BASRA_BOUNDS,
      maxBoundsViscosity: 1.0
    }).setView([active.pickup.lat, active.pickup.lng], 14);
    attachReliableTileLayer(driverMap);
  }
  if (drvPickupMarker) drvPickupMarker.setLatLng([active.pickup.lat, active.pickup.lng]);
  else drvPickupMarker = window.L.marker([active.pickup.lat, active.pickup.lng], {
    icon: makeLabeledPin('نقطة الانطلاق', 'taxi-pin-start', '#16a34a')
  }).addTo(driverMap);

  if (drvDestMarker) drvDestMarker.setLatLng([active.destination.lat, active.destination.lng]);
  else drvDestMarker = window.L.marker([active.destination.lat, active.destination.lng], {
    icon: makeLabeledPin('نقطة الوصول', 'taxi-pin-end', '#2563eb')
  }).addTo(driverMap);

  if (myDriverRecord?.currentLat && myDriverRecord?.currentLng) {
    if (drvSelfMarker) drvSelfMarker.setLatLng([myDriverRecord.currentLat, myDriverRecord.currentLng]);
    else drvSelfMarker = window.L.marker([myDriverRecord.currentLat, myDriverRecord.currentLng], {
      icon: makeCarDivIcon(lastDriverHeadingDeg)
    }).addTo(driverMap);
  }

  const rKey = `${active.id}:${active.pickup.lat},${active.pickup.lng}:${active.destination.lat},${active.destination.lng}`;
  if (rKey !== driverMapRouteKey) try {
    driverMapRouteKey = rKey;
    const q = await fetchRouteAndQuote(active.pickup, active.destination);
    if (drvRouteLayer) { try { driverMap.removeLayer(drvRouteLayer); } catch (_) {} }
    if (q.geojson && driverMap) {
      drvRouteLayer = window.L.geoJSON(q.geojson, {
        style: { color: '#7a0e2b', weight: 4.5, opacity: 0.92 }
      }).addTo(driverMap);
      driverMap.fitBounds(drvRouteLayer.getBounds(), { padding: [30, 30] });
    } else if (driverMap) {
      drvRouteLayer = window.L.polyline([[active.pickup.lat, active.pickup.lng], [active.destination.lat, active.destination.lng]], {
        color: '#7a0e2b', weight: 4, dashArray: '6 6'
      }).addTo(driverMap);
      driverMap.fitBounds(drvRouteLayer.getBounds(), { padding: [30, 30] });
    }
  } catch (_) {}
  setTimeout(() => { try { driverMap?.invalidateSize(); } catch (_) {} }, 120);
  setTimeout(() => { try { driverMap?.invalidateSize(); } catch (_) {} }, 420);
}

// ---------------- واجهة تسجيل كابتن هلا بيك / لوحة السائق فقط (من الإعدادات) ----------------
export async function openCaptainView() {
  const wrap = document.getElementById('taxiViewBody');
  if (!wrap) return;
  await loadTaxiConfig();
  if (!ctx?.state?.user?.uid) {
    wrap.innerHTML = `<div class="card-box" style="text-align:center;">يرجى تسجيل الدخول أولاً.</div>`;
    return;
  }
  const uid = ctx.state.user.uid;
  try {
    const dSnap = await getDoc(doc(ctx.db, 'taxi_drivers', uid));
    myDriverRecord = dSnap.exists() ? { id: dSnap.id, ...dSnap.data() } : null;
  } catch (_) { myDriverRecord = null; }
  syncCaptainButtonLabel();

  if (myDriverRecord?.status === 'approved') {
    wrap.innerHTML = `<div id="taxiSelfDriverBox"></div>`;
    renderDriverLiveDashboard();
    return;
  }

  wrap.innerHTML = `<div id="taxiSelfDriverBox"></div>`;
  renderSelfDriverBox();
}

// ---------------- واجهة كابتن ميداني المستقلة (بطلب اعتماد أولي من الإدارة) ----------------
export async function openFieldCaptainView() {
  const wrap = document.getElementById('taxiViewBody');
  if (!wrap) return;
  await loadTaxiConfig();
  if (!ctx?.state?.user?.uid) {
    wrap.innerHTML = `<div class="card-box" style="text-align:center;">يرجى تسجيل الدخول أولاً.</div>`;
    return;
  }
  const uid = ctx.state.user.uid;
  wrap.innerHTML = `<div class="card-box" style="text-align:center;">جاري التحقق من حالة اعتماد الكابتن الميداني...</div>`;
  try {
    const fcSnap = await getDoc(doc(ctx.db, 'field_captains', uid));
    myFieldCaptainRecord = fcSnap.exists() ? { id: fcSnap.id, ...fcSnap.data() } : null;
  } catch (_) {
    myFieldCaptainRecord = null;
  }
  if (myFieldCaptainRecord?.status === 'approved') {
    wrap.innerHTML = `<div id="taxiFieldCaptainBox"></div>`;
    renderDelegateTaxiSection(document.getElementById('taxiFieldCaptainBox'));
    return;
  }
  wrap.innerHTML = `<div id="taxiFieldCaptainRegBox"></div>`;
  renderFieldCaptainRegistrationBox();
}

function renderFieldCaptainRegistrationBox() {
  const box = document.getElementById('taxiFieldCaptainRegBox');
  if (!box) return;
  if (myFieldCaptainRecord && myFieldCaptainRecord.status !== 'needs_edit') {
    box.innerHTML = `
      <div class="card-box">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <strong style="color:#7a0e2b;">${esc(myFieldCaptainRecord.fullName || '')}</strong>
          ${statusBadgeHtml(myFieldCaptainRecord.status)}
        </div>
        <div class="taxi-info-lines">
          <div>رقم الهاتف: <strong dir="ltr">${esc(myFieldCaptainRecord.phone || '')}</strong></div>
          <div>الحالة: <strong>${myFieldCaptainRecord.status === 'pending' ? 'بانتظار موافقة الإدارة قبل تفعيل صلاحية تسجيل السائقين' : 'تم رفض الطلب — لا يمكنك تسجيل السائقين'}</strong></div>
        </div>
        ${myFieldCaptainRecord.adminNote ? `<div class="taxi-admin-note">ملاحظة الإدارة: ${esc(myFieldCaptainRecord.adminNote)}</div>` : ''}
      </div>
    `;
    return;
  }
  box.innerHTML = `
    <div class="card-box">
      <h3 class="section-title" style="margin-top:0; color:#7a0e2b;">طلب اعتماد كابتن ميداني</h3>
      <p class="hint-text" style="margin-top:0;">بعد اعتماد الإدارة والموافقة، ستصبح النافذة قابلة لتسجيل السائقين.</p>
      ${myFieldCaptainRecord?.status === 'needs_edit' ? `<div class="taxi-admin-note" style="margin-bottom:10px;">ملاحظة الإدارة للتعديل: ${esc(myFieldCaptainRecord.adminNote || 'يرجى تحديث البيانات وإعادة الإرسال')}</div>` : ''}
      <form id="taxiFieldCaptainRegForm" class="form-stack">
        <div class="field-group"><label>الاسم الثلاثي *</label><input name="fullName" type="text" placeholder="الاسم الثلاثي الكامل" required /></div>
        <div class="field-group"><label>الصورة الشخصية *</label><input name="avatarPhoto" type="file" accept="image/*" required /></div>
        <div class="field-group"><label>رقم الهاتف *</label><input name="phone" type="tel" placeholder="07XXXXXXXXX" dir="ltr" required /></div>
        <div class="field-group"><label>صورة البطاقة الوطنية — الوجه الأمامي *</label><input name="idFrontPhoto" type="file" accept="image/*" required /></div>
        <div class="field-group"><label>صورة البطاقة الوطنية — الوجه الخلفي *</label><input name="idBackPhoto" type="file" accept="image/*" required /></div>
        <button type="submit" class="btn-primary full-w">إرسال طلب الاعتماد للإدارة</button>
      </form>
    </div>
  `;
  document.getElementById('taxiFieldCaptainRegForm')?.addEventListener('submit', async ev => {
    ev.preventDefault();
    const form = ev.target;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      const fd = new FormData(form);
      const avatarPhotoUrl = await compressImg(fd.get('avatarPhoto'), 380, 0.68);
      const idFrontPhotoUrl = await compressImg(fd.get('idFrontPhoto'), 640, 0.68);
      const idBackPhotoUrl = await compressImg(fd.get('idBackPhoto'), 640, 0.68);
      const uid = ctx.state.user.uid;
      const payload = {
        uid,
        fullName: String(fd.get('fullName') || '').trim(),
        phone: String(fd.get('phone') || '').trim(),
        avatarPhotoUrl,
        idFrontPhotoUrl,
        idBackPhotoUrl,
        status: 'pending',
        adminNote: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      };
      await setDoc(doc(ctx.db, 'field_captains', uid), payload, { merge: true });
      myFieldCaptainRecord = { id: uid, ...payload };
      toast('تم إرسال طلب اعتماد الكابتن الميداني للإدارة');
      renderFieldCaptainRegistrationBox();
    } catch (err) {
      toast('تعذر إرسال الطلب: ' + (err.code || err.message), 'error');
      if (btn) btn.disabled = false;
    }
  });
}

function renderDriverLiveDashboard() {
  const box = document.getElementById('taxiSelfDriverBox');
  if (!box || !myDriverRecord) return;
  const isOnline = Boolean(myDriverRecord.isOnline);
  box.innerHTML = `
    <div class="card-box" style="margin-bottom:10px;">
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <div>
          <strong style="color:#7a0e2b; display:block;">لوحة السائق — ${esc(myDriverRecord.fullName || '')}</strong>
          <span style="font-size:12px;">${esc(myDriverRecord.carBrand || '')} • ${esc(myDriverRecord.plateNumber || '')}</span>
        </div>
        <button id="taxiDriverToggleOnlineBtn" type="button" class="${isOnline ? 'btn-book' : 'btn-danger-soft'}" style="padding:8px 14px;">
          ${isOnline ? 'متصل — استقبال' : 'غير متصل'}
        </button>
      </div>
    </div>
    <div id="taxiDriverActiveRideBox"></div>
    <div id="taxiDriverIncomingRidesBox"></div>
  `;

  document.getElementById('taxiDriverToggleOnlineBtn')?.addEventListener('click', async () => {
    const next = !Boolean(myDriverRecord.isOnline);
    try {
      await updateDoc(doc(ctx.db, 'taxi_drivers', myDriverRecord.id), { isOnline: next, updatedAt: serverTimestamp() });
      myDriverRecord.isOnline = next;
      if (next) { startDriverGpsWatch(); listenToIncomingRidesForDriver(); }
      else {
        stopDriverGpsWatch();
        if (unsubOpenRides) { unsubOpenRides(); unsubOpenRides = null; }
      }
      toast(next ? 'أصبحت متاحاً لاستقبال طلبات الرحلات' : 'تم إيقاف استقبال الطلبات');
      renderDriverLiveDashboard();
    } catch (err) { toast('تعذر التحديث: ' + (err.code || err.message), 'error'); }
  });

  if (isOnline) { startDriverGpsWatch(); listenToIncomingRidesForDriver(); }
  listenToDriverActiveRide();
}

function listenToDriverActiveRide() {
  if (unsubDriverActiveRide) { unsubDriverActiveRide(); unsubDriverActiveRide = null; }
  const uid = ctx.state.user.uid;
  const q = query(collection(ctx.db, 'taxi_rides'), where('driverUid', '==', uid));
  unsubDriverActiveRide = onSnapshot(q, snap => {
    const active = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .find(r => ['accepted', 'arriving', 'arrived', 'started'].includes(r.status));
    driverActiveRide = active || null;
    const box = document.getElementById('taxiDriverActiveRideBox');
    if (!box) return;
    if (!active) {
      if (driverMap) { try { driverMap.remove(); } catch (_) {} driverMap = null; }
      drvPickupMarker = null; drvDestMarker = null; drvSelfMarker = null; drvRouteLayer = null;
      box.innerHTML = '';
      return;
    }
    startDriverGpsWatch();
    const nextStepMap = {
      arrived: { next: 'started', label: 'بدء الرحلة' },
      started: { next: 'completed', label: 'إنهاء الرحلة (استلام النقد)' }
    };
    const step = nextStepMap[active.status];
    box.innerHTML = `
      <div class="card-box" style="margin-bottom:10px; border:2px solid #7a0e2b;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
          <strong style="color:#7a0e2b;">${rideStateLabel(active.status)}</strong>
          <span class="taxi-badge taxi-badge-ok">${Number(active.fare || 0).toLocaleString()} د.ع</span>
        </div>
        <div id="taxiDriverMapCanvas" class="taxi-driver-map-canvas taxi-osm-vivid"></div>
        <div class="taxi-info-lines">
          <div>الراكب: <strong>${esc(active.patientName || '')}</strong></div>
          <div>الانطلاق: <strong>${esc(active.pickup?.label || '')}</strong></div>
          <div>الوجهة: <strong>${esc(active.destination?.label || '')}</strong></div>
          <div>المسافة: <strong>${active.distanceKm || '-'} كم</strong></div>
        </div>
        ${['accepted', 'arriving'].includes(active.status) ? `<p class="hint-text" style="margin:6px 0 0; color:#15803d; font-weight:700;">سيصل إشعار «السائق أمام المنزل» للراكب تلقائياً فور وصولك ضمن 100 متر من نقطة الانطلاق.</p>` : ''}
        ${active.patientPhone ? `<a href="tel:${esc(active.patientPhone)}" class="btn-secondary full-w" style="margin-top:8px; display:block; text-align:center; text-decoration:none;">اتصال بالراكب</a>` : ''}
        ${step ? `<button id="driverAdvanceRideBtn" type="button" class="btn-primary full-w" style="margin-top:8px;">${step.label}</button>` : ''}
        <button id="driverCancelRideBtn" type="button" class="btn-danger-soft full-w" style="margin-top:6px;">إلغاء الرحلة</button>
      </div>
    `;
    ensureDriverRideMap(active);
    document.getElementById('driverAdvanceRideBtn')?.addEventListener('click', async () => {
      try {
        await updateDoc(doc(ctx.db, 'taxi_rides', active.id), { status: step.next, updatedAt: serverTimestamp() });
        if (step.next === 'completed') {
          await updateDoc(doc(ctx.db, 'taxi_drivers', myDriverRecord.id), { ridesCount: increment(1) }).catch(() => {});
          stopDriverGpsWatch();
          toast('تم إنهاء الرحلة بنجاح — استلم المبلغ نقداً');
        } else {
          toast('تم تحديث حالة الرحلة');
        }
      } catch (err) { toast('تعذر التحديث: ' + (err.code || err.message), 'error'); }
    });
    document.getElementById('driverCancelRideBtn')?.addEventListener('click', async () => {
      const reason = prompt('سبب الإلغاء:', '');
      if (reason === null) return;
      await updateDoc(doc(ctx.db, 'taxi_rides', active.id), {
        status: 'cancelled', cancelReason: reason, cancelledBy: 'driver', updatedAt: serverTimestamp()
      }).catch(() => {});
    });
  });
}

function listenToIncomingRidesForDriver() {
  if (unsubOpenRides) { unsubOpenRides(); unsubOpenRides = null; }
  const q = query(collection(ctx.db, 'taxi_rides'), where('status', '==', 'searching'));
  unsubOpenRides = onSnapshot(q, snap => {
    openRidesList = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    const box = document.getElementById('taxiDriverIncomingRidesBox');
    if (!box) return;
    if (driverActiveRide) { box.innerHTML = ''; return; }
    if (!openRidesList.length) {
      box.innerHTML = `<div class="card-box" style="text-align:center;">لا توجد طلبات رحلات قريبة حالياً...</div>`;
      return;
    }
    const myLat = myDriverRecord.currentLat || DEFAULT_BASRA_CENTER[0];
    const myLng = myDriverRecord.currentLng || DEFAULT_BASRA_CENTER[1];
    const sorted = [...openRidesList].map(r => ({
      ...r, awayKm: r.pickup ? haversineKm({ lat: myLat, lng: myLng }, r.pickup) : 99
    })).sort((a, b) => a.awayKm - b.awayKm);

    box.innerHTML = sorted.map(r => `
      <div class="card-box" style="margin-bottom:8px;">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <strong style="color:#7a0e2b;">طلب رحلة قريب</strong>
          <span class="taxi-badge taxi-badge-ok">${Number(r.fare || 0).toLocaleString()} د.ع (نقداً)</span>
        </div>
        <div class="taxi-info-lines">
          <div>الانطلاق: <strong>${esc(r.pickup?.label || '')}</strong> (يبعد ${r.awayKm.toFixed(1)} كم)</div>
          <div>الوجهة: <strong>${esc(r.destination?.label || '')}</strong></div>
          <div>المسافة: <strong>${r.distanceKm || '-'} كم</strong></div>
        </div>
        <button type="button" class="btn-book full-w taxi-accept-ride-btn" data-ride-id="${esc(r.id)}" style="margin-top:8px;">قبول الرحلة</button>
      </div>
    `).join('');

    box.querySelectorAll('.taxi-accept-ride-btn').forEach(btn => {
      btn.addEventListener('click', () => acceptRideAtomic(btn.dataset.rideId));
    });
  });
}

async function acceptRideAtomic(rideId) {
  const uid = ctx.state.user.uid;
  const rideRef = doc(ctx.db, 'taxi_rides', rideId);
  try {
    await runTransaction(ctx.db, async tx => {
      const rSnap = await tx.get(rideRef);
      if (!rSnap.exists()) throw new Error('الطلب غير موجود');
      if (rSnap.data().status !== 'searching' || rSnap.data().driverUid) {
        throw new Error('تم قبول هذه الرحلة من سائق آخر');
      }
      tx.update(rideRef, {
        status: 'accepted',
        driverUid: uid,
        driverName: myDriverRecord.fullName || '',
        driverPhone: myDriverRecord.phone || '',
        carInfo: `${myDriverRecord.carBrand || ''} ${myDriverRecord.carModelYear || ''} - ${myDriverRecord.carColor || ''}`.trim(),
        plateNumber: myDriverRecord.plateNumber || '',
        acceptedAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    });
    startDriverGpsWatch();
    toast('تم قبول الرحلة وتثبيتها عليك!');
  } catch (err) { toast(err.message || 'تعذر قبول الرحلة', 'warn'); }
}

function buildDriverRegFormHtml(formId, submitLabel) {
  return `
    <form id="${formId}" class="form-stack">
      <div class="field-group"><label>الاسم الكامل للسائق *</label><input name="fullName" type="text" placeholder="الاسم الثلاثي" required /></div>
      <div class="field-group"><label>رقم هاتف السائق *</label><input name="phone" type="tel" placeholder="07XXXXXXXXX" dir="ltr" required /></div>
      <div class="field-group"><label>المحافظة *</label><input name="gov" type="text" value="البصرة" required /></div>
      <div class="field-group"><label>القضاء / المنطقة *</label><input name="district" type="text" placeholder="مثال: قضاء الزبير" required /></div>
      <div class="grid-2">
        <input name="carBrand" type="text" placeholder="نوع السيارة (مثال: كيا سيراتو) *" required />
        <input name="carModelYear" type="text" placeholder="الموديل (مثال: 2022) *" required />
      </div>
      <div class="grid-2">
        <input name="carColor" type="text" placeholder="اللون *" required />
        <input name="plateNumber" type="text" placeholder="رقم اللوحة *" required />
      </div>
      <div class="field-group"><label>صورة السائق الشخصية *</label><input name="driverPhoto" type="file" accept="image/*" required /></div>
      <div class="field-group"><label>صورة السيارة *</label><input name="carPhoto" type="file" accept="image/*" required /></div>
      <div class="field-group"><label>صورة إجازة السوق *</label><input name="idPhoto" type="file" accept="image/*" required /></div>
      <div class="field-group"><label>صورة البطاقة الوطنية — الوجه الأمامي *</label><input name="idFrontPhoto" type="file" accept="image/*" required /></div>
      <div class="field-group"><label>صورة البطاقة الوطنية — الوجه الخلفي *</label><input name="idBackPhoto" type="file" accept="image/*" required /></div>
      <button type="submit" class="btn-primary full-w">${submitLabel}</button>
    </form>
  `;
}

function renderSelfDriverBox() {
  const box = document.getElementById('taxiSelfDriverBox');
  if (!box) return;
  if (myDriverRecord && myDriverRecord.status !== 'needs_edit') {
    box.innerHTML = `
      <div class="card-box">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <strong style="color:#7a0e2b;">${esc(myDriverRecord.fullName || '')}</strong>
          ${statusBadgeHtml(myDriverRecord.status)}
        </div>
        <div class="taxi-info-lines">
          <div>السيارة: <strong>${esc(myDriverRecord.carBrand || '')} ${esc(myDriverRecord.carModelYear || '')} — ${esc(myDriverRecord.carColor || '')}</strong></div>
          <div>رقم اللوحة: <strong>${esc(myDriverRecord.plateNumber || '')}</strong></div>
        </div>
        ${myDriverRecord.adminNote ? `<div class="taxi-admin-note">ملاحظة الإدارة: ${esc(myDriverRecord.adminNote)}</div>` : ''}
      </div>
    `;
    return;
  }

  box.innerHTML = `
    <div class="card-box">
      <h3 class="section-title" style="margin-top:0; color:#7a0e2b;">تسجيل كابتن هلا بيك (سائق)</h3>
      <p class="hint-text" style="margin-top:0;">مخصص لتسجيل نفسك، وبعد الموافقة من قبل الإدارة تصبح سائقاً معتمداً.</p>
      ${myDriverRecord?.status === 'needs_edit' ? `<div class="taxi-admin-note" style="margin-bottom:10px;">طلب تعديل من الإدارة: ${esc(myDriverRecord.adminNote || 'يرجى تحديث البيانات وإعادة الإرسال')}</div>` : ''}
      ${buildDriverRegFormHtml('taxiSelfRegForm', 'إرسال طلب التسجيل للمراجعة')}
    </div>
  `;

  document.getElementById('taxiSelfRegForm')?.addEventListener('submit', async ev => {
    ev.preventDefault();
    const form = ev.target;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      const fd = new FormData(form);
      const driverPhotoUrl = await compressImg(fd.get('driverPhoto'), 380, 0.68);
      const carPhotoUrl = await compressImg(fd.get('carPhoto'), 640, 0.68);
      const idPhotoUrl = await compressImg(fd.get('idPhoto'), 640, 0.68);
      const idFrontPhotoUrl = await compressImg(fd.get('idFrontPhoto'), 640, 0.68);
      const idBackPhotoUrl = await compressImg(fd.get('idBackPhoto'), 640, 0.68);
      const fy = computeFreeYearDates(taxiConfigCache.officialLaunchDate);
      const uid = ctx.state.user.uid;
      const payload = {
        uid,
        fullName: String(fd.get('fullName') || '').trim(),
        phone: String(fd.get('phone') || '').trim(),
        gov: String(fd.get('gov') || 'البصرة').trim(),
        district: String(fd.get('district') || '').trim(),
        carBrand: String(fd.get('carBrand') || '').trim(),
        carModelYear: String(fd.get('carModelYear') || '').trim(),
        carColor: String(fd.get('carColor') || '').trim(),
        plateNumber: String(fd.get('plateNumber') || '').trim(),
        driverPhotoUrl, carPhotoUrl, idPhotoUrl, idFrontPhotoUrl, idBackPhotoUrl,
        registrationSource: 'self', delegateUid: null, delegateName: null,
        status: 'pending', isOnline: false,
        freeYearStart: fy.start, freeYearEnd: fy.end,
        feeStatus: 'free_first_year', feeStatusLabel: 'مجاني (السنة الأولى)',
        ridesCount: 0, adminNote: '',
        auditLog: [{ action: 'submitted_self', by: uid, at: new Date().toISOString() }],
        createdAt: serverTimestamp(), updatedAt: serverTimestamp()
      };
      await setDoc(doc(ctx.db, 'taxi_drivers', uid), payload, { merge: true });
      myDriverRecord = { id: uid, ...payload };
      toast('تم إرسال طلب تسجيلك بنجاح — بانتظار موافقة الإدارة');
      renderSelfDriverBox();
    } catch (err) {
      toast('تعذر إرسال الطلب: ' + (err.code || err.message), 'error');
      if (btn) btn.disabled = false;
    }
  });
}

// ---------------- قسم الكابتن الميداني (تسجيل سائقين جدد ومتابعة حالتهم) ----------------
export async function renderDelegateTaxiSection(container) {
  if (!container || !ctx?.state?.user?.uid) return;
  await loadTaxiConfig();
  const uid = ctx.state.user.uid;
  const delName = ctx.state.userProfile?.name || ctx.state.user?.displayName || 'كابتن ميداني';
  let mySubmitted = [];
  try {
    const snap = await getDocs(query(collection(ctx.db, 'taxi_drivers'), where('delegateUid', '==', uid)));
    mySubmitted = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (_) {}

  container.innerHTML = `
    <div class="card-box" style="margin-top:4px;">
      <h3 class="section-title" style="margin-top:0; color:#7a0e2b;">كابتن ميداني — تسجيل سائق جديد</h3>
      <p class="hint-text" style="margin-top:0;">مخصص لتسجيل سائقين جدد في تكسي هلا بيك ومتابعة حالة طلباتهم. الموافقة والتفعيل من الإدارة فقط.</p>
      ${buildDriverRegFormHtml('taxiDelegateRegForm', 'إرسال طلب تسجيل السائق للإدارة')}
    </div>
    <div class="card-box" style="margin-top:10px;">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
        <strong style="color:#7a0e2b;">متابعة طلبات السائقين المرسلة</strong>
        <span class="pill-badge">${mySubmitted.length}</span>
      </div>
      ${mySubmitted.length === 0
        ? `<p class="hint-text" style="margin:0;">لم تقم بتسجيل أي سائق تكسي بعد.</p>`
        : mySubmitted.map(d => `
          <div class="doc-card" style="padding:10px; margin-bottom:8px;">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <strong>${esc(d.fullName || '')}</strong>
              ${statusBadgeHtml(d.status)}
            </div>
            <div style="font-size:12px; opacity:0.85; margin-top:4px;">${esc(d.carBrand || '')} ${esc(d.carModelYear || '')} • لوحة: ${esc(d.plateNumber || '')}</div>
            ${d.adminNote ? `<div class="taxi-admin-note">ملاحظة الإدارة: ${esc(d.adminNote)}</div>` : ''}
          </div>
        `).join('')}
    </div>
  `;

  document.getElementById('taxiDelegateRegForm')?.addEventListener('submit', async ev => {
    ev.preventDefault();
    const form = ev.target;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      const fd = new FormData(form);
      const driverPhotoUrl = await compressImg(fd.get('driverPhoto'), 380, 0.68);
      const carPhotoUrl = await compressImg(fd.get('carPhoto'), 640, 0.68);
      const idPhotoUrl = await compressImg(fd.get('idPhoto'), 640, 0.68);
      const idFrontPhotoUrl = await compressImg(fd.get('idFrontPhoto'), 640, 0.68);
      const idBackPhotoUrl = await compressImg(fd.get('idBackPhoto'), 640, 0.68);
      const fy = computeFreeYearDates(taxiConfigCache.officialLaunchDate);
      const docId = 'del_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
      await setDoc(doc(ctx.db, 'taxi_drivers', docId), {
        uid: docId,
        fullName: String(fd.get('fullName') || '').trim(),
        phone: String(fd.get('phone') || '').trim(),
        gov: String(fd.get('gov') || 'البصرة').trim(),
        district: String(fd.get('district') || '').trim(),
        carBrand: String(fd.get('carBrand') || '').trim(),
        carModelYear: String(fd.get('carModelYear') || '').trim(),
        carColor: String(fd.get('carColor') || '').trim(),
        plateNumber: String(fd.get('plateNumber') || '').trim(),
        driverPhotoUrl, carPhotoUrl, idPhotoUrl, idFrontPhotoUrl, idBackPhotoUrl,
        registrationSource: 'delegate', delegateUid: uid, delegateName: (delName && !String(delName).includes('@')) ? delName : 'مندوب معتمد',
        status: 'pending', isOnline: false,
        freeYearStart: fy.start, freeYearEnd: fy.end,
        feeStatus: 'free_first_year', feeStatusLabel: 'مجاني (السنة الأولى)',
        ridesCount: 0, adminNote: '',
        auditLog: [{ action: 'submitted_by_delegate', by: uid, byName: delName, at: new Date().toISOString() }],
        createdAt: serverTimestamp(), updatedAt: serverTimestamp()
      });
      toast('تم تسجيل طلب السائق وإرساله للإدارة للمراجعة');
      renderDelegateTaxiSection(container);
    } catch (err) {
      toast('تعذر إرسال الطلب: ' + (err.code || err.message), 'error');
      if (btn) btn.disabled = false;
    }
  });
}

// ---------------- لوحة الإدارة (تكسي هلا بيك) ----------------
export async function renderAdminTaxiPanel(container) {
  if (!container || !isAdmin()) return;
  container.innerHTML = `<div class="card-box" style="text-align:center;">جاري تحميل بيانات تكسي هلا بيك...</div>`;
  await loadTaxiConfig();
  let drivers = []; let rides = []; let issues = []; let fieldCaps = [];
  try {
    const [dSnap, rSnap, iSnap, fcSnap] = await Promise.all([
      getDocs(collection(ctx.db, 'taxi_drivers')),
      getDocs(collection(ctx.db, 'taxi_rides')).catch(() => null),
      getDocs(collection(ctx.db, 'taxi_issues')).catch(() => null),
      getDocs(collection(ctx.db, 'field_captains')).catch(() => null)
    ]);
    drivers = dSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    rides = rSnap ? rSnap.docs.map(r => ({ id: r.id, ...r.data() })) : [];
    issues = iSnap ? iSnap.docs.map(i => ({ id: i.id, ...i.data() })) : [];
    fieldCaps = fcSnap ? fcSnap.docs.map(f => ({ id: f.id, ...f.data() })) : [];
  } catch (err) {
    container.innerHTML = `<div class="card-box">تعذر تحميل البيانات: ${esc(err.code || err.message)}</div>`;
    return;
  }

  const pendingCnt = drivers.filter(d => d.status !== 'approved').length;
  const approvedCnt = drivers.filter(d => d.status === 'approved').length;
  const fy = computeFreeYearDates(taxiConfigCache.officialLaunchDate);
  const delStatsMap = {};
  drivers.filter(d => d.registrationSource === 'delegate').forEach(d => {
    const key = d.delegateName || d.delegateUid || 'كابتن ميداني';
    if (!delStatsMap[key]) delStatsMap[key] = { total: 0, approved: 0, pending: 0 };
    delStatsMap[key].total += 1;
    if (d.status === 'approved') delStatsMap[key].approved += 1;
    else if (d.status === 'pending') delStatsMap[key].pending += 1;
  });

  let bodyHtml = '';
  if (taxiAdminSubTab === 'rides') {
    const clearableCnt = rides.filter(r => r.status === 'completed' || r.status === 'cancelled').length;
    const clearBtnHtml = clearableCnt > 0
      ? `<button type="button" id="taxiClearRidesLogBtn" class="btn-danger-soft full-w" style="margin-bottom:10px;">محو سجل الرحلات المكتملة والملغاة (${clearableCnt})</button>`
      : '';
    bodyHtml = rides.length === 0 ? `<div class="card-box" style="text-align:center;">لا توجد رحلات مسجلة بعد.</div>`
      : clearBtnHtml + rides.map(r => `<div class="card-box" style="margin-bottom:8px;"><div style="display:flex; justify-content:space-between;"><strong style="color:#7a0e2b;">${rideStateLabel(r.status)}</strong><span class="taxi-badge taxi-badge-ok">${Number(r.fare || 0).toLocaleString()} د.ع</span></div><div class="taxi-info-lines"><div>الراكب: <strong>${esc(r.patientName || '')}</strong> • السائق: <strong>${esc(r.driverName || '—')}</strong></div><div>الوجهة: <strong>${esc(r.destination?.label || '')}</strong></div>${r.cancelReason ? `<div>السبب: <strong>${esc(r.cancelReason)}</strong></div>` : ''}</div></div>`).join('');
  } else if (taxiAdminSubTab === 'issues') {
    bodyHtml = issues.length === 0 ? `<div class="card-box" style="text-align:center;">لا توجد بلاغات حالياً.</div>`
      : issues.map(i => `<div class="card-box" style="margin-bottom:8px;"><div style="display:flex; justify-content:space-between;"><strong style="color:#7a0e2b;">شكوى رحلة</strong><span class="pill-badge">${esc(i.reporterName || '')}</span></div><p style="font-size:13px; margin:6px 0;">${esc(i.details || '')}</p><button type="button" class="btn-danger-soft taxi-del-issue-btn" data-iid="${esc(i.id)}">حذف البلاغ</button></div>`).join('');
  } else if (taxiAdminSubTab === 'settings') {
    bodyHtml = `
      <form id="taxiAdminConfigForm" class="card-box form-stack">
        <h3 class="section-title" style="margin-top:0;">جدول التسعير العادل المعتمد (البصرة)</h3>
        <div class="taxi-info-lines" style="margin-bottom:8px;">
          <div>0–5 كم: <strong>1,500 د.ع</strong> • 10 كم: <strong>3,000 د.ع</strong> • 20 كم: <strong>6,000 د.ع</strong></div>
          <div>30 كم: <strong>9,500 د.ع</strong> • 40 كم: <strong>13,000 د.ع</strong> • 60 كم: <strong>20,000 د.ع</strong></div>
          <div>80 كم: <strong>27,500 د.ع</strong> • 100+ كم: <strong>35,000 د.ع</strong></div>
        </div>
        <div class="grid-2">
          <div class="field-group"><label>أقل سعر (0–5 كم)</label><input name="minFare" type="number" value="${Number(taxiConfigCache.minFare || 1500)}" required /></div>
          <div class="field-group"><label>أعلى سقف (100+ كم)</label><input name="maxFare" type="number" value="${Number(taxiConfigCache.maxFare || 35000)}" required /></div>
        </div>
        <div class="field-group"><label>تاريخ الإطلاق الرسمي (للسنة المجانية - داخلي)</label><input name="officialLaunchDate" type="date" value="${esc(fy.start)}" required /></div>
        <button type="submit" class="btn-primary full-w">حفظ إعدادات التسعير</button>
      </form>
    `;
  } else if (taxiAdminSubTab === 'add_driver') {
    bodyHtml = `<div class="card-box"><h3 class="section-title" style="margin-top:0;">إضافة سائق مباشرة من الإدارة</h3>${buildDriverRegFormHtml('taxiAdminAddDriverForm', 'إضافة واعتماد السائق مباشرة')}</div>`;
  } else if (taxiAdminSubTab === 'stats') {
    const keys = Object.keys(delStatsMap);
    const fcListHtml = fieldCaps.length === 0
      ? `<p class="hint-text" style="margin:0;">لا توجد طلبات كابتن ميداني حالياً.</p>`
      : fieldCaps.map(fc => `
        <div class="card-box" style="margin-bottom:8px;">
          <div style="display:flex; justify-content:space-between; align-items:center;"><strong style="color:#7a0e2b;">${esc(fc.fullName || '')}</strong>${statusBadgeHtml(fc.status)}</div>
          <div class="taxi-info-lines"><div>الهاتف: <strong dir="ltr">${esc(fc.phone || '')}</strong></div></div>
          <div style="display:flex; gap:6px; margin-top:8px; flex-wrap:wrap;">
            ${fc.avatarPhotoUrl ? `<img src="${esc(fc.avatarPhotoUrl)}" class="taxi-doc-thumb" alt="الصورة الشخصية" title="الصورة الشخصية" />` : ''}
            ${fc.idFrontPhotoUrl ? `<img src="${esc(fc.idFrontPhotoUrl)}" class="taxi-doc-thumb" alt="البطاقة الوطنية أمامي" title="البطاقة الوطنية (أمامي)" />` : ''}
            ${fc.idBackPhotoUrl ? `<img src="${esc(fc.idBackPhotoUrl)}" class="taxi-doc-thumb" alt="البطاقة الوطنية خلفي" title="البطاقة الوطنية (خلفي)" />` : ''}
          </div>
          <div style="display:flex; gap:6px; margin-top:8px; flex-wrap:wrap;">
            ${fc.status !== 'approved' ? `<button type="button" class="btn-book taxi-fc-act-btn" data-fcact="approve" data-fcid="${esc(fc.id)}">موافقة وتفعيل</button>` : ''}
            <button type="button" class="btn-gold taxi-fc-act-btn" data-fcact="needs_edit" data-fcid="${esc(fc.id)}">طلب تعديل</button>
            <button type="button" class="btn-danger-soft taxi-fc-act-btn" data-fcact="reject" data-fcid="${esc(fc.id)}">رفض</button>
            <button type="button" class="btn-danger-soft taxi-fc-act-btn" data-fcact="delete" data-fcid="${esc(fc.id)}">حذف</button>
          </div>
        </div>
      `).join('');
    bodyHtml = `
      <div class="card-box" style="margin-bottom:10px;">
        <h3 class="section-title" style="margin-top:0;">طلبات اعتماد الكباتن الميدانيين (${fieldCaps.length})</h3>
        ${fcListHtml}
      </div>
      <div class="card-box">
        <h3 class="section-title" style="margin-top:0;">إحصائيات تسجيل السائقين</h3>
        ${keys.length === 0 ? `<p class="hint-text" style="margin:0;">لا توجد تسجيلات عن طريق الكباتن الميدانيين حتى الآن.</p>` : keys.map(k => `<div class="doc-card" style="padding:10px; margin-bottom:6px; display:flex; justify-content:space-between;"><strong>${esc(k)}</strong><span>الإجمالي: ${delStatsMap[k].total} • مقبول: ${delStatsMap[k].approved} • معلق: ${delStatsMap[k].pending}</span></div>`).join('')}
      </div>
    `;
  } else {
    const filtered = taxiAdminSubTab === 'drivers_approved' ? drivers.filter(d => d.status === 'approved') : drivers.filter(d => d.status !== 'approved');
    bodyHtml = filtered.length === 0 ? `<div class="card-box" style="text-align:center;">لا يوجد سائقون في هذا القسم حالياً.</div>`
      : filtered.map(d => `
        <div class="card-box" style="margin-bottom:10px;">
          <div style="display:flex; justify-content:space-between; align-items:center;"><strong style="color:#7a0e2b;">${esc(d.fullName || '')}</strong>${statusBadgeHtml(d.status)}</div>
          <div class="taxi-info-lines">
            <div>الهاتف: <strong dir="ltr">${esc(d.phone || '')}</strong> • ${esc(d.gov || '')} - ${esc(d.district || '')}</div>
            <div>السيارة: <strong>${esc(d.carBrand || '')} ${esc(d.carModelYear || '')} • لوحة: ${esc(d.plateNumber || '')}</strong></div>
            <div>المصدر: <strong>${sourceLabel(d.registrationSource, d.delegateName)}</strong> • الرحلات: <strong>${Number(d.ridesCount || 0)}</strong></div>
            <div>السنة المجانية (داخلي): <strong>${esc(d.freeYearStart || fy.start)} ← ${esc(d.freeYearEnd || fy.end)}</strong></div>
          </div>
          <div style="display:flex; gap:6px; margin-top:8px; flex-wrap:wrap;">
            ${d.driverPhotoUrl ? `<img src="${esc(d.driverPhotoUrl)}" class="taxi-doc-thumb" alt="السائق" title="صورة السائق" />` : ''}
            ${d.carPhotoUrl ? `<img src="${esc(d.carPhotoUrl)}" class="taxi-doc-thumb" alt="السيارة" title="صورة السيارة" />` : ''}
            ${d.idPhotoUrl ? `<img src="${esc(d.idPhotoUrl)}" class="taxi-doc-thumb" alt="إجازة السوق" title="إجازة السوق" />` : ''}
            ${d.idFrontPhotoUrl ? `<img src="${esc(d.idFrontPhotoUrl)}" class="taxi-doc-thumb" alt="البطاقة الوطنية أمامي" title="البطاقة الوطنية (أمامي)" />` : ''}
            ${d.idBackPhotoUrl ? `<img src="${esc(d.idBackPhotoUrl)}" class="taxi-doc-thumb" alt="البطاقة الوطنية خلفي" title="البطاقة الوطنية (خلفي)" />` : ''}
          </div>
          <div style="display:flex; gap:6px; margin-top:10px; flex-wrap:wrap;">
            ${d.status !== 'approved' ? `<button type="button" class="btn-book taxi-act-btn" data-tact="approve" data-tdid="${esc(d.id)}">موافقة وتفعيل</button>` : ''}
            <button type="button" class="btn-gold taxi-act-btn" data-tact="needs_edit" data-tdid="${esc(d.id)}">طلب تعديل</button>
            <button type="button" class="btn-danger-soft taxi-act-btn" data-tact="reject" data-tdid="${esc(d.id)}">رفض</button>
            <button type="button" class="btn-danger-soft taxi-act-btn" data-tact="delete" data-tdid="${esc(d.id)}">حذف</button>
          </div>
        </div>
      `).join('');
  }

  container.innerHTML = `
    <div class="taxi-admin-subtabs">
      <button type="button" class="atab-btn ${taxiAdminSubTab === 'drivers_pending' ? 'active' : ''}" data-tsub="drivers_pending">الطلبات (${pendingCnt})</button>
      <button type="button" class="atab-btn ${taxiAdminSubTab === 'drivers_approved' ? 'active' : ''}" data-tsub="drivers_approved">المعتمدون (${approvedCnt})</button>
      <button type="button" class="atab-btn ${taxiAdminSubTab === 'rides' ? 'active' : ''}" data-tsub="rides">الرحلات (${rides.length})</button>
      <button type="button" class="atab-btn ${taxiAdminSubTab === 'issues' ? 'active' : ''}" data-tsub="issues">البلاغات (${issues.length})</button>
      <button type="button" class="atab-btn ${taxiAdminSubTab === 'add_driver' ? 'active' : ''}" data-tsub="add_driver">إضافة سائق</button>
      <button type="button" class="atab-btn ${taxiAdminSubTab === 'settings' ? 'active' : ''}" data-tsub="settings">التسعير</button>
      <button type="button" class="atab-btn ${taxiAdminSubTab === 'stats' ? 'active' : ''}" data-tsub="stats">الميدانيون (${fieldCaps.length})</button>
    </div>
    ${bodyHtml}
  `;

  container.querySelectorAll('[data-tsub]').forEach(btn => {
    btn.addEventListener('click', () => { taxiAdminSubTab = btn.dataset.tsub; renderAdminTaxiPanel(container); });
  });
  document.getElementById('taxiClearRidesLogBtn')?.addEventListener('click', async () => {
    const clearable = rides.filter(r => r.status === 'completed' || r.status === 'cancelled');
    if (!clearable.length) { toast('لا توجد رحلات مكتملة أو ملغاة للمحو', 'warn'); return; }
    if (!confirm(`هل أنت متأكد من محو سجل ${clearable.length} رحلة مكتملة/ملغاة؟ (لن تتأثر أي رحلة جارية حالياً)`)) return;
    try {
      await Promise.all(clearable.map(r => deleteDoc(doc(ctx.db, 'taxi_rides', r.id))));
      toast(`تم محو ${clearable.length} رحلة من السجل بنجاح`);
      renderAdminTaxiPanel(container);
    } catch (err) {
      toast('تعذر محو السجل: ' + (err.code || err.message), 'error');
    }
  });
  container.querySelectorAll('.taxi-del-issue-btn').forEach(btn => {
    btn.addEventListener('click', async () => { await deleteDoc(doc(ctx.db, 'taxi_issues', btn.dataset.iid)).catch(() => {}); toast('تم حذف البلاغ'); renderAdminTaxiPanel(container); });
  });
  document.getElementById('taxiAdminConfigForm')?.addEventListener('submit', async ev => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const nextCfg = {
      minFare: Number(fd.get('minFare') || 1500),
      maxFare: Number(fd.get('maxFare') || 35000),
      officialLaunchDate: String(fd.get('officialLaunchDate') || new Date().toISOString().slice(0, 10)),
      updatedAt: serverTimestamp()
    };
    await setDoc(doc(ctx.db, 'taxi_config', 'settings'), nextCfg, { merge: true });
    taxiConfigCache = { ...taxiConfigCache, ...nextCfg };
    toast('تم حفظ جدول التسعير بنجاح');
    renderAdminTaxiPanel(container);
  });
  document.getElementById('taxiAdminAddDriverForm')?.addEventListener('submit', async ev => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const driverPhotoUrl = await compressImg(fd.get('driverPhoto'), 380, 0.68);
    const carPhotoUrl = await compressImg(fd.get('carPhoto'), 640, 0.68);
    const idPhotoUrl = await compressImg(fd.get('idPhoto'), 640, 0.68);
    const idFrontPhotoUrl = await compressImg(fd.get('idFrontPhoto'), 640, 0.68);
    const idBackPhotoUrl = await compressImg(fd.get('idBackPhoto'), 640, 0.68);
    const fy2 = computeFreeYearDates(taxiConfigCache.officialLaunchDate);
    const docId = 'adm_' + Date.now();
    await setDoc(doc(ctx.db, 'taxi_drivers', docId), {
      uid: docId,
      fullName: String(fd.get('fullName') || '').trim(),
      phone: String(fd.get('phone') || '').trim(),
      gov: String(fd.get('gov') || 'البصرة').trim(),
      district: String(fd.get('district') || '').trim(),
      carBrand: String(fd.get('carBrand') || '').trim(),
      carModelYear: String(fd.get('carModelYear') || '').trim(),
      carColor: String(fd.get('carColor') || '').trim(),
      plateNumber: String(fd.get('plateNumber') || '').trim(),
      driverPhotoUrl, carPhotoUrl, idPhotoUrl, idFrontPhotoUrl, idBackPhotoUrl,
      registrationSource: 'admin', delegateUid: null, delegateName: null,
      status: 'approved', isOnline: false,
      freeYearStart: fy2.start, freeYearEnd: fy2.end,
      feeStatus: 'free_first_year', feeStatusLabel: 'مجاني (السنة الأولى)',
      ridesCount: 0, adminNote: '',
      auditLog: [{ action: 'created_approved_by_admin', by: ctx.state.user?.uid || 'admin', at: new Date().toISOString() }],
      createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
    toast('تمت إضافة واعتماد السائق بنجاح');
    taxiAdminSubTab = 'drivers_approved';
    renderAdminTaxiPanel(container);
  });
  container.querySelectorAll('.taxi-fc-act-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.fcid; const act = btn.dataset.fcact;
      if (act === 'delete') { await deleteDoc(doc(ctx.db, 'field_captains', id)); toast('تم حذف طلب الكابتن الميداني'); }
      else {
        const note = (act === 'needs_edit' || act === 'reject') ? (prompt('ملاحظة للكابتن الميداني (اختياري):', '') || '') : '';
        const newStatus = act === 'approve' ? 'approved' : (act === 'needs_edit' ? 'needs_edit' : 'rejected');
        await updateDoc(doc(ctx.db, 'field_captains', id), { status: newStatus, adminNote: note, updatedAt: serverTimestamp() });
        toast('تم تحديث حالة الكابتن الميداني بنجاح');
      }
      renderAdminTaxiPanel(container);
    });
  });
  container.querySelectorAll('.taxi-act-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.tdid; const act = btn.dataset.tact;
      if (act === 'delete') { await deleteDoc(doc(ctx.db, 'taxi_drivers', id)); toast('تم حذف ملف السائق'); }
      else {
        const note = (act === 'needs_edit' || act === 'reject') ? (prompt('ملاحظة للسائق/الكابتن الميداني (اختياري):', '') || '') : '';
        const newStatus = act === 'approve' ? 'approved' : (act === 'needs_edit' ? 'needs_edit' : 'rejected');
        await updateDoc(doc(ctx.db, 'taxi_drivers', id), { status: newStatus, adminNote: note, updatedAt: serverTimestamp() });
        toast('تم تحديث حالة السائق بنجاح');
      }
      renderAdminTaxiPanel(container);
    });
  });
}
