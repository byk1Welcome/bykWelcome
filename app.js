import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, EmailAuthProvider, linkWithCredential,
  signInWithPopup, signInWithRedirect, getRedirectResult,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  query, where, serverTimestamp, writeBatch, onSnapshot, increment
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyDgxnhQUC94lIfG6UU4jZhqDraO5VRfFUg",
  authDomain: "welcome-ebb3a.firebaseapp.com",
  projectId: "welcome-ebb3a",
  storageBucket: "welcome-ebb3a.firebasestorage.app",
  messagingSenderId: "738216583434",
  appId: "1:738216583434:web:b91a93a00623159f7d5af3"
};

const ADMIN_EMAIL = "bykwelcome@gmail.com";
const CACHE_KEY = "halabik_cached_profile_v1";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const googleProvider = new GoogleAuthProvider();

const GOVERNORATES = [
  'البصرة', 'بغداد', 'النجف', 'كربلاء', 'نينوى', 'أربيل',
  'بابل', 'ذي قار', 'الأنبار', 'ديالى', 'كركوك', 'صلاح الدين',
  'واسط', 'ميسان', 'المثنى', 'القادسية', 'دهوك', 'السليمانية'
];
const SPECIALTIES = ['الكل', 'باطنية', 'أطفال', 'أسنان', 'جلدية', 'قلبية', 'عيون'];

const state = {
  user: null,
  activeGov: 'البصرة',
  activeSpecialty: 'الكل',
  searchQuery: '',
  pharmSearchQuery: '',
  pharmStatusFilter: 'all',
  tempPharmCoords: null,
  doctors: [],
  pharmacies: [],
  myDoctorProfile: null,
  myPharmacyProfile: null,
  secDoctor: null,
  bookings: [],
  secBookings: [],
  refundRequests: [],
  adminTab: 'pending',
  secTab: 'current',
  selectedDocForBook: null,
  selectedDay: 'اليوم',
  isSubmitting: false,
  unsubDoctors: null,
  unsubPatientBookings: null,
  unsubSecBookings: null,
  secInitialLoaded: false,
  currentAd: null,
  adShownThisSession: false
};

function normalizePhone(raw) {
  return (raw || '').replace(/\s+/g, '').trim();
}

function getLocalDateStr(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDateTime(ts) {
  if (!ts) return '—';
  const d = typeof ts.toDate === 'function' ? ts.toDate() : new Date(ts);
  if (isNaN(d.getTime())) return '—';
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  let hours = d.getHours();
  const mins = String(d.getMinutes()).padStart(2, '0');
  const period = hours >= 12 ? 'مساءً' : 'صباحاً';
  hours = hours % 12 || 12;
  return `${day}/${month}/${year} — ${String(hours).padStart(2, '0')}:${mins} ${period}`;
}

function toMillis(ts) {
  if (!ts) return 0;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof ts.toDate === 'function') return ts.toDate().getTime();
  const n = new Date(ts).getTime();
  return isNaN(n) ? 0 : n;
}

function isVipActive(d) {
  if (!d || d.isVip !== true) return false;
  if (!d.vipExpiresAt) return true;
  return toMillis(d.vipExpiresAt) > Date.now();
}

function formatRemainingText(remaining) {
  if (remaining <= 0) return 'دورك قريب جداً';
  if (remaining === 1) return 'باقي أمامك مراجع واحد';
  if (remaining === 2) return 'باقي أمامك مراجعان';
  if (remaining <= 10) return `باقي أمامك ${remaining} مراجعين`;
  return `باقي أمامك ${remaining} مراجعاً`;
}

function showToast(msg, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  document.getElementById('toastContainer').appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

function isAdminUser() {
  return (state.user?.email || '').toLowerCase() === ADMIN_EMAIL;
}

function saveProfileCache(profile) {
  try {
    const safe = {
      uid: profile.uid, name: profile.name, email: profile.email,
      phone: profile.phone, gov: profile.gov, photoUrl: profile.photoUrl || ''
    };
    localStorage.setItem(CACHE_KEY, JSON.stringify(safe));
  } catch (_) {}
}

function loadProfileCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) { return null; }
}

function clearProfileCache() {
  try { localStorage.removeItem(CACHE_KEY); } catch (_) {}
}

function showScreen(screenId) {
  document.getElementById('bootLoader').classList.add('hidden');
  document.getElementById('authScreen').classList.toggle('hidden', screenId !== 'authScreen');
  document.getElementById('mainApp').classList.toggle('hidden', screenId !== 'mainApp');
}

function compressImageFile(file, maxWidth = 800, quality = 0.78) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = e => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxWidth / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function populateSelects() {
  const opts = GOVERNORATES.map(g => `<option value="${g}">${g}</option>`).join('');
  document.getElementById('profileGovSelect').innerHTML = opts;
  document.getElementById('docGovInput').innerHTML = opts;
  document.getElementById('pharmGovInput').innerHTML = opts;
  document.getElementById('profileGovSelect').value = 'البصرة';
  document.getElementById('docGovInput').value = 'البصرة';
  document.getElementById('pharmGovInput').value = 'البصرة';
}

function getPaymentLabelHtml(b) {
  if (b.paymentMethod === 'superqi' || b.paymentStatus === 'paid') {
    return `<span class="pay-badge superqi">تم الدفع عبر سوبر كي</span>`;
  }
  if (b.paymentStatus === 'paid_cash') {
    return `<span class="pay-badge cash">تم الدفع نقداً</span>`;
  }
  if (b.paymentStatus === 'refund_requested') {
    return `<span class="pay-badge pending">تم إرسال طلب إرجاع المبلغ</span>`;
  }
  return `<span class="pay-badge pending">الدفع نقداً في العيادة (لم يُسدّد بعد)</span>`;
}

function parseTimeMinutes(str, isClose = false) {
  const s = (str || '').trim().toLowerCase();
  if (!s) return null;
  if (s.includes('منتصف الليل') || s.includes('ليلا') || s.includes('ليلاً')) {
    return isClose ? 1440 : 0;
  }
  const m = s.match(/(\d{1,2})(?::(\d{1,2}))?/);
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const min = m[2] ? parseInt(m[2], 10) : 0;

  const isAM = s.includes('ص') || s.includes('صباح') || s.includes('am');
  const isPM = s.includes('م') || s.includes('مساء') || s.includes('ظهر') || s.includes('عصر') || s.includes('pm');

  if (isAM) {
    if (h === 12) return isClose ? 1440 : 0;
    return h * 60 + min;
  }
  if (isPM) {
    if (h < 12) h += 12;
    return h * 60 + min;
  }
  // بدون علامة ص/م: دعم 00:00 أو 24:00 لمنتصف الليل عند الإغلاق
  if (isClose && (h === 0 || h === 24) && min === 0) return 1440;
  return h * 60 + min;
}

function isWithinHours(openStr, closeStr) {
  const o = parseTimeMinutes(openStr, false);
  let c = parseTimeMinutes(closeStr, true);
  if (o === null || c === null) return true;
  if (c === 0) c = 1440;
  const now = new Date();
  const cur = now.getHours() * 60 + now.getMinutes();
  if (c >= o) return cur >= o && cur < c;
  return cur >= o || cur < c;
}

function parseLatLng(locStr) {
  const s = (locStr || '').trim();
  if (!s) return null;
  const patterns = [
    /@(-?\d+\.\d+),\s*(-?\d+\.\d+)/,
    /[?&](?:q|query|ll)=(-?\d+\.\d+),\s*(-?\d+\.\d+)/,
    /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/,
    /^\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\s*$/
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m) return { lat: parseFloat(m[1]), lng: parseFloat(m[2]) };
  }
  return null;
}

