/* 재고/자산관리 통합 — 셸 (로그인·회원관리·메뉴·데이터 저장)
 * 세 서비스(재고 자산관리 · [SWING]개통단말리스트 · 에이렌탈청구관리)는 modules/*.html 이고,
 * 이 셸이 서버(Apps Script)에서 데이터를 받아 넘겨 주고, 바뀐 내용을 받아 서버에 저장합니다.
 */
(function () {
'use strict';
/* 검색·입력칸 앞뒤 빈칸 자동 제거 (엑셀에서 복사할 때 붙는 탭·공백·줄바꿈 포함) */
(function(){
 var L=/^[\s\u00A0\u200B-\u200D\uFEFF]+/, T=/[\s\u00A0\u200B-\u200D\uFEFF]+$/;
 function ok(el){ return el&&el.tagName==='INPUT'&&/^(text|search|email|tel|url)$/.test(el.type||'text')&&!el.readOnly&&!el.disabled; }
 document.addEventListener('input',function(e){ var el=e.target; if(!ok(el)) return; var v=el.value; if(!L.test(v)) return;
   var p=el.selectionStart, nv=v.replace(L,''), d=v.length-nv.length; el.value=nv; try{ el.setSelectionRange(Math.max(0,p-d),Math.max(0,p-d)); }catch(_){} },true);
 document.addEventListener('paste',function(e){ var el=e.target; if(!ok(el)) return; var cd=e.clipboardData||window.clipboardData; if(!cd) return; var t=cd.getData('text'); if(t==null) return;
   var c=t.replace(L,'').replace(T,'').replace(/[\r\n\t]+/g,' '); if(c===t) return; e.preventDefault();
   var s=el.selectionStart, en=el.selectionEnd; if(s==null){ el.value=c; } else { el.setRangeText(c,s,en,'end'); } el.dispatchEvent(new Event('input',{bubbles:true})); },true);
 document.addEventListener('change',function(e){ var el=e.target; if(!ok(el)) return; var v=el.value, nv=v.replace(L,'').replace(T,''); if(nv!==v) el.value=nv; },true);
})();

const CFG = window.APP_CONFIG || {};
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ls = { get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
             set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
             del(k) { try { localStorage.removeItem(k); } catch (e) {} } };
const MODS = {
  asset: { name: '재고 자산관리', ic: '재', color: '#2f6fde', file: 'modules/asset.html' },
  swing: { name: '[SWING]개통단말리스트', ic: 'SW', color: '#13896b', file: 'modules/swing.html' },
  bill:  { name: '에이렌탈청구관리', ic: '청', color: '#b86b12', file: 'modules/bill.html' },
};
const AST_MENU = [{ g: '현황' }, { id: 'dash', t: '대시보드' }, { id: 'opstock', t: '운영재고현황' }, { id: 'weekly', t: '자산/재고 주간통계' }, { g: '자산/재고' }, { id: 'assets', t: '자산/재고 현황' }, { id: 'comm', t: '통신정보관리' }, { g: '처리' }, { id: 'reg', t: '입·출고 처리' }, { id: 'barcode', t: '단말 바코드 스캔' }, { id: 'ledger', t: '기간별 입출고 조회' }, { g: '기준정보' }, { id: 'master', t: '단말기·LOT 관리' }, { id: 'config', t: '기본정의 설정' }];
const BILL_MENU = [{ g: '청구' }, { id: 'list', t: '단말·청구 현황' }, { id: 'inv', t: '청구처별 청구·청구서' }, { g: '업로드' }, { id: 'ship', t: '출고단말 업로드' }, { id: 'bill', t: '청구단말 업로드' }, { g: '관리' }, { id: 'party', t: '청구처 관리' }, { id: 'supplier', t: '공급자 관리' }, { id: 'settings', t: '설정' }, { id: 'log', t: '이력' }, { id: 'guide', t: '📘 청구 가이드' }];
const SW_SETS = [{ id: 'group', t: '단말 설정' }, { id: 'purpose', t: '용도 설정' }, { id: 'plan', t: '요금제 설정' }, { id: 'term', t: '약정기간 설정' }, { id: 'code', t: '코드목록 설정' }, { id: 'devmatch', t: '단말 업로드 매칭 설정' }, { id: 'match', t: '개통완료 매칭 설정' }, { id: 'upload', t: '업로드 이력' }, { id: 'data', t: '데이터 관리 · 이력' }];

let API_URL = CFG.API_URL || ls.get('int-api-url', '');
let TOKEN = ls.get('int-token', '');
let ME = null;
let PENDING_COUNT = 0;
const V = { mod: 'asset', at: 'dash', bt: 'list', sw: { view: 'dash', gid: null, set: null }, page: null };
Object.assign(V, ls.get('int-view', {}));
let CAT_CLOSED = ls.get('int-cat-closed', {});
let SW_NAV = ls.get('int-sw-nav', null);   // 마지막으로 받은 SWING 섹션 목록 (메뉴 표시용)
const D = {};       // 모듈별 데이터 { rev, state, by, at, dirty, saving, again, t, loaded }
const FR = {};      // 모듈별 iframe { el, ready }
const PEER_LOADING = {};
let BILL_GUIDE = false;

/* ============================== 서버 통신 ============================== */
async function api(fn, args, opt) {
  if (!API_URL) throw new Error('서버 주소(API_URL)가 설정되지 않았습니다.');
  let r;
  try {
    r = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ fn, args: args || {}, token: TOKEN }), redirect: 'follow' });
  } catch (e) { throw new Error('서버에 연결할 수 없습니다. 인터넷 연결과 서버 주소를 확인하세요.'); }
  let j; try { j = await r.json(); } catch (e) { throw new Error('서버 응답을 읽을 수 없습니다 (HTTP ' + r.status + '). 서버 배포 설정(액세스: 모든 사용자)을 확인하세요.'); }
  if (!j.ok) {
    if (j.code === 'AUTH' && !(opt && opt.quiet)) { onLoggedOut(j.error); }
    if (j.code === 'PWCHANGE') { showPwChange(true); }
    const e = new Error(j.error || '서버 오류'); e.code = j.code; throw e;
  }
  return j;
}
async function gzipB64(text) {
  const cs = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  const buf = new Uint8Array(await new Response(cs).arrayBuffer());
  let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return btoa(s);
}
async function gunzipB64(b64) {
  const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  const ds = new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'));
  return await new Response(ds).text();
}

