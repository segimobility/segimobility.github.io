/**
 * 재고/자산관리 통합 — 서버 (Google Apps Script 웹 앱, JSON API)
 *
 * 화면은 GitHub Pages에서 열리고, 이 스크립트는 로그인·회원·데이터 저장만 처리합니다.
 * 데이터는 Google Drive 서버 폴더에 모듈별 JSON 파일로 저장됩니다.
 *   data_asset.json  : 재고 자산관리
 *   data_swing.json  : [SWING]개통단말리스트
 *   data_bill.json   : 에이렌탈청구관리
 *   users.json       : 회원 (비밀번호는 해시로만 저장)
 *   audit.json       : 로그인·승인·저장 이력 (최근 3,000건)
 *   백업/            : 모듈별 하루 1회 자동 백업 (모듈마다 최근 30개)
 *
 * 처음 설치: 편집기에서 setup 실행 → 실행 로그의 최초 마스터 임시 비밀번호 확인
 */

const APP_TITLE     = '재고/자산관리 통합';
const FOLDER_NAME   = '[SWING] 개통단말재고_서버';   // 기존 서버 폴더를 그대로 사용 (FOLDER_ID 속성이 있으면 그 폴더)
const MASTER_ID     = '21mount@segimobility.co.kr';
const MODULES       = ['asset', 'swing', 'bill'];
const LEGACY_FILE   = 'inventory_data.json';         // 이전 [SWING] 서버 데이터 (처음 한 번 모듈별로 나눠 옮김)
const BACKUP_KEEP   = 30;
const SESSION_HOURS = 12;
const AUDIT_KEEP    = 3000;
const HASH_ROUNDS   = 300;

/* ============================== 진입점 ============================== */

function doGet() {
  return json_({ ok: true, app: APP_TITLE, msg: '재고/자산관리 통합 API 서버입니다. 화면은 GitHub Pages 주소로 접속하세요.' });
}