function buildMapLink(pharmOrLoc) {
  if (pharmOrLoc && typeof pharmOrLoc === 'object') {
    if (typeof pharmOrLoc.lat === 'number' && typeof pharmOrLoc.lng === 'number') {
      return `https://www.google.com/maps/place/${pharmOrLoc.lat},${pharmOrLoc.lng}/@${pharmOrLoc.lat},${pharmOrLoc.lng},17z`;
    }
    pharmOrLoc = pharmOrLoc.location;
  }
  const val = (pharmOrLoc || '').trim();
  const coords = parseLatLng(val);
  if (coords) {
    return `https://www.google.com/maps/place/${coords.lat},${coords.lng}/@${coords.lat},${coords.lng},17z`;
  }
  if (!val) return 'https://maps.google.com';
  if (val.startsWith('http://') || val.startsWith('https://')) return val;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(val)}`;
}

async function handleSignedInUser(fbUser) {
  try {
    const snap = await getDoc(doc(db, 'users', fbUser.uid));
    if (snap.exists()) {
      const fullProfile = { uid: fbUser.uid, ...snap.data() };
      saveProfileCache(fullProfile);
      await enterMainApp(fullProfile);
    } else {
      clearProfileCache();
      showScreen('authScreen');
      document.getElementById('authStep1').classList.add('hidden');
      document.getElementById('authStep2').classList.remove('hidden');
      document.getElementById('completeRegBtn').classList.remove('hidden');
      const hasPasswordProvider = fbUser.providerData.some(p => p.providerId === 'password');
      document.getElementById('linkPasswordGroup').classList.toggle('hidden', hasPasswordProvider);
      if (fbUser.displayName) document.getElementById('profileNameInput').value = fbUser.displayName;
    }
  } catch (err) {
    showToast('حدث خطأ أثناء تحميل الحساب: ' + (err.code || err.message), 'error');
  }
}

async function enterMainApp(profile, skipFetch = false) {
  state.user = profile;
  state.activeGov = profile.gov || 'البصرة';
  showScreen('mainApp');

  const avatarEl = document.getElementById('accUserAvatar');
  if (profile.photoUrl) {
    avatarEl.innerHTML = `<img src="${profile.photoUrl}" alt="${profile.name}" />`;
  } else {
    avatarEl.textContent = (profile.name || 'م').trim().slice(0, 2);
  }

  document.getElementById('accUserName').textContent = profile.name || '-';
  document.getElementById('accUserEmail').textContent = profile.email || '-';
  document.getElementById('accUserPhone').textContent = profile.phone || '-';
  document.getElementById('accUserGov').textContent = state.activeGov;

  document.getElementById('adminEntryBox').classList.toggle('hidden', !isAdminUser());
  renderSpecialties();
  renderPharmacyFilterChips();

  if (!skipFetch) {
    await refreshAllData();
    attachRealtimeBookingListeners();
  }
}

function attachRealtimeBookingListeners() {
  if (!state.user?.uid || !auth.currentUser) return;

  if (state.unsubDoctors) { state.unsubDoctors(); state.unsubDoctors = null; }
  state.unsubDoctors = onSnapshot(collection(db, 'doctors'), snap => {
    const allDocs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    state.doctors = allDocs;
    state.myDoctorProfile = allDocs.find(d => d.userId === state.user.uid) || null;
    const myEmail = (state.user.email || '').toLowerCase();
    const myPhone = normalizePhone(state.user.phone || '');
    state.secDoctor = allDocs.find(d =>
      d.status === 'approved' && (
        d.userId === state.user.uid ||
        (d.secretaryEmail && d.secretaryEmail.toLowerCase() === myEmail) ||
        (d.secretaryPhone && myPhone && normalizePhone(d.secretaryPhone) === myPhone)
      )
    ) || null;
    document.getElementById('navSecretaryTab').classList.toggle('hidden', !state.secDoctor);
    renderDoctorSectionState();
    renderDoctors();
    renderBookings();
    renderSecretaryDashboard();
    if (isAdminUser()) renderAdminList();
  });

  if (state.unsubPatientBookings) { state.unsubPatientBookings(); state.unsubPatientBookings = null; }
  const bQuery = query(collection(db, 'bookings'), where('patientId', '==', state.user.uid));
  state.unsubPatientBookings = onSnapshot(bQuery, snap => {
    state.bookings = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderDoctors();
    renderBookings();
  });

  if (state.unsubSecBookings) { state.unsubSecBookings(); state.unsubSecBookings = null; }
  if (state.secDoctor) {
    state.secInitialLoaded = false;
    const sbQuery = query(collection(db, 'bookings'), where('doctorId', '==', state.secDoctor.id));
    state.unsubSecBookings = onSnapshot(sbQuery, snap => {
      const nextList = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      if (state.secInitialLoaded) {
        const todayStr = getLocalDateStr(0);
        const clinicOpen = state.secDoctor?.isOpenNow !== false;
        const hasNewPending = nextList.some(
          nb => nb.status === 'pending' &&
          (!nb.targetDate || (nb.targetDate <= todayStr && clinicOpen)) &&
          !state.secBookings.some(ob => ob.id === nb.id)
        );
        if (hasNewPending) showToast('وصل حجز جديد إلى العيادة الآن!');
      }
      state.secInitialLoaded = true;
      state.secBookings = nextList;
      renderSecretaryDashboard();
    });
  }
}

async function refreshAllData() {
  if (!state.user?.uid) return;
  try {
    const [docSnap, pharmSnap, adSnap] = await Promise.all([
      getDocs(collection(db, 'doctors')),
      getDocs(collection(db, 'pharmacies')),
      getDoc(doc(db, 'app_ads', 'current')).catch(() => null)
    ]);
    state.currentAd = adSnap && adSnap.exists() ? adSnap.data() : null;

    const allDocs = docSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    state.doctors = allDocs;
    state.myDoctorProfile = allDocs.find(d => d.userId === state.user.uid) || null;
    renderDoctorSectionState();

    const allPharms = pharmSnap.docs.map(p => ({ id: p.id, ...p.data() }));
    state.pharmacies = allPharms;
    state.myPharmacyProfile = allPharms.find(p => p.userId === state.user.uid) || null;
    renderPharmacyApplyButton();

    const myEmail = (state.user.email || '').toLowerCase();
    const myPhone = normalizePhone(state.user.phone || '');
    state.secDoctor = allDocs.find(d =>
      d.status === 'approved' && (
        d.userId === state.user.uid ||
        (d.secretaryEmail && d.secretaryEmail.toLowerCase() === myEmail) ||
        (d.secretaryPhone && myPhone && normalizePhone(d.secretaryPhone) === myPhone)
      )
    ) || null;

    document.getElementById('navSecretaryTab').classList.toggle('hidden', !state.secDoctor);

    if (isAdminUser()) {
      const rSnap = await getDocs(collection(db, 'refund_requests'));
      state.refundRequests = rSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    }
  } catch (err) {
    showToast('تعذر تحديث البيانات: ' + (err.code || err.message), 'warn');
  }

  renderDoctors();
  renderPharmacies();
  renderBookings();
  renderSecretaryDashboard();
  if (isAdminUser()) renderAdminList();
  checkFullscreenAd();
}

function checkFullscreenAd() {
  if (state.adShownThisSession) return;
  const ad = state.currentAd;
  if (!ad || !ad.active || !ad.imageUrl || !ad.adId) return;
  const dismissedLocal = localStorage.getItem('halabik_dismissed_ad');
  if (dismissedLocal === ad.adId || state.user?.dismissedAdId === ad.adId) return;
  state.adShownThisSession = true;
  document.getElementById('adFullscreenImg').src = ad.imageUrl;
  document.getElementById('adFullscreenModal').classList.remove('hidden');
}

const SPEC_ICONS = {
  'الكل': `<svg viewBox="0 0 24 24" fill="currentColor"><rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/></svg>`,
  'باطنية': `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3v5a4 4 0 0 0 8 0V3"/><path d="M10 12v3a5 5 0 0 0 10 0v-2"/><circle cx="20" cy="11" r="2"/><line x1="5" y1="3" x2="7" y2="3"/><line x1="13" y1="3" x2="15" y2="3"/></svg>`,
  'أطفال': `<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="8.5" cy="7" r="2.8"/><path d="M3.5 19c0-2.8 2.2-4.8 5-4.8s5 2 5 4.8v1H3.5v-1z"/><circle cx="16.5" cy="8.5" r="2.3"/><path d="M13 19c0-2.2 1.6-3.8 3.8-3.8s3.7 1.6 3.7 3.8v1H13v-1z"/></svg>`,
  'أسنان': `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7.5 3C5 3 3.5 5 3.5 8c0 2.7 1.2 4.8 2 7.5.6 2.1 1.1 5.5 2.4 5.5 1.1 0 1.6-2.8 2.3-4.6.4-1.1 1-1.6 1.8-1.6s1.4.5 1.8 1.6c.7 1.8 1.2 4.6 2.3 4.6 1.3 0 1.8-3.4 2.4-5.5.8-2.7 2-4.8 2-7.5 0-3-1.5-5-4-5-1.5 0-2.7.7-3.5 1.4-.5.4-1.1.4-1.6 0C10.2 3.7 9 3 7.5 3z"/></svg>`,
  'جلدية': `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12c3-1.5 6 1.5 9 0s6-1.5 9 0"/><path d="M3 16c3-1.5 6 1.5 9 0s6-1.5 9 0"/><path d="M3 20c3-1.5 6 1.5 9 0s6-1.5 9 0"/><path d="M12 12V4"/><path d="M12 4c1.5 0 2.5 1 2.5 2.2"/><path d="M12 7c-1.5 0-2.5 1-2.5 2.2"/></svg>`,
  'قلبية': `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/><path d="M5.5 11.5h2.5l1.5-3 2.5 6 1.5-3h3" fill="none" stroke="#fffef9" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  'عيون': `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.8-6 10-6 10 6 10 6-3.8 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="3" fill="currentColor"/></svg>`
};

function renderSpecialties() {
  const box = document.getElementById('specialtyChips');
  box.innerHTML = SPECIALTIES.map(s =>
    `<button type="button" data-spec="${s}" class="spec-chip ${s === state.activeSpecialty ? 'active' : ''}">
      <span class="spec-ico">${SPEC_ICONS[s] || '🏥'}</span>
      <span>${s}</span>
    </button>`
  ).join('');
  box.querySelectorAll('.spec-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      state.activeSpecialty = btn.dataset.spec;
      renderSpecialties();
  renderPharmacyFilterChips();
      renderDoctors();
    });
  });
}

function renderDoctors() {
  document.getElementById('activeGovTitle').textContent = state.activeGov;
  document.getElementById('govLabelCount').textContent = state.activeGov;
  document.getElementById('pharmGovLabel').textContent = state.activeGov;

  const q = state.searchQuery.trim().toLowerCase();
  const approvedList = state.doctors
    .filter(d => d.status === 'approved' && d.isActive === true)
    .filter(d => d.gov === state.activeGov)
    .filter(d => state.activeSpecialty === 'الكل' || d.specialty === state.activeSpecialty)
    .filter(d => !q || d.name.toLowerCase().includes(q) || d.clinic.toLowerCase().includes(q) || d.district.toLowerCase().includes(q));

  const el = document.getElementById('doctorsList');
  if (approvedList.length === 0) {
    el.innerHTML = `
      <div class="empty-lux-card">
        <div>لا يوجد أطباء معتمدون بهذا الاختصاص في محافظة ${state.activeGov} حالياً.</div>
      </div>
      <div class="empty-lux-wave" aria-hidden="true">
        <svg viewBox="0 0 360 150" width="100%" height="140" preserveAspectRatio="none">
          <defs>
            <linearGradient id="luxEm" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#033534"/>
              <stop offset="100%" stop-color="#0d7a78"/>
            </linearGradient>
            <linearGradient id="luxGd" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stop-color="#b5891b"/>
              <stop offset="50%" stop-color="#fae084"/>
              <stop offset="100%" stop-color="#d4af37"/>
            </linearGradient>
          </defs>
          <path d="M0,105 C95,60 220,145 360,80 L360,150 L0,150 Z" fill="url(#luxEm)"/>
          <path d="M0,105 C95,60 220,145 360,80" fill="none" stroke="url(#luxGd)" stroke-width="4"/>
          <path d="M180,32 C164,14 134,20 134,46 C134,70 180,96 180,96 C180,96 226,70 226,46 C226,20 196,14 180,32 Z" fill="#fffef9" stroke="url(#luxGd)" stroke-width="4"/>
          <rect x="174" y="42" width="12" height="30" rx="3" fill="#095e5c"/>
          <rect x="165" y="51" width="30" height="12" rx="3" fill="#095e5c"/>
        </svg>
      </div>
    `;
    return;
  }

  const vipList = approvedList.filter(d => isVipActive(d));
  const regularList = approvedList.filter(d => !isVipActive(d));
  let orderedList = regularList;
  if (vipList.length > 0) {
    const slotIdx = Math.floor(Date.now() / 12000) % vipList.length;
    const rotatedVip = [...vipList.slice(slotIdx), ...vipList.slice(0, slotIdx)];
    orderedList = [...rotatedVip, ...regularList];
  }

  const adminFlag = isAdminUser();
  el.innerHTML = orderedList.map(d => {
    const initials = (d.name || 'ط').replace('د.', '').trim().slice(0, 2);
    const avatarHtml = d.photoUrl ? `<img src="${d.photoUrl}" alt="${d.name}" />` : initials;
    const isClosed = d.isOpenNow === false;
    const isPaused = d.isPaused === true;
    const isDelayed = d.isDelayed === true;
    const hasPendingBooking = state.bookings.some(b => b.doctorId === d.id && b.status === 'pending');

    let btnClass = 'btn-book';
    let btnText = 'حجز';
    let btnDisabled = '';
    if (hasPendingBooking) {
      btnClass = 'btn-book waiting';
      btnText = 'انتظر موافقة السكرتير';
      btnDisabled = 'disabled';
    } else if (isPaused) {
      btnClass = 'btn-book waiting';
      btnText = 'الحجز متوقف مؤقتاً';
      btnDisabled = 'disabled';
    } else if (isClosed) {
      btnClass = 'btn-book tomorrow';
      btnText = 'حجز ليوم غد';
    }

    const vipFlag = isVipActive(d);
    return `
      <article class="doc-card ${vipFlag ? 'vip-card' : ''}">
        <div class="doc-top">
          <div class="doc-avatar">${avatarHtml}</div>
          <div class="doc-info">
            <div class="doc-name-row">
              <h3>${d.name}</h3>
              ${vipFlag ? `<span class="vip-badge">VIP ★</span>` : ''}
            </div>
            <div class="doc-spec">${d.specialty} • ${d.clinic}</div>
            <div style="display:flex; flex-wrap:wrap; gap:4px; margin-top:4px;">
              <span class="status-pill ${isClosed ? 'closed' : 'open'}">
                ${isClosed ? 'العيادة مغلقة' : 'العيادة مفتوحة'}
              </span>
              ${isPaused ? `<span class="status-pill pending">تم إيقاف استقبال الحجوزات مؤقتاً</span>` : ''}
              ${isDelayed ? `<span class="status-pill closed">الطبيب متأخر عن موعده</span>` : ''}
            </div>
          </div>
        </div>
        <div class="doc-details">
          <div>🕒 أوقات الدوام: ${d.openTime} – ${d.closeTime}</div>
          <div>📍 العنوان: ${d.gov} - ${d.district} - ${d.neighborhood}</div>
        </div>
        <div class="doc-footer">
          <div><span class="hint-text" style="margin:0;">الكشفية</span><div class="fee-val">${Number(d.fee).toLocaleString()} د.ع</div></div>
          <div style="display:flex; align-items:center; gap:6px;">
            ${adminFlag ? `<span class="admin-count-badge" title="حجوزات المقاعد">${d.approvedCount || 0}</span>` : ''}
            <button type="button" data-book-id="${d.id}" class="${btnClass}" ${btnDisabled}>${btnText}</button>
          </div>
        </div>
      </article>
    `;
  }).join('');

  el.querySelectorAll('.btn-book:not(:disabled)').forEach(btn => {
    btn.addEventListener('click', () => openBookingModal(btn.dataset.bookId));
  });
}

function renderPharmacyApplyButton() {
  const btn = document.getElementById('pharmApplyMiniBtn');
  btn.textContent = 'أظهر الصيدلية داخل هلا بيك';
}

function renderPharmacyFilterChips() {
  const box = document.getElementById('pharmFilterChips');
  if (!box) return;
  const opts = [
    { id: 'all', label: 'الكل' },
    { id: 'open', label: 'مفتوح' },
    { id: 'closed', label: 'مغلقة' }
  ];
  box.innerHTML = opts.map(o =>
    `<button type="button" data-pfilter="${o.id}" class="spec-chip ${state.pharmStatusFilter === o.id ? 'active' : ''}">${o.label}</button>`
  ).join('');
  box.querySelectorAll('.spec-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      state.pharmStatusFilter = btn.dataset.pfilter;
      renderPharmacyFilterChips();
      renderPharmacies();
    });
  });
}

function renderPharmacyOwnerControls() {
  const box = document.getElementById('pharmOwnerControlBox');
  if (!box) return;
  const mp = state.myPharmacyProfile;
  if (!mp || mp.status !== 'approved') {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }
  const isOpen = mp.isOpenNow !== false;
  box.classList.remove('hidden');
  box.innerHTML = `
    <div class="doc-name-row" style="margin-bottom:8px;">
      <strong style="color:#084f4e; font-size:13px;">إدارة صيدليتي: ${mp.name}</strong>
      <span class="status-pill ${isOpen ? 'open' : 'closed'}">${isOpen ? 'مفتوحة الآن' : 'مغلقة الآن'}</span>
    </div>
    <p class="hint-text" style="margin-bottom:8px;">تتغير حالة الصيدلية يدوياً من قبلك فقط، وتبقى ساعات العمل ظاهرة للزبائن كمعلومات إرشادية.</p>
    <div class="grid-2" style="margin-bottom:8px;">
      <input id="ownerPharmOpenTime" type="text" value="${mp.openTime || '8:00 ص'}" placeholder="وقت الفتح" />
      <input id="ownerPharmCloseTime" type="text" value="${mp.closeTime || '12:00 منتصف الليل'}" placeholder="وقت الإغلاق" />
    </div>
    <div class="grid-2">
      <button id="ownerPharmSaveHoursBtn" type="button" class="btn-secondary">حفظ الساعات الإرشادية</button>
      <button id="ownerPharmToggleBtn" type="button" class="${isOpen ? 'btn-danger-soft' : 'btn-open-soft'}">
        ${isOpen ? 'إغلاق الصيدلية' : 'فتح الصيدلية'}
      </button>
    </div>
  `;

  document.getElementById('ownerPharmSaveHoursBtn').addEventListener('click', async () => {
    try {
      await updateDoc(doc(db, 'pharmacies', mp.id), {
        openTime: document.getElementById('ownerPharmOpenTime').value.trim(),
        closeTime: document.getElementById('ownerPharmCloseTime').value.trim()
      });
      showToast('تم تحديث ساعات العمل الإرشادية بنجاح');
      await refreshAllData();
    } catch (err) { showToast('تعذر التحديث: ' + (err.code || err.message), 'error'); }
  });

  document.getElementById('ownerPharmToggleBtn').addEventListener('click', async () => {
    try {
      await updateDoc(doc(db, 'pharmacies', mp.id), { isOpenNow: !isOpen });
      showToast(!isOpen ? 'تم فتح الصيدلية بنجاح' : 'تم إغلاق الصيدلية بنجاح', !isOpen ? 'info' : 'warn');
      await refreshAllData();
    } catch (err) { showToast('تعذر تغيير الحالة: ' + (err.code || err.message), 'error'); }
  });
}

function renderPharmacies() {
  renderPharmacyOwnerControls();
  const userGov = state.user?.gov || state.activeGov;
  document.getElementById('pharmGovLabel').textContent = userGov;
  const q = state.pharmSearchQuery.trim().toLowerCase();
  const list = state.pharmacies
    .filter(p => p.status === 'approved' && p.isActive === true)
    .filter(p => p.gov === userGov)
    .filter(p => {
      const openNow = p.isOpenNow !== false;
      if (state.pharmStatusFilter === 'open') return openNow;
      if (state.pharmStatusFilter === 'closed') return !openNow;
      return true;
    })
    .filter(p =>
      !q ||
      (p.name || '').toLowerCase().includes(q) ||
      (p.district || '').toLowerCase().includes(q) ||
      (p.neighborhood || '').toLowerCase().includes(q) ||
      (p.street || '').toLowerCase().includes(q)
    );

  const el = document.getElementById('pharmaciesList');
  if (list.length === 0) {
    el.innerHTML = `<div class="card-box" style="text-align:center;">لا توجد صيدليات مطابقة لبحثك في محافظة ${userGov} حالياً.</div>`;
    return;
  }

  el.innerHTML = list.map(p => {
    const isOpen = p.isOpenNow !== false;
    const avatarHtml = p.photoUrl ? `<img src="${p.photoUrl}" alt="${p.name}" />` : '💊';
    const mapHref = buildMapLink(p);
    return `
      <article class="doc-card">
        <div class="doc-top">
          <div class="doc-avatar">${avatarHtml}</div>
          <div class="doc-info">
            <div class="doc-name-row">
              <h3>${p.name}</h3>
            </div>
            <div class="doc-spec">${p.gov} • ${p.district}</div>
            <span class="status-pill ${isOpen ? 'open' : 'closed'}">
              ${isOpen ? 'مفتوحة الآن' : 'مغلقة الآن'}
            </span>
          </div>
        </div>
        <div class="doc-details">
          <div>📍 الحي: ${p.neighborhood} • أقرب شارع: ${p.street}</div>
          <div>🕒 ساعات العمل الإرشادية: ${p.openTime} – ${p.closeTime}</div>
        </div>
        <div class="doc-footer">
          <span class="hint-text" style="margin:0;">اضغط لعرض الاتجاهات</span>
          <a href="${mapHref}" target="_blank" rel="noopener noreferrer" class="btn-book">الموقع على الخريطة</a>
        </div>
      </article>
    `;
  }).join('');
}

function openBookingModal(docId) {
  const docObj = state.doctors.find(d => d.id === docId);
  if (!docObj) return;
  const hasPending = state.bookings.some(b => b.doctorId === docId && b.status === 'pending');
  if (hasPending) {
    showToast('لديك طلب حجز قيد انتظار موافقة السكرتير لهذا الطبيب', 'warn');
    return;
  }

  state.selectedDocForBook = docObj;
  const isClosed = docObj.isOpenNow === false;
  const todayBtn = document.querySelector('.day-btn[data-day="اليوم"]');
  const tomorrowBtn = document.querySelector('.day-btn[data-day="غداً"]');
  document.getElementById('closedDayHint').classList.toggle('hidden', !isClosed);

  if (isClosed) {
    todayBtn.disabled = true;
    state.selectedDay = 'غداً';
    document.querySelectorAll('.day-btn').forEach(b => b.classList.toggle('active', b === tomorrowBtn));
  } else {
    todayBtn.disabled = false;
    state.selectedDay = 'اليوم';
    document.querySelectorAll('.day-btn').forEach(b => b.classList.toggle('active', b === todayBtn));
  }

  document.getElementById('bookDocSummary').innerHTML = `
    <strong>${docObj.name} (${docObj.specialty})</strong>
    <span class="status-pill ${isClosed ? 'closed' : 'open'}" style="margin-right:6px;">${isClosed ? 'العيادة مغلقة' : 'العيادة مفتوحة'}</span><br/>
    ${docObj.clinic} • ${docObj.gov} - ${docObj.neighborhood}<br/>
    الكشفية: <strong>${Number(docObj.fee).toLocaleString()} د.ع</strong>
  `;
  const fnInput = document.getElementById('bookPatientFullName');
  if (fnInput) fnInput.value = '';
  document.getElementById('bookingModal').classList.remove('hidden');
}

function renderBookings() {
  document.getElementById('bookingsCountBadge').textContent = `${state.bookings.length} حجوزات`;
  const el = document.getElementById('bookingsList');
  if (state.bookings.length === 0) {
    el.innerHTML = `<div class="card-box" style="text-align:center;">لا توجد حجوزات مسجلة حتى الآن.</div>`;
    return;
  }

  el.innerHTML = state.bookings.map(b => {
    const docObj = state.doctors.find(d => d.id === b.doctorId);
    const currentQ = Number(docObj?.currentQueueNumber || 0);
    let statusClass = 'open';
    let statusText = 'الحجز مؤكد';
    if (b.status === 'pending') { statusClass = 'pending'; statusText = 'انتظر موافقة السكرتير'; }
    else if (b.status === 'completed') { statusClass = 'open'; statusText = 'تم الدخول إلى الطبيب'; }
    else if (b.status === 'no_show') { statusClass = 'closed'; statusText = 'لم يحضر المراجع'; }
    else if (b.status === 'clinic_closed') { statusClass = 'closed'; statusText = 'العيادة مغلقة'; }

    let liveTrackerHtml = '';
    if (b.status === 'approved' && b.queueNumber) {
      let remaining = 0;
      if (currentQ === 0) remaining = Math.max(0, b.queueNumber - 1);
      else if (b.queueNumber > currentQ) remaining = Math.max(0, b.queueNumber - currentQ - 1);

      let bannerTitle = remaining > 0 ? formatRemainingText(remaining) : (b.queueNumber === currentQ ? 'حان موعد باصك الآن!' : 'باصك هو التالي للدخول — استعد');
      let queueStateLabel = 'بانتظار الوصول';
      if (b.queueStatus === 'called' || b.queueNumber === currentQ) {
        bannerTitle = 'تم استدعاؤك للدخول إلى العيادة';
        queueStateLabel = 'تم الاستدعاء للدخول';
      } else if (b.queueStatus === 'postponed') {
        bannerTitle = 'تم تأجيل الباص مؤقتاً';
        queueStateLabel = 'مؤجل مؤقتاً';
      }

      liveTrackerHtml = `
        <div class="live-queue-card">
          <div class="live-queue-top">
            <strong style="font-size:14px;">حجزي في عيادة الطبيب</strong>
            <span class="status-pill open">${statusText}</span>
          </div>
          <div class="live-queue-boxes">
            <div class="lq-box">
              <span>رقم الباص</span>
              <strong>${b.queueNumber}</strong>
            </div>
            <div class="lq-box">
              <span>الباص الحالي</span>
              <strong>${currentQ}</strong>
            </div>
          </div>
          <div class="lq-banner">
            <strong>${bannerTitle}</strong>
            <span>يتحدث العدد تلقائياً حسب حركة العيادة.</span>
          </div>
          ${docObj?.isDelayed ? `<div style="background:#7f1d1d; color:#fee2e2; padding:6px 10px; border-radius:8px; font-size:11px; font-weight:700;">تنبيه: الطبيب متأخر عن موعده</div>` : ''}
          ${docObj?.isPaused ? `<div style="background:#78350f; color:#fef3c7; padding:6px 10px; border-radius:8px; font-size:11px; font-weight:700;">تنبيه: تم إيقاف استقبال الحجوزات الجديدة مؤقتاً</div>` : ''}
          <div class="lq-footer">
            <span style="color:#94a3b8;">حالة الباص</span>
            <strong>${queueStateLabel}</strong>
          </div>
        </div>
      `;
    }

    return `
      <div class="doc-card">
        <div class="doc-name-row">
          <strong>${b.queueNumber ? `رقم الباص #${b.queueNumber}` : 'بانتظار تحديد رقم الباص'}</strong>
          <span class="status-pill ${statusClass}">${statusText}</span>
        </div>
        <div><strong>${b.doctorName}</strong> — ${b.clinic} (${b.day}${b.targetDate ? ` • ${b.targetDate}` : ''})</div>
        ${b.patientFullName ? `<div class="hint-text" style="margin:0;">اسم المراجع: <strong>${b.patientFullName}</strong></div>` : ''}
        <div>${getPaymentLabelHtml(b)}</div>
        <div class="time-meta">
          <div>📅 وقت إرسال الطلب: ${formatDateTime(b.createdAt)}</div>
          ${b.approvedAt ? `<div>✅ وقت الموافقة: ${formatDateTime(b.approvedAt)}</div>` : ''}
        </div>
        ${liveTrackerHtml}
        ${b.status === 'clinic_closed' && (b.paymentMethod === 'superqi' || b.paymentStatus === 'paid') && b.paymentStatus !== 'refund_requested' ? `
          <button type="button" data-refund-id="${b.id}" class="btn-gold refund-btn">طلب إرجاع المبلغ</button>
        ` : ''}
      </div>
    `;
  }).join('');

  el.querySelectorAll('.refund-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const b = state.bookings.find(x => x.id === btn.dataset.refundId);
      if (!b) return;
      try {
        await updateDoc(doc(db, 'bookings', b.id), { paymentStatus: 'refund_requested' });
        await addDoc(collection(db, 'refund_requests'), {
          bookingId: b.id, patientId: state.user.uid, patientPhone: state.user.phone || '-',
          doctorName: b.doctorName, amount: b.fee, status: 'pending', createdAt: serverTimestamp()
        });
        showToast('تم إرسال طلب إرجاع المبلغ إلى الإدارة');
      } catch (err) { showToast('خطأ: ' + (err.code || err.message), 'error'); }
    });
  });
}

function renderDoctorSectionState() {
  const formCard = document.getElementById('docFormCard');
  const pendCard = document.getElementById('docPendingCard');
  const rejCard = document.getElementById('docRejectedCard');
  const appCard = document.getElementById('docApprovedCard');
  const navLabel = document.getElementById('navDoctorLabel');

  [formCard, pendCard, rejCard, appCard].forEach(c => c.classList.add('hidden'));

  const d = state.myDoctorProfile;
  if (!d) {
    navLabel.textContent = 'تسجيل طبيب';
    formCard.classList.remove('hidden');
  } else if (d.status === 'pending') {
    navLabel.textContent = 'حالة الطلب';
    pendCard.classList.remove('hidden');
  } else if (d.status === 'rejected') {
    navLabel.textContent = 'حالة الطلب';
    document.getElementById('docRejectReasonText').textContent = `السبب: ${d.rejectionReason || 'يرجى التأكد من وضوح صورة هوية نقابة الأطباء'}`;
    rejCard.classList.remove('hidden');
  } else {
    navLabel.textContent = 'ملفي الطبي';
    const isClosed = d.isOpenNow === false;
    appCard.classList.remove('hidden');
    appCard.innerHTML = `
      <div class="doc-top" style="margin-bottom:12px;">
        <div class="doc-avatar">${d.photoUrl ? `<img src="${d.photoUrl}" alt="${d.name}" />` : 'د'}</div>
        <div class="doc-info">
          <h2 class="section-title" style="margin:0;">${d.name}</h2>
          <div class="doc-spec">${d.specialty} • ${d.clinic}</div>
          <span class="status-pill ${d.isActive ? 'open' : 'closed'}">
            ${d.isActive ? `معتمد ومنشور في ${d.gov}` : 'موقوف مؤقتاً من الإدارة'}
          </span>
          <span class="status-pill ${isClosed ? 'closed' : 'open'}" style="margin-right:4px;">
            ${isClosed ? 'العيادة مغلقة' : 'العيادة مفتوحة'}
          </span>
        </div>
      </div>
      <div class="meta-line">رقم التواصل: <strong>${d.phone}</strong></div>
      <div class="meta-line">العنوان: <strong>${d.gov} - ${d.district} - ${d.neighborhood}</strong></div>
      <div class="meta-line">أوقات الدوام: <strong>${d.openTime} – ${d.closeTime}</strong></div>
      <div class="meta-line">الكشفية: <strong>${Number(d.fee).toLocaleString()} د.ع</strong></div>
      <div class="meta-line">بريد السكرتير: <strong>${d.secretaryEmail || 'غير محدد'}</strong></div>
      <div class="meta-line">هاتف السكرتير: <strong>${d.secretaryPhone || 'غير محدد'}</strong></div>
      <div class="meta-line">الباقة الحالية: <strong>${isVipActive(d) ? `الاشتراك المميز VIP (ينتهي في ${formatDateTime(d.vipExpiresAt)})` : (d.vipStatus === 'pending' ? 'طلب VIP قيد المراجعة' : 'التسجيل الاعتيادي')}</strong></div>
      ${!isVipActive(d) && d.vipStatus !== 'pending' ? `
        <button id="requestVipUpgradeBtn" type="button" class="btn-gold full-w" style="margin-top:12px;">
          الاشتراك في الباقة المميزة VIP (50,000 د.ع شهرياً)
        </button>
      ` : ''}
    `;
    const reqVipBtn = document.getElementById('requestVipUpgradeBtn');
    if (reqVipBtn) {
      reqVipBtn.addEventListener('click', async () => {
        try {
          await updateDoc(doc(db, 'doctors', d.id), {
            vipStatus: 'pending',
            vipFee: 50000,
            vipRequestedAt: serverTimestamp()
          });
          showToast('تم إرسال طلب الاشتراك المميز VIP بمبلغ 50,000 د.ع للإدارة');
          await refreshAllData();
        } catch (err) { showToast('تعذر إرسال الطلب: ' + (err.code || err.message), 'error'); }
      });
    }
  }
}

function renderSecretaryDashboard() {
  const d = state.secDoctor;
  if (!d) return;
  const isClosed = d.isOpenNow === false;
  const isPaused = d.isPaused === true;
  const isDelayed = d.isDelayed === true;

  document.getElementById('secClinicHeader').innerHTML = `
    <div class="seat-counter-box">
      <div class="seat-counter-title"><span>🪑</span><span>حجوزات المقاعد</span></div>
      <div class="seat-counter-num">${d.approvedCount || 0}</div>
    </div>

    <div class="doc-name-row" style="margin-bottom:6px;">
      <h2 class="section-title" style="margin:0;">${d.name} — ${d.clinic}</h2>
      <span class="status-pill ${isClosed ? 'closed' : 'open'}">${isClosed ? 'العيادة مغلقة' : 'العيادة مفتوحة'}</span>
    </div>
    <p class="hint-text" style="margin-bottom:10px;">إدارة العيادة المباشرة (${d.gov}) • الباص الحالي: <strong>${d.currentQueueNumber || 0}</strong></p>

    <div class="grid-3" style="margin-bottom:8px;">
      <div>
        <label style="font-size:10px; font-weight:700; color:#475569;">وقت الفتح</label>
        <input id="secEditOpen" type="text" value="${d.openTime}" />
      </div>
      <div>
        <label style="font-size:10px; font-weight:700; color:#475569;">وقت الإغلاق</label>
        <input id="secEditClose" type="text" value="${d.closeTime}" />
      </div>
      <div>
        <label style="font-size:10px; font-weight:700; color:#475569;">الكشفية (د.ع)</label>
        <input id="secEditFee" type="number" value="${d.fee}" />
      </div>
    </div>
    <button id="secSaveClinicBtn" type="button" class="btn-primary" style="padding:10px; font-size:12px;">حفظ أوقات الدوام والكشفية</button>

    <div class="status-toggle-box">
      <div>
        <strong>حالة العيادة الحالية</strong>
      </div>
      <button id="secToggleCloseBtn" type="button" class="${isClosed ? 'btn-open-soft' : 'btn-danger-soft'}">
        ${isClosed ? 'فتح العيادة' : 'إغلاق العيادة'}
      </button>
    </div>

    <div class="sec-controls-grid">
      <button id="secNextPatientBtn" type="button" class="btn-primary" style="grid-column:span 2; padding:10px; font-size:12px;">📢 استدعاء المريض التالي</button>
      <button id="secPauseBtn" type="button" class="btn-warn-soft ${isPaused ? 'active' : ''}">
        ${isPaused ? 'استئناف استقبال الحجوزات' : 'إيقاف استقبال الحجوزات مؤقتاً'}
      </button>
      <button id="secDelayBtn" type="button" class="btn-warn-soft ${isDelayed ? 'active' : ''}">
        ${isDelayed ? 'إلغاء تنبيه التأخير' : 'الطبيب متأخر عن موعده'}
      </button>
    </div>
  `;

  document.getElementById('secSaveClinicBtn').addEventListener('click', async () => {
    try {
      await updateDoc(doc(db, 'doctors', d.id), {
        openTime: document.getElementById('secEditOpen').value.trim(),
        closeTime: document.getElementById('secEditClose').value.trim(),
        fee: parseInt(document.getElementById('secEditFee').value, 10) || d.fee
      });
      showToast('تم حفظ أوقات الدوام والكشفية بنجاح');
    } catch (err) { showToast('غير مصرح لك بهذا الإجراء: ' + (err.code || err.message), 'error'); }
  });

  document.getElementById('secToggleCloseBtn').addEventListener('click', async () => {
    try {
      if (isClosed) {
        // إعادة فتح العيادة: يبدأ عداد جديد من الصفر لفترة تشغيل جديدة
        await updateDoc(doc(db, 'doctors', d.id), {
          isOpenNow: true,
          approvedCount: 0,
          currentQueueNumber: 0,
          isPaused: false,
          isDelayed: false,
          currentSessionId: String(Date.now())
        });
        showToast('تم فتح العيادة وبدء عداد جديد للفترة الحالية');
      } else {
        // إغلاق العيادة: يبقى العدد محفوظاً ولا يتم تصفيره
        await updateDoc(doc(db, 'doctors', d.id), { isOpenNow: false });
        showToast('تم إغلاق العيادة وحفظ إحصائية الفترة الحالية', 'warn');
      }
    } catch (err) { showToast('غير مصرح لك بهذا الإجراء: ' + (err.code || err.message), 'error'); }
  });

  document.getElementById('secNextPatientBtn').addEventListener('click', async () => {
    try {
      const curQ = Number(d.currentQueueNumber || 0);
      const nextApproved = state.secBookings
        .filter(b => b.status === 'approved' && Number(b.queueNumber || 0) > curQ)
        .sort((a, b) => Number(a.queueNumber) - Number(b.queueNumber))[0];
      const nextQ = nextApproved ? Number(nextApproved.queueNumber) : curQ + 1;
      const batch = writeBatch(db);
      batch.update(doc(db, 'doctors', d.id), { currentQueueNumber: nextQ });
      if (nextApproved) {
        batch.update(doc(db, 'bookings', nextApproved.id), { queueStatus: 'called' });
      }
      await batch.commit();
      showToast(`تم استدعاء الباص رقم #${nextQ}`);
    } catch (err) { showToast('تعذر الاستدعاء: ' + (err.code || err.message), 'error'); }
  });

  document.getElementById('secPauseBtn').addEventListener('click', async () => {
    try {
      await updateDoc(doc(db, 'doctors', d.id), { isPaused: !isPaused });
      showToast(!isPaused ? 'تم إيقاف استقبال الحجوزات مؤقتاً' : 'تم استئناف استقبال الحجوزات');
    } catch (err) { showToast('تعذر التحديث: ' + (err.code || err.message), 'error'); }
  });

  document.getElementById('secDelayBtn').addEventListener('click', async () => {
    try {
      await updateDoc(doc(db, 'doctors', d.id), { isDelayed: !isDelayed });
      showToast(!isDelayed ? 'تم إشعار المراجعين بتأخر الطبيب' : 'تم إلغاء تنبيه التأخير');
    } catch (err) { showToast('تعذر التحديث: ' + (err.code || err.message), 'error'); }
  });

  const qEl = document.getElementById('secQueueList');
  const todayStr = getLocalDateStr(0);
  const clinicOpenNow = !isClosed;
  const currentList = state.secBookings.filter(b => {
    if (b.status === 'approved') return !b.targetDate || b.targetDate <= todayStr;
    if (b.status === 'pending') return !b.targetDate || (b.targetDate <= todayStr && clinicOpenNow);
    return false;
  });
  const pastList = state.secBookings.filter(b => b.status === 'completed' || b.status === 'no_show' || b.status === 'clinic_closed');
  const displayList = state.secTab === 'past' ? pastList : currentList;

  const tabsHtml = `
    <div class="sec-subtabs">
      <button type="button" data-sectab="current" class="sec-subtab-btn ${state.secTab === 'current' ? 'active' : ''}">
        الحجوزات الحالية (${currentList.length})
      </button>
      <button type="button" data-sectab="past" class="sec-subtab-btn ${state.secTab === 'past' ? 'active' : ''}">
        الحجوزات السابقة (${pastList.length})
      </button>
    </div>
  `;

  if (displayList.length === 0) {
    qEl.innerHTML = tabsHtml + `<div class="card-box" style="text-align:center;">${state.secTab === 'past' ? 'لا توجد حجوزات سابقة مكتملة حتى الآن.' : 'لا توجد حجوزات حالية لعيادتك.'}</div>`;
    qEl.querySelectorAll('.sec-subtab-btn').forEach(tb => {
      tb.addEventListener('click', () => { state.secTab = tb.dataset.sectab; renderSecretaryDashboard(); });
    });
    return;
  }

  qEl.innerHTML = tabsHtml + displayList.map(b => {
    let stateBadge = '';
    if (b.status === 'pending') stateBadge = `<span class="status-pill pending">بانتظار الموافقة</span>`;
    else if (b.status === 'approved') stateBadge = `<span class="status-pill open">تمت الموافقة</span>`;
    else if (b.status === 'no_show') stateBadge = `<span class="status-pill closed">لم يحضر</span>`;
    else stateBadge = `<span class="status-pill open">مكتمل ✓</span>`;

    let actionHtml = '';
    if (b.status === 'pending') {
      actionHtml = `
        <div class="sec-approve-row" style="margin-top:8px;">
          <input type="number" min="1" placeholder="رقم الباص" data-qinput="${b.id}" class="sec-queue-input" />
          <button type="button" data-approve-bk="${b.id}" class="btn-book sec-approve-btn">موافقة</button>
        </div>
      `;
    } else if (b.status === 'approved') {
      actionHtml = `
        <div class="sec-controls-grid" style="margin-top:8px;">
          <button type="button" data-enter-bk="${b.id}" class="btn-book sec-enter-btn" style="grid-column:span 2;">المريض دخل إلى الطبيب</button>
          <button type="button" data-postpone-bk="${b.id}" class="btn-warn-soft sec-postpone-btn">تأجيل الباص</button>
          <button type="button" data-noshow-bk="${b.id}" class="btn-danger-soft sec-noshow-btn">المريض لم يحضر</button>
        </div>
      `;
    } else if (b.status === 'no_show') {
      actionHtml = `<span class="status-pill closed">المريض لم يحضر</span>`;
    } else {
      actionHtml = `<span class="status-pill open">تم الدخول إلى الطبيب وإكمال المراجعة ✓</span>`;
    }

    const displayPatient = b.patientFullName || b.patientName || 'مراجع';
    return `
      <div class="doc-card">
        <div class="doc-name-row">
          <strong>${b.queueNumber ? `باص #${b.queueNumber}` : 'طلب جديد'} • ${displayPatient} (${b.day})</strong>
          <div style="display:flex; gap:4px; flex-wrap:wrap;">
            ${stateBadge}
            ${b.queueStatus === 'postponed' && b.status === 'approved' ? `<span class="status-pill pending">مؤجل</span>` : ''}
            ${b.queueStatus === 'called' && b.status === 'approved' ? `<span class="status-pill open">تم الاستدعاء</span>` : ''}
          </div>
        </div>
        <div>${getPaymentLabelHtml(b)}</div>
        <div class="time-meta">
          <div>📅 وقت الطلب: ${formatDateTime(b.createdAt)}</div>
          ${b.approvedAt ? `<div>✅ وقت الموافقة: ${formatDateTime(b.approvedAt)}</div>` : ''}
        </div>
        ${actionHtml}
      </div>
    `;
  }).join('');

  qEl.querySelectorAll('.sec-subtab-btn').forEach(tb => {
    tb.addEventListener('click', () => { state.secTab = tb.dataset.sectab; renderSecretaryDashboard(); });
  });

  qEl.querySelectorAll('.sec-approve-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const bkId = btn.dataset.approveBk;
      const b = state.secBookings.find(x => x.id === bkId);
      const inputEl = qEl.querySelector(`.sec-queue-input[data-qinput="${bkId}"]`);
      const qNum = parseInt(inputEl?.value || '', 10);
      if (!qNum || qNum < 1) {
        showToast('يرجى إدخال رقم الباص للمراجع قبل الموافقة', 'error');
        return;
      }
      try {
        const batch = writeBatch(db);
        batch.update(doc(db, 'bookings', bkId), {
          status: 'approved',
          queueNumber: qNum,
          queueStatus: 'waiting',
          approvedAt: serverTimestamp(),
          sessionId: d.currentSessionId || 'default',
          countedInSession: true
        });
        if (!b?.countedInSession) {
          batch.update(doc(db, 'doctors', d.id), { approvedCount: increment(1) });
        }
        await batch.commit();
        showToast(`تمت الموافقة وتحديد رقم الباص (#${qNum})`);
      } catch (err) { showToast('خطأ: ' + (err.code || err.message), 'error'); }
    });
  });

  qEl.querySelectorAll('.sec-enter-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const b = state.secBookings.find(x => x.id === btn.dataset.enterBk);
      if (!b) return;
      try {
        const batch = writeBatch(db);
        const nextPayStatus = b.paymentMethod === 'superqi' ? 'paid' : 'paid_cash';
        batch.update(doc(db, 'bookings', b.id), {
          status: 'completed',
          queueStatus: 'in_room',
          paymentStatus: nextPayStatus
        });
        if (Number(b.queueNumber || 0) > Number(d.currentQueueNumber || 0)) {
          batch.update(doc(db, 'doctors', d.id), { currentQueueNumber: Number(b.queueNumber) });
        }
        batch.delete(doc(db, 'booking_locks', `${b.patientId}_${b.doctorId}`));
        await batch.commit();
        showToast('تم تسجيل دخول المريض إلى الطبيب');
      } catch (err) { showToast('خطأ: ' + (err.code || err.message), 'error'); }
    });
  });

  qEl.querySelectorAll('.sec-postpone-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const b = state.secBookings.find(x => x.id === btn.dataset.postponeBk);
      if (!b) return;
      try {
        await updateDoc(doc(db, 'bookings', b.id), { queueStatus: 'postponed' });
        showToast('تم تأجيل الباص للمراجع', 'warn');
      } catch (err) { showToast('خطأ: ' + (err.code || err.message), 'error'); }
    });
  });

  qEl.querySelectorAll('.sec-noshow-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const b = state.secBookings.find(x => x.id === btn.dataset.noshowBk);
      if (!b) return;
      try {
        const batch = writeBatch(db);
        batch.update(doc(db, 'bookings', b.id), { status: 'no_show', queueStatus: 'no_show' });
        batch.delete(doc(db, 'booking_locks', `${b.patientId}_${b.doctorId}`));
        await batch.commit();
        showToast('تم تسجيل عدم حضور المراجع', 'warn');
      } catch (err) { showToast('خطأ: ' + (err.code || err.message), 'error'); }
    });
  });
}

