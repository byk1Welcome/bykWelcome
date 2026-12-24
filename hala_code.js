/**
 * HELA BEEK (هلا بيك) — Hala Code (هلا كودي) Live Voice Module
 * Live 2-way WebRTC audio calls between Patient and Clinic Secretary using Secretary Code (e.g. byk845451)
 * Gifting & Vouchers: Admin gifts random unique users; each voucher grants 3 voice calls.
 * Security & Atomicity:
 *   - No deduction on call request, rejection, no-answer, or connection failure.
 *   - Single atomic Firestore runTransaction deduction on accept with `charged: true` idempotency guard.
 *   - Zero audio recording or audio file storage.
 *   - Strict 5-minute (300s) call duration limit with automatic termination.
 *   - 100% Free Spark-compatible WebRTC audio fixes (STUN pool, ICE queue, Autoplay unlock, live ICE state).
 */

import {
  collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  serverTimestamp, query, where, runTransaction, onSnapshot
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

const STUN_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun3.l.google.com:19302' }
  ]
};

const AUDIO_CONSTRAINTS = {
  audio: {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true
  },
  video: false
};

const NO_VOUCHER_MSG = 'ليس لديك قسائم هلا كودي الصوتية';

let ctx = null;
let unsubVouchers = null;
let unsubIncomingCalls = null;
let unsubActiveCall = null;
let unsubCallerIce = null;
let unsubCalleeIce = null;

let pc = null;
let localStream = null;
let remoteAudioEl = null;
let callTimerId = null;
let callStartedAtMs = 0;
let pendingIceCandidates = [];
let remoteDescReady = false;

const halaState = {
  userVouchers: [],
  secretaryCode: '',
  activeCall: null,
  activeCallRole: '', // 'patient' | 'secretary'
  incomingCall: null,
  isMuted: false,
  isSpeakerLoud: true,
  adminBatches: [],
  adminEligibleCount: 0,
  ringAudioCtx: null,
  listenersKey: '',
  swReg: null,
  pendingNotifAction: null
};

// ---------------- Helpers ----------------
function normCode(val) {
  return String(val || '').trim().toLowerCase().replace(/\s+/g, '');
}

function generateDeterministicSecCode(uid) {
  let h = 2166136261;
  const s = String(uid || 'sec');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const num = String(Math.abs(h) % 900000 + 100000);
  return `byk${num}`;
}

function fisherYatesShuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const rand = new Uint32Array(1);
    crypto.getRandomValues(rand);
    const j = rand[0] % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function formatMMSS(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function formatDateAr(ts) {
  if (!ts) return '';
  try {
    const d = typeof ts?.toDate === 'function' ? ts.toDate() : new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('ar-IQ', { dateStyle: 'short', timeStyle: 'short' });
  } catch (_) { return ''; }
}

function getRemoteAudio() {
  if (!remoteAudioEl) {
    remoteAudioEl = document.getElementById('halaRemoteAudio');
    if (!remoteAudioEl) {
      remoteAudioEl = document.createElement('audio');
      remoteAudioEl.id = 'halaRemoteAudio';
      remoteAudioEl.autoplay = true;
      remoteAudioEl.playsInline = true;
      remoteAudioEl.setAttribute('playsinline', '');
      remoteAudioEl.setAttribute('webkit-playsinline', '');
      remoteAudioEl.muted = false;
      remoteAudioEl.style.display = 'none';
      document.body.appendChild(remoteAudioEl);
    }
  }
  return remoteAudioEl;
}

function unlockRemoteAudioGesture() {
  // Called directly inside user click handler to bypass mobile Chrome/Safari autoplay blocking
  try {
    const audio = getRemoteAudio();
    audio.muted = false;
    audio.volume = halaState.isSpeakerLoud ? 1 : 0.45;
    if (!audio.srcObject) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        if (!halaState.ringAudioCtx) halaState.ringAudioCtx = new AC();
        if (halaState.ringAudioCtx.state === 'suspended') {
          halaState.ringAudioCtx.resume().catch(() => {});
        }
      }
    } else {
      audio.play().catch(() => {});
    }
  } catch (_) {}
}

function playSoftRingBeep() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!halaState.ringAudioCtx) halaState.ringAudioCtx = new AC();
    const ac = halaState.ringAudioCtx;
    if (ac.state === 'suspended') ac.resume().catch(() => {});
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = 'sine';
    osc.frequency.value = 520;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start();
    osc.stop(ac.currentTime + 0.35);
  } catch (_) {}
}

function attachRemoteTrackHandler(peerConn) {
  peerConn.ontrack = ev => {
    const audio = getRemoteAudio();
    const stream = ev.streams && ev.streams[0] ? ev.streams[0] : new MediaStream([ev.track]);
    audio.srcObject = stream;
    audio.muted = false;
    audio.volume = halaState.isSpeakerLoud ? 1 : 0.45;
    const playPromise = audio.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        setCallStatusUI('اضغط على زر «مكبر الصوت» لتشغيل الصوت', 'المتصفح يحتاج نقرة لتفعيل السماعة');
      });
    }
  };
}

function queueOrAddIceCandidate(candidateObj) {
  if (!pc || !candidateObj) return;
  if (remoteDescReady && pc.remoteDescription) {
    pc.addIceCandidate(new RTCIceCandidate(candidateObj)).catch(err => {
      console.warn('HalaCode ICE add failed:', err?.message || err);
    });
  } else {
    pendingIceCandidates.push(candidateObj);
  }
}

async function flushPendingIceCandidates() {
  if (!pc || !pc.remoteDescription) return;
  remoteDescReady = true;
  const list = [...pendingIceCandidates];
  pendingIceCandidates = [];
  for (const c of list) {
    try {
      await pc.addIceCandidate(new RTCIceCandidate(c));
    } catch (err) {
      console.warn('HalaCode queued ICE failed:', err?.message || err);
    }
  }
}

function setCallStatusUI(statusText, subText) {
  const stEl = document.getElementById('halaCallStatusText');
  const subEl = document.getElementById('halaCallSubText');
  if (stEl && statusText) stEl.textContent = statusText;
  if (subEl && subText) subEl.textContent = subText;
}

