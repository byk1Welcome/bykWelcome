import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  query, where, serverTimestamp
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
  doctors: [],
  myDoctorProfile: null,
  secDoctor: null,
  bookings: [],
  secBookings: [],
  refundRequests: [],
  adminTab: 'pending',
  selectedDocForBook: null,
  selectedDay: 'اليوم',
  selectedBookingForRate: null,
  selectedStars: 5
};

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

// ضغط الصور إلى Base64 حتى ترفع بسرعة وتظهر بوضوح للإدارة بدون الحاجة لخطة مدفوعة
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
  document.getElementById('profileGovSelect').value = 'البصرة';
  document.getElementById('docGovInput').value = 'البصرة';
}

async function handleSignedInUser(fbUser) {
  try {
    const snap = await getDoc(doc(db, 'users', fbUser.uid));
    if (snap.exists()) {
      await enterMainApp({ uid: fbUser.uid, ...snap.data() });
    } else {
      document.getElementById('authStep1').classList.add('hidden');
      document.getElementById('authStep2').classList.remove('hidden');
      document.getElementById('completeRegBtn').classList.remove('hidden');
      if (fbUser.displayName) document.getElementById('profileNameInput').value = fbUser.displayName;
    }
  } catch (err) {
    showToast('خطأ في قراءة الحساب: ' + (err.code || err.message), 'error');
  }
}

async function enterMainApp(profile) {
  state.user = profile;
  state.activeGov = profile.gov || 'البصرة';
  document.getElementById('authScreen').classList.add('hidden');
  document.getElementById('mainApp').classList.remove('hidden');

  // حسابي: للقراءة فقط (الاسم والرقم ثابتان)
  document.getElementById('accUserName').textContent = profile.name || '-';
  document.getElementById('accUserEmail').textContent = profile.email || '-';
  document.getElementById('accUserPhone').textContent = profile.phone || '-';
  document.getElementById('accUserGov').textContent = state.activeGov;

  // إظهار لوحة الإدارة فقط لبريد الإدارة الرسمي
  document.getElementById('adminEntryBox').classList.toggle('hidden', !isAdminUser());

  renderSpecialties();
  await refreshAllData();
}

