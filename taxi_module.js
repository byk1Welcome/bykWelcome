/**
 * HELA BEEK (هلا بيك) — Taxi Module (تكسي هلا بيك) — Phase 1
 * Scope: Basra Governorate only | Cash to driver | 0% commission
 * Features (Phase 1):
 *   - Editable Terms & Conditions with versioned acceptance (passenger & driver)
 *   - Driver registration (self or promoter-assisted) with source tracking
 *   - Separate Driver Login inside #viewTaxi (phone + PBKDF2-SHA256 hashed password)
 *   - Persistent driver session until manual logout
 *   - Multi-vehicle support per driver (independent docs, expiry alerts, status, edit/replacement requests)
 *   - Taxi Admin console (strictly for isAdminUser()): approve/reject/suspend drivers & vehicles,
 *     manual driver entry, edit terms & version, review requests, independent service on/off switch.
 */

import {
  collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, serverTimestamp, query, where
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

const DRIVER_SESSION_KEY = 'halabik_taxi_driver_session_v1';
const PBKDF2_ITERS = 100000;

const DEFAULT_TERMS_TEXT = `1. تعمل خدمة «تكسي هلا بيك» في مرحلتها الأولى داخل محافظة البصرة حصراً.
2. الدفع نقداً ومباشرةً من الراكب إلى السائق، ونسبة العمولة لصالح التطبيق 0%.
3. يلتزم السائق بإدخال بيانات ومستندات صحيحة وسارية المفعول، ولا يُسمح بالعمل إلا بعد موافقة الإدارة.
4. تُستخدم بيانات الموقع فقط لتشغيل الخدمة وأثناء أوقات العمل المعتمدة.
5. تحتفظ الإدارة بحق إيقاف أي حساب أو سيارة مؤقتاً أو نهائياً عند وجود مخالفة أو انتهاء مستند.`;

let ctx = null;
const taxiState = {
  subTab: 'passenger', // passenger | driver | admin
  terms: { version: 1, content: DEFAULT_TERMS_TEXT, updatedAt: null },
  serviceStatus: { active: true, pauseMessage: '' },
  passengerAcceptedVer: 0,
  driverSession: null, // { driverId, phone, fullName }
  driverRecord: null,
  driverVehicles: [],
  adminDrivers: [],
  adminVehicles: [],
  adminRequests: [],
  driverMode: 'login', // login | register
  loading: false
};

function normPhone(val) {
  return String(val || '').replace(/[^\d+]/g, '').trim();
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

async function hashDriverPassword(password, saltB64 = null) {
  const salt = saltB64 ? b64ToBytes(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const keyMat = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(String(password)),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERS, hash: 'SHA-256' },
    keyMat,
    256
  );
  return {
    salt: bytesToB64(salt),
    hash: bytesToB64(new Uint8Array(bits))
  };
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

async function loadTaxiBasics() {
  if (!ctx?.db) return;
  try {
    const [termsSnap, statusSnap] = await Promise.all([
      getDoc(doc(ctx.db, 'taxi_config', 'terms')).catch(() => null),
      getDoc(doc(ctx.db, 'taxi_config', 'service_status')).catch(() => null)
    ]);
    if (termsSnap && termsSnap.exists()) {
      taxiState.terms = { version: 1, content: DEFAULT_TERMS_TEXT, ...termsSnap.data() };
    }
    if (statusSnap && statusSnap.exists()) {
      taxiState.serviceStatus = { active: true, pauseMessage: '', ...statusSnap.data() };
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
    return;
  }
  try {
    const [dSnap, vSnap] = await Promise.all([
      getDoc(doc(ctx.db, 'taxi_drivers', sess.driverId)).catch(() => null),
      getDocs(query(collection(ctx.db, 'taxi_vehicles'), where('driverId', '==', sess.driverId))).catch(() => null)
    ]);
    taxiState.driverRecord = dSnap && dSnap.exists() ? { id: dSnap.id, ...dSnap.data() } : null;
    taxiState.driverVehicles = vSnap ? vSnap.docs.map(x => ({ id: x.id, ...x.data() })) : [];
    if (!taxiState.driverRecord) {
      taxiState.driverSession = null;
      saveDriverSessionLocal(null);
    }
  } catch (_) {}
}

async function loadAdminTaxiData() {
  if (!ctx?.isAdminUser?.()) return;
  try {
    const [dSnap, vSnap, rSnap] = await Promise.all([
      getDocs(collection(ctx.db, 'taxi_drivers')).catch(() => null),
      getDocs(collection(ctx.db, 'taxi_vehicles')).catch(() => null),
      getDocs(collection(ctx.db, 'taxi_requests')).catch(() => null)
    ]);
    taxiState.adminDrivers = dSnap ? dSnap.docs.map(x => ({ id: x.id, ...x.data() })) : [];
    taxiState.adminVehicles = vSnap ? vSnap.docs.map(x => ({ id: x.id, ...x.data() })) : [];
    taxiState.adminRequests = rSnap ? rSnap.docs.map(x => ({ id: x.id, ...x.data() })) : [];
  } catch (_) {}
}

function getRoot() {
  return document.getElementById('taxiModuleRoot');
}

export function initTaxiModule(deps) {
  ctx = deps;
  taxiState.driverSession = loadDriverSessionLocal();
}

export async function renderTaxiModule() {
  const root = getRoot();
  if (!root || !ctx) return;

  if (!taxiState.loading) {
    taxiState.loading = true;
    await loadTaxiBasics();
    if (taxiState.driverSession) await loadDriverData();
    if (taxiState.subTab === 'admin' && ctx.isAdminUser()) await loadAdminTaxiData();
    taxiState.loading = false;
  }

  const esc = ctx.escapeHtml;
  const isAdmin = Boolean(ctx.isAdminUser?.());
  if (taxiState.subTab === 'admin' && !isAdmin) taxiState.subTab = 'passenger';

  let bodyHtml = '';
  if (taxiState.subTab === 'passenger') {
    bodyHtml = renderPassengerPane(esc);
  } else if (taxiState.subTab === 'driver') {
    bodyHtml = renderDriverPane(esc);
  } else if (taxiState.subTab === 'admin' && isAdmin) {
    bodyHtml = renderAdminPane(esc);
  }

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
      if (taxiState.subTab === 'driver' && taxiState.driverSession) await loadDriverData();
      if (taxiState.subTab === 'admin' && isAdmin) await loadAdminTaxiData();
      renderTaxiModule();
    });
  });

  bindTaxiPaneEvents(root);
}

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

  return `
    <div class="card-box">
      <h3 class="section-title" style="margin-top:0;">واجهة الراكب — محافظة البصرة</h3>
      <div class="taxi-info-grid">
        <div class="taxi-info-pill">الدفع نقداً للسائق مباشرة</div>
        <div class="taxi-info-pill">نسبة العمولة 0%</div>
        <div class="taxi-info-pill">لا توجد رسوم خدمة إضافية</div>
        <div class="taxi-info-pill">تغطية البصرة حصراً</div>
      </div>
      <p class="hint-text" style="margin:10px 0 0; line-height:1.8;">
        تم تفعيل موافقتك على الشروط والتعليمات (الإصدار ${curVer}). طلبات الرحلات المباشرة والتتبع وسجل الرحلات ستُفعّل في المرحلة الثانية من قسم «تكسي هلا بيك».
      </p>
    </div>
  `;
}