function bindConnectionStateMonitor(peerConn) {
  const onState = () => {
    const ice = peerConn.iceConnectionState;
    const conn = peerConn.connectionState;
    if (ice === 'connected' || ice === 'completed' || conn === 'connected') {
      setCallStatusUI('متصل بصوت مباشر', 'تحدث الآن — لا يتم تسجيل أو حفظ الصوت');
      if (!callTimerId) startCallTimer();
    } else if (ice === 'checking' || conn === 'connecting') {
      setCallStatusUI('جاري ربط الصوت...', 'يرجى الانتظار لحظات');
    } else if (ice === 'disconnected') {
      setCallStatusUI('تقطع مؤقت في الشبكة...', 'جاري محاولة إعادة ربط الصوت لنفس الجلسة');
    } else if (ice === 'failed' || conn === 'failed') {
      setCallStatusUI('تعذر ربط الصوت عبر الشبكة الحالية', 'جرّب شبكة Wi-Fi أو أعد المحاولة (بدون خصم مكرر)');
    }
  };
  peerConn.oniceconnectionstatechange = onState;
  peerConn.onconnectionstatechange = onState;
}

function cleanupCallMedia() {
  if (callTimerId) { clearInterval(callTimerId); callTimerId = null; }
  callStartedAtMs = 0;
  pendingIceCandidates = [];
  remoteDescReady = false;
  if (unsubCallerIce) { unsubCallerIce(); unsubCallerIce = null; }
  if (unsubCalleeIce) { unsubCalleeIce(); unsubCalleeIce = null; }
  if (unsubActiveCall) { unsubActiveCall(); unsubActiveCall = null; }
  if (pc) {
    try {
      pc.ontrack = null;
      pc.onicecandidate = null;
      pc.oniceconnectionstatechange = null;
      pc.onconnectionstatechange = null;
      pc.close();
    } catch (_) {}
    pc = null;
  }
  if (localStream) {
    try { localStream.getTracks().forEach(t => t.stop()); } catch (_) {}
    localStream = null;
  }
  if (remoteAudioEl) {
    try { remoteAudioEl.srcObject = null; } catch (_) {}
  }
  halaState.isMuted = false;
  halaState.activeCall = null;
  halaState.activeCallRole = '';
  hideCallOverlay();
}

function ensureOverlayElements() {
  if (document.getElementById('halaCallOverlay')) return;

  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <!-- إشعار عائم مصغّر للمكالمة الواردة للسكرتير (أعلى الشاشة بدون حجب التطبيق) -->
    <div id="halaIncomingModal" class="hala-floating-banner hidden" style="z-index:1200;">
      <div class="hala-banner-card hala-incoming-card">
        <div class="hala-banner-top">
          <div class="hala-banner-avatar">🔔</div>
          <div class="hala-banner-info">
            <div class="hala-incoming-title">مكالمة واردة من مراجع</div>
            <div id="halaIncomingPatientName" class="hala-caller-name">اسم المريض</div>
          </div>
          <div class="hala-incoming-actions">
            <button id="halaAcceptCallBtn" type="button" class="hala-btn-accept">رد</button>
            <button id="halaRejectCallBtn" type="button" class="hala-btn-reject">رفض</button>
          </div>
        </div>
      </div>
    </div>

    <!-- شريط عائم مصغّر للمحادثة الصوتية المباشرة (أعلى الشاشة بدون حجب التطبيق) -->
    <div id="halaCallOverlay" class="hala-floating-banner hidden" style="z-index:1210;">
      <div class="hala-banner-card hala-call-card">
        <div class="hala-banner-top">
          <div class="hala-banner-avatar">🎙️</div>
          <div class="hala-banner-info">
            <div class="hala-banner-name-row">
              <div id="halaCallPeerName" class="hala-caller-name">-</div>
              <div id="halaCallTimer" class="hala-call-timer">00:00</div>
            </div>
            <div id="halaCallStatusText" class="hala-call-status">جاري الاتصال...</div>
            <div id="halaCallSubText" class="hala-call-sub">محادثة صوتية مباشرة</div>
          </div>
        </div>
        <div class="hala-call-controls">
          <button id="halaMuteBtn" type="button" class="hala-ctrl-btn">كتم المايك</button>
          <button id="halaSpeakerBtn" type="button" class="hala-ctrl-btn">مكبر الصوت</button>
          <button id="halaEndCallBtn" type="button" class="hala-ctrl-btn hala-ctrl-end">إنهاء</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(wrap);

  document.getElementById('halaAcceptCallBtn')?.addEventListener('click', acceptIncomingCall);
  document.getElementById('halaRejectCallBtn')?.addEventListener('click', rejectIncomingCall);
  document.getElementById('halaEndCallBtn')?.addEventListener('click', endActiveCall);
  document.getElementById('halaMuteBtn')?.addEventListener('click', toggleMute);
  document.getElementById('halaSpeakerBtn')?.addEventListener('click', toggleSpeaker);
}

function showIncomingModal(callData) {
  ensureOverlayElements();
  document.getElementById('halaIncomingPatientName').textContent = callData.patientName || 'مراجع عيادة';
  document.getElementById('halaIncomingModal').classList.remove('hidden');
  playSoftRingBeep();
}

function hideIncomingModal() {
  document.getElementById('halaIncomingModal')?.classList.add('hidden');
}

function showCallOverlay(peerName, statusText, subText = 'محادثة صوتية مباشرة') {
  ensureOverlayElements();
  document.getElementById('halaCallPeerName').textContent = peerName || '-';
  document.getElementById('halaCallStatusText').textContent = statusText || 'جاري الاتصال...';
  document.getElementById('halaCallSubText').textContent = subText;
  document.getElementById('halaMuteBtn').textContent = halaState.isMuted ? 'تشغيل المايك' : 'كتم المايك';
  document.getElementById('halaMuteBtn').classList.toggle('active', halaState.isMuted);
  document.getElementById('halaSpeakerBtn').textContent = halaState.isSpeakerLoud ? 'مكبر الصوت' : 'صوت خافت';
  document.getElementById('halaCallOverlay').classList.remove('hidden');
}