async function refreshAllData() {
  try {
    // 1. جلب الأطباء
    const docSnap = await getDocs(collection(db, 'doctors'));
    const allDocs = docSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    state.doctors = allDocs;

    // 2. معرفة هل المستخدم نفسه طبيب مسجل؟
    state.myDoctorProfile = allDocs.find(d => d.userId === state.user.uid) || null;
    renderDoctorSectionState();

    // 3. معرفة هل المستخدم سكرتير خاص بطبيب واحد فقط (أو الطبيب نفسه)؟
    const myEmail = (state.user.email || '').toLowerCase();
    const myPhone = (state.user.phone || '').trim();
    state.secDoctor = allDocs.find(d =>
      (d.secretaryEmail && d.secretaryEmail.toLowerCase() === myEmail) ||
      (d.secretaryPhone && myPhone && d.secretaryPhone === myPhone) ||
      (d.userId === state.user.uid && d.status === 'approved')
    ) || null;

    // إخفاء تبويب السكرتير تماماً عن المرضى العاديين
    document.getElementById('navSecretaryTab').classList.toggle('hidden', !state.secDoctor);

    // 4. جلب حجوزات المريض
    const bQuery = query(collection(db, 'bookings'), where('patientId', '==', state.user.uid));
    const bSnap = await getDocs(bQuery);
    state.bookings = bSnap.docs.map(d => ({ id: d.id, ...d.data() }));

    // 5. جلب حجوزات العيادة للسكرتير (لطبيبه فقط)
    if (state.secDoctor) {
      const sbQuery = query(collection(db, 'bookings'), where('doctorId', '==', state.secDoctor.id));
      const sbSnap = await getDocs(sbQuery);
      state.secBookings = sbSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    }

    // 6. جلب طلبات الإرجاع للإدارة
    if (isAdminUser()) {
      const rSnap = await getDocs(collection(db, 'refund_requests'));
      state.refundRequests = rSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    }
  } catch (err) {
    showToast('تعذر تحديث البيانات: ' + (err.code || err.message), 'warn');
  }

  renderDoctors();
  renderBookings();
  renderSecretaryDashboard();
  if (isAdminUser()) renderAdminList();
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
  const approvedList = state.doctors
    .filter(d => d.status === 'approved' && d.isActive === true)
    .filter(d => d.gov === state.activeGov)
    .filter(d => state.activeSpecialty === 'الكل' || d.specialty === state.activeSpecialty)
    .filter(d => !q || d.name.toLowerCase().includes(q) || d.clinic.toLowerCase().includes(q) || d.district.toLowerCase().includes(q))
    .sort((a, b) => (b.ratingAvg || 5) - (a.ratingAvg || 5));

  const el = document.getElementById('doctorsList');
  if (approvedList.length === 0) {
    el.innerHTML = `<div class="card-box" style="text-align:center;">لا يوجد أطباء معتمدون بهذا الاختصاص في ${state.activeGov} حالياً.</div>`;
    return;
  }

  el.innerHTML = approvedList.map(d => {
    const initials = (d.name || 'طب').replace('د.', '').trim().slice(0, 2);
    const avatarHtml = d.photoUrl ? `<img src="${d.photoUrl}" alt="${d.name}" />` : initials;
    const isClosed = d.isOpenNow === false;
    return `
      <article class="doc-card">
        <div class="doc-top">
          <div class="doc-avatar">${avatarHtml}</div>
          <div class="doc-info">
            <div class="doc-name-row">
              <h3>${d.name}</h3>
              <span class="rate-tag">${Number(d.ratingAvg || 5).toFixed(1)} ★</span>
            </div>
            <div class="doc-spec">${d.specialty} • ${d.clinic}</div>
            <span class="status-pill ${isClosed ? 'closed' : 'open'}">
              ${isClosed ? 'أغلقت اليوم • قدّم حجز إلى غداً' : 'مفتوحة الآن'}
            </span>
          </div>
        </div>
        <div class="doc-details">
          <div>🕒 الدوام: ${d.openTime} – ${d.closeTime}</div>
          <div>📍 الموقع: ${d.gov} - ${d.district} - ${d.neighborhood}</div>
        </div>
        <div class="doc-footer">
          <div><span class="hint-text" style="margin:0;">الكشفية</span><div class="fee-val">${Number(d.fee).toLocaleString()} د.ع</div></div>
          <button type="button" data-book-id="${d.id}" class="btn-book ${isClosed ? 'tomorrow' : ''}">
            ${isClosed ? 'قدّم حجز إلى غداً' : 'حجز'}
          </button>
        </div>
      </article>
    `;
  }).join('');

  el.querySelectorAll('.btn-book').forEach(btn => {
    btn.addEventListener('click', () => openBookingModal(btn.dataset.bookId));
  });
}