function doPost(e) {
  let req;
  try { req = JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
  catch (err) { return json_({ ok: false, error: '요청 형식 오류' }); }
  const fn = String(req.fn || '');
  const h = API[fn];
  if (!h) return json_({ ok: false, error: '알 수 없는 요청: ' + fn });
  try {
    let user = null;
    if (!h.pub) {
      user = auth_(req.token);
      if (!user) return json_({ ok: false, code: 'AUTH', error: '로그인이 필요합니다. 다시 로그인하세요.' });
      if (h.master && user.role !== 'master') return json_({ ok: false, code: 'PERM', error: '승인 마스터만 할 수 있습니다.' });
      if (user.mustChange && !h.allowMustChange) return json_({ ok: false, code: 'PWCHANGE', error: '비밀번호를 먼저 변경하세요.' });
    }
    const out = h.run(req.args || {}, user, req);
    return json_(Object.assign({ ok: true }, out || {}));
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/* ============================== API ============================== */

const API = {
  ping: { pub: true, run: () => ({ app: APP_TITLE, time: now_() }) },

  login: { pub: true, run: (a) => {
    const id = normId_(a.id), pw = String(a.pw || '');
    if (!id || !pw) throw new Error('아이디와 비밀번호를 입력하세요.');
    return withLock_(() => {
      const db = users_(); const u = db.users.find(x => x.id === id);
      if (!u) { audit_('login-fail', id, '없는 아이디'); throw new Error('아이디 또는 비밀번호가 맞지 않습니다.'); }
      if (u.lockUntil && u.lockUntil > Date.now()) throw new Error('비밀번호를 여러 번 틀려 잠겼습니다. ' + Math.ceil((u.lockUntil - Date.now()) / 60000) + '분 뒤에 다시 시도하세요.');
      if (!u.hash || hash_(pw, u.salt) !== u.hash) {
        u.fail = (u.fail || 0) + 1;
        if (u.fail >= 5) { u.lockUntil = Date.now() + 10 * 60000; u.fail = 0; }
        saveUsers_(db); audit_('login-fail', id, '비밀번호 오류');
        throw new Error('아이디 또는 비밀번호가 맞지 않습니다.');
      }
      u.fail = 0; u.lockUntil = 0;
      if (u.status === 'pending') throw new Error('가입 승인 대기 중입니다. 승인 마스터가 승인하면 로그인할 수 있습니다.');
      if (u.status === 'rejected') throw new Error('가입이 반려되었습니다.' + (u.rejectReason ? ' (사유: ' + u.rejectReason + ')' : ''));
      if (u.status === 'disabled') throw new Error('사용이 중지된 계정입니다. 승인 마스터에게 문의하세요.');
      u.lastLogin = now_(); saveUsers_(db);
      const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
      PropertiesService.getScriptProperties().setProperty('S_' + token, JSON.stringify({ id: u.id, exp: Date.now() + SESSION_HOURS * 3600000 }));
      pruneSessions_();
      audit_('login', u.id, '');
      return { token, user: pub_(u) };
    });
  }},

  signup: { pub: true, run: (a) => {
    const id = normId_(a.id), pw = String(a.pw || '');
    if (!/^[a-z0-9._@-]{4,60}$/.test(id)) throw new Error('아이디는 영문 소문자·숫자·._@- 4~60자로 입력하세요.');
    checkPw_(pw);
    const name = clean_(a.name, 30), email = clean_(a.email, 80), phone = clean_(a.phone, 30);
    if (!name) throw new Error('이름을 입력하세요.');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('이메일 형식을 확인하세요.');
    return withLock_(() => {
      const db = users_();
      if (db.users.some(x => x.id === id)) throw new Error('이미 사용 중인 아이디입니다.');
      const salt = Utilities.getUuid();
      db.users.push({ id, name, email, phone, company: clean_(a.company, 40), dept: clean_(a.dept, 40), title: clean_(a.title, 30),
        reason: clean_(a.reason, 200), role: 'admin', status: 'pending', salt, hash: hash_(pw, salt), createdAt: now_() });
      saveUsers_(db); audit_('signup', id, name);
      return { msg: '가입 신청이 접수되었습니다. 승인 마스터가 승인하면 로그인할 수 있습니다.' };
    });
  }},

  me: { allowMustChange: true, run: (a, u) => ({ user: pub_(u) }) },

  logout: { allowMustChange: true, run: (a, u, req) => { PropertiesService.getScriptProperties().deleteProperty('S_' + req.token); audit_('logout', u.id, ''); return {}; } },

  changePassword: { allowMustChange: true, run: (a, u) => {
    checkPw_(String(a.newPw || ''));
    return withLock_(() => {
      const db = users_(); const x = db.users.find(v => v.id === u.id);
      if (hash_(String(a.oldPw || ''), x.salt) !== x.hash) throw new Error('현재 비밀번호가 맞지 않습니다.');
      if (a.oldPw === a.newPw) throw new Error('새 비밀번호가 현재 비밀번호와 같습니다.');
      x.salt = Utilities.getUuid(); x.hash = hash_(String(a.newPw), x.salt); x.mustChange = false; x.pwChangedAt = now_();
      saveUsers_(db); audit_('pw-change', u.id, '');
      return { user: pub_(x) };
    });
  }},

  updateProfile: { run: (a, u) => withLock_(() => {
    const db = users_(); const x = db.users.find(v => v.id === u.id);
    ['name', 'phone', 'company', 'dept', 'title'].forEach(k => { if (a[k] != null) x[k] = clean_(a[k], k === 'name' ? 30 : 40); });
    if (a.email != null) { const em = clean_(a.email, 80); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) throw new Error('이메일 형식을 확인하세요.'); x.email = em; }
    if (!x.name) throw new Error('이름을 입력하세요.');
    saveUsers_(db); return { user: pub_(x) };
  })},

  /* ---- 데이터 ---- */
  getRevs: { run: () => { const p = props_(); const o = {}; MODULES.forEach(m => o[m] = { rev: +(p.getProperty('REV_' + m) || 0), by: p.getProperty('BY_' + m) || '', at: p.getProperty('AT_' + m) || '' }); return { revs: o }; } },

  getData: { run: (a) => {
    const m = mod_(a.mod); migrate_();
    const f = dataFile_(m, false); const p = props_();
    const text = f ? f.getBlob().getDataAsString('UTF-8') : '';
    return { mod: m, rev: +(p.getProperty('REV_' + m) || 0), by: p.getProperty('BY_' + m) || '', at: p.getProperty('AT_' + m) || '', payload: text ? gz_(text) : null };
  }},

  saveData: { run: (a, u) => {
    const m = mod_(a.mod);
    const text = ungz_(String(a.payload || ''));
    let obj; try { obj = JSON.parse(text); } catch (e) { throw new Error('저장 데이터 형식 오류'); }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('저장 데이터 형식 오류');
    return withLock_(() => {
      const p = props_(); const rev = +(p.getProperty('REV_' + m) || 0);
      if (a.baseRev != null && +a.baseRev !== rev) return { conflict: true, rev, by: p.getProperty('BY_' + m) || '', at: p.getProperty('AT_' + m) || '' };
      backup_(m);
      const f = dataFile_(m, true); f.setContent(text);
      const nrev = rev + 1, at = now_();
      p.setProperties({ ['REV_' + m]: String(nrev), ['BY_' + m]: u.name + ' (' + u.id + ')', ['AT_' + m]: at });
      return { rev: nrev, at };
    });
  }},

  /* ---- 승인 마스터 ---- */
  listUsers: { master: true, run: () => ({ users: users_().users.map(pub_) }) },

  approveUser: { master: true, run: (a, me) => editUser_(a.id, me, x => { x.status = 'active'; x.role = x.role === 'master' ? 'master' : 'admin'; x.approvedBy = me.id; x.approvedAt = now_(); x.rejectReason = ''; }, 'approve') },
  rejectUser: { master: true, run: (a, me) => editUser_(a.id, me, x => { x.status = 'rejected'; x.rejectReason = clean_(a.reason, 200); }, 'reject') },
  setStatus: { master: true, run: (a, me) => editUser_(a.id, me, x => {
    if (['active', 'disabled'].indexOf(a.status) < 0) throw new Error('상태 값 오류');
    if (x.id === me.id) throw new Error('자기 계정은 중지할 수 없습니다.');
    x.status = a.status; if (a.status === 'disabled') killSessions_(x.id);
  }, 'status:' + a.status) },
  setRole: { master: true, run: (a, me) => editUser_(a.id, me, x => {
    if (['master', 'admin'].indexOf(a.role) < 0) throw new Error('권한 값 오류');
    if (x.id === me.id && a.role !== 'master') {
      const masters = users_().users.filter(v => v.role === 'master' && v.status === 'active');
      if (masters.length <= 1) throw new Error('승인 마스터가 최소 1명은 있어야 합니다.');
    }
    x.role = a.role;
  }, 'role:' + a.role) },
  resetPassword: { master: true, run: (a, me) => {
    const temp = tempPw_();
    const r = editUser_(a.id, me, x => { x.salt = Utilities.getUuid(); x.hash = hash_(temp, x.salt); x.mustChange = true; x.fail = 0; x.lockUntil = 0; killSessions_(x.id); }, 'pw-reset');
    r.tempPw = temp; return r;
  }},
  deleteUser: { master: true, run: (a, me) => withLock_(() => {
    const db = users_(); const id = normId_(a.id); const x = db.users.find(v => v.id === id);
    if (!x) throw new Error('없는 회원입니다.');
    if (x.status === 'active') throw new Error('사용 중인 계정은 먼저 사용 중지하세요.');
    db.users = db.users.filter(v => v.id !== id); saveUsers_(db); audit_('delete-user', me.id, id);
    return { users: db.users.map(pub_) };
  })},
  listAudit: { master: true, run: () => ({ audit: readJson_('audit.json', []).slice(-500).reverse() }) },
};

/* ============================== 회원 ============================== */

function users_() { return readJson_('users.json', { users: [] }); }
function saveUsers_(db) { writeJson_('users.json', db); }
function pub_(u) {
  return { id: u.id, name: u.name, email: u.email, phone: u.phone || '', company: u.company || '', dept: u.dept || '', title: u.title || '',
    reason: u.reason || '', role: u.role, status: u.status, mustChange: !!u.mustChange, createdAt: u.createdAt || '', approvedAt: u.approvedAt || '',
    approvedBy: u.approvedBy || '', lastLogin: u.lastLogin || '', rejectReason: u.rejectReason || '' };
}
function editUser_(id, me, fn, act) {
  return withLock_(() => {
    const db = users_(); const x = db.users.find(v => v.id === normId_(id));
    if (!x) throw new Error('없는 회원입니다.');
    fn(x); saveUsers_(db); audit_(act, me.id, x.id);
    return { users: db.users.map(pub_) };
  });
}
function auth_(token) {
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const p = props_(); const raw = p.getProperty('S_' + token); if (!raw) return null;
  const s = JSON.parse(raw); if (s.exp < Date.now()) { p.deleteProperty('S_' + token); return null; }
  const u = users_().users.find(x => x.id === s.id);
  if (!u || u.status !== 'active') { p.deleteProperty('S_' + token); return null; }
  return u;
}
function killSessions_(id) { const p = props_(); const all = p.getProperties(); Object.keys(all).forEach(k => { if (k.indexOf('S_') === 0) { try { if (JSON.parse(all[k]).id === id) p.deleteProperty(k); } catch (e) {} } }); }
function pruneSessions_() { const p = props_(); const all = p.getProperties(); const t = Date.now(); Object.keys(all).forEach(k => { if (k.indexOf('S_') === 0) { try { if (JSON.parse(all[k]).exp < t) p.deleteProperty(k); } catch (e) { p.deleteProperty(k); } } }); }
function hash_(pw, salt) {
  let h = salt + ':' + pw;
  for (let i = 0; i < HASH_ROUNDS; i++) h = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h + salt, Utilities.Charset.UTF_8));
  return h;
}
function checkPw_(pw) {
  if (pw.length < 8 || !/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) throw new Error('비밀번호는 영문과 숫자를 섞어 8자 이상으로 입력하세요.');
}
function tempPw_() {
  const L = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ', D = '23456789', pick = c => c.charAt(Math.floor(Math.random() * c.length));
  let s = ''; for (let i = 0; i < 7; i++) s += pick(L + D);
  return pick(L) + s + pick(D) + pick(D);   // 영문으로 시작, 숫자 포함 10자
}
function normId_(v) { return String(v || '').trim().toLowerCase(); }
function clean_(v, n) { return String(v == null ? '' : v).replace(/[<>]/g, '').trim().slice(0, n); }