function hideCallOverlay() {
  document.getElementById('halaCallOverlay')?.classList.add('hidden');
}

const MAX_CALL_DURATION_SEC = 300; // 5 دقائق كحد أقصى للمكالمة
function startCallTimer() {
  if (callTimerId) clearInterval(callTimerId);
  callStartedAtMs = Date.now();
  const el = document.getElementById('halaCallTimer');
  if (el) el.textContent = '00:00 / 05:00';
  callTimerId = setInterval(() => {
    const elapsedSec = (Date.now() - callStartedAtMs) / 1000;
    if (el) el.textContent = `${formatMMSS(Math.min(elapsedSec, MAX_CALL_DURATION_SEC))} / 05:00`;
    if (elapsedSec >= MAX_CALL_DURATION_SEC) {
      clearInterval(callTimerId);
      callTimerId = null;
      ctx?.showToast?.('انتهت مدة المكالمة المعتمدة (5 دقائق) — تم الإنهاء تلقائياً', 'info');
      endActiveCall();
    }
  }, 1000);
}

// ---------------- Secretary Code Registration ----------------
async function ensureSecretaryCode() {
  const uid = ctx?.state.user?.uid;
  const secDoc = ctx?.state.secDoctor;
  if (!uid || !secDoc || secDoc.secretaryUserId !== uid || !ctx?.db) return '';

  const code = generateDeterministicSecCode(uid);
  halaState.secretaryCode = code;
  try {
    const codeRef = doc(ctx.db, 'hala_secretary_codes', code);
    const snap = await getDoc(codeRef).catch(() => null);
    if (!snap || !snap.exists()) {
      await setDoc(codeRef, {
        code,
        secretaryUid: uid,
        secretaryName: ctx.state.userProfile?.name || ctx.state.user?.displayName || 'سكرتير العيادة',
        doctorId: secDoc.id || '',
        doctorName: ctx.getDoctorDisplayName ? ctx.getDoctorDisplayName(secDoc) : (secDoc.name || ''),
        createdAt: serverTimestamp()
      });
    }
  } catch (_) {}
  renderSecretaryHalaCard();
  return code;
}

// ---------------- Vouchers Loading & Wallet Rendering ----------------
function attachVouchersListener() {
  if (unsubVouchers) { unsubVouchers(); unsubVouchers = null; }
  const uid = ctx?.state.user?.uid;
  if (!uid || !ctx?.db) {
    halaState.userVouchers = [];
    renderWalletHalaSection();
    return;
  }
  const qV = query(collection(ctx.db, 'hala_vouchers'), where('uid', '==', uid));
  unsubVouchers = onSnapshot(qV, snap => {
    halaState.userVouchers = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
    renderWalletHalaSection();
  }, () => {});
}

function getBestActiveVoucher() {
  return (halaState.userVouchers || []).find(v => v.status === 'active' && Number(v.remainingCalls || 0) > 0) || null;
}

export function renderWalletHalaSection() {
  const box = document.getElementById('walletHalaVouchersBox');
  if (!box || !ctx) return;
  const esc = ctx.escapeHtml;
  const list = halaState.userVouchers || [];
  const totalRem = list.reduce((acc, v) => acc + (v.status === 'active' ? Number(v.remainingCalls || 0) : 0), 0);
  const totalUsed = list.reduce((acc, v) => acc + Number(v.usedCalls || 0), 0);

  if (list.length === 0) {
    box.innerHTML = `
      <div class="hala-voucher-card empty">
        <div class="hala-v-title">🎫 قسائم هلا كودي</div>
        <p class="hint-text" style="margin:6px 0 0;">${NO_VOUCHER_MSG}. عند اختيارك من قبل الإدارة ضمن إهداء القسائم ستظهر هنا تلقائياً.</p>
      </div>
    `;
    return;
  }

  box.innerHTML = `
    <div class="hala-voucher-summary">
      <div class="hala-v-title">🎫 قسائم هلا كودي (المحادثات الصوتية)</div>
      <div class="hala-v-big">${totalRem} / ${list.length * 3}</div>
      <div class="hint-text" style="margin:2px 0 0;">المحادثات المتبقية: <strong>${totalRem}</strong> • المستهلكة: <strong>${totalUsed}</strong></div>
    </div>
    <div class="cards-stack" style="margin-top:8px;">
      ${list.map((v, i) => {
        const rem = Number(v.remainingCalls || 0);
        const used = Number(v.usedCalls || 0);
        const active = v.status === 'active' && rem > 0;
        return `
          <div class="hala-voucher-item ${active ? 'is-active' : 'is-used'}">
            <div class="doc-name-row">
              <strong>قسيمة #${i + 1}</strong>
              <span class="hala-badge ${active ? 'ok' : 'done'}">${active ? 'فعالة' : 'مستهلكة بالكامل'}</span>
            </div>
            <div class="hint-text" style="margin:4px 0 0;">
              المتبقي: <strong>${rem} / ${Number(v.totalCalls || 3)}</strong> • المستهلك: <strong>${used}</strong>
              ${v.createdAt ? ` • ${esc(formatDateAr(v.createdAt))}` : ''}
            </div>
            <div class="hala-v-bars">
              ${[0, 1, 2].map(idx => `<span class="${idx < rem ? 'filled' : ''}"></span>`).join('')}
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

// ---------------- Service Worker & External Notifications ----------------
async function registerHalaServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  if (halaState.swReg) return halaState.swReg;
  try {
    const reg = await navigator.serviceWorker.register('./sw.js');
    halaState.swReg = reg;
    return reg;
  } catch (_) {
    return null;
  }
}

async function requestSecretaryNotificationPermission() {
  if (!('Notification' in window)) return 'unsupported';
  try {
    if (Notification.permission === 'default') {
      return await Notification.requestPermission();
    }
    return Notification.permission;
  } catch (_) {
    return 'denied';
  }
}