function openBookingModal(docId) {
  const docObj = state.doctors.find(d => d.id === docId);
  if (!docObj) return;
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
    <strong>${docObj.name} (${docObj.specialty})</strong><br/>
    ${docObj.clinic} • ${docObj.gov} - ${docObj.neighborhood}<br/>
    الكشفية: <strong>${Number(docObj.fee).toLocaleString()} د.ع</strong>
  `;
  document.getElementById('bookingModal').classList.remove('hidden');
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
          ${b.status === 'clinic_closed' ? 'العيادة أغلقت طارئاً' : b.status === 'completed' ? 'تمت المراجعة وقطع الباص' : 'حجز مؤكد'}
        </span>
      </div>
      <div><strong>${b.doctorName}</strong> — ${b.clinic} (${b.day})</div>
      <div class="hint-text" style="margin:0;">
        ${b.paymentStatus === 'paid' ? 'مدفوع عبر سوبر كي ✓' : b.paymentStatus === 'refund_requested' ? 'تم إرسال طلب الإرجاع للدعم الفني' : 'الدفع عند السكرتير بالعيادة'}
      </div>
      ${b.status === 'clinic_closed' && b.paymentStatus === 'paid' ? `
        <button type="button" data-refund-id="${b.id}" class="btn-gold refund-btn">تقديم طلب إرجاع مبلغ الحجز للدعم الفني</button>
      ` : ''}
      ${b.status === 'completed' && !b.rated ? `
        <button type="button" data-rate-id="${b.id}" class="btn-gold rate-btn">تقييم الدكتور لهذه المراجعة ★</button>
      ` : ''}
      ${b.rated ? `<span class="hint-text" style="margin:0; color:#047857;">✓ تم إرسال تقييمك لهذه المراجعة</span>` : ''}
    </div>
  `).join('');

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
        showToast('تم إرسال طلب إرجاع المبلغ للدعم الفني');
        await refreshAllData();
      } catch (err) {
        showToast('خطأ: ' + (err.code || err.message), 'error');
      }
    });
  });

  el.querySelectorAll('.rate-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const b = state.bookings.find(x => x.id === btn.dataset.rateId);
      if (!b || b.status !== 'completed' || b.rated) return;
      state.selectedBookingForRate = b;
      document.getElementById('rateDocName').textContent = `${b.doctorName} (${b.day})`;
      document.getElementById('ratingModal').classList.remove('hidden');
    });
  });
}

// حالة قسم الطبيب (استمارة / قيد المراجعة / مرفوض / ملف معتمد)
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
    document.getElementById('docRejectReasonText').textContent = `السبب: ${d.rejectionReason || 'يرجى التأكد من وضوح هوية نقابة الأطباء'}`;
    rejCard.classList.remove('hidden');
  } else {
    navLabel.textContent = 'ملفي الطبي';
    appCard.classList.remove('hidden');
    appCard.innerHTML = `
      <div class="doc-top" style="margin-bottom:12px;">
        <div class="doc-avatar">${d.photoUrl ? `<img src="${d.photoUrl}" />` : 'د'}</div>
        <div class="doc-info">
          <h2 class="section-title" style="margin:0;">${d.name}</h2>
          <div class="doc-spec">${d.specialty} • ${d.clinic}</div>
          <span class="status-pill open">معتمد ومنشور في ${d.gov} ✓</span>
        </div>
      </div>
      <div class="meta-line">رقم التواصل: <strong>${d.phone}</strong></div>
      <div class="meta-line">الموقع: <strong>${d.gov} - ${d.district} - ${d.neighborhood}</strong></div>
      <div class="meta-line">الدوام: <strong>${d.openTime} – ${d.closeTime}</strong></div>
      <div class="meta-line">الكشفية: <strong>${Number(d.fee).toLocaleString()} د.ع</strong></div>
      <div class="meta-line">بريد السكرتير: <strong>${d.secretaryEmail || 'غير محدد'}</strong></div>
    `;
  }
}

