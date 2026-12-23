/**
 * تكسي هلا بيك — وحدة مستقلة (المرحلة 1 و 2)
 * تشمل:
 *  - إعدادات التعرفة، المناطق، وتاريخ الإطلاق الرسمي (لحساب السنة المجانية الموحدة لجميع السائقين)
 *  - خريطة تفاعلية مجانية 100% (Leaflet + OpenStreetMap) قابلة للتبديل لاحقاً إلى Google Maps
 *  - 3 طرق لتسجيل السائقين (ذاتي + عن طريق المندوب الميداني + عن طريق الإدارة) — فئة موحدة بدون تصنيفات
 *  - لوحة إدارة تكسي هلا بيك كاملة (اعتماد، رفض، طلب تعديلات، إضافة سائق، سجل السائق، إحصائيات المندوبين)
 *  - عزل كامل عن نظام حجز العيادات والصيدليات والمستشفيات وهلا كودي
 */
import {
  collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  query, where, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";

let ctx = null;
let taxiMap = null;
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

function computeFreeYearDates(launchDateStr) {
  const startStr = launchDateStr || taxiConfigCache.officialLaunchDate || new Date().toISOString().slice(0, 10);
  const startDate = new Date(startStr + 'T00:00:00Z');
  if (Number.isNaN(startDate.getTime())) {
    const now = new Date();
    const end = new Date(now);
    end.setFullYear(end.getFullYear() + 1);
    return {
      start: now.toISOString().slice(0, 10),
      end: end.toISOString().slice(0, 10)
    };
  }
  const endDate = new Date(startDate);
  endDate.setUTCFullYear(endDate.getUTCFullYear() + 1);
  return {
    start: startDate.toISOString().slice(0, 10),
    end: endDate.toISOString().slice(0, 10)
  };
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

export async function loadTaxiConfig() {
  if (!ctx?.db) return taxiConfigCache;
  try {
    const snap = await getDoc(doc(ctx.db, 'taxi_config', 'settings'));
    if (snap.exists()) {
      taxiConfigCache = { ...taxiConfigCache, ...snap.data() };
    }
  } catch (_) {}
  return taxiConfigCache;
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
  window.L.marker(DEFAULT_BASRA_CENTER).addTo(taxiMap).bindPopup('البصرة — تكسي هلا بيك').openPopup();
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(pos => {
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      taxiMap.setView([lat, lng], 15);
      window.L.circleMarker([lat, lng], {
        radius: 9, fillColor: '#7a0e2b', color: '#f5cf6e', weight: 3, fillOpacity: 0.95
      }).addTo(taxiMap).bindPopup('موقعك الحالي');
    }, () => {}, { timeout: 6000 });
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
    } catch (_) {
      myDriverRecord = null;
    }
  }
  renderTaxiViewShell();
}