async function showIncomingOsNotification(callData) {
  if (!callData?.id || !('Notification' in window) || Notification.permission !== 'granted') return;
  const reg = await registerHalaServiceWorker();
  const title = 'مكالمة واردة من مراجع';
  const body = `${callData.patientName || 'مراجع عيادة'} يتصل بك الآن عبر هلا بيك`;
  const opts = {
    body,
    icon: './icon-192.png',
    badge: './icon-192.png',
    tag: `hala-call-${callData.id}`,
    renotify: true,
    requireInteraction: true,
    vibrate: [250, 120, 250, 120, 250],
    data: {
      callId: callData.id,
      url: `./?hala_call_id=${encodeURIComponent(callData.id)}`
    },
    actions: [
      { action: 'accept', title: 'رد' },
      { action: 'reject', title: 'رفض' }
    ]
  };
  try {
    if (reg && typeof reg.showNotification === 'function') {
      await reg.showNotification(title, opts);
    } else if (document.hidden) {
      new Notification(title, { body, icon: './icon-192.png', tag: opts.tag });
    }
  } catch (_) {}
}

async function closeCallOsNotifications(callId) {
  try {
    const reg = halaState.swReg || (await navigator.serviceWorker?.getRegistration?.());
    if (!reg || typeof reg.getNotifications !== 'function') return;
    const list = await reg.getNotifications(callId ? { tag: `hala-call-${callId}` } : {});
    list.forEach(n => { try { n.close(); } catch (_) {} });
  } catch (_) {}
}

function capturePendingNotifFromUrl() {
  try {
    const p = new URLSearchParams(window.location.search);
    const callId = p.get('hala_call_id');
    const action = p.get('hala_action');
    if (callId && (action === 'accept' || action === 'reject' || action === 'open')) {
      halaState.pendingNotifAction = { callId, action };
      p.delete('hala_call_id');
      p.delete('hala_action');
      const qs = p.toString();
      const cleanUrl = window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash;
      window.history.replaceState({}, '', cleanUrl);
    }
  } catch (_) {}
}

function bindServiceWorkerMessages() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('message', ev => {
    const msg = ev.data || {};
    if (msg.type !== 'HALA_CALL_ACTION') return;
    const callId = msg.callId || '';
    const action = msg.action || 'open';
    if (halaState.incomingCall && (!callId || halaState.incomingCall.id === callId)) {
      if (action === 'reject') {
        rejectIncomingCall();
      } else if (action === 'accept') {
        showIncomingModal(halaState.incomingCall);
      }
    } else if (callId) {
      halaState.pendingNotifAction = { callId, action };
    }
  });
}

// ---------------- Secretary Panel Card (اتصال مراجع — بدون رمز يدوي) ----------------
const SEC_NOTIF_PREF_KEY = 'halabik_sec_call_notif_enabled';

function isSecretaryCallNotifEnabled() {
  try {
    const val = localStorage.getItem(SEC_NOTIF_PREF_KEY);
    if (val === null) return true;
    return val === '1';
  } catch (_) {
    return true;
  }
}

function setSecretaryCallNotifEnabled(enabled) {
  try {
    localStorage.setItem(SEC_NOTIF_PREF_KEY, enabled ? '1' : '0');
  } catch (_) {}
}

export function renderSecretaryHalaCard() {
  const box = document.getElementById('secHalaCodeBox');
  if (!box || !ctx) return;
  const uid = ctx.state.user?.uid;
  const isSec = Boolean(uid && ctx.state.secDoctor && ctx.state.secDoctor.secretaryUserId === uid);
  if (!isSec) {
    box.innerHTML = '';
    return;
  }
  const enabled = isSecretaryCallNotifEnabled();
  const phoneSvg = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" style="flex-shrink:0;" aria-hidden="true"><path d="M6.6 10.8c1.5 2.9 3.7 5.1 6.6 6.6l2.2-2.2c.3-.3.7-.4 1.1-.3 1.2.4 2.5.6 3.8.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1-9.4 0-17-7.6-17-17 0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.3.2 2.6.6 3.8.1.4 0 .8-.3 1.1l-2.5 1.9z" fill="#ffffff"/><path d="M14.5 6.5a4.5 4.5 0 0 1 3 3" stroke="#0070f3" stroke-width="2" stroke-linecap="round"/><path d="M14.5 3.5a7.5 7.5 0 0 1 6 6" stroke="#0070f3" stroke-width="2" stroke-linecap="round"/></svg>`;

  box.innerHTML = `
    <button id="toggleHalaNotifBtn" type="button" class="pill-toggle-row ${enabled ? 'is-on' : ''}" aria-pressed="${enabled ? 'true' : 'false'}" style="margin:8px 0;">
      <span class="pill-toggle-label">${phoneSvg}<span>تفعيل إشعار المكالمات</span></span>
      <span class="pill-toggle-divider" aria-hidden="true"></span>
      <span class="pill-toggle-switch" aria-hidden="true"><span class="pill-toggle-knob"></span></span>
    </button>
  `;
  document.getElementById('toggleHalaNotifBtn')?.addEventListener('click', async () => {
    const next = !isSecretaryCallNotifEnabled();
    setSecretaryCallNotifEnabled(next);
    if (next) {
      await requestSecretaryNotificationPermission();
      await registerHalaServiceWorker();
    } else {
      hideIncomingModal();
      if (halaState.incomingCall?.id) closeCallOsNotifications(halaState.incomingCall.id);
    }
    renderSecretaryHalaCard();
  });
}

// ---------------- Secretary Incoming Call Listener ----------------
function attachSecretaryIncomingListener() {
  if (unsubIncomingCalls) { unsubIncomingCalls(); unsubIncomingCalls = null; }
  const uid = ctx?.state.user?.uid;
  const isSec = Boolean(uid && ctx?.state.secDoctor && ctx.state.secDoctor.secretaryUserId === uid);
  if (!isSec || !ctx?.db) return;

  const qCalls = query(
    collection(ctx.db, 'hala_calls'),
    where('secretaryUid', '==', uid),
    where('status', '==', 'ringing')
  );
  unsubIncomingCalls = onSnapshot(qCalls, snap => {
    if (halaState.activeCall) return;
    if (snap.empty) {
      if (halaState.incomingCall?.id) closeCallOsNotifications(halaState.incomingCall.id);
      halaState.incomingCall = null;
      hideIncomingModal();
      return;
    }
    const newest = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0))[0];
    const isNewCall = !halaState.incomingCall || halaState.incomingCall.id !== newest.id;
    halaState.incomingCall = newest;
    if (!isSecretaryCallNotifEnabled()) {
      hideIncomingModal();
      closeCallOsNotifications(newest.id);
      return;
    }
    showIncomingModal(newest);
    if (isNewCall) {
      showIncomingOsNotification(newest);
    }
    if (halaState.pendingNotifAction && halaState.pendingNotifAction.callId === newest.id) {
      const act = halaState.pendingNotifAction.action;
      halaState.pendingNotifAction = null;
      if (act === 'reject') {
        rejectIncomingCall();
      } else {
        showIncomingModal(newest);
      }
    }
  }, () => {});
}