function renderDriverPane(esc) {
  // Already logged in as driver
  if (taxiState.driverSession && taxiState.driverRecord) {
    const d = taxiState.driverRecord;
    const statusMap = {
      pending: { label: 'قيد مراجعة الإدارة', cls: 'taxi-badge-warn' },
      approved: { label: 'معتمد', cls: 'taxi-badge-ok' },
      suspended: { label: 'موقوف', cls: 'taxi-badge-red' },
      rejected: { label: 'مرفوض', cls: 'taxi-badge-red' }
    };
    const st = statusMap[d.status] || statusMap.pending;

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
            <span class="hint-text" style="margin:0;">الهاتف: <strong dir="ltr">${esc(d.phone)}</strong> • المصدر: ${d.source === 'promoter' ? `مروّج (${esc(d.promoterName || '-')})` : 'تسجيل ذاتي'}</span>
          </div>
          <span class="taxi-badge ${st.cls}">${st.label}</span>
        </div>
        ${d.suspendReason ? `<div class="taxi-alert-mini">سبب الإيقاف: ${esc(d.suspendReason)}</div>` : ''}
        <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:8px;">
          <button id="taxiReqEditProfileBtn" type="button" class="btn-secondary" style="flex:1; font-size:12px;">طلب تعديل بياناتي</button>
          <button id="taxiDriverLogoutBtn" type="button" class="btn-danger-soft" style="flex:1; font-size:12px;">تسجيل خروج السائق</button>
        </div>
      </div>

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

  // Not logged in -> toggle between Driver Login and Driver Registration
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

function renderAdminPane(esc) {
  const pendingDrivers = taxiState.adminDrivers.filter(d => d.status === 'pending');
  const allDrivers = taxiState.adminDrivers;
  const pendingVehs = taxiState.adminVehicles.filter(v => v.status === 'pending');
  const pendingReqs = taxiState.adminRequests.filter(r => r.status === 'pending');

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
          <div class="hint-text" style="margin:2px 0;" dir="ltr">${esc(d.phone)}</div>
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

function bindTaxiPaneEvents(root) {
  // Passenger terms accept
  root.querySelector('#taxiAcceptPassengerTermsBtn')?.addEventListener('click', async () => {
    const uid = ctx.state.user?.uid;
    if (!uid) return;
    const ver = Number(taxiState.terms.version || 1);
    try {
      await setDoc(doc(ctx.db, 'taxi_terms_acceptances', `${uid}_passenger_v${ver}`), {
        uid, role: 'passenger', termsVersion: ver, acceptedAt: serverTimestamp()
      });
      taxiState.passengerAcceptedVer = ver;
      ctx.showToast('تم حفظ موافقتك على الشروط');
      renderTaxiModule();
    } catch (err) {
      ctx.showToast('تعذر حفظ الموافقة: ' + (err.code || err.message), 'error');
    }
  });

  // Driver login / register mode switch
  root.querySelectorAll('[data-drv-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      taxiState.driverMode = btn.dataset.drvMode;
      renderTaxiModule();
    });
  });

  // Show promoter input if promoter source selected
  const srcSel = root.querySelector('#tdRegSource');
  const promInp = root.querySelector('#tdRegPromoter');
  srcSel?.addEventListener('change', () => {
    promInp?.classList.toggle('hidden', srcSel.value !== 'promoter');
  });

  // Driver Login (separate from main app Google Auth)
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
      ctx.showToast('تم تسجيل دخول السائق بنجاح');
      renderTaxiModule();
    } catch (err) {
      ctx.showToast(err.message || 'تعذر تسجيل الدخول', 'error');
    } finally {
      btn.disabled = false;
    }
  });

  // Driver Registration (with first vehicle & source tracking)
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
        fullName,
        phone,
        passwordHash: hash,
        passwordSalt: salt,
        source,
        promoterName: source === 'promoter' ? promoterName : '',
        ownerUid: ctx.state.user?.uid || '',
        gov: 'البصرة',
        photoUrl: drvPhoto,
        licensePhotoUrl: drvLic,
        status: 'pending',
        suspendReason: '',
        termsVersion: ver,
        termsAcceptedAt: serverTimestamp(),
        ratingAvg: 0,
        ratingCount: 0,
        completedTrips: 0,
        cancelledTrips: 0,
        createdAt: serverTimestamp()
      });

      await addDoc(collection(ctx.db, 'taxi_vehicles'), {
        driverId: dRef.id,
        model: root.querySelector('#tdVehModel').value.trim(),
        color: root.querySelector('#tdVehColor').value.trim(),
        plateNumber: root.querySelector('#tdVehPlate').value.trim(),
        capacity: Number(root.querySelector('#tdVehCapacity').value || 4),
        registrationExpiry: root.querySelector('#tdVehRegExp').value,
        insuranceExpiry: '',
        carPhotoUrl: vehPhoto,
        docPhotoUrl: vehDoc,
        status: 'pending',
        suspendReason: '',
        completedTrips: 0,
        cancelledTrips: 0,
        totalEarnings: 0,
        createdAt: serverTimestamp()
      });

      taxiState.driverSession = { driverId: dRef.id, phone, fullName };
      saveDriverSessionLocal(taxiState.driverSession);
      await loadDriverData();
      ctx.showToast('تم إرسال طلب تسجيل السائق والسيارة للمراجعة');
      renderTaxiModule();
    } catch (err) {
      ctx.showToast(err.message || 'تعذر إرسال الطلب', 'error');
    } finally {
      btn.disabled = false;
    }
  });

  // Driver Logout (manual only)
  root.querySelector('#taxiDriverLogoutBtn')?.addEventListener('click', () => {
    taxiState.driverSession = null;
    taxiState.driverRecord = null;
    taxiState.driverVehicles = [];
    saveDriverSessionLocal(null);
    ctx.showToast('تم تسجيل خروج السائق');
    renderTaxiModule();
  });

  // Toggle add vehicle form
  root.querySelector('#taxiToggleAddVehicleBtn')?.addEventListener('click', () => {
    root.querySelector('#taxiAddVehicleForm')?.classList.toggle('hidden');
  });

  // Add additional vehicle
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
        carPhotoUrl,
        docPhotoUrl,
        status: 'pending',
        suspendReason: '',
        completedTrips: 0,
        cancelledTrips: 0,
        totalEarnings: 0,
        createdAt: serverTimestamp()
      });
      await loadDriverData();
      ctx.showToast('تم إرسال طلب إضافة السيارة الجديدة للمراجعة');
      renderTaxiModule();
    } catch (err) {
      ctx.showToast(err.message || 'تعذر إضافة السيارة', 'error');
    } finally {
      btn.disabled = false;
    }
  });

  // Request profile edit / vehicle replace / review
  root.querySelector('#taxiReqEditProfileBtn')?.addEventListener('click', async () => {
    const details = window.prompt('اكتب تفاصيل التعديل المطلوب على بياناتك:');
    if (!details) return;
    await addDoc(collection(ctx.db, 'taxi_requests'), {
      driverId: taxiState.driverSession.driverId,
      type: 'edit_driver',
      details,
      status: 'pending',
      createdAt: serverTimestamp()
    });
    ctx.showToast('تم إرسال طلب التعديل إلى الإدارة');
  });

  root.querySelectorAll('.js-taxi-req-replace').forEach(btn => {
    btn.addEventListener('click', async () => {
      const details = window.prompt('اكتب بيانات السيارة البديلة المقترحة:');
      if (!details) return;
      await addDoc(collection(ctx.db, 'taxi_requests'), {
        driverId: taxiState.driverSession.driverId,
        vehicleId: btn.dataset.vid,
        type: 'replace_vehicle',
        details,
        status: 'pending',
        createdAt: serverTimestamp()
      });
      ctx.showToast('تم إرسال طلب استبدال السيارة للإدارة');
    });
  });

  root.querySelectorAll('.js-taxi-req-review').forEach(btn => {
    btn.addEventListener('click', async () => {
      const details = window.prompt('اكتب توضيحك أو سبب طلب إعادة المراجعة:');
      if (!details) return;
      await addDoc(collection(ctx.db, 'taxi_requests'), {
        driverId: taxiState.driverSession.driverId,
        vehicleId: btn.dataset.vid,
        type: 'review_vehicle',
        details,
        status: 'pending',
        createdAt: serverTimestamp()
      });
      ctx.showToast('تم إرسال طلب إعادة المراجعة');
    });
  });

  // Admin handlers
  root.querySelector('#taToggleServiceBtn')?.addEventListener('click', async () => {
    const nextActive = !taxiState.serviceStatus.active;
    const pauseMessage = root.querySelector('#taPauseMsgInput')?.value.trim() || '';
    await setDoc(doc(ctx.db, 'taxi_config', 'service_status'), {
      active: nextActive,
      pauseMessage,
      updatedBy: ctx.auth.currentUser?.email || '',
      updatedAt: serverTimestamp()
    });
    taxiState.serviceStatus = { active: nextActive, pauseMessage };
    ctx.showToast(nextActive ? 'تم تشغيل خدمة التكسي' : 'تم إيقاف خدمة التكسي مؤقتاً');
    renderTaxiModule();
  });

  root.querySelector('#taSaveTermsBtn')?.addEventListener('click', async () => {
    const content = root.querySelector('#taTermsTextarea')?.value.trim();
    if (!content) return;
    const nextVer = Number(taxiState.terms.version || 1) + 1;
    await setDoc(doc(ctx.db, 'taxi_config', 'terms'), {
      version: nextVer,
      content,
      updatedBy: ctx.auth.currentUser?.email || '',
      updatedAt: serverTimestamp()
    });
    taxiState.terms = { version: nextVer, content };
    ctx.showToast(`تم حفظ الشروط وإصدار النسخة v${nextVer}`);
    renderTaxiModule();
  });

  root.querySelectorAll('.js-adm-drv-ok').forEach(btn => {
    btn.addEventListener('click', async () => {
      await updateDoc(doc(ctx.db, 'taxi_drivers', btn.dataset.admDrvOk), { status: 'approved', suspendReason: '', approvedAt: serverTimestamp() });
      await loadAdminTaxiData();
      ctx.showToast('تمت الموافقة وتفعيل السائق');
      renderTaxiModule();
    });
  });

  root.querySelectorAll('.js-adm-drv-rej').forEach(btn => {
    btn.addEventListener('click', async () => {
      await updateDoc(doc(ctx.db, 'taxi_drivers', btn.dataset.admDrvRej), { status: 'rejected' });
      await loadAdminTaxiData();
      ctx.showToast('تم رفض طلب السائق', 'warn');
      renderTaxiModule();
    });
  });

  root.querySelectorAll('.js-adm-drv-stop').forEach(btn => {
    btn.addEventListener('click', async () => {
      const reason = window.prompt('اذكر سبب إيقاف السائق:') || 'إيقاف إداري';
      await updateDoc(doc(ctx.db, 'taxi_drivers', btn.dataset.admDrvStop), { status: 'suspended', suspendReason: reason });
      await loadAdminTaxiData();
      ctx.showToast('تم إيقاف السائق');
      renderTaxiModule();
    });
  });

  root.querySelectorAll('.js-adm-veh-ok').forEach(btn => {
    btn.addEventListener('click', async () => {
      await updateDoc(doc(ctx.db, 'taxi_vehicles', btn.dataset.admVehOk), { status: 'approved', suspendReason: '', approvedAt: serverTimestamp() });
      await loadAdminTaxiData();
      ctx.showToast('تم اعتماد السيارة');
      renderTaxiModule();
    });
  });

  root.querySelectorAll('.js-adm-veh-stop').forEach(btn => {
    btn.addEventListener('click', async () => {
      const reason = window.prompt('اذكر سبب إيقاف السيارة:') || 'إيقاف إداري';
      await updateDoc(doc(ctx.db, 'taxi_vehicles', btn.dataset.admVehStop), { status: 'suspended', suspendReason: reason });
      await loadAdminTaxiData();
      ctx.showToast('تم إيقاف السيارة');
      renderTaxiModule();
    });
  });

  root.querySelectorAll('.js-adm-req-done').forEach(btn => {
    btn.addEventListener('click', async () => {
      await updateDoc(doc(ctx.db, 'taxi_requests', btn.dataset.admReqDone), { status: 'reviewed', reviewedAt: serverTimestamp() });
      await loadAdminTaxiData();
      ctx.showToast('تم تعليم الطلب كمراجَع');
      renderTaxiModule();
    });
  });
}
