/**
 * HELA BEEK (هلا بيك) — Taxi Module (تكسي هلا بيك) — Phase 1 + Phase 2 + Phase 3
 * Scope: Basra Governorate only | Cash to driver | 0% commission | No Google Maps API key required
 *
 * Phase 1 (preserved):
 *   - Editable Terms & Conditions with versioned acceptance
 *   - Driver registration (self or promoter-assisted) with source tracking
 *   - Separate Driver Login inside #viewTaxi (phone + PBKDF2-SHA256 hashed password)
 *   - Multi-vehicle management per driver with expiry alerts & edit/replacement requests
 *   - Taxi Admin console (strictly for isAdminUser())
 *
 * Phase 2 (preserved):
 *   - Basra areas/landmarks selector + GPS + map links + preliminary fare estimator
 *   - Passenger trip request, sequential dispatch with expanding radius & runTransaction lock
 *   - Shareable live tracking link via taxi_public_tracks (auto-expires on completion/cancel)
 *   - Passenger trip history & real-time onSnapshot updates
 *
 * Phase 3 (added):
 *   - Post-acceptance direct Phone & WhatsApp links (NO in-app chat; hidden before acceptance)
 *   - 5-minute free wait timer on 'arrived' + 'الراكب لم يحضر' (No-Show) button
 *   - Round-trip dual leg confirmation (return_started -> return_reached -> completed)
 *   - Mutual 5-star ratings after trip completion (taxi_ratings; driver rating hidden before acceptance)
 *   - Driver daily/weekly/monthly earnings reports + printable Arabic Monthly PDF export
 */

import {
  collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc,
  serverTimestamp, query, where, runTransaction, onSnapshot, increment
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

const DRIVER_SESSION_KEY = 'halabik_taxi_driver_session_v1';
const PBKDF2_ITERS = 100000;
const FREE_WAIT_SECONDS = 300; // 5 minutes free wait

const DEFAULT_TERMS_TEXT = `1. تعمل خدمة «تكسي هلا بيك» في مرحلتها الأولى داخل محافظة البصرة حصراً.
2. الدفع نقداً ومباشرةً من الراكب إلى السائق، ونسبة العمولة لصالح التطبيق 0%.
3. يلتزم السائق بإدخال بيانات ومستندات صحيحة وسارية المفعول، ولا يُسمح بالعمل إلا بعد موافقة الإدارة.
4. تُستخدم بيانات الموقع فقط لتشغيل الخدمة وأثناء أوقات العمل المعتمدة.
5. تحتفظ الإدارة بحق إيقاف أي حساب أو سيارة مؤقتاً أو نهائياً عند وجود مخالفة أو انتهاء مستند.`;

const DEFAULT_PRICING = {
  baseFare: 1500,
  approxPerKm: 500,
  minFare: 2000,
  roundTripFactor: 1.85,
  note: 'تسعيرة تقديرية مبدئية لحين اعتماد آلية التسعيرة النهائية.'
};

const BASRA_AREAS = [
  { id: 'center', name: 'مركز البصرة', lat: 30.5085, lng: 47.7804 },
  { id: 'ashar', name: 'العشار', lat: 30.5112, lng: 47.8289 },
  { id: 'baradiya', name: 'البراضعية', lat: 30.4944, lng: 47.8266 },
  { id: 'jazair', name: 'الجزائر', lat: 30.5067, lng: 47.8098 },
  { id: 'twaisa', name: 'الطويسة', lat: 30.5150, lng: 47.7980 },
  { id: 'junaina', name: 'الجنينة', lat: 30.5315, lng: 47.8058 },
  { id: 'maaqil', name: 'المعقل', lat: 30.5582, lng: 47.7810 },
  { id: 'jubaila', name: 'الجبيلة', lat: 30.5390, lng: 47.8130 },
  { id: 'hay_hussein', name: 'حي الحسين', lat: 30.5070, lng: 47.7340 },
  { id: 'asmai', name: 'الأصمعي', lat: 30.5200, lng: 47.7520 },
  { id: 'airport', name: 'مطار البصرة الدولي', lat: 30.5491, lng: 47.6621 },
  { id: 'zubair', name: 'الزبير', lat: 30.3910, lng: 47.7010 },
  { id: 'khor_zubair', name: 'خور الزبير', lat: 30.2010, lng: 47.8770 },
  { id: 'abu_khasib', name: 'أبو الخصيب', lat: 30.4530, lng: 47.9710 },
  { id: 'shatt_arab', name: 'شط العرب / التنومة', lat: 30.5250, lng: 47.8550 },
  { id: 'hartha', name: 'الهارثة', lat: 30.6180, lng: 47.7520 },
  { id: 'qurna', name: 'القرنة', lat: 31.0156, lng: 47.4336 },
  { id: 'madina', name: 'المدينة', lat: 30.9460, lng: 47.2740 },
  { id: 'safwan', name: 'سفوان', lat: 30.1110, lng: 47.7080 },
  { id: 'umm_qasr', name: 'أم قصر', lat: 30.0360, lng: 47.9290 },
  { id: 'faw', name: 'الفاو', lat: 29.9742, lng: 48.4730 }
];

const DISPATCH_RADII_KM = [5, 10, 20, 999];

const TRIP_STEPS_ONE_WAY = [
  { key: 'searching', label: 'بحث' },
  { key: 'accepted', label: 'قبول' },
  { key: 'arrived', label: 'وصل السائق' },
  { key: 'started', label: 'انطلاق' },
  { key: 'destination_reached', label: 'وصول' },
  { key: 'completed', label: 'مكتملة' }
];

const TRIP_STEPS_ROUND = [
  { key: 'searching', label: 'بحث' },
  { key: 'accepted', label: 'قبول' },
  { key: 'arrived', label: 'وصل' },
  { key: 'started', label: 'ذهاب' },
  { key: 'destination_reached', label: 'وصول 1' },
  { key: 'return_started', label: 'عودة' },
  { key: 'return_reached', label: 'وصول 2' },
  { key: 'completed', label: 'مكتملة' }
];

const TRIP_STATUS_LABELS = {
  searching: { label: 'جاري البحث عن سائق', cls: 'taxi-badge-warn' },
  accepted: { label: 'تم قبول الطلب — السائق في الطريق', cls: 'taxi-badge-ok' },
  arrived: { label: 'وصل السائق إلى موقع الانطلاق', cls: 'taxi-badge-ok' },
  started: { label: 'بدأت الرحلة', cls: 'taxi-badge-ok' },
  destination_reached: { label: 'وصلت إلى الوجهة الأولى — بانتظار التأكيد', cls: 'taxi-badge-warn' },
  return_started: { label: 'بدأت رحلة العودة', cls: 'taxi-badge-ok' },
  return_reached: { label: 'الوصول لنقطة العودة — بانتظار التأكيد', cls: 'taxi-badge-warn' },
  completed: { label: 'مكتملة', cls: 'taxi-badge-ok' },
  cancelled: { label: 'ملغاة', cls: 'taxi-badge-red' }
};

let ctx = null;
let unsubPassengerTrip = null;
let unsubDriverTrips = null;
let unsubPublicTrack = null;
let waitTimerInterval = null;

const taxiState = {
  subTab: 'passenger', // passenger | driver | admin
  terms: { version: 1, content: DEFAULT_TERMS_TEXT, updatedAt: null },
  serviceStatus: { active: true, pauseMessage: '' },
  pricing: { ...DEFAULT_PRICING },
  passengerAcceptedVer: 0,

  tripDraft: {
    pickupAreaId: 'center',
    pickupLat: null,
    pickupLng: null,
    pickupNote: '',
    destAreaId: 'ashar',
    destNote: '',
    passengers: 1,
    tripType: 'one_way',
    notes: ''
  },
  passengerActiveTrip: null,
  passengerHistory: [],
  passengerRatedIds: {}, // tripId -> true

  driverSession: null,
  driverRecord: null,
  driverVehicles: [],
  driverOfferedTrips: [],
  driverActiveTrip: null,
  driverCompletedTrips: [],
  driverRatedIds: {}, // tripId -> true
  driverMode: 'login',
  earningsRange: 'month', // day | week | month

  trackParams: null,
  trackData: null,

  adminDrivers: [],
  adminVehicles: [],
  adminRequests: [],
  adminTrips: [],

  loading: false,
  listenersReadyFor: ''
};

// ---------------- Utility Helpers ----------------
function normPhone(val) {
  return String(val || '').replace(/[^\d+]/g, '').trim();
}

function toWhatsAppUrl(phone, text = '') {
  let p = String(phone || '').replace(/[^\d]/g, '');
  if (!p) return '';
  if (p.startsWith('07') && p.length === 11) p = '964' + p.slice(1);
  else if (p.startsWith('00')) p = p.slice(2);
  return `https://wa.me/${p}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
}

function bytesToB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function b64ToBytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function randomToken(bytesLen = 16) {
  const arr = crypto.getRandomValues(new Uint8Array(bytesLen));
  return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
}

async function hashDriverPassword(password, saltB64 = null) {
  const salt = saltB64 ? b64ToBytes(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const keyMat = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(String(password)), 'PBKDF2', false, ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERS, hash: 'SHA-256' }, keyMat, 256
  );
  return { salt: bytesToB64(salt), hash: bytesToB64(new Uint8Array(bits)) };
}

function saveDriverSessionLocal(sess) {
  try {
    if (sess) localStorage.setItem(DRIVER_SESSION_KEY, JSON.stringify(sess));
    else localStorage.removeItem(DRIVER_SESSION_KEY);
  } catch (_) {}
}

function loadDriverSessionLocal() {
  try {
    const raw = localStorage.getItem(DRIVER_SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) { return null; }
}

function getDaysUntil(dateStr) {
  if (!dateStr) return null;
  const target = new Date(dateStr + 'T23:59:59');
  if (Number.isNaN(target.getTime())) return null;
  return Math.ceil((target.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
}

function getExpiryBadgeHtml(dateStr, label) {
  if (!dateStr) return '';
  const days = getDaysUntil(dateStr);
  if (days === null) return '';
  if (days < 0) return `<span class="taxi-badge taxi-badge-red">${ctx.escapeHtml(label)}: منتهي (${ctx.escapeHtml(dateStr)})</span>`;
  if (days <= 30) return `<span class="taxi-badge taxi-badge-warn">${ctx.escapeHtml(label)}: ينتهي خلال ${days} يوم</span>`;
  return `<span class="taxi-badge taxi-badge-ok">${ctx.escapeHtml(label)}: سارٍ حتى ${ctx.escapeHtml(dateStr)}</span>`;
}

function isDocExpired(v) {
  const dates = [v?.registrationExpiry, v?.insuranceExpiry];
  return dates.some(ds => {
    const d = getDaysUntil(ds);
    return d !== null && d < 0;
  });
}

function haversineKm(lat1, lng1, lat2, lng2) {
  if ([lat1, lng1, lat2, lng2].some(x => typeof x !== 'number' || Number.isNaN(x))) return null;
  const toRad = d => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 10) / 10;
}

function getAreaById(id) {
  return BASRA_AREAS.find(a => a.id === id) || BASRA_AREAS[0];
}

function calculateEstimate(pickupLat, pickupLng, destLat, destLng, tripType = 'one_way') {
  const dist = haversineKm(pickupLat, pickupLng, destLat, destLng);
  const km = dist !== null ? Math.max(dist, 0.5) : 3;
  const p = taxiState.pricing || DEFAULT_PRICING;
  let fare = Number(p.baseFare || 1500) + Math.round(km * Number(p.approxPerKm || 500));
  if (fare < Number(p.minFare || 2000)) fare = Number(p.minFare || 2000);
  if (tripType === 'round_trip') fare = Math.round(fare * Number(p.roundTripFactor || 1.85));
  fare = Math.round(fare / 250) * 250;
  return { km: dist !== null ? dist : km, fare };
}

function makeMapsPointUrl(lat, lng) {
  if (typeof lat !== 'number' || typeof lng !== 'number') return 'https://www.google.com/maps/search/Basra+Iraq';
  return `https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
}

function makeMapsRouteUrl(pLat, pLng, dLat, dLng) {
  if ([pLat, pLng, dLat, dLng].some(x => typeof x !== 'number')) return 'https://www.google.com/maps/search/Basra+Iraq';
  return `https://www.google.com/maps/dir/?api=1&origin=${pLat.toFixed(6)},${pLng.toFixed(6)}&destination=${dLat.toFixed(6)},${dLng.toFixed(6)}`;
}

function makeTrackingShareUrl(tripId, shareToken) {
  const base = window.location.origin + window.location.pathname;
  return `${base}?taxiTrack=${encodeURIComponent(tripId)}&t=${encodeURIComponent(shareToken)}`;
}

function tsToDate(ts) {
  if (!ts) return null;
  if (typeof ts?.toDate === 'function') return ts.toDate();
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatDateTimeAr(ts) {
  const d = tsToDate(ts);
  if (!d) return '';
  try {
    return d.toLocaleString('ar-IQ', { dateStyle: 'short', timeStyle: 'short' });
  } catch (_) { return ''; }
}

function formatTimerMMSS(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function getWaitElapsedSeconds(trip) {
  const ms = Number(trip?.arrivedAtMs || 0);
  if (ms > 0) return Math.floor((Date.now() - ms) / 1000);
  const d = tsToDate(trip?.arrivedAt);
  if (d) return Math.floor((Date.now() - d.getTime()) / 1000);
  return 0;
}

function getCurrentGps() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('تحديد الموقع الجغرافي غير مدعوم في هذا الجهاز'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      pos => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => reject(new Error('يرجى السماح بالوصول إلى الموقع الجغرافي أو اختيار المنطقة يدوياً')),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
    );
  });
}

function clearWaitTimer() {
  if (waitTimerInterval) {
    clearInterval(waitTimerInterval);
    waitTimerInterval = null;
  }
}

function cleanupListeners() {
  clearWaitTimer();
  if (unsubPassengerTrip) { unsubPassengerTrip(); unsubPassengerTrip = null; }
  if (unsubDriverTrips) { unsubDriverTrips(); unsubDriverTrips = null; }
  if (unsubPublicTrack) { unsubPublicTrack(); unsubPublicTrack = null; }
}