// ---------------- WebRTC Call Flow: Patient Initiates (Automatic by Doctor) ----------------
export async function startPatientCallByDoctor(doctorObj) {
  unlockRemoteAudioGesture();
  if (!ctx?.state.user?.uid) {
    ctx?.showToast('يرجى تسجيل الدخول أولاً', 'error');
    return;
  }
  if (!doctorObj || !doctorObj.secretaryUserId) {
    ctx.showToast('لا يوجد سكرتير مرتبط بهذه العيادة حالياً', 'warn');
    return;
  }
  const isFreeVip = Boolean(doctorObj.status === 'approved' && (doctorObj.planType === 'featured' || doctorObj.isFeatured === true));
  let voucher = null;
  if (!isFreeVip) {
    voucher = getBestActiveVoucher();
    if (!voucher) {
      ctx.showToast(NO_VOUCHER_MSG, 'error');
      alert(NO_VOUCHER_MSG);
      return;
    }
  }
  const secData = {
    secretaryUid: doctorObj.secretaryUserId,
    secretaryName: doctorObj.secretaryName || 'سكرتير العيادة',
    doctorId: doctorObj.id || '',
    doctorName: ctx.getDoctorDisplayName ? ctx.getDoctorDisplayName(doctorObj) : (doctorObj.name || '')
  };
  await startPatientCallWithSecretaryData(secData, voucher, isFreeVip);
}

async function startPatientCallWithSecretaryData(secData, voucher, isFreeVip = false) {
  try {
    localStream = await navigator.mediaDevices.getUserMedia(AUDIO_CONSTRAINTS);
  } catch (_) {
    ctx.showToast('يرجى السماح بالوصول إلى المايكروفون لإجراء المحادثة الصوتية', 'error');
    return;
  }

  pendingIceCandidates = [];
  remoteDescReady = false;
  pc = new RTCPeerConnection(STUN_CONFIG);
  localStream.getTracks().forEach(track => pc.addTrack(track, localStream));
  attachRemoteTrackHandler(pc);
  bindConnectionStateMonitor(pc);

  const offer = await pc.createOffer({ offerToReceiveAudio: true });
  await pc.setLocalDescription(offer);

  const patientName = ctx.state.userProfile?.name || ctx.state.user?.displayName || 'مراجع عيادة';
  const callRef = await addDoc(collection(ctx.db, 'hala_calls'), {
    patientUid: ctx.state.user.uid,
    patientName,
    secretaryUid: secData.secretaryUid,
    secretaryName: secData.secretaryName || 'سكرتير العيادة',
    doctorId: secData.doctorId || '',
    doctorName: secData.doctorName || '',
    voucherId: isFreeVip ? 'vip_free' : voucher.id,
    isFreeVipCall: Boolean(isFreeVip),
    charged: false,
    status: 'ringing',
    offer: { type: offer.type, sdp: offer.sdp },
    answer: null,
    createdAt: serverTimestamp()
  });

  halaState.activeCall = { id: callRef.id, peerName: secData.secretaryName || 'سكرتير العيادة', voucherId: isFreeVip ? 'vip_free' : voucher.id };
  halaState.activeCallRole = 'patient';
  showCallOverlay(secData.secretaryName || 'سكرتير العيادة', 'جاري الاتصال بالسكرتير...', isFreeVip ? 'مكالمة مجانية مع طبيب مميز' : 'بانتظار الرد (لا يتم الخصم قبل القبول)');

  pc.onicecandidate = ev => {
    if (ev.candidate) {
      addDoc(collection(ctx.db, 'hala_calls', callRef.id, 'callerCandidates'), ev.candidate.toJSON()).catch(() => {});
    }
  };

  unsubActiveCall = onSnapshot(callRef, async snap => {
    if (!snap.exists()) return;
    const data = snap.data();
    if (data.status === 'rejected') {
      ctx.showToast('تم رفض المكالمة — لم يتم خصم أي استخدام من قسيمتك', 'warn');
      cleanupCallMedia();
      return;
    }
    if (data.status === 'ended' || data.status === 'cancelled' || data.status === 'failed') {
      ctx.showToast(data.status === 'failed' ? 'تعذر بدء المحادثة — لم يتم خصم أي استخدام' : 'انتهت المحادثة الصوتية');
      cleanupCallMedia();
      return;
    }
    if (data.answer && pc && !pc.remoteDescription) {
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(data.answer));
        await flushPendingIceCandidates();
        setCallStatusUI('جاري ربط الصوت...', 'تم قبول المكالمة — جاري تجهيز المسار الصوتي');
      } catch (err) {
        console.warn('HalaCode setRemoteDescription answer failed:', err);
      }
    }
  });

  unsubCalleeIce = onSnapshot(collection(ctx.db, 'hala_calls', callRef.id, 'calleeCandidates'), snap => {
    snap.docChanges().forEach(ch => {
      if (ch.type === 'added') queueOrAddIceCandidate(ch.doc.data());
    });
  }, err => console.warn('HalaCode calleeCandidates error:', err?.message || err));
}