function renderAdminList() {
  if (!isAdminUser()) return;
  const el = document.getElementById('adminContentList');
  if (state.adminTab === 'pending') {
    const list = state.doctors.filter(d => d.status === 'pending');
    if (list.length === 0) {
      el.innerHTML = `<div class="card-box" style="text-align:center;">لا توجد طلبات أطباء جديدة بانتظار المراجعة.</div>`;
      return;
    }
    el.innerHTML = list.map(d => `
      <div class="doc-card">
        <strong>${d.name} (${d.specialty})</strong>
        <div class="hint-text" style="margin:0;">${d.clinic} • ${d.gov} - ${d.district} - ${d.neighborhood}</div>
        <div class="hint-text" style="margin:0;">الهاتف: ${d.phone} • السكرتير: ${d.secretaryEmail || '-'}</div>
        <label style="font-size:11px; font-weight:800; color:#084f4e;">هوية نقابة الأطباء (اضغط للتكبير):</label>
        <img src="${d.licensePhotoUrl || ''}" class="license-preview zoom-trigger" alt="هوية النقابة" />
        <div class="grid-2">
          <button type="button" data-approve-id="${d.id}" class="btn-book approve-doc-btn">موافقة ونشر</button>
          <button type="button" data-reject-id="${d.id}" class="btn-danger-soft reject-doc-btn">رفض الطلب</button>
        </div>
      </div>
    `).join('');
  } else if (state.adminTab === 'vip') {
    const activeVips = state.doctors.filter(d => isVipActive(d));
    const vipRequests = state.doctors.filter(d => d.vipStatus === 'pending');
    const vipAll = state.doctors.filter(d => d.isVip || d.vipStatus === 'pending' || (d.vipHistory && d.vipHistory.length > 0));

    let vipHtml = `
      <div class="seat-counter-box">
        <div class="seat-counter-title"><span>⭐</span><span>عدد الأطباء المشتركين حالياً في VIP</span></div>
        <div class="seat-counter-num">${activeVips.length}</div>
      </div>
    `;

    if (vipRequests.length > 0) {
      vipHtml += `<h3 class="section-title" style="margin:4px 0;">طلبات اشتراك VIP الجديدة</h3>`;
      vipHtml += vipRequests.map(d => `
        <div class="doc-card vip-card">
          <div class="doc-name-row">
            <strong>${d.name} (${d.specialty})</strong>
            <span class="vip-badge">طلب VIP جديد</span>
          </div>
          <div class="hint-text" style="margin:0;">${d.gov} • ${d.clinic} • قيمة الاشتراك: <strong>50,000 د.ع شهرياً</strong></div>
          <div class="grid-2">
            <button type="button" data-vip-approve="${d.id}" class="btn-book vip-approve-btn">تفعيل VIP (30 يوماً)</button>
            <button type="button" data-vip-reject="${d.id}" class="btn-danger-soft vip-reject-btn">رفض الطلب</button>
          </div>
        </div>
      `).join('');
    }

    vipHtml += `<h3 class="section-title" style="margin:8px 0 4px;">سجل وإدارة اشتراكات VIP</h3>`;
    if (vipAll.length === 0) {
      vipHtml += `<div class="card-box" style="text-align:center;">لا توجد اشتراكات VIP مسجلة حتى الآن.</div>`;
    } else {
      vipHtml += vipAll.map(d => {
        const activeNow = isVipActive(d);
        const hist = Array.isArray(d.vipHistory) ? d.vipHistory : [];
        return `
          <div class="doc-card ${activeNow ? 'vip-card' : ''}">
            <div class="doc-name-row">
              <strong>${d.name} (${d.specialty})</strong>
              <span class="status-pill ${activeNow ? 'open' : 'closed'}">${activeNow ? 'VIP نشط' : 'منتهي / متوقف'}</span>
            </div>
            <div class="hint-text" style="margin:0;">${d.gov} • ${d.clinic} • الاشتراك: <strong>50,000 د.ع</strong></div>
            <div class="time-meta">
              <div>📅 بداية الاشتراك: ${formatDateTime(d.vipStartAt)}</div>
              <div>⏳ انتهاء الاشتراك: ${formatDateTime(d.vipExpiresAt)}</div>
              <div>🔁 عدد التجديدات: <strong>${hist.length}</strong></div>
            </div>
            ${hist.length > 0 ? `
              <div class="summary-box" style="padding:8px; font-size:11px;">
                <strong>سجل التجديدات:</strong><br/>
                ${hist.map(h => `• ${h.type || 'تجديد'} — ${Number(h.amount || 50000).toLocaleString()} د.ع (${formatDateTime(h.date)})`).join('<br/>')}
              </div>
            ` : ''}
            <div class="grid-2">
              <button type="button" data-vip-renew="${d.id}" class="btn-book vip-renew-btn">${activeNow ? 'تجديد 30 يوماً' : 'تفعيل VIP (30 يوماً)'}</button>
              ${activeNow ? `<button type="button" data-vip-stop="${d.id}" class="btn-danger-soft vip-stop-btn">إيقاف VIP</button>` : ''}
            </div>
          </div>
        `;
      }).join('');
    }
    el.innerHTML = vipHtml;
  } else if (state.adminTab === 'approved') {
    const list = state.doctors.filter(d => d.status === 'approved');
    if (list.length === 0) {
      el.innerHTML = `<div class="card-box" style="text-align:center;">لا يوجد أطباء معتمدون حالياً.</div>`;
      return;
    }
    el.innerHTML = list.map(d => `
      <div class="doc-card">
        <div class="doc-name-row">
          <div>
            <strong>${d.name}</strong>
            <div class="hint-text" style="margin:0;">${d.gov} • ${d.specialty} • ${d.clinic} • حجوزات المقاعد: <strong>${d.approvedCount || 0}</strong></div>
          </div>
          <span class="status-pill ${d.isActive ? 'open' : 'closed'}">${d.isActive ? 'ظاهر' : 'موقوف'}</span>
        </div>
        <div class="grid-2">
          <button type="button" data-toggle-active="${d.id}" data-cur-active="${d.isActive ? '1' : '0'}" class="${d.isActive ? 'btn-gold' : 'btn-open-soft'} toggle-active-btn">
            ${d.isActive ? 'إيقاف الظهور' : 'تفعيل الظهور'}
          </button>
          <button type="button" data-del-id="${d.id}" class="btn-danger-soft del-doc-btn">حذف الطبيب</button>
        </div>
      </div>
    `).join('');
  } else if (state.adminTab === 'pharm_pending') {
    const list = state.pharmacies.filter(p => p.status === 'pending');
    if (list.length === 0) {
      el.innerHTML = `<div class="card-box" style="text-align:center;">لا توجد طلبات صيدليات جديدة بانتظار المراجعة.</div>`;
      return;
    }
    el.innerHTML = list.map(p => `
      <div class="doc-card">
        <strong>${p.name}</strong>
        <div class="hint-text" style="margin:0;">${p.gov} - ${p.district} - ${p.neighborhood} (${p.street})</div>
        <div class="hint-text" style="margin:0;">الهاتف: ${p.phone} • الساعات: ${p.openTime} – ${p.closeTime}</div>
        <a href="${buildMapLink(p)}" target="_blank" rel="noopener noreferrer" class="btn-gold" style="text-align:center; text-decoration:none;">معاينة الموقع على الخريطة</a>
        <label style="font-size:11px; font-weight:800; color:#084f4e;">هوية نقابة الصيادلة (اضغط للتكبير):</label>
        <img src="${p.licensePhotoUrl || ''}" class="license-preview zoom-trigger" alt="هوية الصيادلة" />
        <div class="grid-2">
          <button type="button" data-approve-pharm="${p.id}" class="btn-book approve-pharm-btn">موافقة ونشر</button>
          <button type="button" data-reject-pharm="${p.id}" class="btn-danger-soft reject-pharm-btn">رفض الطلب</button>
        </div>
      </div>
    `).join('');
  } else if (state.adminTab === 'pharm_approved') {
    const list = state.pharmacies.filter(p => p.status === 'approved');
    if (list.length === 0) {
      el.innerHTML = `<div class="card-box" style="text-align:center;">لا توجد صيدليات معتمدة حالياً.</div>`;
      return;
    }
    el.innerHTML = list.map(p => `
      <div class="doc-card">
        <div class="doc-name-row">
          <div>
            <strong>${p.name}</strong>
            <div class="hint-text" style="margin:0;">${p.gov} • ${p.district} • ${p.neighborhood}</div>
          </div>
          <span class="status-pill ${p.isActive ? 'open' : 'closed'}">${p.isActive ? 'ظاهرة' : 'موقوفة'}</span>
        </div>
        <div class="grid-2">
          <button type="button" data-toggle-pharm="${p.id}" data-cur-active="${p.isActive ? '1' : '0'}" class="${p.isActive ? 'btn-gold' : 'btn-open-soft'} toggle-pharm-btn">
            ${p.isActive ? 'إيقاف الظهور' : 'تفعيل الظهور'}
          </button>
          <button type="button" data-del-pharm="${p.id}" class="btn-danger-soft del-pharm-btn">حذف الصيدلية</button>
        </div>
      </div>
    `).join('');
  } else if (state.adminTab === 'ads') {
    const ad = state.currentAd;
    el.innerHTML = `
      <div class="card-box">
        <h3 class="section-title">نشر إعلان مصوّر بملء الشاشة</h3>
        <p class="hint-text">ارفع صورة طولية (عمودية) واحدة فقط بدون نصوص؛ تظهر للمستخدم مرة واحدة حتى يغلقها بعلامة (✕).</p>
        <div class="field-group">
          <label>اختر صورة الإعلان (بالطول) *</label>
          <input id="adminAdFileInput" type="file" accept="image/*" />
        </div>
        <button id="publishAdBtn" type="button" class="btn-primary">نشر الإعلان الآن</button>
      </div>
      ${ad && ad.active && ad.imageUrl ? `
        <div class="card-box">
          <strong style="display:block; margin-bottom:8px;">الإعلان النشط حالياً:</strong>
          <img src="${ad.imageUrl}" style="width:100%; max-height:280px; object-fit:contain; border-radius:12px; margin-bottom:10px; background:#000;" />
          <button id="deleteCurrentAdBtn" type="button" class="btn-danger-soft full-w">حذف الإعلان الحالي</button>
        </div>
      ` : `<div class="card-box" style="text-align:center;">لا يوجد إعلان نشط حالياً.</div>`}
    `;

    document.getElementById('publishAdBtn').addEventListener('click', async () => {
      const file = document.getElementById('adminAdFileInput').files[0];
      if (!file) { showToast('يرجى اختيار صورة الإعلان أولاً', 'error'); return; }
      const imgCheck = new Image();
      const reader = new FileReader();
      reader.onload = ev => {
        imgCheck.onload = async () => {
          if (imgCheck.width > imgCheck.height) {
            showToast('يجب أن تكون صورة الإعلان بالطول (عمودية) وليست بالعرض', 'error');
            return;
          }
          try {
            showToast('جاري تجهيز ونشر الإعلان...');
            const imageUrl = await compressImageFile(file, 720, 0.82);
            await setDoc(doc(db, 'app_ads', 'current'), {
              adId: String(Date.now()), imageUrl, active: true, updatedAt: serverTimestamp()
            });
            showToast('تم نشر الإعلان بنجاح');
            await refreshAllData();
          } catch (err) { showToast('خطأ: ' + (err.code || err.message), 'error'); }
        };
        imgCheck.src = ev.target.result;
      };
      reader.readAsDataURL(file);
    });

    const delAdBtn = document.getElementById('deleteCurrentAdBtn');
    if (delAdBtn) {
      delAdBtn.addEventListener('click', async () => {
        await setDoc(doc(db, 'app_ads', 'current'), { adId: '', imageUrl: '', active: false, updatedAt: serverTimestamp() });
        showToast('تم حذف الإعلان الحالي');
        await refreshAllData();
      });
    }
  } else {
    if (state.refundRequests.length === 0) {
      el.innerHTML = `<div class="card-box" style="text-align:center;">لا توجد طلبات إرجاع مبالغ حالياً.</div>`;
      return;
    }
    el.innerHTML = state.refundRequests.map(r => `
      <div class="doc-card">
        <strong>طلب إرجاع: ${Number(r.amount).toLocaleString()} د.ع</strong>
        <div class="hint-text" style="margin:0;">هاتف المريض: ${r.patientPhone} • العيادة: ${r.doctorName || '-'}</div>
        <div class="hint-text" style="margin:0;">الحالة: ${r.status === 'approved_refunded' ? 'تم الإرجاع ✓' : 'قيد المراجعة'}</div>
        ${r.status === 'pending' ? `<button type="button" data-ref-done="${r.id}" class="btn-book ref-done-btn">تأكيد إرجاع المبلغ</button>` : ''}
      </div>
    `).join('');
  }

  el.querySelectorAll('.zoom-trigger').forEach(img => {
    img.addEventListener('click', () => {
      document.getElementById('zoomedImgEl').src = img.src;
      document.getElementById('imageZoomModal').classList.remove('hidden');
    });
  });
  el.querySelectorAll('.approve-doc-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const docId = btn.dataset.approveId;
      const d = state.doctors.find(x => x.id === docId);
      const updates = { status: 'approved', isActive: true };
      if (d?.planType === 'vip') {
        const now = new Date();
        const exp = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
        updates.isVip = true;
        updates.vipStatus = 'active';
        updates.vipFee = 50000;
        updates.vipStartAt = now.toISOString();
        updates.vipExpiresAt = exp.toISOString();
        updates.vipHistory = [{ date: now.toISOString(), amount: 50000, type: 'اشتراك جديد' }];
      }
      await updateDoc(doc(db, 'doctors', docId), updates);
      showToast('تمت الموافقة ونشر الطبيب في محافظته');
      await refreshAllData();
    });
  });

  el.querySelectorAll('.vip-approve-btn, .vip-renew-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const docId = btn.dataset.vipApprove || btn.dataset.vipRenew;
      const d = state.doctors.find(x => x.id === docId);
      const now = new Date();
      const baseMs = isVipActive(d) ? toMillis(d.vipExpiresAt) : now.getTime();
      const exp = new Date(baseMs + 30 * 24 * 60 * 60 * 1000);
      const prevHist = Array.isArray(d?.vipHistory) ? d.vipHistory : [];
      const newEntry = { date: now.toISOString(), amount: 50000, type: prevHist.length ? 'تجديد اشتراك' : 'تفعيل اشتراك' };
      await updateDoc(doc(db, 'doctors', docId), {
        isVip: true,
        vipStatus: 'active',
        vipFee: 50000,
        vipStartAt: isVipActive(d) && d.vipStartAt ? d.vipStartAt : now.toISOString(),
        vipExpiresAt: exp.toISOString(),
        vipHistory: [...prevHist, newEntry]
      });
      showToast('تم تفعيل الاشتراك المميز VIP لمدة 30 يوماً');
      await refreshAllData();
    });
  });

  el.querySelectorAll('.vip-reject-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      await updateDoc(doc(db, 'doctors', btn.dataset.vipReject), { vipStatus: 'rejected', isVip: false });
      showToast('تم رفض طلب الاشتراك المميز', 'warn');
      await refreshAllData();
    });
  });

  el.querySelectorAll('.vip-stop-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      await updateDoc(doc(db, 'doctors', btn.dataset.vipStop), { isVip: false, vipStatus: 'stopped' });
      showToast('تم إيقاف الاشتراك المميز واستبعاد الطبيب من التناوب', 'warn');
      await refreshAllData();
    });
  });
  el.querySelectorAll('.reject-doc-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      await updateDoc(doc(db, 'doctors', btn.dataset.rejectId), {
        status: 'rejected', isActive: false, rejectionReason: 'يرجى التأكد من وضوح صورة هوية نقابة الأطباء ومطابقة البيانات'
      });
      showToast('تم رفض الطلب وإبلاغ الطبيب', 'warn');
      await refreshAllData();
    });
  });
  el.querySelectorAll('.toggle-active-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const nextActive = btn.dataset.curActive !== '1';
      await updateDoc(doc(db, 'doctors', btn.dataset.toggleActive), { isActive: nextActive });
      showToast(nextActive ? 'تم تفعيل ظهور الطبيب في التطبيق' : 'تم إيقاف ظهور الطبيب في التطبيق');
      await refreshAllData();
    });
  });
  el.querySelectorAll('.del-doc-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      await deleteDoc(doc(db, 'doctors', btn.dataset.delId));
      showToast('تم حذف الطبيب من التطبيق');
      await refreshAllData();
    });
  });

  el.querySelectorAll('.approve-pharm-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      await updateDoc(doc(db, 'pharmacies', btn.dataset.approvePharm), { status: 'approved', isActive: true });
      showToast('تمت الموافقة ونشر الصيدلية في التطبيق');
      await refreshAllData();
    });
  });
  el.querySelectorAll('.reject-pharm-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      await updateDoc(doc(db, 'pharmacies', btn.dataset.rejectPharm), {
        status: 'rejected', isActive: false, rejectionReason: 'يرجى التأكد من وضوح هوية نقابة الصيادلة والموقع الجغرافي'
      });
      showToast('تم رفض طلب الصيدلية', 'warn');
      await refreshAllData();
    });
  });
  el.querySelectorAll('.toggle-pharm-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const nextActive = btn.dataset.curActive !== '1';
      await updateDoc(doc(db, 'pharmacies', btn.dataset.togglePharm), { isActive: nextActive });
      showToast(nextActive ? 'تم تفعيل ظهور الصيدلية' : 'تم إيقاف ظهور الصيدلية');
      await refreshAllData();
    });
  });
  el.querySelectorAll('.del-pharm-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      await deleteDoc(doc(db, 'pharmacies', btn.dataset.delPharm));
      showToast('تم حذف الصيدلية من التطبيق');
      await refreshAllData();
    });
  });

  el.querySelectorAll('.ref-done-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      await updateDoc(doc(db, 'refund_requests', btn.dataset.refDone), { status: 'approved_refunded' });
      showToast('تم تأكيد إرجاع المبلغ للمريض');
      await refreshAllData();
    });
  });
}