function renderTaxiViewShell() {
  const wrap = document.getElementById('taxiViewBody');
  if (!wrap) return;
  const freeYr = computeFreeYearDates(taxiConfigCache.officialLaunchDate);
  wrap.innerHTML = `
    <div class="taxi-top-tabs">
      <button type="button" class="taxi-tab-btn ${taxiViewTab === 'map' ? 'active' : ''}" data-tx-tab="map">الخريطة والرحلة</button>
      <button type="button" class="taxi-tab-btn ${taxiViewTab === 'driver' ? 'active' : ''}" data-tx-tab="driver">${myDriverRecord ? 'ملفي كسائق' : 'سجّل كسائق'}</button>
    </div>

    <div id="taxiTabMap" class="${taxiViewTab === 'map' ? '' : 'hidden'}">
      <div class="card-box" style="padding:10px; margin-bottom:10px;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
          <strong style="color:#7a0e2b;">تكسي هلا بيك — ${esc((taxiConfigCache.activeGovs || ['البصرة']).join('، '))}</strong>
          <span class="taxi-badge ${taxiConfigCache.serviceActive ? 'taxi-badge-ok' : 'taxi-badge-wait'}">${taxiConfigCache.serviceActive ? 'الخريطة جاهزة' : 'قريباً'}</span>
        </div>
        <div id="taxiMapCanvas" class="taxi-map-canvas"></div>
        <div class="taxi-tariff-strip">
          <span>فتح العداد: <strong>${Number(taxiConfigCache.baseFare || 0).toLocaleString()} د.ع</strong></span>
          <span>لكل كم: <strong>${Number(taxiConfigCache.perKmFare || 0).toLocaleString()} د.ع</strong></span>
          <span>أقل رحلة: <strong>${Number(taxiConfigCache.minFare || 0).toLocaleString()} د.ع</strong></span>
        </div>
        <p class="hint-text" style="margin:8px 0 0; text-align:center;">نظام الخريطة المجانية (OpenStreetMap) جاهز الآن. سيتم تفعيل تحديد الوجهة وحساب السعر وطلب السيارة في المرحلة 3 مباشرة بعد اعتماد السائقين.</p>
      </div>
    </div>

    <div id="taxiTabDriver" class="${taxiViewTab === 'driver' ? '' : 'hidden'}">
      <div class="card-box" style="margin-bottom:10px; background:rgba(212,164,55,0.08); border:1.5px solid rgba(212,164,55,0.5);">
        <strong style="display:block; color:#7a0e2b; margin-bottom:4px;">السنة الأولى مجانية لجميع السائقين</strong>
        <p class="hint-text" style="margin:0;">تاريخ الإطلاق الرسمي الموحّد: <strong>${esc(freeYr.start)}</strong> — تنتهي السنة المجانية في: <strong>${esc(freeYr.end)}</strong>. جميع السيارات المقبولة ضمن نظام واحد موحد بدون تصنيفات.</p>
      </div>
      <div id="taxiSelfDriverBox"></div>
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
  } else {
    renderSelfDriverBox();
  }
}

function buildDriverRegFormHtml(formId, submitLabel) {
  return `
    <form id="${formId}" class="form-stack">
      <div class="field-group">
        <label>الاسم الكامل للسائق *</label>
        <input name="fullName" type="text" placeholder="الاسم الثلاثي" required />
      </div>
      <div class="field-group">
        <label>رقم هاتف السائق *</label>
        <input name="phone" type="tel" placeholder="07XXXXXXXXX" dir="ltr" required />
      </div>
      <div class="field-group">
        <label>المحافظة *</label>
        <input name="gov" type="text" value="البصرة" required />
      </div>
      <div class="field-group">
        <label>القضاء / المنطقة *</label>
        <input name="district" type="text" placeholder="مثال: قضاء الزبير" required />
      </div>
      <div class="grid-2">
        <input name="carBrand" type="text" placeholder="نوع السيارة (مثال: كيا سيراتو) *" required />
        <input name="carModelYear" type="text" placeholder="الموديل (مثال: 2022) *" required />
      </div>
      <div class="grid-2">
        <input name="carColor" type="text" placeholder="اللون *" required />
        <input name="plateNumber" type="text" placeholder="رقم اللوحة *" required />
      </div>
      <div class="field-group">
        <label>صورة السائق الشخصية *</label>
        <input name="driverPhoto" type="file" accept="image/*" required />
      </div>
      <div class="field-group">
        <label>صورة السيارة *</label>
        <input name="carPhoto" type="file" accept="image/*" required />
      </div>
      <div class="field-group">
        <label>صورة إجازة السوق / الهوية *</label>
        <input name="idPhoto" type="file" accept="image/*" required />
      </div>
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
          <div>حالة الرسوم: <strong>${esc(myDriverRecord.feeStatusLabel || 'مجاني (السنة الأولى)')}</strong></div>
          <div>عدد الرحلات المكتملة: <strong>${Number(myDriverRecord.ridesCount || 0)}</strong></div>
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
        driverPhotoUrl,
        carPhotoUrl,
        idPhotoUrl,
        registrationSource: 'self',
        delegateUid: null,
        delegateName: null,
        status: 'pending',
        isOnline: false,
        freeYearStart: fy.start,
        freeYearEnd: fy.end,
        feeStatus: 'free_first_year',
        feeStatusLabel: 'مجاني (السنة الأولى)',
        ridesCount: 0,
        adminNote: '',
        auditLog: [{ action: 'submitted_self', by: uid, at: new Date().toISOString() }],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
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
    const q = query(collection(ctx.db, 'taxi_drivers'), where('delegateUid', '==', uid));
    const snap = await getDocs(q);
    mySubmitted = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (_) {}

  container.innerHTML = `
    <div class="card-box" style="margin-top:12px;">
      <h3 class="section-title" style="margin-top:0; color:#7a0e2b;">تكسي هلا بيك — تسجيل سائق جديد</h3>
      <p class="hint-text" style="margin-top:0;">التسجيل خلال السنة الأولى مجاني تماماً ولا يحق طلب أي مبلغ من السائق. الموافقة والتفعيل تتم من الإدارة فقط.</p>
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
        driverPhotoUrl,
        carPhotoUrl,
        idPhotoUrl,
        registrationSource: 'delegate',
        delegateUid: uid,
        delegateName: delName,
        status: 'pending',
        isOnline: false,
        freeYearStart: fy.start,
        freeYearEnd: fy.end,
        feeStatus: 'free_first_year',
        feeStatusLabel: 'مجاني (السنة الأولى)',
        ridesCount: 0,
        adminNote: '',
        auditLog: [{ action: 'submitted_by_delegate', by: uid, byName: delName, at: new Date().toISOString() }],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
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
  try {
    const snap = await getDocs(collection(ctx.db, 'taxi_drivers'));
    drivers = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (err) {
    container.innerHTML = `<div class="card-box">تعذر تحميل السائقين (تأكد من نشر قواعد Firestore الجديدة): ${esc(err.code || err.message)}</div>`;
    return;
  }

  const pendingCnt = drivers.filter(d => d.status === 'pending' || d.status === 'needs_edit').length;
  const approvedCnt = drivers.filter(d => d.status === 'approved').length;

  const delStatsMap = {};
  drivers.filter(d => d.registrationSource === 'delegate').forEach(d => {
    const key = d.delegateName || d.delegateUid || 'مندوب';
    if (!delStatsMap[key]) delStatsMap[key] = { total: 0, approved: 0, pending: 0 };
    delStatsMap[key].total += 1;
    if (d.status === 'approved') delStatsMap[key].approved += 1;
    else if (d.status === 'pending') delStatsMap[key].pending += 1;
  });

  const fy = computeFreeYearDates(taxiConfigCache.officialLaunchDate);

  let bodyHtml = '';
  if (taxiAdminSubTab === 'settings') {
    bodyHtml = `
      <form id="taxiAdminConfigForm" class="card-box form-stack">
        <h3 class="section-title" style="margin-top:0;">إعدادات تعرفة تكسي هلا بيك والسنة المجانية</h3>
        <label style="display:flex; align-items:center; gap:8px; font-weight:700; cursor:pointer;">
          <input name="serviceActive" type="checkbox" ${taxiConfigCache.serviceActive ? 'checked' : ''} style="width:auto;" />
          <span>الخدمة مفعّلة للمستخدمين</span>
        </label>
        <div class="grid-2">
          <div class="field-group">
            <label>فتح العداد (د.ع)</label>
            <input name="baseFare" type="number" value="${Number(taxiConfigCache.baseFare || 1500)}" required />
          </div>
          <div class="field-group">
            <label>سعر الكيلومتر (د.ع)</label>
            <input name="perKmFare" type="number" value="${Number(taxiConfigCache.perKmFare || 500)}" required />
          </div>
        </div>
        <div class="grid-2">
          <div class="field-group">
            <label>أقل سعر رحلة (د.ع)</label>
            <input name="minFare" type="number" value="${Number(taxiConfigCache.minFare || 2000)}" required />
          </div>
          <div class="field-group">
            <label>تاريخ الإطلاق الرسمي (للسنة المجانية)</label>
            <input name="officialLaunchDate" type="date" value="${esc(fy.start)}" required />
          </div>
        </div>
        <p class="hint-text" style="margin:0;">تنتهي السنة المجانية الموحدة لجميع السائقين في: <strong>${esc(fy.end)}</strong></p>
        <div class="field-group">
          <label>المحافظات المشمولة (مفصولة بفاصلة)</label>
          <input name="activeGovs" type="text" value="${esc((taxiConfigCache.activeGovs || ['البصرة']).join(', '))}" required />
        </div>
        <button type="submit" class="btn-primary full-w">حفظ إعدادات التكسي</button>
      </form>
    `;
  } else if (taxiAdminSubTab === 'add_driver') {
    bodyHtml = `
      <div class="card-box">
        <h3 class="section-title" style="margin-top:0;">إضافة سائق مباشرة من الإدارة</h3>
        ${buildDriverRegFormHtml('taxiAdminAddDriverForm', 'إضافة واعتماد السائق مباشرة')}
      </div>
    `;
  } else if (taxiAdminSubTab === 'stats') {
    const keys = Object.keys(delStatsMap);
    bodyHtml = `
      <div class="card-box">
        <h3 class="section-title" style="margin-top:0;">إحصائيات تسجيل السائقين حسب المندوب</h3>
        ${keys.length === 0
          ? `<p class="hint-text" style="margin:0;">لا توجد تسجيلات عن طريق المندوبين حتى الآن.</p>`
          : keys.map(k => `
            <div class="doc-card" style="padding:10px; margin-bottom:6px; display:flex; justify-content:space-between; align-items:center;">
              <strong>${esc(k)}</strong>
              <span style="font-size:12px;">الإجمالي: <strong>${delStatsMap[k].total}</strong> • مقبول: <strong>${delStatsMap[k].approved}</strong> • معلق: <strong>${delStatsMap[k].pending}</strong></span>
            </div>
          `).join('')}
      </div>
    `;
  } else {
    const filtered = taxiAdminSubTab === 'drivers_approved'
      ? drivers.filter(d => d.status === 'approved')
      : drivers.filter(d => d.status !== 'approved');
    bodyHtml = filtered.length === 0
      ? `<div class="card-box" style="text-align:center;">لا يوجد سائقون في هذا القسم حالياً.</div>`
      : filtered.map(d => `
        <div class="card-box" style="margin-bottom:10px;">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
            <strong style="color:#7a0e2b;">${esc(d.fullName || '')}</strong>
            ${statusBadgeHtml(d.status)}
          </div>
          <div class="taxi-info-lines">
            <div>الهاتف: <strong dir="ltr">${esc(d.phone || '')}</strong></div>
            <div>المنطقة: <strong>${esc(d.gov || '')} — ${esc(d.district || '')}</strong></div>
            <div>السيارة: <strong>${esc(d.carBrand || '')} ${esc(d.carModelYear || '')} • ${esc(d.carColor || '')} • لوحة: ${esc(d.plateNumber || '')}</strong></div>
            <div>مصدر التسجيل: <strong>${sourceLabel(d.registrationSource, d.delegateName)}</strong></div>
            <div>السنة المجانية: <strong>${esc(d.freeYearStart || fy.start)} ← ${esc(d.freeYearEnd || fy.end)}</strong></div>
            <div>الرحلات: <strong>${Number(d.ridesCount || 0)}</strong> • الحالة المالية: <strong>${esc(d.feeStatusLabel || 'مجاني (السنة الأولى)')}</strong></div>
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
      <button type="button" class="atab-btn ${taxiAdminSubTab === 'add_driver' ? 'active' : ''}" data-tsub="add_driver">إضافة سائق</button>
      <button type="button" class="atab-btn ${taxiAdminSubTab === 'settings' ? 'active' : ''}" data-tsub="settings">التعرفة والسنة المجانية</button>
      <button type="button" class="atab-btn ${taxiAdminSubTab === 'stats' ? 'active' : ''}" data-tsub="stats">إحصائيات المندوبين</button>
    </div>
    ${bodyHtml}
  `;

  container.querySelectorAll('[data-tsub]').forEach(btn => {
    btn.addEventListener('click', () => {
      taxiAdminSubTab = btn.dataset.tsub;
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
    try {
      await setDoc(doc(ctx.db, 'taxi_config', 'settings'), nextCfg, { merge: true });
      taxiConfigCache = { ...taxiConfigCache, ...nextCfg };
      toast('تم حفظ إعدادات تكسي هلا بيك بنجاح');
      renderAdminTaxiPanel(container);
    } catch (err) {
      toast('تعذر الحفظ: ' + (err.code || err.message), 'error');
    }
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
        registrationSource: 'admin',
        delegateUid: null, delegateName: null,
        status: 'approved',
        isOnline: false,
        freeYearStart: fy2.start,
        freeYearEnd: fy2.end,
        feeStatus: 'free_first_year',
        feeStatusLabel: 'مجاني (السنة الأولى)',
        ridesCount: 0,
        adminNote: '',
        auditLog: [{ action: 'created_approved_by_admin', by: ctx.state.user?.uid || 'admin', at: new Date().toISOString() }],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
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
          if (act === 'needs_edit' || act === 'reject') {
            note = prompt('أدخل ملاحظة للسائق/المندوب (اختياري):', '') || '';
          }
          const newStatus = act === 'approve' ? 'approved' : (act === 'needs_edit' ? 'needs_edit' : 'rejected');
          await updateDoc(doc(ctx.db, 'taxi_drivers', id), {
            status: newStatus,
            adminNote: note,
            updatedAt: serverTimestamp()
          });
          toast('تم تحديث حالة السائق بنجاح');
        }
        renderAdminTaxiPanel(container);
      } catch (err) {
        toast('تعذر التنفيذ: ' + (err.code || err.message), 'error');
      }
    });
  });
}
