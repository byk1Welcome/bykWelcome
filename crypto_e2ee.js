/**
 * HELA BEEK (هلا بيك) — End-to-End Encryption (E2EE) & Zero-Knowledge Security Module
 * Uses native Web Crypto API (ECDH P-256, HKDF-SHA256, AES-256-GCM, PBKDF2-SHA256 600k, CSPRNG)
 * Private keys are stored non-extractable (extractable: false) inside IndexedDB (never localStorage).
 */

const VAULT_DB_NAME = 'halabik_e2ee_vault_v1';
const VAULT_STORE_NAME = 'identity_keys';
const HKDF_INFO = new TextEncoder().encode('halabik-e2ee-v1');
const PBKDF2_ITERATIONS = 600000;

export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\//g, '&#x2F;');
}

function bytesToBase64(bytes) {
  let binary = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function openVaultDb() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error('IndexedDB غير مدعوم في هذا المتصفح'));
      return;
    }
    const req = indexedDB.open(VAULT_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(VAULT_STORE_NAME)) {
        db.createObjectStore(VAULT_STORE_NAME, { keyPath: 'uid' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('تعذر فتح مخزن المفاتيح'));
  });
}

async function getVaultRecord(uid) {
  const db = await openVaultDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(VAULT_STORE_NAME, 'readonly');
    const store = tx.objectStore(VAULT_STORE_NAME);
    const req = store.get(uid);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function putVaultRecord(record) {
  const db = await openVaultDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(VAULT_STORE_NAME, 'readwrite');
    const store = tx.objectStore(VAULT_STORE_NAME);
    const req = store.put(record);
    req.onsuccess = () => resolve(true);
    req.onerror = () => reject(req.error);
  });
}

async function generateNonExtractableIdentity(version = 1) {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveKey', 'deriveBits']
  );
  const publicKeyJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  return {
    version,
    publicKey: keyPair.publicKey,
    privateKey: keyPair.privateKey,
    publicKeyJwk,
    createdAt: Date.now()
  };
}

/**
 * Ensures the user has a non-extractable ECDH P-256 keypair in IndexedDB.
 * Returns { publicKeyJwk, keyVersion, isNew }.
 */
export async function ensureIdentityKeys(uid, serverKeyVersion = 1) {
  if (!uid || !window.crypto?.subtle) return null;
  let rec = await getVaultRecord(uid);
  if (!rec || !rec.privateKey || !rec.publicKeyJwk) {
    const id = await generateNonExtractableIdentity(serverKeyVersion || 1);
    rec = { uid, ...id };
    await putVaultRecord(rec);
    return { publicKeyJwk: rec.publicKeyJwk, keyVersion: rec.version, isNew: true };
  }
  return { publicKeyJwk: rec.publicKeyJwk, keyVersion: rec.version || 1, isNew: false };
}

/**
 * Rotates the user's ECDH keypair in IndexedDB with a new version.
 */
function archiveKeyIntoHistory(existing) {
  const hist = Array.isArray(existing?.previousKeys) ? [...existing.previousKeys] : [];
  if (existing?.privateKey && existing?.publicKeyJwk) {
    const dup = hist.some(k => k.version === existing.version && k.publicKeyJwk?.x === existing.publicKeyJwk?.x);
    if (!dup) {
      hist.unshift({
        version: existing.version || 1,
        publicKey: existing.publicKey,
        privateKey: existing.privateKey,
        publicKeyJwk: existing.publicKeyJwk,
        archivedAt: Date.now()
      });
    }
  }
  return hist.slice(0, 10);
}

export async function computePublicKeyFingerprint(publicKeyJwk) {
  if (!publicKeyJwk || !window.crypto?.subtle) return '';
  const canonical = JSON.stringify({ crv: publicKeyJwk.crv, kty: publicKeyJwk.kty, x: publicKeyJwk.x, y: publicKeyJwk.y });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  return hex.slice(0, 16).match(/.{1,4}/g).join('-');
}

export async function rotateIdentityKeys(uid, nextVersion) {
  if (!uid || !window.crypto?.subtle) throw new Error('التشفير غير مدعوم');
  const existing = await getVaultRecord(uid);
  const version = nextVersion || ((existing?.version || 1) + 1);
  const id = await generateNonExtractableIdentity(version);
  const previousKeys = archiveKeyIntoHistory(existing);
  const rec = { uid, ...id, previousKeys };
  await putVaultRecord(rec);
  return { publicKeyJwk: rec.publicKeyJwk, keyVersion: rec.version };
}