function startWaitTimerIfNeeded() {
  clearWaitTimer();
  const hasArrived =
    (taxiState.subTab === 'passenger' && taxiState.passengerActiveTrip?.status === 'arrived') ||
    (taxiState.subTab === 'driver' && taxiState.driverActiveTrip?.status === 'arrived');
  if (!hasArrived) return;

  waitTimerInterval = setInterval(() => {
    const trip = taxiState.subTab === 'driver' ? taxiState.driverActiveTrip : taxiState.passengerActiveTrip;
    if (!trip || trip.status !== 'arrived') {
      clearWaitTimer();
      return;
    }
    const elapsed = getWaitElapsedSeconds(trip);
    const remaining = FREE_WAIT_SECONDS - elapsed;
    const el = document.getElementById('taxiWaitTimerValue');
    if (el) {
      if (remaining > 0) {
        el.textContent = `مهلة الانتظار المجانية المتبقية: ${formatTimerMMSS(remaining)}`;
        el.className = 'taxi-wait-box';
      } else {
        el.textContent = `انتهت مهلة الانتظار المجانية (5 دقائق) — مضى ${formatTimerMMSS(elapsed)}`;
        el.className = 'taxi-wait-box expired';
      }
    }
    const noShowBtn = document.getElementById('drvNoShowBtn');
    if (noShowBtn) {
      noShowBtn.disabled = remaining > 0;
      if (remaining <= 0) {
        noShowBtn.textContent = 'الراكب لم يحضر (إلغاء بعد الانتظار)';
      }
    }
  }, 1000);
}

// ---------------- Data Loading & Listeners ----------------
async function loadTaxiBasics() {
  if (!ctx?.db) return;
  try {
    const [termsSnap, statusSnap, priceSnap] = await Promise.all([
      getDoc(doc(ctx.db, 'taxi_config', 'terms')).catch(() => null),
      getDoc(doc(ctx.db, 'taxi_config', 'service_status')).catch(() => null),
      getDoc(doc(ctx.db, 'taxi_config', 'pricing')).catch(() => null)
    ]);
    if (termsSnap && termsSnap.exists()) {
      taxiState.terms = { version: 1, content: DEFAULT_TERMS_TEXT, ...termsSnap.data() };
    }
    if (statusSnap && statusSnap.exists()) {
      taxiState.serviceStatus = { active: true, pauseMessage: '', ...statusSnap.data() };
    }
    if (priceSnap && priceSnap.exists()) {
      taxiState.pricing = { ...DEFAULT_PRICING, ...priceSnap.data() };
    }
    const uid = ctx.state.user?.uid;
    if (uid) {
      const accSnap = await getDoc(doc(ctx.db, 'taxi_terms_acceptances', `${uid}_passenger_v${taxiState.terms.version || 1}`)).catch(() => null);
      taxiState.passengerAcceptedVer = accSnap && accSnap.exists() ? (taxiState.terms.version || 1) : 0;
    }
  } catch (_) {}
}

async function loadDriverData() {
  const sess = taxiState.driverSession;
  if (!sess?.driverId || !ctx?.db) {
    taxiState.driverRecord = null;
    taxiState.driverVehicles = [];
    taxiState.driverCompletedTrips = [];
    return;
  }
  try {
    const [dSnap, vSnap, ctSnap] = await Promise.all([
      getDoc(doc(ctx.db, 'taxi_drivers', sess.driverId)).catch(() => null),
      getDocs(query(collection(ctx.db, 'taxi_vehicles'), where('driverId', '==', sess.driverId))).catch(() => null),
      getDocs(query(collection(ctx.db, 'taxi_trips'), where('driverId', '==', sess.driverId))).catch(() => null)
    ]);
    taxiState.driverRecord = dSnap && dSnap.exists() ? { id: dSnap.id, ...dSnap.data() } : null;
    taxiState.driverVehicles = vSnap ? vSnap.docs.map(x => ({ id: x.id, ...x.data() })) : [];
    taxiState.driverCompletedTrips = ctSnap
      ? ctSnap.docs.map(x => ({ id: x.id, ...x.data() }))
          .filter(t => t.status === 'completed')
          .sort((a, b) => (b.completedAt?.seconds || b.createdAt?.seconds || 0) - (a.completedAt?.seconds || a.createdAt?.seconds || 0))
      : [];
    if (!taxiState.driverRecord) {
      taxiState.driverSession = null;
      saveDriverSessionLocal(null);
    }
  } catch (_) {}
}

function attachPassengerTripListener() {
  if (unsubPassengerTrip) { unsubPassengerTrip(); unsubPassengerTrip = null; }
  const uid = ctx?.state.user?.uid;
  if (!uid || !ctx?.db) {
    taxiState.passengerActiveTrip = null;
    taxiState.passengerHistory = [];
    return;
  }
  const qTrips = query(collection(ctx.db, 'taxi_trips'), where('passengerUid', '==', uid));
  unsubPassengerTrip = onSnapshot(qTrips, snap => {
    const all = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
    taxiState.passengerActiveTrip = all.find(t => !['completed', 'cancelled'].includes(t.status)) || null;
    taxiState.passengerHistory = all.filter(t => ['completed', 'cancelled'].includes(t.status));
    if (taxiState.subTab === 'passenger' && !taxiState.trackParams) {
      renderTaxiModuleOnly();
    }
  }, () => {});
}

function attachDriverTripsListener() {
  if (unsubDriverTrips) { unsubDriverTrips(); unsubDriverTrips = null; }
  const dId = taxiState.driverSession?.driverId;
  if (!dId || !ctx?.db) {
    taxiState.driverOfferedTrips = [];
    taxiState.driverActiveTrip = null;
    return;
  }
  const qAll = query(collection(ctx.db, 'taxi_trips'), where('status', 'in', [
    'searching', 'accepted', 'arrived', 'started', 'destination_reached', 'return_started', 'return_reached'
  ]));
  unsubDriverTrips = onSnapshot(qAll, snap => {
    const rows = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
    taxiState.driverActiveTrip = rows.find(t => t.driverId === dId && t.status !== 'searching') || null;
    const isOnline = Boolean(taxiState.driverRecord?.isOnline);
    const activeVeh = taxiState.driverVehicles.find(v => v.id === taxiState.driverRecord?.activeVehicleId);
    const vehCap = Number(activeVeh?.capacity || 4);
    taxiState.driverOfferedTrips = (!isOnline || taxiState.driverActiveTrip) ? [] : rows.filter(t => {
      if (t.status !== 'searching') return false;
      if ((t.declinedDriverIds || []).includes(dId)) return false;
      if (Number(t.passengers || 1) > vehCap) return false;
      return t.offeredDriverId === dId || t.openToAllOnline === true;
    });
    if (taxiState.subTab === 'driver' && !taxiState.trackParams) {
      renderTaxiModuleOnly();
    }
  }, () => {});
}

function attachPublicTrackListener() {
  if (unsubPublicTrack) { unsubPublicTrack(); unsubPublicTrack = null; }
  if (!taxiState.trackParams?.tripId || !ctx?.db) return;
  const trackId = taxiState.trackParams.tripId;
  unsubPublicTrack = onSnapshot(doc(ctx.db, 'taxi_public_tracks', trackId), snap => {
    if (!snap.exists()) {
      taxiState.trackData = { notFound: true };
    } else {
      const data = snap.data();
      if (data.shareToken !== taxiState.trackParams.token) {
        taxiState.trackData = { invalidToken: true };
      } else {
        taxiState.trackData = { id: snap.id, ...data };
      }
    }
    renderTaxiModuleOnly();
  }, () => {
    taxiState.trackData = { notFound: true };
    renderTaxiModuleOnly();
  });
}

async function loadAdminTaxiData() {
  if (!ctx?.isAdminUser?.()) return;
  try {
    const [dSnap, vSnap, rSnap, tSnap] = await Promise.all([
      getDocs(collection(ctx.db, 'taxi_drivers')).catch(() => null),
      getDocs(collection(ctx.db, 'taxi_vehicles')).catch(() => null),
      getDocs(collection(ctx.db, 'taxi_requests')).catch(() => null),
      getDocs(collection(ctx.db, 'taxi_trips')).catch(() => null)
    ]);
    taxiState.adminDrivers = dSnap ? dSnap.docs.map(x => ({ id: x.id, ...x.data() })) : [];
    taxiState.adminVehicles = vSnap ? vSnap.docs.map(x => ({ id: x.id, ...x.data() })) : [];
    taxiState.adminRequests = rSnap ? rSnap.docs.map(x => ({ id: x.id, ...x.data() })) : [];
    taxiState.adminTrips = tSnap ? tSnap.docs.map(x => ({ id: x.id, ...x.data() }))
      .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)) : [];
  } catch (_) {}
}

async function syncPublicTrack(tripId, updates) {
  try {
    await updateDoc(doc(ctx.db, 'taxi_public_tracks', tripId), {
      ...updates,
      updatedAt: serverTimestamp()
    });
  } catch (_) {}
}

function getRoot() {
  return document.getElementById('taxiModuleRoot');
}

// ---------------- Public Init & Render ----------------
export function initTaxiModule(deps) {
  ctx = deps;
  taxiState.driverSession = loadDriverSessionLocal();
  try {
    const params = new URLSearchParams(window.location.search);
    const tId = params.get('taxiTrack');
    const tok = params.get('t');
    if (tId && tok) {
      taxiState.trackParams = { tripId: tId, token: tok };
      setTimeout(() => {
        document.querySelector('[data-tab="viewTaxi"]')?.click();
      }, 600);
    }
  } catch (_) {}
}

export async function renderTaxiModule() {
  const root = getRoot();
  if (!root || !ctx) return;

  if (!taxiState.loading) {
    taxiState.loading = true;
    await loadTaxiBasics();
    if (taxiState.driverSession) await loadDriverData();
    if (taxiState.subTab === 'admin' && ctx.isAdminUser()) await loadAdminTaxiData();
    const listenerKey = `${ctx.state.user?.uid || ''}|${taxiState.driverSession?.driverId || ''}|${taxiState.trackParams?.tripId || ''}`;
    if (taxiState.listenersReadyFor !== listenerKey) {
      taxiState.listenersReadyFor = listenerKey;
      attachPassengerTripListener();
      attachDriverTripsListener();
      attachPublicTrackListener();
    }
    taxiState.loading = false;
  }

  renderTaxiModuleOnly();
}

function renderTaxiModuleOnly() {
  const root = getRoot();
  if (!root || !ctx) return;
  const esc = ctx.escapeHtml;

  if (taxiState.trackParams) {
    root.innerHTML = renderTrackingView(esc);
    root.querySelector('#taxiCloseTrackBtn')?.addEventListener('click', () => {
      taxiState.trackParams = null;
      taxiState.trackData = null;
      if (unsubPublicTrack) { unsubPublicTrack(); unsubPublicTrack = null; }
      try {
        window.history.replaceState({}, document.title, window.location.origin + window.location.pathname);
      } catch (_) {}
      renderTaxiModule();
    });
    return;
  }

  const isAdmin = Boolean(ctx.isAdminUser?.());
  if (taxiState.subTab === 'admin' && !isAdmin) taxiState.subTab = 'passenger';

  let bodyHtml = '';
  if (taxiState.subTab === 'passenger') bodyHtml = renderPassengerPane(esc);
  else if (taxiState.subTab === 'driver') bodyHtml = renderDriverPane(esc);
  else if (taxiState.subTab === 'admin' && isAdmin) bodyHtml = renderAdminPane(esc);

  root.innerHTML = `
    <div class="page-head" style="margin-bottom:10px;">
      <h2>تكسي هلا بيك</h2>
      <span class="pill-badge">${taxiState.serviceStatus.active ? 'البصرة • عمولة 0%' : 'متوقف مؤقتاً'}</span>
    </div>
    ${!taxiState.serviceStatus.active ? `
      <div class="taxi-alert-box">
        <strong>الخدمة متوقفة مؤقتاً</strong>
        <div>${esc(taxiState.serviceStatus.pauseMessage || 'يتم إجراء صيانة أو تحديث حالياً. الرحلات النشطة مستمرة حتى اكتمالها.')}</div>
      </div>
    ` : ''}
    <div class="taxi-subnav">
      <button type="button" data-taxi-tab="passenger" class="taxi-sub-btn ${taxiState.subTab === 'passenger' ? 'active' : ''}">الراكب</button>
      <button type="button" data-taxi-tab="driver" class="taxi-sub-btn ${taxiState.subTab === 'driver' ? 'active' : ''}">السائق</button>
      ${isAdmin ? `<button type="button" data-taxi-tab="admin" class="taxi-sub-btn ${taxiState.subTab === 'admin' ? 'active' : ''}">إدارة التكسي</button>` : ''}
    </div>
    <div id="taxiPaneContent">${bodyHtml}</div>
  `;

  root.querySelectorAll('[data-taxi-tab]').forEach(btn => {
    btn.addEventListener('click', async () => {
      taxiState.subTab = btn.dataset.taxiTab;
      if (taxiState.subTab === 'driver' && taxiState.driverSession) {
        await loadDriverData();
        attachDriverTripsListener();
      }
      if (taxiState.subTab === 'admin' && isAdmin) await loadAdminTaxiData();
      renderTaxiModuleOnly();
    });
  });

  bindTaxiPaneEvents(root);
  startWaitTimerIfNeeded();
}

// ---------------- Shared Step Progress & Contact Buttons ----------------
function renderStepsBar(trip) {
  const status = trip.status;
  if (status === 'cancelled') {
    return `<div class="taxi-alert-mini" style="text-align:center;">تم إلغاء هذه الرحلة${trip.cancelReason ? `: ${ctx.escapeHtml(trip.cancelReason)}` : ''}</div>`;
  }
  const steps = trip.tripType === 'round_trip' ? TRIP_STEPS_ROUND : TRIP_STEPS_ONE_WAY;
  const curIdx = steps.findIndex(s => s.key === status);
  return `
    <div class="taxi-steps">
      ${steps.map((s, idx) => `
        <div class="taxi-step ${idx < curIdx ? 'done' : idx === curIdx ? 'active' : ''}">
          <span class="taxi-step-dot"></span>
          <span class="taxi-step-txt">${s.label}</span>
        </div>
      `).join('')}
    </div>
  `;
}

function renderPostAcceptanceContact(phone, label, esc) {
  const clean = normPhone(phone);
  if (!clean) return '';
  const wa = toWhatsAppUrl(clean, 'مرحباً، بخصوص رحلة تكسي هلا بيك');
  return `
    <div class="taxi-contact-row">
      <a href="tel:${esc(clean)}" class="btn-book" style="flex:1; text-align:center; text-decoration:none; font-size:12px;">اتصال بـ${esc(label)}</a>
      ${wa ? `<a href="${esc(wa)}" target="_blank" rel="noopener" class="btn-gold" style="flex:1; text-align:center; text-decoration:none; font-size:12px;">واتساب ${esc(label)}</a>` : ''}
    </div>
  `;
}