/* ============================== 데이터 ============================== */

function mod_(m) { if (MODULES.indexOf(m) < 0) throw new Error('알 수 없는 모듈: ' + m); return m; }
function dataFile_(m, create) {
  const name = 'data_' + m + '.json'; const it = folder_().getFilesByName(name);
  if (it.hasNext()) return it.next();
  return create ? folder_().createFile(name, '{}', 'application/json') : null;
}
function backup_(m) {
  const p = props_(); const day = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd');
  if (p.getProperty('BK_' + m) === day) return;
  const f = dataFile_(m, false); if (!f) return;
  const bf = subFolder_('백업');
  bf.createFile(m + '_' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd_HHmm') + '.json', f.getBlob().getDataAsString('UTF-8'), 'application/json');
  p.setProperty('BK_' + m, day);
  const list = []; const it = bf.getFiles();
  while (it.hasNext()) { const x = it.next(); if (x.getName().indexOf(m + '_') === 0) list.push(x); }
  list.sort((a, b) => b.getName() < a.getName() ? -1 : 1).slice(BACKUP_KEEP).forEach(x => x.setTrashed(true));
}

/** 처음 한 번: 이전 inventory_data.json(통합본 V1.9까지)과 seed_*.json을 모듈별 파일로 옮김 */
function migrate_() {
  const p = props_(); if (p.getProperty('MIGRATED') === 'v2') return;
  withLock_(() => {
    if (p.getProperty('MIGRATED') === 'v2') return;
    const fld = folder_();
    let legacy = null; const it = fld.getFilesByName(LEGACY_FILE);
    if (it.hasNext()) { try { legacy = JSON.parse(it.next().getBlob().getDataAsString('UTF-8')); } catch (e) { legacy = null; } }
    const put = (m, obj, src) => { if (dataFile_(m, false) || !obj) return; dataFile_(m, true).setContent(JSON.stringify(obj)); p.setProperties({ ['REV_' + m]: '1', ['BY_' + m]: '이관 (' + src + ')', ['AT_' + m]: now_() }); };
    if (legacy && legacy.rows) {
      const sw = Object.assign({}, legacy); const as = sw.asset, bi = sw.bill; delete sw.asset; delete sw.bill;
      put('swing', sw, LEGACY_FILE); if (as) put('asset', as, LEGACY_FILE); if (bi) put('bill', bi, LEGACY_FILE);
    }
    MODULES.forEach(m => { const s = fld.getFilesByName('seed_' + m + '.json'); if (s.hasNext()) { try { put(m, JSON.parse(s.next().getBlob().getDataAsString('UTF-8')), 'seed_' + m + '.json'); } catch (e) {} } });
    p.setProperty('MIGRATED', 'v2');
  });
}

/* ============================== 공통 ============================== */

function props_() { return PropertiesService.getScriptProperties(); }
function now_() { return Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss'); }
function withLock_(fn) { const l = LockService.getScriptLock(); l.waitLock(30000); try { return fn(); } finally { l.releaseLock(); } }
function folder_() {
  const p = props_(); const id = p.getProperty('FOLDER_ID');
  if (id) { try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) {} }
  const it = DriveApp.getFoldersByName(FOLDER_NAME); const f = it.hasNext() ? it.next() : DriveApp.createFolder(FOLDER_NAME);
  p.setProperty('FOLDER_ID', f.getId()); return f;
}
function subFolder_(name) { const it = folder_().getFoldersByName(name); return it.hasNext() ? it.next() : folder_().createFolder(name); }
function readJson_(name, def) { const it = folder_().getFilesByName(name); if (!it.hasNext()) return def; try { return JSON.parse(it.next().getBlob().getDataAsString('UTF-8')); } catch (e) { return def; } }
function writeJson_(name, obj) { const it = folder_().getFilesByName(name); const t = JSON.stringify(obj); if (it.hasNext()) it.next().setContent(t); else folder_().createFile(name, t, 'application/json'); }
function audit_(act, who, detail) {
  try { const a = readJson_('audit.json', []); a.push({ at: now_(), act, who, detail: String(detail || '').slice(0, 200) }); writeJson_('audit.json', a.slice(-AUDIT_KEEP)); } catch (e) {}
}
function gz_(text) { return Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(text, 'application/json', 'd.json')).getBytes()); }
function ungz_(b64) { return Utilities.ungzip(Utilities.newBlob(Utilities.base64Decode(b64), 'application/x-gzip', 'd.json.gz')).getDataAsString('UTF-8'); }