// ---------------- WebRTC Call Flow: Patient Initiates (Legacy by Code) ----------------
export async function startPatientCallByCode(rawCode) {
  unlockRemoteAudioGesture();
  if (!ctx?.state.user?.uid) {
    ctx?.showToast('يرجى تسجيل الدخول أولاً', 'error');
    return;
  }
  const code = normCode(rawCode);
  if (!code) {
    ctx.showToast('يرجى إدخال رمز السكرتير أولاً', 'error');
    return;
  }
  const voucher = getBestActiveVoucher();
  if (!voucher) {
    ctx.showToast(NO_VOUCHER_MSG, 'error');
    alert(NO_VOUCHER_MSG);
    return;
  }
  let secData = null;
  try {
    const snap = await getDoc(doc(ctx.db, 'hala_secretary_codes', code));
    if (!snap.exists()) {
      ctx.showToast('رمز السكرتير غير صحيح، يرجى التأكد من الرمز', 'error');
      return;
    }
    secData = snap.data();
  } catch (_) {
    ctx.showToast('تعذر التحقق من رمز السكرتير', 'error');
    return;
  }
  if (!secData.secretaryUid) {
    ctx.showToast('السكرتير غير متاح حالياً', 'error');
    return;
  }

  try {
    localStream = await navigator.mediaDevices.getUserMedia(AUDIO_CONSTRAINTS);
  } catch (_) {
    ctx.showToast('يرجى السماح بالوصول إلى المايكروفون لإجراء المحادثة الصوتية', 'error');
    return;
  }

  pendingIceCandidates = [];
  remoteDescReady = false;
  pc = new RTCPeerConnection(STUN_CONFIG);
  localStream.getTracks().forEach(track => pc.addTrack(track, localStream));
  attachRemoteTrackHandler(pc);
  bindConnectionStateMonitor(pc);

  const offer = await pc.createOffer({ offerToReceiveAudio: true });
  await pc.setLocalDescription(offer);

  const patientName = ctx.state.userProfile?.name || ctx.state.user?.displayName || 'مراجع عيادة';
  const callRef = await addDoc(collection(ctx.db, 'hala_calls'), {
    patientUid: ctx.state.user.uid,
    patientName,
    secretaryUid: secData.secretaryUid,
    secretaryName: secData.secretaryName || 'سكرتير العيادة',
    doctorId: secData.doctorId || '',
    doctorName: secData.doctorName || '',
    voucherId: voucher.id,
    charged: false,
    status: 'ringing',
    offer: { type: offer.type, sdp: offer.sdp },
    answer: null,
    createdAt: serverTimestamp()
  });

  halaState.activeCall = { id: callRef.id, peerName: secData.secretaryName || 'سكرتير العيادة', voucherId: voucher.id };
  halaState.activeCallRole = 'patient';
  showCallOverlay(secData.secretaryName || 'سكرتير العيادة', 'جاري الاتصال بالسكرتير...', 'بانتظار الرد (لا يتم الخصم قبل القبول)');

  pc.onicecandidate = ev => {
    if (ev.candidate) {
      addDoc(collection(ctx.db, 'hala_calls', callRef.id, 'callerCandidates'), ev.candidate.toJSON()).catch(() => {});
    }
  };

  unsubActiveCall = onSnapshot(callRef, async snap => {
    if (!snap.exists()) return;
    const data = snap.data();
    if (data.status === 'rejected') {
      ctx.showToast('تم رفض المكالمة — لم يتم خصم أي استخدام من قسيمتك', 'warn');
      cleanupCallMedia();
      return;
    }
    if (data.status === 'ended' || data.status === 'cancelled' || data.status === 'failed') {
      ctx.showToast(data.status === 'failed' ? 'تعذر بدء المحادثة — لم يتم خصم أي استخدام' : 'انتهت المحادثة الصوتية');
      cleanupCallMedia();
      return;
    }
    if (data.answer && pc && !pc.remoteDescription) {
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(data.answer));
        await flushPendingIceCandidates();
        setCallStatusUI('جاري ربط الصوت...', 'تم قبول المكالمة — جاري تجهيز المسار الصوتي');
      } catch (err) {
        console.warn('HalaCode setRemoteDescription answer failed:', err);
      }
    }
  });

  unsubCalleeIce = onSnapshot(collection(ctx.db, 'hala_calls', callRef.id, 'calleeCandidates'), snap => {
    snap.docChanges().forEach(ch => {
      if (ch.type === 'added') queueOrAddIceCandidate(ch.doc.data());
    });
  }, err => console.warn('HalaCode calleeCandidates error:', err?.message || err));
}

