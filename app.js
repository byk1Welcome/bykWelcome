import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

// إعدادات مشروعك في Firebase (welcome-ebb3a)
const firebaseConfig = {
  apiKey: "AIzaSyDgxnhQUC94lIfG6UU4jZhqDraO5VRfFUg",
  authDomain: "welcome-ebb3a.firebaseapp.com",
  projectId: "welcome-ebb3a",
  storageBucket: "welcome-ebb3a.firebasestorage.app",
  messagingSenderId: "738216583434",
  appId: "1:738216583434:web:b91a93a00623159f7d5af3"
};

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

const SAMPLE_DOCTORS = [
  {
    id: 'd1', name: 'د. أحمد علي الركابي', specialty: 'قلبية', clinic: 'عيادة القلب التخصصية',
    gov: 'البصرة', district: 'قضاء البصرة', neighborhood: 'العشار - قرب ساحة الطيران',
    openTime: '4:00 م', closeTime: '9:00 م', fee: 25000, phone: '07701112233',
    ratingAvg: 4.9, ratingCount: 42, isOpenNow: true, isActive: true
  },
  {
    id: 'd2', name: 'د. نور الهدى جاسم', specialty: 'أطفال', clinic: 'عيادة الطفولة السعيدة',
    gov: 'البصرة', district: 'قضاء الزبير', neighborhood: 'حي الزهور',
    openTime: '3:30 م', closeTime: '8:30 م', fee: 20000, phone: '07712223344',
    ratingAvg: 4.8, ratingCount: 31, isOpenNow: true, isActive: true
  },
  {
    id: 'd3', name: 'د. زينب كريم العبيدي', specialty: 'جلدية', clinic: 'عيادة النضارة للجلدية',
    gov: 'بغداد', district: 'الكرادة', neighborhood: 'شارع الأطباء',
    openTime: '3:00 م', closeTime: '8:00 م', fee: 30000, phone: '07704445566',
    ratingAvg: 4.9, ratingCount: 54, isOpenNow: true, isActive: true
  }
];

const state = {
  isDemo: false,
  user: null,
  activeGov: 'البصرة',
  activeSpecialty: 'الكل',
  searchQuery: '',
  doctors: [...SAMPLE_DOCTORS],
  bookings: [],
  selectedDocForBook: null,
  selectedDay: 'اليوم',
  secSelectedDocId: 'd1'
};

function showToast(msg, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  document.getElementById('toastContainer').appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

function populateSelects() {
  const opts = GOVERNORATES.map(g => `<option value="${g}">${g}</option>`).join('');
  document.getElementById('profileGovSelect').innerHTML = opts;
  document.getElementById('docGovInput').innerHTML = opts;
  document.getElementById('profileGovSelect').value = 'البصرة';
  document.getElementById('docGovInput').value = 'البصرة';
}

async function handleSignedInFirebaseUser(fbUser) {
  try {
    const userDoc = await getDoc(doc(db, 'users', fbUser.uid));
    if (userDoc.exists()) {
      enterMainApp({ uid: fbUser.uid, ...userDoc.data() });
    } else {
      document.getElementById('authStep1').classList.add('hidden');
      document.getElementById('authStep2').classList.remove('hidden');
      document.getElementById('completeRegBtn').classList.remove('hidden');
    }
  } catch (err) {
    showToast('خطأ في قراءة بيانات الحساب: ' + (err.code || err.message), 'error');
  }
}

async function loadDoctorsFromFirebase() {
  try {
    const snap = await getDocs(collection(db, 'doctors'));
    if (!snap.empty) {
      state.doctors = snap.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .filter(d => d.isActive !== false);
    }
  } catch (err) {
    console.warn('Firestore read fallback:', err.message);
  }
  renderDoctors();
  renderSecretarySelect();
  renderSecretaryQueue();
}

function enterMainApp(userProfile) {
  state.user = userProfile;
  state.activeGov = userProfile.gov || 'البصرة';
  document.getElementById('authScreen').classList.add('hidden');
  document.getElementById('mainApp').classList.remove('hidden');
  document.getElementById('accUserName').textContent = userProfile.name || 'مستخدم هلا بيك';
  document.getElementById('accUserEmail').textContent = userProfile.email || '';
  document.getElementById('accUserPhone').textContent = userProfile.phone || '-';
  document.getElementById('accUserGov').textContent = state.activeGov;
  renderSpecialties();
  loadDoctorsFromFirebase();
}

function renderSpecialties() {
  const box = document.getElementById('specialtyChips');
  box.innerHTML = SPECIALTIES.map(s =>
    `<button type="button" data-spec="${s}" class="spec-chip ${s === state.activeSpecialty ? 'active' : ''}">${s}</button>`
  ).join('');
  box.querySelectorAll('.spec-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      state.activeSpecialty = btn.dataset.spec;
      renderSpecialties();
      renderDoctors();
    });
  });
}