// لوحة السكرتير المقفولة على دكتور واحد فقط
function renderSecretaryDashboard() {
  const d = state.secDoctor;
  if (!d) return;
  const isClosed = d.isOpenNow === false;
  document.getElementById('secClinicHeader').innerHTML = `
    <h2 class="section-title">${d.name} — ${d.clinic}</h2>
    <p class="hint-text" style="margin-bottom:10px;">إدارة عيادتك الخاصة فقط (${d.gov})</p>
    <div class="grid-3" style="margin-bottom:8px;">
      <input id="secEditOpen" type="text" value="${d.openTime}" placeholder="الفتح" />
      <input id="secEditClose" type="text" value="${d.closeTime}" placeholder="الإغلاق" />
      <input id="secEditFee" type="number" value="${d.fee}" placeholder="الكشفية" />
    </div>
    <button id="secSaveClinicBtn" type="button" class="btn-primary" style="padding:10px; font-size:12px;">حفظ تعديلات الوقت والكشفية</button>
    <div class="status-toggle-box">
      <div>
        <strong>حالة العيادة اليوم</strong>
        <p class="hint-text" style="margin:0;">${isClosed ? 'مغلقة (يظهر للمريض: قدّم حجز إلى غداً)' : 'مفتوحة وتستقبل الحجوزات'}</p>
      </div>
      <button id="secToggleCloseBtn" type="button" class="btn-danger-soft">
        ${isClosed ? 'إعادة فتح العيادة' : 'إغلاق العيادة (خروج الطبيب)'}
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
      showToast('تم تحديث أوقات العيادة والكشفية بنجاح');
      await refreshAllData();
    } catch (err) { showToast('غير مصرح: ' + (err.code || err.message), 'error'); }
  });

  document.getElementById('secToggleCloseBtn').addEventListener('click', async () => {
    try {
      await updateDoc(doc(db, 'doctors', d.id), { isOpenNow: isClosed });
      showToast(isClosed ? 'تم إعادة فتح العيادة' : 'تم إغلاق العيادة؛ سيظهر للمرضى: قدّم حجز إلى غداً', isClosed ? 'info' : 'warn');
      await refreshAllData();
    } catch (err) { showToast('غير مصرح: ' + (err.code || err.message), 'error'); }
  });

  const qEl = document.getElementById('secQueueList');
  if (state.secBookings.length === 0) {
    qEl.innerHTML = `<div class="card-box" style="text-align:center;">لا يوجد مراجعون محجوزون لعيادتك اليوم.</div>`;
    return;
  }

  qEl.innerHTML = state.secBookings.map(b => `
    <div class="doc-card">
      <div class="doc-footer">
        <div>
          <strong>دور #${b.queueNumber} • ${b.day}</strong>
          <div class="hint-text" style="margin:0;">${b.paymentStatus === 'paid' ? 'مدفوع بسوبر كي' : 'يدفع نقداً بالعيادة'}</div>
        </div>
        <button type="button" data-cut-id="${b.id}" ${b.status === 'completed' ? 'disabled' : ''} class="btn-book sec-cut-btn">
          ${b.status === 'completed' ? 'تمت الموافقة ✓' : 'موافقة وقطع الباص'}
        </button>
      </div>
    </div>
  `).join('');

  qEl.querySelectorAll('.sec-cut-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        await updateDoc(doc(db, 'bookings', btn.dataset.cutId), { status: 'completed', paymentStatus: 'paid' });
        showToast('تمت الموافقة وقطع الباص للمريض');
        await refreshAllData();
      } catch (err) { showToast('خطأ: ' + (err.code || err.message), 'error'); }
    });
  });
}

// لوحة الإدارة الحصرية لـ bykwelcome@gmail.com
function renderAdminList() {
  if (!isAdminUser()) return;
  const el = document.getElementById('adminContentList');
  if (state.adminTab === 'pending') {
    const list = state.doctors.filter(d => d.status === 'pending');
    if (list.length === 0) {
      el.innerHTML = `<div class="card-box" style="text-align:center;">لا توجد طلبات أطباء بانتظار المراجعة.</div>`;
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
  } else if (state.adminTab === 'approved') {
    const list = state.doctors.filter(d => d.status === 'approved');
    if (list.length === 0) {
      el.innerHTML = `<div class="card-box" style="text-align:center;">لا يوجد أطباء معتمدون بعد.</div>`;
      return;
    }
    el.innerHTML = list.map(d => `
      <div class="doc-card">
        <div class="doc-footer">
          <div>
            <strong>${d.name}</strong>
            <div class="hint-text" style="margin:0;">${d.gov} • ${d.specialty}</div>
          </div>
          <button type="button" data-del-id="${d.id}" class="btn-danger-soft del-doc-btn">إزالة من المحافظة</button>
        </div>
      </div>
    `).join('');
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
      await updateDoc(doc(db, 'doctors', btn.dataset.approveId), { status: 'approved', isActive: true });
      showToast('تمت الموافقة ونشر الطبيب في محافظته');
      await refreshAllData();
    });
  });
  el.querySelectorAll('.reject-doc-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      await updateDoc(doc(db, 'doctors', btn.dataset.rejectId), {
        status: 'rejected', isActive: false, rejectionReason: 'صورة هوية النقابة غير واضحة أو غير مطابقة'
      });
      showToast('تم رفض الطلب وإبلاغ الطبيب بالسبب', 'warn');
      await refreshAllData();
    });
  });
  el.querySelectorAll('.del-doc-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      await deleteDoc(doc(db, 'doctors', btn.dataset.delId));
      showToast('تمت إزالة الدكتور من المحافظة وحذف بياناته');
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
  ['viewHome', 'viewBookings', 'viewDoctorReg', 'viewSecretary', 'viewAccount', 'viewAdmin'].forEach(id => {
    document.getElementById(id).classList.toggle('hidden', id !== tabId);
  });
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tabId));
}

document.addEventListener('DOMContentLoaded', async () => {
  populateSelects();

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
        showToast('تعذر الدخول: ' + (code || err.message), 'warn');
      }
    }
  });

  document.getElementById('emailLoginBtn').addEventListener('click', async () => {
    const email = document.getElementById('emailLoginInput').value.trim();
    const pass = document.getElementById('passLoginInput').value;
    if (!email || pass.length < 6) { showToast('أدخل بريداً صحيحاً وكلمة سر من 6 أحرف على الأقل', 'error'); return; }
    try {
      const res = await signInWithEmailAndPassword(auth, email, pass);
      await handleSignedInUser(res.user);
    } catch (err) {
      if (err.code === 'auth/user-not-found' || err.code === 'auth/invalid-credential') {
        try {
          const created = await createUserWithEmailAndPassword(auth, email, pass);
          await handleSignedInUser(created.user);
        } catch (cErr) { showToast('تحقق من كلمة السر أو البريد: ' + cErr.code, 'error'); }
      } else {
        showToast('خطأ: ' + err.code, 'error');
      }
    }
  });

  document.getElementById('completeRegBtn').addEventListener('click', async () => {
    const u = auth.currentUser;
    if (!u) return;
    const name = document.getElementById('profileNameInput').value.trim();
    const phone = document.getElementById('profilePhoneInput').value.trim();
    const gov = document.getElementById('profileGovSelect').value;
    if (name.length < 3 || phone.length < 9) { showToast('اكتب الاسم الكامل ورقم الهاتف بشكل صحيح', 'error'); return; }
    const profile = { name, email: u.email || '', phone, gov, role: 'patient', createdAt: serverTimestamp() };
    await setDoc(doc(db, 'users', u.uid), profile);
    await enterMainApp({ uid: u.uid, ...profile });
    showToast('تم التسجيل وحفظ ملفك الشخصي بنجاح!');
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
    if (b.disabled) return;
    state.selectedDay = b.dataset.day;
    document.querySelectorAll('.day-btn').forEach(x => x.classList.toggle('active', x === b));
  }));

  document.getElementById('confirmBookBtn').addEventListener('click', async () => {
    const d = state.selectedDocForBook;
    if (!d || !state.user?.uid) return;
    const payMethod = document.querySelector('input[name="payMethod"]:checked').value;
    const queueNumber = Math.floor(10 + Math.random() * 80);
    await addDoc(collection(db, 'bookings'), {
      doctorId: d.id, doctorName: d.name, clinic: d.clinic,
      day: state.selectedDay, queueNumber, fee: d.fee,
      paymentMethod: payMethod, paymentStatus: payMethod === 'superqi' ? 'paid' : 'unpaid',
      status: 'confirmed', rated: false, patientId: state.user.uid, createdAt: serverTimestamp()
    });
    document.getElementById('bookingModal').classList.add('hidden');
    showToast(`تم الحجز! رقم الباص: ${queueNumber}`);
    await refreshAllData();
    switchTab('viewBookings');
  });

  // إرسال طلب الطبيب
  document.getElementById('docRegForm').addEventListener('submit', async e => {
    e.preventDefault();
    const photoFile = document.getElementById('docPhotoInput').files[0];
    const licFile = document.getElementById('docLicenseInput').files[0];
    if (!photoFile || !licFile) { showToast('يرجى إرفاق صورة الدكتور وهوية نقابة الأطباء', 'error'); return; }
    showToast('جاري تجهيز الصور وإرسال الطلب...');
    const photoUrl = await compressImageFile(photoFile, 400, 0.75);
    const licensePhotoUrl = await compressImageFile(licFile, 900, 0.82);

    await setDoc(doc(db, 'doctors', state.user.uid), {
      userId: state.user.uid,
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
      secretaryEmail: document.getElementById('docSecEmailInput').value.trim().toLowerCase(),
      secretaryPhone: document.getElementById('docSecPhoneInput').value.trim(),
      photoUrl, licensePhotoUrl,
      status: 'pending', isActive: false, isOpenNow: true,
      ratingAvg: 5.0, ratingCount: 0, createdAt: serverTimestamp()
    });
    showToast('تم الدفع! سيتم مراجعة طلبك من قبل الإدارة');
    await refreshAllData();
  });

  document.getElementById('docRetryBtn').addEventListener('click', () => {
    state.myDoctorProfile = null;
    renderDoctorSectionState();
  });

  // التقييم الموثق لمرة واحدة
  document.querySelectorAll('.star-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      state.selectedStars = parseInt(btn.dataset.star, 10);
      document.querySelectorAll('.star-btn').forEach(s => {
        s.classList.toggle('active', parseInt(s.dataset.star, 10) <= state.selectedStars);
      });
    });
  });
  document.getElementById('closeRateModalBtn').addEventListener('click', () => document.getElementById('ratingModal').classList.add('hidden'));
  document.getElementById('submitRateBtn').addEventListener('click', async () => {
    const b = state.selectedBookingForRate;
    if (!b) return;
    try {
      await setDoc(doc(db, 'reviews', b.id), {
        bookingId: b.id, doctorId: b.doctorId, patientId: state.user.uid,
        stars: state.selectedStars, createdAt: serverTimestamp()
      });
      await updateDoc(doc(db, 'bookings', b.id), { rated: true });
      const d = state.doctors.find(x => x.id === b.doctorId);
      if (d) {
        const cnt = (d.ratingCount || 0) + 1;
        const avg = (((d.ratingAvg || 5) * (d.ratingCount || 0)) + state.selectedStars) / cnt;
        await updateDoc(doc(db, 'doctors', d.id), { ratingAvg: parseFloat(avg.toFixed(1)), ratingCount: cnt });
      }
      document.getElementById('ratingModal').classList.add('hidden');
      showToast('شكراً لتقييمك! تم حفظه لمرة واحدة لهذه المراجعة');
      await refreshAllData();
    } catch (err) { showToast('لا يمكن تكرار التقييم: ' + (err.code || err.message), 'error'); }
  });

  // الإدارة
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
    await signOut(auth);
    state.user = null;
    document.getElementById('mainApp').classList.add('hidden');
    document.getElementById('authScreen').classList.remove('hidden');
    document.getElementById('authStep1').classList.remove('hidden');
    document.getElementById('authStep2').classList.add('hidden');
    document.getElementById('completeRegBtn').classList.add('hidden');
  });

  onAuthStateChanged(auth, async user => {
    if (user && !state.user) await handleSignedInUser(user);
  });
});