async function deriveSharedKek(myPrivateKey, theirPublicKeyJwk, saltBytes) {
  const theirPubKey = await crypto.subtle.importKey(
    'jwk',
    theirPublicKeyJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: theirPubKey },
    myPrivateKey,
    256
  );
  const hkdfKey = await crypto.subtle.importKey(
    'raw',
    sharedBits,
    { name: 'HKDF' },
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: saltBytes,
      info: HKDF_INFO
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Encrypts a JSON-serializable object using AES-256-GCM and wraps the DEK
 * for each recipient (including the sender) via ECDH + HKDF-SHA256.
 * Admin has NO key in wrappedKeys (Zero-Knowledge).
 */
export async function encryptMedicalPayload(senderUid, payloadObj, recipientsPubJwkMap) {
  if (!senderUid || !window.crypto?.subtle) throw new Error('تعذر تهيئة التشفير');
  const senderRec = await getVaultRecord(senderUid);
  if (!senderRec?.privateKey || !senderRec?.publicKeyJwk) {
    throw new Error('مفاتيح التشفير غير موجودة على هذا الجهاز');
  }

  const dek = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
  const rawDek = await crypto.subtle.exportKey('raw', dek);

  const dataIv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(payloadObj));
  const ctBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: dataIv },
    dek,
    encoded
  );

  const wrappedKeys = {};
  const allRecipients = { ...recipientsPubJwkMap, [senderUid]: senderRec.publicKeyJwk };

  for (const [recUid, recPubJwk] of Object.entries(allRecipients)) {
    if (!recUid || !recPubJwk || !recPubJwk.x || !recPubJwk.y) continue;
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const wrapIv = crypto.getRandomValues(new Uint8Array(12));
    const kek = await deriveSharedKek(senderRec.privateKey, recPubJwk, salt);
    const wkBuf = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: wrapIv },
      kek,
      rawDek
    );
    wrappedKeys[recUid] = {
      salt: bytesToBase64(salt),
      iv: bytesToBase64(wrapIv),
      wk: bytesToBase64(new Uint8Array(wkBuf))
    };
  }

  return {
    v: 1,
    alg: 'AES-256-GCM',
    kex: 'ECDH-P256-HKDF-SHA256',
    keyVersion: senderRec.version || 1,
    senderUid,
    senderPubJwk: senderRec.publicKeyJwk,
    iv: bytesToBase64(dataIv),
    ct: bytesToBase64(new Uint8Array(ctBuf)),
    wrappedKeys
  };
}

/**
 * Decrypts an E2EE envelope for myUid using the non-extractable private key in IndexedDB.
 * Returns parsed object, or { _locked: true, reason } if decryption fails / key missing.
 */
export async function decryptMedicalPayload(envelope, myUid) {
  if (!envelope || envelope.v !== 1 || !envelope.ct || !envelope.iv) {
    return null;
  }
  if (!myUid || !window.crypto?.subtle) {
    return { _locked: true, reason: 'no_crypto' };
  }
  const wrapEntry = envelope.wrappedKeys?.[myUid];
  if (!wrapEntry || !envelope.senderPubJwk) {
    return { _locked: true, reason: 'unauthorized' };
  }
  const myRec = await getVaultRecord(myUid);
  if (!myRec?.privateKey) {
    return { _locked: true, reason: 'missing_local_key' };
  }

  const candidates = [myRec.privateKey, ...(Array.isArray(myRec.previousKeys) ? myRec.previousKeys.map(k => k.privateKey).filter(Boolean) : [])];
  const salt = base64ToBytes(wrapEntry.salt);
  const wrapIv = base64ToBytes(wrapEntry.iv);
  const wkBytes = base64ToBytes(wrapEntry.wk);
  const dataIv = base64ToBytes(envelope.iv);
  const ctBytes = base64ToBytes(envelope.ct);

  for (const privKey of candidates) {
    try {
      const kek = await deriveSharedKek(privKey, envelope.senderPubJwk, salt);
      const rawDek = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: wrapIv },
        kek,
        wkBytes
      );
      const dek = await crypto.subtle.importKey(
        'raw',
        rawDek,
        { name: 'AES-GCM', length: 256 },
        false,
        ['decrypt']
      );
      const ptBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: dataIv },
        dek,
        ctBytes
      );
      const jsonStr = new TextDecoder().decode(ptBuf);
      return JSON.parse(jsonStr);
    } catch (_) {
      // Try next archived key version
    }
  }
  return { _locked: true, reason: 'decrypt_failed' };
}