// ---------------- WebRTC Call Flow: Secretary Accepts (Atomic Charge!) ----------------
async function acceptIncomingCall() {
  unlockRemoteAudioGesture();
  const incoming = halaState.incomingCall;
  if (!incoming || !ctx?.db) return;
  hideIncomingModal();
  closeCallOsNotifications(incoming.id);

  try {
    localStream = await navigator.mediaDevices.getUserMedia(AUDIO_CONSTRAINTS);
  } catch (_) {
    ctx.showToast('يرجى السماح بالوصول إلى المايكروفون لقبول المكالمة', 'error');
    await updateDoc(doc(ctx.db, 'hala_calls', incoming.id), { status: 'failed' }).catch(() => {});
    return;
  }

  const callRef = doc(ctx.db, 'hala_calls', incoming.id);
  const isVipFree = Boolean(incoming.isFreeVipCall === true || incoming.voucherId === 'vip_free');
  const voucherRef = isVipFree ? null : doc(ctx.db, 'hala_vouchers', incoming.voucherId);
  try {
    await runTransaction(ctx.db, async tx => {
      const cSnap = await tx.get(callRef);
      if (!cSnap.exists()) throw new Error('المكالمة غير موجودة');
      const cData = cSnap.data();
      if (cData.status !== 'ringing' && cData.status !== 'accepted') {
        throw new Error('انتهى طلب المكالمة');
      }
      if (!cData.charged) {
        if (cData.isFreeVipCall === true || cData.voucherId === 'vip_free') {
          tx.update(callRef, {
            charged: true,
            status: 'accepted',
            acceptedAt: serverTimestamp()
          });
          return;
        }
        const vSnap = await tx.get(voucherRef);
        if (!vSnap.exists()) throw new Error(NO_VOUCHER_MSG);
        const vData = vSnap.data();
        const rem = Number(vData.remainingCalls || 0);
        if (vData.status !== 'active' || rem <= 0) {
          tx.update(callRef, { status: 'failed', endedAt: serverTimestamp() });
          throw new Error(NO_VOUCHER_MSG);
        }
        const nextRem = rem - 1;
        const nextUsed = Number(vData.usedCalls || 0) + 1;
        tx.update(voucherRef, {
          remainingCalls: nextRem,
          usedCalls: nextUsed,
          status: nextRem <= 0 ? 'consumed' : 'active',
          lastUsedAt: serverTimestamp()
        });
        tx.update(callRef, {
          charged: true,
          status: 'accepted',
          acceptedAt: serverTimestamp()
        });
      }
    });
  } catch (err) {
    if (localStream) { localStream.getTracks().forEach(t => t.stop()); localStream = null; }
    ctx.showToast(err.message || 'تعذر قبول المكالمة', 'error');
    return;
  }

  pendingIceCandidates = [];
  remoteDescReady = false;
  pc = new RTCPeerConnection(STUN_CONFIG);
  localStream.getTracks().forEach(track => pc.addTrack(track, localStream));
  attachRemoteTrackHandler(pc);
  bindConnectionStateMonitor(pc);

  pc.onicecandidate = ev => {
    if (ev.candidate) {
      addDoc(collection(ctx.db, 'hala_calls', incoming.id, 'calleeCandidates'), ev.candidate.toJSON()).catch(() => {});
    }
  };

  halaState.activeCall = { id: incoming.id, peerName: incoming.patientName || 'مراجع عيادة' };
  halaState.activeCallRole = 'secretary';
  showCallOverlay(incoming.patientName || 'مراجع عيادة', 'جاري ربط الصوت...', 'تم قبول المكالمة');

  // Subscribe to caller ICE candidates immediately so none are missed (queued until remoteDescReady)
  unsubCallerIce = onSnapshot(collection(ctx.db, 'hala_calls', incoming.id, 'callerCandidates'), snap => {
    snap.docChanges().forEach(ch => {
      if (ch.type === 'added') queueOrAddIceCandidate(ch.doc.data());
    });
  }, err => console.warn('HalaCode callerCandidates error:', err?.message || err));

  try {
    await pc.setRemoteDescription(new RTCSessionDescription(incoming.offer));
    await flushPendingIceCandidates();
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await updateDoc(callRef, {
      answer: { type: answer.type, sdp: answer.sdp }
    });
  } catch (_) {
    ctx.showToast('حدث خلل تقني أثناء ربط الصوت', 'error');
    cleanupCallMedia();
    return;
  }

  unsubActiveCall = onSnapshot(callRef, snap => {
    if (!snap.exists()) return;
    const data = snap.data();
    if (data.status === 'ended' || data.status === 'cancelled') {
      ctx.showToast('انتهت المحادثة الصوتية');
      cleanupCallMedia();
    }
  });
}

async function rejectIncomingCall() {
  const incoming = halaState.incomingCall;
  if (!incoming || !ctx?.db) return;
  hideIncomingModal();
  closeCallOsNotifications(incoming.id);
  await updateDoc(doc(ctx.db, 'hala_calls', incoming.id), {
    status: 'rejected',
    endedAt: serverTimestamp()
  }).catch(() => {});
  halaState.incomingCall = null;
}

async function endActiveCall() {
  const call = halaState.activeCall;
  if (call?.id && ctx?.db) {
    await updateDoc(doc(ctx.db, 'hala_calls', call.id), {
      status: 'ended',
      endedAt: serverTimestamp()
    }).catch(() => {});
  }
  cleanupCallMedia();
}

function toggleMute() {
  if (!localStream) return;
  halaState.isMuted = !halaState.isMuted;
  localStream.getAudioTracks().forEach(t => { t.enabled = !halaState.isMuted; });
  const btn = document.getElementById('halaMuteBtn');
  if (btn) {
    btn.textContent = halaState.isMuted ? 'تشغيل المايك' : 'كتم المايك';
    btn.classList.toggle('active', halaState.isMuted);
  }
}

function toggleSpeaker() {
  halaState.isSpeakerLoud = !halaState.isSpeakerLoud;
  const audio = getRemoteAudio();
  audio.muted = false;
  audio.volume = halaState.isSpeakerLoud ? 1 : 0.45;
  if (audio.srcObject) audio.play().catch(() => {});
  const btn = document.getElementById('halaSpeakerBtn');
  if (btn) btn.textContent = halaState.isSpeakerLoud ? 'مكبر الصوت' : 'صوت خافت';
}