function renderDoctors() {
  document.getElementById('activeGovTitle').textContent = state.activeGov;
  document.getElementById('govLabelCount').textContent = state.activeGov;

  const q = state.searchQuery.trim().toLowerCase();
  const list = state.doctors
    .filter(d => d.gov === state.activeGov)
    .filter(d => state.activeSpecialty === 'الكل' || d.specialty === state.activeSpecialty)
    .filter(d => !q || d.name.toLowerCase().includes(q) || d.clinic.toLowerCase().includes(q) || d.district.toLowerCase().includes(q))
    .sort((a, b) => (b.ratingAvg || 5) - (a.ratingAvg || 5));

  const el = document.getElementById('doctorsList');
  if (list.length === 0) {
    el.innerHTML = `<div class="card-box" style="text-align:center;">لا يوجد أطباء بهذا الاختصاص في ${state.activeGov} حالياً.</div>`;
    return;
  }

  el.innerHTML = list.map(d => {
    const initials = (d.name || 'طب').replace('د.', '').trim().slice(0, 2);
    return `
      <article class="doc-card">
        <div class="doc-top">
          <div class="doc-avatar">${initials}</div>
          <div class="doc-info">
            <div class="doc-name-row">
              <h3>${d.name}</h3>
              <span class="rate-tag">${Number(d.ratingAvg || 5).toFixed(1)} ★</span>
            </div>
            <div class="doc-spec">${d.specialty} • ${d.clinic}</div>
            <span class="status-pill ${d.isOpenNow ? 'open' : 'closed'}">
              ${d.isOpenNow ? 'مفتوحة الآن' : (d.closureNote || 'مغلقة مؤقتاً')}
            </span>
          </div>
        </div>
        <div class="doc-details">
          <div>🕒 الدوام: ${d.openTime} – ${d.closeTime}</div>
          <div>📍 الموقع: ${d.gov} - ${d.district} - ${d.neighborhood}</div>
        </div>
        <div class="doc-footer">
          <div><span class="hint-text" style="margin:0;">الكشفية</span><div class="fee-val">${Number(d.fee).toLocaleString()} د.ع</div></div>
          <button type="button" data-book-id="${d.id}" ${d.isOpenNow ? '' : 'disabled'} class="btn-book">
            ${d.isOpenNow ? 'حجز' : 'متوقف مؤقتاً'}
          </button>
        </div>
      </article>
    `;
  }).join('');

  el.querySelectorAll('.btn-book').forEach(btn => {
    btn.addEventListener('click', () => {
      const docObj = state.doctors.find(d => d.id === btn.dataset.bookId);
      if (!docObj) return;
      state.selectedDocForBook = docObj;
      document.getElementById('bookDocSummary').innerHTML = `
        <strong>${docObj.name} (${docObj.specialty})</strong><br/>
        ${docObj.clinic} • ${docObj.gov} - ${docObj.neighborhood}<br/>
        الكشفية: <strong>${Number(docObj.fee).toLocaleString()} د.ع</strong>
      `;
      document.getElementById('bookingModal').classList.remove('hidden');
    });
  });
}