function switchTab(tabId) {
  ['viewHome', 'viewPharmacies', 'viewBookings', 'viewDoctorReg', 'viewSecretary', 'viewAccount', 'viewAdmin'].forEach(id => {
    document.getElementById(id).classList.toggle('hidden', id !== tabId);
  });
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tabId));
}

document.addEventListener('DOMContentLoaded', async () => {
  populateSelects();

  // منع قائمة النسخ/السياق على النصوص الثابتة
  document.addEventListener('contextmenu', e => {
    if (!e.target.closest('input, textarea, select')) e.preventDefault();
  });

  // تحديث البيانات عند السحب للأسفل داخل التطبيق دون إعادة تحميل الصفحة أو تسجيل الخروج
  let touchStartY = 0;
  let pulling = false;
  document.addEventListener('touchstart', e => {
    if (window.scrollY <= 0 && !document.getElementById('mainApp').classList.contains('hidden')) {
      touchStartY = e.touches[0].clientY;
      pulling = true;
    } else {
      pulling = false;
    }
  }, { passive: true });
  document.addEventListener('touchend', async e => {
    if (!pulling) return;
    pulling = false;
    const diff = e.changedTouches[0].clientY - touchStartY;
    if (diff > 85 && window.scrollY <= 0) {
      showToast('جاري تحديث البيانات...');
      await refreshAllData();
    }
  }, { passive: true });

  // استعادة فورية من الذاكرة المحلية لتجنب وميض شاشة التسجيل عند فتح التطبيق
  const cached = loadProfileCache();
  if (cached && cached.uid) {
    await enterMainApp(cached, true);
  }

  try {
    const redir = await getRedirectResult(auth);
    if (redir?.user) await handleSignedInUser(redir.user);
  } catch (err) { showToast(err.code || err.message, 'warn'); }

  document.getElementById('googleLoginBtn').addEventListener('click', async () => {
    try {
      const res = await signInWithPopup(auth, googleProvider);
      await handleSignedInUser(res.user);
    } catch (err) {
      const code = err?.code || '';
      if (code === 'auth/popup-blocked' || code === 'auth/cancelled-popup-request') {
        await signInWithRedirect(auth, googleProvider);
      } else {
        showToast('تعذر تسجيل الدخول: ' + (code || err.message), 'warn');
      }
    }
  });

  document.getElementById('phoneLoginBtn').addEventListener('click', async () => {
    const phone = normalizePhone(document.getElementById('phoneLoginInput').value);
    const pass = document.getElementById('passPhoneLoginInput').value;
    if (phone.length < 9 || pass.length < 6) {
      showToast('يرجى إدخال رقم الهاتف الصحيح وكلمة المرور', 'error');
      return;
    }
    try {
      const lookupSnap = await getDoc(doc(db, 'phone_lookup', phone));
      if (!lookupSnap.exists() || !lookupSnap.data().email) {
        showToast('رقم الهاتف غير مرتبط بحساب مسجّل بعد', 'error');
        return;
      }
      const res = await signInWithEmailAndPassword(auth, lookupSnap.data().email, pass);
      await handleSignedInUser(res.user);
    } catch (err) {
      showToast('تعذر الدخول: تحقق من رقم الهاتف أو كلمة المرور', 'error');
    }
  });

  document.getElementById('emailLoginBtn').addEventListener('click', async () => {
    const email = document.getElementById('emailLoginInput').value.trim();
    const pass = document.getElementById('passLoginInput').value;
    if (!email || pass.length < 6) { showToast('أدخل بريداً إلكترونياً صحيحاً وكلمة مرور من 6 أحرف على الأقل', 'error'); return; }
    try {
      const res = await signInWithEmailAndPassword(auth, email, pass);
      await handleSignedInUser(res.user);
    } catch (err) {
      if (err.code === 'auth/user-not-found' || err.code === 'auth/invalid-credential') {
        try {
          const created = await createUserWithEmailAndPassword(auth, email, pass);
          await handleSignedInUser(created.user);
        } catch (cErr) { showToast('تحقق من البريد الإلكتروني أو كلمة المرور: ' + cErr.code, 'error'); }
      } else {
        showToast('خطأ في تسجيل الدخول: ' + err.code, 'error');
      }
    }
  });

  document.getElementById('completeRegBtn').addEventListener('click', async () => {
    const u = auth.currentUser;
    if (!u || state.isSubmitting) return;
    const name = document.getElementById('profileNameInput').value.trim();
    const phone = normalizePhone(document.getElementById('profilePhoneInput').value);
    const gov = document.getElementById('profileGovSelect').value;
    const pass = document.getElementById('profilePasswordInput').value;
    const hasPasswordProvider = u.providerData.some(p => p.providerId === 'password');

    if (name.length < 3 || phone.length < 9) {
      showToast('يرجى إدخال الاسم الكامل ورقم الهاتف بشكل صحيح', 'error');
      return;
    }
    if (!hasPasswordProvider && pass.length < 6) {
      showToast('يرجى تعيين كلمة مرور من 6 أحرف على الأقل للدخول برقم الهاتف لاحقاً', 'error');
      return;
    }

    state.isSubmitting = true;
    const btn = document.getElementById('completeRegBtn');
    btn.disabled = true;

    try {
      if (!hasPasswordProvider && u.email) {
        try {
          const cred = EmailAuthProvider.credential(u.email, pass);
          await linkWithCredential(u, cred);
        } catch (linkErr) {
          if (linkErr.code !== 'auth/provider-already-linked') throw linkErr;
        }
      }

      let photoUrl = '';
      const photoFile = document.getElementById('profilePhotoInput').files[0];
      if (photoFile) photoUrl = await compressImageFile(photoFile, 300, 0.75);

      const profile = { name, email: u.email || '', phone, gov, photoUrl, role: 'patient', createdAt: serverTimestamp() };
      const batch = writeBatch(db);
      batch.set(doc(db, 'users', u.uid), profile);
      if (u.email) {
        batch.set(doc(db, 'phone_lookup', phone), { email: u.email, uid: u.uid });
      }
      await batch.commit();

      const fullProfile = { uid: u.uid, ...profile };
      saveProfileCache(fullProfile);
      await enterMainApp(fullProfile);
      showToast('تم التسجيل وحفظ ملفك الشخصي بنجاح');
    } catch (err) {
      showToast('تعذر إتمام التسجيل: ' + (err.code || err.message), 'error');
    } finally {
      state.isSubmitting = false;
      btn.disabled = false;
    }
  });

  document.querySelectorAll('.nav-btn').forEach(btn => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  document.getElementById('searchDoctorInput').addEventListener('input', e => { state.searchQuery = e.target.value; renderDoctors(); });
  document.getElementById('searchPharmacyInput').addEventListener('input', e => { state.pharmSearchQuery = e.target.value; renderPharmacies(); });

  const govModal = document.getElementById('govModal');
  const openGovPicker = () => {
    document.getElementById('govGrid').innerHTML = GOVERNORATES.map(g =>
      `<button type="button" data-gov="${g}" class="gov-pick-btn ${g === state.activeGov ? 'active' : ''}">${g}</button>`
    ).join('');
    document.querySelectorAll('.gov-pick-btn').forEach(b => b.addEventListener('click', () => {
      state.activeGov = b.dataset.gov;
      govModal.classList.add('hidden');
      renderDoctors();
      renderPharmacies();
    }));
    govModal.classList.remove('hidden');
  };
  document.getElementById('openGovModalBtn').addEventListener('click', openGovPicker);
  document.getElementById('closeGovModalBtn').addEventListener('click', () => govModal.classList.add('hidden'));

  // التقديم لإظهار الصيدلية داخل هلا بيك
  document.getElementById('pharmApplyMiniBtn').addEventListener('click', () => {
    const p = state.myPharmacyProfile;
    if (p && (p.status === 'pending' || p.status === 'approved')) {
      showToast('لديك صيدلية مسبقاً', 'warn');
      return;
    }
    state.tempPharmCoords = null;
    document.getElementById('pharmacyModal').classList.remove('hidden');
  });
  document.getElementById('closePharmModalBtn').addEventListener('click', () => document.getElementById('pharmacyModal').classList.add('hidden'));

  const updateCoordsPreview = coords => {
    const prev = document.getElementById('pharmCoordsPreview');
    if (coords) {
      prev.textContent = `✓ تم تثبيت إحداثيات الصيدلية: ${coords.lat}, ${coords.lng}`;
      prev.classList.remove('hidden');
    } else {
      prev.classList.add('hidden');
    }
  };
  document.getElementById('pharmLocationInput').addEventListener('input', e => {
    state.tempPharmCoords = parseLatLng(e.target.value);
    updateCoordsPreview(state.tempPharmCoords);
  });

  document.getElementById('openAboutBtn').addEventListener('click', () => document.getElementById('aboutModal').classList.remove('hidden'));
  document.getElementById('closeAboutBtn').addEventListener('click', () => document.getElementById('aboutModal').classList.add('hidden'));
  document.getElementById('closeAdFullscreenBtn').addEventListener('click', async () => {
    document.getElementById('adFullscreenModal').classList.add('hidden');
    const adId = state.currentAd?.adId;
    if (adId) {
      localStorage.setItem('halabik_dismissed_ad', adId);
      if (state.user) state.user.dismissedAdId = adId;
      if (state.user?.uid) {
        await updateDoc(doc(db, 'users', state.user.uid), { dismissedAdId: adId }).catch(() => {});
      }
    }
  });

  document.getElementById('detectPharmGpsBtn').addEventListener('click', () => {
    if (!navigator.geolocation) {
      showToast('المتصفح لا يدعم تحديد الموقع التلقائي؛ الصق رابط خرائط Google يدوياً', 'warn');
      return;
    }
    showToast('جاري تحديد موقع الصيدلية...');
    navigator.geolocation.getCurrentPosition(
      pos => {
        const lat = parseFloat(pos.coords.latitude.toFixed(6));
        const lng = parseFloat(pos.coords.longitude.toFixed(6));
        state.tempPharmCoords = { lat, lng };
        document.getElementById('pharmLocationInput').value = `https://www.google.com/maps/place/${lat},${lng}/@${lat},${lng},17z`;
        updateCoordsPreview(state.tempPharmCoords);
        showToast('تم حفظ إحداثيات موقع الصيدلية بنجاح');
      },
      () => showToast('تعذر الوصول للموقع؛ يرجى تفعيل GPS أو لصق رابط الخريطة', 'warn'),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });

  document.getElementById('pharmRegForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (state.isSubmitting) return;
    const licFile = document.getElementById('pharmLicenseInput').files[0];
    if (!licFile) { showToast('يرجى إرفاق صورة هوية نقابة الصيادلة', 'error'); return; }

    state.isSubmitting = true;
    const btn = document.getElementById('pharmSubmitBtn');
    btn.disabled = true;
    try {
      showToast('جاري رفع المستمسكات وإرسال الطلب...');
      const licensePhotoUrl = await compressImageFile(licFile, 900, 0.82);
      let photoUrl = '';
      const photoFile = document.getElementById('pharmPhotoInput').files[0];
      if (photoFile) photoUrl = await compressImageFile(photoFile, 450, 0.75);

      await setDoc(doc(db, 'pharmacies', state.user.uid), {
        userId: state.user.uid,
        name: document.getElementById('pharmNameInput').value.trim(),
        phone: normalizePhone(document.getElementById('pharmPhoneInput').value),
        gov: document.getElementById('pharmGovInput').value,
        district: document.getElementById('pharmDistrictInput').value.trim(),
        neighborhood: document.getElementById('pharmNeighborhoodInput').value.trim(),
        street: document.getElementById('pharmStreetInput').value.trim(),
        openTime: document.getElementById('pharmOpenInput').value.trim(),
        closeTime: document.getElementById('pharmCloseInput').value.trim(),
        location: document.getElementById('pharmLocationInput').value.trim(),
        lat: (state.tempPharmCoords || parseLatLng(document.getElementById('pharmLocationInput').value))?.lat ?? null,
        lng: (state.tempPharmCoords || parseLatLng(document.getElementById('pharmLocationInput').value))?.lng ?? null,
        photoUrl, licensePhotoUrl,
        paymentMethod: 'superqi', paymentFee: 25000,
        status: 'pending', isActive: false, isOpenNow: true, createdAt: serverTimestamp()
      });
      document.getElementById('pharmacyModal').classList.add('hidden');
      showToast('تم إرسال طلب الصيدلية ودفع الاشتراك بنجاح؛ بانتظار موافقة الإدارة');
      await refreshAllData();
    } catch (err) {
      showToast('تعذر إرسال طلب الصيدلية: ' + (err.code || err.message), 'error');
    } finally {
      state.isSubmitting = false;
      btn.disabled = false;
    }
  });

  document.getElementById('closeBookModalBtn').addEventListener('click', () => document.getElementById('bookingModal').classList.add('hidden'));
  document.querySelectorAll('.day-btn').forEach(b => b.addEventListener('click', () => {
    if (b.disabled) return;
    state.selectedDay = b.dataset.day;
    document.querySelectorAll('.day-btn').forEach(x => x.classList.toggle('active', x === b));
  }));

  document.getElementById('confirmBookBtn').addEventListener('click', async () => {
    const d = state.selectedDocForBook;
    if (!d || !state.user?.uid || state.isSubmitting) return;
    const fullName = (document.getElementById('bookPatientFullName')?.value || '').trim();
    const nameParts = fullName.split(/\s+/).filter(Boolean);
    if (nameParts.length < 3) {
      showToast('يرجى كتابة الاسم الثلاثي الحقيقي للمريض قبل إرسال الحجز', 'error');
      document.getElementById('bookPatientFullName')?.focus();
      return;
    }
    state.isSubmitting = true;
    const btn = document.getElementById('confirmBookBtn');
    btn.disabled = true;

    try {
      const payMethod = document.querySelector('input[name="payMethod"]:checked').value;
      const offsetDays = state.selectedDay === 'غداً' ? 1 : (state.selectedDay === 'بعد غد' ? 2 : 0);
      const targetDate = getLocalDateStr(offsetDays);
      const bookingRef = doc(collection(db, 'bookings'));
      const lockRef = doc(db, 'booking_locks', `${state.user.uid}_${d.id}`);

      const batch = writeBatch(db);
      batch.set(lockRef, { patientId: state.user.uid, doctorId: d.id, bookingId: bookingRef.id, createdAt: serverTimestamp() });
      batch.set(bookingRef, {
        doctorId: d.id, doctorName: d.name, clinic: d.clinic,
        patientId: state.user.uid, patientName: state.user.name || 'مريض', patientFullName: fullName,
        day: state.selectedDay, targetDate, queueNumber: null, fee: d.fee,
        paymentMethod: payMethod,
        paymentStatus: payMethod === 'superqi' ? 'paid' : 'unpaid',
        status: 'pending', createdAt: serverTimestamp()
      });
      await batch.commit();

      document.getElementById('bookingModal').classList.add('hidden');
      showToast('تم إرسال طلب الحجز! انتظر موافقة السكرتير');
      switchTab('viewBookings');
    } catch (err) {
      showToast('لا يمكن تكرار إرسال الحجز أثناء انتظار الموافقة', 'error');
    } finally {
      state.isSubmitting = false;
      btn.disabled = false;
    }
  });

  document.getElementById('docRegForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (state.isSubmitting) return;
    const photoFile = document.getElementById('docPhotoInput').files[0];
    const licFile = document.getElementById('docLicenseInput').files[0];
    if (!photoFile || !licFile) { showToast('يرجى إرفاق صورة الطبيب وهوية نقابة الأطباء', 'error'); return; }

    state.isSubmitting = true;
    const btn = document.getElementById('docSubmitBtn');
    btn.disabled = true;
    try {
      showToast('جاري تجهيز الصور وإرسال الطلب...');
      const photoUrl = await compressImageFile(photoFile, 400, 0.75);
      const licensePhotoUrl = await compressImageFile(licFile, 900, 0.82);

      const planType = document.querySelector('input[name="docPlan"]:checked')?.value || 'standard';
      const regFee = planType === 'vip' ? 50000 : 25000;
      await setDoc(doc(db, 'doctors', state.user.uid), {
        userId: state.user.uid,
        planType,
        registrationFee: regFee,
        vipStatus: planType === 'vip' ? 'pending' : 'none',
        isVip: false,
        name: document.getElementById('docNameInput').value.trim(),
        phone: normalizePhone(document.getElementById('docPhoneInput').value),
        specialty: document.getElementById('docSpecInput').value,
        clinic: document.getElementById('docClinicInput').value.trim(),
        gov: document.getElementById('docGovInput').value,
        district: document.getElementById('docDistrictInput').value.trim(),
        neighborhood: document.getElementById('docNeighborhoodInput').value.trim(),
        openTime: document.getElementById('docOpenInput').value.trim(),
        closeTime: document.getElementById('docCloseInput').value.trim(),
        fee: parseInt(document.getElementById('docFeeInput').value, 10) || 25000,
        secretaryEmail: document.getElementById('docSecEmailInput').value.trim().toLowerCase(),
        secretaryPhone: normalizePhone(document.getElementById('docSecPhoneInput').value),
        photoUrl, licensePhotoUrl,
        status: 'pending', isActive: false, isOpenNow: true,
        approvedCount: 0, currentQueueNumber: 0, isPaused: false, isDelayed: false, currentSessionId: String(Date.now()), createdAt: serverTimestamp()
      });
      showToast('تم الدفع عبر سوبر كي؛ سيتم مراجعة طلبك من قبل الإدارة');
      await refreshAllData();
    } catch (err) {
      showToast('تعذر إرسال الطلب: ' + (err.code || err.message), 'error');
    } finally {
      state.isSubmitting = false;
      btn.disabled = false;
    }
  });

  document.getElementById('docRetryBtn').addEventListener('click', () => {
    state.myDoctorProfile = null;
    renderDoctorSectionState();
  });

  document.getElementById('openAdminPanelBtn').addEventListener('click', () => { switchTab('viewAdmin'); renderAdminList(); });
  document.getElementById('backFromAdminBtn').addEventListener('click', () => switchTab('viewAccount'));
  document.querySelectorAll('.atab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      state.adminTab = btn.dataset.atab;
      document.querySelectorAll('.atab-btn').forEach(b => b.classList.toggle('active', b === btn));
      renderAdminList();
    });
  });
  document.getElementById('closeZoomBtn').addEventListener('click', () => document.getElementById('imageZoomModal').classList.add('hidden'));

  document.getElementById('logoutBtn').addEventListener('click', async () => {
    if (state.unsubDoctors) { state.unsubDoctors(); state.unsubDoctors = null; }
    if (state.unsubPatientBookings) { state.unsubPatientBookings(); state.unsubPatientBookings = null; }
    if (state.unsubSecBookings) { state.unsubSecBookings(); state.unsubSecBookings = null; }
    clearProfileCache();
    await signOut(auth);
    state.user = null;
    showScreen('authScreen');
    document.getElementById('authStep1').classList.remove('hidden');
    document.getElementById('authStep2').classList.add('hidden');
    document.getElementById('completeRegBtn').classList.add('hidden');
  });

  document.querySelectorAll('input[name="docPlan"]').forEach(r => {
    r.addEventListener('change', () => {
      const btn = document.getElementById('docSubmitBtn');
      if (btn) btn.textContent = r.value === 'vip' ? 'الدفع 50,000 د.ع وإرسال الطلب' : 'الدفع 25,000 د.ع وإرسال الطلب';
    });
  });

  setInterval(() => {
    const homeEl = document.getElementById('viewHome');
    if (state.user && homeEl && !homeEl.classList.contains('hidden')) {
      renderDoctors();
    }
  }, 12000);

  onAuthStateChanged(auth, async user => {
    if (user) {
      await handleSignedInUser(user);
    } else {
      clearProfileCache();
      showScreen('authScreen');
    }
  });
});
