/**
 * تكسي هلا بيك — وحدة مستقلة كاملة (المراحل 1 و 2 و 3 و 4)
 * خرائط OpenStreetMap/Leaflet مجانية 100% + بحث Nominatim + مسار ووقت OSRM
 * قبول ذري يمنع تكرار قبول الرحلة (runTransaction) + تتبع مباشر + 7 حالات + دفع نقدي
 * تقييم بعد الرحلة + شكاوى + زر طوارئ + تغيير الوجهة بموافقة سعر جديدة
 */
import {
  collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  query, where, onSnapshot, runTransaction, serverTimestamp, increment
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

let ctx = null;
let taxiMap = null;
let pickupMarker = null;
let destMarker = null;
let driverMarker = null;
let routeLayer = null;

let taxiConfigCache = {
  serviceActive: true,
  activeGovs: ['البصرة'],
  baseFare: 1500,
  perKmFare: 500,
  minFare: 2000,
  officialLaunchDate: '2026-12-23'
};

let taxiAdminSubTab = 'drivers_pending';
let myDriverRecord = null;
let taxiViewTab = 'map';
let mapPickMode = 'dest'; // 'pickup' | 'dest'
let tripType = 'one_way'; // 'one_way' | 'round_trip'
let searchDebounceTimer = null;

let pickupPt = null; // { lat, lng, label }
let destPt = null;   // { lat, lng, label }
let lastQuote = null; // { distanceKm, durationMin, fare }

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

function haversineKm(a, b) {
  const R = 6371;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLng = (b.lng - a.lng) * Math.PI / 180;
  const x = Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) *
    Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

function computeFareFromDistance(distanceKm) {
  const base = Number(taxiConfigCache.baseFare || 1500);
  const perKm = Number(taxiConfigCache.perKmFare || 500);
  const minF = Number(taxiConfigCache.minFare || 2000);
  return roundTo250(Math.max(minF, base + distanceKm * perKm));
}

async function fetchRouteAndQuote(a, b) {
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=full&geometries=geojson`;
    const res = await fetch(url);
    const data = await res.json();
    const r = data?.routes?.[0];
    if (r) {
      const distanceKm = Number((r.distance / 1000).toFixed(2));
      const durationMin = Math.max(2, Math.round(r.duration / 60));
      const fare = computeFareFromDistance(distanceKm);
      return { distanceKm, durationMin, fare, geojson: r.geometry };
    }
  } catch (_) {}
  const airKm = haversineKm(a, b);
  const distanceKm = Number((airKm * 1.28).toFixed(2));
  const durationMin = Math.max(3, Math.round(distanceKm * 2.2));
  const fare = computeFareFromDistance(distanceKm);
  return { distanceKm, durationMin, fare, geojson: null };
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
    accepted: 'تم قبول الطلب',
    arriving: 'السائق في الطريق إليك',
    arrived: 'السائق وصل إلى موقعك',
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
  if (src === 'delegate') return `مندوب ميداني${delName ? ` (${esc(delName)})` : ''}`;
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
  releaseTaxiWakeLock();
}

function startDriverGpsWatch() {
  if (!navigator.geolocation || !ctx?.state?.user?.uid) return;
  if (gpsWatchId !== null) return;
  acquireTaxiWakeLock();
  const uid = ctx.state.user.uid;
  let lastPush = 0;
  gpsWatchId = navigator.geolocation.watchPosition(pos => {
    const lat = pos.coords.latitude;
    const lng = pos.coords.longitude;
    const now = Date.now();
    if (now - lastPush < 5000) return;
    lastPush = now;
    updateDoc(doc(ctx.db, 'taxi_drivers', uid), {
      currentLat: lat,
      currentLng: lng,
      lastLocAt: serverTimestamp()
    }).catch(() => {});
  }, () => {}, { enableHighAccuracy: true, maximumAge: 5000, timeout: 12000 });
}

export async function loadTaxiConfig() {
  if (!ctx?.db) return taxiConfigCache;
  try {
    const snap = await getDoc(doc(ctx.db, 'taxi_config', 'settings'));
    if (snap.exists()) taxiConfigCache = { ...taxiConfigCache, ...snap.data() };
  } catch (_) {}
  return taxiConfigCache;
}

function updateMapOverlays() {
  if (!taxiMap || typeof window.L === 'undefined') return;
  if (pickupPt) {
    if (pickupMarker) pickupMarker.setLatLng([pickupPt.lat, pickupPt.lng]);
    else pickupMarker = window.L.circleMarker([pickupPt.lat, pickupPt.lng], {
      radius: 9, fillColor: '#15803d', color: '#fff', weight: 3, fillOpacity: 1
    }).addTo(taxiMap).bindPopup('نقطة الانطلاق');
  }
  if (destPt) {
    if (destMarker) destMarker.setLatLng([destPt.lat, destPt.lng]);
    else destMarker = window.L.circleMarker([destPt.lat, destPt.lng], {
      radius: 9, fillColor: '#dc2626', color: '#fff', weight: 3, fillOpacity: 1
    }).addTo(taxiMap).bindPopup('الوجهة');
  }
}

function drawRouteOnMap(geojson, a, b) {
  if (!taxiMap || typeof window.L === 'undefined') return;
  if (routeLayer) { taxiMap.removeLayer(routeLayer); routeLayer = null; }
  if (geojson) {
    routeLayer = window.L.geoJSON(geojson, {
      style: { color: '#7a0e2b', weight: 5, opacity: 0.9 }
    }).addTo(taxiMap);
    try { taxiMap.fitBounds(routeLayer.getBounds(), { padding: [26, 26] }); } catch (_) {}
  } else if (a && b) {
    routeLayer = window.L.polyline([[a.lat, a.lng], [b.lat, b.lng]], {
      color: '#7a0e2b', weight: 4, dashArray: '6 6'
    }).addTo(taxiMap);
    try { taxiMap.fitBounds(routeLayer.getBounds(), { padding: [26, 26] }); } catch (_) {}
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
  const mult = tripType === 'round_trip' ? 2 : 1;
  const q = {
    ...rawQ,
    distanceKm: Number((rawQ.distanceKm * mult).toFixed(2)),
    durationMin: Math.round(rawQ.durationMin * mult),
    fare: roundTo250(rawQ.fare * mult),
    tripType
  };
  lastQuote = q;
  drawRouteOnMap(rawQ.geojson, pickupPt, destPt);
  box.innerHTML = `
    <div class="taxi-quote-grid">
      <div><span>المسافة ${tripType === 'round_trip' ? '(ذهاب وإياب)' : '(ذهاب)'}</span><strong>${q.distanceKm} كم</strong></div>
      <div><span>الوقت المتوقع</span><strong>${q.durationMin} دقيقة</strong></div>
      <div><span>السعر النقدي</span><strong style="color:#7a0e2b;">${q.fare.toLocaleString()} د.ع</strong></div>
    </div>
    <label class="taxi-agree-row">
      <input id="taxiAgreeFareChk" type="checkbox" style="width:auto;" />
      <span>أوافق على السعر المحدد (${q.fare.toLocaleString()} د.ع) والدفع نقداً للسائق عند الوصول.</span>
    </label>
    <button id="taxiRequestRideBtn" type="button" class="btn-primary full-w" disabled>اطلب تكسي هلا بيك الآن</button>
  `;
  const chk = document.getElementById('taxiAgreeFareChk');
  const reqBtn = document.getElementById('taxiRequestRideBtn');
  chk?.addEventListener('change', () => {
    if (reqBtn) reqBtn.disabled = !chk.checked;
  });
  reqBtn?.addEventListener('click', submitPassengerRideRequest);
}

async function submitPassengerRideRequest() {
  if (!ctx?.state?.user?.uid) { toast('يرجى تسجيل الدخول أولاً', 'error'); return; }
  if (!pickupPt || !destPt || !lastQuote) { toast('حدد نقطة الانطلاق والوجهة أولاً', 'error'); return; }
  const btn = document.getElementById('taxiRequestRideBtn');
  if (btn) btn.disabled = true;
  try {
    const uid = ctx.state.user.uid;
    const passengerName = ctx.state.userProfile?.name || ctx.state.user?.displayName || 'راكب';
    const passengerPhone = ctx.state.userProfile?.phone || '';
    const ref = await addDoc(collection(ctx.db, 'taxi_rides'), {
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
      fareApprovedByPatient: true,
      paymentMethod: 'cash',
      tripType: lastQuote.tripType || 'one_way',
      status: 'searching',
      cancelReason: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    toast('تم إرسال طلب الرحلة — جاري البحث عن أقرب سائق');
    listenToPassengerActiveRide(uid);
    return ref.id;
  } catch (err) {
    toast('تعذر إرسال الطلب: ' + (err.code || err.message), 'error');
    if (btn) btn.disabled = false;
  }
}

function listenToLiveDriverLocation(driverUid) {
  if (unsubLiveDriver) { unsubLiveDriver(); unsubLiveDriver = null; }
  if (!driverUid) return;
  unsubLiveDriver = onSnapshot(doc(ctx.db, 'taxi_drivers', driverUid), snap => {
    if (!snap.exists()) return;
    const d = snap.data();
    if (d.currentLat && d.currentLng && taxiMap && typeof window.L !== 'undefined') {
      if (driverMarker) driverMarker.setLatLng([d.currentLat, d.currentLng]);
      else {
        driverMarker = window.L.marker([d.currentLat, d.currentLng], {
          icon: window.L.divIcon({
            className: 'taxi-live-car-icon',
            html: '<div style="background:#7a0e2b;color:#f5cf6e;border:2px solid #f5cf6e;border-radius:50%;width:30px;height:30px;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:13px;">T</div>',
            iconSize: [30, 30]
          })
        }).addTo(taxiMap).bindPopup('السيارة في طريقها إليك');
      }
      if (pickupPt) {
        const kmLeft = haversineKm({ lat: d.currentLat, lng: d.currentLng }, pickupPt);
        const etaEl = document.getElementById('taxiLiveEtaTxt');
        if (etaEl) etaEl.textContent = `الوقت التقريبي لوصول السيارة: ${Math.max(1, Math.round(kmLeft * 2.5))} دقيقة (${kmLeft.toFixed(1)} كم)`;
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

    activeRide = live || null;
    if (live?.driverUid && ['accepted', 'arriving', 'arrived', 'started'].includes(live.status)) {
      listenToLiveDriverLocation(live.driverUid);
    } else if (unsubLiveDriver) {
      unsubLiveDriver(); unsubLiveDriver = null;
      if (driverMarker && taxiMap) { taxiMap.removeLayer(driverMarker); driverMarker = null; }
    }
    renderPassengerRideStatusCard(live, latestDone);
  });
}

function renderPassengerRideStatusCard(live, toRate) {
  const box = document.getElementById('taxiActiveRideBox');
  const bookingControls = document.getElementById('taxiBookingControls');
  if (!box) return;

  if (!live && !toRate) {
    box.classList.add('hidden');
    if (bookingControls) bookingControls.classList.remove('hidden');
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
        <button type="button" class="btn-secondary full-w" id="taxiSkipRateBtn">تخطي</button>
      </div>
    `;
    box.querySelectorAll('.taxi-rate-btn').forEach(b => {
      b.addEventListener('click', async () => {
        try {
          await addDoc(collection(ctx.db, 'taxi_ratings'), {
            rideId: b.dataset.rid,
            driverUid: b.dataset.duid,
            patientUid: ctx.state.user.uid,
            stars: Number(b.dataset.star),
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
        <div>الانطلاق: <strong>${esc(live.pickup?.label || 'موقعك المحدد')}</strong></div>
        <div>الوجهة: <strong>${esc(live.destination?.label || 'الوجهة المحددة')}</strong></div>
        <div>المسافة: <strong>${live.distanceKm || '-'} كم</strong> • المدة: <strong>${live.durationMin || '-'} دقيقة</strong></div>
      </div>
      ${live.driverUid ? `
        <div class="taxi-driver-card-mini">
          <div>السائق: <strong>${esc(live.driverName || '')}</strong></div>
          <div>السيارة: <strong>${esc(live.carInfo || '')} — لوحة: ${esc(live.plateNumber || '')}</strong></div>
          <div id="taxiLiveEtaTxt" style="font-size:12px; color:#7a0e2b; font-weight:700; margin-top:4px;">جاري تحديد موقع السيارة المباشر...</div>
          ${live.driverPhone ? `<a href="tel:${esc(live.driverPhone)}" class="btn-book full-w" style="margin-top:6px; text-align:center; text-decoration:none; display:block;">اتصال بالسائق (${esc(live.driverPhone)})</a>` : ''}
        </div>
      ` : `<p class="hint-text" style="margin:6px 0;">بانتظار قبول أقرب سائق معتمد...</p>`}

      <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:8px;">
        <button type="button" class="btn-gold" id="taxiChangeDestBtn" style="flex:1;">تغيير الوجهة</button>
        <button type="button" class="btn-danger-soft" id="taxiCancelRideBtn" style="flex:1;">إلغاء الرحلة</button>
      </div>
      <div style="display:flex; gap:6px; margin-top:6px;">
        <button type="button" class="btn-secondary" id="taxiReportIssueBtn" style="flex:1; font-size:12px;">تقديم شكوى</button>
        <button type="button" class="btn-danger-soft" id="taxiEmergencyBtn" style="flex:1; font-size:12px;">زر طوارئ (104)</button>
      </div>
    </div>
  `;

  document.getElementById('taxiCancelRideBtn')?.addEventListener('click', async () => {
    const reason = prompt('سبب إلغاء الرحلة (اختياري):', 'تغيير في الخطة');
    if (reason === null) return;
    try {
      await updateDoc(doc(ctx.db, 'taxi_rides', live.id), {
        status: 'cancelled',
        cancelReason: reason,
        cancelledBy: 'patient',
        updatedAt: serverTimestamp()
      });
      toast('تم إلغاء الرحلة');
    } catch (err) { toast('تعذر الإلغاء: ' + (err.code || err.message), 'error'); }
  });

  document.getElementById('taxiChangeDestBtn')?.addEventListener('click', async () => {
    const queryTxt = prompt('أدخل اسم الوجهة الجديدة في البصرة:');
    if (!queryTxt) return;
    try {
      const r = await searchNominatim(queryTxt);
      if (!r) { toast('لم يتم العثور على الوجهة الجديدة', 'warn'); return; }
      const q = await fetchRouteAndQuote(live.pickup, r);
      const ok = confirm(`الوجهة الجديدة: ${r.label}\nالمسافة: ${q.distanceKm} كم\nالسعر الجديد: ${q.fare.toLocaleString()} د.ع\nهل توافق على اعتماد التغيير؟`);
      if (!ok) return;
      await updateDoc(doc(ctx.db, 'taxi_rides', live.id), {
        destination: r,
        distanceKm: q.distanceKm,
        durationMin: q.durationMin,
        fare: q.fare,
        fareApprovedByPatient: true,
        updatedAt: serverTimestamp()
      });
      destPt = r;
      updateMapOverlays();
      drawRouteOnMap(q.geojson, live.pickup, r);
      toast('تم تحديث الوجهة واعتماد السعر الجديد');
    } catch (err) { toast('تعذر التعديل: ' + (err.code || err.message), 'error'); }
  });

  document.getElementById('taxiReportIssueBtn')?.addEventListener('click', () => reportTaxiIssue(live, 'complaint'));
  document.getElementById('taxiEmergencyBtn')?.addEventListener('click', () => triggerTaxiEmergency(live, 'patient'));
}

async function reportTaxiIssue(ride, type = 'complaint') {
  const txt = prompt('اكتب تفاصيل الشكوى أو البلاغ:');
  if (!txt) return;
  try {
    await addDoc(collection(ctx.db, 'taxi_issues'), {
      rideId: ride?.id || '',
      reporterUid: ctx.state.user.uid,
      reporterName: ctx.state.userProfile?.name || ctx.state.user?.displayName || 'مستخدم',
      type,
      details: txt,
      createdAt: serverTimestamp()
    });
    toast('تم إرسال البلاغ للإدارة بنجاح');
  } catch (err) { toast('تعذر الإرسال: ' + (err.code || err.message), 'error'); }
}

async function triggerTaxiEmergency(ride, role) {
  const ok = confirm('تنبيه طوارئ! سيتم إرسال بلاغ فوري لإدارة تكسي هلا بيك وفتح الاتصال بشرطة النجدة (104). هل تريد المتابعة؟');
  if (!ok) return;
  try {
    await addDoc(collection(ctx.db, 'taxi_issues'), {
      rideId: ride?.id || '',
      reporterUid: ctx.state.user.uid,
      reporterName: ctx.state.userProfile?.name || ctx.state.user?.displayName || role,
      type: 'emergency',
      details: `بلاغ طوارئ عاجل من (${role}) خلال الرحلة ${ride?.id || ''}`,
      createdAt: serverTimestamp()
    });
    toast('تم إرسال بلاغ الطوارئ للإدارة', 'error');
  } catch (_) {}
  window.location.href = 'tel:104';
}

async function searchNominatim(qText) {
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=iq&q=${encodeURIComponent(qText + ' البصرة')}`;
  const res = await fetch(url);
  const arr = await res.json();
  if (arr && arr[0]) {
    return {
      lat: Number(arr[0].lat),
      lng: Number(arr[0].lon),
      label: arr[0].display_name.split(',').slice(0, 2).join(' - ')
    };
  }
  return null;
}

function ensureLeafletMap() {
  const el = document.getElementById('taxiMapCanvas');
  if (!el) return;
  if (typeof window.L === 'undefined') {
    el.innerHTML = `<div class="taxi-map-fallback">تعذر تحميل مكتبة الخريطة حالياً؛ تأكد من اتصال الإنترنت.</div>`;
    return;
  }
  if (taxiMap) {
    setTimeout(() => { try { taxiMap.invalidateSize(); } catch (_) {} }, 150);
    return;
  }
  taxiMap = window.L.map(el, { zoomControl: true }).setView(DEFAULT_BASRA_CENTER, 13);
  window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap'
  }).addTo(taxiMap);

  taxiMap.on('click', ev => {
    const pt = {
      lat: Number(ev.latlng.lat.toFixed(6)),
      lng: Number(ev.latlng.lng.toFixed(6)),
      label: `${ev.latlng.lat.toFixed(4)}, ${ev.latlng.lng.toFixed(4)}`
    };
    if (mapPickMode === 'pickup') {
      pickupPt = pt;
      const pInp = document.getElementById('taxiPickupLabel');
      if (pInp) pInp.value = pt.label;
      toast('تم تحديد نقطة الانطلاق من الخريطة');
    } else {
      destPt = pt;
      const dInp = document.getElementById('taxiDestInput');
      if (dInp) dInp.value = pt.label;
      toast('تم تحديد الوجهة من الخريطة');
    }
    updateMapOverlays();
    recalcAndRenderQuote();
  });

  if (navigator.geolocation && !pickupPt) {
    navigator.geolocation.getCurrentPosition(pos => {
      pickupPt = {
        lat: Number(pos.coords.latitude.toFixed(6)),
        lng: Number(pos.coords.longitude.toFixed(6)),
        label: 'موقعي الحالي (GPS)'
      };
      const pInp = document.getElementById('taxiPickupLabel');
      if (pInp) pInp.value = pickupPt.label;
      taxiMap.setView([pickupPt.lat, pickupPt.lng], 15);
      updateMapOverlays();
    }, () => {}, { timeout: 7000 });
  }
}

export async function openTaxiView() {
  const wrap = document.getElementById('taxiViewBody');
  if (!wrap) return;
  await loadTaxiConfig();
  if (ctx?.state?.user?.uid) {
    try {
      const dSnap = await getDoc(doc(ctx.db, 'taxi_drivers', ctx.state.user.uid));
      myDriverRecord = dSnap.exists() ? { id: dSnap.id, ...dSnap.data() } : null;
    } catch (_) { myDriverRecord = null; }
  }
  renderTaxiViewShell();
}

function renderTaxiViewShell() {
  const wrap = document.getElementById('taxiViewBody');
  if (!wrap) return;
  const freeYr = computeFreeYearDates(taxiConfigCache.officialLaunchDate);
  wrap.innerHTML = `
    <div class="taxi-top-tabs">
      <button type="button" class="taxi-tab-btn ${taxiViewTab === 'map' ? 'active' : ''}" data-tx-tab="map">اطلب تكسي</button>
      ${myDriverRecord?.status === 'approved'
        ? `<button type="button" class="taxi-tab-btn ${taxiViewTab === 'driver' ? 'active' : ''}" data-tx-tab="driver">لوحة السائق</button>`
        : `<button type="button" class="taxi-tab-btn ${taxiViewTab === 'driver' ? 'active' : ''}" data-tx-tab="driver">${myDriverRecord ? 'ملفي كسائق' : 'سجّل كسائق'}</button>`}
      <button type="button" class="taxi-tab-btn ${taxiViewTab === 'history' ? 'active' : ''}" data-tx-tab="history">رحلاتي</button>
    </div>

    <div id="taxiTabMap" class="${taxiViewTab === 'map' ? '' : 'hidden'}">
      <div id="taxiActiveRideBox" class="hidden"></div>
      <div class="card-box" style="padding:10px; margin-bottom:10px;">
        <div id="taxiMapCanvas" class="taxi-map-canvas"></div>
        <div id="taxiBookingControls" style="margin-top:8px;">
          <div style="display:flex; gap:6px; margin-bottom:6px;">
            <button type="button" class="taxi-pick-btn ${mapPickMode === 'pickup' ? 'active' : ''}" id="pickModePickupBtn">تحديد الانطلاق من الخريطة</button>
            <button type="button" class="taxi-pick-btn ${mapPickMode === 'dest' ? 'active' : ''}" id="pickModeDestBtn">تحديد الوجهة من الخريطة</button>
          </div>
          <div class="field-group" style="margin-bottom:6px;">
            <input id="taxiPickupLabel" type="text" placeholder="موقع الانطلاق (GPS تلقائي أو اضغط على الخريطة)" value="${esc(pickupPt?.label || '')}" readonly />
          </div>
          <div style="display:flex; gap:6px;">
            <input id="taxiDestInput" type="text" placeholder="اكتب اسم الوجهة المقترحة في البصرة..." value="${esc(destPt?.label || '')}" autocomplete="off" style="flex:1;" />
            <button type="button" id="taxiSearchDestBtn" class="btn-gold" style="padding:0 14px;">بحث</button>
          </div>
          <div id="taxiDestSuggestions" class="taxi-suggestions-list hidden"></div>
          <div class="taxi-trip-type-row">
            <button type="button" id="tripTypeOneWayBtn" class="taxi-trip-btn ${tripType === 'one_way' ? 'active' : ''}">رحلة ذهاب فقط</button>
            <button type="button" id="tripTypeRoundBtn" class="taxi-trip-btn ${tripType === 'round_trip' ? 'active' : ''}">رحلة ذهاب وإياب</button>
          </div>
          <div id="taxiQuoteBox" class="hidden" style="margin-top:10px; padding:10px; border-radius:12px; background:rgba(122,14,43,0.06); border:1px solid rgba(122,14,43,0.2);"></div>
        </div>
      </div>
    </div>

    <div id="taxiTabDriver" class="${taxiViewTab === 'driver' ? '' : 'hidden'}">

      <div id="taxiSelfDriverBox"></div>
    </div>

    <div id="taxiTabHistory" class="${taxiViewTab === 'history' ? '' : 'hidden'}">
      <div id="taxiHistoryBox" class="card-box" style="text-align:center;">جاري تحميل سجل الرحلات...</div>
    </div>
  `;

  wrap.querySelectorAll('.taxi-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      taxiViewTab = btn.dataset.txTab;
      renderTaxiViewShell();
    });
  });

  if (taxiViewTab === 'map') {
    ensureLeafletMap();
    document.getElementById('pickModePickupBtn')?.addEventListener('click', () => {
      mapPickMode = 'pickup';
      document.getElementById('pickModePickupBtn').classList.add('active');
      document.getElementById('pickModeDestBtn').classList.remove('active');
      toast('اضغط على الخريطة لتحديد نقطة الانطلاق');
    });
    document.getElementById('pickModeDestBtn')?.addEventListener('click', () => {
      mapPickMode = 'dest';
      document.getElementById('pickModeDestBtn').classList.add('active');
      document.getElementById('pickModePickupBtn').classList.remove('active');
      toast('اضغط على الخريطة لتحديد الوجهة');
    });
    document.getElementById('tripTypeOneWayBtn')?.addEventListener('click', () => {
      tripType = 'one_way';
      document.getElementById('tripTypeOneWayBtn')?.classList.add('active');
      document.getElementById('tripTypeRoundBtn')?.classList.remove('active');
      if (pickupPt && destPt) recalcAndRenderQuote();
    });
    document.getElementById('tripTypeRoundBtn')?.addEventListener('click', () => {
      tripType = 'round_trip';
      document.getElementById('tripTypeRoundBtn')?.classList.add('active');
      document.getElementById('tripTypeOneWayBtn')?.classList.remove('active');
      if (pickupPt && destPt) recalcAndRenderQuote();
    });
    document.getElementById('taxiDestInput')?.addEventListener('input', ev => {
      const val = (ev.target.value || '').trim();
      const box = document.getElementById('taxiDestSuggestions');
      if (!box) return;
      if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
      if (val.length < 2) { box.classList.add('hidden'); box.innerHTML = ''; return; }
      searchDebounceTimer = setTimeout(async () => {
        try {
          const url = `https://nominatim.openstreetmap.org/search?format=json&limit=5&countrycodes=iq&q=${encodeURIComponent(val + ' البصرة')}`;
          const res = await fetch(url);
          const arr = await res.json();
          if (!arr?.length) { box.classList.add('hidden'); return; }
          box.classList.remove('hidden');
          box.innerHTML = arr.map((it, i) => `<button type="button" class="taxi-sugg-item" data-sidx="${i}">${esc(it.display_name.split(',').slice(0, 3).join(' - '))}</button>`).join('');
          box.querySelectorAll('.taxi-sugg-item').forEach(b => {
            b.addEventListener('click', () => {
              const pick = arr[Number(b.dataset.sidx)];
              if (!pick) return;
              destPt = { lat: Number(pick.lat), lng: Number(pick.lon), label: pick.display_name.split(',').slice(0, 2).join(' - ') };
              document.getElementById('taxiDestInput').value = destPt.label;
              box.classList.add('hidden');
              updateMapOverlays();
              recalcAndRenderQuote();
            });
          });
        } catch (_) { box.classList.add('hidden'); }
      }, 420);
    });
    document.getElementById('taxiSearchDestBtn')?.addEventListener('click', async () => {
      const val = (document.getElementById('taxiDestInput')?.value || '').trim();
      if (!val) { toast('اكتب اسم الوجهة أولاً', 'warn'); return; }
      try {
        const res = await searchNominatim(val);
        if (!res) { toast('لم يتم العثور على المكان؛ يمكنك تحديده بالضغط على الخريطة', 'warn'); return; }
        destPt = res;
        document.getElementById('taxiDestInput').value = res.label;
        updateMapOverlays();
        recalcAndRenderQuote();
      } catch (_) { toast('تعذر البحث حالياً؛ اضغط على الخريطة لتحديد الوجهة', 'warn'); }
    });
    if (ctx?.state?.user?.uid) listenToPassengerActiveRide(ctx.state.user.uid);
    if (pickupPt && destPt) recalcAndRenderQuote();
  } else if (taxiViewTab === 'driver') {
    renderSelfDriverBox();
  } else if (taxiViewTab === 'history') {
    renderTaxiHistoryTab();
  }
}

async function renderTaxiHistoryTab() {
  const box = document.getElementById('taxiHistoryBox');
  if (!box || !ctx?.state?.user?.uid) return;
  const uid = ctx.state.user.uid;
  try {
    const [pSnap, dSnap] = await Promise.all([
      getDocs(query(collection(ctx.db, 'taxi_rides'), where('patientUid', '==', uid))).catch(() => null),
      getDocs(query(collection(ctx.db, 'taxi_rides'), where('driverUid', '==', uid))).catch(() => null)
    ]);
    const list = [
      ...(pSnap ? pSnap.docs.map(d => ({ id: d.id, role: 'راكب', ...d.data() })) : []),
      ...(dSnap ? dSnap.docs.map(d => ({ id: d.id, role: 'سائق', ...d.data() })) : [])
    ];
    if (!list.length) {
      box.innerHTML = 'لا توجد رحلات مسجلة بعد.';
      return;
    }
    box.style.textAlign = 'right';
    box.innerHTML = list.map(r => `
      <div class="doc-card" style="padding:10px; margin-bottom:8px;">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <strong>${r.role}: ${esc(r.destination?.label || 'رحلة')}</strong>
          <span class="taxi-badge taxi-badge-ok">${Number(r.fare || 0).toLocaleString()} د.ع</span>
        </div>
        <div style="font-size:12px; opacity:0.85; margin-top:4px;">الحالة: ${rideStateLabel(r.status)}${r.cancelReason ? ` — السبب: ${esc(r.cancelReason)}` : ''}</div>
      </div>
    `).join('');
  } catch (err) {
    box.innerHTML = 'تعذر تحميل السجل: ' + esc(err.code || err.message);
  }
}

function renderDriverLiveDashboard() {
  const box = document.getElementById('taxiSelfDriverBox');
  if (!box || !myDriverRecord) return;
  const isOnline = Boolean(myDriverRecord.isOnline);
  box.innerHTML = `
    <div class="card-box" style="margin-bottom:10px;">
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <div>
          <strong style="color:#7a0e2b; display:block;">${esc(myDriverRecord.fullName || '')}</strong>
          <span style="font-size:12px;">${esc(myDriverRecord.carBrand || '')} • ${esc(myDriverRecord.plateNumber || '')}</span>
        </div>
        <button id="taxiDriverToggleOnlineBtn" type="button" class="${isOnline ? 'btn-book' : 'btn-danger-soft'}" style="padding:8px 14px;">
          ${isOnline ? 'متصل — استقبال الرحلات' : 'غير متصل (تشغيل)'}
        </button>
      </div>
    </div>
    <div id="taxiDriverActiveRideBox"></div>
    <div id="taxiDriverIncomingRidesBox"></div>
  `;

  document.getElementById('taxiDriverToggleOnlineBtn')?.addEventListener('click', async () => {
    const next = !Boolean(myDriverRecord.isOnline);
    try {
      await updateDoc(doc(ctx.db, 'taxi_drivers', myDriverRecord.id), {
        isOnline: next,
        updatedAt: serverTimestamp()
      });
      myDriverRecord.isOnline = next;
      if (next) {
        startDriverGpsWatch();
        listenToIncomingRidesForDriver();
      } else {
        stopDriverGpsWatch();
        if (unsubOpenRides) { unsubOpenRides(); unsubOpenRides = null; }
      }
      toast(next ? 'أصبحت متاحاً لاستقبال طلبات الرحلات' : 'تم إيقاف استقبال الطلبات');
      renderDriverLiveDashboard();
    } catch (err) {
      toast('تعذر التحديث (تأكد من تحديث قواعد Firestore للسائق): ' + (err.code || err.message), 'error');
    }
  });

  if (isOnline) {
    startDriverGpsWatch();
    listenToIncomingRidesForDriver();
  }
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
    if (!active) { box.innerHTML = ''; return; }
    startDriverGpsWatch();
    const nextStepMap = {
      accepted: { next: 'arriving', label: 'التوجه إلى الراكب' },
      arriving: { next: 'arrived', label: 'تأكيد الوصول إلى الراكب' },
      arrived: { next: 'started', label: 'بدء الرحلة' },
      started: { next: 'completed', label: 'إنهاء الرحلة (استلام النقد)' }
    };
    const step = nextStepMap[active.status];
    box.innerHTML = `
      <div class="card-box" style="margin-bottom:10px; border:2px solid #7a0e2b;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
          <strong style="color:#7a0e2b;">رحلة نشطة: ${rideStateLabel(active.status)}</strong>
          <span class="taxi-badge taxi-badge-ok">${Number(active.fare || 0).toLocaleString()} د.ع</span>
        </div>
        <div class="taxi-info-lines">
          <div>الراكب: <strong>${esc(active.patientName || '')}</strong></div>
          <div>الانطلاق: <strong>${esc(active.pickup?.label || '')}</strong></div>
          <div>الوجهة: <strong>${esc(active.destination?.label || '')}</strong></div>
          <div>المسافة: <strong>${active.distanceKm || '-'} كم</strong></div>
        </div>
        ${active.patientPhone ? `<a href="tel:${esc(active.patientPhone)}" class="btn-secondary full-w" style="margin-top:8px; display:block; text-align:center; text-decoration:none;">اتصال بالراكب</a>` : ''}
        ${step ? `<button id="driverAdvanceRideBtn" type="button" class="btn-primary full-w" style="margin-top:8px;">${step.label}</button>` : ''}
        <div style="display:flex; gap:6px; margin-top:6px;">
          <button id="driverCancelRideBtn" type="button" class="btn-danger-soft" style="flex:1;">إلغاء الرحلة</button>
          <button id="driverEmergencyBtn" type="button" class="btn-danger-soft" style="flex:1;">طوارئ (104)</button>
        </div>
      </div>
    `;
    document.getElementById('driverAdvanceRideBtn')?.addEventListener('click', async () => {
      try {
        await updateDoc(doc(ctx.db, 'taxi_rides', active.id), {
          status: step.next,
          updatedAt: serverTimestamp()
        });
        if (step.next === 'completed') {
          await updateDoc(doc(ctx.db, 'taxi_drivers', myDriverRecord.id), {
            ridesCount: increment(1)
          }).catch(() => {});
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
    document.getElementById('driverEmergencyBtn')?.addEventListener('click', () => triggerTaxiEmergency(active, 'driver'));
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
      ...r,
      awayKm: r.pickup ? haversineKm({ lat: myLat, lng: myLng }, r.pickup) : 99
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
          <div>مسافة الرحلة: <strong>${r.distanceKm || '-'} كم</strong></div>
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
    toast('تم قبول الرحلة وتثبيتها عليك!');
  } catch (err) {
    toast(err.message || 'تعذر قبول الرحلة', 'warn');
  }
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
      <div class="field-group"><label>صورة إجازة السوق / الهوية *</label><input name="idPhoto" type="file" accept="image/*" required /></div>
      <button type="submit" class="btn-primary full-w">${submitLabel}</button>
    </form>
  `;
}

function renderSelfDriverBox() {
  const box = document.getElementById('taxiSelfDriverBox');
  if (!box) return;
  if (!ctx?.state?.user?.uid) {
    box.innerHTML = `<div class="card-box" style="text-align:center;">يرجى تسجيل الدخول أولاً للتسجيل كسائق.</div>`;
    return;
  }
  if (myDriverRecord && myDriverRecord.status === 'approved') {
    renderDriverLiveDashboard();
    return;
  }
  if (myDriverRecord && myDriverRecord.status !== 'needs_edit') {
    const fy = computeFreeYearDates(myDriverRecord.freeYearStart || taxiConfigCache.officialLaunchDate);
    box.innerHTML = `
      <div class="card-box">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <strong style="color:#7a0e2b;">${esc(myDriverRecord.fullName || '')}</strong>
          ${statusBadgeHtml(myDriverRecord.status)}
        </div>
        <div class="taxi-info-lines">
          <div>السيارة: <strong>${esc(myDriverRecord.carBrand || '')} ${esc(myDriverRecord.carModelYear || '')} — ${esc(myDriverRecord.carColor || '')}</strong></div>
          <div>رقم اللوحة: <strong>${esc(myDriverRecord.plateNumber || '')}</strong></div>
          <div>مصدر التسجيل: <strong>${sourceLabel(myDriverRecord.registrationSource, myDriverRecord.delegateName)}</strong></div>
          <div>السنة المجانية: <strong>${esc(myDriverRecord.freeYearStart || fy.start)} ← ${esc(myDriverRecord.freeYearEnd || fy.end)}</strong></div>
        </div>
        ${myDriverRecord.adminNote ? `<div class="taxi-admin-note">ملاحظة الإدارة: ${esc(myDriverRecord.adminNote)}</div>` : ''}
      </div>
    `;
    return;
  }

  box.innerHTML = `
    <div class="card-box">
      <h3 class="section-title" style="margin-top:0;">التسجيل الذاتي كسائق في تكسي هلا بيك</h3>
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
      const driverPhotoUrl = await compressImg(fd.get('driverPhoto'), 480, 0.72);
      const carPhotoUrl = await compressImg(fd.get('carPhoto'), 800, 0.7);
      const idPhotoUrl = await compressImg(fd.get('idPhoto'), 800, 0.7);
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
        driverPhotoUrl, carPhotoUrl, idPhotoUrl,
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

// ---------------- Field Delegate Taxi Section ----------------
export async function renderDelegateTaxiSection(container) {
  if (!container || !ctx?.state?.user?.uid) return;
  await loadTaxiConfig();
  const uid = ctx.state.user.uid;
  const delName = ctx.state.userProfile?.name || ctx.state.user?.displayName || 'مندوب هلا بيك';
  let mySubmitted = [];
  try {
    const snap = await getDocs(query(collection(ctx.db, 'taxi_drivers'), where('delegateUid', '==', uid)));
    mySubmitted = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (_) {}

  container.innerHTML = `
    <div class="card-box" style="margin-top:12px;">
      <h3 class="section-title" style="margin-top:0; color:#7a0e2b;">تكسي هلا بيك — تسجيل سائق جديد</h3>
      <p class="hint-text" style="margin-top:0;">الموافقة وتفعيل حساب السائق تتم من قبل الإدارة فقط.</p>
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
      const driverPhotoUrl = await compressImg(fd.get('driverPhoto'), 480, 0.72);
      const carPhotoUrl = await compressImg(fd.get('carPhoto'), 800, 0.7);
      const idPhotoUrl = await compressImg(fd.get('idPhoto'), 800, 0.7);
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
        driverPhotoUrl, carPhotoUrl, idPhotoUrl,
        registrationSource: 'delegate', delegateUid: uid, delegateName: delName,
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

// ---------------- Admin Taxi Panel ----------------
export async function renderAdminTaxiPanel(container) {
  if (!container || !isAdmin()) return;
  container.innerHTML = `<div class="card-box" style="text-align:center;">جاري تحميل بيانات تكسي هلا بيك...</div>`;
  await loadTaxiConfig();
  let drivers = [];
  let rides = [];
  let issues = [];
  try {
    const [dSnap, rSnap, iSnap] = await Promise.all([
      getDocs(collection(ctx.db, 'taxi_drivers')),
      getDocs(collection(ctx.db, 'taxi_rides')).catch(() => null),
      getDocs(collection(ctx.db, 'taxi_issues')).catch(() => null)
    ]);
    drivers = dSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    rides = rSnap ? rSnap.docs.map(r => ({ id: r.id, ...r.data() })) : [];
    issues = iSnap ? iSnap.docs.map(i => ({ id: i.id, ...i.data() })) : [];
  } catch (err) {
    container.innerHTML = `<div class="card-box">تعذر تحميل البيانات: ${esc(err.code || err.message)}</div>`;
    return;
  }

  const pendingCnt = drivers.filter(d => d.status !== 'approved').length;
  const approvedCnt = drivers.filter(d => d.status === 'approved').length;
  const fy = computeFreeYearDates(taxiConfigCache.officialLaunchDate);

  const delStatsMap = {};
  drivers.filter(d => d.registrationSource === 'delegate').forEach(d => {
    const key = d.delegateName || d.delegateUid || 'مندوب';
    if (!delStatsMap[key]) delStatsMap[key] = { total: 0, approved: 0, pending: 0 };
    delStatsMap[key].total += 1;
    if (d.status === 'approved') delStatsMap[key].approved += 1;
    else if (d.status === 'pending') delStatsMap[key].pending += 1;
  });

  let bodyHtml = '';
  if (taxiAdminSubTab === 'rides') {
    bodyHtml = rides.length === 0
      ? `<div class="card-box" style="text-align:center;">لا توجد رحلات مسجلة بعد.</div>`
      : rides.map(r => `
        <div class="card-box" style="margin-bottom:8px;">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <strong style="color:#7a0e2b;">${rideStateLabel(r.status)}</strong>
            <span class="taxi-badge taxi-badge-ok">${Number(r.fare || 0).toLocaleString()} د.ع</span>
          </div>
          <div class="taxi-info-lines">
            <div>الراكب: <strong>${esc(r.patientName || '')}</strong> • السائق: <strong>${esc(r.driverName || '—')}</strong></div>
            <div>الوجهة: <strong>${esc(r.destination?.label || '')}</strong></div>
            ${r.cancelReason ? `<div>سبب الإلغاء: <strong>${esc(r.cancelReason)}</strong></div>` : ''}
          </div>
        </div>
      `).join('');
  } else if (taxiAdminSubTab === 'issues') {
    bodyHtml = issues.length === 0
      ? `<div class="card-box" style="text-align:center;">لا توجد بلاغات أو شكاوى حالياً.</div>`
      : issues.map(i => `
        <div class="card-box" style="margin-bottom:8px; ${i.type === 'emergency' ? 'border:2px solid #dc2626;' : ''}">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <strong style="color:${i.type === 'emergency' ? '#dc2626' : '#7a0e2b'};">${i.type === 'emergency' ? 'بلاغ طوارئ عاجل' : 'شكوى رحلة'}</strong>
            <span class="pill-badge">${esc(i.reporterName || '')}</span>
          </div>
          <p style="font-size:13px; margin:6px 0;">${esc(i.details || '')}</p>
          <button type="button" class="btn-danger-soft taxi-del-issue-btn" data-iid="${esc(i.id)}">تمت المعالجة / حذف</button>
        </div>
      `).join('');
  } else if (taxiAdminSubTab === 'settings') {
    bodyHtml = `
      <form id="taxiAdminConfigForm" class="card-box form-stack">
        <h3 class="section-title" style="margin-top:0;">إعدادات تعرفة تكسي هلا بيك والسنة المجانية</h3>
        <label style="display:flex; align-items:center; gap:8px; font-weight:700; cursor:pointer;">
          <input name="serviceActive" type="checkbox" ${taxiConfigCache.serviceActive ? 'checked' : ''} style="width:auto;" />
          <span>الخدمة مفعّلة للمستخدمين</span>
        </label>
        <div class="grid-2">
          <div class="field-group"><label>فتح العداد (د.ع)</label><input name="baseFare" type="number" value="${Number(taxiConfigCache.baseFare || 1500)}" required /></div>
          <div class="field-group"><label>سعر الكيلومتر (د.ع)</label><input name="perKmFare" type="number" value="${Number(taxiConfigCache.perKmFare || 500)}" required /></div>
        </div>
        <div class="grid-2">
          <div class="field-group"><label>أقل سعر رحلة (د.ع)</label><input name="minFare" type="number" value="${Number(taxiConfigCache.minFare || 2000)}" required /></div>
          <div class="field-group"><label>تاريخ الإطلاق الرسمي</label><input name="officialLaunchDate" type="date" value="${esc(fy.start)}" required /></div>
        </div>
        <p class="hint-text" style="margin:0;">تنتهي السنة المجانية الموحدة في: <strong>${esc(fy.end)}</strong></p>
        <div class="field-group"><label>المحافظات المشمولة</label><input name="activeGovs" type="text" value="${esc((taxiConfigCache.activeGovs || ['البصرة']).join(', '))}" required /></div>
        <button type="submit" class="btn-primary full-w">حفظ إعدادات التكسي</button>
      </form>
    `;
  } else if (taxiAdminSubTab === 'add_driver') {
    bodyHtml = `<div class="card-box"><h3 class="section-title" style="margin-top:0;">إضافة سائق مباشرة من الإدارة</h3>${buildDriverRegFormHtml('taxiAdminAddDriverForm', 'إضافة واعتماد السائق مباشرة')}</div>`;
  } else if (taxiAdminSubTab === 'stats') {
    const keys = Object.keys(delStatsMap);
    bodyHtml = `<div class="card-box"><h3 class="section-title" style="margin-top:0;">إحصائيات تسجيل السائقين حسب المندوب</h3>${keys.length === 0 ? `<p class="hint-text" style="margin:0;">لا توجد تسجيلات عن طريق المندوبين حتى الآن.</p>` : keys.map(k => `<div class="doc-card" style="padding:10px; margin-bottom:6px; display:flex; justify-content:space-between;"><strong>${esc(k)}</strong><span>الإجمالي: ${delStatsMap[k].total} • مقبول: ${delStatsMap[k].approved} • معلق: ${delStatsMap[k].pending}</span></div>`).join('')}</div>`;
  } else {
    const filtered = taxiAdminSubTab === 'drivers_approved'
      ? drivers.filter(d => d.status === 'approved')
      : drivers.filter(d => d.status !== 'approved');
    bodyHtml = filtered.length === 0
      ? `<div class="card-box" style="text-align:center;">لا يوجد سائقون في هذا القسم حالياً.</div>`
      : filtered.map(d => `
        <div class="card-box" style="margin-bottom:10px;">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <strong style="color:#7a0e2b;">${esc(d.fullName || '')}</strong>
            ${statusBadgeHtml(d.status)}
          </div>
          <div class="taxi-info-lines">
            <div>الهاتف: <strong dir="ltr">${esc(d.phone || '')}</strong> • ${esc(d.gov || '')} - ${esc(d.district || '')}</div>
            <div>السيارة: <strong>${esc(d.carBrand || '')} ${esc(d.carModelYear || '')} • لوحة: ${esc(d.plateNumber || '')}</strong></div>
            <div>المصدر: <strong>${sourceLabel(d.registrationSource, d.delegateName)}</strong> • الرحلات: <strong>${Number(d.ridesCount || 0)}</strong></div>
            <div>السنة المجانية: <strong>${esc(d.freeYearStart || fy.start)} ← ${esc(d.freeYearEnd || fy.end)}</strong></div>
          </div>
          <div style="display:flex; gap:6px; margin-top:8px; flex-wrap:wrap;">
            ${d.driverPhotoUrl ? `<img src="${esc(d.driverPhotoUrl)}" class="taxi-doc-thumb" alt="السائق" />` : ''}
            ${d.carPhotoUrl ? `<img src="${esc(d.carPhotoUrl)}" class="taxi-doc-thumb" alt="السيارة" />` : ''}
            ${d.idPhotoUrl ? `<img src="${esc(d.idPhotoUrl)}" class="taxi-doc-thumb" alt="الهوية" />` : ''}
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
      <button type="button" class="atab-btn ${taxiAdminSubTab === 'settings' ? 'active' : ''}" data-tsub="settings">التعرفة</button>
      <button type="button" class="atab-btn ${taxiAdminSubTab === 'stats' ? 'active' : ''}" data-tsub="stats">المندوبون</button>
    </div>
    ${bodyHtml}
  `;

  container.querySelectorAll('[data-tsub]').forEach(btn => {
    btn.addEventListener('click', () => { taxiAdminSubTab = btn.dataset.tsub; renderAdminTaxiPanel(container); });
  });

  container.querySelectorAll('.taxi-del-issue-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      await deleteDoc(doc(ctx.db, 'taxi_issues', btn.dataset.iid)).catch(() => {});
      toast('تم حذف البلاغ');
      renderAdminTaxiPanel(container);
    });
  });

  document.getElementById('taxiAdminConfigForm')?.addEventListener('submit', async ev => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const govs = String(fd.get('activeGovs') || 'البصرة').split(/[,،]/).map(s => s.trim()).filter(Boolean);
    const nextCfg = {
      serviceActive: Boolean(ev.target.querySelector('[name="serviceActive"]')?.checked),
      baseFare: Number(fd.get('baseFare') || 1500),
      perKmFare: Number(fd.get('perKmFare') || 500),
      minFare: Number(fd.get('minFare') || 2000),
      officialLaunchDate: String(fd.get('officialLaunchDate') || new Date().toISOString().slice(0, 10)),
      activeGovs: govs.length ? govs : ['البصرة'],
      updatedAt: serverTimestamp()
    };
    await setDoc(doc(ctx.db, 'taxi_config', 'settings'), nextCfg, { merge: true });
    taxiConfigCache = { ...taxiConfigCache, ...nextCfg };
    toast('تم حفظ إعدادات تكسي هلا بيك بنجاح');
    renderAdminTaxiPanel(container);
  });

  document.getElementById('taxiAdminAddDriverForm')?.addEventListener('submit', async ev => {
    ev.preventDefault();
    const form = ev.target;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      const fd = new FormData(form);
      const driverPhotoUrl = await compressImg(fd.get('driverPhoto'), 480, 0.72);
      const carPhotoUrl = await compressImg(fd.get('carPhoto'), 800, 0.7);
      const idPhotoUrl = await compressImg(fd.get('idPhoto'), 800, 0.7);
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
        driverPhotoUrl, carPhotoUrl, idPhotoUrl,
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
    } catch (err) {
      toast('تعذرت الإضافة: ' + (err.code || err.message), 'error');
      if (btn) btn.disabled = false;
    }
  });

  container.querySelectorAll('.taxi-act-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.tdid;
      const act = btn.dataset.tact;
      try {
        if (act === 'delete') {
          await deleteDoc(doc(ctx.db, 'taxi_drivers', id));
          toast('تم حذف ملف السائق');
        } else {
          let note = '';
          if (act === 'needs_edit' || act === 'reject') note = prompt('ملاحظة للسائق/المندوب (اختياري):', '') || '';
          const newStatus = act === 'approve' ? 'approved' : (act === 'needs_edit' ? 'needs_edit' : 'rejected');
          await updateDoc(doc(ctx.db, 'taxi_drivers', id), { status: newStatus, adminNote: note, updatedAt: serverTimestamp() });
          toast('تم تحديث حالة السائق بنجاح');
        }
        renderAdminTaxiPanel(container);
      } catch (err) { toast('تعذر التنفيذ: ' + (err.code || err.message), 'error'); }
    });
  });
}


export async function openCaptainView() {
  const wrap = document.getElementById('taxiViewBody');
  if (!wrap) return;
  if (!ctx?.state?.user?.uid) {
    wrap.innerHTML = `<div class="card-box" style="text-align:center;">يرجى تسجيل الدخول أولاً.</div>`;
    return;
  }
  const uid = ctx.state.user.uid;
  let reqData = null;
  try {
    const snap = await getDoc(doc(ctx.db, 'delegate_requests', uid));
    reqData = snap.exists() ? snap.data() : null;
  } catch (_) {}

  if (reqData?.status === 'approved') {
    wrap.innerHTML = `<div id="captainApprovedBox"></div>`;
    await renderDelegateTaxiSection(document.getElementById('captainApprovedBox'));
    return;
  }

  if (reqData?.status === 'pending') {
    wrap.innerHTML = `
      <div class="card-box" style="text-align:center;">
        <h3 class="section-title" style="color:#7a0e2b;">طلبك ككابتن هلا بيك قيد المراجعة</h3>
        <p class="hint-text">تم استلام طلبك بنجاح. فور موافقة الإدارة يمكنك تسجيل السائقين مباشرة من حسابك.</p>
      </div>
    `;
    return;
  }

  wrap.innerHTML = `
    <div class="card-box">
      <h3 class="section-title" style="margin-top:0; color:#7a0e2b;">تسجيل كابتن هلا بيك</h3>
      <p class="hint-text" style="margin-top:0;">قدّم طلبك للانضمام ككابتن معتمد لتسجيل السائقين في تكسي هلا بيك (بانتظار موافقة الإدارة).</p>
      <form id="captainRegForm" class="form-stack">
        <div class="field-group"><label>الاسم الكامل *</label><input name="fullName" type="text" value="${esc(ctx.state.userProfile?.name || '')}" required /></div>
        <div class="field-group"><label>رقم الهاتف *</label><input name="phone" type="tel" value="${esc(ctx.state.userProfile?.phone || '')}" dir="ltr" required /></div>
        <div class="field-group"><label>المحافظة *</label><input name="gov" type="text" value="البصرة" required /></div>
        <div class="field-group"><label>القضاء / المنطقة *</label><input name="district" type="text" placeholder="مثال: قضاء الزبير" required /></div>
        <button type="submit" class="btn-primary full-w">إرسال طلب تسجيل كابتن هلا بيك</button>
      </form>
    </div>
  `;

  document.getElementById('captainRegForm')?.addEventListener('submit', async ev => {
    ev.preventDefault();
    const btn = ev.target.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      const fd = new FormData(ev.target);
      await setDoc(doc(ctx.db, 'delegate_requests', uid), {
        uid,
        name: String(fd.get('fullName') || '').trim(),
        phone: String(fd.get('phone') || '').trim(),
        gov: String(fd.get('gov') || 'البصرة').trim(),
        district: String(fd.get('district') || '').trim(),
        roleType: 'captain',
        status: 'pending',
        createdAt: serverTimestamp()
      }, { merge: true });
      toast('تم إرسال طلب تسجيل كابتن هلا بيك — بانتظار موافقة الإدارة');
      openCaptainView();
    } catch (err) {
      toast('تعذر إرسال الطلب: ' + (err.code || err.message), 'error');
      if (btn) btn.disabled = false;
    }
  });
}
