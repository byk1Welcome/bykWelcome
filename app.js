import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import { initTaxiModule, openTaxiView, openCaptainView, openFieldCaptainView, renderAdminTaxiPanel, renderDelegateTaxiSection } from './taxi_module.js';
import { initHalaCodeModule, refreshHalaCodeListeners, renderWalletHalaSection, renderSecretaryHalaCard, renderAdminHalaCodePanel, startPatientCallByDoctor } from './hala_code.js';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app-check.js";
import {
  getAuth, GoogleAuthProvider, EmailAuthProvider, linkWithCredential,
  signInWithPopup, signInWithRedirect, getRedirectResult,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  query, where, serverTimestamp, writeBatch, onSnapshot, increment
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import {
  getStorage, ref as storageRef, uploadBytesResumable, getDownloadURL, deleteObject
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-storage.js";
import { normalizeArabic, buildDefaultSpecialtiesList } from './specialties_data.js';
import {
  escapeHtml, ensureIdentityKeys, rotateIdentityKeys,
  encryptMedicalPayload, decryptMedicalPayload,
  createEncryptedKeyBackup, restoreEncryptedKeyBackup,
  generateSecureToken
} from './crypto_e2ee.js';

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
initializeAppCheck(app, {
  provider: new ReCaptchaEnterpriseProvider("6LfUKkYuAAAAANdYoIvLViOywiSrnQRxeNgNDjdz"),
  isTokenAutoRefreshEnabled: true
});
const auth = getAuth(app);
const db = getFirestore(app);
const storage = getStorage(app);
const googleProvider = new GoogleAuthProvider();

const GOVERNORATES = [
  'البصرة'
];
const BASRA_GROUPS = [
  { title: 'عام', items: ['الكل'] },
  { title: 'الأقضية ومراكزها', items: [
    'قضاء البصرة', 'قضاء أبي الخصيب', 'قضاء الزبير', 'قضاء القرنة', 'قضاء الفاو',
    'قضاء شط العرب', 'قضاء المدينة', 'قضاء الهارثة', 'قضاء الدير', 'قضاء الصادق (طلحة)',
    'قضاء سفوان', 'قضاء عز الدين سليم (الهوير)', 'قضاء أم قصر'
  ]}
];
function normalizePlaceName(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/^(قضاء|ناحية|مركز|منطقة|حي)\s+/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/گ/g, 'ك')
    .replace(/ابي/g, 'ابو')
    .replace(/\([^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
function matchesSelectedDistrict(docObj, selectedDistrict) {
  if (!selectedDistrict || selectedDistrict === 'الكل') return true;
  const target = normalizePlaceName(selectedDistrict);
  const dNorm = normalizePlaceName(docObj.district);
  const nNorm = normalizePlaceName(docObj.neighborhood);
  return dNorm.includes(target) || target.includes(dNorm && dNorm.length > 2 ? dNorm : '__none__') || nNorm.includes(target);
}

const bannerCarouselEngine = {
  items: [],
  idx: 0,
  timer: null,
  render() {
    const wrap = document.getElementById('homeBannerCarouselWrap');
    const imgEl = document.getElementById('homeBannerImgEl');
    const counter = document.getElementById('homeBannerCounter');
    const dotsBox = document.getElementById('homeBannerDots');
    if (!wrap || !imgEl) return;
    if (!this.items.length) {
      wrap.classList.add('hidden');
      if (this.timer) { clearInterval(this.timer); this.timer = null; }
      return;
    }
    wrap.classList.remove('hidden');
    if (this.idx >= this.items.length) this.idx = 0;
    imgEl.src = this.items[this.idx].url;
    if (counter) counter.textContent = `${this.idx + 1} / ${this.items.length}`;
    if (dotsBox) {
      dotsBox.innerHTML = this.items.length >= 2
        ? this.items.map((_, i) => `<button type="button" class="home-banner-dot ${i === this.idx ? 'active' : ''}" data-bidx="${i}" aria-label="صورة ${i + 1}"></button>`).join('')
        : '';
      dotsBox.querySelectorAll('.home-banner-dot').forEach(dot => {
        dot.addEventListener('click', () => {
          this.idx = Number(dot.dataset.bidx || 0);
          this.render();
          this.restartTimer();
        });
      });
    }
  },
  restartTimer() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    if (this.items.length >= 2) {
      this.timer = setInterval(() => {
        this.idx = (this.idx + 1) % this.items.length;
        this.render();
      }, 5000);
    }
  },
  sync(items) {
    this.items = (Array.isArray(items) ? items : [])
      .filter(x => x && x.url)
      .sort((a, b) => (Number(a.order || a.createdAt || 0)) - (Number(b.order || b.createdAt || 0)));
    if (this.idx >= this.items.length) this.idx = 0;
    this.render();
    this.restartTimer();
  }
};

const ALL_WEEK_DAYS = ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'];
function readCheckedDays(gridId) {
  const g = document.getElementById(gridId);
  if (!g) return ALL_WEEK_DAYS.slice(0, 6);
  const vals = Array.from(g.querySelectorAll('input[type="checkbox"]:checked')).map(c => c.value);
  return vals;
}
function formatScheduleHtml(openTime, closeTime, workDays) {
  const hasDays = Array.isArray(workDays) && workDays.length > 0;
  const offDays = hasDays ? ALL_WEEK_DAYS.filter(x => !workDays.includes(x)) : [];
  const daysLine = hasDays
    ? `<div>📅 أيام العمل: <strong>${escapeHtml(workDays.join('، '))}</strong></div>` +
      (offDays.length ? `<div>🚫 أيام العطلة: <strong>${escapeHtml(offDays.join('، '))}</strong></div>` : `<div>🚫 أيام العطلة: <strong>لا توجد (يومياً)</strong></div>`)
    : '';
  return `<div class="schedule-badge-row"><div>🕒 الدوام: <strong>${escapeHtml(openTime || '-')} – ${escapeHtml(closeTime || '-')}</strong></div>${daysLine}</div>`;
}
const CURRENT_APP_VERSION = '2.1.0';
const SPECIALTIES = ['الكل', 'الطب البيطري', 'التمريض', 'باطنية', 'أطفال', 'أسنان', 'جلدية', 'قلبية', 'عيون'];

const state = {
  doctorRatings: [],
  ratingTargetDocId: null,
  selectedRatingStars: 0,
  user: null,
  activeGov: 'البصرة',
  activeSpecialty: 'الكل',
  searchQuery: '',
  pharmSearchQuery: '',
  pharmStatusFilter: 'all',
  tempPharmCoords: null,
  tempDocCoords: null,
  doctors: [],
  nurses: [],
  vetClinics: [],
  allowAppExit: false,
  appUpdateInfo: null,
  platformFeeIqd: 0,
  showPlatformFeeBreakdown: false,
  pharmacies: [],
  myDoctorProfile: null,
  myPharmacyProfile: null,
  secDoctor: null,
  bookings: [],
  secBookings: [],
  adminTab: 'pending',
  secTab: 'current',
  bookingMode: 'bus',
  secretaryRequests: [],
  mySecRequest: null,
  selectedDocForBook: null,
  selectedDay: 'اليوم',
  isSubmitting: false,
  unsubDoctors: null,
  unsubPatientBookings: null,
  unsubSecBookings: null,
  secInitialLoaded: false,
  hospitals: [],
  userCoords: null,
  secArchiveTab: 'current',
  tempHospCoords: null,
  currentTab: 'viewHome',
  skipNextPop: false,
  medicalSpecialties: [],
  specialtyRequests: [],
  docSpecialtyGroups: [{ mainSpecialtyId: '', subSpecialtyIds: [], noSub: false, mainOpen: false, subOpen: false, mainQuery: '', subQuery: '' }],
  adminSpecSearch: '',
  currentAd: null,
  videoAds: { items: [], isPaused: false },
  adShownThisSession: false,
  activeSessionId: null,
  adminSessionId: null,
  e2eeKeyVersion: 1,
  favoriteDoctorIds: [],

};

const ASSISTANT_QA = [
  {
    q: '1. كيفية استخدام التطبيق؟',
    a: 'يمكنك تصفح الأطباء والصيدليات والمستشفيات داخل محافظتك من خلال شريط التنقل السفلي. اختر التخصص الطبي أو ابحث بالاسم أو القضاء، ثم اضغط على «حجز» لإرسال طلب الحجز للعيادة، وتابع حالة حجزك ورقم الباص من قسم «حجوزاتي».'
  },
  {
    q: '2. كيفية التسجيل كسكرتير لدى طبيب داخل العيادة؟',
    a: 'افتح تبويب «حسابي»، ثم اضغط على «تسجيل سكرتير والربط بالباركود». أدخل اسمك الحقيقي الثلاثي ورقم هاتفك وباركود التفعيل المكوّن من 7 أرقام الذي يرسله لك الطبيب من حسابه، وبعد موافقة الإدارة يتفعّل قسم «السكرتير» في حسابك مباشرة.'
  },
  {
    q: '3. كيفية التواصل مع إدارة التطبيق للتسجيل كمروّج ميداني داخل الشارع مقابل راتب شهري؟',
    a: 'للتقديم والعمل كمروّج ميداني للتطبيق مقابل راتب شهري، يمكنك التواصل مباشرة مع إدارة التطبيق من خلال قسم «حول هلا بيك» الموجود في أعلى الواجهة الرئيسية.'
  },
  {
    q: '4. كيفية تسجيل العيادة داخل التطبيق وإظهار الطبيب المختص عند البحث من قبل المراجعين؟',
    a: 'اضغط على تبويب «تسجيل طبيب» من شريط التنقل السفلي، وأكمل بيانات الطبيب والعيادة وأوقات الدوام والكشفية مع إرفاق صورة الطبيب وصورة هوية نقابة الأطباء، ثم اختر الباقة الاعتيادية أو باقة VIP وأرسل الطلب. بعد موافقة الإدارة وربط السكرتير بالباركود يصبح الحجز متاحاً للمراجعين.'
  },
  {
    q: '5. كيفية الحجز (حجز الباص) وما المعلومات الإضافية المطلوبة؟',
    a: 'اضغط على زر «حجز» في بطاقة الطبيب، واختر يوم المراجعة (اليوم أو غداً)، ثم اكتب الاسم الحقيقي الثلاثي للمريض واختر طريقة الدفع (عبر سوبر كي أو نقداً لدى السكرتير في العيادة). بعد موافقة السكرتير يظهر لك رقم الباص الخاص بك في قسم «حجوزاتي».'
  },
  {
    q: '6. هل الحجز والدفع نقداً عند العيادة، وعدم الحضور بعد تأكيد الحجز، يُعد مخالفة؟ وهل يؤدي تكرار هذه الحالة مرتين إلى إمكانية الوصول إلى رقم هاتفي ومحاسبتي قانونياً؟',
    a: 'نعم، تأكيد الحجز باختيار الدفع نقداً عند العيادة ثم التخلف عن الحضور دون عذر يُعد مخالفة لشروط استخدام التطبيق لأنّه يضيع فرصة مراجع آخر ويؤخر عمل العيادة. وتكرار هذه المخالفة مرتين يعرّض صاحب الرقم المسجل لإجراءات الإدارة والمحاسبة القانونية وفق سياسة التطبيق المعمول بها.'
  },
  {
    q: '7. كيفية تسجيل صيدليتي داخل قسم الصيدليات؟',
    a: 'ادخل إلى تبويب «الصيدليات» في شريط التنقل السفلي، واضغط على زر «أظهر الصيدلية داخل هلا بيك» في الأعلى، ثم أدخل بيانات الصيدلية والموقع الجغرافي الدقيق (GPS) وصورة هوية نقابة الصيادلة وأرسل الطلب ليتم نشرها بعد موافقة الإدارة.'
  },
  {
    q: '8. ماذا يعني الحجز على عيادة في محافظة أخرى غير محافظتي؟',
    a: 'عند اختيارك طبيباً في محافظة أخرى غير محافظتك المسجلة في الحساب، يتحول الزر إلى «حجز موعد» بدلاً من حجز الباص اليومي. يتطلب هذا النوع إدخال الاسم الثلاثي ورقم الهاتف والدفع عبر سوبر كي، ليقوم السكرتير بتحديد تاريخ ووقت الحضور المناسب لك وإرساله في «حجوزاتي».'
  },
  {
    q: '9. لماذا يُطلب الاسم الحقيقي الثلاثي عند إجراء الحجز؟',
    a: 'يُطلب الاسم الحقيقي الثلاثي لضمان دقة تسجيل المراجع في سجل العيادة ومنع تشابه الأسماء أو الحجوزات الوهمية، وحتى يتمكن السكرتير والطبيب من تثبيت دورك ورقم الباص الخاص بك بشكل نظامي.'
  },
  {
    q: '10. ما هو تطبيق هلا بيك؟ وماذا يقدم لكل شخص يقوم بالدخول إليه؟',
    a: '«هلا بيك» هو منصة صحية رقمية عراقية تجمع الأطباء والعيادات والصيدليات والمستشفيات في كل محافظة، وتتيح للمريض حجز دوره ومعرفة رقم الباص الخاص به قبل الوصول للعيادة، مما يختصر وقت الانتظار وينظّم المراجعة الطبية بسهولة واطمئنان.'
  }
];

function generate7DigitCode() {
  return String(Math.floor(1000000 + Math.random() * 9000000));
}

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

function toLocalDateStr(ts) {
  if (!ts) return '';
  const d = typeof ts.toDate === 'function' ? ts.toDate() : new Date(ts);
  if (isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function calcDistanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatCurrentTimeOnly() {
  const d = new Date();
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0');
  const per = h >= 12 ? 'م' : 'ص';
  h = h % 12 || 12;
  return `${h}:${m} ${per}`;
}

const MODAL_IDS = ['govModal', 'pharmacyModal', 'bookingModal', 'adFullscreenModal', 'aboutModal', 'secretaryRegModal', 'assistantModal', 'imageZoomModal', 'specRequestModal', 'exitConfirmModal', 'nurseRegModal', 'vetRegModal'];

function openModal(modalId) {
  const el = document.getElementById(modalId);
  if (!el) return;
  el.classList.remove('hidden');
  try {
    history.pushState({ appScreen: state.currentTab, modalId }, '');
  } catch (_) {}
}

function closeModal(modalId, fromPopState = false) {
  const el = document.getElementById(modalId);
  if (el) el.classList.add('hidden');
  if (modalId === 'assistantModal') {
    const msgBox = document.getElementById('assistantMessages');
    if (msgBox) msgBox.innerHTML = '';
  }
  if (!fromPopState && history.state?.modalId === modalId) {
    state.skipNextPop = true;
    history.back();
  }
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
  return Boolean(d && d.isVip === true);
}

function getDoctorDisplayName(d) {
  if (!d) return '';
  const raw = String(d.name || '').trim();
  const clean = raw.replace(/^(الدكتورة|الدكتور|دكتورة|دكتور|د\.|د\s+)\s*/i, '').trim() || raw;
  const prefix = (d.title === 'الدكتورة' || d.gender === 'female') ? 'الدكتورة' : 'الدكتور';
  return `${prefix} ${clean}`;
}

function formatRemainingText(remaining) {
  if (remaining <= 0) return 'دورك قريب جداً';
  if (remaining === 1) return 'باقي أمامك مراجع واحد';
  if (remaining === 2) return 'باقي أمامك مراجعان';
  if (remaining <= 10) return `باقي أمامك ${remaining} مراجعين`;
  return `باقي أمامك ${remaining} مراجعاً`;
}


const videoAdEngine = {
  items: [],
  isPaused: false,
  currentIndex: 0,
  durations: {},
  leftHomeAt: null,
  leftVideoTime: 0,
  initialized: false,
  retryTimer: null,
  isUploading: false,

  getPlayer() {
    return document.getElementById('homeVideoAdPlayer');
  },

  init() {
    if (this.initialized) return;
    const v = this.getPlayer();
    if (!v) return;
    this.initialized = true;

    v.addEventListener('loadedmetadata', () => {
      const item = this.items[this.currentIndex];
      if (item && Number.isFinite(v.duration) && v.duration > 0) {
        this.durations[item.id] = v.duration;
      }
    });

    v.addEventListener('ended', () => {
      if (this.isPaused || this.items.length === 0) {
        this.showCoverOnly();
        return;
      }
      const nextIdx = (this.currentIndex + 1) % this.items.length;
      this.playIndex(nextIdx, 0);
    });

    v.addEventListener('error', () => {
      this.showCoverOnly();
      if (this.retryTimer) clearTimeout(this.retryTimer);
      if (!this.isPaused && this.items.length > 0 && navigator.onLine) {
        this.retryTimer = setTimeout(() => {
          if (this.items.length > 1) {
            this.playIndex((this.currentIndex + 1) % this.items.length, 0);
          } else {
            this.playIndex(this.currentIndex, 0);
          }
        }, 4000);
      }
    });

    window.addEventListener('online', () => {
      if (!this.isPaused && this.items.length > 0 && state.currentTab === 'viewHome') {
        const vEl = this.getPlayer();
        if (vEl && vEl.classList.contains('hidden')) {
          this.playIndex(this.currentIndex, 0);
        }
      }
    });
  },

  showCoverOnly() {
    const v = this.getPlayer();
    if (!v) return;
    v.classList.add('hidden');
    try { v.pause(); } catch (_) {}
  },

  imageItems: [],
  imageIdx: 0,
  imageTimer: null,
  syncImageBanner(imgItems, paused) {
    // الصور الإعلانية المتناوبة مستقلة تماماً عن الفيديو وتعمل عبر bannerCarouselEngine
    const imgEl = document.getElementById('homeImageAdPlayer');
    if (imgEl) imgEl.classList.add('hidden');
  },
  syncPlaylist(playlistData) {
    this.init();
    const rawItems = Array.isArray(playlistData?.items) ? playlistData.items : [];
    const rawImgs = Array.isArray(playlistData?.imageItems) ? playlistData.imageItems : [];
    const sorted = [...rawItems]
      .filter(x => x && x.url)
      .sort((a, b) => (a.order || 0) - (b.order || 0));
    const paused = Boolean(playlistData?.isPaused);

    const prevItem = this.items[this.currentIndex];
    const sameTrackPlaying =
      !paused &&
      sorted.length > 0 &&
      prevItem &&
      sorted[this.currentIndex]?.id === prevItem.id &&
      sorted[this.currentIndex]?.url === prevItem.url;

    this.items = sorted;
    this.isPaused = paused;

    if (this.isPaused || this.items.length === 0) {
      this.currentIndex = 0;
      const v = this.getPlayer();
      if (v) {
        try { v.removeAttribute('src'); v.load(); } catch (_) {}
      }
      this.showCoverOnly();
      this.syncImageBanner(rawImgs, this.isPaused);
      return;
    }
    this.syncImageBanner(rawImgs, this.isPaused);

    if (this.currentIndex >= this.items.length) {
      this.currentIndex = 0;
    }

    if (sameTrackPlaying) {
      const v = this.getPlayer();
      const cur = this.items[this.currentIndex];
      if (v && cur) {
        v.muted = !cur.soundEnabled;
        v.volume = cur.soundEnabled ? 1 : 0;
      }
      return;
    }

    this.playIndex(this.currentIndex, 0);
  },

  playIndex(idx, startAtSec = 0) {
    this.init();
    const v = this.getPlayer();
    if (!v) return;
    if (this.isPaused || this.items.length === 0 || !navigator.onLine) {
      this.showCoverOnly();
      return;
    }

    const safeIdx = ((idx % this.items.length) + this.items.length) % this.items.length;
    this.currentIndex = safeIdx;
    const item = this.items[safeIdx];
    if (!item?.url) {
      this.showCoverOnly();
      return;
    }

    const wantSound = Boolean(item.soundEnabled);
    v.muted = !wantSound;
    v.volume = wantSound ? 1 : 0;
    v.controls = false;

    const sameSrc = v.getAttribute('data-ad-id') === item.id && v.src === item.url;
    if (!sameSrc) {
      v.setAttribute('data-ad-id', item.id);
      v.src = item.url;
    }

    const seekAndPlay = () => {
      if (startAtSec > 0.2 && Number.isFinite(v.duration) && v.duration > 1) {
        v.currentTime = Math.min(startAtSec, Math.max(0, v.duration - 0.3));
      }
      v.classList.remove('hidden');
      const p = v.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          v.muted = true;
          v.volume = 0;
          v.play().catch(() => this.showCoverOnly());
        });
      }
    };

    if (sameSrc && v.readyState >= 1) {
      seekAndPlay();
    } else {
      const onMeta = () => {
        v.removeEventListener('loadedmetadata', onMeta);
        seekAndPlay();
      };
      v.addEventListener('loadedmetadata', onMeta, { once: true });
      v.classList.remove('hidden');
      const p = v.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          v.muted = true;
          v.volume = 0;
          v.play().catch(() => {});
        });
      }
    }
  },

  onTabChanged(newTabId) {
    const v = this.getPlayer();
    if (!v || this.isPaused || this.items.length === 0) return;

    if (newTabId !== 'viewHome') {
      if (this.leftHomeAt === null) {
        this.leftHomeAt = Date.now();
        this.leftVideoTime = Number.isFinite(v.currentTime) ? v.currentTime : 0;
      }
      return;
    }

    if (this.leftHomeAt !== null) {
      const elapsedSec = Math.max(0, (Date.now() - this.leftHomeAt) / 1000);
      const startOffset = this.leftVideoTime;
      this.leftHomeAt = null;

      if (!v.paused && !v.ended && v.readyState >= 2) {
        return;
      }

      let remaining = startOffset + elapsedSec;
      let idx = this.currentIndex;
      let guard = 0;
      while (guard < this.items.length * 4) {
        const curItem = this.items[idx];
        const dur = this.durations[curItem?.id] || 15;
        if (remaining < dur) {
          this.playIndex(idx, remaining);
          return;
        }
        remaining -= dur;
        idx = (idx + 1) % this.items.length;
        guard++;
      }
      this.playIndex(idx, 0);
    }
  }
};

function translateRuntimeText(text) {
  const l = state.lang || 'ar';
  if (l === 'ar' || !text || typeof TR_TRIPLES === 'undefined') return text;
  const idx = l === 'en' ? 1 : 2;
  const trimmed = String(text).trim();
  const hit = TR_TRIPLES.find(t => t[0] === trimmed);
  return hit ? hit[idx] : text;
}
const activeToastTimers = new WeakMap();
function showToast(msg, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const text = translateRuntimeText(msg);
  const existing = Array.from(container.children).find(
    node => node.classList.contains('toast') && node.classList.contains(type) && node.textContent === text
  );
  if (existing) {
    const prevTimer = activeToastTimers.get(existing);
    if (prevTimer) clearTimeout(prevTimer);
    existing.style.animation = 'none';
    void existing.offsetWidth;
    existing.style.animation = '';
    const t = setTimeout(() => existing.remove(), 4000);
    activeToastTimers.set(existing, t);
    return;
  }
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = text;
  container.appendChild(el);
  const t = setTimeout(() => el.remove(), 4000);
  activeToastTimers.set(el, t);
}

function isAdminUser() {
  const cu = auth.currentUser;
  if (!cu || !cu.email || cu.emailVerified !== true) return false;
  if (cu.email.toLowerCase() !== ADMIN_EMAIL) return false;
  if (state.user?.uid && state.user.uid !== cu.uid) return false;
  return true;
}

const SESSION_REF_KEY = 'halabik_session_ref_v1';
let sessionInitPromise = null;

function readStoredSessionRef() {
  try {
    const raw = sessionStorage.getItem(SESSION_REF_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) { return null; }
}

function writeStoredSessionRef(ref) {
  try {
    sessionStorage.setItem(SESSION_REF_KEY, JSON.stringify(ref));
  } catch (_) {}
}

function clearStoredSessionRef() {
  try { sessionStorage.removeItem(SESSION_REF_KEY); } catch (_) {}
}

async function logSecurityAudit(action, targetType = '', targetId = '', details = '', errorCode = '') {
  try {
    const cu = auth.currentUser;
    if (!cu) {
      if (action !== 'login_failed') return;
      await addDoc(collection(db, 'security_audit_logs'), {
        action: 'login_failed',
        errorCode: String(errorCode || 'unknown').slice(0, 80),
        deviceInfo: (navigator.userAgent || '').slice(0, 140),
        createdAt: serverTimestamp()
      });
      return;
    }
    await addDoc(collection(db, 'security_audit_logs'), {
      uid: cu.uid,
      sessionId: state.activeSessionId || 'unknown',
      action: String(action || '').slice(0, 60),
      targetType: String(targetType || '').slice(0, 40),
      targetId: String(targetId || '').slice(0, 80),
      details: String(details || '').slice(0, 200),
      deviceInfo: (navigator.userAgent || '').slice(0, 140),
      createdAt: serverTimestamp()
    });
  } catch (_) {}
}

async function logAdminAudit(action, targetType = '', targetId = '', details = '') {
  if (!isAdminUser()) return;
  try {
    await addDoc(collection(db, 'admin_audit_logs'), {
      adminUid: auth.currentUser.uid,
      adminEmail: auth.currentUser.email,
      sessionId: state.adminSessionId || state.activeSessionId || 'unknown',
      action,
      targetType,
      targetId,
      details: String(details || '').slice(0, 300),
      createdAt: serverTimestamp()
    });
  } catch (_) {}
}

async function isFirestoreSessionValid(collectionName, sid, uid) {
  if (!sid || !uid) return false;
  try {
    const snap = await getDoc(doc(db, collectionName, sid));
    if (!snap.exists()) return false;
    const d = snap.data();
    if (d.uid !== uid || d.active !== true) return false;
    if (d.expiresAt && new Date(d.expiresAt).getTime() <= Date.now()) return false;
    return true;
  } catch (_) {
    return false;
  }
}

async function ensureUserSession(profile) {
  const cu = auth.currentUser;
  if (!cu || !profile?.uid || cu.uid !== profile.uid) return;
  if (sessionInitPromise) return sessionInitPromise;

  sessionInitPromise = (async () => {
    try {
      const stored = readStoredSessionRef();
      let sid = (stored && stored.uid === cu.uid) ? stored.sid : null;
      let adminSid = (stored && stored.uid === cu.uid) ? stored.adminSid : null;

      let reusedUserSession = false;
      if (sid && await isFirestoreSessionValid('security_sessions', sid, cu.uid)) {
        state.activeSessionId = sid;
        reusedUserSession = true;
        updateDoc(doc(db, 'security_sessions', sid), { lastSeenAt: serverTimestamp() }).catch(() => {});
      }

      if (!reusedUserSession) {
        sid = generateSecureToken(16);
        const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        await setDoc(doc(db, 'security_sessions', sid), {
          sessionId: sid,
          uid: cu.uid,
          role: profile.role || 'patient',
          deviceInfo: (navigator.userAgent || '').slice(0, 140),
          active: true,
          createdAt: serverTimestamp(),
          lastSeenAt: serverTimestamp(),
          expiresAt
        });
        state.activeSessionId = sid;
        await logSecurityAudit('login_success', 'session', sid, 'تسجيل دخول فعلي');
      }

      if (isAdminUser()) {
        let reusedAdminSession = false;
        if (adminSid && await isFirestoreSessionValid('admin_sessions', adminSid, cu.uid)) {
          state.adminSessionId = adminSid;
          reusedAdminSession = true;
          updateDoc(doc(db, 'admin_sessions', adminSid), { lastSeenAt: serverTimestamp() }).catch(() => {});
        }
        if (!reusedAdminSession) {
          adminSid = generateSecureToken(16);
          const adminExpiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();
          await setDoc(doc(db, 'admin_sessions', adminSid), {
            sessionId: adminSid,
            uid: cu.uid,
            email: cu.email,
            deviceInfo: (navigator.userAgent || '').slice(0, 140),
            active: true,
            createdAt: serverTimestamp(),
            lastSeenAt: serverTimestamp(),
            expiresAt: adminExpiresAt
          });
          state.adminSessionId = adminSid;
          await logAdminAudit('admin_login', 'session', adminSid, 'بدء جلسة إدارة');
        }
      } else {
        adminSid = null;
        state.adminSessionId = null;
      }

      writeStoredSessionRef({ uid: cu.uid, sid, adminSid });
    } catch (_) {
    } finally {
      sessionInitPromise = null;
    }
  })();

  return sessionInitPromise;
}

async function endCurrentSession(reason = 'user_logout') {
  const stored = readStoredSessionRef();
  const sid = state.activeSessionId || stored?.sid || null;
  const adminSid = state.adminSessionId || stored?.adminSid || null;
  const cu = auth.currentUser;

  if (cu) {
    if (sid) {
      await updateDoc(doc(db, 'security_sessions', sid), {
        active: false,
        endedAt: serverTimestamp(),
        endReason: reason
      }).catch(() => {});
      await logSecurityAudit('logout', 'session', sid, 'تسجيل خروج المستخدم');
    }
    if (isAdminUser() && adminSid) {
      await updateDoc(doc(db, 'admin_sessions', adminSid), {
        active: false,
        revokedAt: serverTimestamp(),
        endReason: reason
      }).catch(() => {});
      await logAdminAudit('admin_logout', 'session', adminSid, 'إنهاء جلسة الإدارة');
    }
  }

  clearStoredSessionRef();
  state.activeSessionId = null;
  state.adminSessionId = null;
}

function updateE2eeStatusUi(version, ready) {
  const statusEl = document.getElementById('e2eeKeyStatusText');
  const badgeEl = document.getElementById('e2eeKeyVersionBadge');
  if (badgeEl) badgeEl.textContent = `v${version || 1}`;
  if (statusEl) {
    statusEl.textContent = ready
      ? 'مفاتيح التشفير الطرفي (ECDH P-256 + AES-256-GCM) نشطة ومحمية داخل الجهاز.'
      : 'تعذر تفعيل مخزن المفاتيح على هذا المتصفح.';
  }
}

async function initUserE2eeKeys(profile) {
  if (!profile?.uid || !auth.currentUser) return;
  try {
    const res = await ensureIdentityKeys(profile.uid, profile.e2eeKeyVersion || 1);
    if (!res) { updateE2eeStatusUi(1, false); return; }
    state.e2eeKeyVersion = res.keyVersion;
    updateE2eeStatusUi(res.keyVersion, true);
    const samePub = JSON.stringify(profile.e2eePublicKey || null) === JSON.stringify(res.publicKeyJwk);
    if (!samePub || profile.e2eeKeyVersion !== res.keyVersion) {
      await updateDoc(doc(db, 'users', profile.uid), {
        e2eePublicKey: res.publicKeyJwk,
        e2eeKeyVersion: res.keyVersion
      }).catch(() => {});
    }
    if (state.myDoctorProfile?.id) {
      const docSame = JSON.stringify(state.myDoctorProfile.e2eePublicKey || null) === JSON.stringify(res.publicKeyJwk);
      if (!docSame || state.myDoctorProfile.e2eeKeyVersion !== res.keyVersion) {
        await updateDoc(doc(db, 'doctors', state.myDoctorProfile.id), {
          e2eePublicKey: res.publicKeyJwk,
          e2eeKeyVersion: res.keyVersion
        }).catch(() => {});
      }
    }
  } catch (_) {
    updateE2eeStatusUi(1, false);
  }
}

async function hydrateEncryptedNoteBlocks(containerEl) {
  if (!containerEl || !state.user?.uid) return;
  const nodes = containerEl.querySelectorAll('[data-e2ee-bk-id]');
  for (const node of nodes) {
    const bkId = node.getAttribute('data-e2ee-bk-id');
    const bk = state.bookings.find(x => x.id === bkId) || state.secBookings.find(x => x.id === bkId);
    if (!bk?.e2eePayload) continue;
    const dec = await decryptMedicalPayload(bk.e2eePayload, state.user.uid);
    if (dec && !dec._locked && dec.medicalNote) {
      node.textContent = `🔒 ملاحظة طبية مشفرة: ${dec.medicalNote}`;
      node.style.color = '#7a0e2b';
    } else if (dec?._locked) {
      node.textContent = '🔒 ملاحظة طبية سرية (مشفرة للطبيب والمريض فقط)';
      node.style.color = '#64748b';
    }
  }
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
      return `https://www.google.com/maps/search/?api=1&query=${pharmOrLoc.lat},${pharmOrLoc.lng}`;
    }
    pharmOrLoc = pharmOrLoc.location;
  }
  const val = (pharmOrLoc || '').trim();
  const coords = parseLatLng(val);
  if (coords) {
    return `https://www.google.com/maps/search/?api=1&query=${coords.lat},${coords.lng}`;
  }
  if (!val) return 'https://www.google.com/maps';
  if (val.startsWith('http://') || val.startsWith('https://')) return val;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(val)}`;
}

function extractCoordsFromItem(item) {
  if (item && typeof item === 'object') {
    if (typeof item.lat === 'number' && typeof item.lng === 'number') {
      return { lat: item.lat, lng: item.lng };
    }
    return parseLatLng(item.location || '');
  }
  return parseLatLng(item || '');
}

function openInGoogleMapsApp(lat, lng, label, fallbackUrl) {
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng);
  const ua = navigator.userAgent || '';
  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  const isTouchMobile = /Android/i.test(ua) || (navigator.maxTouchPoints > 0 && !isIOS && !/Windows NT|Macintosh/i.test(ua));
  if (isTouchMobile && hasCoords) {
    const qLabel = encodeURIComponent(label || 'الموقع');
    const geoUrl = `geo:${lat},${lng}?q=${lat},${lng}(${qLabel})`;
    const a = document.createElement('a');
    a.href = geoUrl;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return;
  }
  if (isIOS && hasCoords) {
    window.location.href = `comgooglemaps://?q=${lat},${lng}&center=${lat},${lng}&zoom=17`;
    setTimeout(() => {
      if (!document.hidden) window.open(fallbackUrl, '_blank', 'noopener,noreferrer');
    }, 1200);
    return;
  }
  window.open(fallbackUrl, '_blank', 'noopener,noreferrer');
}