/* ============================== 알림 · 모달 ============================== */
function toast(msg, bad, ms) { const t = document.createElement('div'); t.className = 'toast' + (bad ? ' bad' : ''); t.textContent = msg; $('#toasts').appendChild(t); setTimeout(() => t.remove(), ms || 4000); }
function modal(title, body, buttons) {
  return new Promise(res => {
    const bg = document.createElement('div'); bg.className = 'mbg';
    bg.innerHTML = `<div class="modal"><div class="mh">${esc(title)}</div><div class="mb">${body}</div><div class="mf"></div></div>`;
    const f = $('.mf', bg);
    (buttons || [{ t: '확인', v: true, cls: 'pri' }]).forEach(b => { const x = document.createElement('button'); x.className = 'btn ' + (b.cls || ''); x.textContent = b.t; x.onclick = () => { if (b.check && !b.check(bg)) return; bg.remove(); res(b.v === 'form' ? formVals(bg) : b.v); }; f.appendChild(x); });
    $('#modalRoot').appendChild(bg);
    const first = $('input,textarea', bg); if (first) first.focus();
  });
}
function formVals(root) { const o = {}; $$('[name]', root).forEach(i => o[i.name] = i.value); return o; }

/* ============================== 로그인 화면 ============================== */
function showAuth(html, wide) {
  $('#app').classList.add('hide'); $('#auth').classList.remove('hide');
  $('.auth-card').classList.toggle('wide', !!wide);
  $('#authBody').innerHTML = html;
  $('#authFoot').innerHTML = esc((CFG.APP_NAME || '재고/자산관리 통합') + ' ' + (CFG.VERSION || '')) + (API_URL ? '' : '') ;
}
function showSetup() {
  showAuth(`<h2>서버 주소 설정</h2><div class="note">처음 한 번만 설정합니다. Apps Script 웹 앱을 배포하고 받은 <b>/exec</b> 주소를 넣으세요.<br>관리자가 <b>config.js</b>에 넣어 두면 이 화면은 나오지 않습니다.</div>
    <div id="sErr"></div><div class="fld"><label>서버 주소 (API_URL)</label><input id="sUrl" placeholder="https://script.google.com/macros/s/.../exec" value="${esc(API_URL)}"></div>
    <button class="btn pri block" id="sGo">연결 확인</button>`);
  $('#sGo').onclick = async () => {
    const u = $('#sUrl').value.trim(); if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(u)) { $('#sErr').innerHTML = '<div class="err">script.google.com 으로 시작하는 주소를 넣으세요.</div>'; return; }
    API_URL = u; try { await api('ping'); ls.set('int-api-url', u); showLogin(); } catch (e) { $('#sErr').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
  };
}
function showLogin(msg) {
  showAuth(`<h2>로그인</h2>${msg ? `<div class="note">${esc(msg)}</div>` : ''}<div id="lErr"></div>
    <form id="lForm" autocomplete="on">
      <div class="fld"><label>아이디</label><input name="id" id="lId" autocomplete="username" value="${esc(ls.get('int-last-id', ''))}" required></div>
      <div class="fld"><label>비밀번호</label><input name="pw" id="lPw" type="password" autocomplete="current-password" required></div>
      <button class="btn pri block" id="lGo">로그인</button>
    </form>
    <div class="row-between"><span>계정이 없으신가요?</span><button class="link" id="lSign">회원가입 신청</button></div>
    ${CFG.API_URL ? '' : '<div class="row-between"><span></span><button class="link" id="lSet">서버 주소 변경</button></div>'}`);
  if (!$('#lId').value) $('#lId').focus(); else $('#lPw').focus();
  $('#lSign').onclick = showSignup;
  if ($('#lSet')) $('#lSet').onclick = showSetup;
  $('#lForm').onsubmit = async ev => {
    ev.preventDefault(); const b = $('#lGo'); b.disabled = true; b.textContent = '확인 중…';
    try {
      const r = await api('login', { id: $('#lId').value, pw: $('#lPw').value }, { quiet: true });
      TOKEN = r.token; ls.set('int-token', TOKEN); ls.set('int-last-id', r.user.id); ME = r.user;
      if (ME.mustChange) showPwChange(true); else enterApp();
    } catch (e) { $('#lErr').innerHTML = `<div class="err">${esc(e.message)}</div>`; b.disabled = false; b.textContent = '로그인'; }
  };
}
function showSignup() {
  showAuth(`<h2>회원가입 신청</h2><div class="note">신청하면 <b>승인 마스터</b>가 확인 후 승인합니다. 승인되면 <b>관리자</b> 권한으로 로그인할 수 있습니다.</div><div id="gErr"></div>
    <form id="gForm" autocomplete="off">
      <div class="grid2">
        <div class="fld"><label>아이디<i>*</i></label><input name="id" required><span class="hint">영문 소문자·숫자·._@- 4~60자 (이메일 주소도 가능)</span></div>
        <div class="fld"><label>이름<i>*</i></label><input name="name" required></div>
        <div class="fld"><label>비밀번호<i>*</i></label><input name="pw" type="password" autocomplete="new-password" required><span class="hint">영문+숫자 8자 이상</span></div>
        <div class="fld"><label>비밀번호 확인<i>*</i></label><input name="pw2" type="password" autocomplete="new-password" required></div>
        <div class="fld"><label>이메일<i>*</i></label><input name="email" type="email" required></div>
        <div class="fld"><label>연락처</label><input name="phone" placeholder="010-0000-0000"></div>
        <div class="fld"><label>회사</label><input name="company" placeholder="세기모빌리티"></div>
        <div class="fld"><label>부서</label><input name="dept"></div>
        <div class="fld"><label>직책</label><input name="title"></div>
      </div>
      <div class="fld"><label>가입 사유 · 사용 업무</label><textarea name="reason" rows="2" placeholder="예) 단말 개통 업무 담당"></textarea></div>
      <button class="btn pri block" id="gGo">가입 신청</button>
    </form>
    <div class="row-between"><span>이미 계정이 있으신가요?</span><button class="link" id="gBack">로그인</button></div>`, true);
  $('#gBack').onclick = () => showLogin();
  $('#gForm').onsubmit = async ev => {
    ev.preventDefault(); const v = formVals($('#gForm'));
    if (v.pw !== v.pw2) { $('#gErr').innerHTML = '<div class="err">비밀번호 확인이 맞지 않습니다.</div>'; return; }
    const b = $('#gGo'); b.disabled = true;
    try { const r = await api('signup', v, { quiet: true }); ls.set('int-last-id', v.id.trim().toLowerCase()); showLogin(r.msg); }
    catch (e) { $('#gErr').innerHTML = `<div class="err">${esc(e.message)}</div>`; b.disabled = false; $('#authBody').scrollIntoView(); }
  };
}
function showPwChange(forced) {
  const html = `<h2>비밀번호 변경</h2>${forced ? '<div class="note">임시 비밀번호로 로그인했습니다. 새 비밀번호를 정해 주세요.</div>' : ''}<div id="pErr"></div>
    <form id="pForm"><div class="fld"><label>현재 비밀번호</label><input name="oldPw" type="password" autocomplete="current-password" required></div>
    <div class="fld"><label>새 비밀번호</label><input name="newPw" type="password" autocomplete="new-password" required><span class="hint">영문+숫자 8자 이상</span></div>
    <div class="fld"><label>새 비밀번호 확인</label><input name="newPw2" type="password" autocomplete="new-password" required></div>
    <button class="btn pri block" id="pGo">변경</button></form>
    <div class="row-between"><span></span><button class="link" id="pOut">${forced ? '로그아웃' : '취소'}</button></div>`;
  if (forced) showAuth(html); else { $('#main').innerHTML = `<div class="content"><div class="card" style="max-width:440px">${html}</div></div>`; }
  $('#pOut').onclick = () => forced ? logout() : openPage('me');
  $('#pForm').onsubmit = async ev => {
    ev.preventDefault(); const v = formVals($('#pForm'));
    if (v.newPw !== v.newPw2) { $('#pErr').innerHTML = '<div class="err">새 비밀번호 확인이 맞지 않습니다.</div>'; return; }
    try { const r = await api('changePassword', { oldPw: v.oldPw, newPw: v.newPw }); ME = r.user; toast('비밀번호를 변경했습니다.'); if (forced) enterApp(); else openPage('me'); }
    catch (e) { $('#pErr').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
  };
}
async function logout() {
  if (anyUnsaved() && !confirm('아직 서버에 저장되지 않은 변경이 있습니다. 그래도 로그아웃할까요?')) return;
  try { await api('logout', {}, { quiet: true }); } catch (e) {}
  resetSession(); showLogin('로그아웃했습니다.');
}
function onLoggedOut(msg) { resetSession(); showLogin(msg || '다시 로그인하세요.'); }
function resetSession() {
  TOKEN = ''; ls.del('int-token'); ME = null;
  Object.keys(FR).forEach(k => { FR[k].el.remove(); delete FR[k]; }); Object.keys(D).forEach(k => delete D[k]);
  clearInterval(pollT);
}

/* ============================== 본 화면 ============================== */
let pollT = null;
function enterApp() {
  $('#auth').classList.add('hide'); $('#app').classList.remove('hide');
  $('#bTitle').textContent = CFG.APP_NAME || '재고/자산관리 통합';
  $('#bSub').textContent = '재고 자산 · SWING 개통 · 에이렌탈 청구 · ' + (CFG.VERSION || '');
  document.title = CFG.APP_NAME || '재고/자산관리 통합';
  renderMe(); clearInterval(pollT); pollT = setInterval(poll, 30000);
  // 왼쪽 메뉴 자동 숨김 (📌로 고정 · 해제, 브라우저에 기억)
  const applyPin = () => $('#app').classList.toggle('auto', !ls.get('int-side-pin', false));
  applyPin();
  $('#pinSide').onclick = ev => { ev.stopPropagation(); ls.set('int-side-pin', !ls.get('int-side-pin', false)); $('.side').classList.remove('open'); applyPin(); };
  // 터치 화면: 누르면 펼치고, 메뉴를 고르거나 바깥을 누르면 접힘
  if (!window.__sideBound) { window.__sideBound = true;
  $('.side').addEventListener('pointerdown', ev => { if (ev.pointerType === 'mouse' || !$('#app').classList.contains('auto')) return; const s = $('.side'); if (!s.classList.contains('open')) { s.classList.add('open'); ev.preventDefault(); ev.stopPropagation(); s.__justOpened = true; } }, true);
  $('.side').addEventListener('click', ev => { const s = $('.side'); if (s.__justOpened) { s.__justOpened = false; ev.preventDefault(); ev.stopPropagation(); return; } if (s.classList.contains('open') && ev.target.closest('li')) setTimeout(() => s.classList.remove('open'), 150); }, true);
  document.addEventListener('click', ev => { if (!ev.target.closest('.side')) $('.side').classList.remove('open'); });
  }
  if (ME.role === 'master') refreshPending();
  if (V.page) openPage(V.page); else openMod(V.mod || 'asset');
}
function renderMe() {
  $('#meBox').innerHTML = `<div class="av">${esc((ME.name || '?').slice(0, 1))}</div><div class="who"><b>${esc(ME.name)}</b><span>${ME.role === 'master' ? '승인 마스터' : '관리자'} · ${esc(ME.id)}</span></div><button id="bOut">로그아웃</button>`;
  $('#bOut').onclick = logout;
}
function saveView() { ls.set('int-view', { mod: V.mod, at: V.at, bt: V.bt, sw: V.sw, page: V.page }); }

function renderNav() {
  const cur = V.page ? (V.page === 'me' ? '' : 'sys') : V.mod;
  const menu = (list, mod, curId) => list.map(m => m.g ? `<div class="nav-sub">${esc(m.g)}</div>` : `<li data-mod="${mod}" data-m="${esc(m.id)}" class="${!V.page && V.mod === mod && curId === m.id ? 'on' : ''}">${esc(m.t)}</li>`).join('');
  const cat = (k, name, ic, color, body) => `<div class="cat ${CAT_CLOSED[k] ? 'closed' : ''} ${cur === k ? 'cur' : ''}" data-cat="${k}" title="${esc(name)}"><span class="ic" style="background:${color}">${ic}</span><span class="cn">${esc(name)}</span><span class="car">▼</span></div><div class="cat-body ${CAT_CLOSED[k] ? 'closed' : ''}">${body}</div>`;
  // SWING 메뉴 (섹션 목록은 SWING 화면에서 받아 옴)
  const sw = V.sw || {}; const onSw = !V.page && V.mod === 'swing';
  let swBody = `<ul class="nav"><li data-sw="dash" class="${onSw && sw.view === 'dash' ? 'on' : ''}">📊 대시보드</li><li data-sw="search" class="${onSw && sw.view === 'search' ? 'on' : ''}">🔍 단말개통 통합검색</li></ul>`;
  swBody += `<div class="nav-sub">단말<button id="swGrpEdit">+ 추가/수정</button></div><ul class="nav">`;
  if (SW_NAV && SW_NAV.groups) swBody += SW_NAV.groups.map(g => `<li data-swg="${esc(g.id)}" class="${onSw && sw.view === 'group' && sw.gid === g.id ? 'on' : ''}">${esc(g.name)}${g.view ? ' <span class="tag">VIEW</span>' : ''}<span class="cnt">${(g.count || 0).toLocaleString()}</span></li>`).join('');
  else swBody += `<li class="wait" data-sw="group">섹션 목록 불러오기…</li>`;
  swBody += `</ul><div class="nav-sub">설정</div><ul class="nav">` + SW_SETS.map(s => `<li data-sws="${s.id}" class="${onSw && sw.view === 'set' && sw.set === s.id ? 'on' : ''}">${esc(s.t)}</li>`).join('') + '</ul>';
  let html = cat('asset', MODS.asset.name, MODS.asset.ic, MODS.asset.color, `<ul class="nav">${menu(AST_MENU, 'asset', V.at)}</ul>`)
    + cat('swing', MODS.swing.name, MODS.swing.ic, MODS.swing.color, swBody)
    + cat('bill', MODS.bill.name, MODS.bill.ic, MODS.bill.color, `<ul class="nav">${menu(BILL_MENU, 'bill', V.bt)}</ul>`);
  const sys = (ME.role === 'master' ? `<li data-page="users" class="${V.page === 'users' ? 'on' : ''}">회원 관리 ${PENDING_COUNT ? `<span class="badge">${PENDING_COUNT}</span>` : ''}</li><li data-page="audit" class="${V.page === 'audit' ? 'on' : ''}">접속 · 작업 이력</li>` : '')
    + `<li data-page="me" class="${V.page === 'me' ? 'on' : ''}">내 정보 · 비밀번호</li>`;
  html += cat('sys', '시스템 관리', '⚙', '#5b6577', `<ul class="nav">${sys}</ul>`);
  $('#sideNav').innerHTML = html;
  $$('#sideNav .cat').forEach(c => c.onclick = () => { const k = c.dataset.cat; CAT_CLOSED[k] = !CAT_CLOSED[k]; ls.set('int-cat-closed', CAT_CLOSED); renderNav(); });
  $$('#sideNav li[data-mod]').forEach(li => li.onclick = () => {
    const mod = li.dataset.mod, m = li.dataset.m;
    if (mod === 'asset') V.at = m;
    if (mod === 'bill') { if (m === 'guide') BILL_GUIDE = true; else V.bt = m; }
    openMod(mod);
  });
  $$('#sideNav li[data-sw]').forEach(li => li.onclick = () => { const w = li.dataset.sw; if (w === 'dash' || w === 'search') V.sw = { view: w, gid: V.sw.gid, set: null }; openMod('swing'); });
  $$('#sideNav li[data-swg]').forEach(li => li.onclick = () => { V.sw = { view: 'group', gid: li.dataset.swg, set: null }; openMod('swing'); });
  $$('#sideNav li[data-sws]').forEach(li => li.onclick = () => { V.sw = { view: 'set', gid: V.sw.gid, set: li.dataset.sws }; openMod('swing'); });
  const ge = $('#swGrpEdit'); if (ge) ge.onclick = ev => { ev.stopPropagation(); openMod('swing', () => callFrame('swing', w => w.__swCmd && w.__swCmd('grpEdit'))); };
  $$('#sideNav li[data-page]').forEach(li => li.onclick = () => openPage(li.dataset.page));
  renderSync();
}
function renderSync() {
  const m = V.page ? null : V.mod; const d = m && D[m];
  let h = '';
  if (d && d.loaded) {
    const st = d.saving || d.dirty ? '<span class="dot wait"></span>저장 중…' : d.err ? '<span class="dot bad"></span>' + esc(d.err) : '<span class="dot"></span>서버 저장됨 · r' + d.rev;
    h = st + (d.by && !d.dirty && !d.saving && !d.err ? `<br>마지막 저장: ${esc(String(d.by).replace(/ \(.*\)$/, ''))} · ${esc(String(d.at).slice(5, 16))}` : '');
  }
  $('#syncBox').innerHTML = h;
}

/* ---------- 모듈 열기 ---------- */
function showOnly(mod) {
  $('#main').classList.toggle('hide', !!mod);
  Object.keys(FR).forEach(k => FR[k].el.classList.toggle('hide', k !== mod));
  const ld = $('#pane .loading'); if (ld && (!mod || (FR[mod] && FR[mod].ready))) ld.remove();
}
async function openMod(mod, after) {
  V.page = null; V.mod = mod; saveView(); renderNav();
  if (!D[mod] || !D[mod].loaded) {
    showOnly(null); $('#main').classList.add('hide');
    if (!$('#pane .loading')) { const l = document.createElement('div'); l.className = 'loading'; $('#pane').appendChild(l); }
    $('#pane .loading').textContent = MODS[mod].name + ' 데이터를 서버에서 불러오는 중…';
    try { await loadData(mod); } catch (e) { if (e.code === 'AUTH') return; $('#pane .loading').innerHTML = `<div style="text-align:center">불러오기 실패: ${esc(e.message)}<br><br><button class="btn" onclick="location.reload()">다시 시도</button></div>`; return; }
    if (V.mod !== mod || V.page) return;
  }
  if (!FR[mod]) makeFrame(mod, after); else { navFrame(mod); if (after) after(); }
  showOnly(mod); renderSync();
}
async function loadData(mod) {
  const r = await api('getData', { mod });
  const text = r.payload ? await gunzipB64(r.payload) : '';
  let st = null; if (text) { try { st = JSON.parse(text); } catch (e) { st = null; } }
  if (st && !Object.keys(st).length) st = null;
  D[mod] = Object.assign(D[mod] || {}, { rev: r.rev, by: r.by, at: r.at, state: st, loaded: true, dirty: false, err: '' });
  notifyPeers(mod);
}
function notifyPeers(mod) { Object.keys(FR).forEach(k => { if (k !== mod) callFrame(k, w => w.__peerChanged && w.__peerChanged(mod)); }); }
function makeFrame(mod, after) {
  const el = document.createElement('iframe'); el.className = 'frm'; el.title = MODS[mod].name;
  el.setAttribute('allow', 'camera; clipboard-read; clipboard-write');
  FR[mod] = { el, ready: false, after };
  el.onload = () => { FR[mod] && (FR[mod].ready = true); const ld = $('#pane .loading'); if (ld && V.mod === mod) ld.remove(); };
  el.src = MODS[mod].file + '?v=' + encodeURIComponent(CFG.VERSION || '');
  $('#pane').appendChild(el);
}
function callFrame(mod, fn) { const f = FR[mod]; if (!f) return; try { const w = f.el.contentWindow; if (w) fn(w); } catch (e) {} }
function navFrame(mod) {
  if (mod === 'asset') callFrame('asset', w => w.__astGo && w.__astGo(V.at));
  if (mod === 'bill') callFrame('bill', w => { if (!w.__billSetTab) return; if (BILL_GUIDE) { BILL_GUIDE = false; w.__billSetTab('guide'); } else w.__billSetTab(V.bt); });
  if (mod === 'swing') callFrame('swing', w => w.__swGo && w.__swGo(V.sw));
}
function reloadFrame(mod) { if (FR[mod]) { FR[mod].el.remove(); delete FR[mod]; } if (V.mod === mod && !V.page) openMod(mod); }
function frameBusy(mod) { let b = false; callFrame(mod, w => { b = !!((w.__astBusy && w.__astBusy()) || (w.__billBusy && w.__billBusy()) || (w.__swBusy && w.__swBusy())); }); return b; }

/* ---------- 모듈 ↔ 셸 연결 ---------- */
function changed(mod, st) {
  const d = D[mod]; if (!d) return;
  d.state = JSON.parse(JSON.stringify(st)); d.dirty = true; d.err = '';
  notifyPeers(mod);
  clearTimeout(d.t); d.t = setTimeout(() => flush(mod), 800); renderSync();
}
async function flush(mod, force) {
  const d = D[mod]; if (!d || !d.dirty) return;
  if (d.saving) { d.again = true; return; }
  d.saving = true; d.dirty = false; renderSync();
  try {
    const payload = await gzipB64(JSON.stringify(d.state));
    const r = await api('saveData', { mod, payload, baseRev: force ? null : d.rev });
    if (r.conflict) { d.saving = false; d.dirty = true; renderSync(); return onConflict(mod, r); }
    d.rev = r.rev; d.at = r.at; d.by = ME.name + ' (' + ME.id + ')';
  } catch (e) { d.dirty = true; d.err = '저장 실패 — 다시 시도 중'; if (e.code !== 'AUTH') setTimeout(() => flush(mod), 5000); toast(MODS[mod].name + ' 저장 실패: ' + e.message, true); }
  d.saving = false; renderSync();
  if (d.again) { d.again = false; flush(mod); }
}
async function onConflict(mod, r) {
  const v = await modal('다른 사용자가 먼저 저장했습니다', `<b>${esc(MODS[mod].name)}</b> 데이터를 <b>${esc(r.by)}</b>님이 ${esc(String(r.at).slice(5, 16))}에 먼저 저장했습니다.<br><br>
    · <b>최신본 불러오기</b>: 서버의 최신 내용으로 다시 엽니다. 방금 바꾼 내용은 저장되지 않습니다.<br>
    · <b>내 내용으로 덮어쓰기</b>: 지금 화면 내용으로 서버를 덮어씁니다. 상대방이 저장한 내용은 사라집니다.`,
    [{ t: '내 내용으로 덮어쓰기', v: 'mine', cls: 'bad' }, { t: '최신본 불러오기', v: 'theirs', cls: 'pri' }]);
  if (v === 'mine') { flush(mod, true); }
  else { await loadData(mod); reloadFrame(mod); toast('최신본을 불러왔습니다.'); }
}
function anyUnsaved() { return Object.keys(D).some(k => D[k].dirty || D[k].saving); }
window.addEventListener('beforeunload', e => { if (anyUnsaved()) { Object.keys(D).forEach(k => flush(k)); e.preventDefault(); e.returnValue = ''; } });

window.__AST_HOST = {
  get state() { return D.asset && D.asset.state; }, get tab() { return V.at || 'dash'; },
  peer(mod) {   // 다른 서비스 데이터 (읽기 전용). 아직 안 받았으면 받아 온 뒤 __peerChanged로 알림
    const d = D[mod]; if (d && d.loaded) return d.state;
    if (!PEER_LOADING[mod]) { PEER_LOADING[mod] = loadData(mod).catch(() => {}).finally(() => { PEER_LOADING[mod] = null; }); }
    return null;
  },
  gotoSwing(q) { V.sw = { view: 'search', gid: V.sw.gid, set: null, q: q }; openMod('swing'); },
  changed(st) { changed('asset', st); },
  tabShown(p) { if (V.at !== p) { V.at = p; saveView(); if (V.mod === 'asset' && !V.page) renderNav(); } },
};
window.__BILL_HOST = {
  get state() { return D.bill && D.bill.state; }, get tab() { return V.bt || 'list'; },
  get user() { return ME ? ME.name + ' (' + ME.id + ')' : ''; },
  changed(st) { changed('bill', st); },
  tabShown(t) { if (V.bt !== t) { V.bt = t; saveView(); if (V.mod === 'bill' && !V.page) renderNav(); } },
  takeGuide() { const g = BILL_GUIDE; BILL_GUIDE = false; return g; },
  assetOut(items) { return assetOut(items); },
};
/* 에이렌탈 출고단말 업로드 → 재고 자산관리 출고 (재고 화면이 안 열려 있어도 뒤에서 열어 처리) */
async function assetOut(items) {
  if (!D.asset || !D.asset.loaded) await loadData('asset');
  if (!FR.asset) { makeFrame('asset'); FR.asset.el.classList.toggle('hide', !(V.mod === 'asset' && !V.page)); }
  let w = null;
  for (let i = 0; i < 150; i++) { try { w = FR.asset.el.contentWindow; if (w && w.__astOut) break; } catch (e) {} await new Promise(r => setTimeout(r, 100)); }
  if (!w || !w.__astOut) throw new Error('재고 자산관리 화면을 열 수 없습니다.');
  const r = w.__astOut(items);
  return { ok: Array.from(r.ok), skip: Array.from(r.skip, x => [x[0], x[1]]) };
}
window.__SW_HOST = {
  get state() { return D.swing && D.swing.state; }, get view() { return V.sw || { view: 'dash' }; },
  get user() { return ME ? ME.name + ' (' + ME.id + ')' : ''; },
  changed(st) { changed('swing', st); },
  nav(model) {   // SWING 화면이 섹션 목록·현재 위치를 알려 줌
    SW_NAV = { groups: model.groups }; ls.set('int-sw-nav', SW_NAV);
    V.sw = { view: model.view, gid: model.gid, set: model.set }; saveView();
    renderNav();
  },
  ready() { const f = FR.swing; if (f && f.after) { const a = f.after; f.after = null; setTimeout(a, 0); } },
};

/* ---------- 다른 사용자 저장 확인 (30초) ---------- */
async function poll() {
  if (!ME || document.hidden) return;
  let r; try { r = await api('getRevs', {}, { quiet: false }); } catch (e) { return; }
  for (const m of Object.keys(D)) {
    const d = D[m]; const sr = r.revs[m]; if (!d.loaded || !sr || sr.rev <= d.rev || d.dirty || d.saving) continue;
    if (V.mod === m && !V.page && frameBusy(m)) continue;
    try { await loadData(m); reloadFrame(m); if (V.mod === m && !V.page) toast(`${sr.by.replace(/ \(.*\)$/, '')}님이 저장한 최신 내용으로 갱신했습니다.`); } catch (e) {}
  }
  if (ME.role === 'master') refreshPending();
}

/* ============================== 시스템 관리 화면 ============================== */
let USERS = [], UF = 'pending';
async function refreshPending() { try { const r = await api('listUsers'); USERS = r.users; const n = USERS.filter(u => u.status === 'pending').length; if (n !== PENDING_COUNT) { PENDING_COUNT = n; renderNav(); } } catch (e) {} }
function openPage(p) {
  V.page = p; saveView(); showOnly(null); renderNav();
  if (p === 'users') pageUsers(); else if (p === 'audit') pageAudit(); else pageMe();
}
async function pageUsers() {
  $('#main').innerHTML = `<div class="head"><div><h1>회원 관리</h1><div class="sub">가입 신청 승인 · 권한 · 사용 중지 · 비밀번호 초기화</div></div><div class="act"><button class="btn" id="uRe">새로고침</button></div></div><div class="content"><div id="uBody"><div class="empty">불러오는 중…</div></div></div>`;
  $('#uRe').onclick = pageUsers;
  try { USERS = (await api('listUsers')).users; } catch (e) { $('#uBody').innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  PENDING_COUNT = USERS.filter(u => u.status === 'pending').length; renderNav(); drawUsers();
}
function drawUsers() {
  const cnt = s => USERS.filter(u => s === 'all' || u.status === s).length;
  const k = (s, t) => `<div class="kpi ${UF === s ? 'on' : ''}" data-uf="${s}"><span>${t}</span><b>${cnt(s)}</b></div>`;
  const list = USERS.filter(u => UF === 'all' || u.status === UF);
  const ST = { pending: '승인 대기', active: '사용 중', rejected: '반려', disabled: '사용 중지' };
  const rows = list.map(u => {
    const me = u.id === ME.id; let a = '';
    if (u.status === 'pending') a = `<button class="btn ok sm" data-a="approve">승인</button><button class="btn bad sm" data-a="reject">반려</button>`;
    else if (u.status === 'active') a = `${u.role === 'admin' ? '<button class="btn sm" data-a="master">마스터 지정</button>' : (me ? '' : '<button class="btn sm" data-a="admin">관리자로 변경</button>')}<button class="btn sm" data-a="reset">비밀번호 초기화</button>${me ? '' : '<button class="btn bad sm" data-a="disable">사용 중지</button>'}`;
    else if (u.status === 'disabled') a = `<button class="btn sm" data-a="enable">다시 사용</button><button class="btn bad sm" data-a="delete">삭제</button>`;
    else if (u.status === 'rejected') a = `<button class="btn ok sm" data-a="approve">승인</button><button class="btn bad sm" data-a="delete">삭제</button>`;
    return `<tr data-id="${esc(u.id)}"><td><b>${esc(u.name)}</b>${me ? ' <span class="muted">(나)</span>' : ''}<div class="muted">${esc(u.id)}</div></td>
      <td>${esc(u.company)}${u.dept ? ' · ' + esc(u.dept) : ''}${u.title ? ' · ' + esc(u.title) : ''}<div class="muted">${esc(u.email)}${u.phone ? ' · ' + esc(u.phone) : ''}</div></td>
      <td><span class="pill ${u.role}">${u.role === 'master' ? '승인 마스터' : '관리자'}</span></td>
      <td><span class="pill ${u.status}">${ST[u.status] || u.status}</span>${u.rejectReason ? `<div class="muted">${esc(u.rejectReason)}</div>` : ''}</td>
      <td class="muted">${esc(u.reason)}</td>
      <td class="muted">신청 ${esc(u.createdAt.slice(0, 10))}${u.approvedAt ? '<br>승인 ' + esc(u.approvedAt.slice(0, 10)) : ''}${u.lastLogin ? '<br>최근 ' + esc(u.lastLogin.slice(5, 16)) : ''}</td>
      <td><div class="acts">${a}</div></td></tr>`;
  }).join('');
  $('#uBody').innerHTML = `<div class="kpis">${k('pending', '승인 대기')}${k('active', '사용 중')}${k('disabled', '사용 중지')}${k('all', '전체')}</div>
    <div class="card" style="padding:0;overflow:auto">${list.length ? `<table class="tb"><thead><tr><th>이름 · 아이디</th><th>소속 · 연락처</th><th>권한</th><th>상태</th><th>가입 사유</th><th>일자</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : '<div class="empty">해당하는 회원이 없습니다.</div>'}</div>
    <div class="muted">승인 마스터: 가입 승인·권한·사용 중지를 관리합니다. 관리자: 세 서비스를 모두 사용합니다. 승인하면 관리자 권한이 생깁니다.</div>`;
  $$('#uBody .kpi').forEach(x => x.onclick = () => { UF = x.dataset.uf; drawUsers(); });
  $$('#uBody button[data-a]').forEach(b => b.onclick = () => userAct(b.closest('tr').dataset.id, b.dataset.a));
}
async function userAct(id, a) {
  const u = USERS.find(x => x.id === id); if (!u) return;
  try {
    let r;
    if (a === 'approve') { if (!await modal('가입 승인', `<b>${esc(u.name)}</b> (${esc(u.id)}) 님을 승인하고 <b>관리자</b> 권한을 줍니다.`, [{ t: '취소', v: false }, { t: '승인', v: true, cls: 'ok' }])) return; r = await api('approveUser', { id }); toast(u.name + '님을 승인했습니다.'); }
    if (a === 'reject') { const v = await modal('가입 반려', `<b>${esc(u.name)}</b> (${esc(u.id)}) 님의 가입 신청을 반려합니다.<div class="fld" style="margin-top:12px"><label>반려 사유 (로그인할 때 보입니다)</label><textarea name="reason" rows="2"></textarea></div>`, [{ t: '취소', v: false }, { t: '반려', v: 'form', cls: 'bad' }]); if (!v) return; r = await api('rejectUser', { id, reason: v.reason }); }
    if (a === 'master' || a === 'admin') { if (!await modal('권한 변경', `<b>${esc(u.name)}</b> 님을 <b>${a === 'master' ? '승인 마스터' : '관리자'}</b>로 바꿉니다.`, [{ t: '취소', v: false }, { t: '변경', v: true, cls: 'pri' }])) return; r = await api('setRole', { id, role: a }); }
    if (a === 'disable' || a === 'enable') { if (a === 'disable' && !await modal('사용 중지', `<b>${esc(u.name)}</b> 님의 계정을 중지합니다. 바로 로그아웃되고 로그인할 수 없습니다.`, [{ t: '취소', v: false }, { t: '사용 중지', v: true, cls: 'bad' }])) return; r = await api('setStatus', { id, status: a === 'disable' ? 'disabled' : 'active' }); }
    if (a === 'delete') { if (!await modal('회원 삭제', `<b>${esc(u.name)}</b> (${esc(u.id)}) 회원 정보를 삭제합니다. 되돌릴 수 없습니다.`, [{ t: '취소', v: false }, { t: '삭제', v: true, cls: 'bad' }])) return; r = await api('deleteUser', { id }); }
    if (a === 'reset') {
      if (!await modal('비밀번호 초기화', `<b>${esc(u.name)}</b> 님의 비밀번호를 임시 비밀번호로 바꿉니다. 로그인 중이면 로그아웃됩니다.`, [{ t: '취소', v: false }, { t: '초기화', v: true, cls: 'pri' }])) return;
      r = await api('resetPassword', { id });
      await modal('임시 비밀번호', `<b>${esc(u.name)}</b> 님에게 아래 임시 비밀번호를 직접 전달하세요. 첫 로그인 때 새 비밀번호로 바꾸게 됩니다.<br><br><span class="code">${esc(r.tempPw)}</span><br><br><span class="muted">이 창을 닫으면 다시 볼 수 없습니다.</span>`);
    }
    if (r && r.users) { USERS = r.users; PENDING_COUNT = USERS.filter(x => x.status === 'pending').length; renderNav(); drawUsers(); }
  } catch (e) { toast(e.message, true); }
}
async function pageAudit() {
  $('#main').innerHTML = `<div class="head"><div><h1>접속 · 작업 이력</h1><div class="sub">로그인·가입·승인·권한 변경 (최근 500건)</div></div></div><div class="content"><div class="card" style="padding:0;overflow:auto" id="aBody"><div class="empty">불러오는 중…</div></div></div>`;
  const NM = { login: '로그인', 'login-fail': '로그인 실패', logout: '로그아웃', signup: '가입 신청', approve: '승인', reject: '반려', 'pw-change': '비밀번호 변경', 'pw-reset': '비밀번호 초기화', 'delete-user': '회원 삭제', 'status:disabled': '사용 중지', 'status:active': '다시 사용', 'role:master': '마스터 지정', 'role:admin': '관리자로 변경' };
  try { const r = await api('listAudit'); $('#aBody').innerHTML = r.audit.length ? `<table class="tb"><thead><tr><th>일시</th><th>구분</th><th>처리자</th><th>대상 · 내용</th></tr></thead><tbody>${r.audit.map(a => `<tr><td class="muted">${esc(a.at)}</td><td>${esc(NM[a.act] || a.act)}</td><td>${esc(a.who)}</td><td>${esc(a.detail)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">이력이 없습니다.</div>'; }
  catch (e) { $('#aBody').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
function pageMe() {
  const u = ME;
  $('#main').innerHTML = `<div class="head"><div><h1>내 정보</h1><div class="sub">${u.role === 'master' ? '승인 마스터' : '관리자'} · ${esc(u.id)}</div></div><div class="act"><button class="btn" id="mPw">비밀번호 변경</button></div></div>
  <div class="content"><div class="card" style="max-width:620px"><div id="mErr"></div><form id="mForm"><div class="grid2">
    <div class="fld"><label>이름<i>*</i></label><input name="name" value="${esc(u.name)}" required></div>
    <div class="fld"><label>이메일<i>*</i></label><input name="email" value="${esc(u.email)}" required></div>
    <div class="fld"><label>연락처</label><input name="phone" value="${esc(u.phone)}"></div>
    <div class="fld"><label>회사</label><input name="company" value="${esc(u.company)}"></div>
    <div class="fld"><label>부서</label><input name="dept" value="${esc(u.dept)}"></div>
    <div class="fld"><label>직책</label><input name="title" value="${esc(u.title)}"></div></div>
    <button class="btn pri">저장</button></form></div></div>`;
  $('#mPw').onclick = () => showPwChange(false);
  $('#mForm').onsubmit = async ev => { ev.preventDefault(); try { ME = (await api('updateProfile', formVals($('#mForm')))).user; renderMe(); toast('저장했습니다.'); } catch (e) { $('#mErr').innerHTML = `<div class="err">${esc(e.message)}</div>`; } };
}

/* ============================== 시작 ============================== */
(async function boot() {
  if (!API_URL) return showSetup();
  if (!TOKEN) return showLogin();
  showAuth('<div class="empty">로그인 확인 중…</div>');
  try { ME = (await api('me', {}, { quiet: true })).user; if (ME.mustChange) showPwChange(true); else enterApp(); }
  catch (e) { if (e.code === 'AUTH') { TOKEN = ''; ls.del('int-token'); showLogin('로그인 시간이 지났습니다. 다시 로그인하세요.'); } else showAuth(`<div class="err">${esc(e.message)}</div><button class="btn pri block" onclick="location.reload()">다시 시도</button>${CFG.API_URL ? '' : '<div class="row-between"><span></span><button class="link" id="lSet">서버 주소 변경</button></div>'}`), $('#lSet') && ($('#lSet').onclick = showSetup); }
})();
})();