function renderBookings() {
  document.getElementById('bookingsCountBadge').textContent = `${state.bookings.length} حجوزات`;
  const el = document.getElementById('bookingsList');
  if (state.bookings.length === 0) {
    el.innerHTML = `<div class="card-box" style="text-align:center;">لا توجد حجوزات بعد.</div>`;
    return;
  }
  el.innerHTML = state.bookings.map(b => `
    <div class="doc-card">
      <div class="doc-name-row">
        <strong>باص رقم #${b.queueNumber}</strong>
        <span class="status-pill ${b.status === 'clinic_closed' ? 'closed' : 'open'}">
          ${b.status === 'clinic_closed' ? 'العيادة أغلقت طارئاً' : b.status === 'completed' ? 'تم قطع الباص' : 'حجز مؤكد'}
        </span>
      </div>
      <div><strong>${b.doctorName}</strong> — ${b.clinic} (${b.day})</div>
      <div class="hint-text" style="margin:0;">
        ${b.paymentStatus === 'paid' ? 'مدفوع عبر سوبر كي ✓' : b.paymentStatus === 'refund_requested' ? 'تم إرسال طلب الإرجاع للدعم الفني' : 'الدفع عند السكرتير بالعيادة'}
      </div>
      ${b.status === 'clinic_closed' && b.paymentStatus === 'paid' ? `
        <button type="button" data-refund-id="${b.id}" class="btn-gold refund-btn">تقديم طلب إرجاع مبلغ الحجز للدعم الفني</button>
      ` : ''}
    </div>
  `).join('');

  el.querySelectorAll('.refund-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const b = state.bookings.find(x => x.id === btn.dataset.refundId);
      if (!b) return;
      b.paymentStatus = 'refund_requested';
      if (!state.isDemo && state.user?.uid) {
        try {
          await addDoc(collection(db, 'refund_requests'), {
            bookingId: b.id, patientId: state.user.uid, amount: b.fee, status: 'pending', createdAt: serverTimestamp()
          });
        } catch (e) { console.warn(e); }
      }
      renderBookings();
      showToast('تم إرسال طلب إرجاع المبلغ للدعم الفني');
    });
  });
}

function renderSecretarySelect() {
  const sel = document.getElementById('secClinicSelect');
  sel.innerHTML = state.doctors.map(d => `<option value="${d.id}">${d.name}</option>`).join('');
  if (state.doctors.length > 0) sel.value = state.secSelectedDocId || state.doctors[0].id;
}

function renderSecretaryQueue() {
  const docObj = state.doctors.find(d => d.id === state.secSelectedDocId) || state.doctors[0];
  if (!docObj) return;
  const btn = document.getElementById('toggleClinicOpenBtn');
  const sub = document.getElementById('secStatusSub');
  sub.textContent = docObj.isOpenNow ? 'مفتوحة وتستقبل الحجوزات' : 'مغلقة مؤقتاً عن المرضى';
  btn.textContent = docObj.isOpenNow ? 'إغلاق العيادة مؤقتاً' : 'إعادة فتح العيادة';

  const list = state.bookings.filter(b => b.doctorId === docObj.id);
  const el = document.getElementById('secQueueList');
  if (list.length === 0) {
    el.innerHTML = `<div class="card-box" style="text-align:center;">لا يوجد مراجعون لهذه العيادة اليوم.</div>`;
    return;
  }
  el.innerHTML = list.map(b => `
    <div class="doc-card">
      <div class="doc-footer">
        <div>
          <strong>دور #${b.queueNumber} • ${b.day}</strong>
          <div class="hint-text" style="margin:0;">${b.paymentStatus === 'paid' ? 'مدفوع بسوبر كي' : 'يدفع نقداً بالعيادة'}</div>
        </div>
        <button type="button" data-sec-id="${b.id}" ${b.status === 'completed' ? 'disabled' : ''} class="btn-book sec-cut-btn">
          ${b.status === 'completed' ? 'تم القطع ✓' : 'قطع الباص'}
        </button>
      </div>
    </div>
  `).join('');

  el.querySelectorAll('.sec-cut-btn').forEach(cBtn => {
    cBtn.addEventListener('click', () => {
      const b = state.bookings.find(x => x.id === cBtn.dataset.secId);
      if (!b) return;
      b.status = 'completed';
      b.paymentStatus = 'paid';
      renderSecretaryQueue();
      renderBookings();
      showToast(`تم قطع الباص للدور #${b.queueNumber}`);
    });
  });
}

function switchTab(tabId) {
  ['viewHome', 'viewBookings', 'viewDoctorReg', 'viewSecretary', 'viewAccount'].forEach(id => {
    document.getElementById(id).classList.toggle('hidden', id !== tabId);
  });
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tabId));
}