async function shareLocationUrl(title, url) {
  if (navigator.share) {
    try {
      await navigator.share({ title, text: `موقع ${title} على خرائط Google:`, url });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    showToast('تم نسخ رابط الموقع للمشاركة');
  } catch {
    showToast('تعذر نسخ الرابط تلقائياً', 'warn');
  }
}

function renderMapActionButtons(item, label, compact = false) {
  const coords = extractCoordsFromItem(item);
  const latAttr = coords ? coords.lat : '';
  const lngAttr = coords ? coords.lng : '';
  const url = buildMapLink(item);
  const safeLabel = (label || 'الموقع').replace(/"/g, '&quot;');
  const pad = compact ? 'padding:5px 10px; font-size:11px;' : 'padding:7px 12px; font-size:11.5px;';
  return `
    <div style="display:flex; flex-wrap:wrap; gap:6px; align-items:center;">
      <button type="button" class="btn-gold js-open-map" data-lat="${latAttr}" data-lng="${lngAttr}" data-label="${safeLabel}" data-url="${url}" style="${pad}">📍 الموقع على الخريطة</button>
      <button type="button" class="btn-secondary js-share-map" data-label="${safeLabel}" data-url="${url}" style="${pad} width:auto;">🔗 مشاركة الموقع</button>
    </div>
  `;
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

      if (fbUser.displayName) document.getElementById('profileNameInput').value = fbUser.displayName;
    }
  } catch (err) {
    showToast('حدث خطأ أثناء تحميل الحساب: ' + (err.code || err.message), 'error');
    if (!state.user) showScreen('authScreen');
  }
}

async function enterMainApp(profile, skipFetch = false) {
  state.user = profile;
  state.favoriteDoctorIds = Array.isArray(profile.favoriteDoctorIds) ? [...profile.favoriteDoctorIds] : [];
  state.activeGov = profile.gov || 'البصرة';
  showScreen('mainApp');
  try {
    if (!history.state || !history.state.appScreen) {
      history.replaceState({ appScreen: state.currentTab || 'viewHome', modalId: null }, '');
    }
  } catch (_) {}

  const avatarEl = document.getElementById('accUserAvatar');
  if (profile.photoUrl) {
    avatarEl.innerHTML = `<img src="${escapeHtml(profile.photoUrl)}" alt="${escapeHtml(profile.name)}" />`;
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
    initUserE2eeKeys(profile);
    ensureUserSession(profile);
  }
}

function attachRealtimeBookingListeners() {
  if (!state.user?.uid || !auth.currentUser) return;

  if (state.unsubDoctors) { state.unsubDoctors(); state.unsubDoctors = null; }
  state.unsubDoctors = onSnapshot(collection(db, 'doctors'), snap => {
    const allDocs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    state.doctors = allDocs;
    state.myDoctorProfile = allDocs.find(d => d.userId === state.user.uid) || null;
    const isDocOwner = Boolean(state.myDoctorProfile && state.myDoctorProfile.status === 'approved');
    const linkedSecDoc = allDocs.find(d => d.status === 'approved' && d.secretaryUserId === state.user.uid) || null;
    state.secDoctor = linkedSecDoc || (isDocOwner ? state.myDoctorProfile : null);
    updateRoleBottomNav();
    renderDoctorSectionState();
    renderDoctors();
    renderBookings();
    renderSecretaryDashboard();
    renderSecretaryRegBox();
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
  if (state.secDoctor && state.secDoctor.secretaryUserId === state.user.uid) {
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
  renderSecretaryRegBox();
    });
  }
}

const FAST_CACHE_KEY = 'halabik_fast_cache_v1';
function loadFastCacheAndRender() {
  try {
    const raw = localStorage.getItem(FAST_CACHE_KEY);
    if (!raw) return;
    const cached = JSON.parse(raw);
    if (Array.isArray(cached.doctors) && cached.doctors.length && !state.doctors.length) {
      state.doctors = cached.doctors;
      renderDoctors();
    }
    if (Array.isArray(cached.bannerImages) && cached.bannerImages.length && !(state.bannerImages || []).length) {
      state.bannerImages = cached.bannerImages;
      bannerCarouselEngine.sync(state.bannerImages);
    }
  } catch (_) {}
}
function saveFastCache() {
  try {
    const lightDocs = (state.doctors || []).map(d => {
      const { licensePhotoUrl, ...rest } = d;
      return rest;
    });
    localStorage.setItem(FAST_CACHE_KEY, JSON.stringify({
      ts: Date.now(),
      doctors: lightDocs,
      bannerImages: (state.bannerImages || []).slice(0, 6)
    }));
  } catch (_) {}
}

async function refreshAllData() {
  if (!state.user?.uid) return;
  loadFastCacheAndRender();
  try {
    // المرحلة 1 (سريعة): جلب الأطباء + الإعلانات (طلب واحد فقط بدل 3!) + طلب السكرتير
    const [docSnap, allAdsSnap, mySecSnap] = await Promise.all([
      getDocs(collection(db, 'doctors')),
      getDocs(collection(db, 'app_ads')).catch(() => null),
      getDoc(doc(db, 'secretary_requests', state.user.uid)).catch(() => null)
    ]);

    const adDocsMap = {};
    const bannerDocs = [];
    if (allAdsSnap) {
      allAdsSnap.docs.forEach(d => {
        const data = d.data() || {};
        adDocsMap[d.id] = data;
        if (d.id.startsWith('banner_') && data.url) {
          bannerDocs.push({ id: d.id, ...data });
        }
      });
    }
    state.currentAd = adDocsMap['current'] || null;
    const vp = adDocsMap['video_playlist'];
    state.videoAds = vp
      ? { items: vp.items || [], imageItems: vp.imageItems || [], isPaused: Boolean(vp.isPaused) }
      : { items: [], isPaused: false };
    const legacyImgs = Array.isArray(state.videoAds?.imageItems) ? state.videoAds.imageItems.filter(x => x && x.url) : [];
    state.bannerImages = bannerDocs.length > 0 ? bannerDocs : legacyImgs;
    bannerCarouselEngine.sync(state.bannerImages);
    videoAdEngine.syncPlaylist(state.videoAds);
    state.mySecRequest = mySecSnap && mySecSnap.exists() ? { id: mySecSnap.id, ...mySecSnap.data() } : null;

    const allDocs = docSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    state.doctors = allDocs;
    state.myDoctorProfile = allDocs.find(d => d.userId === state.user.uid) || null;
    const isDocOwner = Boolean(state.myDoctorProfile && state.myDoctorProfile.status === 'approved');
    const linkedSecDoc = allDocs.find(d => d.status === 'approved' && d.secretaryUserId === state.user.uid) || null;
    state.secDoctor = linkedSecDoc || (isDocOwner ? state.myDoctorProfile : null);

    renderDoctorSectionState();
    updateRoleBottomNav();
    renderDoctors();
    renderFavorites();
    renderBookings();
    saveFastCache();

    // المرحلة 2 (في الخلفية بدون تأخير فتح الرئيسية): الصيدليات، المستشفيات، التخصصات، التقييمات، وإضافات الإدارة
    Promise.all([
      getDocs(collection(db, 'pharmacies')).catch(() => null),
      getDocs(collection(db, 'hospitals')).catch(() => null),
      getDocs(collection(db, 'medicalSpecialties')).catch(() => null),
      getDocs(collection(db, 'doctor_ratings')).catch(() => null),
      isAdminUser() ? getDocs(collection(db, 'specialty_requests')).catch(() => null) : Promise.resolve(null),
      isAdminUser() ? getDocs(collection(db, 'secretary_requests')).catch(() => null) : Promise.resolve(null),
      getDocs(collection(db, 'nurses')).catch(() => null),
      getDocs(collection(db, 'vet_clinics')).catch(() => null),
      getDoc(doc(db, 'app_config', 'version')).catch(() => null),
      getDoc(doc(db, 'app_config', 'pricing')).catch(() => null)
    ]).then(([pharmSnap, hospSnap, specSnap, ratingsSnap, spReqSnap, srSnap, nurseSnap, vetSnap, verSnap, pricingSnap]) => {
      if (pharmSnap) {
        const allPharms = pharmSnap.docs.map(p => ({ id: p.id, ...p.data() }));
        state.pharmacies = allPharms;
        state.myPharmacyProfile = allPharms.find(p => p.userId === state.user.uid) || null;
        renderPharmacyApplyButton();
        renderPharmacies();
      }
      if (hospSnap) {
        state.hospitals = hospSnap.docs.map(h => ({ id: h.id, ...h.data() }));
        renderHospitals();
      }
      if (specSnap) {
        const dbSpecs = specSnap.docs.map(s => ({ id: s.id, ...s.data() }));
        state.medicalSpecialties = dbSpecs.length > 0 ? dbSpecs : buildDefaultSpecialtiesList();
        renderDocSpecialtyGroups();
      } else if (!state.medicalSpecialties?.length) {
        state.medicalSpecialties = buildDefaultSpecialtiesList();
        renderDocSpecialtyGroups();
      }
      if (ratingsSnap?.docs) {
        state.doctorRatings = ratingsSnap.docs.map(r => ({ id: r.id, ...r.data() }));
        renderDoctors();
      }
      if (spReqSnap) state.specialtyRequests = spReqSnap.docs.map(x => ({ id: x.id, ...x.data() }));
      if (srSnap) state.secretaryRequests = srSnap.docs.map(x => ({ id: x.id, ...x.data() }));
      if (nurseSnap?.docs) {
        state.nurses = nurseSnap.docs.map(x => ({ id: x.id, ...x.data() }));
        renderDoctors();
      }
      if (vetSnap?.docs) {
        state.vetClinics = vetSnap.docs.map(x => ({ id: x.id, ...x.data() }));
        renderDoctors();
      }
      if (pricingSnap && pricingSnap.exists()) {
        const pr = pricingSnap.data();
        state.platformFeeIqd = Math.max(0, parseInt(pr.platformFeeIqd, 10) || 0);
        state.showPlatformFeeBreakdown = Boolean(pr.showPlatformFeeBreakdown);
        renderDoctors();
      }
      if (verSnap && verSnap.exists()) {
        checkAppVersionData(verSnap.data());
      }
    }).catch(() => {});

  } catch (err) {
    showToast('تعذر تحديث البيانات: ' + (err.code || err.message), 'warn');
  }
  renderSecretaryDashboard();
  renderSecretaryRegBox();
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
  openModal('adFullscreenModal');
}


const THEME_KEY = 'halabik_theme_v1';

function applyTheme(mode) {
  const isDark = mode === 'dark';
  document.body.classList.toggle('dark-mode', isDark);
  const btn = document.getElementById('appThemeToggleBtn');
  if (btn) {
    btn.classList.toggle('is-on', isDark);
    btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
  }
  try { localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light'); } catch (_) {}
}

// === لغة التطبيق (العربية / الإنجليزية) ===
const LANG_KEY = 'halabik_lang_v1';
const I18N_MAP = {
  ar: {
    wallet: 'محفظتي',
    soon: 'قريباً',
    hala_vouchers: 'قسائم هلا كودي',
    app_language: 'لغة التطبيق',
    delegate_reg: 'تسجيل مندوب',
    delegate_panel: 'صفحة المندوب',
    app_mode: 'وضع التطبيق',
    wake_lock: 'سكون التطبيق'
  },
  en: {
    wallet: 'My Wallet',
    soon: 'Soon',
    hala_vouchers: 'Hala Code Vouchers',
    app_language: 'App Language',
    delegate_reg: 'Delegate Registration',
    delegate_panel: 'Delegate Panel',
    app_mode: 'Dark Mode',
    wake_lock: 'Keep Screen Awake'
  },
  ku: {
    wallet: 'جزدانەکەم',
    soon: 'بەمزوانە',
    hala_vouchers: 'کۆبۆنەکانی هەلا کۆدی',
    app_language: 'زمانی ئەپ',
    delegate_reg: 'تۆمارکردنی نوێنەر',
    delegate_panel: 'پەڕەی نوێنەر',
    app_mode: 'دۆخی تاریک',
    wake_lock: 'نەکوژانەوەی شاشە'
  }
};
function applyLanguage(lang) {
  const l = (lang === 'en' || lang === 'ku') ? lang : 'ar';
  state.lang = l;
  document.documentElement.lang = l;
  document.documentElement.dir = l === 'en' ? 'ltr' : 'rtl';
  const lbl = document.getElementById('currentLangLabel');
  if (lbl) lbl.textContent = l === 'en' ? 'English' : (l === 'ku' ? 'کوردی' : 'العربية');
  document.querySelectorAll('[data-i18n]').forEach(el => {
    const key = el.dataset.i18n;
    if (I18N_MAP[l]?.[key]) el.textContent = I18N_MAP[l][key];
  });
  document.querySelectorAll('[data-lang-pick]').forEach(b => {
    b.classList.toggle('active', b.dataset.langPick === l);
  });
  applyFullStaticTranslation(l);
  try { localStorage.setItem(LANG_KEY, l); } catch (_) {}
}
function initLanguageFromStorage() {
  let saved = 'ar';
  try { saved = localStorage.getItem(LANG_KEY) || 'ar'; } catch (_) {}
  applyLanguage(saved);
}

// === سكون التطبيق (منع انطفاء الشاشة - Screen Wake Lock API) ===
const WAKE_LOCK_KEY = 'halabik_wakelock_v1';
let wakeLockSentinel = null;
function updateWakeLockBtnUI(on) {
  const btn = document.getElementById('wakeLockToggleBtn');
  if (!btn) return;
  btn.classList.toggle('is-on', Boolean(on));
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
}
async function acquireWakeLockIfEnabled() {
  let enabled = false;
  try { enabled = localStorage.getItem(WAKE_LOCK_KEY) === '1'; } catch (_) {}
  updateWakeLockBtnUI(enabled);
  if (!enabled || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
  try {
    if (wakeLockSentinel) { try { await wakeLockSentinel.release(); } catch (_) {} }
    wakeLockSentinel = await navigator.wakeLock.request('screen');
    wakeLockSentinel.addEventListener('release', () => { wakeLockSentinel = null; });
  } catch (_) {}
}
async function toggleWakeLock() {
  let enabled = false;
  try { enabled = localStorage.getItem(WAKE_LOCK_KEY) === '1'; } catch (_) {}
  const next = !enabled;
  try { localStorage.setItem(WAKE_LOCK_KEY, next ? '1' : '0'); } catch (_) {}
  updateWakeLockBtnUI(next);
  if (next) {
    if (!('wakeLock' in navigator)) {
      showToast('متصفح هذا الجهاز لا يدعم منع انطفاء الشاشة تلقائياً', 'warn');
      return;
    }
    await acquireWakeLockIfEnabled();
    showToast('تم تفعيل سكون التطبيق — ستبقى الشاشة مضاءة أثناء استخدامك للتطبيق');
  } else {
    if (wakeLockSentinel) {
      try { await wakeLockSentinel.release(); } catch (_) {}
      wakeLockSentinel = null;
    }
    showToast('تم إيقاف ميزة سكون التطبيق');
  }
}

function initThemeFromStorage() {
  let saved = 'light';
  try { saved = localStorage.getItem(THEME_KEY) || 'light'; } catch (_) {}
  applyTheme(saved);
}

function updateRoleBottomNav() {
  const isDocOwner = Boolean(state.myDoctorProfile && state.myDoctorProfile.status === 'approved');
  const linkedSecDoc = state.doctors.find(d => d.status === 'approved' && d.secretaryUserId === state.user?.uid) || null;
  const isSec = Boolean(linkedSecDoc && !isDocOwner);

  const slotBtn = document.getElementById('navDoctorTab');
  const slotLbl = document.getElementById('navDoctorLabel');
  const slotIco = document.getElementById('navDoctorIco');
  const moreDocTitle = document.getElementById('moreDoctorRegTitle');
  const moreDocSub = document.getElementById('moreDoctorRegSub');
  if (moreDocTitle) moreDocTitle.textContent = isDocOwner ? 'ملفي الطبي' : 'تسجيل طبيب';
  if (moreDocSub) moreDocSub.textContent = isDocOwner ? 'إدارة بيانات العيادة والسكرتير' : 'الأطباء المميزون والاشتراك';

  if (slotBtn && slotLbl && slotIco) {
    if (isDocOwner || isSec) {
      slotBtn.classList.remove('hidden');
      slotBtn.dataset.tab = 'viewSecretary';
      slotLbl.textContent = 'السكرتير';
      slotIco.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2h6v2"/><line x1="9" y1="10" x2="15" y2="10"/><line x1="9" y1="14" x2="15" y2="14"/></svg>`;
      slotBtn.classList.toggle('active', slotBtn.dataset.tab === state.currentTab);
    } else {
      slotBtn.classList.add('hidden');
    }
  }
}

function isDoctorFavorite(doctorId) {
  return Array.isArray(state.favoriteDoctorIds) && state.favoriteDoctorIds.includes(doctorId);
}

async function toggleFavoriteDoctor(doctorId) {
  if (!state.user?.uid || !doctorId) return;
  const set = new Set(state.favoriteDoctorIds || []);
  let added = false;
  if (set.has(doctorId)) {
    set.delete(doctorId);
  } else {
    set.add(doctorId);
    added = true;
  }
  state.favoriteDoctorIds = Array.from(set);
  try {
    await updateDoc(doc(db, 'users', state.user.uid), { favoriteDoctorIds: state.favoriteDoctorIds });
  } catch (_) {}
  showToast(added ? 'تمت إضافة الطبيب إلى المفضلة' : 'تمت إزالة الطبيب من المفضلة');
  renderDoctors();
  renderFavorites();
}

function renderFavorites() {
  const el = document.getElementById('favoritesList');
  const badge = document.getElementById('favoritesCountBadge');
  if (!el) return;
  const favDocs = state.doctors.filter(d => d.status === 'approved' && d.isActive === true && isDoctorFavorite(d.id));
  if (badge) badge.textContent = `${favDocs.length} أطباء`;
  if (favDocs.length === 0) {
    el.innerHTML = `<div class="card-box" style="text-align:center;">لا يوجد أطباء في المفضلة حالياً. اضغط على أيقونة القلب بجانب أي طبيب لإضافته هنا.</div>`;
    return;
  }
  el.innerHTML = favDocs.map(d => buildDoctorCardHtml(d)).join('');
  bindDoctorCardEvents(el);
}

function buildDoctorCardHtml(d) {
  const adminFlag = isAdminUser();
  const initials = (d.name || 'ط').replace('د.', '').trim().slice(0, 2);
  const avatarHtml = d.photoUrl ? `<img src="${escapeHtml(d.photoUrl)}" alt="${escapeHtml(d.name)}" />` : escapeHtml(initials);
  const isClosed = d.isOpenNow === false;
  const isPaused = d.isPaused === true;
  const isDelayed = d.isDelayed === true;
  const isCrossGov = Boolean(state.user?.gov && d.gov !== state.user.gov);
  const hasPendingBooking = state.bookings.some(b => b.doctorId === d.id && b.status === 'pending');

  const hasActiveSecretary = Boolean(d.secretaryUserId);
  let btnClass = 'btn-book';
  let btnText = isCrossGov ? 'حجز موعد' : 'حجز';
  let btnDisabled = '';
  if (!hasActiveSecretary) {
    btnClass = 'btn-book waiting';
    btnText = 'لا يمكن الحجز';
    btnDisabled = 'disabled';
  } else if (hasPendingBooking) {
    btnClass = 'btn-book waiting';
    btnText = 'انتظر موافقة السكرتير';
    btnDisabled = 'disabled';
  } else if (isPaused) {
    btnClass = 'btn-book waiting';
    btnText = 'الحجز متوقف مؤقتاً';
    btnDisabled = 'disabled';
  } else if (!isCrossGov && isClosed) {
    btnClass = 'btn-book tomorrow';
    btnText = 'حجز ليوم غد';
  }

  const vipFlag = isVipActive(d);
  const favFlag = isDoctorFavorite(d.id);

  return `
    <article class="doc-card ${vipFlag ? 'vip-card' : ''}">
      <div class="doc-top">
        <div class="doc-avatar">${avatarHtml}</div>
        <div class="doc-info">
          <div class="doc-name-row">
            <h3>${escapeHtml(getDoctorDisplayName(d))}</h3>
            ${vipFlag ? `<span class="vip-badge">VIP ★</span>` : ''}
          </div>
          <div style="font-size:13px; font-weight:800; color:#7a0e2b; margin:2px 0;">${escapeHtml(d.clinic)}</div>
          <div class="doc-spec">${escapeHtml(d.specialty)}${d.subSpecialtyNames ? ` — ${escapeHtml(d.subSpecialtyNames)}` : ''}</div>
          <div style="display:flex; flex-wrap:wrap; align-items:center; gap:5px; margin-top:4px;">
            <span class="status-pill ${isClosed ? 'closed' : 'open'}">
              ${isClosed ? 'العيادة مغلقة' : 'العيادة مفتوحة'}
            </span>
            <button type="button" class="doc-rating-row js-rate-doc" data-rate-doc-id="${escapeHtml(d.id)}" title="تقييم الطبيب (للمراجعين الفعليين فقط)">
              <span class="star-ico">★</span>
              <span>${getDoctorRatingStats(d.id).avgText}</span>
              <span>(${getDoctorRatingStats(d.id).count})</span>
            </button>
            ${isPaused ? `<span class="status-pill pending">تم إيقاف استقبال الحجوزات مؤقتاً</span>` : ''}
            ${isDelayed ? `<span class="status-pill closed">الطبيب متأخر عن موعده</span>` : ''}
          </div>
        </div>
      </div>
      <div class="doc-details">
        ${formatScheduleHtml(d.openTime, d.closeTime, d.workDays)}
        <div>📍 العنوان: ${escapeHtml(d.gov)} - ${escapeHtml(d.district)} - ${escapeHtml(d.neighborhood)}</div>
        ${!isCrossGov && d.phone ? `<div>📞 للتواصل مع العيادة: <strong dir="ltr">${escapeHtml(d.phone)}</strong></div>` : ''}
        ${vipFlag && (d.lat || d.location) ? `<div style="margin-top:6px;">${renderMapActionButtons(d, d.clinic || d.name, true)}</div>` : ''}
      </div>
      <div class="doc-footer">
        <div><span class="hint-text" style="margin:0;">الكشفية</span><div class="fee-val">${getFinalBookingFee(d.fee).toLocaleString()} د.ع</div></div>
        <div style="display:flex; align-items:center; gap:6px;">
          ${adminFlag ? `<span class="admin-count-badge" title="حجوزات المقاعد">${d.approvedCount || 0}</span>` : ''}
          <button type="button" class="fav-heart-btn js-fav-doc ${favFlag ? 'active' : ''}" data-fav-doc-id="${escapeHtml(d.id)}" aria-label="إضافة إلى المفضلة">${favFlag ? '♥' : '♡'}</button>
          <button type="button" data-book-id="${escapeHtml(d.id)}" data-mode="${isCrossGov ? 'appointment' : 'bus'}" class="${btnClass}" ${btnDisabled}>${btnText}</button>
        </div>
      </div>
    </article>
  `;
}

function bindDoctorCardEvents(container) {
  container.querySelectorAll('.btn-book:not(:disabled)').forEach(btn => {
    btn.addEventListener('click', () => openBookingModal(btn.dataset.bookId, btn.dataset.mode || 'bus'));
  });
  container.querySelectorAll('.js-fav-doc').forEach(btn => {
    btn.addEventListener('click', () => toggleFavoriteDoctor(btn.dataset.favDocId));
  });
  container.querySelectorAll('.js-rate-doc').forEach(btn => {
    btn.addEventListener('click', () => openRateDoctorModal(btn.dataset.rateDocId));
  });
}

const SPEC_ICONS = {
  'الكل': `<svg viewBox="0 0 24 24" fill="currentColor"><rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/></svg>`,
  'الطب البيطري': `<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="7" cy="8" r="2"/><circle cx="12" cy="5.5" r="2"/><circle cx="17" cy="8" r="2"/><circle cx="5.5" cy="12.5" r="1.7"/><path d="M12 11c-3.1 0-5.5 2.4-5.5 5 0 1.8 1.3 3 3.2 3 1 0 1.7-.4 2.3-.4s1.3.4 2.3.4c1.9 0 3.2-1.2 3.2-3 0-2.6-2.4-5-5.5-5z"/></svg>`,
  'التمريض': `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 14l2.5-6h11L20 14a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3z"/><rect x="11" y="9.5" width="2" height="5" fill="#fffef9"/><rect x="9.5" y="11" width="5" height="2" fill="#fffef9"/></svg>`,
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

const HOME_SPECIALTY_GROUPS = {
  'باطنية': ['باطنية', 'الطب الباطني', 'الطب العام', 'طب الأسرة', 'أمراض الصدر والجهاز التنفسي', 'أمراض الكلى', 'أمراض الجهاز الهضمي والكبد', 'الغدد الصماء والسكري', 'أمراض الدم', 'أمراض الروماتيزم والمفاصل', 'الأمراض المعدية', 'main_1', 'main_2', 'main_3', 'main_5', 'main_6', 'main_7', 'main_8', 'main_9', 'main_10', 'main_11'],
  'أطفال': ['أطفال', 'طب الأطفال', 'طب حديثي الولادة والخدج', 'جراحة الأطفال', 'main_13', 'main_14', 'main_29'],
  'أسنان': ['أسنان', 'طب وجراحة الأسنان', 'جراحة الوجه والفكين', 'main_31', 'main_30'],
  'جلدية': ['جلدية', 'الأمراض الجلدية', 'جراحة التجميل والترميم', 'main_24', 'main_26'],
  'قلبية': ['قلبية', 'أمراض القلب', 'جراحة القلب والصدر', 'جراحة الأوعية الدموية', 'main_4', 'main_27', 'main_28'],
  'عيون': ['عيون', 'طب وجراحة العيون', 'main_23']
};

function matchesHomeSpecialtyChip(d, activeChip) {
  if (!activeChip || activeChip === 'الكل') return true;
  const targets = HOME_SPECIALTY_GROUPS[activeChip] || [activeChip];
  if (targets.includes(d.specialty) || targets.includes(d.mainSpecialtyId)) return true;
  if (Array.isArray(d.specialties)) {
    return d.specialties.some(sp => targets.includes(sp.mainSpecialtyId) || targets.includes(sp.mainSpecialtyName));
  }
  return false;
}


let activeFeaturedDoc = null;

function isFeaturedDoctorActive(d) {
  return Boolean(d && d.status === 'approved' && d.planType === 'featured');
}
let lastFeaturedRenderSig = '';
function renderFeaturedDoctorsCarousel(list) {
  const wrap = document.getElementById('featuredDoctorsCarouselWrap');
  const track = document.getElementById('featuredDoctorsTrack');
  if (!wrap || !track) return;
  const featured = (list || []).filter(d => isFeaturedDoctorActive(d));
  const sig = featured.map(d => `${d.id}:${d.updatedAt?.seconds || ''}`).join('|');
  if (sig === lastFeaturedRenderSig && track.children.length > 0 && featured.length > 0) return;
  lastFeaturedRenderSig = sig;
  if (!featured.length) {
    wrap.classList.add('hidden');
    track.innerHTML = '';
    return;
  }
  wrap.classList.remove('hidden');
  const buildItem = d => {
    const imgSrc = d.photoUrl || 'icon-192.png';
    const dName = getDoctorDisplayName(d);
    return `<button type="button" class="featured-doc-item" data-fdoc-id="${escapeHtml(d.id)}">
      <div class="featured-doc-ring">
        <img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(dName)}" />
        <span class="featured-doc-mini-star" aria-hidden="true">★</span>
      </div>
      <span class="featured-doc-name">${escapeHtml(dName)}</span>
    </button>`;
  };
  const shouldAnimate = featured.length >= 3;
  track.classList.toggle('is-animating', shouldAnimate);
  track.innerHTML = shouldAnimate
    ? featured.map(buildItem).join('') + featured.map(buildItem).join('')
    : featured.map(buildItem).join('');
  track.querySelectorAll('.featured-doc-item').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = state.doctors.find(x => x.id === btn.dataset.fdocId);
      if (target) openFeaturedDoctorProfile(target);
    });
  });
}