/* ============================== 설치용 (편집기에서 실행) ============================== */

/** 설치: 서버 폴더 확인, 최초 승인 마스터 생성(이미 있으면 그대로), 기존 데이터 이관 */
function setup() {
  const fld = folder_();
  const db = users_();
  let u = db.users.find(x => x.id === MASTER_ID);
  if (!u) {
    const temp = tempPw_(); const salt = Utilities.getUuid();
    db.users.push({ id: MASTER_ID, name: '승인 마스터', email: MASTER_ID, role: 'master', status: 'active', salt, hash: hash_(temp, salt), mustChange: true, createdAt: now_(), approvedBy: 'setup', approvedAt: now_() });
    saveUsers_(db);
    Logger.log('최초 승인 마스터: ' + MASTER_ID + ' / 임시 비밀번호: ' + temp + '  (첫 로그인 때 바꾸게 됩니다)');
  } else {
    Logger.log('승인 마스터 ' + MASTER_ID + ' 는 이미 있습니다. 비밀번호를 잊었다면 resetMasterPassword 를 실행하세요.');
  }
  migrate_();
  const p = props_();
  MODULES.forEach(m => Logger.log('데이터 ' + m + ': ' + (dataFile_(m, false) ? 'r' + (p.getProperty('REV_' + m) || 0) + ' · ' + (p.getProperty('BY_' + m) || '') : '없음 (화면에서 백업 파일로 시작)')));
  Logger.log('서버 폴더: ' + fld.getUrl());
}

/** 승인 마스터 비밀번호를 임시 비밀번호로 초기화 (편집기에서 실행) */
function resetMasterPassword() {
  const db = users_(); const u = db.users.find(x => x.id === MASTER_ID);
  if (!u) { setup(); return; }
  const temp = tempPw_(); u.salt = Utilities.getUuid(); u.hash = hash_(temp, u.salt); u.mustChange = true; u.status = 'active'; u.role = 'master'; u.fail = 0; u.lockUntil = 0;
  saveUsers_(db); killSessions_(u.id);
  Logger.log('임시 비밀번호: ' + temp);
}