// ---------------- Tracking View ----------------
function renderTrackingView(esc) {
  const td = taxiState.trackData;
  if (!td) return `<div class="card-box" style="text-align:center;"><p class="hint-text">جاري تحميل بيانات تتبع الرحلة...</p></div>`;
  if (td.notFound || td.invalidToken) {
    return `
      <div class="card-box">
        <h3 class="section-title" style="margin-top:0;">رابط التتبع غير صالح</h3>
        <p class="hint-text">هذا الرابط غير موجود أو غير مصرح به.</p>
        <button id="taxiCloseTrackBtn" type="button" class="btn-primary full-w">العودة إلى تكسي هلا بيك</button>
      </div>
    `;
  }
  const expired = td.expired || ['completed', 'cancelled'].includes(td.status);
  if (expired) {
    return `
      <div class="card-box">
        <h3 class="section-title" style="margin-top:0;">انتهت صلاحية رابط التتبع</h3>
        <p class="hint-text">انتهت هذه الرحلة (${esc(TRIP_STATUS_LABELS[td.status]?.label || td.status)}) وتم إيقاف رابط التتبع تلقائياً حفاظاً على خصوصية الراكب والسائق.</p>
        <button id="taxiCloseTrackBtn" type="button" class="btn-primary full-w">العودة إلى تكسي هلا بيك</button>
      </div>
    `;
  }
  const st = TRIP_STATUS_LABELS[td.status] || TRIP_STATUS_LABELS.searching;
  return `
    <div class="card-box">
      <div class="page-head" style="margin-bottom:6px;">
        <h3 class="section-title" style="margin:0;">تتبع رحلة مباشرة — البصرة</h3>
        <span class="taxi-badge ${st.cls}">${esc(st.label)}</span>
      </div>
      ${renderStepsBar(td)}
      <div class="taxi-track-info">
        <div><strong>من:</strong> ${esc(td.pickupLabel || '-')}</div>
        <div><strong>إلى:</strong> ${esc(td.destLabel || '-')}</div>
        ${td.driverName ? `<div><strong>السائق:</strong> ${esc(td.driverName)}</div>` : ''}
        ${td.vehicleLabel ? `<div><strong>السيارة:</strong> ${esc(td.vehicleLabel)} • لوحة: ${esc(td.plateNumber || '-')}</div>` : ''}
      </div>
      <a class="btn-secondary full-w" style="display:block; text-align:center; text-decoration:none; margin-top:10px;" target="_blank" rel="noopener" href="${esc(makeMapsRouteUrl(td.pickupLat, td.pickupLng, td.destLat, td.destLng))}">عرض المسار على الخريطة</a>
      <button id="taxiCloseTrackBtn" type="button" class="btn-primary full-w" style="margin-top:8px;">إغلاق التتبع والعودة</button>
    </div>
  `;
}

// ---------------- Passenger Pane ----------------
function renderPassengerPane(esc) {
  const curVer = Number(taxiState.terms.version || 1);
  if (taxiState.passengerAcceptedVer < curVer) {
    return `
      <div class="card-box">
        <h3 class="section-title" style="margin-top:0;">الشروط والتعليمات (الإصدار ${curVer})</h3>
        <div class="taxi-terms-box">${esc(taxiState.terms.content || DEFAULT_TERMS_TEXT).replace(/\n/g, '<br/>')}</div>
        <button id="taxiAcceptPassengerTermsBtn" type="button" class="btn-primary full-w" style="margin-top:10px;">
          أوافق على الشروط والتعليمات والمتابعة
        </button>
      </div>
    `;
  }
  const active = taxiState.passengerActiveTrip;
  const activeHtml = active ? renderPassengerActiveTripCard(active, esc) : renderPassengerRequestForm(esc);
  return `${activeHtml}${renderPassengerHistoryCard(esc)}`;
}