function openFeaturedDoctorProfile(d) {
  activeFeaturedDoc = d;
  const body = document.getElementById('featuredProfileBody');
  if (!body) return;
  const dName = getDoctorDisplayName(d);
  const rawPhone = String(d.phone || '').replace(/[^0-9+]/g, '');
  const waPhone = rawPhone.startsWith('0') ? '964' + rawPhone.slice(1) : rawPhone.replace(/^\+/, '');
  const telHref = rawPhone ? `tel:${rawPhone}` : '';
  const waHref = waPhone ? `https://wa.me/${waPhone}` : '';
  const mapUrl = (d.lat && d.lng)
    ? `https://www.google.com/maps?q=${d.lat},${d.lng}`
    : (d.location ? (String(d.location).startsWith('http') ? d.location : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(d.location)}`) : '');
  const badgeSvg = `<span class="verified-blue-badge" title="طبيب مميز موثق"><svg viewBox="0 0 24 24" width="20" height="20"><circle cx="12" cy="12" r="10" fill="#1d9bf0"/><path d="M8 12.5l2.6 2.6L16.5 9.2" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`;

  body.innerHTML = `
    <div class="featured-profile-hero">
      <div class="featured-profile-ring">
        <img src="${escapeHtml(d.photoUrl || 'icon-192.png')}" alt="${escapeHtml(dName)}" />
      </div>
      <div class="featured-profile-name-row">
        <h4 class="featured-profile-name">${escapeHtml(dName)}</h4>
        ${badgeSvg}
      </div>
      <div style="font-size:13px; color:#7a0e2b; font-weight:700; margin-top:4px;">${escapeHtml(d.specialty || '')}${d.subSpecialtyNames ? ' — ' + escapeHtml(d.subSpecialtyNames) : ''}</div>
      <div style="font-size:12.5px; opacity:0.85; margin-top:3px;">${escapeHtml(d.clinic || '')} • ${escapeHtml(d.gov || '')}${d.district ? ' - ' + escapeHtml(d.district) : ''}</div>
    </div>

    ${d.bio ? `<div class="featured-bio-box"><strong style="display:block; margin-bottom:4px; color:#7a0e2b;">السيرة الذاتية</strong>${escapeHtml(d.bio)}</div>` : ''}

    ${formatScheduleHtml(d.openTime, d.closeTime, d.workDays)}

    <div class="featured-contact-row">
      ${waHref ? `<a href="${escapeHtml(waHref)}" target="_blank" rel="noopener" class="btn-fp-whatsapp">واتساب</a>` : ''}
      ${telHref ? `<a href="${escapeHtml(telHref)}" class="btn-fp-call">اتصال • ${escapeHtml(rawPhone)}</a>` : ''}
    </div>

    ${d.secretaryUserId ? `<button id="fpFreeHalaCallBtn" type="button" class="btn-book full-w" style="margin-bottom:8px;">الاتصال بسكرتير العيادة - مجاناً</button>` : ''}

    <div class="fp-loc-capsule">
      <button id="fpShareLocBtn" type="button" class="fp-loc-share-circle" aria-label="مشاركة الموقع">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="#fae7ba" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="2.8" fill="#fae7ba"/><circle cx="6" cy="12" r="2.8" fill="#fae7ba"/><circle cx="18" cy="19" r="2.8" fill="#fae7ba"/><line x1="8.6" y1="10.7" x2="15.4" y2="6.3"/><line x1="8.6" y1="13.3" x2="15.4" y2="17.7"/></svg>
        <span>مشاركة<br/>الموقع</span>
      </button>
      <a href="${escapeHtml(mapUrl || '#')}" ${mapUrl ? 'target="_blank" rel="noopener"' : ''} class="fp-loc-map-area">
        <span>الموقع على<br/>الخريطة</span>
        <svg viewBox="0 0 48 48" width="44" height="44" aria-hidden="true">
          <path d="M4 34 L16 28 L32 34 L44 28 L44 40 L32 46 L16 40 L4 46 Z" fill="#fffaf0" stroke="#b8871c" stroke-width="2"/>
          <path d="M16 28 L16 40 M32 34 L32 46" stroke="#d4a437" stroke-width="1.5"/>
          <ellipse cx="24" cy="36" rx="7" ry="2.8" fill="none" stroke="#7a0e2b" stroke-width="2"/>
          <path d="M24 4 C17.4 4 12 9.4 12 16 C12 24.5 24 35 24 35 C24 35 36 24.5 36 16 C36 9.4 30.6 4 24 4 Z" fill="#7a0e2b" stroke="#fffaf0" stroke-width="1.5"/>
          <circle cx="24" cy="15.5" r="4.5" fill="#fffaf0"/>
        </svg>
      </a>
    </div>

    <button id="fpBookBtn" type="button" class="btn-primary full-w" style="margin-top:6px;">حجز موعد عند الطبيب</button>
    <button id="fpReportIssueBtn" type="button" class="btn-report-issue">للإبلاغ عن مشكلة</button>
  `;

  document.getElementById('fpFreeHalaCallBtn')?.addEventListener('click', () => startPatientCallByDoctor(d));
  document.getElementById('fpShareLocBtn')?.addEventListener('click', async () => {
    const shareText = `${dName} — ${d.clinic || ''} ${mapUrl || ''}`.trim();
    if (navigator.share) {
      navigator.share({ title: dName, text: shareText, url: mapUrl || undefined }).catch(() => {});
    } else if (navigator.clipboard) {
      await navigator.clipboard.writeText(shareText).catch(() => {});
      showToast('تم نسخ موقع العيادة للمشاركة');
    }
  });
  document.getElementById('fpBookBtn')?.addEventListener('click', () => {
    closeModal('featuredDoctorProfileModal');
    if (typeof openBookingModal === 'function') openBookingModal(d.id, 'bus');
  });
  document.getElementById('fpReportIssueBtn')?.addEventListener('click', () => {
    openDoctorIssueModal(d);
  });

  openModal('featuredDoctorProfileModal');
}

function openDoctorIssueModal(d) {
  activeFeaturedDoc = d;
  const box = document.getElementById('issueDocNameBox');
  if (box) box.textContent = getDoctorDisplayName(d);
  const det = document.getElementById('issueDetailsInput');
  if (det) det.value = '';
  openModal('doctorIssueModal');
}

function renderDoctors() {
  document.getElementById('activeGovTitle').textContent = (state.activeGov === 'البصرة' && state.activeDistrict && state.activeDistrict !== 'الكل') ? `${state.activeGov} — ${state.activeDistrict}` : state.activeGov;
  document.getElementById('govLabelCount').textContent = state.activeGov;
  document.getElementById('pharmGovLabel').textContent = state.activeGov;

  const q = state.searchQuery.trim().toLowerCase();
  const el = document.getElementById('doctorsList');
  const headingPrefix = document.getElementById('homeListHeadingPrefix');

  // تحديث العنوان ديناميكياً حسب القسم المختار
  if (headingPrefix) {
    if (state.activeSpecialty === 'الطب البيطري') headingPrefix.textContent = 'الطب البيطري محافظة';
    else if (state.activeSpecialty === 'التمريض') headingPrefix.textContent = 'التمريض محافظة';
    else headingPrefix.textContent = 'أطباء محافظة';
  }

  // عند اختيار أيقونة "الطب البيطري": عرض العيادات البيطرية المعتمدة حصرياً
  if (state.activeSpecialty === 'الطب البيطري') {
    const vetList = (state.vetClinics || [])
      .filter(v => v.status === 'approved' && v.isActive !== false)
      .filter(v => v.gov === state.activeGov)
      .filter(v => matchesSelectedDistrict(v, state.activeDistrict))
      .filter(v => !q || (v.name || '').toLowerCase().includes(q) || (v.ownerName || '').toLowerCase().includes(q) || (v.vetSpecialty || '').toLowerCase().includes(q) || (v.district || '').toLowerCase().includes(q));
    if (vetList.length === 0) {
      el.innerHTML = `<div class="empty-lux-card"><div>لا توجد عيادات بيطرية معتمدة في ${escapeHtml(state.activeGov)} حالياً.</div></div>`;
      return;
    }
    el.innerHTML = vetList.map(v => buildVetCardHtml(v)).join('');
    return;
  }

  // عند اختيار أيقونة "التمريض": عرض الممرضين المعتمدين حصرياً
  if (state.activeSpecialty === 'التمريض') {
    const nurseList = (state.nurses || [])
      .filter(n => n.status === 'approved' && n.isActive !== false)
      .filter(n => n.gov === state.activeGov)
      .filter(n => matchesSelectedDistrict(n, state.activeDistrict))
      .filter(n => !q || (n.name || '').toLowerCase().includes(q) || (n.nurseService || '').toLowerCase().includes(q) || (n.district || '').toLowerCase().includes(q));
    if (nurseList.length === 0) {
      el.innerHTML = `<div class="empty-lux-card"><div>لا يوجد ممرضون معتمدون في ${escapeHtml(state.activeGov)} حالياً.</div></div>`;
      return;
    }
    el.innerHTML = nurseList.map(n => buildNurseCardHtml(n)).join('');
    return;
  }

  const allGovApproved = state.doctors
    .filter(d => d.status === 'approved' && d.isActive === true)
    .filter(d => d.gov === state.activeGov)
    .filter(d => matchesSelectedDistrict(d, state.activeDistrict))
    .filter(d => matchesHomeSpecialtyChip(d, state.activeSpecialty))
    .filter(d => !q || (d.name || '').toLowerCase().includes(q) || (d.clinic || '').toLowerCase().includes(q) || (d.district || '').toLowerCase().includes(q) || (d.specialty || '').toLowerCase().includes(q) || (d.subSpecialtyNames || '').toLowerCase().includes(q));

  // عرض الأطباء المميزين داخل الشريط المتحرك المخصص لهم فقط، وإخفاؤهم من قائمة "الكل"
  renderFeaturedDoctorsCarousel(allGovApproved);
  const approvedList = (state.activeSpecialty === 'الكل')
    ? allGovApproved.filter(d => !isFeaturedDoctorActive(d))
    : allGovApproved;
  const approvedNurses = [];

  if (approvedList.length === 0) {
    el.innerHTML = `
      <div class="empty-lux-card">
        <div>لا يوجد أطباء معتمدون بهذا الاختصاص في محافظة ${escapeHtml(state.activeGov)} حالياً.</div>
      </div>
      <div class="empty-lux-wave" aria-hidden="true">
        <svg viewBox="0 0 360 150" width="100%" height="140" preserveAspectRatio="none">
          <defs>
            <linearGradient id="luxEm" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#4a071a"/>
              <stop offset="100%" stop-color="#8e1233"/>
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
          <rect x="174" y="42" width="12" height="30" rx="3" fill="#7a0e2b"/>
          <rect x="165" y="51" width="30" height="12" rx="3" fill="#7a0e2b"/>
        </svg>
      </div>
    `;
    return;
  }

  const vipList = approvedList.filter(d => isVipActive(d));
  const regularList = approvedList.filter(d => !isVipActive(d));
  const orderedList = [...vipList, ...regularList];

  el.innerHTML = orderedList.map(d => buildDoctorCardHtml(d)).join('') + approvedNurses.map(n => buildNurseCardHtml(n)).join('');
  bindDoctorCardEvents(el);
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
      <strong style="color:#7a0e2b; font-size:13px;">إدارة صيدليتي: ${mp.name}</strong>
      <span class="status-pill ${isOpen ? 'open' : 'closed'}">${isOpen ? 'مفتوحة الآن' : 'مغلقة الآن'}</span>
    </div>
    <p class="hint-text" style="margin-bottom:8px;">تغيير حالة الوقت للصيدلية من قبلك فقط</p>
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
          ${formatScheduleHtml(p.openTime, p.closeTime, p.workDays)}
        </div>
        <div class="doc-footer" style="flex-wrap:wrap; gap:8px;">
          ${renderMapActionButtons(p, p.name, false)}
        </div>
      </article>
    `;
  }).join('');
}

function requestUserLocationForHospitals(silent = false) {
  if (!navigator.geolocation) {
    if (!silent) showToast('المتصفح لا يدعم تحديد الموقع تلقائياً', 'error');
    return;
  }
  if (!silent) showToast('جاري تحديد موقعك الجغرافي...');
  navigator.geolocation.getCurrentPosition(pos => {
    state.userCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
    if (!silent) showToast('تم تحديث موقعك وترتيب المستشفيات الأقرب إليك');
    renderHospitals();
  }, () => {
    if (!silent) showToast('يرجى تفعيل الموقع (GPS) لعرض المستشفيات القريبة منك', 'warn');
  }, { enableHighAccuracy: true, timeout: 10000 });
}

function renderHospitals() {
  const el = document.getElementById('hospitalsList');
  if (!el) return;
  const q = (document.getElementById('searchHospitalInput')?.value || '').trim().toLowerCase();
  let list = state.hospitals
    .filter(h => h.isActive !== false)
    .filter(h =>
      !q ||
      (h.name || '').toLowerCase().includes(q) ||
      (h.district || '').toLowerCase().includes(q) ||
      (h.subdistrict || '').toLowerCase().includes(q)
    );

  if (state.userCoords) {
    list = list.map(h => {
      const dist = (typeof h.lat === 'number' && typeof h.lng === 'number')
        ? calcDistanceKm(state.userCoords.lat, state.userCoords.lng, h.lat, h.lng)
        : 99999;
      return { ...h, _distKm: dist };
    }).sort((a, b) => a._distKm - b._distKm);
  }

  const gpsNotice = !state.userCoords
    ? `<div class="card-box" style="text-align:center; padding:12px;">
         <p class="hint-text" style="margin:0 0 8px;">فعّل الموقع الجغرافي لعرض المستشفيات الأقرب إلى موقعك الحالي.</p>
         <button id="inlineDetectHospGpsBtn" type="button" class="btn-gold" style="padding:7px 14px; font-size:12px;">📍 تحديد موقعي الجغرافي</button>
       </div>`
    : '';

  if (list.length === 0) {
    el.innerHTML = gpsNotice + `<div class="card-box" style="text-align:center;">لا توجد مستشفيات منشورة حالياً.</div>`;
    document.getElementById('inlineDetectHospGpsBtn')?.addEventListener('click', () => requestUserLocationForHospitals(false));
    return;
  }

  el.innerHTML = gpsNotice + list.map(h => `
    <article class="doc-card">
      <div class="doc-name-row">
        <h3>${h.name}</h3>
        ${typeof h._distKm === 'number' && h._distKm < 9000
          ? `<span class="status-pill open">يبعد ${h._distKm < 1 ? `${Math.round(h._distKm * 1000)} م` : `${h._distKm.toFixed(1)} كم`}</span>`
          : ''}
      </div>
      <div class="doc-details">
        <div>📍 القضاء: <strong>${h.district || '-'}</strong> • الناحية: <strong>${h.subdistrict || '-'}</strong></div>
      </div>
      <div style="margin-top:8px;">
        ${renderMapActionButtons(h, h.name, true)}
      </div>
    </article>
  `).join('');

  document.getElementById('inlineDetectHospGpsBtn')?.addEventListener('click', () => requestUserLocationForHospitals(false));
}
function openBookingModal(docId, mode = 'bus') {
  const docObj = state.doctors.find(d => d.id === docId);
  if (!docObj) return;
  const hasPending = state.bookings.some(b => b.doctorId === docId && b.status === 'pending');
  if (hasPending) {
    showToast('لديك طلب حجز قيد انتظار موافقة السكرتير لهذا الطبيب', 'warn');
    return;
  }

  state.selectedDocForBook = docObj;
  state.bookingMode = mode === 'appointment' ? 'appointment' : 'bus';
  const isApp = state.bookingMode === 'appointment';
  const isClosed = docObj.isOpenNow === false;

  document.getElementById('bookDayGroup').classList.toggle('hidden', isApp);
  document.getElementById('bookPhoneGroup').classList.toggle('hidden', !isApp);
  document.getElementById('cashPayOptionLabel').classList.toggle('hidden', isApp);

  const superQiRadio = document.getElementById('superQiPayRadio') || document.querySelector('input[name="payMethod"][value="superqi"]');
  const cashRadio = document.getElementById('cashPayRadio') || document.querySelector('input[name="payMethod"][value="cash_clinic"]');
  if (superQiRadio) {
    superQiRadio.disabled = true;
    superQiRadio.checked = false;
  }
  if (cashRadio) cashRadio.checked = !isApp;
  const confirmBookBtn = document.getElementById('confirmBookBtn');
  if (confirmBookBtn) {
    confirmBookBtn.disabled = isApp;
    confirmBookBtn.textContent = isApp ? 'الدفع عبر سوبر كي (SuperQi) – قريباً' : 'إرسال طلب الحجز';
  }

  const phoneInp = document.getElementById('bookPatientPhoneInput');
  if (phoneInp) phoneInp.value = isApp ? (state.user?.phone || '') : '';

  if (!isApp) {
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
  }

  const docDisplayName = getDoctorDisplayName(docObj);
  const docInitials = (docObj.name || 'ط').replace('د.', '').trim().slice(0, 2);
  const docAvatarHtml = docObj.photoUrl ? `<img src="${docObj.photoUrl}" alt="${docDisplayName}" />` : docInitials;
  const vipFlag = isVipActive(docObj);
  const isCrossGov = Boolean(state.user?.gov && docObj.gov !== state.user.gov);
  document.getElementById('bookDocSummary').innerHTML = `
    <div class="doc-top" style="margin-bottom:8px;">
      <div class="doc-avatar">${docAvatarHtml}</div>
      <div class="doc-info">
        <div class="doc-name-row">
          <strong style="font-size:14px; color:#7a0e2b;">${docDisplayName}</strong>
          ${vipFlag ? `<span class="vip-badge">VIP ★</span>` : ''}
        </div>
        <div style="font-size:12px; font-weight:800; color:#5c0920; margin:2px 0;">${docObj.clinic}</div>
        <div class="doc-spec">${docObj.specialty}${docObj.subSpecialtyNames ? ` — ${docObj.subSpecialtyNames}` : ''}</div>
        <span class="status-pill ${isClosed ? 'closed' : 'open'}" style="margin-top:4px;">${isClosed ? 'العيادة مغلقة' : 'العيادة مفتوحة'}</span>
      </div>
    </div>
    <div style="font-size:12px; color:#334155; line-height:1.75; border-top:1px solid #e2e8f0; padding-top:6px;">
      <div>🕒 أوقات الدوام: <strong>${docObj.openTime} – ${docObj.closeTime}</strong></div>
      <div>📍 العنوان: <strong>${docObj.gov} - ${docObj.district} - ${docObj.neighborhood}</strong></div>
      ${!isCrossGov && docObj.phone ? `<div>📞 للتواصل مع العيادة: <strong dir="ltr">${docObj.phone}</strong></div>` : ''}
      ${isApp ? `<div>📌 نوع الحجز: <strong>حجز موعد من محافظة ${state.user?.gov || '-'} (الدفع عبر سوبر كي حصراً – قريباً)</strong></div>` : ''}
      <div>💳 الكشفية: <strong>${getFinalBookingFee(docObj.fee).toLocaleString()} د.ع</strong>${state.showPlatformFeeBreakdown && state.platformFeeIqd > 0 ? ` <span class="hint-text">(تشمل رسوم الخدمة ${state.platformFeeIqd.toLocaleString()} د.ع)</span>` : ''}</div>
    </div>
  `;
  const fnInput = document.getElementById('bookPatientFullName');
  if (fnInput) fnInput.value = '';
  const halaBox = document.getElementById('bookHalaCallBox');
  const halaBtn = document.getElementById('bookCallSecBtn');
  const halaHint = document.getElementById('bookHalaCallHint');
  const hasSec = Boolean(docObj.secretaryUserId);
  if (halaBox && halaBtn && halaHint) {
    halaBtn.disabled = !hasSec;
    halaBtn.style.opacity = hasSec ? '1' : '0.55';
    halaHint.textContent = hasSec
      ? 'خدمة اتصال مجاناً'
      : 'لا يوجد سكرتير مرتبط بهذه العيادة حالياً لإجراء مكالمة صوتية.';
  }
  openModal('bookingModal');
}