document.addEventListener('DOMContentLoaded', async () => {
  populateSelects();

  // التقاط نتيجة تسجيل الدخول عند العودة من صفحة Google Redirect
  try {
    const redir = await getRedirectResult(auth);
    if (redir?.user) {
      await handleSignedInFirebaseUser(redir.user);
    }
  } catch (err) {
    showToast('تنبيه الدخول: ' + (err.code || err.message), 'warn');
  }

  // Google Sign-In مع دعم Popup و Redirect التلقائي للموبايل
  document.getElementById('googleLoginBtn').addEventListener('click', async () => {
    try {
      const res = await signInWithPopup(auth, googleProvider);
      await handleSignedInFirebaseUser(res.user);
    } catch (err) {
      const code = err?.code || '';
      if (code === 'auth/popup-blocked' || code === 'auth/cancelled-popup-request' || code === 'auth/operation-not-supported-in-this-environment') {
        try {
          await signInWithRedirect(auth, googleProvider);
        } catch (rErr) {
          showToast('خطأ في التوجيه: ' + (rErr.code || rErr.message), 'error');
        }
      } else if (code === 'auth/unauthorized-domain') {
        showToast('أضف النطاق الحالي في Authorized domains داخل Firebase', 'error');
      } else {
        showToast('تعذر الدخول (' + (code || 'تأكد من فتح الرابط من GitHub Pages') + ')', 'warn');
      }
    }
  });

  document.getElementById('completeRegBtn').addEventListener('click', async () => {
    const u = auth.currentUser;
    const phone = document.getElementById('profilePhoneInput').value.trim();
    const gov = document.getElementById('profileGovSelect').value;
    if (phone.length < 9) { showToast('أدخل رقم هاتف صحيح', 'error'); return; }
    const profile = { name: u?.displayName || 'مستخدم', email: u?.email || '', phone, gov, role: 'patient' };
    if (u) {
      try { await setDoc(doc(db, 'users', u.uid), profile); } catch (e) { console.warn(e); }
    }
    enterMainApp({ uid: u?.uid, ...profile });
    showToast('تم التسجيل وحفظ محافظتك بنجاح!');
  });

  document.getElementById('demoEnterBtn').addEventListener('click', () => {
    state.isDemo = true;
    enterMainApp({ name: 'حساب تجريبي', email: 'demo@halabik.iq', phone: '0770 123 4567', gov: 'البصرة' });
  });

  document.querySelectorAll('.nav-btn').forEach(btn => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  document.getElementById('searchDoctorInput').addEventListener('input', e => { state.searchQuery = e.target.value; renderDoctors(); });

  const govModal = document.getElementById('govModal');
  document.getElementById('openGovModalBtn').addEventListener('click', () => {
    document.getElementById('govGrid').innerHTML = GOVERNORATES.map(g =>
      `<button type="button" data-gov="${g}" class="gov-pick-btn ${g === state.activeGov ? 'active' : ''}">${g}</button>`
    ).join('');
    document.querySelectorAll('.gov-pick-btn').forEach(b => b.addEventListener('click', () => {
      state.activeGov = b.dataset.gov;
      govModal.classList.add('hidden');
      renderDoctors();
    }));
    govModal.classList.remove('hidden');
  });
  document.getElementById('closeGovModalBtn').addEventListener('click', () => govModal.classList.add('hidden'));

  document.getElementById('closeBookModalBtn').addEventListener('click', () => document.getElementById('bookingModal').classList.add('hidden'));
  document.querySelectorAll('.day-btn').forEach(b => b.addEventListener('click', () => {
    state.selectedDay = b.dataset.day;
    document.querySelectorAll('.day-btn').forEach(x => x.classList.toggle('active', x === b));
  }));

  document.getElementById('confirmBookBtn').addEventListener('click', async () => {
    const docObj = state.selectedDocForBook;
    if (!docObj) return;
    const payMethod = document.querySelector('input[name="payMethod"]:checked').value;
    const queueNumber = state.bookings.filter(b => b.doctorId === docObj.id).length + 12;
    const bookingData = {
      doctorId: docObj.id, doctorName: docObj.name, clinic: docObj.clinic,
      day: state.selectedDay, queueNumber, fee: docObj.fee,
      paymentMethod: payMethod, paymentStatus: payMethod === 'superqi' ? 'paid' : 'unpaid',
      status: 'confirmed', patientId: state.user?.uid || 'demo'
    };
    let savedId = 'b_' + Date.now();
    if (!state.isDemo && state.user?.uid) {
      try {
        const ref = await addDoc(collection(db, 'bookings'), { ...bookingData, createdAt: serverTimestamp() });
        savedId = ref.id;
      } catch (e) { console.warn(e); }
    }
    state.bookings.unshift({ id: savedId, ...bookingData });
    document.getElementById('bookingModal').classList.add('hidden');
    showToast(`تم الحجز! رقم الباص: ${queueNumber}`);
    renderBookings();
    renderSecretaryQueue();
    switchTab('viewBookings');
  });

  document.getElementById('docRegForm').addEventListener('submit', async e => {
    e.preventDefault();
    const newDoc = {
      name: document.getElementById('docNameInput').value.trim(),
      phone: document.getElementById('docPhoneInput').value.trim(),
      specialty: document.getElementById('docSpecInput').value,
      clinic: document.getElementById('docClinicInput').value.trim(),
      gov: document.getElementById('docGovInput').value,
      district: document.getElementById('docDistrictInput').value.trim(),
      neighborhood: document.getElementById('docNeighborhoodInput').value.trim(),
      openTime: document.getElementById('docOpenInput').value.trim(),
      closeTime: document.getElementById('docCloseInput').value.trim(),
      fee: parseInt(document.getElementById('docFeeInput').value, 10) || 25000,
      secretaryPhone: document.getElementById('docSecPhoneInput').value.trim(),
      ratingAvg: 5.0, ratingCount: 1, isOpenNow: true, isActive: true
    };
    let docId = 'd_' + Date.now();
    if (!state.isDemo && state.user?.uid) {
      try {
        const ref = await addDoc(collection(db, 'doctors'), { ...newDoc, userId: state.user.uid, createdAt: serverTimestamp() });
        docId = ref.id;
      } catch (err) { console.warn(err); }
    }
    state.doctors.unshift({ id: docId, ...newDoc });
    state.activeGov = newDoc.gov;
    showToast(`تم الدفع عبر سوبر كي! تم إضافتك في محافظة ${newDoc.gov}`);
    e.target.reset();
    renderDoctors();
    renderSecretarySelect();
    switchTab('viewHome');
  });

  document.getElementById('secClinicSelect').addEventListener('change', e => {
    state.secSelectedDocId = e.target.value;
    renderSecretaryQueue();
  });
  document.getElementById('toggleClinicOpenBtn').addEventListener('click', async () => {
    const docObj = state.doctors.find(d => d.id === state.secSelectedDocId);
    if (!docObj) return;
    docObj.isOpenNow = !docObj.isOpenNow;
    docObj.closureNote = docObj.isOpenNow ? '' : 'مغلقة مؤقتاً بقرار السكرتير';
    if (!docObj.isOpenNow) {
      state.bookings.forEach(b => { if (b.doctorId === docObj.id && b.status === 'confirmed') b.status = 'clinic_closed'; });
    }
    if (!state.isDemo && docObj.id && !docObj.id.startsWith('d')) {
      try { await updateDoc(doc(db, 'doctors', docObj.id), { isOpenNow: docObj.isOpenNow, closureNote: docObj.closureNote }); } catch (e) {}
    }
    renderDoctors();
    renderBookings();
    renderSecretaryQueue();
    showToast(docObj.isOpenNow ? 'تم إعادة فتح العيادة' : 'تم إغلاق العيادة مؤقتاً', docObj.isOpenNow ? 'info' : 'warn');
  });

  document.getElementById('logoutBtn').addEventListener('click', async () => {
    try { await signOut(auth); } catch (e) {}
    state.user = null;
    document.getElementById('mainApp').classList.add('hidden');
    document.getElementById('authScreen').classList.remove('hidden');
  });

  onAuthStateChanged(auth, async user => {
    if (user && !state.user) {
      await handleSignedInFirebaseUser(user);
    }
  });
});