// ---------------- Admin Gifting & Audit Log ----------------
export async function renderAdminHalaCodePanel(container) {
  if (!container || !ctx?.isAdminUser?.()) return;
  const esc = ctx.escapeHtml;
  container.innerHTML = `<div class="card-box" style="text-align:center;"><p class="hint-text">جاري تحميل بيانات هلا كودي...</p></div>`;

  try {
    const [uSnap, bSnap] = await Promise.all([
      getDocs(collection(ctx.db, 'users')).catch(() => null),
      getDocs(collection(ctx.db, 'hala_gift_batches')).catch(() => null)
    ]);
    const users = uSnap ? uSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter(u => u.uid || u.id) : [];
    halaState.adminEligibleCount = users.length;
    halaState.adminBatches = bSnap
      ? bSnap.docs.map(d => ({ id: d.id, ...d.data() }))
          .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0))
      : [];
  } catch (_) {}

  container.innerHTML = `
    <div class="card-box">
      <div class="page-head" style="margin-bottom:6px;">
        <h3 class="section-title" style="margin:0;">🎁 إهداء قسائم «هلا كودي»</h3>
        <span class="hala-badge ok">المستخدمون المؤهلون: ${halaState.adminEligibleCount}</span>
      </div>
      <p class="hint-text" style="margin:0 0 10px; line-height:1.7;">
        اختر عدد المستفيدين (مثل 25 أو 100 أو 500 بدون حد أقصى ثابت). يختار النظام المستخدمين عشوائياً بدون تكرار، ويمنح كل واحد قسيمة بـ <strong>3 محادثات صوتية</strong>.
      </p>
      <div class="form-stack">
        <label class="hint-text" style="margin:0; font-weight:700;">عدد المستفيدين المطلوب إهداؤهم *</label>
        <input id="halaGiftCountInput" type="number" min="1" value="10" placeholder="أدخل العدد (مثال: 100)" />
        <button id="halaGiftSubmitBtn" type="button" class="btn-primary full-w">🎁 إهداء هلا كودي</button>
      </div>
    </div>

    <div class="card-box">
      <div class="page-head" style="margin-bottom:8px; gap:8px; flex-wrap:wrap;">
        <h3 class="section-title" style="margin:0;">سجل عمليات الإهداء (${halaState.adminBatches.length})</h3>
        <button id="halaClearHistoryBtn" type="button" class="btn-danger" style="padding:6px 12px; font-size:11.5px; border-radius:10px;">محو السجل وحذف القسائم</button>
      </div>
      ${halaState.adminBatches.length === 0 ? `<p class="hint-text">لا توجد عمليات إهداء بعد.</p>` : halaState.adminBatches.map(b => `
        <div class="doc-card" style="padding:10px; margin-bottom:8px;">
          <div class="doc-name-row">
            <strong>تم إهداء ${b.giftedCount || 0} مستخدم</strong>
            <span class="hint-text" style="margin:0;">${esc(formatDateAr(b.createdAt))}</span>
          </div>
          <div class="hint-text" style="margin:4px 0;">
            العدد المطلوب: <strong>${b.requestedCount || 0}</strong> • الفعلي: <strong>${b.giftedCount || 0}</strong> • بدون تكرار ✓
          </div>
          <div class="hint-text" style="font-size:11px; color:#475569;">
            المستفيدون: ${(b.recipients || []).slice(0, 12).map(r => esc(r.name || r.uid)).join('، ')}${(b.recipients || []).length > 12 ? ` ... (+${b.recipients.length - 12})` : ''}
          </div>
        </div>
      `).join('')}
    </div>
  `;

  document.getElementById('halaGiftSubmitBtn')?.addEventListener('click', async () => {
    const requested = Number(document.getElementById('halaGiftCountInput')?.value || 0);
    if (!Number.isInteger(requested) || requested < 1) {
      ctx.showToast('يرجى إدخال عدد صحيح أكبر من صفر', 'error');
      return;
    }
    const btn = document.getElementById('halaGiftSubmitBtn');
    btn.disabled = true;
    try {
      const uSnap = await getDocs(collection(ctx.db, 'users'));
      const uniqueMap = new Map();
      uSnap.docs.forEach(d => {
        const data = d.data();
        const uid = data.uid || d.id;
        if (!uniqueMap.has(uid)) {
          uniqueMap.set(uid, { uid, name: data.name || data.email || 'مستخدم' });
        }
      });
      const pool = fisherYatesShuffle(Array.from(uniqueMap.values()));
      const selected = pool.slice(0, Math.min(requested, pool.length));
      if (selected.length === 0) throw new Error('لا يوجد مستخدمون مؤهلون للإهداء');

      const batchRef = await addDoc(collection(ctx.db, 'hala_gift_batches'), {
        requestedCount: requested,
        giftedCount: selected.length,
        recipients: [],
        createdBy: ctx.auth.currentUser?.email || '',
        createdAt: serverTimestamp()
      });

      const recipients = [];
      for (const u of selected) {
        const vRef = await addDoc(collection(ctx.db, 'hala_vouchers'), {
          uid: u.uid,
          userName: u.name,
          giftBatchId: batchRef.id,
          totalCalls: 3,
          usedCalls: 0,
          remainingCalls: 3,
          status: 'active',
          createdAt: serverTimestamp()
        });
        recipients.push({ uid: u.uid, name: u.name, voucherId: vRef.id });
      }
      await updateDoc(batchRef, { recipients });

      ctx.showToast(`تم اختيار ${selected.length} مستخدم عشوائياً وإرسال قسائم هلا كودي لهم`);
      renderAdminHalaCodePanel(container);
    } catch (err) {
      ctx.showToast(err.message || 'تعذر تنفيذ عملية الإهداء', 'error');
      btn.disabled = false;
    }
  });

  document.getElementById('halaClearHistoryBtn')?.addEventListener('click', async () => {
    const ok = window.confirm('هل أنت متأكد من محو سجل عمليات الإهداء وحذف جميع قسائم هلا كودي المرسلة للمستخدمين؟ لا يمكن التراجع عن هذا الإجراء.');
    if (!ok) return;
    const clearBtn = document.getElementById('halaClearHistoryBtn');
    if (clearBtn) clearBtn.disabled = true;
    try {
      const [vSnap, bSnap] = await Promise.all([
        getDocs(collection(ctx.db, 'hala_vouchers')),
        getDocs(collection(ctx.db, 'hala_gift_batches'))
      ]);
      const deletes = [];
      vSnap.docs.forEach(d => deletes.push(deleteDoc(doc(ctx.db, 'hala_vouchers', d.id))));
      bSnap.docs.forEach(d => deletes.push(deleteDoc(doc(ctx.db, 'hala_gift_batches', d.id))));
      await Promise.all(deletes);
      ctx.showToast(`تم محو السجل وحذف ${vSnap.size} قسيمة و${bSnap.size} عملية إهداء`);
      renderAdminHalaCodePanel(container);
    } catch (err) {
      ctx.showToast('تعذر محو السجل: ' + (err.message || err.code || ''), 'error');
      if (clearBtn) clearBtn.disabled = false;
    }
  });
}

// ---------------- Init Hook ----------------
export function initHalaCodeModule(deps) {
  ctx = deps;
  capturePendingNotifFromUrl();
  bindServiceWorkerMessages();
  registerHalaServiceWorker();
  ensureOverlayElements();
  refreshHalaCodeListeners();
}

export function refreshHalaCodeListeners() {
  if (!ctx?.state?.user) return;
  const key = `${ctx.state.user.uid}|${ctx.state.secDoctor?.secretaryUserId || ''}`;
  if (halaState.listenersKey === key) return;
  halaState.listenersKey = key;
  attachVouchersListener();
  ensureSecretaryCode();
  attachSecretaryIncomingListener();
}