function renderBookings() {
  const visibleBookings = state.bookings.filter(b => b.clearedByPatient !== true);
  document.getElementById('bookingsCountBadge').textContent = `${visibleBookings.length} حجوزات`;
  const clearBtn = document.getElementById('clearPatientBookingsBtn');
  if (clearBtn) clearBtn.classList.toggle('hidden', visibleBookings.length === 0);
  const el = document.getElementById('bookingsList');
  if (visibleBookings.length === 0) {
    el.innerHTML = `<div class="card-box" style="text-align:center;">لا توجد حجوزات مسجلة حتى الآن.</div>`;
    return;
  }

  el.innerHTML = visibleBookings.map(b => {
    const docObj = state.doctors.find(d => d.id === b.doctorId);
    const isApp = b.bookingType === 'appointment';
    let statusClass = 'open';
    let statusText = isApp ? 'تم تأكيد الموعد' : `تمت الموافقة على حجزك، رقم الباص الخاص بك هو ${b.queueNumber}`;
    if (b.status === 'pending') {
      statusClass = 'pending';
      statusText = isApp ? 'بانتظار تحديد الموعد من السكرتير' : 'انتظر موافقة السكرتير';
    }

    return `
      <div class="doc-card">
        <div class="doc-name-row">
          <strong>${isApp ? 'حجز موعد (محافظة أخرى)' : (b.queueNumber ? `رقم الباص #${b.queueNumber}` : 'بانتظار تحديد رقم الباص')}</strong>
          <span class="status-pill ${statusClass}">${statusText}</span>
        </div>
        <div><strong>${escapeHtml(b.doctorName)}</strong> — ${escapeHtml(b.clinic)} ${!isApp ? `(${escapeHtml(b.day)}${b.targetDate ? ` • ${escapeHtml(b.targetDate)}` : ''})` : ''}</div>
        ${b.patientFullName ? `<div class="hint-text" style="margin:0;">اسم المراجع: <strong>${escapeHtml(b.patientFullName)}</strong></div>` : ''}
        ${b.e2eePayload ? `<div class="hint-text" data-e2ee-bk-id="${escapeHtml(b.id)}" style="margin:2px 0; font-size:11.5px; font-weight:700;">🔒 جاري فك تشفير الملاحظة الطبية...</div>` : ''}
        ${isApp && b.status === 'approved' ? `
          <div class="summary-box" style="padding:10px;">
            <strong>تفاصيل الموعد المؤكد:</strong><br/>
            📅 تاريخ الحضور: <strong>${b.appointmentDate || '-'}</strong><br/>
            🕒 الوقت المحدد: <strong>${b.appointmentTime || '-'}</strong>
          </div>
        ` : ''}

        <div>${getPaymentLabelHtml(b)}</div>
        <div class="time-meta">
          <div>📅 وقت إرسال الطلب: ${formatDateTime(b.createdAt)}</div>
          ${b.approvedAt ? `<div>✅ وقت الموافقة: ${formatDateTime(b.approvedAt)}</div>` : ''}
        </div>
        ${b.status === 'approved' && docObj?.isDelayed ? `<div style="background:#fee2e2; color:#b91c1c; padding:6px 10px; border-radius:8px; font-size:11px; font-weight:700;">تنبيه: الطبيب متأخر عن موعده</div>` : ''}
        ${b.status === 'approved' && docObj?.isPaused ? `<div style="background:#fef3c7; color:#b45309; padding:6px 10px; border-radius:8px; font-size:11px; font-weight:700;">تنبيه: تم إيقاف استقبال الحجوزات الجديدة مؤقتاً</div>` : ''}
      </div>
    `;
  }).join('');
  hydrateEncryptedNoteBlocks(el);
}

function getActiveMainSpecialties() {
  return state.medicalSpecialties
    .filter(s => s.type === 'main' && s.isActive !== false)
    .sort((a, b) => (a.sortOrder || 999) - (b.sortOrder || 999));
}

function getActiveSubSpecialties(mainId) {
  if (!mainId) return [];
  return state.medicalSpecialties
    .filter(s => s.type === 'sub' && s.parentId === mainId && s.isActive !== false)
    .sort((a, b) => (a.sortOrder || 999) - (b.sortOrder || 999));
}

function matchesSpecialtyQuery(spec, rawQuery) {
  const q = normalizeArabic(rawQuery);
  if (!q) return true;
  if (normalizeArabic(spec.nameAr).includes(q)) return true;
  const kws = Array.isArray(spec.searchKeywords) ? spec.searchKeywords : [];
  return kws.some(k => normalizeArabic(k).includes(q));
}

function openSpecRequestModal(type = 'main', parentId = '', prefillName = '') {
  const typeEl = document.getElementById('reqSpecTypeInput');
  const parentGroup = document.getElementById('reqSpecParentGroup');
  const parentSel = document.getElementById('reqSpecParentInput');
  const nameEl = document.getElementById('reqSpecNameInput');
  if (!typeEl || !parentSel) return;

  const mains = getActiveMainSpecialties();
  parentSel.innerHTML = mains.map(m => `<option value="${m.specialtyId}">${m.nameAr}</option>`).join('');
  typeEl.value = type;
  if (parentId) parentSel.value = parentId;
  parentGroup.classList.toggle('hidden', type !== 'sub');
  nameEl.value = prefillName || '';
  openModal('specRequestModal');
}

function renderDocSpecialtyGroups() {
  const container = document.getElementById('docSpecialtiesContainer');
  if (!container) return;
  if (state.medicalSpecialties.length === 0) {
    state.medicalSpecialties = buildDefaultSpecialtiesList();
  }
  const mains = getActiveMainSpecialties();

  container.innerHTML = state.docSpecialtyGroups.map((grp, idx) => {
    const selMain = mains.find(m => m.specialtyId === grp.mainSpecialtyId);
    const filteredMains = mains.filter(m => matchesSpecialtyQuery(m, grp.mainQuery));
    const subs = getActiveSubSpecialties(grp.mainSpecialtyId);
    const filteredSubs = subs.filter(s => matchesSpecialtyQuery(s, grp.subQuery));
    const chosenSubs = subs.filter(s => grp.subSpecialtyIds.includes(s.specialtyId));

    return `
      <div class="spec-group-card" data-grp-idx="${idx}">
        <div class="spec-group-head">
          <span>${idx === 0 ? 'التخصص الأساسي' : `تخصص إضافي #${idx + 1}`}</span>
          ${idx > 0 ? `<button type="button" class="btn-danger-soft js-remove-spec-grp" data-idx="${idx}" style="padding:3px 8px; font-size:11px;">إزالة</button>` : ''}
        </div>

        <button type="button" class="spec-picker-trigger js-toggle-main-dd" data-idx="${idx}">
          <span>${selMain ? selMain.nameAr : 'اختر التخصص الرئيسي...'}</span>
          <span>${grp.mainOpen ? '▲' : '▼'}</span>
        </button>

        ${grp.mainOpen ? `
          <div class="spec-dropdown-panel">
            <input type="text" class="spec-search-input js-main-search" data-idx="${idx}" value="${grp.mainQuery}" placeholder="ابحث عن التخصص الرئيسي (مثال: قلبية، باطنية)..." />
            <div class="spec-options-scroll">
              ${filteredMains.length === 0 ? `
                <div class="spec-empty-box">
                  <span>لا توجد نتائج مطابقة</span>
                  <button type="button" class="btn-gold js-req-new-spec" data-type="main" data-query="${grp.mainQuery}" style="padding:5px 10px; font-size:11px;">طلب إضافة تخصص جديد</button>
                </div>
              ` : filteredMains.map(m => `
                <button type="button" class="spec-opt-btn js-pick-main ${grp.mainSpecialtyId === m.specialtyId ? 'selected' : ''}" data-idx="${idx}" data-id="${m.specialtyId}">
                  <span>${m.nameAr}</span>
                  <span>${grp.mainSpecialtyId === m.specialtyId ? '✓' : ''}</span>
                </button>
              `).join('')}
            </div>
          </div>
        ` : ''}

        ${selMain ? `
          <div style="margin-top:4px;">
            <label style="font-size:11px; font-weight:800; color:#7a0e2b; display:block; margin-bottom:4px;">التخصص الفرعي (تابع لـ ${selMain.nameAr})</label>
            <button type="button" class="spec-picker-trigger js-toggle-sub-dd" data-idx="${idx}">
              <span>${grp.noSub ? 'لا يوجد تخصص فرعي' : (chosenSubs.length > 0 ? `تم اختيار ${chosenSubs.length} تخصص فرعي` : 'اختر التخصص الفرعي أو لا يوجد...')}</span>
              <span>${grp.subOpen ? '▲' : '▼'}</span>
            </button>
            ${chosenSubs.length > 0 && !grp.noSub ? `
              <div class="spec-sub-chips" style="margin-top:6px;">
                ${chosenSubs.map(s => `<span class="spec-selected-pill">${s.nameAr}</span>`).join('')}
              </div>
            ` : ''}
            ${grp.subOpen ? `
              <div class="spec-dropdown-panel" style="margin-top:6px;">
                <input type="text" class="spec-search-input js-sub-search" data-idx="${idx}" value="${grp.subQuery}" placeholder="ابحث في التخصصات الفرعية..." />
                <button type="button" class="spec-opt-btn js-toggle-nosub ${grp.noSub ? 'selected' : ''}" data-idx="${idx}">
                  <span>لا يوجد تخصص فرعي (اختصاص عام)</span>
                  <span>${grp.noSub ? '✓' : ''}</span>
                </button>
                <div class="spec-options-scroll">
                  ${filteredSubs.length === 0 ? `
                    <div class="spec-empty-box">
                      <span>لا توجد نتائج مطابقة</span>
                      <button type="button" class="btn-gold js-req-new-spec" data-type="sub" data-parent="${selMain.specialtyId}" data-query="${grp.subQuery}" style="padding:5px 10px; font-size:11px;">طلب إضافة تخصص جديد</button>
                    </div>
                  ` : filteredSubs.map(s => {
                    const checked = !grp.noSub && grp.subSpecialtyIds.includes(s.specialtyId);
                    return `
                      <button type="button" class="spec-opt-btn js-pick-sub ${checked ? 'selected' : ''}" data-idx="${idx}" data-id="${s.specialtyId}">
                        <span>${s.nameAr}</span>
                        <span>${checked ? '☑' : '☐'}</span>
                      </button>
                    `;
                  }).join('')}
                </div>
              </div>
            ` : ''}
          </div>
        ` : ''}
      </div>
    `;
  }).join('');

  container.querySelectorAll('.js-remove-spec-grp').forEach(btn => {
    btn.addEventListener('click', () => {
      state.docSpecialtyGroups.splice(Number(btn.dataset.idx), 1);
      renderDocSpecialtyGroups();
    });
  });

  container.querySelectorAll('.js-toggle-main-dd').forEach(btn => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.idx);
      state.docSpecialtyGroups[i].mainOpen = !state.docSpecialtyGroups[i].mainOpen;
      state.docSpecialtyGroups[i].subOpen = false;
      renderDocSpecialtyGroups();
    });
  });

  container.querySelectorAll('.js-toggle-sub-dd').forEach(btn => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.idx);
      state.docSpecialtyGroups[i].subOpen = !state.docSpecialtyGroups[i].subOpen;
      state.docSpecialtyGroups[i].mainOpen = false;
      renderDocSpecialtyGroups();
    });
  });

  container.querySelectorAll('.js-main-search').forEach(inp => {
    inp.addEventListener('input', e => {
      const i = Number(inp.dataset.idx);
      const pos = e.target.selectionStart;
      state.docSpecialtyGroups[i].mainQuery = e.target.value;
      renderDocSpecialtyGroups();
      const nextInp = container.querySelector(`.js-main-search[data-idx="${i}"]`);
      if (nextInp) { nextInp.focus(); nextInp.setSelectionRange(pos, pos); }
    });
  });

  container.querySelectorAll('.js-sub-search').forEach(inp => {
    inp.addEventListener('input', e => {
      const i = Number(inp.dataset.idx);
      const pos = e.target.selectionStart;
      state.docSpecialtyGroups[i].subQuery = e.target.value;
      renderDocSpecialtyGroups();
      const nextInp = container.querySelector(`.js-sub-search[data-idx="${i}"]`);
      if (nextInp) { nextInp.focus(); nextInp.setSelectionRange(pos, pos); }
    });
  });

  container.querySelectorAll('.js-pick-main').forEach(btn => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.idx);
      const newId = btn.dataset.id;
      const g = state.docSpecialtyGroups[i];
      if (g.mainSpecialtyId !== newId) {
        g.mainSpecialtyId = newId;
        g.subSpecialtyIds = [];
        g.noSub = false;
        g.subQuery = '';
      }
      g.mainOpen = false;
      g.subOpen = true;
      renderDocSpecialtyGroups();
    });
  });

  container.querySelectorAll('.js-toggle-nosub').forEach(btn => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.idx);
      const g = state.docSpecialtyGroups[i];
      g.noSub = !g.noSub;
      if (g.noSub) g.subSpecialtyIds = [];
      renderDocSpecialtyGroups();
    });
  });

  container.querySelectorAll('.js-pick-sub').forEach(btn => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.idx);
      const sid = btn.dataset.id;
      const g = state.docSpecialtyGroups[i];
      g.noSub = false;
      if (g.subSpecialtyIds.includes(sid)) {
        g.subSpecialtyIds = g.subSpecialtyIds.filter(x => x !== sid);
      } else {
        g.subSpecialtyIds.push(sid);
      }
      renderDocSpecialtyGroups();
    });
  });

  container.querySelectorAll('.js-req-new-spec').forEach(btn => {
    btn.addEventListener('click', () => {
      openSpecRequestModal(btn.dataset.type || 'main', btn.dataset.parent || '', btn.dataset.query || '');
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
          <h2 class="section-title" style="margin:0;">${getDoctorDisplayName(d)}</h2>
          <div class="doc-spec">${d.specialty} • ${d.clinic}</div>
          <span class="status-pill ${d.isActive ? 'open' : 'closed'}">
            ${d.isActive ? `معتمد ومنشور في ${d.gov}` : 'موقوف مؤقتاً من الإدارة'}
          </span>
          <span class="status-pill ${isClosed ? 'closed' : 'open'}" style="margin-right:4px;">
            ${isClosed ? 'العيادة مغلقة' : 'العيادة مفتوحة'}
          </span>
        </div>
      </div>
      <div class="meta-line">رقم الهاتف للتواصل: <strong>${d.phone || 'غير مضاف'}</strong></div>
      <div class="barcode-box">
        <div style="font-size:11px; color:#f3e3ab; font-weight:700;">باركود التفعيل الخاص بك (يُستخدم لمرة واحدة)</div>
        <div class="barcode-num">${d.secretaryUserId ? 'تم استهلاك الباركود' : (d.activationCode || '—')}</div>
        <div style="font-size:10px; color:#e2e8f0; margin-bottom:8px;">${d.secretaryUserId ? 'تم ربط العيادة بالسكرتير وانتهت صلاحية الباركود السابق.' : 'يُستخدم هذا الباركود لمرة واحدة لربط السكرتير بعيادتك مباشرة.'}</div>
        ${!d.secretaryUserId && d.activationCode ? `<button id="copyDocCodeBtn" type="button" class="btn-gold" style="padding:5px 12px; font-size:11px;">نسخ الباركود</button>` : ''}
        ${!d.secretaryUserId && !d.activationCode ? `<button id="regenDocCodeBtn" type="button" class="btn-gold" style="padding:5px 12px; font-size:11px;">توليد باركود جديد</button>` : ''}
      </div>
      <div class="meta-line">
        السكرتير المرتبط بالعيادة: <strong>${d.secretaryUserId ? `${d.secretaryName || 'سكرتير معتمد'} (${d.secretaryPhone || '-'})` : 'لا يوجد سكرتير مرتبط حالياً'}</strong>
        ${d.secretaryUserId ? `<button id="unlinkSecBtn" type="button" class="btn-danger-soft" style="margin-top:6px; width:100%; line-height:1.5; padding:10px 12px;"><span style="display:block; font-weight:800;">هل تريد إبعاد السكرتير من العيادة وتجديد الباركود؟</span><span style="display:block; font-size:11.5px; opacity:0.88; margin-top:2px;">اضغط هنا...</span></button>` : ''}
      </div>
      <div class="meta-line">العنوان: <strong>${d.gov} - ${d.district} - ${d.neighborhood}</strong></div>
      <div class="meta-line">أوقات الدوام: <strong>${d.openTime} – ${d.closeTime}</strong></div>
      <div class="meta-line">الكشفية: <strong>${Number(d.fee).toLocaleString()} د.ع</strong></div>
      <div class="meta-line">اللقب المهني: <strong>${(d.title === 'الدكتورة' || d.gender === 'female') ? 'الدكتورة' : 'الدكتور'}</strong></div>
      <div class="meta-line">الباقة الحالية: <strong>${isVipActive(d) ? 'الاشتراك المميز VIP (دائم)' : (d.vipStatus === 'pending' ? 'طلب VIP قيد المراجعة' : 'التسجيل الاعتيادي')}</strong></div>
      ${!isVipActive(d) && d.vipStatus !== 'pending' ? `
        <div style="margin-top:12px; padding:12px; border:1.5px solid #d4af37; border-radius:14px; background:#fffdf5;">
          <label style="display:block; font-size:12px; font-weight:800; color:#7a0e2b; margin-bottom:6px;">الموقع الجغرافي الدقيق للعيادة (GPS - إلزامي لباقة VIP) *</label>
          <button id="upgradeDetectGpsBtn" type="button" class="btn-secondary" style="margin-bottom:8px;">📍 تحديد موقع العيادة تلقائياً (GPS)</button>
          <input id="upgradeVipLocInput" type="text" value="${d.location || (d.lat && d.lng ? `${d.lat}, ${d.lng}` : '')}" placeholder="أو الصق إحداثيات/رابط خرائط Google" dir="ltr" style="margin-bottom:8px;" />
          <button id="requestVipUpgradeBtn" type="button" class="btn-gold full-w">إرسال طلب الترقية إلى VIP</button>
        </div>
      ` : ''}
    `;
    document.getElementById('copyDocCodeBtn')?.addEventListener('click', async () => {
      if (!d.activationCode) return;
      try {
        await navigator.clipboard.writeText(d.activationCode);
        showToast('تم نسخ باركود التفعيل');
      } catch {
        showToast(`باركود التفعيل: ${d.activationCode}`);
      }
    });
    document.getElementById('regenDocCodeBtn')?.addEventListener('click', async () => {
      try {
        const nextCode = generate7DigitCode();
        await updateDoc(doc(db, 'doctors', d.id), { activationCode: nextCode });
        showToast('تم توليد باركود حساس جديد');
        await refreshAllData();
      } catch (err) { showToast('تعذر التوليد: ' + (err.code || err.message), 'error'); }
    });
    document.getElementById('unlinkSecBtn')?.addEventListener('click', async () => {
      try {
        const nextCode = generate7DigitCode();
        if (d.secretaryUserId) {
          await updateDoc(doc(db, 'secretary_requests', d.secretaryUserId), { status: 'unlinked' }).catch(() => {});
        }
        await updateDoc(doc(db, 'doctors', d.id), {
          secretaryUserId: null,
          secretaryName: '',
          secretaryPhone: '',
          activationCode: nextCode
        });
        if (state.user?.uid) {
          try {
            const rot = await rotateIdentityKeys(state.user.uid);
            state.e2eeKeyVersion = rot.keyVersion;
            updateE2eeStatusUi(rot.keyVersion, true);
            await updateDoc(doc(db, 'users', state.user.uid), { e2eePublicKey: rot.publicKeyJwk, e2eeKeyVersion: rot.keyVersion }).catch(() => {});
            await updateDoc(doc(db, 'doctors', d.id), { e2eePublicKey: rot.publicKeyJwk, e2eeKeyVersion: rot.keyVersion }).catch(() => {});
          } catch (_) {}
        }
        showToast('تم فك ارتباط السكرتير وتوليد باركود جديد وتدوير مفتاح التشفير');
        await refreshAllData();
      } catch (err) { showToast('تعذر فك الارتباط: ' + (err.code || err.message), 'error'); }
    });
    const upGpsBtn = document.getElementById('upgradeDetectGpsBtn');
    if (upGpsBtn) {
      upGpsBtn.addEventListener('click', () => {
        if (!navigator.geolocation) { showToast('المتصفح لا يدعم تحديد الموقع تلقائياً', 'error'); return; }
        showToast('جاري تحديد موقع العيادة عبر GPS...');
        navigator.geolocation.getCurrentPosition(pos => {
          const val = `${pos.coords.latitude.toFixed(6)}, ${pos.coords.longitude.toFixed(6)}`;
          document.getElementById('upgradeVipLocInput').value = val;
          showToast('تم تحديد موقع العيادة بنجاح');
        }, () => showToast('تعذر الوصول للموقع؛ تأكد من تفعيل GPS', 'warn'), { enableHighAccuracy: true, timeout: 12000 });
      });
    }
    const reqVipBtn = document.getElementById('requestVipUpgradeBtn');
    if (reqVipBtn) {
      reqVipBtn.addEventListener('click', async () => {
        showToast('الدفع عبر سوبر كي غير متاح حالياً (قريباً)', 'warn');
        return;
        const locRaw = document.getElementById('upgradeVipLocInput')?.value.trim() || '';
        const coords = parseLatLng(locRaw);
        if (!coords) {
          showToast('يرجى تحديد الموقع الجغرافي الدقيق للعيادة (GPS) أولاً', 'error');
          return;
        }
        try {
          await updateDoc(doc(db, 'doctors', d.id), {
            vipStatus: 'pending',
            vipFee: 0,
            location: locRaw,
            lat: coords.lat,
            lng: coords.lng,
            vipRequestedAt: serverTimestamp()
          });
          showToast('تم إرسال طلب الاشتراك المميز VIP للإدارة');
          await refreshAllData();
        } catch (err) { showToast('تعذر إرسال الطلب: ' + (err.code || err.message), 'error'); }
      });
    }
  }
}

function renderSecretaryDashboard() {
  const d = state.secDoctor;
  if (!d) return;
  const headerEl = document.getElementById('secClinicHeader');
  const manageArea = document.getElementById('secManageArea');
  const isLinkedSecretary = d.secretaryUserId === state.user?.uid;

  // حالة الطبيب داخل قسم السكرتير
  if (!isLinkedSecretary) {
    if (manageArea) manageArea.classList.add('hidden');
    if (!d.secretaryUserId) {
      headerEl.innerHTML = `
        <h2 class="section-title" style="margin-bottom:8px;">قسم السكرتير</h2>
        <p class="hint-text" style="line-height:1.8; margin-bottom:12px;">
          يرجى إرسال الكود إلى السكرتير الخاص بالعيادة لكي يتمكن من تفعيل حسابه والارتباط بعيادتك.
        </p>
        <div class="barcode-box">
          <div style="font-size:11px; color:#f3e3ab; font-weight:700;">باركود التفعيل الخاص بعيادتك</div>
          <div class="barcode-num">${d.activationCode || '—'}</div>
          <button id="secViewCopyCodeBtn" type="button" class="btn-gold" style="padding:6px 14px; font-size:11px;">نسخ الباركود</button>
        </div>
      `;
      document.getElementById('secViewCopyCodeBtn')?.addEventListener('click', async () => {
        if (!d.activationCode) return;
        try {
          await navigator.clipboard.writeText(d.activationCode);
          showToast('تم نسخ باركود التفعيل');
        } catch {
          showToast(`باركود التفعيل: ${d.activationCode}`);
        }
      });
    } else {
      const isClosedDoc = d.isOpenNow === false;
      const docCurrentList = state.secBookings.filter(b => b.status === 'pending');
      const docPrevList = state.secBookings.filter(b => b.status === 'approved' && b.clearedByClinic !== true);
      const renderDocBookingCard = b => {
        const isApp = b.bookingType === 'appointment';
        const pName = b.patientFullName || b.patientName || 'مراجع';
        return `
          <div class="doc-card" style="margin-bottom:8px;">
            <div class="doc-name-row">
              <strong>${pName}</strong>
              <span class="status-pill ${b.status === 'approved' ? 'open' : 'pending'}">${b.status === 'approved' ? (isApp ? 'موعد مؤكد' : `رقم الباص #${b.queueNumber || '-'}`) : 'بانتظار الموافقة'}</span>
            </div>
            <div class="hint-text" style="margin:0;">${isApp ? `موعد: ${b.appointmentDate || '-'} • ${b.appointmentTime || '-'}` : `${b.day || ''}${b.targetDate ? ` • ${b.targetDate}` : ''}`}</div>
          </div>
        `;
      };
      headerEl.innerHTML = `
        <div class="seat-counter-box">
          <div class="seat-counter-title"><span>حجوزات الباص لهذا اليوم (${d.approvedCount || 0})</span></div>
          <div class="seat-counter-num">${d.approvedCount || 0}</div>
        </div>
        <div class="pill-toggle-stack" style="margin:10px 0 14px;">
          <button id="docSecOpenClinicBtn" type="button" class="pill-toggle-row ${!isClosedDoc ? 'is-on' : ''}" aria-pressed="${!isClosedDoc ? 'true' : 'false'}">
            <span class="pill-toggle-label">فتح العيادة</span>
            <span class="pill-toggle-divider" aria-hidden="true"></span>
            <span class="pill-toggle-switch" aria-hidden="true"><span class="pill-toggle-knob"></span></span>
          </button>
          <button id="docSecCloseClinicBtn" type="button" class="pill-toggle-row ${isClosedDoc ? 'is-on' : ''}" aria-pressed="${isClosedDoc ? 'true' : 'false'}">
            <span class="pill-toggle-label">إغلاق العيادة</span>
            <span class="pill-toggle-divider" aria-hidden="true"></span>
            <span class="pill-toggle-switch" aria-hidden="true"><span class="pill-toggle-knob"></span></span>
          </button>
        </div>
        <h3 class="sub-heading" style="margin-bottom:8px;">الحجز الحالي (${docCurrentList.length})</h3>
        <div style="margin-bottom:14px;">
          ${docCurrentList.length ? docCurrentList.map(renderDocBookingCard).join('') : `<div class="hint-text" style="text-align:center;">لا توجد حجوزات حالية بانتظار الموافقة.</div>`}
        </div>
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:8px;">
          <h3 class="sub-heading" style="margin:0;">الحجز السابق (${docPrevList.length})</h3>
          ${docPrevList.length ? `<button id="docSecClearPrevBookingsBtn" type="button" class="btn-danger-soft" style="padding:4px 10px; font-size:11px;">محو سجل الحجوزات</button>` : ''}
        </div>
        <div>
          ${docPrevList.length ? docPrevList.map(renderDocBookingCard).join('') : `<div class="hint-text" style="text-align:center;">لا توجد حجوزات سابقة.</div>`}
        </div>
      `;
      document.getElementById('docSecClearPrevBookingsBtn')?.addEventListener('click', async () => {
        if (!docPrevList.length) return;
        try {
          const batch = writeBatch(db);
          docPrevList.forEach(b => {
            batch.update(doc(db, 'bookings', b.id), { clearedByClinic: true });
          });
          await batch.commit();
          showToast('تم محو سجل الحجوزات السابقة بنجاح');
        } catch (err) { showToast('تعذر محو السجل: ' + (err.code || err.message), 'error'); }
      });
      document.getElementById('docSecOpenClinicBtn')?.addEventListener('click', async () => {
        if (!isClosedDoc) return;
        try {
          await updateDoc(doc(db, 'doctors', d.id), {
            isOpenNow: true,
            approvedCount: 0,
            isPaused: false,
            isDelayed: false,
            currentSessionId: String(Date.now())
          });
          showToast('تم فتح العيادة');
        } catch (err) { showToast('تعذر التحديث: ' + (err.code || err.message), 'error'); }
      });
      document.getElementById('docSecCloseClinicBtn')?.addEventListener('click', async () => {
        if (isClosedDoc) return;
        try {
          await updateDoc(doc(db, 'doctors', d.id), { isOpenNow: false });
          showToast('تم إغلاق العيادة', 'warn');
        } catch (err) { showToast('تعذر التحديث: ' + (err.code || err.message), 'error'); }
      });
    }
    return;
  }

  // حالة السكرتير المرتبط رسمياً
  if (manageArea) manageArea.classList.remove('hidden');
  const isClosed = d.isOpenNow === false;
  const isPaused = d.isPaused === true;
  const isDelayed = d.isDelayed === true;

  headerEl.innerHTML = `
    <div class="seat-counter-box">
      <div class="seat-counter-title"><span>حجوزات الباص لهذا اليوم</span></div>
      <div class="seat-counter-num">${d.approvedCount || 0}</div>
    </div>

    <div class="doc-name-row" style="margin-bottom:6px;">
      <h2 class="section-title" style="margin:0;">${getDoctorDisplayName(d)} — ${d.clinic}</h2>
      <span class="status-pill ${isClosed ? 'closed' : 'open'}">${isClosed ? 'العيادة مغلقة' : 'العيادة مفتوحة'}</span>
    </div>
    <p class="hint-text" style="margin:0 0 10px;">إدارة عيادة: <strong>${getDoctorDisplayName(d)}</strong> (${d.gov})</p>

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

    <div class="pill-toggle-stack" style="margin-top:8px;">
      <button id="secOpenClinicBtn" type="button" class="pill-toggle-row ${!isClosed ? 'is-on' : ''}" aria-pressed="${!isClosed ? 'true' : 'false'}">
        <span class="pill-toggle-label">فتح العيادة</span>
        <span class="pill-toggle-divider" aria-hidden="true"></span>
        <span class="pill-toggle-switch" aria-hidden="true"><span class="pill-toggle-knob"></span></span>
      </button>
      <button id="secCloseClinicBtn" type="button" class="pill-toggle-row ${isClosed ? 'is-on' : ''}" aria-pressed="${isClosed ? 'true' : 'false'}">
        <span class="pill-toggle-label">إغلاق العيادة</span>
        <span class="pill-toggle-divider" aria-hidden="true"></span>
        <span class="pill-toggle-switch" aria-hidden="true"><span class="pill-toggle-knob"></span></span>
      </button>
      <button id="secPauseBtn" type="button" class="pill-toggle-row ${isPaused ? 'is-on' : ''}" aria-pressed="${isPaused ? 'true' : 'false'}">
        <span class="pill-toggle-label">إيقاف استقبال الحجوزات مؤقتاً</span>
        <span class="pill-toggle-divider" aria-hidden="true"></span>
        <span class="pill-toggle-switch" aria-hidden="true"><span class="pill-toggle-knob"></span></span>
      </button>
      <button id="secDelayBtn" type="button" class="pill-toggle-row ${isDelayed ? 'is-on' : ''}" aria-pressed="${isDelayed ? 'true' : 'false'}">
        <span class="pill-toggle-label">الطبيب متأخر عن موعده</span>
        <span class="pill-toggle-divider" aria-hidden="true"></span>
        <span class="pill-toggle-switch" aria-hidden="true"><span class="pill-toggle-knob"></span></span>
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

  document.getElementById('secOpenClinicBtn')?.addEventListener('click', async () => {
    if (!isClosed) return;
    try {
      await updateDoc(doc(db, 'doctors', d.id), {
        isOpenNow: true,
        approvedCount: 0,
        isPaused: false,
        isDelayed: false,
        currentSessionId: String(Date.now())
      });
      showToast('تم فتح العيادة وبدء عداد جديد للفترة الحالية');
    } catch (err) { showToast('غير مصرح لك بهذا الإجراء: ' + (err.code || err.message), 'error'); }
  });

  document.getElementById('secCloseClinicBtn')?.addEventListener('click', async () => {
    if (isClosed) return;
    try {
      await updateDoc(doc(db, 'doctors', d.id), { isOpenNow: false });
      showToast('تم إغلاق العيادة وحفظ إحصائية الفترة الحالية', 'warn');
    } catch (err) { showToast('غير مصرح لك بهذا الإجراء: ' + (err.code || err.message), 'error'); }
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

  const pendingList = state.secBookings.filter(b => b.status === 'pending');
  const prevApproved = state.secBookings.filter(b => b.status === 'approved' && b.clearedByClinic !== true);

  const curCountEl = document.getElementById('secCurrentCount');
  const prevCountEl = document.getElementById('secPrevCount');
  if (curCountEl) curCountEl.textContent = pendingList.length;
  if (prevCountEl) prevCountEl.textContent = prevApproved.length;
  const clearPrevWrap = document.getElementById('secClearPrevWrap');
  if (clearPrevWrap) {
    clearPrevWrap.classList.toggle('hidden', !(state.secArchiveTab === 'previous' && prevApproved.length > 0));
  }

  const renderPendingCardHtml = b => {
    const isApp = b.bookingType === 'appointment';
    const displayPatient = b.patientFullName || b.patientName || 'مراجع';
    const actionHtml = isApp
      ? `
        <div style="margin-top:8px; display:flex; flex-direction:column; gap:6px;">
          <div class="grid-2">
            <input type="text" placeholder="تاريخ الحضور (مثال: 2026/12/15)" data-appdate="${b.id}" />
            <input type="text" placeholder="الوقت (مثال: 5:00 مساءً)" data-apptime="${b.id}" />
          </div>
          <button type="button" data-confirm-app="${b.id}" class="btn-book sec-app-btn">تحديد الموعد وإرسال التأكيد</button>
        </div>
      `
      : `
        <div class="sec-approve-row" style="margin-top:8px;">
          <input type="number" min="1" placeholder="رقم الباص" data-qinput="${b.id}" class="sec-queue-input" />
          <button type="button" data-approve-bk="${b.id}" class="btn-book sec-approve-btn">موافقة</button>
        </div>
      `;
    return `
      <div class="doc-card">
        <div class="doc-name-row">
          <strong>${isApp ? 'حجز موعد (محافظة أخرى)' : 'طلب جديد'} • ${displayPatient} ${!isApp ? `(${b.day})` : ''}</strong>
          <span class="status-pill pending">بانتظار الموافقة</span>
        </div>
        ${isApp ? `<div class="hint-text" style="margin:0;">📱 الهاتف: <strong dir="ltr">${escapeHtml(b.patientPhone || '-')}</strong> • 📍 المحافظة: <strong>${escapeHtml(b.patientGovernorate || '-')}</strong></div>` : ''}
        ${b.e2eePayload ? `<div class="hint-text" data-e2ee-bk-id="${escapeHtml(b.id)}" style="margin:2px 0; font-size:11.5px; font-weight:700;">🔒 جاري التحقق من الملاحظة الطبية...</div>` : ''}
        <div>${getPaymentLabelHtml(b)}</div>
        <div class="time-meta"><div>📅 وقت الطلب: ${formatDateTime(b.createdAt)}</div></div>
        ${actionHtml}
      </div>
    `;
  };

  const bindPendingCardListeners = container => {
    container.querySelectorAll('.sec-approve-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const bkId = btn.dataset.approveBk;
        const b = state.secBookings.find(x => x.id === bkId);
        const inputEl = container.querySelector(`.sec-queue-input[data-qinput="${bkId}"]`);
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
            approvedDateStr: getLocalDateStr(0),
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

    container.querySelectorAll('.sec-app-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const bkId = btn.dataset.confirmApp;
        const b = state.secBookings.find(x => x.id === bkId);
        const appDate = (container.querySelector(`[data-appdate="${bkId}"]`)?.value || '').trim();
        const appTime = (container.querySelector(`[data-apptime="${bkId}"]`)?.value || '').trim();
        if (!appDate || !appTime) {
          showToast('يرجى تحديد تاريخ الحضور والوقت المناسب للمريض', 'error');
          return;
        }
        try {
          const batch = writeBatch(db);
          batch.update(doc(db, 'bookings', bkId), {
            status: 'approved',
            appointmentDate: appDate,
            appointmentTime: appTime,
            approvedDateStr: getLocalDateStr(0),
            approvedAt: serverTimestamp(),
            countedInSession: true
          });
          if (!b?.countedInSession) {
            batch.update(doc(db, 'doctors', d.id), { approvedCount: increment(1) });
          }
          await batch.commit();
          showToast('تم تأكيد الموعد وإرساله إلى المريض');
        } catch (err) { showToast('خطأ: ' + (err.code || err.message), 'error'); }
      });
    });
  };

  const pendingEl = document.getElementById('secPendingList');
  if (pendingEl) {
    if (pendingList.length === 0) {
      pendingEl.innerHTML = `<div class="card-box" style="text-align:center;">لا توجد طلبات جديدة بانتظار الموافقة حالياً.</div>`;
    } else {
      pendingEl.innerHTML = pendingList.map(renderPendingCardHtml).join('');
      bindPendingCardListeners(pendingEl);
      hydrateEncryptedNoteBlocks(pendingEl);
    }
  }

  const qEl = document.getElementById('secQueueList');
  if (state.secArchiveTab === 'current') {
    if (pendingList.length === 0) {
      qEl.innerHTML = `<div class="card-box" style="text-align:center;">لا توجد حجوزات حالية بانتظار الموافقة.</div>`;
      return;
    }
    qEl.innerHTML = pendingList.map(renderPendingCardHtml).join('');
    bindPendingCardListeners(qEl);
    hydrateEncryptedNoteBlocks(qEl);
    return;
  }

  if (prevApproved.length === 0) {
    qEl.innerHTML = `<div class="card-box" style="text-align:center;">لا توجد حجوزات سابقة مسجلة.</div>`;
    return;
  }

  qEl.innerHTML = prevApproved.map(b => {
    const isApp = b.bookingType === 'appointment';
    const displayPatient = b.patientFullName || b.patientName || 'مراجع';
    return `
      <div class="doc-card">
        <div class="doc-name-row">
          <strong>${isApp ? 'حجز موعد (محافظة أخرى)' : `باص #${b.queueNumber}`} • ${displayPatient} ${!isApp ? `(${b.day})` : ''}</strong>
          <span class="status-pill open">تمت الموافقة</span>
        </div>
        ${isApp ? `
          <div class="hint-text" style="margin:0;">📱 الهاتف: <strong dir="ltr">${b.patientPhone || '-'}</strong> • 📍 المحافظة: <strong>${b.patientGovernorate || '-'}</strong></div>
          <div class="summary-box" style="padding:8px; margin-top:4px;">
            📅 الموعد المحدد: <strong>${b.appointmentDate || '-'}</strong> • 🕒 <strong>${b.appointmentTime || '-'}</strong>
          </div>
        ` : ''}
        <div>${getPaymentLabelHtml(b)}</div>
        <div class="time-meta">
          <div>📅 وقت الطلب: ${formatDateTime(b.createdAt)}</div>
          ${b.approvedAt ? `<div>✅ وقت الموافقة: ${formatDateTime(b.approvedAt)}</div>` : ''}
        </div>
      </div>
    `;
  }).join('');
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
        <div class="hint-text" style="margin:0;">الهاتف: ${d.phone}</div>
        <label style="font-size:11px; font-weight:800; color:#7a0e2b;">هوية نقابة الأطباء (اضغط للتكبير):</label>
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
          <div class="hint-text" style="margin:0;">${d.gov} • ${d.clinic} • الباقة: <strong>VIP دائم</strong></div>
          <div class="grid-2">
            <button type="button" data-vip-approve="${d.id}" class="btn-book vip-approve-btn">تفعيل VIP الدائم</button>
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
        return `
          <div class="doc-card ${activeNow ? 'vip-card' : ''}">
            <div class="doc-name-row">
              <strong>${getDoctorDisplayName(d)} (${d.specialty})</strong>
              <span class="status-pill ${activeNow ? 'open' : 'closed'}">${activeNow ? 'VIP دائم نشط' : 'متوقف'}</span>
            </div>
            <div class="hint-text" style="margin:0;">${d.gov} • ${d.clinic} • الباقة: <strong>VIP دائم</strong></div>
            <div class="time-meta">
              <div>📅 تاريخ التفعيل: ${formatDateTime(d.vipStartAt)}</div>
            </div>
            <div class="grid-2">
              ${!activeNow ? `<button type="button" data-vip-renew="${d.id}" class="btn-book vip-renew-btn">تفعيل VIP الدائم</button>` : ''}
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
        <label style="font-size:11px; font-weight:800; color:#7a0e2b;">هوية نقابة الصيادلة (اضغط للتكبير):</label>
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
  } else if (state.adminTab === 'hospitals') {
    el.innerHTML = `
      <div class="card-box">
        <h3 class="section-title">إضافة ونشر مستشفى</h3>
        <form id="adminHospForm" class="form-stack">
          <input id="hospNameInput" type="text" placeholder="اسم المستشفى *" required />
          <div class="grid-2">
            <input id="hospDistrictInput" type="text" placeholder="القضاء *" required />
            <input id="hospSubdistrictInput" type="text" placeholder="الناحية *" required />
          </div>
          <div class="field-group" style="margin-bottom:0;">
            <label>الموقع الجغرافي الدقيق (GPS) *</label>
            <div class="grid-2">
              <input id="hospLocationInput" type="text" placeholder="إحداثيات أو رابط الخريطة" dir="ltr" required />
              <button id="detectHospGpsBtn" type="button" class="btn-gold">تحديد الموقع (GPS)</button>
            </div>
          </div>
          <button id="addHospitalBtn" type="submit" class="btn-primary">نشر</button>
        </form>
      </div>
      <h3 class="section-title" style="margin:6px 0;">المستشفيات المنشورة (${state.hospitals.length})</h3>
      ${state.hospitals.length === 0 ? `<div class="card-box" style="text-align:center;">لا توجد مستشفيات منشورة حالياً.</div>` : state.hospitals.map(h => `
        <div class="doc-card">
          <div class="doc-name-row">
            <div>
              <strong>${h.name}</strong>
              <div class="hint-text" style="margin:0;">القضاء: ${h.district || '-'} • الناحية: ${h.subdistrict || '-'}</div>
            </div>
            <span class="status-pill open">منشور</span>
          </div>
          <div class="grid-2" style="margin-top:6px;">
            <a href="${buildMapLink(h)}" target="_blank" rel="noopener noreferrer" class="btn-gold" style="text-align:center; text-decoration:none; font-size:11px; padding:7px;">📍 الموقع على الخريطة</a>
            <button type="button" data-del-hosp="${h.id}" class="btn-danger-soft del-hosp-btn">حذف المستشفى</button>
          </div>
        </div>
      `).join('')}
    `;

    document.getElementById('detectHospGpsBtn')?.addEventListener('click', () => {
      if (!navigator.geolocation) { showToast('المتصفح لا يدعم تحديد الموقع تلقائياً', 'error'); return; }
      showToast('جاري تحديد موقع المستشفى عبر GPS...');
      navigator.geolocation.getCurrentPosition(pos => {
        const val = `${pos.coords.latitude.toFixed(6)}, ${pos.coords.longitude.toFixed(6)}`;
        document.getElementById('hospLocationInput').value = val;
        state.tempHospCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        showToast('تم التقاط الموقع بنجاح');
      }, () => showToast('تعذر الوصول للموقع؛ تأكد من تفعيل GPS', 'warn'), { enableHighAccuracy: true, timeout: 12000 });
    });

    document.getElementById('adminHospForm')?.addEventListener('submit', async e => {
      e.preventDefault();
      const name = document.getElementById('hospNameInput').value.trim();
      const district = document.getElementById('hospDistrictInput').value.trim();
      const subdistrict = document.getElementById('hospSubdistrictInput').value.trim();
      const locationRaw = document.getElementById('hospLocationInput').value.trim();
      const coords = parseLatLng(locationRaw) || state.tempHospCoords;
      if (!coords) {
        showToast('يرجى تحديد الموقع الجغرافي الدقيق (GPS) للمستشفى', 'error');
        return;
      }
      try {
        await addDoc(collection(db, 'hospitals'), {
          name, district, subdistrict,
          location: locationRaw,
          lat: coords.lat,
          lng: coords.lng,
          isActive: true,
          createdAt: serverTimestamp()
        });
        state.tempHospCoords = null;
        showToast('تم نشر المستشفى بنجاح');
        await refreshAllData();
      } catch (err) { showToast('تعذر النشر: ' + (err.code || err.message), 'error'); }
    });

    el.querySelectorAll('.del-hosp-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        try {
          await deleteDoc(doc(db, 'hospitals', btn.dataset.delHosp));
          showToast('تم حذف المستشفى');
          await refreshAllData();
        } catch (err) { showToast('تعذر الحذف: ' + (err.code || err.message), 'error'); }
      });
    });
  } else if (state.adminTab === 'specialties') {
    const mains = state.medicalSpecialties.filter(s => s.type === 'main').sort((a, b) => (a.sortOrder || 999) - (b.sortOrder || 999));
    const pendingReqs = state.specialtyRequests.filter(r => r.status === 'pending');
    const q = normalizeArabic(state.adminSpecSearch);
    const visibleSpecs = state.medicalSpecialties
      .filter(s => !q || normalizeArabic(s.nameAr).includes(q))
      .sort((a, b) => (a.type === b.type ? (a.sortOrder || 999) - (b.sortOrder || 999) : (a.type === 'main' ? -1 : 1)));

    el.innerHTML = `
      <div class="card-box">
        <div class="doc-name-row" style="margin-bottom:8px;">
          <h3 class="section-title" style="margin:0;">إدارة التخصصات الطبية (${state.medicalSpecialties.length})</h3>
          <button id="seedSpecsBtn" type="button" class="btn-gold" style="padding:5px 10px; font-size:11px;">حفظ القائمة الشاملة في قاعدة البيانات</button>
        </div>
        <form id="adminAddSpecForm" class="form-stack">
          <div class="grid-2">
            <select id="adminSpecTypeInput">
              <option value="main">تخصص رئيسي</option>
              <option value="sub">تخصص فرعي</option>
            </select>
            <input id="adminSpecSortInput" type="number" min="1" value="1" placeholder="الترتيب" />
          </div>
          <div id="adminSpecParentWrap" class="hidden">
            <select id="adminSpecParentInput">
              ${mains.map(m => `<option value="${m.specialtyId}">${m.nameAr}</option>`).join('')}
            </select>
          </div>
          <input id="adminSpecNameInput" type="text" placeholder="اسم التخصص باللغة العربية *" required />
          <input id="adminSpecKeywordsInput" type="text" placeholder="كلمات بحث بديلة مفصولة بفاصلة (اختياري)" />
          <button type="submit" class="btn-primary">إضافة التخصص</button>
        </form>
      </div>

      ${pendingReqs.length > 0 ? `
        <h3 class="section-title" style="margin:6px 0;">طلبات التخصصات الجديدة (${pendingReqs.length})</h3>
        ${pendingReqs.map(r => `
          <div class="doc-card">
            <strong>${r.nameAr}</strong>
            <div class="hint-text" style="margin:0;">النوع: ${r.type === 'sub' ? `فرعي (تابع لـ ${r.parentName || r.parentId})` : 'رئيسي'}</div>
            <div class="grid-2" style="margin-top:6px;">
              <button type="button" data-approve-specreq="${r.id}" class="btn-book approve-specreq-btn">اعتماد وإضافة</button>
              <button type="button" data-reject-specreq="${r.id}" class="btn-danger-soft reject-specreq-btn">رفض</button>
            </div>
          </div>
        `).join('')}
      ` : ''}

      <div class="card-box" style="padding:10px;">
        <input id="adminSpecSearchInput" type="text" value="${state.adminSpecSearch}" placeholder="ابحث في التخصصات الحالية لتعديلها أو إيقافها..." />
      </div>

      ${visibleSpecs.slice(0, 60).map(s => {
        const parentObj = s.type === 'sub' ? mains.find(m => m.specialtyId === s.parentId) : null;
        return `
          <div class="doc-card">
            <div class="doc-name-row">
              <div>
                <strong>${s.nameAr}</strong>
                <div class="hint-text" style="margin:0;">${s.type === 'main' ? 'رئيسي' : `فرعي • ${parentObj ? parentObj.nameAr : s.parentId}`} • ترتيب: ${s.sortOrder || 1}</div>
              </div>
              <span class="status-pill ${s.isActive !== false ? 'open' : 'closed'}">${s.isActive !== false ? 'فعال' : 'موقوف'}</span>
            </div>
            <div class="grid-2" style="margin-top:6px;">
              <button type="button" data-edit-spec="${s.specialtyId}" class="btn-secondary edit-spec-btn" style="padding:6px; font-size:11px;">تعديل الاسم/الترتيب</button>
              <button type="button" data-toggle-spec="${s.specialtyId}" data-cur-active="${s.isActive !== false ? '1' : '0'}" class="${s.isActive !== false ? 'btn-danger-soft' : 'btn-open-soft'} toggle-spec-btn" style="padding:6px; font-size:11px;">
                ${s.isActive !== false ? 'إيقاف التخصص' : 'تفعيل التخصص'}
              </button>
            </div>
          </div>
        `;
      }).join('')}
    `;

    document.getElementById('adminSpecSearchInput')?.addEventListener('input', e => {
      const pos = e.target.selectionStart;
      state.adminSpecSearch = e.target.value;
      renderAdminList();
      const next = document.getElementById('adminSpecSearchInput');
      if (next) { next.focus(); next.setSelectionRange(pos, pos); }
    });

    document.getElementById('adminSpecTypeInput')?.addEventListener('change', e => {
      document.getElementById('adminSpecParentWrap')?.classList.toggle('hidden', e.target.value !== 'sub');
    });

    document.getElementById('seedSpecsBtn')?.addEventListener('click', async () => {
      try {
        showToast('جاري مزامنة القائمة الشاملة إلى قاعدة البيانات...');
        const defaults = buildDefaultSpecialtiesList();
        for (let i = 0; i < defaults.length; i += 400) {
          const batch = writeBatch(db);
          defaults.slice(i, i + 400).forEach(item => {
            batch.set(doc(db, 'medicalSpecialties', item.specialtyId), item, { merge: true });
          });
          await batch.commit();
        }
        showToast('تم حفظ جميع التخصصات (48 رئيسياً وفروعها) في Firebase');
        await refreshAllData();
      } catch (err) { showToast('تعذر الحفظ: ' + (err.code || err.message), 'error'); }
    });

    document.getElementById('adminAddSpecForm')?.addEventListener('submit', async e => {
      e.preventDefault();
      const type = document.getElementById('adminSpecTypeInput').value;
      const parentId = type === 'sub' ? document.getElementById('adminSpecParentInput').value : '';
      const nameAr = document.getElementById('adminSpecNameInput').value.trim();
      const sortOrder = parseInt(document.getElementById('adminSpecSortInput').value, 10) || 1;
      const kwRaw = document.getElementById('adminSpecKeywordsInput').value.trim();
      const searchKeywords = kwRaw ? kwRaw.split(/[،,]/).map(x => x.trim()).filter(Boolean) : [nameAr];

      const normNew = normalizeArabic(nameAr);
      const dupSameLevel = state.medicalSpecialties.some(s =>
        s.type === type && (type === 'main' || s.parentId === parentId) && normalizeArabic(s.nameAr) === normNew
      );
      if (dupSameLevel) {
        showToast('هذا التخصص موجود بالفعل ضمن نفس المستوى', 'error');
        return;
      }
      if (type === 'sub' && state.medicalSpecialties.some(s => s.type === 'main' && normalizeArabic(s.nameAr) === normNew)) {
        showToast('لا يمكن إضافة تخصص فرعي مسجل مسبقاً كتخصص رئيسي مستقل', 'error');
        return;
      }

      try {
        const specialtyId = `${type}_${Date.now()}`;
        await setDoc(doc(db, 'medicalSpecialties', specialtyId), {
          specialtyId, nameAr, parentId, type, searchKeywords, isActive: true, sortOrder
        });
        showToast('تمت إضافة التخصص بنجاح');
        await refreshAllData();
      } catch (err) { showToast('تعذر الإضافة: ' + (err.code || err.message), 'error'); }
    });

    el.querySelectorAll('.toggle-spec-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const sid = btn.dataset.toggleSpec;
        const nextActive = btn.dataset.curActive !== '1';
        const specObj = state.medicalSpecialties.find(x => x.specialtyId === sid);
        if (!specObj) return;
        await setDoc(doc(db, 'medicalSpecialties', sid), { ...specObj, isActive: nextActive }, { merge: true });
        showToast(nextActive ? 'تم تفعيل التخصص' : 'تم إيقاف التخصص دون التأثير على الأطباء');
        await refreshAllData();
      });
    });

    el.querySelectorAll('.edit-spec-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const sid = btn.dataset.editSpec;
        const specObj = state.medicalSpecialties.find(x => x.specialtyId === sid);
        if (!specObj) return;
        const newName = prompt('أدخل الاسم الجديد للتخصص:', specObj.nameAr);
        if (!newName || !newName.trim()) return;
        const newSort = parseInt(prompt('ترتيب الظهور (رقم):', String(specObj.sortOrder || 1)) || String(specObj.sortOrder || 1), 10);
        await setDoc(doc(db, 'medicalSpecialties', sid), {
          ...specObj,
          nameAr: newName.trim(),
          sortOrder: isNaN(newSort) ? (specObj.sortOrder || 1) : newSort
        }, { merge: true });
        showToast('تم تحديث التخصص بنجاح');
        await refreshAllData();
      });
    });

    el.querySelectorAll('.approve-specreq-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const req = state.specialtyRequests.find(x => x.id === btn.dataset.approveSpecreq);
        if (!req) return;
        const specialtyId = `${req.type || 'main'}_${Date.now()}`;
        await setDoc(doc(db, 'medicalSpecialties', specialtyId), {
          specialtyId,
          nameAr: req.nameAr,
          parentId: req.type === 'sub' ? (req.parentId || '') : '',
          type: req.type || 'main',
          searchKeywords: [req.nameAr],
          isActive: true,
          sortOrder: 99
        });
        await updateDoc(doc(db, 'specialty_requests', req.id), { status: 'approved' });
        showToast('تم اعتماد وإضافة التخصص الجديد');
        await refreshAllData();
      });
    });

    el.querySelectorAll('.reject-specreq-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        await updateDoc(doc(db, 'specialty_requests', btn.dataset.rejectSpecreq), { status: 'rejected' });
        showToast('تم رفض طلب التخصص', 'warn');
        await refreshAllData();
      });
    });
  } else if (state.adminTab === 'hala_code') {
    renderAdminHalaCodePanel(el);
    return;
  } else if (state.adminTab === 'delegates') {
    renderAdminDelegatesPanel(el);
    return;
  } else if (state.adminTab === 'issues') {
    renderAdminIssuesPanel(el);
    return;
  } else if (state.adminTab === 'nurses') {
    renderAdminNursesPanel(el);
    return;
  } else if (state.adminTab === 'vets') {
    renderAdminVetsPanel(el);
    return;
  } else if (state.adminTab === 'app_version') {
    renderAdminAppVersionPanel(el);
    return;
  } else if (state.adminTab === 'taxi') {
    renderAdminTaxiPanel(el);
    return;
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
      ` : `<div class="card-box" style="text-align:center;">لا يوجد إعلان مصوّر نشط حالياً.</div>`}

      <div class="card-box" style="margin-top:12px;">
        <div class="page-head" style="margin-bottom:6px;">
          <h3 class="section-title" style="margin:0;">إعلانات الفيديو (الصفحة الرئيسية 3:1)</h3>
          <span class="pill-badge">${(state.videoAds?.items || []).length} فيديو</span>
        </div>
        <div style="margin:10px 0; padding:12px; border-radius:14px; border:1.5px solid rgba(122,14,43,0.28); background:rgba(212,164,55,0.06);">
          <strong style="display:block; font-size:13.5px; margin-bottom:4px; color:#7a0e2b;">الصور الإعلانية المتناوبة (مستقلة عن الفيديو)</strong>
          <p class="hint-text" style="margin:0 0 8px;">تظهر تلقائياً في الرئيسية مع عدّاد (1 / 3) ونقاط تنقّل وتدور كل 10 ثوانٍ، وتعمل بشكل مستقل تماماً عن إعلانات الفيديو.</p>
          <input id="adminBannerImgInput" type="file" accept="image/*" />
          <div style="display:flex; gap:6px; margin-top:8px;">
            <button id="publishBannerImgBtn" type="button" class="btn-gold" style="flex:1;">رفع وإضافة صورة للبانر</button>
            ${(state.bannerImages || []).length ? `<button id="clearBannerImgsBtn" type="button" class="btn-danger-soft">حذف الكل (${(state.bannerImages || []).length})</button>` : ''}
          </div>
          ${(state.bannerImages || []).length ? `<div style="display:grid; grid-template-columns:repeat(auto-fill,minmax(92px,1fr)); gap:8px; margin-top:10px;">
            ${(state.bannerImages || []).map(img => `
              <div style="position:relative; border-radius:10px; overflow:hidden; border:1px solid rgba(212,164,55,0.5);">
                <img src="${escapeHtml(img.url)}" style="width:100%; height:54px; object-fit:cover; display:block;" />
                <button type="button" class="del-single-banner-btn" data-bid="${escapeHtml(img.id)}" style="position:absolute; top:2px; left:2px; width:20px; height:20px; border:none; border-radius:50%; background:rgba(185,28,28,0.9); color:#fff; font-size:11px; font-weight:900; cursor:pointer; padding:0;">✕</button>
              </div>
            `).join('')}
          </div>` : ''}
        </div>
        <div class="hidden">
        </div>
        <p class="hint-text">تعمل الفيديوهات تلقائياً بالتسلسل وبشكل دائري. عند إيقافها أو عدم وجود فيديو تظهر صورة الغلاف «هلا بيك».</p>

        <div style="display:flex; gap:8px; margin-bottom:12px;">
          <button id="toggleVideoAdsPauseBtn" type="button" class="${state.videoAds?.isPaused ? 'btn-book' : 'btn-danger-soft'}" style="width:100%;">
            ${state.videoAds?.isPaused ? 'استئناف تشغيل إعلانات الفيديو' : 'إيقاف إعلانات الفيديو مؤقتاً'}
          </button>
        </div>

        <div class="field-group">
          <label>رفع فيديو إعلاني جديد (MP4 أو WebM - حد أقصى 25 ميجابايت)</label>
          <input id="adminVideoFileInput" type="file" accept="video/mp4,video/webm" />
        </div>
        <div class="field-group">
          <label>أو رابط فيديو مباشر (اختياري عند عدم استخدام الرفع المباشر)</label>
          <input id="adminVideoUrlInput" type="url" placeholder="https://.../ad.mp4" dir="ltr" />
        </div>
        <div class="field-group">
          <label>اسم تعريفي للإعلان (يظهر للإدارة فقط)</label>
          <input id="adminVideoTitleInput" type="text" placeholder="مثال: إعلان مستشفى الأمل" />
        </div>
        <label style="display:flex; align-items:center; gap:8px; font-size:13px; font-weight:700; margin-bottom:10px; cursor:pointer;">
          <input id="adminVideoSoundCheck" type="checkbox" style="width:auto;" />
          <span>تفعيل الصوت</span>
        </label>
        <div id="adminVideoUploadStatus" class="hint-text hidden" style="margin-bottom:8px; color:#5c0920; font-weight:700;"></div>
        <button id="publishVideoAdBtn" type="button" class="btn-primary">رفع ونشر الفيديو الإعلاني</button>
      </div>

      <div id="adminVideoListWrap" class="cards-stack" style="padding:0; margin-top:10px;">
        ${(state.videoAds?.items || []).length === 0
          ? `<div class="card-box" style="text-align:center;">لا توجد فيديوهات إعلانية منشورة حالياً (تظهر صورة الغلاف الثابتة).</div>`
          : [...state.videoAds.items].sort((a, b) => (a.order || 0) - (b.order || 0)).map((vid, idx, arr) => `
            <div class="doc-card" style="padding:12px;">
              <div class="doc-name-row">
                <strong>#${idx + 1} • ${escapeHtml(vid.title || 'فيديو إعلاني')}</strong>
                <span class="status-pill ${state.videoAds.isPaused ? 'pending' : 'open'}">${state.videoAds.isPaused ? 'متوقف مؤقتاً' : 'منشور'}</span>
              </div>
              <div class="hint-text" style="margin:4px 0;">
                الصوت: <strong>${vid.soundEnabled ? 'مفعّل' : 'صامت (افتراضي)'}</strong>
              </div>
              <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:6px;">
                <button type="button" data-vid-up="${escapeHtml(vid.id)}" class="btn-secondary vid-move-up-btn" ${idx === 0 ? 'disabled' : ''} style="padding:6px 10px; font-size:11px;">▲ تقديم</button>
                <button type="button" data-vid-down="${escapeHtml(vid.id)}" class="btn-secondary vid-move-down-btn" ${idx === arr.length - 1 ? 'disabled' : ''} style="padding:6px 10px; font-size:11px;">▼ تأخير</button>
                <button type="button" data-vid-sound="${escapeHtml(vid.id)}" class="btn-gold vid-sound-btn" style="padding:6px 10px; font-size:11px;">${vid.soundEnabled ? 'كتم الصوت' : 'تفعيل الصوت'}</button>
                <button type="button" data-vid-replace="${escapeHtml(vid.id)}" class="btn-secondary vid-replace-btn" style="padding:6px 10px; font-size:11px;">استبدال</button>
                <button type="button" data-vid-del="${escapeHtml(vid.id)}" class="btn-danger-soft vid-del-btn" style="padding:6px 10px; font-size:11px;">حذف</button>
              </div>
              <input type="file" accept="video/mp4,video/webm" data-vid-replace-file="${escapeHtml(vid.id)}" class="hidden vid-replace-file-input" />
            </div>
          `).join('')}
      </div>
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
        await logAdminAudit('delete_image_ad', 'app_ads', 'current', 'حذف الإعلان المصور');
        showToast('تم حذف الإعلان الحالي');
        await refreshAllData();
      });
    }

    const saveVideoPlaylist = async (nextItems, nextPaused = state.videoAds?.isPaused) => {
      const normalized = nextItems.map((x, i) => ({ ...x, order: i + 1 }));
      await setDoc(doc(db, 'app_ads', 'video_playlist'), {
        items: normalized,
        isPaused: Boolean(nextPaused),
        updatedAt: serverTimestamp()
      });
      state.videoAds = { items: normalized, isPaused: Boolean(nextPaused) };
      videoAdEngine.syncPlaylist(state.videoAds);
    };

    const uploadValidatedVideo = (file, statusEl) => new Promise((resolve, reject) => {
      if (!navigator.onLine) {
        reject(new Error('لا يوجد اتصال بالإنترنت لإتمام الرفع'));
        return;
      }
      const allowedTypes = ['video/mp4', 'video/webm'];
      if (!allowedTypes.includes(file.type)) {
        reject(new Error('يرجى اختيار ملف فيديو بصيغة MP4 أو WebM فقط'));
        return;
      }
      const maxBytes = 25 * 1024 * 1024;
      if (file.size <= 0 || file.size > maxBytes) {
        reject(new Error('حجم الفيديو يجب أن لا يتجاوز 25 ميجابايت'));
        return;
      }
      const safeExt = file.type === 'video/webm' ? 'webm' : 'mp4';
      const path = `video_ads/ad_${Date.now()}_${generateSecureToken(6)}.${safeExt}`;
      const sRef = storageRef(storage, path);
      const task = uploadBytesResumable(sRef, file, { contentType: file.type });

      task.on('state_changed',
        snap => {
          const pct = snap.totalBytes ? Math.round((snap.bytesTransferred / snap.totalBytes) * 100) : 0;
          if (statusEl) {
            statusEl.classList.remove('hidden');
            statusEl.textContent = `جاري رفع الفيديو... ${pct}%`;
          }
        },
        err => reject(new Error('فشل رفع الفيديو: ' + (err.code || err.message))),
        async () => {
          try {
            const url = await getDownloadURL(task.snapshot.ref);
            resolve({ url, storagePath: path });
          } catch (e) {
            reject(e);
          }
        }
      );
    });

    document.getElementById('toggleVideoAdsPauseBtn')?.addEventListener('click', async () => {
      if (!isAdminUser()) return;
      try {
        const nextPaused = !Boolean(state.videoAds?.isPaused);
        await saveVideoPlaylist(state.videoAds?.items || [], nextPaused);
        await logAdminAudit(nextPaused ? 'pause_video_ads' : 'resume_video_ads', 'app_ads', 'video_playlist', '');
        showToast(nextPaused ? 'تم إيقاف إعلانات الفيديو مؤقتاً' : 'تم استئناف تشغيل إعلانات الفيديو');
        renderAdminList();
      } catch (err) {
        showToast('تعذر تحديث الحالة: ' + (err.code || err.message), 'error');
      }
    });

    document.getElementById('publishVideoAdBtn')?.addEventListener('click', async () => {
      if (!isAdminUser() || videoAdEngine.isUploading) return;
      if (!navigator.onLine) {
        showToast('يرجى التأكد من توفر اتصال الإنترنت قبل النشر', 'error');
        return;
      }
      const file = document.getElementById('adminVideoFileInput')?.files?.[0];
      const directUrl = (document.getElementById('adminVideoUrlInput')?.value || '').trim();
      const title = (document.getElementById('adminVideoTitleInput')?.value || '').trim() || 'فيديو إعلاني';
      const soundEnabled = Boolean(document.getElementById('adminVideoSoundCheck')?.checked);
      const statusEl = document.getElementById('adminVideoUploadStatus');
      const btn = document.getElementById('publishVideoAdBtn');

      if (!file && !directUrl) {
        showToast('يرجى اختيار ملف فيديو أو إدخال رابط مباشر', 'error');
        return;
      }

      videoAdEngine.isUploading = true;
      if (btn) btn.disabled = true;
      try {
        let finalUrl = directUrl;
        let storagePath = '';
        if (file) {
          const uploaded = await uploadValidatedVideo(file, statusEl);
          finalUrl = uploaded.url;
          storagePath = uploaded.storagePath;
        } else if (!/^https:\/\//i.test(finalUrl)) {
          throw new Error('يجب أن يبدأ رابط الفيديو بـ https://');
        }

        const currentItems = [...(state.videoAds?.items || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
        const newEntry = {
          id: 'vid_' + Date.now() + '_' + generateSecureToken(4),
          title,
          url: finalUrl,
          storagePath,
          soundEnabled,
          order: currentItems.length + 1,
          createdAt: new Date().toISOString()
        };
        currentItems.push(newEntry);
        await saveVideoPlaylist(currentItems, state.videoAds?.isPaused || false);
        await logAdminAudit('publish_video_ad', 'app_ads', newEntry.id, title);
        showToast('تم رفع ونشر الفيديو الإعلاني بنجاح');
        renderAdminList();
      } catch (err) {
        showToast(err.message || 'تعذر نشر الفيديو', 'error');
      } finally {
        videoAdEngine.isUploading = false;
        if (btn) btn.disabled = false;
        if (statusEl) statusEl.classList.add('hidden');
      }
    });

    el.querySelectorAll('.vid-move-up-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.vidUp;
        const arr = [...(state.videoAds?.items || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
        const idx = arr.findIndex(x => x.id === id);
        if (idx <= 0) return;
        [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
        await saveVideoPlaylist(arr);
        await logAdminAudit('reorder_video_ads', 'app_ads', id, 'تقديم الترتيب');
        renderAdminList();
      });
    });

    el.querySelectorAll('.vid-move-down-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.vidDown;
        const arr = [...(state.videoAds?.items || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
        const idx = arr.findIndex(x => x.id === id);
        if (idx < 0 || idx >= arr.length - 1) return;
        [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
        await saveVideoPlaylist(arr);
        await logAdminAudit('reorder_video_ads', 'app_ads', id, 'تأخير الترتيب');
        renderAdminList();
      });
    });

    el.querySelectorAll('.vid-sound-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.vidSound;
        const arr = [...(state.videoAds?.items || [])].map(x => x.id === id ? { ...x, soundEnabled: !x.soundEnabled } : x);
        await saveVideoPlaylist(arr);
        await logAdminAudit('toggle_video_sound', 'app_ads', id, '');
        showToast('تم تحديث إعداد الصوت');
        renderAdminList();
      });
    });

    el.querySelectorAll('.vid-replace-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        if (videoAdEngine.isUploading) return;
        const id = btn.dataset.vidReplace;
        el.querySelector(`.vid-replace-file-input[data-vid-replace-file="${id}"]`)?.click();
      });
    });

    el.querySelectorAll('.vid-replace-file-input').forEach(inp => {
      inp.addEventListener('change', async e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file || !isAdminUser() || videoAdEngine.isUploading) return;
        const id = inp.dataset.vidReplaceFile;
        const statusEl = document.getElementById('adminVideoUploadStatus');
        videoAdEngine.isUploading = true;
        try {
          const uploaded = await uploadValidatedVideo(file, statusEl);
          const oldItem = (state.videoAds?.items || []).find(x => x.id === id);
          const nextArr = (state.videoAds?.items || []).map(x =>
            x.id === id ? { ...x, url: uploaded.url, storagePath: uploaded.storagePath, updatedAt: new Date().toISOString() } : x
          );
          await saveVideoPlaylist(nextArr);
          if (oldItem?.storagePath) {
            deleteObject(storageRef(storage, oldItem.storagePath)).catch(() => {});
          }
          await logAdminAudit('replace_video_ad', 'app_ads', id, 'استبدال فيديو');
          showToast('تم استبدال الفيديو بنجاح');
          renderAdminList();
        } catch (err) {
          showToast(err.message || 'فشل استبدال الفيديو؛ بقي الإعلان السابق كما هو', 'error');
        } finally {
          videoAdEngine.isUploading = false;
          if (statusEl) statusEl.classList.add('hidden');
        }
      });
    });

    el.querySelectorAll('.vid-del-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.vidDel;
        const target = (state.videoAds?.items || []).find(x => x.id === id);
        const nextArr = (state.videoAds?.items || []).filter(x => x.id !== id);
        await saveVideoPlaylist(nextArr);
        if (target?.storagePath) {
          deleteObject(storageRef(storage, target.storagePath)).catch(() => {});
        }
        await logAdminAudit('delete_video_ad', 'app_ads', id, target?.title || '');
        showToast('تم حذف الفيديو الإعلاني');
        renderAdminList();
      });
    });

  }

  el.querySelectorAll('.zoom-trigger').forEach(img => {
    img.addEventListener('click', () => {
      document.getElementById('zoomedImgEl').src = img.src;
      openModal('imageZoomModal');
    });
  });
  el.querySelectorAll('.approve-doc-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const docId = btn.dataset.approveId;
      const d = state.doctors.find(x => x.id === docId);
      const updates = { status: 'approved', isActive: true, secretaryUserId: d?.secretaryUserId || null, activationCode: d?.activationCode || generate7DigitCode() };
      if (d?.planType === 'vip') {
        const now = new Date();
        updates.isVip = true;
        updates.vipStatus = 'active';
        updates.vipFee = 0;
        updates.vipStartAt = now.toISOString();
        updates.vipExpiresAt = null;
        updates.vipHistory = [{ date: now.toISOString(), amount: 0, type: 'اشتراك دائم' }];
      }
      await updateDoc(doc(db, 'doctors', docId), updates);
      await logAdminAudit('approve_doctor', 'doctor', docId, d?.name || docId);
      showToast('تمت الموافقة ونشر الطبيب في محافظته');
      await refreshAllData();
    });
  });

  el.querySelectorAll('.approve-sec-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const reqId = btn.dataset.approveSec;
      const r = state.secretaryRequests.find(x => x.id === reqId);
      if (!r) return;
      const docObj = state.doctors.find(d => d.id === r.doctorId);
      if (docObj?.secretaryUserId && docObj.secretaryUserId !== r.userId) {
        showToast('هذه العيادة مرتبطة بسكرتير آخر بالفعل', 'error');
        return;
      }
      await updateDoc(doc(db, 'doctors', r.doctorId), {
        secretaryUserId: r.userId,
        secretaryName: r.secName,
        secretaryPhone: r.secPhone
      });
      await updateDoc(doc(db, 'secretary_requests', reqId), { status: 'approved' });
      showToast('تمت الموافقة وربط السكرتير بالعيادة بنجاح');
      await refreshAllData();
    });
  });
  el.querySelectorAll('.reject-sec-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      await updateDoc(doc(db, 'secretary_requests', btn.dataset.rejectSec), { status: 'rejected' });
      showToast('تم رفض طلب السكرتير', 'warn');
      await refreshAllData();
    });
  });

  el.querySelectorAll('.vip-approve-btn, .vip-renew-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const docId = btn.dataset.vipApprove || btn.dataset.vipRenew;
      const d = state.doctors.find(x => x.id === docId);
      const now = new Date();
      const prevHist = Array.isArray(d?.vipHistory) ? d.vipHistory : [];
      const newEntry = { date: now.toISOString(), amount: 0, type: 'تفعيل اشتراك دائم' };
      await updateDoc(doc(db, 'doctors', docId), {
        isVip: true,
        vipStatus: 'active',
        vipFee: 0,
        vipStartAt: d?.vipStartAt || now.toISOString(),
        vipExpiresAt: null,
        vipHistory: [...prevHist, newEntry]
      });
      showToast('تم تفعيل الاشتراك المميز VIP الدائم بنجاح');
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

}

function renderSecretaryRegBox() {
  try { refreshHalaCodeListeners(); } catch (_) {}
  const sub = document.getElementById('moreSecRegSub');
  if (!sub || !state.user) return;
  if (state.secDoctor && state.secDoctor.secretaryUserId === state.user.uid) {
    sub.textContent = `مرتبط لدى: ${getDoctorDisplayName(state.secDoctor)}`;
    return;
  }
  const req = state.mySecRequest;
  if (req && req.status === 'pending') {
    sub.textContent = `طلبك قيد المراجعة (${req.doctorName || ''})`;
    return;
  }
  if (req && req.status === 'rejected') {
    sub.textContent = 'رُفض الطلب السابق — أعد المحاولة بباركود صحيح';
    return;
  }
  sub.textContent = 'الربط المباشر بعيادة الطبيب';
}

function syncSettingsLinksFromAbout() {
  const about = document.getElementById('aboutModal');
  if (!about) return;
  const waContact = about.querySelector('a[href*="wa.me/"]')?.getAttribute('href') || '';
  const waChannel = about.querySelector('a[href*="whatsapp.com/channel/"]')?.getAttribute('href') || '';
  const fbPage = about.querySelector('a[href*="facebook.com/"]')?.getAttribute('href') || '';
  const cEl = document.getElementById('settingsWaContactLink');
  const chEl = document.getElementById('settingsWaChannelLink');
  const fbEl = document.getElementById('settingsFbPageLink');
  if (cEl && waContact) cEl.href = waContact;
  if (chEl && waChannel) chEl.href = waChannel;
  if (fbEl && fbPage) fbEl.href = fbPage;
}

let gpsDismissedThisVisit = false;
function checkGpsOnEntry(forceShow = false) {
  if (!navigator.geolocation) return;
  if (!forceShow && gpsDismissedThisVisit) return;
  navigator.geolocation.getCurrentPosition(
    pos => {
      state.userCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      closeModal('gpsPromptModal');
    },
    () => {
      if (!gpsDismissedThisVisit || forceShow) {
        openModal('gpsPromptModal');
      }
    },
    { enableHighAccuracy: false, timeout: 6000, maximumAge: 60000 }
  );
}

function switchTab(tabId, fromPopState = false, skipTaxiAuto = false) {
  if (!fromPopState && tabId !== state.currentTab) {
    try {
      history.pushState({ appScreen: tabId, modalId: null }, '');
    } catch (_) {}
  }
  state.currentTab = tabId;
  ['viewHome', 'viewFavorites', 'viewMore', 'viewSettings', 'viewWallet', 'viewHalaVouchers', 'viewDelegateReg', 'viewDelegatePanel', 'viewTaxi', 'viewPharmacies', 'viewHospitals', 'viewBookings', 'viewDoctorReg', 'viewSecretary', 'viewAccount', 'viewAdmin'].forEach(id => {
    document.getElementById(id).classList.toggle('hidden', id !== tabId);
  });
  const moreGroup = ['viewPharmacies', 'viewHospitals', 'viewAccount', 'viewSettings', 'viewWallet', 'viewHalaVouchers', 'viewDoctorReg', 'viewDelegateReg', 'viewDelegatePanel'];
  const isDocOwner = Boolean(state.myDoctorProfile && state.myDoctorProfile.status === 'approved');
  if (isDocOwner && tabId === 'viewDoctorReg') moreGroup.push('viewDoctorReg');
  document.querySelectorAll('.nav-btn').forEach(b => {
    const match = b.dataset.tab === tabId || (b.dataset.tab === 'viewMore' && moreGroup.includes(tabId));
    b.classList.toggle('active', match);
  });
  if (tabId === 'viewFavorites') renderFavorites();
  if (tabId === 'viewTaxi' && !skipTaxiAuto) openTaxiView();
  if (tabId === 'viewDelegatePanel') renderDelegateTaxiSection(document.getElementById('delegateTaxiWrap'));
  if (tabId === 'viewHalaVouchers') { refreshHalaCodeListeners(); renderWalletHalaSection(); }
  if (tabId === 'viewSecretary') { refreshHalaCodeListeners(); renderSecretaryHalaCard(); }
  if (tabId === 'viewHospitals' && !state.userCoords) {
    requestUserLocationForHospitals(true);
  }
  videoAdEngine.onTabChanged(tabId);
}

document.addEventListener('DOMContentLoaded', async () => {
  initThemeFromStorage();
  initHalaCodeModule({ db, auth, state, showToast, isAdminUser, escapeHtml, getDoctorDisplayName });
  initTaxiModule({ db, auth, state, showToast, isAdminUser, escapeHtml, compressImageFile });
  document.getElementById('backFromTaxiBtn')?.addEventListener('click', () => switchTab('viewMore'));
  document.getElementById('openCaptainRegBtn')?.addEventListener('click', () => { switchTab('viewTaxi', false, true); openCaptainView(); });
  document.getElementById('openFieldCaptainBtn')?.addEventListener('click', () => { switchTab('viewTaxi', false, true); openFieldCaptainView(); });
  document.getElementById('bookCallSecBtn')?.addEventListener('click', () => {
    startPatientCallByDoctor(state.selectedDocForBook);
  });
  populateSelects();

  initLanguageFromStorage();
  acquireWakeLockIfEnabled();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') acquireWakeLockIfEnabled();
  });
  document.getElementById('appThemeToggleBtn')?.addEventListener('click', () => {
    const next = document.body.classList.contains('dark-mode') ? 'light' : 'dark';
    applyTheme(next);
  });
  document.getElementById('wakeLockToggleBtn')?.addEventListener('click', toggleWakeLock);
  document.getElementById('openLangModalBtn')?.addEventListener('click', () => openModal('langModal'));
  document.getElementById('closeLangModalBtn')?.addEventListener('click', () => closeModal('langModal'));
  document.querySelectorAll('[data-lang-pick]').forEach(b => {
    b.addEventListener('click', () => {
      applyLanguage(b.dataset.langPick);
      closeModal('langModal');
      showToast(b.dataset.langPick === 'en' ? 'Language switched to English' : 'تم تحويل لغة التطبيق إلى العربية');
    });
  });
  document.getElementById('openDelegateRegBtn')?.addEventListener('click', async () => {
    await checkMyDelegateStatus();
    if (state.isApprovedDelegate) {
      renderDelegateMyLogs();
      switchTab('viewDelegatePanel');
    } else {
      const sel = document.getElementById('delGovSelect');
      if (sel && !sel.options.length) sel.innerHTML = GOVERNORATES.map(g => `<option value="${g}">${g}</option>`).join('');
      switchTab('viewDelegateReg');
    }
  });
  document.getElementById('delClearMyLogBtn')?.addEventListener('click', async () => {
    const ok = window.confirm('هل تريد محو سجلاتك من صفحتك الخاصة؟ (يبقى السجل محفوظاً لدى الإدارة)');
    if (!ok) return;
    try {
      const uid = state.user?.uid;
      if (!uid) return;
      const myDocs = state.doctors.filter(x => x.registeredByDelegateUid === uid && !x.clearedByDelegate);
      const myPharms = state.pharmacies.filter(x => x.registeredByDelegateUid === uid && !x.clearedByDelegate);
      await Promise.all([
        ...myDocs.map(x => updateDoc(doc(db, 'doctors', x.id), { clearedByDelegate: true })),
        ...myPharms.map(x => updateDoc(doc(db, 'pharmacies', x.id), { clearedByDelegate: true }))
      ]);
      myDocs.forEach(x => { x.clearedByDelegate = true; });
      myPharms.forEach(x => { x.clearedByDelegate = true; });
      renderDelegateMyLogs();
      showToast('تم محو سجلاتك من صفحتك الخاصة بنجاح');
    } catch (err) {
      showToast('تعذر محو السجل: ' + (err.message || ''), 'error');
    }
  });
  document.getElementById('backFromDelegateRegBtn')?.addEventListener('click', () => switchTab('viewSettings'));
  document.getElementById('openDelegatePanelBtn')?.addEventListener('click', () => switchTab('viewDelegatePanel'));
  document.getElementById('backFromDelegatePanelBtn')?.addEventListener('click', () => switchTab('viewSettings'));
  document.getElementById('delAddDoctorBtn')?.addEventListener('click', () => {
    switchTab('viewDoctorReg');
    const checkedPlan = document.querySelector('input[name="docPlan"]:checked');
    if (checkedPlan) checkedPlan.dispatchEvent(new Event('change'));
  });
  document.getElementById('delAddPharmacyBtn')?.addEventListener('click', () => openModal('pharmacyModal'));
  document.getElementById('delegateRegForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    if (!state.user?.uid) { showToast('يرجى تسجيل الدخول أولاً', 'error'); return; }
    const fAv = document.getElementById('delAvatarInput')?.files?.[0];
    const f1 = document.getElementById('delIdFrontInput')?.files?.[0];
    const f2 = document.getElementById('delIdBackInput')?.files?.[0];
    if (!fAv || !f1 || !f2) { showToast('يرجى إرفاق الصورة الشخصية وصورتي البطاقة الوطنية الأمامية والخلفية', 'error'); return; }
    const btn = document.getElementById('delSubmitBtn');
    if (btn) btn.disabled = true;
    try {
      showToast('جاري رفع البطاقة الوطنية وإرسال الطلب...');
      const avatarUrl = await compressImageFile(fAv, 450, 0.78);
      const frontUrl = await compressImageFile(f1, 900, 0.8);
      const backUrl = await compressImageFile(f2, 900, 0.8);
      await setDoc(doc(db, 'delegate_requests', state.user.uid), {
        avatarUrl,
        userId: state.user.uid,
        fullName: document.getElementById('delFullNameInput').value.trim(),
        phone: normalizePhone(document.getElementById('delPhoneInput').value),
        gov: document.getElementById('delGovSelect').value,
        district: document.getElementById('delDistrictInput').value.trim(),
        idFrontUrl: frontUrl,
        idBackUrl: backUrl,
        status: 'pending',
        createdAt: serverTimestamp()
      });
      showToast('تم إرسال طلب تسجيل المندوب بنجاح؛ بانتظار موافقة الإدارة');
      await checkMyDelegateStatus();
    } catch (err) {
      showToast('تعذر إرسال الطلب: ' + (err.code || err.message), 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  document.getElementById('openWalletBtn')?.addEventListener('click', () => switchTab('viewWallet'));
  document.getElementById('openHalaVouchersBtn')?.addEventListener('click', () => switchTab('viewHalaVouchers'));
  document.getElementById('backFromHalaVouchersBtn')?.addEventListener('click', () => switchTab('viewSettings'));
  document.getElementById('backFromWalletBtn')?.addEventListener('click', () => switchTab('viewSettings'));
  document.getElementById('backFromSettingsBtn')?.addEventListener('click', () => switchTab('viewMore'));
  document.getElementById('moreSecRegBtn')?.addEventListener('click', () => {
    if (state.secDoctor && state.secDoctor.secretaryUserId === state.user?.uid) {
      showToast(`أنت مرتبط بالفعل كسكرتير لدى ${getDoctorDisplayName(state.secDoctor)}`);
      return;
    }
    if (state.mySecRequest && state.mySecRequest.status === 'pending') {
      showToast('طلبك للربط كسكرتير قيد مراجعة الإدارة حالياً');
      return;
    }
    openModal('secretaryRegModal');
  });
  syncSettingsLinksFromAbout();
  document.getElementById('gpsEnableBtn')?.addEventListener('click', () => {
    if (!navigator.geolocation) {
      showToast('تحديد الموقع غير مدعوم على هذا الجهاز', 'error');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      pos => {
        state.userCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        closeModal('gpsPromptModal');
        showToast('تم تفعيل الموقع بنجاح');
      },
      err => {
        const msg = err && err.code === 1
          ? 'تم رفض إذن الموقع — يرجى السماح بالوصول للموقع من إعدادات المتصفح'
          : 'مفتاح الموقع (GPS) مطفأ في الهاتف — لا يمكن للمتصفح تشغيله تلقائياً، يرجى تفعيله من شريط الإشعارات ثم إعادة المحاولة';
        showToast(msg, 'warn');
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  });
  const dismissGps = () => {
    gpsDismissedThisVisit = true;
    closeModal('gpsPromptModal');
  };
  document.getElementById('gpsSkipBtn')?.addEventListener('click', dismissGps);
  document.getElementById('closeGpsPromptBtn')?.addEventListener('click', dismissGps);
  setTimeout(() => checkGpsOnEntry(false), 1200);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      gpsDismissedThisVisit = false;
      checkGpsOnEntry(false);
    }
  });
  document.querySelectorAll('[data-more-tab]').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.moreTab));
  });


  document.addEventListener('click', e => {
    const openBtn = e.target.closest('.js-open-map');
    if (openBtn) {
      const lat = parseFloat(openBtn.dataset.lat);
      const lng = parseFloat(openBtn.dataset.lng);
      openInGoogleMapsApp(lat, lng, openBtn.dataset.label || '', openBtn.dataset.url || 'https://www.google.com/maps');
      return;
    }
    const shareBtn = e.target.closest('.js-share-map');
    if (shareBtn) {
      shareLocationUrl(shareBtn.dataset.label || 'الموقع', shareBtn.dataset.url || 'https://www.google.com/maps');
    }
  });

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
      const ptrEl = document.getElementById('ptrSpinnerWrap');
      if (ptrEl) ptrEl.classList.remove('hidden');
      try {
        await refreshAllData();
      } finally {
        if (ptrEl) ptrEl.classList.add('hidden');
      }
    }
  }, { passive: true });

  // استعادة فورية من الذاكرة المحلية لتجنب وميض شاشة التسجيل عند فتح التطبيق
  const cached = loadProfileCache();
  if (cached && cached.uid) {
    await enterMainApp(cached, true);
  }

  // مهلة أمان لمنع بقاء شاشة التحميل معلّقة في حال بطء الشبكة أو تأخر الاستعادة
  setTimeout(() => {
    const bootEl = document.getElementById('bootLoader');
    if (bootEl && !bootEl.classList.contains('hidden')) {
      showScreen('authScreen');
    }
  }, 5000);

  document.getElementById('googleLoginBtn').addEventListener('click', async () => {
    clearStoredSessionRef();
    state.activeSessionId = null;
    state.adminSessionId = null;
    try {
      const res = await signInWithPopup(auth, googleProvider);
      await handleSignedInUser(res.user);
    } catch (err) {
      const code = err?.code || '';
      if (code === 'auth/popup-blocked' || code === 'auth/cancelled-popup-request' || code === 'auth/internal-error' || code === 'auth/popup-closed-by-user') {
        await signInWithRedirect(auth, googleProvider);
      } else {
        logSecurityAudit('login_failed', 'auth', 'google_popup', '', code || err.message);
        showToast('تعذر تسجيل الدخول: ' + (code || err.message), 'warn');
      }
    }
  });

  document.getElementById('completeRegBtn').addEventListener('click', async () => {
    const u = auth.currentUser;
    if (!u || state.isSubmitting) return;
    const name = document.getElementById('profileNameInput').value.trim();
    const phone = normalizePhone(document.getElementById('profilePhoneInput').value);
    const gov = document.getElementById('profileGovSelect').value;

    if (name.split(/\s+/).filter(Boolean).length < 3) {
      showToast('يرجى إدخال الاسم الحقيقي الثلاثي (ثلاث كلمات على الأقل)', 'error');
      return;
    }
    if (phone.length < 10) {
      showToast('يرجى إدخال رقم هاتف صحيح', 'error');
      return;
    }

    state.isSubmitting = true;
    const btn = document.getElementById('completeRegBtn');
    btn.disabled = true;

    try {
      let photoUrl = '';
      const photoFile = document.getElementById('profilePhotoInput').files[0];
      if (photoFile) photoUrl = await compressImageFile(photoFile, 300, 0.75);

      const profile = { uid: u.uid, name, email: u.email || '', phone, gov, photoUrl, role: 'patient', createdAt: serverTimestamp() };
      await setDoc(doc(db, 'users', u.uid), profile);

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
  const renderBasraDistrictsStep = () => {
    const wrap = document.getElementById('districtStepWrap');
    const grid = document.getElementById('districtGrid');
    if (!wrap || !grid) return;
    wrap.classList.remove('hidden');
    grid.innerHTML = BASRA_GROUPS.map(grp =>
      `<div class="del-group-title">${escapeHtml(grp.title)}</div>` +
      grp.items.map(dist =>
        `<button type="button" data-district="${escapeHtml(dist)}" class="gov-pick-btn ${dist === (state.activeDistrict || 'الكل') ? 'active' : ''}">${escapeHtml(dist)}</button>`
      ).join('')
    ).join('');
    grid.querySelectorAll('[data-district]').forEach(dbtn => dbtn.addEventListener('click', () => {
      state.activeDistrict = dbtn.dataset.district;
      closeModal('govModal');
      renderDoctors();
      renderPharmacies();
    }));
  };
  const openGovPicker = () => {
    const wrap = document.getElementById('districtStepWrap');
    if (wrap) wrap.classList.toggle('hidden', state.activeGov !== 'البصرة');
    if (state.activeGov === 'البصرة') renderBasraDistrictsStep();
    document.getElementById('govGrid').innerHTML = GOVERNORATES.map(g =>
      `<button type="button" data-gov="${g}" class="gov-pick-btn ${g === state.activeGov ? 'active' : ''}">${g}</button>`
    ).join('');
    document.querySelectorAll('.gov-pick-btn[data-gov]').forEach(b => b.addEventListener('click', () => {
      state.activeGov = b.dataset.gov;
      state.activeDistrict = 'الكل';
      if (state.activeGov === 'البصرة') {
        renderBasraDistrictsStep();
        document.querySelectorAll('.gov-pick-btn[data-gov]').forEach(x => x.classList.toggle('active', x.dataset.gov === 'البصرة'));
      } else {
        closeModal('govModal');
        renderDoctors();
        renderPharmacies();
      }
    }));
    openModal('govModal');
  };
  document.getElementById('openGovModalBtn').addEventListener('click', openGovPicker);
  document.getElementById('closeGovModalBtn').addEventListener('click', () => closeModal('govModal'));

  // التقديم لإظهار الصيدلية داخل هلا بيك
  document.getElementById('pharmApplyMiniBtn').addEventListener('click', () => {
    const p = state.myPharmacyProfile;
    if (p && (p.status === 'pending' || p.status === 'approved')) {
      showToast('لديك صيدلية مسبقاً', 'warn');
      return;
    }
    state.tempPharmCoords = null;
    openModal('pharmacyModal');
  });
  document.getElementById('closePharmModalBtn').addEventListener('click', () => closeModal('pharmacyModal'));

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

  document.getElementById('openAboutBtn').addEventListener('click', () => openModal('aboutModal'));
  document.getElementById('closeAboutBtn').addEventListener('click', () => closeModal('aboutModal'));
  document.getElementById('closeAdFullscreenBtn').addEventListener('click', async () => {
    closeModal('adFullscreenModal');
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
        registeredByDelegateUid: state.isApprovedDelegate ? state.user.uid : null,
        clearedByDelegate: false,
        name: document.getElementById('pharmNameInput').value.trim(),
        phone: normalizePhone(document.getElementById('pharmPhoneInput').value),
        gov: document.getElementById('pharmGovInput').value,
        district: document.getElementById('pharmDistrictInput').value.trim(),
        neighborhood: document.getElementById('pharmNeighborhoodInput').value.trim(),
        street: document.getElementById('pharmStreetInput').value.trim(),
        openTime: document.getElementById('pharmOpenInput').value.trim(),
        closeTime: document.getElementById('pharmCloseInput').value.trim(),
        workDays: readCheckedDays('pharmWorkDaysGrid'),
        offDays: ALL_WEEK_DAYS.filter(x => !readCheckedDays('pharmWorkDaysGrid').includes(x)),
        location: document.getElementById('pharmLocationInput').value.trim(),
        lat: (state.tempPharmCoords || parseLatLng(document.getElementById('pharmLocationInput').value))?.lat ?? null,
        lng: (state.tempPharmCoords || parseLatLng(document.getElementById('pharmLocationInput').value))?.lng ?? null,
        photoUrl, licensePhotoUrl,
        paymentMethod: 'free', paymentFee: 0,
        status: 'pending', isActive: false, isOpenNow: true, createdAt: serverTimestamp()
      });
      closeModal('pharmacyModal');
      showToast('تم إرسال طلب الصيدلية، بانتظار موافقة الإدارة');
      await refreshAllData();
    } catch (err) {
      showToast('تعذر إرسال طلب الصيدلية: ' + (err.code || err.message), 'error');
    } finally {
      state.isSubmitting = false;
      btn.disabled = false;
    }
  });

  document.getElementById('closeBookModalBtn').addEventListener('click', () => closeModal('bookingModal'));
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
    const isApp = state.bookingMode === 'appointment';
    const patientPhone = normalizePhone(document.getElementById('bookPatientPhoneInput')?.value || '');
    if (isApp && patientPhone.length < 10) {
      showToast('يرجى إدخال رقم هاتف صحيح للمريض للتواصل', 'error');
      document.getElementById('bookPatientPhoneInput')?.focus();
      return;
    }
    const selectedPay = document.querySelector('input[name="payMethod"]:checked')?.value || 'cash_clinic';
    if (isApp || selectedPay === 'superqi') {
      showToast('الدفع عبر سوبر كي غير متاح حالياً (قريباً)', 'warn');
      return;
    }
    state.isSubmitting = true;
    const btn = document.getElementById('confirmBookBtn');
    btn.disabled = true;

    try {
      const payMethod = selectedPay;
      const offsetDays = state.selectedDay === 'غداً' ? 1 : 0;
      const targetDate = isApp ? '' : getLocalDateStr(offsetDays);
      const bookingRef = doc(collection(db, 'bookings'));
      const lockRef = doc(db, 'booking_locks', `${state.user.uid}_${d.id}`);
      const paymentRef = payMethod === 'superqi' ? `SQ-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}` : '';

      const medicalNote = (document.getElementById('bookMedicalNoteInput')?.value || '').trim();
      let e2eePayload = null;
      if (medicalNote) {
        const recipients = {};
        if (d.userId && d.e2eePublicKey) recipients[d.userId] = d.e2eePublicKey;
        try {
          e2eePayload = await encryptMedicalPayload(state.user.uid, { medicalNote }, recipients);
        } catch (encErr) {
          showToast('تعذر تشفير الملاحظة الطبية: ' + (encErr.message || ''), 'error');
          state.isSubmitting = false;
          btn.disabled = false;
          return;
        }
      }

      const batch = writeBatch(db);
      batch.set(lockRef, { patientId: state.user.uid, doctorId: d.id, bookingId: bookingRef.id, createdAt: serverTimestamp() });
      const bookingData = {
        doctorId: d.id, doctorName: d.name, clinic: d.clinic,
        bookingType: state.bookingMode,
        patientId: state.user.uid, patientName: state.user.name || 'مريض', patientFullName: fullName,
        patientPhone: isApp ? patientPhone : (state.user.phone || ''),
        patientGovernorate: state.user.gov || '',
        day: isApp ? 'موعد' : state.selectedDay, targetDate, queueNumber: null, baseFee: Number(d.fee || 0), platformFee: Number(state.platformFeeIqd || 0), fee: getFinalBookingFee(d.fee),
        paymentMethod: payMethod,
        paymentRef,
        paymentStatus: payMethod === 'superqi' ? 'paid' : 'unpaid',
        status: 'pending', createdAt: serverTimestamp()
      };
      if (e2eePayload) bookingData.e2eePayload = e2eePayload;
      batch.set(bookingRef, bookingData);
      await batch.commit();

      const noteEl = document.getElementById('bookMedicalNoteInput');
      if (noteEl) noteEl.value = '';
      closeModal('bookingModal');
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
    const chosenPlan = document.querySelector('input[name="docPlan"]:checked')?.value || 'standard';
    if (chosenPlan === 'featured' && !state.isApprovedDelegate) {
      showToast('الاشتراك المدفوع في ميزة الأطباء المميزون سيكون متاحاً قريباً — التسجيل المجاني متاح عبر المندوب المعتمد فقط', 'warn');
      return;
    }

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

      const primaryGrp = state.docSpecialtyGroups[0];
      if (!primaryGrp || !primaryGrp.mainSpecialtyId) {
        showToast('يرجى اختيار التخصص الرئيسي أولاً', 'error');
        state.isSubmitting = false;
        btn.disabled = false;
        return;
      }
      const validGroups = state.docSpecialtyGroups.filter(g => g.mainSpecialtyId);
      const specsPayload = validGroups.map(g => {
        const mObj = state.medicalSpecialties.find(x => x.specialtyId === g.mainSpecialtyId);
        const sObjs = g.noSub ? [] : state.medicalSpecialties.filter(x => g.subSpecialtyIds.includes(x.specialtyId));
        return {
          mainSpecialtyId: g.mainSpecialtyId,
          mainSpecialtyName: mObj ? mObj.nameAr : '',
          subSpecialtyIds: g.noSub ? [] : [...g.subSpecialtyIds],
          subSpecialtyNames: sObjs.map(s => s.nameAr)
        };
      });
      const primarySpec = specsPayload[0];

      const planType = document.querySelector('input[name="docPlan"]:checked')?.value || 'standard';
      const regFee = (planType === 'featured' && !state.isApprovedDelegate) ? 100000 : 0;
      const docLocRaw = (document.getElementById('docLocationInput')?.value || '').trim();
      const docCoords = state.tempDocCoords || parseLatLng(docLocRaw);
      if (planType === 'vip' && !docCoords) {
        showToast('يرجى تحديد الموقع الجغرافي الدقيق للعيادة (GPS) للاشتراك المميز VIP', 'error');
        state.isSubmitting = false;
        btn.disabled = false;
        return;
      }
      await setDoc(doc(db, 'doctors', state.user.uid), {
        userId: state.user.uid,
        registeredByDelegateUid: state.isApprovedDelegate ? state.user.uid : null,
        clearedByDelegate: false,
        planType,
        registrationFee: regFee,
        vipStatus: planType === 'vip' ? 'pending' : 'none',
        isVip: false,
        isFeatured: planType === 'featured',
        paidByDelegateFree: Boolean(planType === 'featured' && state.isApprovedDelegate),
        name: document.getElementById('docNameInput').value.trim(),
        gender: document.getElementById('docGenderInput')?.value || 'male',
        title: (document.getElementById('docGenderInput')?.value === 'female') ? 'الدكتورة' : 'الدكتور',
        secretaryUserId: null,
        phone: normalizePhone(document.getElementById('docPhoneInput').value),
        specialty: primarySpec.mainSpecialtyName,
        mainSpecialtyId: primarySpec.mainSpecialtyId,
        subSpecialtyIds: primarySpec.subSpecialtyIds,
        subSpecialtyNames: specsPayload.flatMap(x => x.subSpecialtyNames).join('، '),
        specialties: specsPayload,
        clinic: document.getElementById('docClinicInput').value.trim(),
        gov: document.getElementById('docGovInput').value,
        district: document.getElementById('docDistrictInput').value.trim(),
        neighborhood: document.getElementById('docNeighborhoodInput').value.trim(),
        workDays: readCheckedDays('docWorkDaysGrid'),
        offDays: ALL_WEEK_DAYS.filter(x => !readCheckedDays('docWorkDaysGrid').includes(x)),
        openTime: document.getElementById('docOpenInput').value.trim(),
        closeTime: document.getElementById('docCloseInput').value.trim(),
        fee: parseInt(document.getElementById('docFeeInput').value, 10) || 25000,
        location: docLocRaw,
        bio: (document.getElementById('docBioInput')?.value || '').trim(),
        lat: docCoords?.lat ?? null,
        lng: docCoords?.lng ?? null,
        photoUrl, licensePhotoUrl,
        status: 'pending', isActive: false, isOpenNow: true,
        approvedCount: 0, currentQueueNumber: 0, isPaused: false, isDelayed: false, currentSessionId: String(Date.now()), createdAt: serverTimestamp()
      });
      showToast('سيتم مراجعة طلبك من قبل الإدارة');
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

  document.getElementById('closeSecRegModalBtn').addEventListener('click', () => closeModal('secretaryRegModal'));

  document.getElementById('secRegForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    if (state.isSubmitting) return;
    const secName = document.getElementById('secRegNameInput').value.trim();
    if (secName.split(/\s+/).filter(Boolean).length < 3) {
      showToast('يرجى إدخال الاسم الحقيقي الثلاثي للسكرتير (ثلاث كلمات على الأقل)', 'error');
      return;
    }
    const secPhone = normalizePhone(document.getElementById('secRegPhoneInput').value);
    if (secPhone.length < 10) {
      showToast('يرجى إدخال رقم هاتف صحيح للسكرتير', 'error');
      return;
    }
    const code = document.getElementById('secRegCodeInput').value.trim();
    if (!/^\d{7}$/.test(code)) {
      showToast('يجب إدخال باركود التفعيل المكوّن من 7 أرقام بشكل صحيح', 'error');
      return;
    }

    state.isSubmitting = true;
    const btn = document.getElementById('secRegSubmitBtn');
    btn.disabled = true;
    try {
      const freshSnap = await getDocs(collection(db, 'doctors'));
      const freshDocs = freshSnap.docs.map(x => ({ id: x.id, ...x.data() }));
      state.doctors = freshDocs;

      const alreadyLinked = freshDocs.find(d => d.status === 'approved' && d.secretaryUserId === state.user.uid);
      if (alreadyLinked) {
        showToast('أنت مرتبط بعيادة أخرى حالياً؛ يجب مغادرة العيادة الحالية أولاً', 'error');
        return;
      }

      const targetDoc = freshDocs.find(d => d.status === 'approved' && String(d.activationCode || '').trim() === code);
      if (!targetDoc) {
        showToast('الباركود غير صحيح أو تم استخدامه مسبقاً', 'error');
        return;
      }
      if (targetDoc.secretaryUserId) {
        showToast('هذه العيادة مرتبطة بسكرتير آخر بالفعل', 'error');
        return;
      }

      const batch = writeBatch(db);
      batch.update(doc(db, 'doctors', targetDoc.id), {
        secretaryUserId: state.user.uid,
        secretaryName: secName,
        secretaryPhone: secPhone,
        activationCode: null
      });
      batch.set(doc(db, 'secretary_requests', state.user.uid), {
        userId: state.user.uid,
        secName,
        secPhone,
        activationCode: code,
        doctorId: targetDoc.id,
        doctorName: targetDoc.name,
        clinic: targetDoc.clinic,
        status: 'approved',
        createdAt: serverTimestamp()
      });
      await batch.commit();

      closeModal('secretaryRegModal');
      showToast(`تم التحقق من الباركود وربطك بعيادة ${targetDoc.name} بنجاح!`);
      await refreshAllData();
      attachRealtimeBookingListeners();
    } catch (err) {
      showToast('تعذر الربط بالعيادة: ' + (err.code || err.message), 'error');
    } finally {
      state.isSubmitting = false;
      btn.disabled = false;
    }
  });

  document.getElementById('addExtraSpecialtyBtn')?.addEventListener('click', () => {
    state.docSpecialtyGroups.push({ mainSpecialtyId: '', subSpecialtyIds: [], noSub: false, mainOpen: false, subOpen: false, mainQuery: '', subQuery: '' });
    renderDocSpecialtyGroups();
  });

  document.getElementById('closeSpecReqModalBtn')?.addEventListener('click', () => closeModal('specRequestModal'));
  document.getElementById('reqSpecTypeInput')?.addEventListener('change', e => {
    document.getElementById('reqSpecParentGroup')?.classList.toggle('hidden', e.target.value !== 'sub');
  });
  document.getElementById('specRequestForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const type = document.getElementById('reqSpecTypeInput').value;
    const parentId = type === 'sub' ? document.getElementById('reqSpecParentInput').value : '';
    const parentObj = state.medicalSpecialties.find(x => x.specialtyId === parentId);
    const nameAr = document.getElementById('reqSpecNameInput').value.trim();
    if (!nameAr) return;
    try {
      await addDoc(collection(db, 'specialty_requests'), {
        userId: state.user.uid,
        type,
        parentId,
        parentName: parentObj ? parentObj.nameAr : '',
        nameAr,
        status: 'pending',
        createdAt: serverTimestamp()
      });
      closeModal('specRequestModal');
      showToast('تم إرسال طلب إضافة التخصص إلى الإدارة للمراجعة');
    } catch (err) { showToast('تعذر إرسال الطلب: ' + (err.code || err.message), 'error'); }
  });

  document.getElementById('searchHospitalInput')?.addEventListener('input', renderHospitals);

  document.getElementById('secTabCurrentBtn')?.addEventListener('click', () => {
    state.secArchiveTab = 'current';
    document.getElementById('secTabCurrentBtn').classList.add('active');
    document.getElementById('secTabPrevBtn').classList.remove('active');
    renderSecretaryDashboard();
  });
  document.getElementById('secTabPrevBtn')?.addEventListener('click', () => {
    state.secArchiveTab = 'previous';
    document.getElementById('secTabPrevBtn').classList.add('active');
    document.getElementById('secTabCurrentBtn').classList.remove('active');
    renderSecretaryDashboard();
  });

  document.getElementById('detectUserHospGpsBtn')?.addEventListener('click', () => requestUserLocationForHospitals(false));

  const miniBotSvg = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#fffef9" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="7" width="16" height="12" rx="4" fill="#7a0e2b"/><path d="M12 3v4"/><circle cx="9" cy="12" r="1.4" fill="#fae084" stroke="none"/><circle cx="15" cy="12" r="1.4" fill="#fae084" stroke="none"/><path d="M9 15.5c1 .8 5 .8 6 0"/></svg>`;

  function appendQuestionCards(msgBox) {
    const wrap = document.createElement('div');
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.gap = '6px';
    wrap.style.marginTop = '4px';

    ASSISTANT_QA.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = 'wa-row in';
      const numOnly = idx + 1;
      const cleanQ = item.q.replace(/^\d+\.\s*/, '');
      row.innerHTML = `
        <button type="button" class="wa-q-card" data-qa-idx="${idx}">
          <span class="wa-q-num">${numOnly}</span>
          <span>${cleanQ}</span>
        </button>
        <div class="wa-mini-bot">${miniBotSvg}</div>
      `;
      row.querySelector('.wa-q-card').addEventListener('click', () => {
        const qa = ASSISTANT_QA[idx];
        const t = formatCurrentTimeOnly();

        const outRow = document.createElement('div');
        outRow.className = 'wa-row out';
        outRow.innerHTML = `<div class="wa-bubble-out">${cleanQ}<div class="wa-meta"><span class="wa-ticks">✓✓</span><span>${t}</span></div></div>`;
        msgBox.appendChild(outRow);

        const inRow = document.createElement('div');
        inRow.className = 'wa-row in';
        inRow.innerHTML = `
          <div class="wa-bubble-in">
            <div>${qa.a}</div>
            <button type="button" class="wa-ask-another-btn">اختيار سؤال آخر ↩</button>
            <div class="wa-meta"><span>${t}</span></div>
          </div>
          <div class="wa-mini-bot">${miniBotSvg}</div>
        `;
        inRow.querySelector('.wa-ask-another-btn').addEventListener('click', () => {
          appendQuestionCards(msgBox);
          msgBox.scrollTop = msgBox.scrollHeight;
        });
        msgBox.appendChild(inRow);
        msgBox.scrollTop = msgBox.scrollHeight;
      });
      wrap.appendChild(row);
    });
    msgBox.appendChild(wrap);
  }

  function resetAssistantSession() {
    const msgBox = document.getElementById('assistantMessages');
    if (!msgBox) return;
    const t = formatCurrentTimeOnly();
    msgBox.innerHTML = `
      <div class="wa-row out">
        <div class="wa-bubble-out">المساعد الآلي – هلا بيك<div class="wa-meta"><span class="wa-ticks">✓✓</span><span>${t}</span></div></div>
      </div>
      <div class="wa-row in">
        <div class="wa-bubble-in">مرحباً بك في المساعد الآلي لتطبيق هلا بيك. اختر أي سؤال من القائمة لعرض الإجابة فوراً.<div class="wa-meta"><span>${t}</span></div></div>
        <div class="wa-mini-bot">${miniBotSvg}</div>
      </div>
      <div class="wa-row out">
        <div class="wa-bubble-out">اختر سؤالاً من القائمة:<div class="wa-meta"><span class="wa-ticks">✓✓</span><span>${t}</span></div></div>
      </div>
    `;
    appendQuestionCards(msgBox);
    msgBox.scrollTop = 0;
  }

  document.getElementById('openAssistantBtn')?.addEventListener('click', () => {
    resetAssistantSession();
    openModal('assistantModal');
  });
  document.getElementById('closeAssistantBtn')?.addEventListener('click', () => {
    closeModal('assistantModal');
  });

  try {
    history.replaceState({ appScreen: 'viewHome', modalId: null, exitGuard: false }, '');
    history.pushState({ appScreen: 'viewHome', modalId: null, exitGuard: true }, '');
  } catch (_) {}

  window.addEventListener('popstate', e => {
    if (state.allowAppExit) {
      return;
    }
    if (state.skipNextPop) {
      state.skipNextPop = false;
      return;
    }
    const openModalId = MODAL_IDS.find(id => !document.getElementById(id)?.classList.contains('hidden'));
    if (openModalId) {
      closeModal(openModalId, true);
      return;
    }
    if (!document.getElementById('mainApp')?.classList.contains('hidden')) {
      const targetTab = e.state?.appScreen || 'viewHome';
      if (targetTab !== state.currentTab) {
        switchTab(targetTab, true);
      } else if (state.currentTab === 'viewHome' && !e.state?.exitGuard) {
        openModal('exitConfirmModal');
      }
    }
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
  document.getElementById('closeZoomBtn').addEventListener('click', () => closeModal('imageZoomModal'));

  document.getElementById('e2eeExportBackupBtn')?.addEventListener('click', async () => {
    if (!state.user?.uid) return;
    const pass = window.prompt('أدخل عبارة مرور قوية (8 أحرف على الأقل) لحماية النسخة الاحتياطية لمفاتيحك:');
    if (!pass) return;
    if (pass.length < 8) { showToast('يجب أن تكون عبارة المرور 8 أحرف على الأقل', 'error'); return; }
    try {
      showToast('جاري إنشاء النسخة الاحتياطية المشفرة...');
      const res = await createEncryptedKeyBackup(state.user.uid, pass, (state.e2eeKeyVersion || 1) + 1);
      state.e2eeKeyVersion = res.keyVersion;
      updateE2eeStatusUi(res.keyVersion, true);
      await updateDoc(doc(db, 'users', state.user.uid), { e2eePublicKey: res.publicKeyJwk, e2eeKeyVersion: res.keyVersion }).catch(() => {});
      if (state.myDoctorProfile?.id) {
        await updateDoc(doc(db, 'doctors', state.myDoctorProfile.id), { e2eePublicKey: res.publicKeyJwk, e2eeKeyVersion: res.keyVersion }).catch(() => {});
      }
      const blob = new Blob([JSON.stringify(res.backupPayload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `halabik_keys_v${res.keyVersion}.halabik-key.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('تم تنزيل النسخة الاحتياطية المشفرة بنجاح');
    } catch (err) {
      showToast('تعذر إنشاء النسخة الاحتياطية: ' + (err.message || ''), 'error');
    }
  });

  document.getElementById('e2eeImportBackupBtn')?.addEventListener('click', () => {
    document.getElementById('e2eeBackupFileInput')?.click();
  });

  document.getElementById('e2eeBackupFileInput')?.addEventListener('change', async e => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !state.user?.uid) return;
    const pass = window.prompt('أدخل عبارة المرور الخاصة بهذه النسخة الاحتياطية:');
    if (!pass) return;
    try {
      const text = await file.text();
      const res = await restoreEncryptedKeyBackup(state.user.uid, text, pass);
      state.e2eeKeyVersion = res.keyVersion;
      updateE2eeStatusUi(res.keyVersion, true);
      await updateDoc(doc(db, 'users', state.user.uid), { e2eePublicKey: res.publicKeyJwk, e2eeKeyVersion: res.keyVersion }).catch(() => {});
      if (state.myDoctorProfile?.id) {
        await updateDoc(doc(db, 'doctors', state.myDoctorProfile.id), { e2eePublicKey: res.publicKeyJwk, e2eeKeyVersion: res.keyVersion }).catch(() => {});
      }
      showToast('تم استيراد مفاتيح التشفير وتفعيلها بنجاح');
      renderBookings();
      renderSecretaryDashboard();
    } catch (err) {
      showToast('تعذر استيراد النسخة: ' + (err.message || ''), 'error');
    }
  });

  document.getElementById('e2eeRotateKeyBtn')?.addEventListener('click', async () => {
    if (!state.user?.uid) return;
    if (!window.confirm('هل تريد تدوير مفاتيح التشفير وتوليد مفتاح جديد؟ ستبقى البيانات القديمة مقروءة إذا احتفظت بنسخة احتياطية.')) return;
    try {
      const rot = await rotateIdentityKeys(state.user.uid);
      state.e2eeKeyVersion = rot.keyVersion;
      updateE2eeStatusUi(rot.keyVersion, true);
      await updateDoc(doc(db, 'users', state.user.uid), { e2eePublicKey: rot.publicKeyJwk, e2eeKeyVersion: rot.keyVersion }).catch(() => {});
      if (state.myDoctorProfile?.id) {
        await updateDoc(doc(db, 'doctors', state.myDoctorProfile.id), { e2eePublicKey: rot.publicKeyJwk, e2eeKeyVersion: rot.keyVersion }).catch(() => {});
      }
      showToast(`تم تدوير المفاتيح إلى الإصدار v${rot.keyVersion}`);
    } catch (err) {
      showToast('تعذر تدوير المفاتيح: ' + (err.message || ''), 'error');
    }
  });

  document.getElementById('logoutBtn').addEventListener('click', async () => {
    if (state.unsubDoctors) { state.unsubDoctors(); state.unsubDoctors = null; }
    if (state.unsubPatientBookings) { state.unsubPatientBookings(); state.unsubPatientBookings = null; }
    if (state.unsubSecBookings) { state.unsubSecBookings(); state.unsubSecBookings = null; }
    clearProfileCache();
    await endCurrentSession('user_logout');
    await signOut(auth);
    state.user = null;
    showScreen('authScreen');
    document.getElementById('authStep1').classList.remove('hidden');
    document.getElementById('authStep2').classList.add('hidden');
    document.getElementById('completeRegBtn').classList.add('hidden');
  });

  const updateDocCoordsPreview = coords => {
    const prev = document.getElementById('docCoordsPreview');
    if (!prev) return;
    if (coords) {
      prev.textContent = `✓ تم التقاط الإحداثيات الدقيقة: ${coords.lat.toFixed(6)}, ${coords.lng.toFixed(6)}`;
      prev.classList.remove('hidden');
    } else {
      prev.classList.add('hidden');
    }
  };
  document.getElementById('docLocationInput')?.addEventListener('input', e => {
    state.tempDocCoords = parseLatLng(e.target.value);
    updateDocCoordsPreview(state.tempDocCoords);
  });
  document.getElementById('detectDocGpsBtn')?.addEventListener('click', () => {
    if (!navigator.geolocation) { showToast('المتصفح لا يدعم تحديد الموقع تلقائياً', 'error'); return; }
    showToast('جاري تحديد موقع العيادة عبر GPS...');
    navigator.geolocation.getCurrentPosition(pos => {
      state.tempDocCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      document.getElementById('docLocationInput').value = `${pos.coords.latitude.toFixed(6)}, ${pos.coords.longitude.toFixed(6)}`;
      updateDocCoordsPreview(state.tempDocCoords);
      showToast('تم تحديد موقع العيادة بنجاح');
    }, () => showToast('تعذر الوصول للموقع؛ تأكد من تفعيل GPS', 'warn'), { enableHighAccuracy: true, timeout: 12000 });
  });

  document.querySelectorAll('input[name="docPlan"]').forEach(r => {
    r.addEventListener('change', () => {
      const btn = document.getElementById('docSubmitBtn');
      const gpsBox = document.getElementById('docVipGpsBox');
      if (btn) {
        if (r.value === 'featured' && !state.isApprovedDelegate && !isAdminUser()) {
          btn.disabled = true;
          btn.textContent = 'الدفع عبر سوبر كي (100.000 د.ع) وإرسال الطلب (قريباً)';
        } else if (r.value === 'featured' && state.isApprovedDelegate) {
          btn.disabled = false;
          btn.textContent = 'إرسال طلب التسجيل (مجاني عبر المندوب)';
        } else {
          btn.disabled = false;
          btn.textContent = 'إرسال طلب التسجيل';
        }
      }
      if (gpsBox) gpsBox.classList.toggle('hidden', r.value !== 'vip' && r.value !== 'featured');
    });
  });

  document.getElementById('clearPatientBookingsBtn')?.addEventListener('click', async () => {
    const visibleBookings = state.bookings.filter(b => b.clearedByPatient !== true);
    if (visibleBookings.length === 0) return;
    try {
      const batch = writeBatch(db);
      visibleBookings.forEach(b => {
        batch.update(doc(db, 'bookings', b.id), { clearedByPatient: true });
      });
      await batch.commit();
      showToast('تم محو سجل الحجوزات بنجاح');
    } catch (err) { showToast('تعذر محو سجل الحجوزات: ' + (err.code || err.message), 'error'); }
  });

  document.getElementById('secClearPrevBookingsBtn')?.addEventListener('click', async () => {
    const prevApproved = state.secBookings.filter(b => b.status === 'approved' && b.clearedByClinic !== true);
    if (prevApproved.length === 0) return;
    try {
      const batch = writeBatch(db);
      prevApproved.forEach(b => {
        batch.update(doc(db, 'bookings', b.id), { clearedByClinic: true });
      });
      await batch.commit();
      showToast('تم محو سجل الحجوزات السابقة بنجاح');
    } catch (err) { showToast('تعذر محو السجل: ' + (err.code || err.message), 'error'); }
  });

  onAuthStateChanged(auth, async user => {
    if (user) {
      await handleSignedInUser(user);
    } else {
      clearProfileCache();
      showScreen('authScreen');
    }
  });

  getRedirectResult(auth)
    .then(redir => { if (redir?.user) handleSignedInUser(redir.user); })
    .catch(err => { if (err?.code) { logSecurityAudit('login_failed', 'auth', 'google_redirect', '', err.code); showToast(err.code || err.message, 'warn'); } });
});

// === التقييم الحقيقي للأطباء + اللغة الكاملة + المندوبون والملفات المستقلة ===
const TRASH_SVG = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`;

function getDoctorRatingStats(doctorId) {
  const list = (state.doctorRatings || []).filter(r => r.doctorId === doctorId && r.stars >= 1 && r.stars <= 5);
  if (list.length === 0) return { avg: 0, count: 0, avgText: '0.0' };
  const sum = list.reduce((acc, r) => acc + Number(r.stars || 0), 0);
  return { avg: sum / list.length, count: list.length, avgText: (sum / list.length).toFixed(1) };
}
function updateRateStarsUi(stars) {
  state.selectedRatingStars = stars;
  document.querySelectorAll('#rateStarsRow .rate-star-btn').forEach(btn => {
    btn.classList.toggle('selected', Number(btn.dataset.star || 0) <= stars);
  });
}
function openRateDoctorModal(docId) {
  const d = state.doctors.find(x => x.id === docId);
  if (!d || !state.user?.uid) return;
  const hasRealVisit = (state.bookings || []).some(b => b.doctorId === docId && b.status === 'approved');
  if (!hasRealVisit && !isAdminUser()) {
    showToast('التقييم الحقيقي متاح فقط للمراجعين الذين حجزوا وراجعوا الطبيب فعلياً', 'warn');
    return;
  }
  state.ratingTargetDocId = docId;
  const existing = (state.doctorRatings || []).find(r => r.doctorId === docId && r.userId === state.user.uid);
  const nameEl = document.getElementById('rateDocName');
  if (nameEl) nameEl.textContent = getDoctorDisplayName(d);
  updateRateStarsUi(existing ? Number(existing.stars || 0) : 0);
  openModal('rateDoctorModal');
}
document.getElementById('closeRateModalBtn')?.addEventListener('click', () => closeModal('rateDoctorModal'));
document.querySelectorAll('#rateStarsRow .rate-star-btn').forEach(btn => {
  btn.addEventListener('click', () => updateRateStarsUi(Number(btn.dataset.star || 0)));
});
document.getElementById('submitRateBtn')?.addEventListener('click', async () => {
  if (!state.user?.uid || !state.ratingTargetDocId) return;
  if (state.selectedRatingStars < 1 || state.selectedRatingStars > 5) {
    showToast('يرجى اختيار عدد النجوم أولاً', 'error');
    return;
  }
  try {
    const rId = `${state.ratingTargetDocId}_${state.user.uid}`;
    const payload = {
      doctorId: state.ratingTargetDocId,
      userId: state.user.uid,
      stars: state.selectedRatingStars,
      updatedAt: serverTimestamp()
    };
    await setDoc(doc(db, 'doctor_ratings', rId), payload);
    const idx = state.doctorRatings.findIndex(x => x.id === rId);
    if (idx >= 0) state.doctorRatings[idx] = { id: rId, ...payload };
    else state.doctorRatings.push({ id: rId, ...payload });
    closeModal('rateDoctorModal');
    showToast('تم حفظ تقييمك الحقيقي بنجاح');
    renderDoctors();
    renderFavorites();
  } catch (err) {
    showToast('تعذر حفظ التقييم: ' + (err.code || err.message), 'error');
  }
});

// ترجمة كاملة لنصوص الواجهة الثابتة (AR <-> EN)
const TR_TRIPLES = [
  ['الرئيسية', 'Home', 'سەرەکی'],
  ['المفضلة', 'Favorites', 'دڵخوازەکان'],
  ['حجوزاتي', 'My Bookings', 'نۆرەکانم'],
  ['تسجيل طبيب', 'Register Doctor', 'تۆمارکردنی پزیشک'],
  ['ملفي الطبي', 'My Medical Profile', 'پرۆفایلی پزیشکیم'],
  ['السكرتير', 'Secretary', 'سکرتێر'],
  ['المزيد', 'More', 'زیاتر'],
  ['الإعدادات', 'Settings', 'ڕێکخستنەکان'],
  ['عودة إلى المزيد', 'Back to More', 'گەڕانەوە بۆ زیاتر'],
  ['عودة إلى الإعدادات', 'Back to Settings', 'گەڕانەوە بۆ ڕێکخستنەکان'],
  ['محفظتي', 'My Wallet', 'جزدانەکەم'],
  ['قريباً', 'Soon', 'بەمزوانە'],
  ['قسائم هلا كودي', 'Hala Code Vouchers', 'کۆبۆنەکانی هەلا کۆدی'],
  ['لغة التطبيق', 'App Language', 'زمانی ئەپ'],
  ['تسجيل مندوب', 'Delegate Registration', 'تۆمارکردنی نوێنەر'],
  ['صفحة المندوب', 'Delegate Panel', 'پەڕەی نوێنەر'],
  ['وضع التطبيق', 'Dark Mode', 'دۆخی تاریک'],
  ['سكون التطبيق', 'Keep Screen Awake', 'نەکوژانەوەی شاشە'],
  ['التواصل والقنوات الرسمية', 'Official Contact & Channels', 'پەیوەندی و کەناڵە فەرمییەکان'],
  ['التواصل معنا عبر الواتساب', 'Contact us on WhatsApp', 'پەیوەندیمان پێوە بکە لە واتساپ'],
  ['قناة تطبيق هلا بيك عبر الواتساب', 'Hala Beek WhatsApp Channel', 'کەناڵی هەلا بێک لە واتساپ'],
  ['صفحة تطبيق هلا بيك عبر الفيسبوك', 'Hala Beek Facebook Page', 'پەڕەی هەلا بێک لە فەیسبووک'],
  ['تسجيل الخروج', 'Sign Out', 'چوونە دەرەوە'],
  ['اختر المنطقة', 'Select Area', 'ناوچە هەڵبژێرە'],
  ['اختر المحافظة', 'Select Governorate', 'پارێزگا هەڵبژێرە'],
  ['البصرة', 'Basra', 'بەسرە'],
  ['حجز', 'Book', 'نۆرەگرتن'],
  ['حجز موعد', 'Book Appointment', 'نۆرەگرتن'],
  ['حجز ليوم غد', 'Book for Tomorrow', 'نۆرەگرتن بۆ سبەی'],
  ['حجز موعد عند الطبيب', 'Book Appointment', 'نۆرەگرتن لای پزیشک'],
  ['العيادة مفتوحة', 'Clinic Open', 'کلینیک کراوەیە'],
  ['العيادة مغلقة', 'Clinic Closed', 'کلینیک داخراوە'],
  ['فتح العيادة', 'Open Clinic', 'کردنەوەی کلینیک'],
  ['إغلاق العيادة', 'Close Clinic', 'داخستنی کلینیک'],
  ['إيقاف استقبال الحجوزات مؤقتاً', 'Pause Bookings', 'ڕاگرتنی نۆرەگرتن بەشێوەی کاتی'],
  ['الطبيب متأخر عن موعده', 'Doctor Delayed', 'پزیشک دواکەوتووە'],
  ['تفعيل إشعار المكالمات', 'Call Notifications', 'چالاککردنی ئاگادارکردنەوەی پەیوەندی'],
  ['الصيدليات', 'Pharmacies', 'دەرمانخانەکان'],
  ['المستشفيات', 'Hospitals', 'نەخۆشخانەکان'],
  ['حسابي', 'My Account', 'هەژمارەکەم'],
  ['تكسي هلا بيك', 'Hala Beek Taxi', 'تەکسی هەلا بێک'],
  ['دليل الصيدليات القريبة', 'Nearby Pharmacies', 'ڕێبەری دەرمانخانە نزیکەکان'],
  ['دليل المستشفيات القريبة', 'Nearby Hospitals', 'ڕێبەری نەخۆشخانە نزیکەکان'],
  ['الملف الشخصي', 'Profile', 'پرۆفایل'],
  ['تسجيل سكرتير والربط بالباركود', 'Secretary QR Link', 'تۆمارکردنی سکرتێر بە بارکۆد'],
  ['الربط المباشر بعيادة الطبيب', 'Direct Clinic Link', 'بەستنەوەی ڕاستەوخۆ بە کلینیک'],
  ['الأطباء المميزون والاشتراك', 'Featured Doctors & Plans', 'پزیشکە دیارەکان و بەشداریکردن'],
  ['الأطباء المميزون', 'Featured Doctors', 'پزیشکە دیارەکان'],
  ['ملف الطبيب المميز', 'Featured Doctor Profile', 'پرۆفایلی پزیشکی دیار'],
  ['السيرة الذاتية', 'Biography', 'ژیاننامە'],
  ['واتساب', 'WhatsApp', 'واتساپ'],
  ['الخريطة', 'Map', 'نەخشە'],
  ['مشاركة الموقع', 'Share Location', 'هاوبەشکردنی شوێن'],
  ['للإبلاغ عن مشكلة', 'Report an Issue', 'ڕاپۆرتکردنی کێشە'],
  ['إرسال البلاغ للإدارة', 'Send Report to Admin', 'ناردنی ڕاپۆرت بۆ بەڕێوەبەرایەتی'],
  ['الاتصال بسكرتير العيادة - مجاناً', 'Call Clinic Secretary - Free', 'پەیوەندیکردن بە سکرتێر - بێبەرامبەر'],
  ['التسجيل الاعتيادي', 'Standard Registration', 'تۆمارکردنی ئاسایی'],
  ['التسجيل المميز VIP', 'VIP Registration', 'تۆمارکردنی VIP'],
  ['إرسال طلب التسجيل', 'Submit Registration', 'ناردنی داواکاری تۆمارکردن'],
  ['الدفع عبر سوبر كي (100.000 د.ع) وإرسال الطلب (قريباً)', 'Pay via SuperQi (100,000 IQD) & Submit (Soon)', 'پارەدان بە سوپەرکی (100,000 دینار) و ناردن (بەمزوانە)'],
  ['خدمة تكسي هلا بيك ستتوفر قريباً', 'Hala Beek Taxi service is coming soon', 'خزمەتگوزاری تەکسی هەلا بێک بەمزوانە بەردەست دەبێت'],
  ['الاشتراك المدفوع في ميزة الأطباء المميزون سيكون متاحاً قريباً', 'Featured Doctors paid subscription is coming soon', 'بەشداریکردن لە پزیشکە دیارەکان بەمزوانە بەردەست دەبێت'],
  ['فتح لوحة الإدارة', 'Open Admin Panel', 'کردنەوەی پانێڵی بەڕێوەبردن'],
  ['إرسال طلب تسجيل مندوب', 'Submit Delegate Request', 'ناردنی داواکاری نوێنەر'],
  ['إظهار الصيدلية داخل هلا بيك', 'List Pharmacy in Hala Beek', 'نیشاندانی دەرمانخانە لە هەلا بێک'],
  ['طلبات الأطباء', 'Doctor Requests', 'داواکارییەکانی پزیشکان'],
  ['الأطباء', 'Doctors', 'پزیشکان'],
  ['اشتراكات VIP', 'VIP Subscriptions', 'بەشداربووانی VIP'],
  ['طلبات الصيدليات', 'Pharmacy Requests', 'داواکارییەکانی دەرمانخانە'],
  ['التخصصات الطبية', 'Medical Specialties', 'پسپۆڕییە پزیشکییەکان'],
  ['الإعلان', 'Ads', 'ڕیکلام'],
  ['هلا كودي', 'Hala Code', 'هەلا کۆدی'],
  ['المندوبون', 'Delegates', 'نوێنەران'],
  ['بلاغات الأطباء', 'Doctor Issues', 'ڕاپۆرتەکانی پزیشکان'],
  ['الكل', 'All', 'هەموو'],
  ['باطنية', 'Internal', 'ناوخۆیی'],
  ['أطفال', 'Pediatrics', 'منداڵان'],
  ['أسنان', 'Dental', 'ددان'],
  ['جلدية', 'Dermatology', 'پێست'],
  ['نسائية', 'OB/GYN', 'ژنان'],
  ['قلبية', 'Cardiology', 'دڵ'],
  ['عظام', 'Orthopedics', 'ئێسک'],
  ['عيون', 'Ophthalmology', 'چاو'],
  ['تقييم الطبيب', 'Rate Doctor', 'هەڵسەنگاندنی پزیشک'],
  ['إرسال التقييم', 'Submit Rating', 'ناردنی هەڵسەنگاندن'],
  ['تم نسخ موقع العيادة للمشاركة', 'Clinic location copied to share', 'شوێنی کلینیک کۆپی کرا'],
  ['تم إرسال البلاغ للإدارة بنجاح', 'Report sent to admin successfully', 'ڕاپۆرت بە سەرکەوتوویی نێردرا'],
  ['تم حذف الصورة', 'Image deleted', 'وێنەکە سڕایەوە'],
  ['تمت إضافة الصورة إلى البانر المتناوب بنجاح', 'Banner image added successfully', 'وێنەی ڕیکلام بە سەرکەوتوویی زیاد کرا'],
  ['اختر صورة أولاً', 'Please select an image first', 'تکایە سەرەتا وێنەیەک هەڵبژێرە'],
  ['يرجى تسجيل الدخول أولاً', 'Please sign in first', 'تکایە سەرەتا بچۆ ژوورەوە'],
  ['تم تحديد موقع العيادة بنجاح', 'Clinic location detected successfully', 'شوێنی کلینیک دیاری کرا']
];
function applyFullStaticTranslation(lang) {
  const l = (lang === 'en' || lang === 'ku') ? lang : 'ar';
  const targetIdx = l === 'en' ? 1 : (l === 'ku' ? 2 : 0);
  const reverseMap = new Map();
  TR_TRIPLES.forEach(t => {
    reverseMap.set(t[0], t[targetIdx]);
    reverseMap.set(t[1], t[targetIdx]);
    reverseMap.set(t[2], t[targetIdx]);
  });
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const raw = node.nodeValue;
    const trimmed = raw ? raw.trim() : '';
    if (!trimmed) continue;
    if (reverseMap.has(trimmed)) {
      const next = reverseMap.get(trimmed);
      if (next !== trimmed) node.nodeValue = raw.replace(trimmed, next);
    }
  }
  const searchDoc = document.getElementById('searchDoctorInput');
  if (searchDoc) {
    searchDoc.placeholder = l === 'en' ? 'Search doctor, clinic, or district...' : (l === 'ku' ? 'گەڕان بەدوای پزیشک، کلینیک یان قەزا...' : 'ابحث باسم الطبيب، العيادة، أو القضاء...');
  }
  const searchPh = document.getElementById('searchPharmacyInput');
  if (searchPh) {
    searchPh.placeholder = l === 'en' ? 'Search pharmacy or area...' : (l === 'ku' ? 'گەڕان بەدوای دەرمانخانە یان ناوچە...' : 'ابحث باسم الصيدلية أو المنطقة...');
  }
}

function formatArabicTimestamp(ts) {
  try {
    const d = ts?.toDate ? ts.toDate() : (ts ? new Date(ts) : new Date());
    const day = d.toLocaleDateString('ar-IQ', { weekday: 'long' });
    const time = d.toLocaleTimeString('ar-IQ', { hour: '2-digit', minute: '2-digit' });
    const date = d.toLocaleDateString('ar-IQ', { year: 'numeric', month: '2-digit', day: '2-digit' });
    return { day, time, date };
  } catch (_) {
    return { day: '-', time: '-', date: '-' };
  }
}

async function checkMyDelegateStatus() {
  if (!state.user?.uid) return;
  try {
    const snap = await getDoc(doc(db, 'delegate_requests', state.user.uid)).catch(() => null);
    const data = snap && snap.exists() ? snap.data() : null;
    state.isApprovedDelegate = data?.status === 'approved';
    const lbl = document.getElementById('delegateBtnLabel');
    if (lbl) lbl.textContent = state.isApprovedDelegate
      ? (state.lang === 'en' ? 'Delegate Panel' : 'صفحة المندوب')
      : (state.lang === 'en' ? 'Delegate Registration' : 'تسجيل مندوب');
    const stBox = document.getElementById('delegateStatusBox');
    const form = document.getElementById('delegateRegForm');
    if (stBox) {
      if (!data) stBox.classList.add('hidden');
      else {
        stBox.classList.remove('hidden');
        stBox.textContent = data.status === 'approved'
          ? '✓ تم اعتمادك كمندوب.'
          : data.status === 'rejected'
            ? 'تم رفض طلبك السابق. يمكنك إعادة الإرسال ببيانات محدثة.'
            : '⏳ طلبك قيد مراجعة الإدارة حالياً.';
      }
    }
    if (form) form.classList.toggle('hidden', state.isApprovedDelegate);
  } catch (_) {}
}

function renderDelegateMyLogs() {
  const el = document.getElementById('delegateMyLogsList');
  if (!el || !state.user?.uid) return;
  const uid = state.user.uid;
  const rows = [
    ...state.doctors.filter(x => x.registeredByDelegateUid === uid && !x.clearedByDelegate).map(x => ({ type: 'طبيب / عيادة', name: x.clinic || x.name, ts: x.createdAt })),
    ...state.pharmacies.filter(x => x.registeredByDelegateUid === uid && !x.clearedByDelegate).map(x => ({ type: 'صيدلية', name: x.name, ts: x.createdAt })),
    ...(state.nurses || []).filter(x => x.registeredByDelegateUid === uid && !x.clearedByDelegate).map(x => ({ type: 'تمريض (' + (x.status === 'approved' ? 'معتمد' : x.status === 'rejected' ? 'مرفوض' : 'بانتظار الموافقة') + ')', name: x.name, ts: x.createdAt })),
    ...(state.vetClinics || []).filter(x => x.registeredByDelegateUid === uid && !x.clearedByDelegate).map(x => ({ type: 'عيادة بيطرية (' + (x.status === 'approved' ? 'معتمدة' : x.status === 'rejected' ? 'مرفوضة' : 'بانتظار الموافقة') + ')', name: x.name, ts: x.createdAt }))
  ];
  if (!rows.length) {
    el.innerHTML = `<p class="hint-text" style="margin:0;">لا توجد تسجيلات في سجلك الخاص حالياً.</p>`;
    return;
  }
  el.innerHTML = rows.map(r => {
    const t = formatArabicTimestamp(r.ts);
    return `<div class="doc-card" style="padding:10px; margin-bottom:6px;">
      <strong>${escapeHtml(r.name || '-')}</strong>
      <div class="hint-text" style="margin:3px 0 0;">${escapeHtml(r.type)} • ${t.day} • ${t.time} • ${t.date}</div>
    </div>`;
  }).join('');
}

async function renderAdminDelegatesPanel(container) {
  if (!container || !isAdminUser()) return;
  container.innerHTML = `<div class="card-box" style="text-align:center;"><p class="hint-text">جاري تحميل بيانات المندوبين...</p></div>`;
  try {
    const snap = await getDocs(collection(db, 'delegate_requests'));
    const items = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    if (!items.length) {
      container.innerHTML = `<div class="card-box" style="text-align:center;">لا توجد طلبات مندوبين حالياً.</div>`;
      return;
    }
    container.innerHTML = items.map(x => {
      const approved = x.status === 'approved';
      const delCount = state.doctors.filter(d => d.registeredByDelegateUid === x.id).length + state.pharmacies.filter(p => p.registeredByDelegateUid === x.id).length;
      return `
      <div class="doc-card" style="padding:12px; margin-bottom:10px;">
        <div class="doc-top" style="align-items:center; gap:10px;">
          ${x.avatarUrl ? `<img src="${x.avatarUrl}" style="width:50px; height:50px; border-radius:50%; object-fit:cover; border:2px solid #d4a437;" alt="" />` : ''}
          <div style="flex:1;">
            <div class="doc-name-row">
              <button type="button" class="js-del-profile" data-id="${escapeHtml(x.id)}" style="background:none; border:none; padding:0; font:inherit; font-weight:800; color:#7a0e2b; cursor:pointer; text-align:right;">${escapeHtml(x.fullName || '-')}</button>
              <span class="status-pill ${approved ? 'open' : x.status === 'rejected' ? 'closed' : 'pending'}">
                ${approved ? 'معتمد' : x.status === 'rejected' ? 'مرفوض' : 'قيد المراجعة'}
              </span>
            </div>
            <div class="hint-text" style="margin:3px 0;">📞 ${escapeHtml(x.phone || '-')} • 📍 ${escapeHtml(x.gov || '-')} - ${escapeHtml(x.district || '-')}</div>
            <div class="hint-text" style="margin:2px 0; font-weight:700;">إجمالي التسجيلات: ${delCount}</div>
          </div>
        </div>
        <div style="display:flex; gap:6px; margin:8px 0;">
          ${x.idFrontUrl ? `<img src="${x.idFrontUrl}" style="width:48%; height:84px; object-fit:cover; border-radius:8px;" alt="الجهة الأمامية" />` : ''}
          ${x.idBackUrl ? `<img src="${x.idBackUrl}" style="width:48%; height:84px; object-fit:cover; border-radius:8px;" alt="الجهة الخلفية" />` : ''}
        </div>
        ${approved
          ? `<button type="button" class="btn-danger-soft full-w js-del-delete" data-id="${escapeHtml(x.id)}">حذف المندوب</button>`
          : `<div style="display:flex; gap:6px;">
              <button type="button" class="btn-book js-del-approve" data-id="${escapeHtml(x.id)}" style="flex:1;">موافقة</button>
              <button type="button" class="btn-danger-soft js-del-reject" data-id="${escapeHtml(x.id)}" style="flex:1;">رفض</button>
            </div>`}
      </div>`;
    }).join('');

    container.querySelectorAll('.js-del-approve').forEach(b => b.addEventListener('click', async () => {
      await updateDoc(doc(db, 'delegate_requests', b.dataset.id), { status: 'approved' });
      showToast('تم اعتماد المندوب وتفعيل صفحته');
      renderAdminDelegatesPanel(container);
    }));
    container.querySelectorAll('.js-del-reject').forEach(b => b.addEventListener('click', async () => {
      await updateDoc(doc(db, 'delegate_requests', b.dataset.id), { status: 'rejected' });
      showToast('تم رفض طلب المندوب', 'warn');
      renderAdminDelegatesPanel(container);
    }));
    container.querySelectorAll('.js-del-delete').forEach(b => b.addEventListener('click', async () => {
      if (!window.confirm('هل أنت متأكد من حذف هذا المندوب؟')) return;
      await deleteDoc(doc(db, 'delegate_requests', b.dataset.id));
      showToast('تم حذف المندوب');
      renderAdminDelegatesPanel(container);
    }));
    container.querySelectorAll('.js-del-profile').forEach(b => b.addEventListener('click', () => {
      const del = items.find(i => i.id === b.dataset.id);
      if (!del) return;
      const regs = [
        ...state.doctors.filter(d => d.registeredByDelegateUid === del.id).map(d => ({ col: 'doctors', id: d.id, type: 'طبيب / عيادة', name: d.clinic || d.name, ts: d.createdAt })),
        ...state.pharmacies.filter(p => p.registeredByDelegateUid === del.id).map(p => ({ col: 'pharmacies', id: p.id, type: 'صيدلية', name: p.name, ts: p.createdAt }))
      ];
      container.innerHTML = `
        <div class="card-box">
          <div class="page-head" style="margin-bottom:8px;">
            <h3 class="section-title" style="margin:0;">ملف المندوب: ${escapeHtml(del.fullName || '-')}</h3>
            <button type="button" id="backToDelegatesListBtn" class="btn-gold" style="padding:5px 12px; font-size:11.5px;">رجوع</button>
          </div>
          <div class="hint-text" style="margin-bottom:10px;">📞 ${escapeHtml(del.phone || '-')} • 📍 ${escapeHtml(del.gov || '-')} - ${escapeHtml(del.district || '-')}</div>
          ${regs.length === 0 ? `<p class="hint-text">لا توجد تسجيلات لهذا المندوب حتى الآن.</p>` : regs.map(r => {
            const t = formatArabicTimestamp(r.ts);
            return `<div class="doc-card" style="padding:10px; margin-bottom:8px; display:flex; align-items:center; justify-content:space-between; gap:8px;">
              <div>
                <strong>${escapeHtml(r.name || '-')}</strong>
                <div class="hint-text" style="margin:3px 0 0;">${escapeHtml(r.type)} • ${t.day} • ${t.time} • ${t.date}</div>
              </div>
              <button type="button" class="del-trash-btn js-admin-del-reg" data-col="${r.col}" data-id="${escapeHtml(r.id)}" title="حذف">${TRASH_SVG}</button>
            </div>`;
          }).join('')}
        </div>`;
      document.getElementById('backToDelegatesListBtn')?.addEventListener('click', () => renderAdminDelegatesPanel(container));
      container.querySelectorAll('.js-admin-del-reg').forEach(tb => tb.addEventListener('click', async () => {
        if (!window.confirm('حذف هذا السجل نهائياً؟')) return;
        await deleteDoc(doc(db, tb.dataset.col, tb.dataset.id));
        showToast('تم حذف السجل');
        await refreshAllData();
        renderAdminDelegatesPanel(container);
      }));
    }));
  } catch (err) {
    container.innerHTML = `<div class="card-box">تعذر تحميل الطلبات: ${escapeHtml(err.message || err.code || '')}</div>`;
  }
}

async function renderAdminIssuesPanel(container) {
  container.innerHTML = `<div class="card-box" style="text-align:center;">جاري تحميل بلاغات الأطباء...</div>`;
  try {
    const snap = await getDocs(collection(db, 'doctor_issues'));
    const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    if (!list.length) {
      container.innerHTML = `<div class="card-box" style="text-align:center;">لا توجد بلاغات مسجلة حالياً.</div>`;
      return;
    }
    container.innerHTML = list.map(it => `
      <div class="card-box">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
          <strong style="color:#7a0e2b;">${escapeHtml(it.doctorName || 'طبيب')}</strong>
          <span class="pill-badge">${escapeHtml(it.issueType || 'بلاغ')}</span>
        </div>
        <p style="margin:4px 0 8px; font-size:13px;">${escapeHtml(it.details || '')}</p>
        <div style="font-size:11.5px; opacity:0.8; margin-bottom:8px;">المبلّغ: ${escapeHtml(it.reporterName || 'مستخدم')}</div>
        <button type="button" class="btn-danger-soft del-issue-btn" data-issue-id="${escapeHtml(it.id)}">تمت المعالجة / حذف البلاغ</button>
      </div>
    `).join('');
    container.querySelectorAll('.del-issue-btn').forEach(b => {
      b.addEventListener('click', async () => {
        try {
          await deleteDoc(doc(db, 'doctor_issues', b.dataset.issueId));
          showToast('تم حذف البلاغ بنجاح');
          renderAdminIssuesPanel(container);
        } catch (err) {
          showToast('تعذر الحذف: ' + (err.code || err.message), 'error');
        }
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="card-box">تعذر تحميل البلاغات: ${escapeHtml(err.message || err.code || '')}</div>`;
  }
}

document.addEventListener('click', async ev => {
  if (ev.target?.closest('#moreTaxiSoonBtn')) {
    showToast('خدمة تكسي هلا بيك ستتوفر قريباً');
  } else if (ev.target?.id === 'closeFeaturedProfileBtn') {
    closeModal('featuredDoctorProfileModal');
  } else if (ev.target?.id === 'closeDoctorIssueBtn') {
    closeModal('doctorIssueModal');
  } else if (ev.target?.id === 'publishBannerImgBtn') {
    const inp = document.getElementById('adminBannerImgInput');
    const file = inp?.files?.[0];
    if (!file) { showToast('اختر صورة أولاً', 'error'); return; }
    try {
      const url = await compressImageFile(file, 1080, 0.8);
      const docId = 'banner_' + Date.now();
      const entry = { type: 'banner_image', url, order: Date.now(), createdAt: serverTimestamp() };
      await setDoc(doc(db, 'app_ads', docId), entry);
      state.bannerImages = [...(state.bannerImages || []), { id: docId, type: 'banner_image', url, order: entry.order }];
      bannerCarouselEngine.sync(state.bannerImages);
      showToast('تمت إضافة الصورة إلى البانر المتناوب بنجاح');
      renderAdminList();
    } catch (err) {
      showToast('تعذر رفع الصورة: ' + (err.message || err.code || ''), 'error');
    }
  } else if (ev.target?.classList?.contains('del-single-banner-btn')) {
    const bid = ev.target.dataset.bid;
    try {
      if (bid && bid.startsWith('banner_')) {
        await deleteDoc(doc(db, 'app_ads', bid));
      }
      state.bannerImages = (state.bannerImages || []).filter(x => x.id !== bid);
      bannerCarouselEngine.sync(state.bannerImages);
      showToast('تم حذف الصورة');
      renderAdminList();
    } catch (err) {
      showToast('تعذر الحذف: ' + (err.message || err.code || ''), 'error');
    }
  } else if (ev.target?.id === 'clearBannerImgsBtn') {
    try {
      const items = [...(state.bannerImages || [])];
      await Promise.all(items.filter(x => x.id && x.id.startsWith('banner_')).map(x => deleteDoc(doc(db, 'app_ads', x.id)).catch(() => {})));
      await setDoc(doc(db, 'app_ads', 'video_playlist'), { imageItems: [] }, { merge: true }).catch(() => {});
      state.bannerImages = [];
      bannerCarouselEngine.sync([]);
      showToast('تم حذف جميع الصور الإعلانية المتناوبة');
      renderAdminList();
    } catch (err) {
      showToast('تعذر الحذف: ' + (err.message || err.code || ''), 'error');
    }
  }
});

document.addEventListener('submit', async ev => {
  if (ev.target?.id === 'doctorIssueForm') {
    ev.preventDefault();
    if (!activeFeaturedDoc) return;
    if (!state.user?.uid) { showToast('يرجى تسجيل الدخول أولاً', 'error'); return; }
    const btn = document.getElementById('submitIssueBtn');
    if (btn) btn.disabled = true;
    try {
      await addDoc(collection(db, 'doctor_issues'), {
        doctorId: activeFeaturedDoc.id || '',
        doctorName: getDoctorDisplayName(activeFeaturedDoc),
        reporterUid: state.user.uid,
        reporterName: state.userProfile?.name || state.user?.displayName || 'مستخدم',
        issueType: document.getElementById('issueTypeSelect')?.value || 'مشكلة أخرى',
        details: (document.getElementById('issueDetailsInput')?.value || '').trim(),
        createdAt: serverTimestamp()
      });
      closeModal('doctorIssueModal');
      showToast('تم إرسال البلاغ للإدارة بنجاح');
    } catch (err) {
      showToast('تعذر إرسال البلاغ: ' + (err.code || err.message), 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }
});


/* ================= الميزات الجديدة: تأكيد الخروج + التحديث الداخلي + التمريض + الطب البيطري ================= */

function isNewerVersion(remoteVer, localVer) {
  const r = String(remoteVer || '').split('.').map(n => parseInt(n, 10) || 0);
  const l = String(localVer || '').split('.').map(n => parseInt(n, 10) || 0);
  const maxLen = Math.max(r.length, l.length);
  for (let i = 0; i < maxLen; i++) {
    const rv = r[i] || 0;
    const lv = l[i] || 0;
    if (rv > lv) return true;
    if (rv < lv) return false;
  }
  return false;
}

function getFinalBookingFee(baseFee) {
  const base = Number(baseFee || 0);
  const fee = Math.max(0, Number(state.platformFeeIqd || 0));
  return base + fee;
}

function checkAppVersionData(data) {
  if (!data || !data.latestVersion) return;
  state.appUpdateInfo = data;
  // استثناء حساب الإدارة من الإيقاف بسبب التحديث
  if (isAdminUser()) return;
  try {
    if (sessionStorage.getItem('hala_skipped_update_ver') === String(data.latestVersion)) return;
  } catch (_) {}
  if (isNewerVersion(data.latestVersion, CURRENT_APP_VERSION)) {
    const msgEl = document.getElementById('appUpdateMessage');
    const verEl = document.getElementById('appUpdateVersionText');
    if (msgEl) msgEl.textContent = data.message || 'يرجى تحديث التطبيق للاستفادة من أحدث الميزات والتحسينات';
    if (verEl) verEl.textContent = `الإصدار الحالي: ${CURRENT_APP_VERSION} • الإصدار الجديد: ${data.latestVersion}`;
    document.getElementById('appUpdateModal')?.classList.remove('hidden');
  }
}

async function performInAppUpdate() {
  const btn = document.getElementById('appUpdateNowBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'جاري تحديث التطبيق...'; }
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) {
        if (reg.active) reg.active.postMessage({ type: 'HALA_CLEAR_CACHES_AND_UPDATE' });
        await reg.update().catch(() => {});
      }
    }
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map(k => caches.delete(k)));
    }
  } catch (_) {}
  const targetVer = encodeURIComponent(state.appUpdateInfo?.latestVersion || Date.now());
  const url = new URL(window.location.href);
  url.searchParams.set('_v', targetVer);
  url.searchParams.set('_t', String(Date.now()));
  window.location.replace(url.toString());
}

function formatCleanPhoneForWa(phone) {
  const digits = String(phone || '').replace(/[^0-9]/g, '');
  if (!digits) return '';
  if (digits.startsWith('964')) return digits;
  if (digits.startsWith('07')) return '964' + digits.slice(1);
  return digits;
}

function sanitizeRegistrarDisplay(name, source) {
  const clean = String(name || '').trim();
  if (source === 'admin') return 'تم التسجيل من الإدارة';
  if (source === 'self') return 'تسجيل ذاتي';
  if (!clean || clean.includes('@') || clean.toLowerCase() === 'bykwelcome@gmail.com') {
    return source === 'delegate' ? 'مندوب معتمد' : 'تم التسجيل من الإدارة';
  }
  return clean;
}

async function resolveSafeRegistrarInfo() {
  if (isAdminUser()) {
    return { registrationSource: 'admin', safeName: 'الإدارة' };
  }
  if (state.isApprovedDelegate && state.user?.uid) {
    try {
      const snap = await getDoc(doc(db, 'delegate_requests', state.user.uid));
      if (snap.exists()) {
        const d = snap.data();
        const realName = String(d.fullName || d.name || '').trim();
        if (realName && !realName.includes('@')) {
          return { registrationSource: 'delegate', safeName: realName };
        }
      }
    } catch (_) {}
    const dn = String(state.user.displayName || '').trim();
    return { registrationSource: 'delegate', safeName: (dn && !dn.includes('@')) ? dn : 'مندوب معتمد' };
  }
  return { registrationSource: 'self', safeName: '' };
}

function buildNurseCardHtml(n) {
  const phone = escapeHtml(n.phone || '');
  const wa = formatCleanPhoneForWa(n.phone);
  const photoHtml = n.photoUrl ? `<img class="nv-avatar" src="${escapeHtml(n.photoUrl)}" alt="${escapeHtml(n.name || '')}" loading="lazy" />` : '';
  return `
    <div class="doc-card nurse-card">
      <div class="nv-card-top">
        ${photoHtml}
        <div style="flex:1;">
          <div class="nurse-badge">تمريض معتمد</div>
          <div class="doc-name">${escapeHtml(n.name || '-')}</div>
        </div>
      </div>
      <div class="doc-spec">${escapeHtml(n.nurseService || 'خدمات تمريضية')}</div>
      <div class="hint-text" style="margin:4px 0;">📍 ${escapeHtml(n.gov || '')}${n.district ? ' — ' + escapeHtml(n.district) : ''}${n.address ? ' • ' + escapeHtml(n.address) : ''}</div>
      ${n.workHours ? `<div class="hint-text" style="margin:2px 0;">🕒 ${escapeHtml(n.workHours)}</div>` : ''}
      ${n.notes ? `<div class="hint-text" style="margin:2px 0;">${escapeHtml(n.notes)}</div>` : ''}
      <div class="nv-actions-row">
        ${phone ? `<a class="nv-call-btn" href="tel:${phone}">اتصال هاتفي</a>` : ''}
        ${wa ? `<a class="nv-wa-btn" href="https://wa.me/${wa}" target="_blank" rel="noopener">واتساب</a>` : ''}
      </div>
    </div>
  `;
}

function buildVetCardHtml(v) {
  const phone = escapeHtml(v.phone || '');
  const wa = formatCleanPhoneForWa(v.phone);
  const photoHtml = v.photoUrl ? `<img class="nv-avatar" src="${escapeHtml(v.photoUrl)}" alt="${escapeHtml(v.name || '')}" loading="lazy" />` : '';
  return `
    <div class="doc-card vet-card">
      <div class="nv-card-top">
        ${photoHtml}
        <div style="flex:1;">
          <div class="vet-badge">عيادة بيطرية معتمدة</div>
          <div class="doc-name">${escapeHtml(v.name || '-')}</div>
        </div>
      </div>
      <div class="doc-spec">${escapeHtml(v.ownerName ? 'إشراف: ' + v.ownerName + ' • ' : '')}${escapeHtml(v.vetSpecialty || 'الطب البيطري')}</div>
      <div class="hint-text" style="margin:4px 0;">📍 ${escapeHtml(v.gov || '')}${v.district ? ' — ' + escapeHtml(v.district) : ''}${v.address ? ' • ' + escapeHtml(v.address) : ''}</div>
      ${v.workHours ? `<div class="hint-text" style="margin:2px 0;">🕒 ${escapeHtml(v.workHours)}</div>` : ''}
      ${v.notes ? `<div class="hint-text" style="margin:2px 0;">${escapeHtml(v.notes)}</div>` : ''}
      <div class="nv-actions-row">
        ${phone ? `<a class="nv-call-btn" href="tel:${phone}">اتصال هاتفي</a>` : ''}
        ${wa ? `<a class="nv-wa-btn" href="https://wa.me/${wa}" target="_blank" rel="noopener">واتساب</a>` : ''}
      </div>
    </div>
  `;
}

async function renderAdminNursesPanel(container) {
  if (!container || !isAdminUser()) return;
  container.innerHTML = `<div class="card-box" style="text-align:center;"><p class="hint-text">جاري تحميل طلبات التمريض...</p></div>`;
  try {
    const snap = await getDocs(collection(db, 'nurses'));
    const items = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    state.nurses = items;
    if (!items.length) {
      container.innerHTML = `<div class="card-box" style="text-align:center;">لا توجد طلبات تمريض مسجلة حالياً.</div>`;
      return;
    }
    container.innerHTML = items.map(n => `
      <div class="doc-card nurse-card" style="padding:12px; margin-bottom:10px;">
        <div class="doc-top">
          <strong>${escapeHtml(n.name || '-')}</strong>
          <span class="status-pill ${n.status === 'approved' ? 'open' : n.status === 'rejected' ? 'closed' : 'pending'}">${n.status === 'approved' ? 'معتمد' : n.status === 'rejected' ? 'مرفوض' : 'بانتظار الموافقة'}</span>
        </div>
        <div class="hint-text" style="margin:4px 0;">${escapeHtml(n.nurseService || '')} • ${escapeHtml(n.gov || '')} — ${escapeHtml(n.district || '')}</div>
        <div class="hint-text" style="margin:2px 0;">📞 ${escapeHtml(n.phone || '')} • 📍 ${escapeHtml(n.address || '')}</div>
        ${n.photoUrl ? `<img class="nv-avatar" src="${escapeHtml(n.photoUrl)}" alt="" style="margin:6px 0;" />` : ''}
        <div class="hint-text" style="margin:2px 0;">سجّله المندوب: ${escapeHtml(sanitizeRegistrarDisplay(n.registeredByDelegateName, n.registrationSource))}</div>
        <div class="dual-actions" style="margin-top:8px;">
          ${n.status !== 'approved' ? `<button type="button" class="btn-primary js-nurse-approve" data-id="${escapeHtml(n.id)}">موافقة وتفعيل</button>` : `<button type="button" class="btn-secondary js-nurse-toggle" data-id="${escapeHtml(n.id)}" data-active="${n.isActive === false ? '1' : '0'}">${n.isActive === false ? 'تفعيل الظهور' : 'إخفاء مؤقت'}</button>`}
          ${n.status === 'pending' ? `<button type="button" class="btn-danger-soft js-nurse-reject" data-id="${escapeHtml(n.id)}">رفض</button>` : ''}
          <button type="button" class="btn-danger-soft js-nurse-delete" data-id="${escapeHtml(n.id)}">حذف</button>
        </div>
      </div>
    `).join('');
    container.querySelectorAll('.js-nurse-approve').forEach(b => b.addEventListener('click', async () => {
      await updateDoc(doc(db, 'nurses', b.dataset.id), { status: 'approved', isActive: true, approvedAt: serverTimestamp() });
      showToast('تم اعتماد الممرض وسيظهر ضمن أيقونة (الكل) فقط');
      renderAdminNursesPanel(container);
    }));
    container.querySelectorAll('.js-nurse-toggle').forEach(b => b.addEventListener('click', async () => {
      await updateDoc(doc(db, 'nurses', b.dataset.id), { isActive: b.dataset.active === '1' });
      showToast('تم تحديث حالة ظهور الممرض');
      renderAdminNursesPanel(container);
    }));
    container.querySelectorAll('.js-nurse-reject').forEach(b => b.addEventListener('click', async () => {
      await updateDoc(doc(db, 'nurses', b.dataset.id), { status: 'rejected', isActive: false });
      showToast('تم رفض طلب الممرض', 'warn');
      renderAdminNursesPanel(container);
    }));
    container.querySelectorAll('.js-nurse-delete').forEach(b => b.addEventListener('click', async () => {
      if (!confirm('هل تريد حذف سجل هذا الممرض نهائياً؟')) return;
      await deleteDoc(doc(db, 'nurses', b.dataset.id));
      showToast('تم حذف السجل');
      renderAdminNursesPanel(container);
    }));
  } catch (err) {
    container.innerHTML = `<div class="card-box">تعذر تحميل بيانات التمريض: ${escapeHtml(err.message)}</div>`;
  }
}

async function renderAdminVetsPanel(container) {
  if (!container || !isAdminUser()) return;
  container.innerHTML = `<div class="card-box" style="text-align:center;"><p class="hint-text">جاري تحميل العيادات البيطرية...</p></div>`;
  try {
    const snap = await getDocs(collection(db, 'vet_clinics'));
    const items = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    state.vetClinics = items;
    if (!items.length) {
      container.innerHTML = `<div class="card-box" style="text-align:center;">لا توجد عيادات بيطرية مسجلة حالياً.</div>`;
      return;
    }
    container.innerHTML = items.map(v => `
      <div class="doc-card vet-card" style="padding:12px; margin-bottom:10px;">
        <div class="doc-top">
          <strong>${escapeHtml(v.name || '-')}</strong>
          <span class="status-pill ${v.status === 'approved' ? 'open' : v.status === 'rejected' ? 'closed' : 'pending'}">${v.status === 'approved' ? 'معتمدة' : v.status === 'rejected' ? 'مرفوضة' : 'بانتظار الموافقة'}</span>
        </div>
        <div class="hint-text" style="margin:4px 0;">${escapeHtml(v.ownerName || '')} • ${escapeHtml(v.vetSpecialty || '')} • ${escapeHtml(v.gov || '')} — ${escapeHtml(v.district || '')}</div>
        <div class="hint-text" style="margin:2px 0;">📞 ${escapeHtml(v.phone || '')} • 📍 ${escapeHtml(v.address || '')}</div>
        ${v.photoUrl ? `<img class="nv-avatar" src="${escapeHtml(v.photoUrl)}" alt="" style="margin:6px 0;" />` : ''}
        <div class="hint-text" style="margin:2px 0;">سجّلها المندوب: ${escapeHtml(sanitizeRegistrarDisplay(v.registeredByDelegateName, v.registrationSource))}</div>
        <div class="dual-actions" style="margin-top:8px;">
          ${v.status !== 'approved' ? `<button type="button" class="btn-primary js-vet-approve" data-id="${escapeHtml(v.id)}">موافقة وتفعيل</button>` : `<button type="button" class="btn-secondary js-vet-toggle" data-id="${escapeHtml(v.id)}" data-active="${v.isActive === false ? '1' : '0'}">${v.isActive === false ? 'تفعيل الظهور' : 'إخفاء مؤقت'}</button>`}
          ${v.status === 'pending' ? `<button type="button" class="btn-danger-soft js-vet-reject" data-id="${escapeHtml(v.id)}">رفض</button>` : ''}
          <button type="button" class="btn-danger-soft js-vet-delete" data-id="${escapeHtml(v.id)}">حذف</button>
        </div>
      </div>
    `).join('');
    container.querySelectorAll('.js-vet-approve').forEach(b => b.addEventListener('click', async () => {
      await updateDoc(doc(db, 'vet_clinics', b.dataset.id), { status: 'approved', isActive: true, approvedAt: serverTimestamp() });
      showToast('تم اعتماد العيادة البيطرية وستظهر حصرياً في أيقونة (الطب البيطري)');
      renderAdminVetsPanel(container);
    }));
    container.querySelectorAll('.js-vet-toggle').forEach(b => b.addEventListener('click', async () => {
      await updateDoc(doc(db, 'vet_clinics', b.dataset.id), { isActive: b.dataset.active === '1' });
      showToast('تم تحديث حالة ظهور العيادة البيطرية');
      renderAdminVetsPanel(container);
    }));
    container.querySelectorAll('.js-vet-reject').forEach(b => b.addEventListener('click', async () => {
      await updateDoc(doc(db, 'vet_clinics', b.dataset.id), { status: 'rejected', isActive: false });
      showToast('تم رفض طلب العيادة البيطرية', 'warn');
      renderAdminVetsPanel(container);
    }));
    container.querySelectorAll('.js-vet-delete').forEach(b => b.addEventListener('click', async () => {
      if (!confirm('هل تريد حذف سجل هذه العيادة البيطرية نهائياً؟')) return;
      await deleteDoc(doc(db, 'vet_clinics', b.dataset.id));
      showToast('تم حذف السجل');
      renderAdminVetsPanel(container);
    }));
  } catch (err) {
    container.innerHTML = `<div class="card-box">تعذر تحميل العيادات البيطرية: ${escapeHtml(err.message)}</div>`;
  }
}

async function renderAdminAppVersionPanel(container) {
  if (!container || !isAdminUser()) return;
  let cur = { latestVersion: CURRENT_APP_VERSION, message: 'يرجى تحديث التطبيق للاستفادة من أحدث الميزات والتحسينات' };
  try {
    const snap = await getDoc(doc(db, 'app_config', 'version'));
    if (snap.exists()) cur = { ...cur, ...snap.data() };
  } catch (_) {}
  container.innerHTML = `
    <div class="card-box">
      <h3 class="section-title">إدارة التحديث الداخلي للتطبيق</h3>
      <p class="hint-text">الإصدار المثبّت في الكود حالياً: <strong>${escapeHtml(CURRENT_APP_VERSION)}</strong>. عند رفع تحديث جديد على GitHub، ارفع رقم الإصدار هنا لتظهر نافذة التحديث لكل المستخدمين.</p>
      <div class="field-group">
        <label>أحدث رقم إصدار متوفر</label>
        <input id="adminLatestVerInput" type="text" dir="ltr" value="${escapeHtml(cur.latestVersion || CURRENT_APP_VERSION)}" placeholder="مثال: 2.2.0" />
      </div>
      <div class="field-group">
        <label>نص رسالة التحديث للمستخدمين</label>
        <textarea id="adminVerMsgInput" rows="2">${escapeHtml(cur.message || 'يرجى تحديث التطبيق للاستفادة من أحدث الميزات والتحسينات')}</textarea>
      </div>
      <button id="saveAppVersionBtn" type="button" class="btn-primary full-w">حفظ ونشر إشعار التحديث</button>
    </div>
  `;
  document.getElementById('saveAppVersionBtn')?.addEventListener('click', async () => {
    const latestVersion = document.getElementById('adminLatestVerInput')?.value.trim() || CURRENT_APP_VERSION;
    const message = document.getElementById('adminVerMsgInput')?.value.trim() || 'يرجى تحديث التطبيق للاستفادة من أحدث الميزات والتحسينات';
    try {
      await setDoc(doc(db, 'app_config', 'version'), { latestVersion, message, updatedAt: serverTimestamp() }, { merge: true });
      showToast('تم تحديث إصدار التطبيق بنجاح');
    } catch (err) {
      showToast('تعذر حفظ الإصدار: ' + err.message, 'error');
    }
  });

  // قسم إدارة رسوم الخدمة (SuperQi) للإدارة فقط
  let curFee = { platformFeeIqd: 0, showPlatformFeeBreakdown: false };
  try {
    const pSnap = await getDoc(doc(db, 'app_config', 'pricing'));
    if (pSnap.exists()) curFee = { ...curFee, ...pSnap.data() };
  } catch (_) {}
  const feeBox = document.createElement('div');
  feeBox.className = 'card-box';
  feeBox.style.marginTop = '12px';
  feeBox.innerHTML = `
    <h3 class="section-title">إعداد رسوم الخدمة والكشفية (خاص بالإدارة)</h3>
    <p class="hint-text">اضبط القيمة على <strong>0</strong> حالياً قبل إطلاق الدفع، وعند تفعيل <strong>SuperQi</strong> ضعها <strong>2000</strong> لتُضاف تلقائياً لجميع الكشفيات والحجوزات.</p>
    <div class="field-group">
      <label>المبلغ الإضافي الثابت (دينار عراقي)</label>
      <input id="adminPlatformFeeInput" type="number" min="0" step="250" dir="ltr" value="${Number(curFee.platformFeeIqd || 0)}" />
    </div>
    <label style="display:flex; align-items:center; gap:8px; margin:8px 0 12px; font-weight:700; cursor:pointer;">
      <input id="adminShowFeeBreakdownInput" type="checkbox" ${curFee.showPlatformFeeBreakdown ? 'checked' : ''} />
      <span>إظهار تفصيل رسوم الخدمة للمستخدمين</span>
    </label>
    <button id="savePlatformFeeBtn" type="button" class="btn-primary full-w">حفظ إعداد رسوم الخدمة</button>
  `;
  container.appendChild(feeBox);
  document.getElementById('savePlatformFeeBtn')?.addEventListener('click', async () => {
    const platformFeeIqd = Math.max(0, parseInt(document.getElementById('adminPlatformFeeInput')?.value, 10) || 0);
    const showPlatformFeeBreakdown = Boolean(document.getElementById('adminShowFeeBreakdownInput')?.checked);
    try {
      await setDoc(doc(db, 'app_config', 'pricing'), {
        platformFeeIqd,
        showPlatformFeeBreakdown,
        updatedAt: serverTimestamp()
      }, { merge: true });
      state.platformFeeIqd = platformFeeIqd;
      state.showPlatformFeeBreakdown = showPlatformFeeBreakdown;
      renderDoctors();
      showToast('تم حفظ إعداد رسوم الخدمة بنجاح');
    } catch (err) {
      showToast('تعذر حفظ الرسوم: ' + err.message, 'error');
    }
  });
}

document.addEventListener('DOMContentLoaded', () => {
  // تأكيد الخروج من التطبيق
  document.getElementById('confirmExitYesBtn')?.addEventListener('click', () => {
    state.allowAppExit = true;
    document.getElementById('exitConfirmModal')?.classList.add('hidden');
    try { window.close(); } catch (_) {}
    setTimeout(() => {
      try {
        if (history.length > 2) history.go(-2);
        else history.back();
      } catch (_) {}
    }, 60);
  });
  document.getElementById('confirmExitNoBtn')?.addEventListener('click', () => {
    closeModal('exitConfirmModal');
  });

  // تحديث التطبيق من الداخل
  document.getElementById('appUpdateNowBtn')?.addEventListener('click', performInAppUpdate);
  document.getElementById('appUpdateLaterBtn')?.addEventListener('click', () => {
    try {
      if (state.appUpdateInfo?.latestVersion) {
        sessionStorage.setItem('hala_skipped_update_ver', String(state.appUpdateInfo.latestVersion));
      }
    } catch (_) {}
    document.getElementById('appUpdateModal')?.classList.add('hidden');
  });

  // فتح التسجيل الذاتي من قسم المزيد (كممرض / طبيب بيطري)
  document.getElementById('openSelfNurseRegBtn')?.addEventListener('click', () => {
    if (!state.user?.uid) { showToast('يرجى تسجيل الدخول أولاً', 'error'); return; }
    const sel = document.getElementById('nurseGovSelect');
    if (sel && !sel.options.length) sel.innerHTML = GOVERNORATES.map(g => `<option value="${g}">${g}</option>`).join('');
    openModal('nurseRegModal');
  });
  document.getElementById('openSelfVetRegBtn')?.addEventListener('click', () => {
    if (!state.user?.uid) { showToast('يرجى تسجيل الدخول أولاً', 'error'); return; }
    const sel = document.getElementById('vetGovSelect');
    if (sel && !sel.options.length) sel.innerHTML = GOVERNORATES.map(g => `<option value="${g}">${g}</option>`).join('');
    openModal('vetRegModal');
  });

  // تسجيل ممرض جديد (للمندوبين المعتمدين أو التسجيل الذاتي أو الإدارة)
  document.getElementById('delAddNurseBtn')?.addEventListener('click', () => {
    if (!state.user?.uid) { showToast('يرجى تسجيل الدخول أولاً', 'error'); return; }
    const sel = document.getElementById('nurseGovSelect');
    if (sel && !sel.options.length) sel.innerHTML = GOVERNORATES.map(g => `<option value="${g}">${g}</option>`).join('');
    openModal('nurseRegModal');
  });
  document.getElementById('closeNurseRegBtn')?.addEventListener('click', () => closeModal('nurseRegModal'));
  document.getElementById('nurseRegForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.user?.uid) { showToast('يرجى تسجيل الدخول أولاً', 'error'); return; }
    const photoFile = document.getElementById('nursePhotoInput')?.files?.[0];
    if (!photoFile) { showToast('يرجى إرفاق الصورة الشخصية للممرض', 'error'); return; }
    const btn = document.getElementById('submitNurseRegBtn');
    if (btn) btn.disabled = true;
    try {
      const photoUrl = await compressImageFile(photoFile, 400, 0.72);
      const regInfo = await resolveSafeRegistrarInfo();
      await addDoc(collection(db, 'nurses'), {
        userId: state.user.uid,
        name: document.getElementById('nurseNameInput').value.trim(),
        nurseService: document.getElementById('nurseServiceInput').value.trim(),
        gov: document.getElementById('nurseGovSelect').value,
        district: document.getElementById('nurseDistrictInput').value.trim(),
        phone: document.getElementById('nursePhoneInput').value.trim(),
        address: document.getElementById('nurseAddressInput').value.trim(),
        workHours: document.getElementById('nurseHoursInput').value.trim(),
        notes: document.getElementById('nurseNotesInput').value.trim(),
        photoUrl,
        status: 'pending',
        isActive: false,
        registrationSource: regInfo.registrationSource,
        registeredByDelegateUid: regInfo.registrationSource === 'delegate' ? state.user.uid : (regInfo.registrationSource === 'admin' ? state.user.uid : null),
        registeredByDelegateName: regInfo.safeName,
        createdAt: serverTimestamp()
      });
      e.target.reset();
      closeModal('nurseRegModal');
      showToast('تم إرسال طلب تسجيل الممرض بنجاح، بانتظار موافقة الإدارة');
      refreshAllData();
    } catch (err) {
      showToast('تعذر إرسال الطلب: ' + (err.code || err.message), 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // تسجيل عيادة بيطرية (للمندوبين المعتمدين أو التسجيل الذاتي أو الإدارة)
  document.getElementById('delAddVetBtn')?.addEventListener('click', () => {
    if (!state.user?.uid) { showToast('يرجى تسجيل الدخول أولاً', 'error'); return; }
    const sel = document.getElementById('vetGovSelect');
    if (sel && !sel.options.length) sel.innerHTML = GOVERNORATES.map(g => `<option value="${g}">${g}</option>`).join('');
    openModal('vetRegModal');
  });
  document.getElementById('closeVetRegBtn')?.addEventListener('click', () => closeModal('vetRegModal'));
  document.getElementById('vetRegForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.user?.uid) { showToast('يرجى تسجيل الدخول أولاً', 'error'); return; }
    const photoFile = document.getElementById('vetPhotoInput')?.files?.[0];
    if (!photoFile) { showToast('يرجى إرفاق الصورة الشخصية أو شعار العيادة', 'error'); return; }
    const btn = document.getElementById('submitVetRegBtn');
    if (btn) btn.disabled = true;
    try {
      const photoUrl = await compressImageFile(photoFile, 400, 0.72);
      const regInfo = await resolveSafeRegistrarInfo();
      await addDoc(collection(db, 'vet_clinics'), {
        userId: state.user.uid,
        name: document.getElementById('vetClinicNameInput').value.trim(),
        ownerName: document.getElementById('vetOwnerNameInput').value.trim(),
        vetSpecialty: document.getElementById('vetServiceInput').value.trim(),
        gov: document.getElementById('vetGovSelect').value,
        district: document.getElementById('vetDistrictInput').value.trim(),
        phone: document.getElementById('vetPhoneInput').value.trim(),
        address: document.getElementById('vetAddressInput').value.trim(),
        workHours: document.getElementById('vetHoursInput').value.trim(),
        notes: document.getElementById('vetNotesInput').value.trim(),
        photoUrl,
        status: 'pending',
        isActive: false,
        registrationSource: regInfo.registrationSource,
        registeredByDelegateUid: regInfo.registrationSource === 'delegate' ? state.user.uid : (regInfo.registrationSource === 'admin' ? state.user.uid : null),
        registeredByDelegateName: regInfo.safeName,
        createdAt: serverTimestamp()
      });
      e.target.reset();
      closeModal('vetRegModal');
      showToast('تم إرسال طلب تسجيل العيادة البيطرية بنجاح، بانتظار موافقة الإدارة');
      refreshAllData();
    } catch (err) {
      showToast('تعذر إرسال الطلب: ' + (err.code || err.message), 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  });
});

// طبقة ردع خفيفة لحماية الخصوصية داخل المتصفح (PrintScreen + منع حفظ الصور بالضغط المطوّل)
document.addEventListener('keyup', (e) => {
  if (e.key === 'PrintScreen') {
    try { navigator.clipboard?.writeText(''); } catch (_) {}
    showToast('لا يمكن أخذ لقطة شاشة', 'warn');
  }
});
document.addEventListener('contextmenu', (e) => {
  if (e.target && e.target.tagName === 'IMG') {
    e.preventDefault();
    showToast('لا يمكن حفظ أو التقاط هذه الصورة', 'warn');
  }
});