/**
 * Generates a fresh passphrase-protected E2EE backup keypair (with keyVersion + 1),
 * exports a PBKDF2-SHA256 (600,000 iterations) + AES-256-GCM encrypted backup JSON,
 * and stores the new identity as non-extractable in IndexedDB.
 */
export async function createEncryptedKeyBackup(uid, passphrase, nextVersion) {
  if (!uid || !passphrase || passphrase.length < 8) {
    throw new Error('يجب أن تكون عبارة المرور 8 أحرف على الأقل');
  }
  const existing = await getVaultRecord(uid);
  const version = nextVersion || ((existing?.version || 1) + 1);

  const exportablePair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey', 'deriveBits']
  );
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', exportablePair.privateKey));
  const publicKeyJwk = await crypto.subtle.exportKey('jwk', exportablePair.publicKey);

  // Re-import as non-extractable for local IndexedDB storage
  const nonExtractablePriv = await crypto.subtle.importKey(
    'pkcs8',
    pkcs8,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveKey', 'deriveBits']
  );

  // Encrypt backup using PBKDF2-SHA256 (600,000 iterations) + AES-256-GCM
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const passKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  const backupAesKey = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    passKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  );
  const encryptedPriv = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, backupAesKey, pkcs8)
  );

  // Zero out temporary plaintext key bytes in memory
  pkcs8.fill(0);

  const previousKeys = archiveKeyIntoHistory(existing);
  await putVaultRecord({
    uid,
    version,
    publicKey: exportablePair.publicKey,
    privateKey: nonExtractablePriv,
    publicKeyJwk,
    previousKeys,
    createdAt: Date.now()
  });

  const backupPayload = {
    app: 'HELA_BEEK_E2EE_BACKUP',
    v: 1,
    uid,
    keyVersion: version,
    kdf: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    alg: 'AES-256-GCM',
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ct: bytesToBase64(encryptedPriv),
    publicKeyJwk,
    exportedAt: new Date().toISOString()
  };

  return { backupPayload, publicKeyJwk, keyVersion: version };
}

/**
 * Restores a passphrase-protected E2EE backup file into IndexedDB as non-extractable.
 */
export async function restoreEncryptedKeyBackup(uid, backupJsonStr, passphrase) {
  if (!uid || !passphrase) throw new Error('أدخل عبارة المرور');
  const data = JSON.parse(backupJsonStr);
  if (data.app !== 'HELA_BEEK_E2EE_BACKUP' || !data.ct || !data.salt || !data.iv || !data.publicKeyJwk) {
    throw new Error('ملف النسخة الاحتياطية غير صالح');
  }
  if (data.uid && data.uid !== uid) {
    throw new Error('هذه النسخة الاحتياطية تخص حساباً آخر');
  }

  const salt = base64ToBytes(data.salt);
  const iv = base64ToBytes(data.iv);
  const ct = base64ToBytes(data.ct);
  const passKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  const backupAesKey = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: data.iterations || PBKDF2_ITERATIONS, hash: 'SHA-256' },
    passKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  );

  let pkcs8Buf;
  try {
    pkcs8Buf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, backupAesKey, ct);
  } catch (_) {
    throw new Error('عبارة المرور غير صحيحة أو الملف تالف');
  }

  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    pkcs8Buf,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveKey', 'deriveBits']
  );
  new Uint8Array(pkcs8Buf).fill(0);

  const publicKey = await crypto.subtle.importKey(
    'jwk',
    data.publicKeyJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    []
  );

  const existingBeforeRestore = await getVaultRecord(uid);
  const previousKeys = archiveKeyIntoHistory(existingBeforeRestore);
  await putVaultRecord({
    uid,
    version: data.keyVersion || 1,
    publicKey,
    privateKey,
    publicKeyJwk: data.publicKeyJwk,
    previousKeys,
    createdAt: Date.now()
  });

  return { publicKeyJwk: data.publicKeyJwk, keyVersion: data.keyVersion || 1 };
}

export function generateSecureToken(byteLen = 24) {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLen));
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}