function renderPassengerRequestForm(esc) {
  if (!taxiState.serviceStatus.active) {
    return `
      <div class="card-box">
        <h3 class="section-title" style="margin-top:0;">طلب رحلة غير متاح حالياً</h3>
        <p class="hint-text">خدمة «تكسي هلا بيك» متوقفة مؤقتاً من قبل الإدارة. يرجى المحاولة لاحقاً.</p>
      </div>
    `;
  }
  const d = taxiState.tripDraft;
  const pArea = getAreaById(d.pickupAreaId);
  const destArea = getAreaById(d.destAreaId);
  const useLat = typeof d.pickupLat === 'number' ? d.pickupLat : pArea.lat;
  const useLng = typeof d.pickupLng === 'number' ? d.pickupLng : pArea.lng;
  const est = calculateEstimate(useLat, useLng, destArea.lat, destArea.lng, d.tripType);
  const areaOptions = selId => BASRA_AREAS.map(a =>
    `<option value="${a.id}" ${a.id === selId ? 'selected' : ''}>${esc(a.name)}</option>`
  ).join('');

  return `
    <div class="card-box">
      <div class="page-head" style="margin-bottom:8px;">
        <h3 class="section-title" style="margin:0;">طلب رحلة داخل البصرة</h3>
        <span class="taxi-badge taxi-badge-ok">عمولة 0%</span>
      </div>
      <form id="taxiRequestTripForm" class="form-stack">
        <label class="taxi-lbl">موقع الانطلاق *</label>
        <div style="display:flex; gap:6px;">
          <select id="tpPickupArea" style="flex:1;">${areaOptions(d.pickupAreaId)}</select>
          <button id="tpUseGpsBtn" type="button" class="btn-secondary" style="white-space:nowrap; font-size:11.5px; padding:0 10px;">موقعي (GPS)</button>
        </div>
        ${typeof d.pickupLat === 'number' ? `<div class="taxi-badge taxi-badge-ok" style="align-self:flex-start;">تم تحديد إحداثيات GPS: ${d.pickupLat.toFixed(4)}, ${d.pickupLng.toFixed(4)}</div>` : ''}
        <input id="tpPickupNote" type="text" value="${esc(d.pickupNote)}" placeholder="نقطة دالة للانطلاق (مثال: قرب مستشفى الصدر / شارع الجزائر)" />

        <label class="taxi-lbl">الوجهة *</label>
        <select id="tpDestArea">${areaOptions(d.destAreaId)}</select>
        <input id="tpDestNote" type="text" value="${esc(d.destNote)}" placeholder="نقطة دالة للوجهة (مثال: مول البصرة تايمز سكوير)" />

        <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
          <div>
            <label class="taxi-lbl" style="display:block; margin-bottom:4px;">عدد الركاب</label>
            <select id="tpPassengers">
              ${[1, 2, 3, 4, 5, 6, 7, 8].map(n => `<option value="${n}" ${Number(d.passengers) === n ? 'selected' : ''}>${n} ${n === 1 ? 'راكب' : 'ركاب'}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="taxi-lbl" style="display:block; margin-bottom:4px;">نوع الرحلة</label>
            <select id="tpTripType">
              <option value="one_way" ${d.tripType === 'one_way' ? 'selected' : ''}>ذهاب فقط</option>
              <option value="round_trip" ${d.tripType === 'round_trip' ? 'selected' : ''}>ذهاب وعودة</option>
            </select>
          </div>
        </div>

        <input id="tpNotes" type="text" value="${esc(d.notes)}" placeholder="ملاحظات إضافية للسائق (اختياري)" />

        <div class="taxi-fare-box">
          <div class="taxi-fare-row">
            <span>المسافة التقريبية (خط مستقيم):</span>
            <strong>${est.km} كم</strong>
          </div>
          <div class="taxi-fare-row">
            <span>الأجرة التقديرية:</span>
            <strong class="taxi-fare-val">${est.fare.toLocaleString()} د.ع</strong>
          </div>
          <div class="taxi-fare-sub">
            الدفع نقداً للسائق مباشرةً • بدون رسوم خدمة إضافية • ${esc(taxiState.pricing.note || DEFAULT_PRICING.note)}
          </div>
        </div>

        <a class="taxi-map-link" target="_blank" rel="noopener" href="${esc(makeMapsRouteUrl(useLat, useLng, destArea.lat, destArea.lng))}">
          معاينة المسار على الخريطة قبل الطلب ↗
        </a>

        <button id="tpSubmitTripBtn" type="submit" class="btn-primary full-w">تأكيد وطلب تكسي الآن</button>
      </form>
    </div>
  `;
}

function renderPassengerActiveTripCard(t, esc) {
  const st = TRIP_STATUS_LABELS[t.status] || TRIP_STATUS_LABELS.searching;
  const shareUrl = t.shareToken ? makeTrackingShareUrl(t.id, t.shareToken) : '';
  const destLocked = ['started', 'destination_reached', 'return_started', 'return_reached', 'completed'].includes(t.status);
  const showDriverDetails = ['accepted', 'arrived', 'started', 'destination_reached', 'return_started', 'return_reached'].includes(t.status);
  const elapsed = t.status === 'arrived' ? getWaitElapsedSeconds(t) : 0;
  const remaining = FREE_WAIT_SECONDS - elapsed;

  return `
    <div class="card-box taxi-active-card">
      <div class="page-head" style="margin-bottom:6px;">
        <h3 class="section-title" style="margin:0;">رحلتك الحالية</h3>
        <span class="taxi-badge ${st.cls}">${esc(st.label)}</span>
      </div>
      ${renderStepsBar(t)}
      ${t.status === 'arrived' ? `
        <div id="taxiWaitTimerValue" class="taxi-wait-box ${remaining <= 0 ? 'expired' : ''}">
          ${remaining > 0 ? `مهلة الانتظار المجانية المتبقية: ${formatTimerMMSS(remaining)}` : `انتهت مهلة الانتظار المجانية (5 دقائق) — مضى ${formatTimerMMSS(elapsed)}`}
        </div>
      ` : ''}
      <div class="taxi-track-info">
        <div><strong>من:</strong> ${esc(t.pickupLabel || '-')} ${t.pickupNote ? `— ${esc(t.pickupNote)}` : ''}</div>
        <div><strong>إلى:</strong> ${esc(t.destLabel || '-')} ${t.destNote ? `— ${esc(t.destNote)}` : ''} ${destLocked ? '<span class="taxi-badge taxi-badge-warn">الوجهة مقفولة</span>' : ''}</div>
        <div><strong>الركاب:</strong> ${esc(t.passengers || 1)} • <strong>النوع:</strong> ${t.tripType === 'round_trip' ? 'ذهاب وعودة' : 'ذهاب فقط'}</div>
        <div><strong>الأجرة التقديرية:</strong> <strong style="color:#0b6665;">${Number(t.estimatedFare || 0).toLocaleString()} د.ع</strong> (نقداً للسائق)</div>
        ${t.status === 'searching' ? `<div class="hint-text" style="margin:4px 0;">نطاق البحث الحالي: <strong>${t.openToAllOnline ? 'كامل محافظة البصرة' : `${t.dispatchRadiusKm || 5} كم`}</strong>${t.offeredDriverName ? ` • جارٍ عرض الطلب على سائق` : ' • بانتظار توفر سائق متصل'}</div>` : ''}
        ${showDriverDetails && t.driverName ? `
          <div class="taxi-driver-strip">
            <div><strong>السائق:</strong> ${esc(t.driverName)} ${Number(t.driverRatingCount || 0) > 0 ? `<span class="taxi-badge taxi-badge-ok">★ ${Number(t.driverRatingAvg || 0).toFixed(1)} (${t.driverRatingCount})</span>` : '<span class="taxi-badge taxi-badge-warn">سائق جديد</span>'}</div>
            <div><strong>السيارة:</strong> ${esc(t.vehicleLabel || '-')} • <strong>اللوحة:</strong> ${esc(t.plateNumber || '-')}</div>
          </div>
          ${renderPostAcceptanceContact(t.driverPhone, 'السائق', esc)}
        ` : ''}
      </div>

      <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:10px;">
        ${shareUrl ? `<button id="tpCopyTrackBtn" type="button" data-url="${esc(shareUrl)}" class="btn-gold" style="flex:1; font-size:12px;">نسخ رابط التتبع المباشر</button>` : ''}
        <a class="btn-secondary" style="flex:1; text-align:center; text-decoration:none; font-size:12px;" target="_blank" rel="noopener" href="${esc(makeMapsRouteUrl(t.pickupLat, t.pickupLng, t.destLat, t.destLng))}">فتح المسار بالخريطة</a>
      </div>

      <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:8px;">
        ${(t.tripType !== 'round_trip' && t.status === 'destination_reached') ? `<button id="tpConfirmDoneBtn" type="button" data-tid="${esc(t.id)}" class="btn-book full-w">تأكيد الوصول واكتمال الرحلة</button>` : ''}
        ${(t.tripType === 'round_trip' && t.status === 'destination_reached') ? `<div class="hint-text" style="width:100%; text-align:center;">وصلتم للوجهة الأولى — سيبدأ السائق رحلة العودة عندما تكونون جاهزين.</div>` : ''}
        ${(t.tripType === 'round_trip' && t.status === 'return_reached') ? `<button id="tpConfirmDoneBtn" type="button" data-tid="${esc(t.id)}" class="btn-book full-w">تأكيد نهاية رحلة العودة واكتمال الرحلة</button>` : ''}
        ${['searching', 'accepted', 'arrived'].includes(t.status) ? `<button id="tpCancelTripBtn" type="button" data-tid="${esc(t.id)}" class="btn-danger-soft full-w">إلغاء الرحلة</button>` : ''}
      </div>
    </div>
  `;
}

function renderPassengerHistoryCard(esc) {
  const list = taxiState.passengerHistory || [];
  return `
    <div class="card-box">
      <div class="page-head" style="margin-bottom:8px;">
        <h3 class="section-title" style="margin:0;">سجل رحلاتي</h3>
        <span class="pill-badge">${list.length}</span>
      </div>
      ${list.length === 0 ? `<div class="hint-text">لا توجد رحلات سابقة بعد.</div>` : list.slice(0, 20).map(t => {
        const st = TRIP_STATUS_LABELS[t.status] || { label: t.status, cls: 'taxi-badge-warn' };
        const canRate = t.status === 'completed' && t.driverId && !t.passengerRated && !taxiState.passengerRatedIds[t.id];
        return `
          <div class="doc-card" style="padding:10px; margin-bottom:8px;">
            <div class="doc-name-row">
              <strong>${esc(t.pickupLabel)} ← ${esc(t.destLabel)}</strong>
              <span class="taxi-badge ${st.cls}">${esc(st.label)}</span>
            </div>
            <div class="hint-text" style="margin:4px 0; font-size:11.5px;">
              ${formatDateTimeAr(t.createdAt)} • <strong>${Number(t.estimatedFare || 0).toLocaleString()} د.ع</strong> • ${t.tripType === 'round_trip' ? 'ذهاب وعودة' : 'ذهاب فقط'}
              ${t.driverName ? ` • السائق: ${esc(t.driverName)}` : ''}
            </div>
            ${t.cancelReason ? `<div class="taxi-alert-mini">سبب الإلغاء: ${esc(t.cancelReason)}</div>` : ''}
            ${canRate ? `
              <div class="taxi-rate-box" data-trip="${esc(t.id)}" data-driver="${esc(t.driverId)}">
                <span class="hint-text" style="margin:0 0 4px; font-weight:700;">قيّم السائق:</span>
                <div class="taxi-stars-row">
                  ${[1, 2, 3, 4, 5].map(n => `<button type="button" class="taxi-star-btn js-p-rate-driver" data-tid="${esc(t.id)}" data-did="${esc(t.driverId)}" data-stars="${n}">★ ${n}</button>`).join('')}
                </div>
              </div>
            ` : (t.passengerRated ? `<span class="taxi-badge taxi-badge-ok" style="margin-top:4px;">تم تقييم السائق ★</span>` : '')}
          </div>
        `;
      }).join('')}
    </div>
  `;
}

// ---------------- Driver Earnings Helper & PDF Export ----------------
function computeDriverEarnings(range = 'month') {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfWeek = startOfDay - 6 * 24 * 60 * 60 * 1000;
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

  const cutoff = range === 'day' ? startOfDay : range === 'week' ? startOfWeek : startOfMonth;
  const all = taxiState.driverCompletedTrips || [];

  const filtered = all.filter(t => {
    const d = tsToDate(t.completedAt) || tsToDate(t.createdAt);
    return d && d.getTime() >= cutoff;
  });

  const sum = arr => arr.reduce((acc, t) => acc + Number(t.estimatedFare || 0), 0);
  const byVeh = {};
  filtered.forEach(t => {
    const key = t.vehicleLabel || t.plateNumber || 'غير محددة';
    if (!byVeh[key]) byVeh[key] = { count: 0, total: 0 };
    byVeh[key].count += 1;
    byVeh[key].total += Number(t.estimatedFare || 0);
  });

  return {
    dayTotal: sum(all.filter(t => ((tsToDate(t.completedAt) || tsToDate(t.createdAt))?.getTime() || 0) >= startOfDay)),
    weekTotal: sum(all.filter(t => ((tsToDate(t.completedAt) || tsToDate(t.createdAt))?.getTime() || 0) >= startOfWeek)),
    monthTotal: sum(all.filter(t => ((tsToDate(t.completedAt) || tsToDate(t.createdAt))?.getTime() || 0) >= startOfMonth)),
    rangeTrips: filtered,
    rangeTotal: sum(filtered),
    byVeh
  };
}

function exportDriverMonthlyPdf() {
  const d = taxiState.driverRecord;
  if (!d) return;
  const stats = computeDriverEarnings('month');
  const monthName = new Date().toLocaleDateString('ar-IQ', { year: 'numeric', month: 'long' });
  const rowsHtml = stats.rangeTrips.length === 0
    ? '<tr><td colspan="4" style="text-align:center;">لا توجد رحلات مكتملة خلال هذا الشهر</td></tr>'
    : stats.rangeTrips.map((t, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${ctx.escapeHtml(formatDateTimeAr(t.completedAt || t.createdAt))}</td>
        <td>${ctx.escapeHtml(t.pickupLabel || '-')} ← ${ctx.escapeHtml(t.destLabel || '-')}</td>
        <td>${Number(t.estimatedFare || 0).toLocaleString()} د.ع</td>
      </tr>
    `).join('');

  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>تقرير أرباح تكسي هلا بيك — ${monthName}</title>
    <style>
      body{font-family:Tahoma,Arial,sans-serif;padding:24px;color:#0f172a;direction:rtl;}
      h1{color:#084f4e;margin:0 0 6px;font-size:20px;}
      .meta{font-size:13px;color:#475569;margin-bottom:16px;}
      .kpi{display:flex;gap:12px;margin-bottom:18px;}
      .box{flex:1;border:1px solid #cbd5e1;border-radius:8px;padding:10px;text-align:center;}
      table{width:100%;border-collapse:collapse;font-size:12.5px;}
      th,td{border:1px solid #cbd5e1;padding:7px;text-align:right;}
      th{background:#084f4e;color:#fff;}
      .note{font-size:11px;color:#64748b;margin-top:16px;}
      @media print{.no-print{display:none;}}
    </style></head><body>
    <h1>تقرير أرباح «تكسي هلا بيك» — ${monthName}</h1>
    <div class="meta">السائق: <strong>${ctx.escapeHtml(d.fullName)}</strong> | الهاتف: <span dir="ltr">${ctx.escapeHtml(d.phone)}</span> | العمولة: <strong>0%</strong></div>
    <div class="kpi">
      <div class="box"><div>عدد الرحلات المكتملة</div><strong>${stats.rangeTrips.length}</strong></div>
      <div class="box"><div>إجمالي الأجور النقدية</div><strong>${stats.monthTotal.toLocaleString()} د.ع</strong></div>
      <div class="box"><div>نسبة العمولة</div><strong>0 د.ع (0%)</strong></div>
    </div>
    <table><thead><tr><th>#</th><th>التاريخ</th><th>المسار</th><th>الأجرة</th></tr></thead><tbody>${rowsHtml}</tbody></table>
    <div class="note">تم إنشاء هذا التقرير من تطبيق «هلا بيك» (خدمة محافظة البصرة). الأجور مستلمة نقداً من الركاب مباشرةً.</div>
    <button class="no-print" onclick="window.print()" style="margin-top:16px;padding:10px 18px;background:#084f4e;color:#fff;border:none;border-radius:6px;cursor:pointer;">طباعة / حفظ كـ PDF</button>
    </body></html>`;

  const w = window.open('', '_blank');
  if (!w) {
    ctx.showToast('يرجى السماح بالنوافذ المنبثقة لتصدير التقرير', 'error');
    return;
  }
  w.document.open();
  w.document.write(html);
  w.document.close();
  setTimeout(() => { try { w.print(); } catch (_) {} }, 350);
}

// ---------------- Driver Pane ----------------
function renderDriverPane(esc) {
  if (taxiState.driverSession && taxiState.driverRecord) {
    const d = taxiState.driverRecord;
    const statusMap = {
      pending: { label: 'قيد مراجعة الإدارة', cls: 'taxi-badge-warn' },
      approved: { label: 'معتمد', cls: 'taxi-badge-ok' },
      suspended: { label: 'موقوف', cls: 'taxi-badge-red' },
      rejected: { label: 'مرفوض', cls: 'taxi-badge-red' }
    };
    const st = statusMap[d.status] || statusMap.pending;
    const usableVehicles = taxiState.driverVehicles.filter(v => v.status === 'approved' && !isDocExpired(v));
    const activeVehId = d.activeVehicleId && usableVehicles.some(v => v.id === d.activeVehicleId)
      ? d.activeVehicleId
      : (usableVehicles[0]?.id || '');

    const onlineBoxHtml = d.status === 'approved' ? `
      <div class="card-box">
        <div class="page-head" style="margin-bottom:8px;">
          <h3 class="section-title" style="margin:0;">حالة العمل واستقبال الطلبات</h3>
          <span class="taxi-badge ${d.isOnline ? 'taxi-badge-ok' : 'taxi-badge-warn'}">${d.isOnline ? 'متصل — يستقبل طلبات' : 'غير متصل'}</span>
        </div>
        ${usableVehicles.length === 0 ? `
          <div class="taxi-alert-mini">لا يمكنك تفعيل حالة الاتصال لعدم وجود سيارة معتمدة ومستنداتها سارية.</div>
        ` : `
          <label class="taxi-lbl" style="display:block; margin-bottom:4px;">السيارة النشطة لهذا اليوم</label>
          <select id="tdActiveVehSel" style="width:100%; margin-bottom:8px;">
            ${usableVehicles.map(v => `<option value="${esc(v.id)}" ${v.id === activeVehId ? 'selected' : ''}>${esc(v.model)} — ${esc(v.color)} (${esc(v.plateNumber)}) • ${v.capacity || 4} ركاب</option>`).join('')}
          </select>
          <button id="tdToggleOnlineBtn" type="button" class="${d.isOnline ? 'btn-danger-soft' : 'btn-book'} full-w">
            ${d.isOnline ? 'إيقاف استقبال الطلبات (غير متصل)' : 'بدء العمل واستقبال الطلبات (متصل)'}
          </button>
        `}
      </div>
    ` : '';

    const activeTripHtml = taxiState.driverActiveTrip ? renderDriverActiveTripCard(taxiState.driverActiveTrip, esc) : '';
    const offeredHtml = (d.isOnline && !taxiState.driverActiveTrip) ? renderDriverOfferedTripsCard(esc) : '';
    const earningsHtml = renderDriverEarningsCard(esc);

    const vehiclesHtml = taxiState.driverVehicles.length === 0
      ? `<div class="hint-text" style="text-align:center;">لا توجد سيارات مسجلة بعد.</div>`
      : taxiState.driverVehicles.map(v => {
          const vst = statusMap[v.status] || statusMap.pending;
          const expired = isDocExpired(v);
          return `
            <div class="doc-card" style="padding:12px; margin-bottom:8px;">
              <div class="doc-name-row">
                <strong>${esc(v.model || '-')} (${esc(v.color || '-')})</strong>
                <span class="taxi-badge ${expired ? 'taxi-badge-red' : vst.cls}">${expired ? 'مستند منتهي — متوقفة' : vst.label}</span>
              </div>
              <div class="hint-text" style="margin:4px 0;">رقم اللوحة: <strong>${esc(v.plateNumber || '-')}</strong> • السعة: <strong>${esc(v.capacity || 4)} ركاب</strong></div>
              ${v.suspendReason ? `<div class="taxi-alert-mini">سبب الإيقاف: ${esc(v.suspendReason)}</div>` : ''}
              <div style="display:flex; flex-wrap:wrap; gap:4px; margin:6px 0;">
                ${getExpiryBadgeHtml(v.registrationExpiry, 'السنوية')}
                ${getExpiryBadgeHtml(v.insuranceExpiry, 'التأمين')}
              </div>
              <div class="hint-text" style="margin:4px 0; font-size:11px;">
                مكتملة: <strong>${v.completedTrips || 0}</strong> • ملغاة: <strong>${v.cancelledTrips || 0}</strong> • الأجور: <strong>${Number(v.totalEarnings || 0).toLocaleString()} د.ع</strong>
              </div>
              <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:6px;">
                <button type="button" class="btn-secondary js-taxi-req-replace" data-vid="${esc(v.id)}" style="padding:5px 10px; font-size:11px;">طلب استبدال السيارة</button>
                ${v.status === 'suspended' ? `<button type="button" class="btn-gold js-taxi-req-review" data-vid="${esc(v.id)}" style="padding:5px 10px; font-size:11px;">طلب إعادة مراجعة</button>` : ''}
              </div>
            </div>
          `;
        }).join('');

    return `
      <div class="card-box">
        <div class="page-head" style="margin-bottom:6px;">
          <div>
            <h3 class="section-title" style="margin:0;">${esc(d.fullName)}</h3>
            <span class="hint-text" style="margin:0;">الهاتف: <strong dir="ltr">${esc(d.phone)}</strong> • التقييم: <strong>★ ${Number(d.ratingAvg || 0).toFixed(1)} (${d.ratingCount || 0})</strong></span>
          </div>
          <span class="taxi-badge ${st.cls}">${st.label}</span>
        </div>
        ${d.suspendReason ? `<div class="taxi-alert-mini">سبب الإيقاف: ${esc(d.suspendReason)}</div>` : ''}
        <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:8px;">
          <button id="taxiReqEditProfileBtn" type="button" class="btn-secondary" style="flex:1; font-size:12px;">طلب تعديل بياناتي</button>
          <button id="taxiDriverLogoutBtn" type="button" class="btn-danger-soft" style="flex:1; font-size:12px;">تسجيل خروج السائق</button>
        </div>
      </div>

      ${onlineBoxHtml}
      ${activeTripHtml}
      ${offeredHtml}
      ${earningsHtml}

      <div class="card-box">
        <div class="page-head" style="margin-bottom:8px;">
          <h3 class="section-title" style="margin:0;">سياراتي المعتمدة والمسجلة</h3>
          <span class="pill-badge">${taxiState.driverVehicles.length}</span>
        </div>
        ${vehiclesHtml}
        <button id="taxiToggleAddVehicleBtn" type="button" class="btn-primary full-w" style="margin-top:6px;">+ إضافة سيارة جديدة لحسابي</button>
        <form id="taxiAddVehicleForm" class="form-stack hidden" style="margin-top:10px;">
          <input id="tvModel" type="text" placeholder="نوع وموديل السيارة (مثال: تويوتا كورولا 2022) *" required />
          <input id="tvColor" type="text" placeholder="لون السيارة *" required />
          <input id="tvPlate" type="text" placeholder="رقم لوحة التسجيل *" required />
          <input id="tvCapacity" type="number" min="1" max="8" value="4" placeholder="سعة الركاب *" required />
          <label class="taxi-lbl">تاريخ انتهاء السنوية *</label>
          <input id="tvRegExp" type="date" required />
          <label class="taxi-lbl">تاريخ انتهاء التأمين (إن وجد)</label>
          <input id="tvInsExp" type="date" />
          <label class="taxi-lbl">صورة السيارة *</label>
          <input id="tvCarPhoto" type="file" accept="image/*" required />
          <label class="taxi-lbl">صورة السنوية / مستند السيارة *</label>
          <input id="tvDocPhoto" type="file" accept="image/*" required />
          <button id="tvSubmitBtn" type="submit" class="btn-primary">إرسال طلب إضافة السيارة</button>
        </form>
      </div>
    `;
  }

  const curVer = Number(taxiState.terms.version || 1);
  return `
    <div class="taxi-mode-switch">
      <button type="button" data-drv-mode="login" class="taxi-mode-btn ${taxiState.driverMode === 'login' ? 'active' : ''}">دخول السائق</button>
      <button type="button" data-drv-mode="register" class="taxi-mode-btn ${taxiState.driverMode === 'register' ? 'active' : ''}">تسجيل سائق جديد</button>
    </div>

    ${taxiState.driverMode === 'login' ? `
      <div class="card-box">
        <h3 class="section-title" style="margin-top:0;">تسجيل دخول السائق</h3>
        <p class="hint-text">خاص بالسائقين المعتمدين داخل قسم «تكسي هلا بيك» (منفصل عن تسجيل دخول المستخدم الأساسي).</p>
        <form id="taxiDriverLoginForm" class="form-stack">
          <input id="tdLoginPhone" type="tel" placeholder="رقم الهاتف" dir="ltr" required />
          <input id="tdLoginPass" type="password" placeholder="كلمة المرور" required />
          <button id="tdLoginSubmitBtn" type="submit" class="btn-primary">دخول إلى حساب السائق</button>
        </form>
      </div>
    ` : `
      <div class="card-box">
        <h3 class="section-title" style="margin-top:0;">تقديم طلب تسجيل سائق (البصرة)</h3>
        <form id="taxiDriverRegForm" class="form-stack">
          <input id="tdRegName" type="text" placeholder="الاسم الكامل للسائق *" required />
          <input id="tdRegPhone" type="tel" placeholder="رقم الهاتف *" dir="ltr" required />
          <input id="tdRegPass" type="password" minlength="6" placeholder="كلمة مرور لحساب السائق (6 أحرف على الأقل) *" required />
          <select id="tdRegSource">
            <option value="self">تسجيل ذاتي</option>
            <option value="promoter">عن طريق مروّج تابع للتطبيق</option>
          </select>
          <input id="tdRegPromoter" type="text" placeholder="اسم أو رمز المروّج" class="hidden" />
          <label class="taxi-lbl">صورة السائق الشخصية *</label>
          <input id="tdRegPhoto" type="file" accept="image/*" required />
          <label class="taxi-lbl">صورة الهوية / إجازة السوق *</label>
          <input id="tdRegLicense" type="file" accept="image/*" required />
          <hr style="border:none; border-top:1px solid #e2e8f0; margin:6px 0;" />
          <strong style="font-size:13px; color:#084f4e;">بيانات السيارة الأولى</strong>
          <input id="tdVehModel" type="text" placeholder="نوع وموديل السيارة *" required />
          <input id="tdVehColor" type="text" placeholder="لون السيارة *" required />
          <input id="tdVehPlate" type="text" placeholder="رقم لوحة السيارة *" required />
          <input id="tdVehCapacity" type="number" min="1" max="8" value="4" placeholder="سعة الركاب *" required />
          <label class="taxi-lbl">تاريخ انتهاء السنوية *</label>
          <input id="tdVehRegExp" type="date" required />
          <label class="taxi-lbl">صورة السيارة *</label>
          <input id="tdVehPhoto" type="file" accept="image/*" required />
          <label class="taxi-lbl">صورة سنوية السيارة *</label>
          <input id="tdVehDocPhoto" type="file" accept="image/*" required />
          <div class="taxi-terms-box" style="max-height:110px;">${esc(taxiState.terms.content || DEFAULT_TERMS_TEXT).replace(/\n/g, '<br/>')}</div>
          <label style="display:flex; align-items:center; gap:8px; font-size:12px; font-weight:700;">
            <input id="tdRegTermsCheck" type="checkbox" style="width:auto;" required />
            <span>أوافق على الشروط والتعليمات (الإصدار ${curVer})</span>
          </label>
          <button id="tdRegSubmitBtn" type="submit" class="btn-primary">إرسال طلب التسجيل للمراجعة</button>
        </form>
      </div>
    `}
  `;
}

function renderDriverEarningsCard(esc) {
  const stats = computeDriverEarnings(taxiState.earningsRange);
  const unrated = (taxiState.driverCompletedTrips || []).filter(t => !t.driverRated && !taxiState.driverRatedIds[t.id]).slice(0, 3);
  return `
    <div class="card-box">
      <div class="page-head" style="margin-bottom:8px;">
        <h3 class="section-title" style="margin:0;">أرباحي والتقارير (عمولة 0%)</h3>
        <button id="drvExportPdfBtn" type="button" class="btn-gold" style="padding:5px 10px; font-size:11px;">تصدير PDF شهري</button>
      </div>
      <div class="taxi-earn-grid">
        <div class="taxi-earn-box"><span>اليوم</span><strong>${stats.dayTotal.toLocaleString()} د.ع</strong></div>
        <div class="taxi-earn-box"><span>الأسبوع</span><strong>${stats.weekTotal.toLocaleString()} د.ع</strong></div>
        <div class="taxi-earn-box"><span>الشهر</span><strong>${stats.monthTotal.toLocaleString()} د.ع</strong></div>
      </div>
      <div class="taxi-mode-switch" style="margin-top:8px;">
        <button type="button" data-earn-range="day" class="taxi-mode-btn ${taxiState.earningsRange === 'day' ? 'active' : ''}">اليوم</button>
        <button type="button" data-earn-range="week" class="taxi-mode-btn ${taxiState.earningsRange === 'week' ? 'active' : ''}">الأسبوع</button>
        <button type="button" data-earn-range="month" class="taxi-mode-btn ${taxiState.earningsRange === 'month' ? 'active' : ''}">الشهر</button>
      </div>
      <div class="hint-text" style="margin:6px 0;">
        رحلات الفترة: <strong>${stats.rangeTrips.length}</strong> • الإجمالي النقدي: <strong>${stats.rangeTotal.toLocaleString()} د.ع</strong>
      </div>
      ${unrated.length > 0 ? `
        <div style="margin-top:8px;">
          <strong style="font-size:12px; color:#084f4e;">تقييم الركاب للرحلات المكتملة:</strong>
          ${unrated.map(t => `
            <div class="taxi-rate-box" style="margin-top:6px;">
              <div class="hint-text" style="margin:0 0 4px;">${esc(t.passengerName || 'راكب')} — ${esc(t.pickupLabel)} ← ${esc(t.destLabel)}</div>
              <div class="taxi-stars-row">
                ${[1, 2, 3, 4, 5].map(n => `<button type="button" class="taxi-star-btn js-d-rate-pass" data-tid="${esc(t.id)}" data-puid="${esc(t.passengerUid || '')}" data-stars="${n}">★ ${n}</button>`).join('')}
              </div>
            </div>
          `).join('')}
        </div>
      ` : ''}
    </div>
  `;
}

function renderDriverOfferedTripsCard(esc) {
  const list = taxiState.driverOfferedTrips || [];
  return `
    <div class="card-box">
      <div class="page-head" style="margin-bottom:8px;">
        <h3 class="section-title" style="margin:0;">طلبات الرحلات الواردة</h3>
        <span class="pill-badge">${list.length}</span>
      </div>
      ${list.length === 0 ? `<div class="hint-text">لا توجد طلبات واردة حالياً. أبقِ التطبيق مفتوحاً لاستقبال الطلبات فور وصولها.</div>` : list.map(t => `
        <div class="doc-card" style="padding:12px; margin-bottom:8px; border-color:#f3d278;">
          <div class="doc-name-row">
            <strong>${esc(t.pickupLabel)} ← ${esc(t.destLabel)}</strong>
            <span class="taxi-badge taxi-badge-ok">${Number(t.estimatedFare || 0).toLocaleString()} د.ع</span>
          </div>
          <div class="hint-text" style="margin:4px 0;">
            المسافة التقريبية: <strong>${t.estimatedKm || '-'} كم</strong> • الركاب: <strong>${t.passengers || 1}</strong> • ${t.tripType === 'round_trip' ? 'ذهاب وعودة' : 'ذهاب فقط'}
          </div>
          ${t.pickupNote ? `<div class="hint-text" style="margin:2px 0;">الانطلاق: ${esc(t.pickupNote)}</div>` : ''}
          ${t.destNote ? `<div class="hint-text" style="margin:2px 0;">الوجهة: ${esc(t.destNote)}</div>` : ''}
          <div style="display:flex; gap:6px; margin-top:8px;">
            <button type="button" data-tid="${esc(t.id)}" class="btn-book js-drv-accept-trip" style="flex:1;">قبول الرحلة</button>
            <button type="button" data-tid="${esc(t.id)}" class="btn-danger-soft js-drv-decline-trip" style="flex:1;">تخطي / رفض</button>
          </div>
        </div>
      `).join('')}
    </div>
  `;
}

function renderDriverActiveTripCard(t, esc) {
  const st = TRIP_STATUS_LABELS[t.status] || TRIP_STATUS_LABELS.accepted;
  const elapsed = t.status === 'arrived' ? getWaitElapsedSeconds(t) : 0;
  const remaining = FREE_WAIT_SECONDS - elapsed;

  return `
    <div class="card-box taxi-active-card">
      <div class="page-head" style="margin-bottom:6px;">
        <h3 class="section-title" style="margin:0;">الرحلة النشطة الآن</h3>
        <span class="taxi-badge ${st.cls}">${esc(st.label)}</span>
      </div>
      ${renderStepsBar(t)}
      ${t.status === 'arrived' ? `
        <div id="taxiWaitTimerValue" class="taxi-wait-box ${remaining <= 0 ? 'expired' : ''}">
          ${remaining > 0 ? `مهلة الانتظار المجانية المتبقية: ${formatTimerMMSS(remaining)}` : `انتهت مهلة الانتظار المجانية (5 دقائق) — مضى ${formatTimerMMSS(elapsed)}`}
        </div>
      ` : ''}
      <div class="taxi-track-info">
        <div><strong>الراكب:</strong> ${esc(t.passengerName || 'راكب هلا بيك')}</div>
        <div><strong>من:</strong> ${esc(t.pickupLabel)} ${t.pickupNote ? `— ${esc(t.pickupNote)}` : ''}</div>
        <div><strong>إلى:</strong> ${esc(t.destLabel)} ${t.destNote ? `— ${esc(t.destNote)}` : ''}</div>
        <div><strong>الأجرة التقديرية:</strong> <strong style="color:#0b6665;">${Number(t.estimatedFare || 0).toLocaleString()} د.ع</strong> (نقداً من الراكب • 0% عمولة)</div>
        ${t.notes ? `<div><strong>ملاحظات:</strong> ${esc(t.notes)}</div>` : ''}
      </div>
      ${renderPostAcceptanceContact(t.passengerPhone, 'الراكب', esc)}
      <div style="display:flex; gap:6px; margin-top:8px;">
        <a class="btn-secondary" style="flex:1; text-align:center; text-decoration:none; font-size:12px;" target="_blank" rel="noopener" href="${esc(makeMapsPointUrl(t.pickupLat, t.pickupLng))}">موقع الانطلاق</a>
        <a class="btn-secondary" style="flex:1; text-align:center; text-decoration:none; font-size:12px;" target="_blank" rel="noopener" href="${esc(makeMapsRouteUrl(t.pickupLat, t.pickupLng, t.destLat, t.destLng))}">المسار الكامل</a>
      </div>
      <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:8px;">
        ${t.status === 'accepted' ? `<button type="button" data-tid="${esc(t.id)}" data-next="arrived" class="btn-gold full-w js-drv-step-btn">وصلت إلى موقع الراكب</button>` : ''}
        ${t.status === 'arrived' ? `
          <button type="button" data-tid="${esc(t.id)}" data-next="started" class="btn-book full-w js-drv-step-btn">بدء الرحلة (قفل الوجهة)</button>
          <button id="drvNoShowBtn" type="button" data-tid="${esc(t.id)}" class="btn-danger-soft full-w" ${remaining > 0 ? 'disabled' : ''}>
            ${remaining > 0 ? 'الراكب لم يحضر (يتاح بعد 5 دقائق)' : 'الراكب لم يحضر (إلغاء بعد الانتظار)'}
          </button>
        ` : ''}
        ${t.status === 'started' ? `<button type="button" data-tid="${esc(t.id)}" data-next="destination_reached" class="btn-gold full-w js-drv-step-btn">الوصول إلى الوجهة${t.tripType === 'round_trip' ? ' الأولى' : ''}</button>` : ''}
        ${(t.tripType !== 'round_trip' && t.status === 'destination_reached') ? `<button type="button" data-tid="${esc(t.id)}" data-next="completed" class="btn-book full-w js-drv-step-btn">إنهاء الرحلة واستلام الأجرة نقداً</button>` : ''}
        ${(t.tripType === 'round_trip' && t.status === 'destination_reached') ? `<button type="button" data-tid="${esc(t.id)}" data-next="return_started" class="btn-book full-w js-drv-step-btn">بدء رحلة العودة</button>` : ''}
        ${(t.tripType === 'round_trip' && t.status === 'return_started') ? `<button type="button" data-tid="${esc(t.id)}" data-next="return_reached" class="btn-gold full-w js-drv-step-btn">الوصول إلى نقطة الانطلاق (نهاية العودة)</button>` : ''}
        ${(t.tripType === 'round_trip' && t.status === 'return_reached') ? `<button type="button" data-tid="${esc(t.id)}" data-next="completed" class="btn-book full-w js-drv-step-btn">إنهاء رحلة الذهاب والعودة واستلام الأجرة</button>` : ''}
        ${['accepted', 'arrived'].includes(t.status) ? `<button type="button" data-tid="${esc(t.id)}" class="btn-danger-soft full-w js-drv-cancel-trip">إلغاء الرحلة مع سبب</button>` : ''}
      </div>
    </div>
  `;
}

// ---------------- Admin Pane ----------------
function renderAdminPane(esc) {
  const pendingDrivers = taxiState.adminDrivers.filter(d => d.status === 'pending');
  const allDrivers = taxiState.adminDrivers;
  const pendingVehs = taxiState.adminVehicles.filter(v => v.status === 'pending');
  const pendingReqs = taxiState.adminRequests.filter(r => r.status === 'pending');
  const activeTrips = taxiState.adminTrips.filter(t => !['completed', 'cancelled'].includes(t.status));

  return `
    <div class="card-box">
      <div class="page-head" style="margin-bottom:8px;">
        <h3 class="section-title" style="margin:0;">التحكم بتشغيل خدمة التكسي</h3>
        <span class="taxi-badge ${taxiState.serviceStatus.active ? 'taxi-badge-ok' : 'taxi-badge-red'}">${taxiState.serviceStatus.active ? 'تعمل' : 'متوقفة'}</span>
      </div>
      <input id="taPauseMsgInput" type="text" value="${esc(taxiState.serviceStatus.pauseMessage || '')}" placeholder="رسالة توضيحية عند الإيقاف (اختياري)" style="margin-bottom:8px;" />
      <button id="taToggleServiceBtn" type="button" class="${taxiState.serviceStatus.active ? 'btn-danger-soft' : 'btn-book'} full-w">
        ${taxiState.serviceStatus.active ? 'إيقاف خدمة التكسي مؤقتاً (مستقلة عن التطبيق)' : 'تشغيل خدمة التكسي'}
      </button>
    </div>

    <div class="card-box">
      <h3 class="section-title" style="margin-top:0;">إعدادات الأجرة التقديرية المبدئية</h3>
      <p class="hint-text" style="margin-top:0;">تظهر للراكب والسائق كتقدير مبدئي فقط لحين اعتماد التسعيرة النهائية لكل كيلومتر.</p>
      <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:8px;">
        <div>
          <label class="taxi-lbl" style="display:block; margin-bottom:4px;">فتح العداد (د.ع)</label>
          <input id="taBaseFare" type="number" value="${esc(taxiState.pricing.baseFare)}" />
        </div>
        <div>
          <label class="taxi-lbl" style="display:block; margin-bottom:4px;">تقدير الكيلومتر (د.ع)</label>
          <input id="taPerKm" type="number" value="${esc(taxiState.pricing.approxPerKm)}" />
        </div>
        <div>
          <label class="taxi-lbl" style="display:block; margin-bottom:4px;">الحد الأدنى (د.ع)</label>
          <input id="taMinFare" type="number" value="${esc(taxiState.pricing.minFare)}" />
        </div>
        <div>
          <label class="taxi-lbl" style="display:block; margin-bottom:4px;">معامل الذهاب والعودة</label>
          <input id="taRoundFactor" type="number" step="0.05" value="${esc(taxiState.pricing.roundTripFactor)}" />
        </div>
      </div>
      <button id="taSavePricingBtn" type="button" class="btn-gold full-w">حفظ إعدادات التقدير</button>
    </div>

    <div class="card-box">
      <h3 class="section-title" style="margin-top:0;">الرحلات النشطة (${activeTrips.length}) / الإجمالي (${taxiState.adminTrips.length})</h3>
      ${taxiState.adminTrips.length === 0 ? `<div class="hint-text">لا توجد رحلات مسجلة بعد.</div>` : taxiState.adminTrips.slice(0, 20).map(t => {
        const st = TRIP_STATUS_LABELS[t.status] || { label: t.status, cls: 'taxi-badge-warn' };
        return `
          <div class="doc-card" style="padding:10px; margin-bottom:6px;">
            <div class="doc-name-row">
              <strong>${esc(t.pickupLabel)} ← ${esc(t.destLabel)}</strong>
              <span class="taxi-badge ${st.cls}">${esc(st.label)}</span>
            </div>
            <div class="hint-text" style="margin:3px 0; font-size:11px;">
              ${Number(t.estimatedFare || 0).toLocaleString()} د.ع • الراكب: ${esc(t.passengerName || '-')} ${t.driverName ? `• السائق: ${esc(t.driverName)}` : ''}
            </div>
          </div>
        `;
      }).join('')}
    </div>

    <div class="card-box">
      <h3 class="section-title" style="margin-top:0;">الشروط والتعليمات (الإصدار الحالي: ${esc(taxiState.terms.version || 1)})</h3>
      <textarea id="taTermsTextarea" rows="4" style="width:100%; margin-bottom:8px;">${esc(taxiState.terms.content || DEFAULT_TERMS_TEXT)}</textarea>
      <button id="taSaveTermsBtn" type="button" class="btn-gold full-w">حفظ وإصدار نسخة جديدة من الشروط</button>
    </div>

    <div class="card-box">
      <h3 class="section-title" style="margin-top:0;">طلبات تسجيل السائقين (${pendingDrivers.length})</h3>
      ${pendingDrivers.length === 0 ? `<div class="hint-text">لا توجد طلبات سائقين معلقة.</div>` : pendingDrivers.map(d => `
        <div class="doc-card" style="padding:10px; margin-bottom:8px;">
          <div class="doc-name-row">
            <strong>${esc(d.fullName)}</strong>
            <span class="hint-text" dir="ltr" style="margin:0;">${esc(d.phone)}</span>
          </div>
          <div class="hint-text" style="margin:3px 0;">المصدر: ${d.source === 'promoter' ? `مروّج (${esc(d.promoterName || '-')})` : 'تسجيل ذاتي'}</div>
          <div style="display:flex; gap:6px; margin-top:6px;">
            <button type="button" data-adm-drv-ok="${esc(d.id)}" class="btn-book js-adm-drv-ok" style="flex:1;">موافقة</button>
            <button type="button" data-adm-drv-rej="${esc(d.id)}" class="btn-danger-soft js-adm-drv-rej" style="flex:1;">رفض</button>
          </div>
        </div>
      `).join('')}
    </div>

    <div class="card-box">
      <h3 class="section-title" style="margin-top:0;">السيارات بانتظار الموافقة (${pendingVehs.length})</h3>
      ${pendingVehs.length === 0 ? `<div class="hint-text">لا توجد سيارات بانتظار المراجعة.</div>` : pendingVehs.map(v => `
        <div class="doc-card" style="padding:10px; margin-bottom:8px;">
          <strong>${esc(v.model)} — ${esc(v.color)} (${esc(v.plateNumber)})</strong>
          <div class="hint-text" style="margin:3px 0;">السعة: ${esc(v.capacity)} • انتهاء السنوية: ${esc(v.registrationExpiry || '-')}</div>
          <div style="display:flex; gap:6px; margin-top:6px;">
            <button type="button" data-adm-veh-ok="${esc(v.id)}" class="btn-book js-adm-veh-ok" style="flex:1;">اعتماد السيارة</button>
            <button type="button" data-adm-veh-stop="${esc(v.id)}" class="btn-danger-soft js-adm-veh-stop" style="flex:1;">إيقاف / رفض</button>
          </div>
        </div>
      `).join('')}
    </div>

    <div class="card-box">
      <h3 class="section-title" style="margin-top:0;">جميع السائقين (${allDrivers.length})</h3>
      ${allDrivers.length === 0 ? `<div class="hint-text">لا يوجد سائقون مسجلون بعد.</div>` : allDrivers.map(d => `
        <div class="doc-card" style="padding:10px; margin-bottom:6px;">
          <div class="doc-name-row">
            <strong>${esc(d.fullName)}</strong>
            <span class="taxi-badge ${d.status === 'approved' ? 'taxi-badge-ok' : d.status === 'suspended' ? 'taxi-badge-red' : 'taxi-badge-warn'}">${esc(d.status)}</span>
          </div>
          <div class="hint-text" style="margin:2px 0;" dir="ltr">${esc(d.phone)} • ★ ${Number(d.ratingAvg || 0).toFixed(1)} (${d.ratingCount || 0}) ${d.isOnline ? '• <strong>متصل</strong>' : ''}</div>
          <div style="display:flex; gap:6px; margin-top:4px;">
            ${d.status === 'approved' ? `<button type="button" data-adm-drv-stop="${esc(d.id)}" class="btn-danger-soft js-adm-drv-stop" style="padding:5px 10px; font-size:11px;">إيقاف مؤقت</button>` : `<button type="button" data-adm-drv-ok="${esc(d.id)}" class="btn-book js-adm-drv-ok" style="padding:5px 10px; font-size:11px;">تفعيل</button>`}
          </div>
        </div>
      `).join('')}
    </div>

    <div class="card-box">
      <h3 class="section-title" style="margin-top:0;">طلبات التعديل والاستبدال (${pendingReqs.length})</h3>
      ${pendingReqs.length === 0 ? `<div class="hint-text">لا توجد طلبات تعديل أو استبدال حالياً.</div>` : pendingReqs.map(r => `
        <div class="doc-card" style="padding:10px; margin-bottom:6px;">
          <strong>${r.type === 'replace_vehicle' ? 'طلب استبدال سيارة' : r.type === 'review_vehicle' ? 'طلب إعادة مراجعة سيارة' : 'طلب تعديل بيانات سائق'}</strong>
          <div class="hint-text" style="margin:3px 0;">${esc(r.details || '-')}</div>
          <button type="button" data-adm-req-done="${esc(r.id)}" class="btn-gold js-adm-req-done" style="padding:5px 10px; font-size:11px;">تعليم كمراجَع</button>
        </div>
      `).join('')}
    </div>
  `;
}

// ---------------- Dispatch Helper ----------------
async function buildDispatchCandidates(pickupLat, pickupLng, passengerCount) {
  try {
    const snap = await getDocs(query(collection(ctx.db, 'taxi_drivers'), where('status', '==', 'approved')));
    const drivers = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(d => d.isOnline === true);
    if (drivers.length === 0) return { offeredDriverId: '', offeredDriverName: '', dispatchQueue: [], dispatchRadiusKm: 5, openToAllOnline: true };

    const vSnap = await getDocs(query(collection(ctx.db, 'taxi_vehicles'), where('status', '==', 'approved')));
    const vehMap = new Map();
    vSnap.docs.forEach(docSnap => {
      const v = { id: docSnap.id, ...docSnap.data() };
      if (!isDocExpired(v)) vehMap.set(v.id, v);
    });

    const eligible = drivers.filter(d => {
      const v = vehMap.get(d.activeVehicleId);
      return v && Number(v.capacity || 4) >= passengerCount;
    }).map(d => {
      const dist = haversineKm(pickupLat, pickupLng, d.lastLat, d.lastLng);
      return { id: d.id, fullName: d.fullName || '', dist: dist !== null ? dist : 15 };
    }).sort((a, b) => a.dist - b.dist);

    if (eligible.length === 0) {
      return { offeredDriverId: '', offeredDriverName: '', dispatchQueue: [], dispatchRadiusKm: 5, openToAllOnline: true };
    }
    const first = eligible[0];
    const radius = DISPATCH_RADII_KM.find(r => first.dist <= r) || 999;
    return {
      offeredDriverId: first.id,
      offeredDriverName: first.fullName,
      dispatchQueue: eligible.slice(1).map(x => x.id),
      dispatchRadiusKm: radius >= 999 ? 50 : radius,
      openToAllOnline: false
    };
  } catch (_) {
    return { offeredDriverId: '', offeredDriverName: '', dispatchQueue: [], dispatchRadiusKm: 5, openToAllOnline: true };
  }
}

// ---------------- Event Binding ----------------
function bindTaxiPaneEvents(root) {
  root.querySelector('#taxiAcceptPassengerTermsBtn')?.addEventListener('click', async () => {
    const uid = ctx.state.user?.uid;
    if (!uid) { ctx.showToast('يرجى تسجيل الدخول أولاً', 'error'); return; }
    const ver = Number(taxiState.terms.version || 1);
    try {
      await setDoc(doc(ctx.db, 'taxi_terms_acceptances', `${uid}_passenger_v${ver}`), {
        uid, role: 'passenger', termsVersion: ver, acceptedAt: serverTimestamp()
      });
      taxiState.passengerAcceptedVer = ver;
      ctx.showToast('تم حفظ موافقتك على الشروط');
      renderTaxiModuleOnly();
    } catch (err) {
      ctx.showToast('تعذر حفظ الموافقة: ' + (err.code || err.message), 'error');
    }
  });

  // Passenger form drafts
  root.querySelector('#tpPickupArea')?.addEventListener('change', e => {
    taxiState.tripDraft.pickupAreaId = e.target.value;
    taxiState.tripDraft.pickupLat = null;
    taxiState.tripDraft.pickupLng = null;
    renderTaxiModuleOnly();
  });
  root.querySelector('#tpDestArea')?.addEventListener('change', e => {
    taxiState.tripDraft.destAreaId = e.target.value;
    renderTaxiModuleOnly();
  });
  root.querySelector('#tpPassengers')?.addEventListener('change', e => { taxiState.tripDraft.passengers = Number(e.target.value || 1); });
  root.querySelector('#tpTripType')?.addEventListener('change', e => {
    taxiState.tripDraft.tripType = e.target.value;
    renderTaxiModuleOnly();
  });
  root.querySelector('#tpPickupNote')?.addEventListener('input', e => { taxiState.tripDraft.pickupNote = e.target.value; });
  root.querySelector('#tpDestNote')?.addEventListener('input', e => { taxiState.tripDraft.destNote = e.target.value; });
  root.querySelector('#tpNotes')?.addEventListener('input', e => { taxiState.tripDraft.notes = e.target.value; });

  root.querySelector('#tpUseGpsBtn')?.addEventListener('click', async () => {
    try {
      const gps = await getCurrentGps();
      taxiState.tripDraft.pickupLat = gps.lat;
      taxiState.tripDraft.pickupLng = gps.lng;
      ctx.showToast('تم تحديد موقعك الحالي بنجاح');
      renderTaxiModuleOnly();
    } catch (err) { ctx.showToast(err.message, 'error'); }
  });

  // Submit Passenger Trip Request
  root.querySelector('#taxiRequestTripForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const uid = ctx.state.user?.uid;
    if (!uid) { ctx.showToast('يرجى تسجيل الدخول بحسابك لطلب رحلة', 'error'); return; }
    const btn = root.querySelector('#tpSubmitTripBtn');
    btn.disabled = true;
    try {
      const d = taxiState.tripDraft;
      const pArea = getAreaById(d.pickupAreaId);
      const destArea = getAreaById(d.destAreaId);
      const pLat = typeof d.pickupLat === 'number' ? d.pickupLat : pArea.lat;
      const pLng = typeof d.pickupLng === 'number' ? d.pickupLng : pArea.lng;
      const est = calculateEstimate(pLat, pLng, destArea.lat, destArea.lng, d.tripType);
      const shareToken = randomToken(12);
      const dispatch = await buildDispatchCandidates(pLat, pLng, Number(d.passengers || 1));

      const tripData = {
        passengerUid: uid,
        passengerName: ctx.state.user?.displayName || ctx.state.userProfile?.name || 'راكب هلا بيك',
        passengerPhone: ctx.state.userProfile?.phone || '',
        gov: 'البصرة',
        pickupAreaId: pArea.id,
        pickupLabel: typeof d.pickupLat === 'number' ? `${pArea.name} (GPS)` : pArea.name,
        pickupNote: d.pickupNote.trim(),
        pickupLat: pLat, pickupLng: pLng,
        destAreaId: destArea.id, destLabel: destArea.name,
        destNote: d.destNote.trim(),
        destLat: destArea.lat, destLng: destArea.lng,
        passengers: Number(d.passengers || 1),
        tripType: d.tripType,
        notes: d.notes.trim(),
        estimatedKm: est.km, estimatedFare: est.fare,
        commissionPct: 0, paymentMethod: 'cash',
        status: 'searching',
        offeredDriverId: dispatch.offeredDriverId,
        offeredDriverName: dispatch.offeredDriverName,
        dispatchQueue: dispatch.dispatchQueue,
        dispatchRadiusKm: dispatch.dispatchRadiusKm,
        openToAllOnline: dispatch.openToAllOnline,
        declinedDriverIds: [],
        driverId: '', driverName: '', driverPhone: '',
        driverRatingAvg: 0, driverRatingCount: 0,
        vehicleId: '', vehicleLabel: '', plateNumber: '',
        destinationLocked: false,
        passengerRated: false, driverRated: false,
        shareToken, cancelReason: '',
        createdAt: serverTimestamp(), updatedAt: serverTimestamp()
      };

      const tRef = await addDoc(collection(ctx.db, 'taxi_trips'), tripData);
      await setDoc(doc(ctx.db, 'taxi_public_tracks', tRef.id), {
        shareToken, status: 'searching', expired: false,
        pickupLabel: tripData.pickupLabel, destLabel: tripData.destLabel,
        pickupLat: pLat, pickupLng: pLng, destLat: destArea.lat, destLng: destArea.lng,
        driverName: '', vehicleLabel: '', plateNumber: '', updatedAt: serverTimestamp()
      });

      ctx.showToast('تم إرسال طلب الرحلة وجارٍ البحث عن أقرب سائق');
    } catch (err) {
      ctx.showToast('تعذر إرسال طلب الرحلة: ' + (err.code || err.message), 'error');
    } finally { btn.disabled = false; }
  });

  // Passenger Copy Live Tracking Link
  root.querySelector('#tpCopyTrackBtn')?.addEventListener('click', async e => {
    const url = e.currentTarget.dataset.url;
    if (!url) return;
    try { await navigator.clipboard.writeText(url); ctx.showToast('تم نسخ رابط التتبع المباشر'); }
    catch (_) { window.prompt('انسخ رابط التتبع المباشر:', url); }
  });

  // Passenger Confirm Trip Completion
  root.querySelector('#tpConfirmDoneBtn')?.addEventListener('click', async e => {
    const tid = e.currentTarget.dataset.tid;
    const trip = taxiState.passengerActiveTrip;
    try {
      await updateDoc(doc(ctx.db, 'taxi_trips', tid), {
        status: 'completed', passengerConfirmedAt: serverTimestamp(), completedAt: serverTimestamp(), updatedAt: serverTimestamp()
      });
      await syncPublicTrack(tid, { status: 'completed', expired: true });
      if (trip?.driverId) await updateDoc(doc(ctx.db, 'taxi_drivers', trip.driverId), { completedTrips: increment(1) }).catch(() => {});
      if (trip?.vehicleId) await updateDoc(doc(ctx.db, 'taxi_vehicles', trip.vehicleId), { completedTrips: increment(1), totalEarnings: increment(Number(trip.estimatedFare || 0)) }).catch(() => {});
      ctx.showToast('شكراً لاستخدامك تكسي هلا بيك — اكتملت الرحلة');
    } catch (err) { ctx.showToast('تعذر تأكيد الاكتمال: ' + err.message, 'error'); }
  });

  // Passenger Cancel Trip
  root.querySelector('#tpCancelTripBtn')?.addEventListener('click', async e => {
    const tid = e.currentTarget.dataset.tid;
    const reason = window.prompt('اذكر سبب إلغاء الرحلة (اختياري):');
    if (reason === null) return;
    try {
      await updateDoc(doc(ctx.db, 'taxi_trips', tid), {
        status: 'cancelled', cancelledBy: 'passenger',
        cancelReason: reason || 'إلغاء من قبل الراكب', updatedAt: serverTimestamp()
      });
      await syncPublicTrack(tid, { status: 'cancelled', expired: true });
      ctx.showToast('تم إلغاء الرحلة');
    } catch (err) { ctx.showToast('تعذر إلغاء الرحلة: ' + err.message, 'error'); }
  });

  // Passenger Rates Driver (1-5 stars after completion)
  root.querySelectorAll('.js-p-rate-driver').forEach(btn => {
    btn.addEventListener('click', async () => {
      const tid = btn.dataset.tid;
      const did = btn.dataset.did;
      const stars = Number(btn.dataset.stars || 5);
      const comment = window.prompt(`تقييمك للسائق (${stars} نجوم) — أضف ملاحظة اختيارية:`) ?? '';
      try {
        await setDoc(doc(ctx.db, 'taxi_ratings', `${tid}_passenger`), {
          tripId: tid, driverId: did, raterRole: 'passenger',
          raterUid: ctx.state.user?.uid || '', stars, comment: comment.trim(),
          createdAt: serverTimestamp()
        });
        await updateDoc(doc(ctx.db, 'taxi_trips', tid), { passengerRated: true });
        // Recompute real average rating for the driver
        const rSnap = await getDocs(query(collection(ctx.db, 'taxi_ratings'), where('driverId', '==', did), where('raterRole', '==', 'passenger')));
        const vals = rSnap.docs.map(x => Number(x.data().stars || 0)).filter(v => v >= 1 && v <= 5);
        if (vals.length > 0) {
          const avg = Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;
          await updateDoc(doc(ctx.db, 'taxi_drivers', did), { ratingAvg: avg, ratingCount: vals.length }).catch(() => {});
        }
        taxiState.passengerRatedIds[tid] = true;
        ctx.showToast('شكراً لتقييم السائق');
        renderTaxiModuleOnly();
      } catch (err) { ctx.showToast('تعذر حفظ التقييم: ' + err.message, 'error'); }
    });
  });

  // Driver Rates Passenger (1-5 stars after completion)
  root.querySelectorAll('.js-d-rate-pass').forEach(btn => {
    btn.addEventListener('click', async () => {
      const tid = btn.dataset.tid;
      const puid = btn.dataset.puid;
      const stars = Number(btn.dataset.stars || 5);
      const comment = window.prompt(`تقييمك للراكب (${stars} نجوم) — أضف ملاحظة اختيارية:`) ?? '';
      try {
        await setDoc(doc(ctx.db, 'taxi_ratings', `${tid}_driver`), {
          tripId: tid, passengerUid: puid, driverId: taxiState.driverSession?.driverId || '',
          raterRole: 'driver', stars, comment: comment.trim(), createdAt: serverTimestamp()
        });
        await updateDoc(doc(ctx.db, 'taxi_trips', tid), { driverRated: true });
        taxiState.driverRatedIds[tid] = true;
        ctx.showToast('تم حفظ تقييم الراكب');
        renderTaxiModuleOnly();
      } catch (err) { ctx.showToast('تعذر حفظ التقييم: ' + err.message, 'error'); }
    });
  });

  // Earnings range switch & PDF export
  root.querySelectorAll('[data-earn-range]').forEach(btn => {
    btn.addEventListener('click', () => {
      taxiState.earningsRange = btn.dataset.earnRange;
      renderTaxiModuleOnly();
    });
  });
  root.querySelector('#drvExportPdfBtn')?.addEventListener('click', exportDriverMonthlyPdf);

  // Driver Online Toggle & Active Vehicle
  root.querySelector('#tdActiveVehSel')?.addEventListener('change', async e => {
    const vid = e.target.value;
    if (!taxiState.driverSession?.driverId || !vid) return;
    try {
      await updateDoc(doc(ctx.db, 'taxi_drivers', taxiState.driverSession.driverId), { activeVehicleId: vid });
      taxiState.driverRecord.activeVehicleId = vid;
      attachDriverTripsListener();
      ctx.showToast('تم اختيار السيارة النشطة');
    } catch (_) {}
  });

  root.querySelector('#tdToggleOnlineBtn')?.addEventListener('click', async () => {
    const dId = taxiState.driverSession?.driverId;
    if (!dId) return;
    const nextOnline = !taxiState.driverRecord?.isOnline;
    const vehId = root.querySelector('#tdActiveVehSel')?.value || taxiState.driverRecord?.activeVehicleId;
    if (nextOnline && !vehId) { ctx.showToast('يرجى اختيار سيارة معتمدة أولاً', 'error'); return; }
    try {
      const updates = { isOnline: nextOnline, activeVehicleId: vehId, lastStatusAt: serverTimestamp() };
      if (nextOnline) {
        try { const gps = await getCurrentGps(); updates.lastLat = gps.lat; updates.lastLng = gps.lng; } catch (_) {}
      }
      await updateDoc(doc(ctx.db, 'taxi_drivers', dId), updates);
      taxiState.driverRecord = { ...taxiState.driverRecord, ...updates };
      attachDriverTripsListener();
      ctx.showToast(nextOnline ? 'أنت الآن متصل وتستقبل الطلبات' : 'تم إيقاف استقبال الطلبات');
      renderTaxiModuleOnly();
    } catch (err) { ctx.showToast('تعذر تحديث الحالة: ' + err.message, 'error'); }
  });

  // Driver Accept Trip (atomic runTransaction)
  root.querySelectorAll('.js-drv-accept-trip').forEach(btn => {
    btn.addEventListener('click', async () => {
      const tid = btn.dataset.tid;
      const d = taxiState.driverRecord;
      const veh = taxiState.driverVehicles.find(v => v.id === d?.activeVehicleId);
      if (!d || !veh || isDocExpired(veh)) { ctx.showToast('تأكد من اختيار سيارة معتمدة ومستنداتها سارية', 'error'); return; }
      btn.disabled = true;
      try {
        const tripRef = doc(ctx.db, 'taxi_trips', tid);
        await runTransaction(ctx.db, async tx => {
          const snap = await tx.get(tripRef);
          if (!snap.exists()) throw new Error('الرحلة غير موجودة');
          const cur = snap.data();
          if (cur.status !== 'searching' || cur.driverId) throw new Error('تم قبول هذه الرحلة من قبل سائق آخر');
          tx.update(tripRef, {
            status: 'accepted',
            driverId: d.id,
            driverName: d.fullName || '',
            driverPhone: d.phone || '',
            driverRatingAvg: Number(d.ratingAvg || 0),
            driverRatingCount: Number(d.ratingCount || 0),
            vehicleId: veh.id,
            vehicleLabel: `${veh.model || ''} ${veh.color || ''}`.trim(),
            plateNumber: veh.plateNumber || '',
            acceptedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
        });
        await syncPublicTrack(tid, {
          status: 'accepted', driverName: d.fullName || '',
          vehicleLabel: `${veh.model || ''} ${veh.color || ''}`.trim(), plateNumber: veh.plateNumber || ''
        });
        ctx.showToast('تم قبول الرحلة بنجاح — انطلق إلى موقع الراكب');
      } catch (err) { ctx.showToast(err.message || 'تعذر قبول الرحلة', 'error'); }
      finally { btn.disabled = false; }
    });
  });

  // Driver Decline / Skip Trip
  root.querySelectorAll('.js-drv-decline-trip').forEach(btn => {
    btn.addEventListener('click', async () => {
      const tid = btn.dataset.tid;
      const dId = taxiState.driverSession?.driverId;
      if (!dId) return;
      try {
        const tripRef = doc(ctx.db, 'taxi_trips', tid);
        await runTransaction(ctx.db, async tx => {
          const snap = await tx.get(tripRef);
          if (!snap.exists()) return;
          const cur = snap.data();
          if (cur.status !== 'searching') return;
          const declined = Array.from(new Set([...(cur.declinedDriverIds || []), dId]));
          const queue = (cur.dispatchQueue || []).filter(id => !declined.includes(id));
          if (queue.length > 0) {
            tx.update(tripRef, {
              declinedDriverIds: declined, offeredDriverId: queue[0],
              dispatchQueue: queue.slice(1), dispatchRadiusKm: Math.min(50, Number(cur.dispatchRadiusKm || 5) * 2),
              updatedAt: serverTimestamp()
            });
          } else {
            tx.update(tripRef, {
              declinedDriverIds: declined, offeredDriverId: '',
              openToAllOnline: true, dispatchRadiusKm: 50, updatedAt: serverTimestamp()
            });
          }
        });
        ctx.showToast('تم تخطي الطلب');
      } catch (_) {}
    });
  });

  // Driver Step Transitions (includes arrivedAtMs for 5-min timer & round-trip steps)
  root.querySelectorAll('.js-drv-step-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const tid = btn.dataset.tid;
      const next = btn.dataset.next;
      const trip = taxiState.driverActiveTrip;
      if (!tid || !next) return;
      try {
        const updates = { status: next, updatedAt: serverTimestamp() };
        if (next === 'arrived') {
          updates.arrivedAt = serverTimestamp();
          updates.arrivedAtMs = Date.now();
        }
        if (next === 'started') updates.destinationLocked = true;
        if (next === 'completed') updates.completedAt = serverTimestamp();
        await updateDoc(doc(ctx.db, 'taxi_trips', tid), updates);
        await syncPublicTrack(tid, { status: next, expired: next === 'completed' });
        if (next === 'completed' && trip) {
          const fare = Number(trip.estimatedFare || 0);
          if (trip.driverId) await updateDoc(doc(ctx.db, 'taxi_drivers', trip.driverId), { completedTrips: increment(1) }).catch(() => {});
          if (trip.vehicleId) await updateDoc(doc(ctx.db, 'taxi_vehicles', trip.vehicleId), { completedTrips: increment(1), totalEarnings: increment(fare) }).catch(() => {});
          await loadDriverData();
        }
        ctx.showToast('تم تحديث حالة الرحلة');
      } catch (err) { ctx.showToast('تعذر تحديث الحالة: ' + err.message, 'error'); }
    });
  });

  // Driver No-Show (after 5-minute free wait)
  root.querySelector('#drvNoShowBtn')?.addEventListener('click', async e => {
    const tid = e.currentTarget.dataset.tid;
    const trip = taxiState.driverActiveTrip;
    if (!trip || getWaitElapsedSeconds(trip) < FREE_WAIT_SECONDS) {
      ctx.showToast('لم تنتهِ مهلة الانتظار المجانية (5 دقائق) بعد', 'warn');
      return;
    }
    try {
      await updateDoc(doc(ctx.db, 'taxi_trips', tid), {
        status: 'cancelled',
        cancelledBy: 'driver_no_show',
        cancelReason: 'الراكب لم يحضر بعد انتهاء مهلة الانتظار المجانية (5 دقائق)',
        updatedAt: serverTimestamp()
      });
      await syncPublicTrack(tid, { status: 'cancelled', expired: true });
      if (trip.driverId) await updateDoc(doc(ctx.db, 'taxi_drivers', trip.driverId), { cancelledTrips: increment(1) }).catch(() => {});
      if (trip.vehicleId) await updateDoc(doc(ctx.db, 'taxi_vehicles', trip.vehicleId), { cancelledTrips: increment(1) }).catch(() => {});
      ctx.showToast('تم تسجيل عدم حضور الراكب وإلغاء الرحلة');
    } catch (err) { ctx.showToast('تعذر الإلغاء: ' + err.message, 'error'); }
  });

  // Driver Cancel Active Trip with Reason
  root.querySelectorAll('.js-drv-cancel-trip').forEach(btn => {
    btn.addEventListener('click', async () => {
      const tid = btn.dataset.tid;
      const reason = window.prompt('اذكر سبب إلغاء الرحلة:');
      if (!reason) return;
      const trip = taxiState.driverActiveTrip;
      try {
        await updateDoc(doc(ctx.db, 'taxi_trips', tid), {
          status: 'cancelled', cancelledBy: 'driver', cancelReason: reason, updatedAt: serverTimestamp()
        });
        await syncPublicTrack(tid, { status: 'cancelled', expired: true });
        if (trip?.driverId) await updateDoc(doc(ctx.db, 'taxi_drivers', trip.driverId), { cancelledTrips: increment(1) }).catch(() => {});
        if (trip?.vehicleId) await updateDoc(doc(ctx.db, 'taxi_vehicles', trip.vehicleId), { cancelledTrips: increment(1) }).catch(() => {});
        ctx.showToast('تم إلغاء الرحلة وتسجيل السبب');
      } catch (err) { ctx.showToast('تعذر إلغاء الرحلة: ' + err.message, 'error'); }
    });
  });

  // Driver login / register mode switch
  root.querySelectorAll('[data-drv-mode]').forEach(btn => {
    btn.addEventListener('click', () => { taxiState.driverMode = btn.dataset.drvMode; renderTaxiModuleOnly(); });
  });
  const srcSel = root.querySelector('#tdRegSource');
  const promInp = root.querySelector('#tdRegPromoter');
  srcSel?.addEventListener('change', () => { promInp?.classList.toggle('hidden', srcSel.value !== 'promoter'); });

  // Driver Login
  root.querySelector('#taxiDriverLoginForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const phone = normPhone(root.querySelector('#tdLoginPhone').value);
    const pass = root.querySelector('#tdLoginPass').value;
    if (!phone || !pass) return;
    const btn = root.querySelector('#tdLoginSubmitBtn');
    btn.disabled = true;
    try {
      const snap = await getDocs(query(collection(ctx.db, 'taxi_drivers'), where('phone', '==', phone)));
      if (snap.empty) throw new Error('رقم الهاتف غير مسجل كسائق');
      const dDoc = snap.docs[0];
      const data = dDoc.data();
      if (!data.passwordHash || !data.passwordSalt) throw new Error('الحساب غير مهيأ لتسجيل الدخول');
      const check = await hashDriverPassword(pass, data.passwordSalt);
      if (check.hash !== data.passwordHash) throw new Error('كلمة المرور غير صحيحة');
      taxiState.driverSession = { driverId: dDoc.id, phone: data.phone, fullName: data.fullName };
      saveDriverSessionLocal(taxiState.driverSession);
      await loadDriverData();
      attachDriverTripsListener();
      ctx.showToast('تم تسجيل دخول السائق بنجاح');
      renderTaxiModuleOnly();
    } catch (err) { ctx.showToast(err.message || 'تعذر تسجيل الدخول', 'error'); }
    finally { btn.disabled = false; }
  });

  // Driver Registration
  root.querySelector('#taxiDriverRegForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = root.querySelector('#tdRegSubmitBtn');
    btn.disabled = true;
    try {
      const fullName = root.querySelector('#tdRegName').value.trim();
      const phone = normPhone(root.querySelector('#tdRegPhone').value);
      const pass = root.querySelector('#tdRegPass').value;
      const source = root.querySelector('#tdRegSource').value;
      const promoterName = root.querySelector('#tdRegPromoter').value.trim();
      if (pass.length < 6) throw new Error('كلمة المرور يجب أن تكون 6 أحرف على الأقل');
      const existing = await getDocs(query(collection(ctx.db, 'taxi_drivers'), where('phone', '==', phone)));
      if (!existing.empty) throw new Error('هذا الرقم مسجل مسبقاً كسائق');
      const drvPhoto = await ctx.compressImageFile(root.querySelector('#tdRegPhoto').files[0], 400, 0.75);
      const drvLic = await ctx.compressImageFile(root.querySelector('#tdRegLicense').files[0], 800, 0.8);
      const vehPhoto = await ctx.compressImageFile(root.querySelector('#tdVehPhoto').files[0], 600, 0.75);
      const vehDoc = await ctx.compressImageFile(root.querySelector('#tdVehDocPhoto').files[0], 800, 0.8);
      const { salt, hash } = await hashDriverPassword(pass);
      const ver = Number(taxiState.terms.version || 1);
      const dRef = await addDoc(collection(ctx.db, 'taxi_drivers'), {
        fullName, phone, passwordHash: hash, passwordSalt: salt,
        source, promoterName: source === 'promoter' ? promoterName : '',
        ownerUid: ctx.state.user?.uid || '', gov: 'البصرة',
        photoUrl: drvPhoto, licensePhotoUrl: drvLic,
        status: 'pending', suspendReason: '', isOnline: false, activeVehicleId: '',
        termsVersion: ver, termsAcceptedAt: serverTimestamp(),
        ratingAvg: 0, ratingCount: 0, completedTrips: 0, cancelledTrips: 0,
        createdAt: serverTimestamp()
      });
      const vRef = await addDoc(collection(ctx.db, 'taxi_vehicles'), {
        driverId: dRef.id,
        model: root.querySelector('#tdVehModel').value.trim(),
        color: root.querySelector('#tdVehColor').value.trim(),
        plateNumber: root.querySelector('#tdVehPlate').value.trim(),
        capacity: Number(root.querySelector('#tdVehCapacity').value || 4),
        registrationExpiry: root.querySelector('#tdVehRegExp').value,
        insuranceExpiry: '', carPhotoUrl: vehPhoto, docPhotoUrl: vehDoc,
        status: 'pending', suspendReason: '',
        completedTrips: 0, cancelledTrips: 0, totalEarnings: 0, createdAt: serverTimestamp()
      });
      await updateDoc(dRef, { activeVehicleId: vRef.id }).catch(() => {});
      taxiState.driverSession = { driverId: dRef.id, phone, fullName };
      saveDriverSessionLocal(taxiState.driverSession);
      await loadDriverData();
      attachDriverTripsListener();
      ctx.showToast('تم إرسال طلب تسجيل السائق والسيارة للمراجعة');
      renderTaxiModuleOnly();
    } catch (err) { ctx.showToast(err.message || 'تعذر إرسال الطلب', 'error'); }
    finally { btn.disabled = false; }
  });

  // Driver Logout
  root.querySelector('#taxiDriverLogoutBtn')?.addEventListener('click', async () => {
    const dId = taxiState.driverSession?.driverId;
    if (dId && taxiState.driverRecord?.isOnline) await updateDoc(doc(ctx.db, 'taxi_drivers', dId), { isOnline: false }).catch(() => {});
    taxiState.driverSession = null;
    taxiState.driverRecord = null;
    taxiState.driverVehicles = [];
    taxiState.driverOfferedTrips = [];
    taxiState.driverActiveTrip = null;
    taxiState.driverCompletedTrips = [];
    if (unsubDriverTrips) { unsubDriverTrips(); unsubDriverTrips = null; }
    saveDriverSessionLocal(null);
    ctx.showToast('تم تسجيل خروج السائق');
    renderTaxiModuleOnly();
  });

  root.querySelector('#taxiToggleAddVehicleBtn')?.addEventListener('click', () => {
    root.querySelector('#taxiAddVehicleForm')?.classList.toggle('hidden');
  });

  root.querySelector('#taxiAddVehicleForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    if (!taxiState.driverSession?.driverId) return;
    const btn = root.querySelector('#tvSubmitBtn');
    btn.disabled = true;
    try {
      const carPhotoUrl = await ctx.compressImageFile(root.querySelector('#tvCarPhoto').files[0], 600, 0.75);
      const docPhotoUrl = await ctx.compressImageFile(root.querySelector('#tvDocPhoto').files[0], 800, 0.8);
      await addDoc(collection(ctx.db, 'taxi_vehicles'), {
        driverId: taxiState.driverSession.driverId,
        model: root.querySelector('#tvModel').value.trim(),
        color: root.querySelector('#tvColor').value.trim(),
        plateNumber: root.querySelector('#tvPlate').value.trim(),
        capacity: Number(root.querySelector('#tvCapacity').value || 4),
        registrationExpiry: root.querySelector('#tvRegExp').value,
        insuranceExpiry: root.querySelector('#tvInsExp').value || '',
        carPhotoUrl, docPhotoUrl, status: 'pending', suspendReason: '',
        completedTrips: 0, cancelledTrips: 0, totalEarnings: 0, createdAt: serverTimestamp()
      });
      await loadDriverData();
      ctx.showToast('تم إرسال طلب إضافة السيارة الجديدة للمراجعة');
      renderTaxiModuleOnly();
    } catch (err) { ctx.showToast(err.message || 'تعذر إضافة السيارة', 'error'); }
    finally { btn.disabled = false; }
  });

  root.querySelector('#taxiReqEditProfileBtn')?.addEventListener('click', async () => {
    const details = window.prompt('اكتب تفاصيل التعديل المطلوب على بياناتك:');
    if (!details) return;
    await addDoc(collection(ctx.db, 'taxi_requests'), { driverId: taxiState.driverSession.driverId, type: 'edit_driver', details, status: 'pending', createdAt: serverTimestamp() });
    ctx.showToast('تم إرسال طلب التعديل إلى الإدارة');
  });

  root.querySelectorAll('.js-taxi-req-replace').forEach(btn => {
    btn.addEventListener('click', async () => {
      const details = window.prompt('اكتب بيانات السيارة البديلة المقترحة:');
      if (!details) return;
      await addDoc(collection(ctx.db, 'taxi_requests'), { driverId: taxiState.driverSession.driverId, vehicleId: btn.dataset.vid, type: 'replace_vehicle', details, status: 'pending', createdAt: serverTimestamp() });
      ctx.showToast('تم إرسال طلب استبدال السيارة للإدارة');
    });
  });

  root.querySelectorAll('.js-taxi-req-review').forEach(btn => {
    btn.addEventListener('click', async () => {
      const details = window.prompt('اكتب توضيحك أو سبب طلب إعادة المراجعة:');
      if (!details) return;
      await addDoc(collection(ctx.db, 'taxi_requests'), { driverId: taxiState.driverSession.driverId, vehicleId: btn.dataset.vid, type: 'review_vehicle', details, status: 'pending', createdAt: serverTimestamp() });
      ctx.showToast('تم إرسال طلب إعادة المراجعة');
    });
  });

  // Admin handlers
  root.querySelector('#taToggleServiceBtn')?.addEventListener('click', async () => {
    const nextActive = !taxiState.serviceStatus.active;
    const pauseMessage = root.querySelector('#taPauseMsgInput')?.value.trim() || '';
    await setDoc(doc(ctx.db, 'taxi_config', 'service_status'), { active: nextActive, pauseMessage, updatedBy: ctx.auth.currentUser?.email || '', updatedAt: serverTimestamp() });
    taxiState.serviceStatus = { active: nextActive, pauseMessage };
    ctx.showToast(nextActive ? 'تم تشغيل خدمة التكسي' : 'تم إيقاف خدمة التكسي مؤقتاً');
    renderTaxiModuleOnly();
  });

  root.querySelector('#taSavePricingBtn')?.addEventListener('click', async () => {
    const nextPricing = {
      baseFare: Number(root.querySelector('#taBaseFare')?.value || 1500),
      approxPerKm: Number(root.querySelector('#taPerKm')?.value || 500),
      minFare: Number(root.querySelector('#taMinFare')?.value || 2000),
      roundTripFactor: Number(root.querySelector('#taRoundFactor')?.value || 1.85),
      note: DEFAULT_PRICING.note, updatedBy: ctx.auth.currentUser?.email || '', updatedAt: serverTimestamp()
    };
    await setDoc(doc(ctx.db, 'taxi_config', 'pricing'), nextPricing);
    taxiState.pricing = { ...DEFAULT_PRICING, ...nextPricing };
    ctx.showToast('تم حفظ إعدادات الأجرة التقديرية');
    renderTaxiModuleOnly();
  });

  root.querySelector('#taSaveTermsBtn')?.addEventListener('click', async () => {
    const content = root.querySelector('#taTermsTextarea')?.value.trim();
    if (!content) return;
    const nextVer = Number(taxiState.terms.version || 1) + 1;
    await setDoc(doc(ctx.db, 'taxi_config', 'terms'), { version: nextVer, content, updatedBy: ctx.auth.currentUser?.email || '', updatedAt: serverTimestamp() });
    taxiState.terms = { version: nextVer, content };
    ctx.showToast(`تم حفظ الشروط وإصدار النسخة v${nextVer}`);
    renderTaxiModuleOnly();
  });

  root.querySelectorAll('.js-adm-drv-ok').forEach(btn => {
    btn.addEventListener('click', async () => {
      await updateDoc(doc(ctx.db, 'taxi_drivers', btn.dataset.admDrvOk), { status: 'approved', suspendReason: '', approvedAt: serverTimestamp() });
      await loadAdminTaxiData(); ctx.showToast('تمت الموافقة وتفعيل السائق'); renderTaxiModuleOnly();
    });
  });
  root.querySelectorAll('.js-adm-drv-rej').forEach(btn => {
    btn.addEventListener('click', async () => {
      await updateDoc(doc(ctx.db, 'taxi_drivers', btn.dataset.admDrvRej), { status: 'rejected' });
      await loadAdminTaxiData(); ctx.showToast('تم رفض طلب السائق', 'warn'); renderTaxiModuleOnly();
    });
  });
  root.querySelectorAll('.js-adm-drv-stop').forEach(btn => {
    btn.addEventListener('click', async () => {
      const reason = window.prompt('اذكر سبب إيقاف السائق:') || 'إيقاف إداري';
      await updateDoc(doc(ctx.db, 'taxi_drivers', btn.dataset.admDrvStop), { status: 'suspended', isOnline: false, suspendReason: reason });
      await loadAdminTaxiData(); ctx.showToast('تم إيقاف السائق'); renderTaxiModuleOnly();
    });
  });
  root.querySelectorAll('.js-adm-veh-ok').forEach(btn => {
    btn.addEventListener('click', async () => {
      await updateDoc(doc(ctx.db, 'taxi_vehicles', btn.dataset.admVehOk), { status: 'approved', suspendReason: '', approvedAt: serverTimestamp() });
      await loadAdminTaxiData(); ctx.showToast('تم اعتماد السيارة'); renderTaxiModuleOnly();
    });
  });
  root.querySelectorAll('.js-adm-veh-stop').forEach(btn => {
    btn.addEventListener('click', async () => {
      const reason = window.prompt('اذكر سبب إيقاف السيارة:') || 'إيقاف إداري';
      await updateDoc(doc(ctx.db, 'taxi_vehicles', btn.dataset.admVehStop), { status: 'suspended', suspendReason: reason });
      await loadAdminTaxiData(); ctx.showToast('تم إيقاف السيارة'); renderTaxiModuleOnly();
    });
  });
  root.querySelectorAll('.js-adm-req-done').forEach(btn => {
    btn.addEventListener('click', async () => {
      await updateDoc(doc(ctx.db, 'taxi_requests', btn.dataset.admReqDone), { status: 'reviewed', reviewedAt: serverTimestamp() });
      await loadAdminTaxiData(); ctx.showToast('تم تعليم الطلب كمراجَع'); renderTaxiModuleOnly();
    });
  });
}

export function destroyTaxiListeners() {
  cleanupListeners();
  taxiState.listenersReadyFor = '';
}
