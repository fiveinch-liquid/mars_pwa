// マルスシミュレーター PWA の画面。計算は Web Worker の Python（marsapp.webapi）に任せ、ここは入力と表示だけ。
// 画面の流れはデスクトップ版に合わせる。

import * as api from './api.js';
import { renderTicket, ticketCaption } from './ticket.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const SELFTEST = params.has('selftest');
const FINE_POINTER = window.matchMedia('(pointer: fine)').matches;
const HISTORY_KEY = 'mars_pwa_station_history';
const HISTORY_MAX = 20;
const MIN_ROWS = 8;
const NO_DISCOUNT = { child: false, discount: 'none', kind: 'shin', mode: 'single' };
const KINDS = { shin: '身体障害者', chi: '知的障害者', sei: '精神障害者' };
const MODES = { single: '単独', with_carer: '介護者付本人', carer: '介護者' };
const MEMO_PARTS = [
  ['mr_text', '経路入力（MR形端末）'],
  ['me_text', '経路入力（ME形端末）'],
  ['kana_text', 'カナコード入力（ME形端末）'],
  ['auto_text', '経路自動案内（ME形端末は「経路選定」）'],
  ['notes', '注意'],
];
const ROW_KINDS = { line: '在来線', special: '特殊経由線', shinkansen: '新幹線', private: '会社線' };

const state = {
  input: blankInput(),
  passenger: { ...NO_DISCOUNT },
  noCorrection: false,
  active: null,            // 'departure' | 'arrival' | {row, col}（col 0 = 路線, 1 = 接続駅）
  result: null,            // 直前の計算の応答
  snapshot: null,          // 計算したときの入力（結果が古くなったかの判定）
  ready: false,
  busy: false,
  minRows: MIN_ROWS,       // 経由の欄に出す行の数の下限（下の行へ移ると増える）
};

function blankInput() {
  return { departureStation: null, arrivalStation: null, isDepartureSingleStation: false,
    isArrivalSingleStation: false, route: [] };
}

// ------------------------------------------------------------------ 小物

function todayISO() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c !== null && c !== undefined) e.append(c);
  return e;
}

function setStatus(text, kind = '') {
  const s = $('status');
  s.textContent = text || '';
  s.className = 'status' + (kind ? ' ' + kind : '');
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    setStatus('コピーしました。');
  } catch (e) {
    setStatus('コピーできませんでした: ' + e.message, 'error');
  }
}

function downloadText(name, text, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function safeName(s) {
  return (s || '').replace(/[\\/:*?"<>|()（）\s]/g, '');
}

function code(x) {
  return x && typeof x === 'object' ? x.code || null : null;
}

// ------------------------------------------------------------------ 入力履歴（駅）

function loadHistory() {
  try {
    const v = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    return Array.isArray(v) ? v.filter((s) => s && s.code && s.name) : [];
  } catch (e) {
    return [];
  }
}

function saveHistory(station) {
  if (!station || !station.code) return;
  const list = [station, ...loadHistory().filter((s) => s.code !== station.code)].slice(0, HISTORY_MAX);
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
  } catch (e) { /* 保存できなくても続ける */ }
}

// ------------------------------------------------------------------ 経由の行

function rowsShown() {
  const route = state.input.route;
  let last = -1;
  route.forEach((r, i) => { if (r.line || r.transferStation) last = i; });
  return Math.max(state.minRows, last + 2);
}

function ensureRow(i) {
  while (state.input.route.length <= i) state.input.route.push({ line: null, transferStation: null });
}

function trimmedRoute() {
  const rows = state.input.route.map((r) => ({ line: r.line || null, transferStation: r.transferStation || null }));
  while (rows.length && !rows[rows.length - 1].line && !rows[rows.length - 1].transferStation) rows.pop();
  return rows;
}

function currentInput() {
  return { ...state.input, route: trimmedRoute() };
}

function snapshotOf() {
  const i = currentInput();
  return JSON.stringify([code(i.departureStation), code(i.arrivalStation), i.isDepartureSingleStation,
    i.isArrivalSingleStation, i.route.map((r) => [code(r.line), code(r.transferStation)]), state.noCorrection]);
}

function renderRoute() {
  const tbody = $('route').tBodies[0];
  const n = rowsShown();
  ensureRow(n - 1);
  tbody.textContent = '';
  for (let i = 0; i < n; i++) {
    const r = state.input.route[i];
    const tr = el('tr', { 'data-row': i });
    if (state.active && typeof state.active === 'object' && state.active.row === i) tr.classList.add('active');
    tr.append(el('td', { class: 'no', text: String(i + 1) }));
    for (const col of [0, 1]) {
      const value = col === 0 ? r.line : r.transferStation;
      const input = el('input', {
        class: 'cell-input' + (value ? ' set' : ''), autocomplete: 'off', spellcheck: 'false',
        'aria-label': `${i + 1}行目の${col === 0 ? '路線' : '接続駅'}`, 'data-row': i, 'data-col': col,
      });
      input.value = value ? value.name : '';
      bindCell(input, i, col);
      tr.append(el('td', {}, input));
    }
    tr.append(el('td', {}, el('button', {
      type: 'button', class: 'row-del', title: `${i + 1}行目を消す`, text: '×', tabindex: '-1',
      onclick: () => { removeRow(i); },
    })));
    tbody.append(tr);
  }
}

function cellInput(row, col) {
  return $('route').querySelector(`input[data-row="${row}"][data-col="${col}"]`);
}

function focusCell(row, col) {
  ensureRow(row);
  let input = cellInput(row, col);
  if (!input) {
    state.minRows = Math.max(state.minRows, row + 1);
    renderRoute();
    input = cellInput(row, col);
  }
  if (input) input.focus();
}

function focusById(id) {
  if (!id) return;
  if (id === 'departure') $('dep').focus();
  else if (id === 'arrival') $('arr').focus();
  else {
    const m = /^route-(\d+)-(line|station)$/.exec(id);
    if (m) focusCell(Number(m[1]), m[2] === 'line' ? 0 : 1);
  }
}

function removeRow(i) {
  state.input.route.splice(i, 1);
  afterInputChange();
  renderRoute();
}

function insertRow(i) {
  ensureRow(i);
  state.input.route.splice(i, 0, { line: null, transferStation: null });
  afterInputChange();
  renderRoute();
  focusCell(i, 0);
}

// ------------------------------------------------------------------ 候補一覧

const cand = { owner: null, items: [], index: -1, anchor: null, shortcut: false };

function showCandidates(owner, anchor, items, { title = '', shortcut = false } = {}) {
  const ul = $('candidates');
  cand.owner = owner;
  cand.items = items;
  cand.index = -1;
  cand.anchor = anchor;
  cand.shortcut = shortcut;
  ul.textContent = '';
  if (!items.length) {
    ul.hidden = true;
    return;
  }
  if (title) ul.append(el('li', { class: 'head', text: title, role: 'presentation' }));
  items.forEach((item, k) => {
    const key = shortcut ? (k < 26 ? String.fromCharCode(65 + k) : '') : String(k + 1);
    const li = el('li', { class: 'item', role: 'option', 'aria-selected': 'false', 'data-k': k },
      el('span', { class: 'key', text: key ? key + ':' : '' }), item.name || '',
      item.kana ? el('span', { class: 'kana', text: item.kana }) : null);
    li.addEventListener('mousedown', (e) => { e.preventDefault(); pickCandidate(k); });
    ul.append(li);
  });
  const rect = anchor.getBoundingClientRect();
  ul.style.left = `${Math.max(4, rect.left + window.scrollX)}px`;
  ul.style.top = `${rect.bottom + window.scrollY + 2}px`;
  ul.style.minWidth = `${Math.max(rect.width, 180)}px`;
  ul.hidden = false;
}

function closeCandidates() {
  cand.owner = null;
  cand.items = [];
  cand.index = -1;
  $('candidates').hidden = true;
}

function highlight(k) {
  if (!cand.items.length) return;
  cand.index = (k + cand.items.length) % cand.items.length;
  $('candidates').querySelectorAll('li.item').forEach((li) => {
    const on = Number(li.dataset.k) === cand.index;
    li.setAttribute('aria-selected', on ? 'true' : 'false');
    if (on) li.scrollIntoView({ block: 'nearest' });
  });
}

function pickCandidate(k) {
  const item = cand.items[k];
  const owner = cand.owner;
  closeCandidates();
  if (!item || !owner) return;
  if (owner.type === 'station') confirmStation(owner.side, item);
  else if (owner.type === 'route') confirmCell(owner.row, owner.col, item);
}

// ------------------------------------------------------------------ 発駅・着駅

function stationInput(side) {
  return side === 'departure' ? $('dep') : $('arr');
}

function stationKey(side) {
  return side === 'departure' ? 'departureStation' : 'arrivalStation';
}

function renderStations() {
  for (const side of ['departure', 'arrival']) {
    const input = stationInput(side);
    const st = state.input[stationKey(side)];
    if (document.activeElement !== input || !input.dataset.editing) input.value = st ? st.name : '';
    input.classList.toggle('set', Boolean(st));
  }
  $('dep-single').checked = state.input.isDepartureSingleStation;
  $('arr-single').checked = state.input.isArrivalSingleStation;
}

function confirmStation(side, station) {
  state.input[stationKey(side)] = station;
  saveHistory(station);
  const input = stationInput(side);
  delete input.dataset.editing;
  input.value = station.name;
  afterInputChange();
  renderStations();
  refreshCheapest();
  if (side === 'departure') $('arr').focus();
  else focusCell(firstOpenRow(), 0);
}

function firstOpenRow() {
  const route = trimmedRoute();
  return route.length;
}

let searchSeq = 0;

async function searchStationsFor(side, text, exact = false) {
  const seq = ++searchSeq;
  const res = await api.call('searchStations', { text, exact });
  if (seq !== searchSeq) return null;
  return res.items;
}

function showHistory(side) {
  const items = loadHistory();
  const input = stationInput(side);
  showCandidates({ type: 'station', side }, input, items, { title: `履歴駅（${items.length}件）` });
}

function bindStation(side) {
  const input = stationInput(side);
  input.addEventListener('focus', () => {
    state.active = side;
    renderRouteActive();
    if (!input.value && state.ready) showHistory(side);
  });
  input.addEventListener('input', async () => {
    input.dataset.editing = '1';
    const text = input.value.trim();
    if (!text) {
      state.input[stationKey(side)] = null;
      afterInputChange();
      showHistory(side);
      return;
    }
    if (!state.ready) return;
    const items = await searchStationsFor(side, text);
    if (items && document.activeElement === input) {
      showCandidates({ type: 'station', side }, input, items, { title: `候補（${items.length}件）` });
    }
  });
  input.addEventListener('keydown', async (e) => {
    const open = cand.owner && cand.owner.type === 'station' && cand.owner.side === side;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        if (input.value.trim()) input.dispatchEvent(new Event('input'));
        else showHistory(side);
        return;
      }
      highlight(cand.index + (e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (open && cand.index >= 0) { pickCandidate(cand.index); return; }
      const text = input.value.trim();
      if (!text || !state.ready) return;
      const items = await searchStationsFor(side, text);
      if (!items) return;
      if (items.length === 1) confirmStation(side, items[0]);
      else if (items.length) {
        showCandidates({ type: 'station', side }, input, items, { title: `候補（${items.length}件）` });
        highlight(0);
      } else setStatus(`「${text}」に当たる駅がありません。`, 'error');
    } else if (e.key === 'Tab' && !e.shiftKey && input.dataset.editing && input.value.trim() && state.ready) {
      // Tab は完全一致で確定（元のアプリと同じ）
      const text = input.value.trim();
      const items = await searchStationsFor(side, text, true);
      if (items && items.length === 1) {
        state.input[stationKey(side)] = items[0];
        saveHistory(items[0]);
        delete input.dataset.editing;
        afterInputChange();
        renderStations();
        refreshCheapest();
      }
    } else if (e.key === 'Escape') {
      closeCandidates();
      delete input.dataset.editing;
      renderStations();
    }
  });
  input.addEventListener('blur', () => {
    setTimeout(() => {
      if (document.activeElement === input) return;
      if (cand.owner && cand.owner.type === 'station' && cand.owner.side === side) closeCandidates();
      delete input.dataset.editing;
      renderStations();
    }, 120);
  });
}

// ------------------------------------------------------------------ 経由の欄

function renderRouteActive() {
  $('route').querySelectorAll('tbody tr').forEach((tr) => {
    tr.classList.toggle('active', Boolean(state.active && typeof state.active === 'object'
      && state.active.row === Number(tr.dataset.row)));
  });
}

async function suggestFor(row, col, input) {
  if (!state.ready) return;
  const res = await api.call('suggest', { input: currentInput(), row, col });
  if (document.activeElement !== input || input.value) return;
  const kind = col === 0 ? '路線' : '接続駅';
  showCandidates({ type: 'route', row, col }, input, res.items,
    { title: `${row + 1}行目の${kind}の候補（${res.items.length}件）Shift+英字で選択`, shortcut: true });
}

function bindCell(input, row, col) {
  input.addEventListener('focus', () => {
    state.active = { row, col };
    renderRouteActive();
    if (!input.value) suggestFor(row, col, input);
  });
  input.addEventListener('input', async () => {
    input.dataset.editing = '1';
    const text = input.value.trim();
    if (!text) {
      suggestFor(row, col, input);
      return;
    }
    if (!state.ready) return;
    const seq = ++searchSeq;
    const res = await api.call('searchRoute', { input: currentInput(), row, col, text });
    if (seq !== searchSeq || document.activeElement !== input) return;
    showCandidates({ type: 'route', row, col }, input, res.items, { title: `候補（${res.items.length}件）` });
  });
  input.addEventListener('keydown', (e) => {
    const open = cand.owner && cand.owner.type === 'route' && cand.owner.row === row && cand.owner.col === col;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (open) {
        e.preventDefault();
        highlight(cand.index + (e.key === 'ArrowDown' ? 1 : -1));
      } else if (!input.dataset.editing) {
        e.preventDefault();
        focusCell(Math.max(0, row + (e.key === 'ArrowDown' ? 1 : -1)), col);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const text = input.value.trim();
      if (open && cand.index >= 0) pickCandidate(cand.index);
      else if (input.dataset.editing && text) searchAndConfirm(row, col, text, false, input);
      else if (input.dataset.editing) {
        // 文字を消して Enter: 欄を空にする
        delete input.dataset.editing;
        ensureRow(row);
        state.input.route[row][col === 0 ? 'line' : 'transferStation'] = null;
        afterInputChange();
        renderRoute();
        focusCell(row, col);
      } else calculate();                     // 入力していない欄の Enter は計算開始（元のアプリと同じ）
    } else if (e.key === 'Tab' && !e.shiftKey && input.dataset.editing && input.value.trim()) {
      // Tab は完全一致で確定（前の行につながらない路線も入れられる。元のアプリと同じ）
      e.preventDefault();
      searchAndConfirm(row, col, input.value.trim(), true, input);
    } else if (e.shiftKey && open && cand.shortcut && /^[A-Z]$/i.test(e.key) && !input.value) {
      e.preventDefault();
      const k = e.key.toUpperCase().charCodeAt(0) - 65;
      if (k < cand.items.length) pickCandidate(k);
    } else if (e.key === 'Escape') {
      closeCandidates();
      delete input.dataset.editing;
      renderRoute();
      focusCell(row, col);
    } else if (e.key === 'Backspace' && !input.value) {
      const r = state.input.route[row] || {};
      if (!r.line && !r.transferStation) {
        e.preventDefault();
        removeRow(row);
        focusCell(Math.max(0, row - 1), col);
      }
    } else if (e.key === 'Delete' && !input.dataset.editing) {
      e.preventDefault();
      ensureRow(row);
      state.input.route[row][col === 0 ? 'line' : 'transferStation'] = null;
      afterInputChange();
      renderRoute();
      focusCell(row, col);
    }
  });
  input.addEventListener('blur', () => {
    setTimeout(() => {
      if (document.activeElement === input) return;
      if (cand.owner && cand.owner.type === 'route' && cand.owner.row === row && cand.owner.col === col) closeCandidates();
      if (input.dataset.editing) {
        delete input.dataset.editing;
        const r = state.input.route[row] || {};
        const v = col === 0 ? r.line : r.transferStation;
        if (!input.value.trim() && v) {
          state.input.route[row][col === 0 ? 'line' : 'transferStation'] = null;
          afterInputChange();
        }
        renderRoute();
      }
    }, 120);
  });
}

async function searchAndConfirm(row, col, text, exact, input) {
  if (!state.ready) return;
  const seq = ++searchSeq;
  const res = await api.call('searchRoute', { input: currentInput(), row, col, text, exact });
  if (seq !== searchSeq) return;
  if (res.items.length === 1) {
    delete input.dataset.editing;
    closeCandidates();
    confirmCell(row, col, res.items[0]);
  } else if (res.items.length) {
    showCandidates({ type: 'route', row, col }, input, res.items, { title: `候補（${res.items.length}件）` });
    highlight(0);
  } else {
    setStatus(col === 0 ? '該当する路線がありません' : '該当する駅がありません', 'error');
  }
}

function confirmCell(row, col, item) {
  ensureRow(row);
  state.input.route[row][col === 0 ? 'line' : 'transferStation'] = item;
  afterInputChange();
  renderRoute();
  focusCell(row + 1, col);          // 次の行の同じ列へ（元のアプリと同じ）
}

// ------------------------------------------------------------------ 旅客・割引・補正禁止

function passengerText(p) {
  const base = p.child ? '小児1人' : '大人1人';
  if (p.discount === 'student') return `${base}・学割`;
  if (p.discount === 'disability') return `${base}・${KINDS[p.kind]}割引（${MODES[p.mode]}）`;
  return base;
}

function renderPassenger() {
  const p = state.passenger;
  $('child').setAttribute('aria-pressed', String(p.child));
  $('student').setAttribute('aria-pressed', String(p.discount === 'student'));
  $('disability').setAttribute('aria-pressed', String(p.discount === 'disability'));
  $('passenger-label').textContent = `旅客: ${passengerText(p)}`;
  $('no-correction').checked = state.noCorrection;
}

async function setPassenger(patch) {
  state.passenger = { ...state.passenger, ...patch };
  renderPassenger();
  if (state.result && state.ready) {
    try {
      const res = await api.call('passenger', { passenger: state.passenger, today: todayISO() });
      Object.assign(state.result, { face: res.face, rows: res.rows, discount: res.discount, memo: res.memo,
        memoError: res.memoError, passengerLabel: res.passengerLabel });
      renderResult(state.result);
    } catch (e) {
      setStatus(e.message, 'error');
    }
  }
}

function openDisability() {
  const dlg = $('disability-dialog');
  const form = dlg.querySelector('form');
  form.kind.value = state.passenger.kind;
  form.mode.value = state.passenger.mode;
  dlg.returnValue = '';
  dlg.onclose = () => {
    const v = dlg.returnValue;
    if (v === 'set') setPassenger({ discount: 'disability', kind: form.kind.value, mode: form.mode.value });
    else if (v === 'clear' && state.passenger.discount === 'disability') setPassenger({ discount: 'none' });
    else renderPassenger();
  };
  dlg.showModal();
}

function setNoCorrection(on) {
  state.noCorrection = Boolean(on);
  renderPassenger();
  afterInputChange();
}

// ------------------------------------------------------------------ 入力が変わったとき

function afterInputChange() {
  const stale = state.snapshot !== null && state.snapshot !== snapshotOf();
  $('stale').hidden = !stale;
}

let cheapestSeq = 0;

async function refreshCheapest() {
  const btn = $('cheapest');
  if (!state.ready || !state.input.departureStation || !state.input.arrivalStation) {
    btn.disabled = true;
    return;
  }
  const seq = ++cheapestSeq;
  try {
    const res = await api.call('status', { input: currentInput() });
    if (seq === cheapestSeq) btn.disabled = !res.cheapestAvailable;
  } catch (e) {
    btn.disabled = true;
  }
}

function setInput(inp) {
  state.input = {
    departureStation: inp.departureStation || null, arrivalStation: inp.arrivalStation || null,
    isDepartureSingleStation: Boolean(inp.isDepartureSingleStation),
    isArrivalSingleStation: Boolean(inp.isArrivalSingleStation),
    route: (inp.route || []).map((r) => ({ line: r.line || null, transferStation: r.transferStation || null })),
  };
  for (const side of ['departure', 'arrival']) delete stationInput(side).dataset.editing;
  renderStations();
  renderRoute();
  refreshCheapest();
}

// ------------------------------------------------------------------ 計算

let askQuery = askQueryWithDialog;

function askQueryWithDialog(q) {
  return new Promise((resolve) => {
    const dlg = $('query-dialog');
    $('query-title').textContent = q.message || '選択してください';
    const kind = q.targetType === 'LINE' ? '路線' : '接続駅';
    $('query-detail').textContent = `経由の ${(q.targetIndex || 0) + 1} 行目の${kind}を選んでください。`;
    $('query-preview').textContent = q.preview || '';
    const list = $('query-list');
    list.textContent = '';
    let chosen = null;
    q.candidates.forEach((c, k) => {
      list.append(el('li', {}, el('button', {
        type: 'button', 'data-k': k,
        onclick: () => { chosen = c.code; dlg.close('ok'); },
      }, el('span', { class: 'key', text: k < 9 ? `${k + 1}:` : '' }), c.name || '')));
    });
    dlg.onkeydown = (e) => {
      const n = Number(e.key);
      if (n >= 1 && n <= Math.min(9, q.candidates.length)) {
        e.preventDefault();
        chosen = q.candidates[n - 1].code;
        dlg.close('ok');
      }
    };
    dlg.onclose = () => resolve(chosen);
    dlg.showModal();
    const first = list.querySelector('button');
    if (first) first.focus();
  });
}

async function runFlow(first) {
  if (!state.ready || state.busy) return null;
  state.busy = true;
  closeCandidates();
  document.body.classList.add('busy');
  try {
    let res = await first();
    const answers = [];
    while (res.kind === 'query') {
      setInput(res.input);
      setStatus(res.message, 'query');
      const choice = await askQuery(res);
      if (!choice) {
        setStatus(`${res.message}（選択を取り消しました）`);
        return null;
      }
      answers.push(choice);
      res = await api.call('calculate', { input: res.request || currentInputAtStart, answers,
        noCorrection: state.noCorrection, passenger: state.passenger, today: todayISO() });
    }
    if (res.kind === 'routeError') {
      setInput(res.input);
      setStatus(res.message, 'error');
      if (res.face) {
        // 経由の入力の誤り: 計算のエラーとして表示（デスクトップ版と同じ）
        state.result = res;
        renderResult(res);
      }
      state.snapshot = snapshotOf();
      afterInputChange();
      if (FINE_POINTER) focusById(res.activeInputId);
      return res;
    }
    showResult(res);
    return res;
  } catch (e) {
    setStatus(e.message, 'error');
    console.error(e.response || e);
    return null;
  } finally {
    state.busy = false;
    document.body.classList.remove('busy');
  }
}

let currentInputAtStart = null;

function calculate() {
  currentInputAtStart = currentInput();
  const req = { input: currentInputAtStart, answers: [], noCorrection: state.noCorrection,
    passenger: state.passenger, today: todayISO() };
  return runFlow(() => api.call('calculate', req));
}

function cheapest() {
  if ($('cheapest').disabled) return null;
  currentInputAtStart = currentInput();
  return runFlow(() => api.call('cheapest', { input: currentInputAtStart, noCorrection: state.noCorrection,
    passenger: state.passenger, today: todayISO() }));
}

function recalcSuburban() {
  return runFlow(() => api.call('recalcSuburban', { noCorrection: state.noCorrection, passenger: state.passenger,
    today: todayISO() }));
}

function showResult(res) {
  state.result = res;
  setInput(res.input);
  setStatus(res.statusMessage || '', res.status === 'SUCCESS' ? '' : 'error');
  state.snapshot = snapshotOf();
  afterInputChange();
  renderResult(res);
  if (FINE_POINTER) focusById(res.activeInputId);
}

function renderResult(res) {
  const t = $('ticket');
  t.textContent = '';
  t.append(renderTicket(res.face));
  $('caption').textContent = ticketCaption(res.face) || '';
  renderChecks(res.rows || []);
  $('result-text').textContent = res.text || '';
  $('suburban').hidden = !res.suburbanCheapest;
  renderMemo(res.memo, res.memoError);
}

function renderChecks(rows) {
  const box = $('checks');
  box.textContent = '';
  for (const row of rows) {
    const head = [el('span', { class: 'item', text: row.item }), el('span', { class: `st ${row.status}`, text: row.status }),
      el('span', { class: 'value', text: row.value })];
    if (row.children && row.children.length) {
      const d = el('details', { class: 'check', open: row.expand ? true : undefined }, el('summary', {}, ...head));
      const ul = el('ul');
      for (const c of row.children) ul.append(el('li', { class: c.status || '', text: c.text }));
      d.append(ul);
      box.append(d);
    } else {
      box.append(el('div', { class: 'check' }, el('div', { class: 'row' }, ...head)));
    }
  }
}

function partText(memo, key) {
  const v = memo ? memo[key] : null;
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.map((x) => `・${x}`).join('\n');
  return String(v);
}

function renderMemo(memo, error) {
  $('memo-head').textContent = memo && memo.title ? `${memo.title}　${memo.section || ''}` : '窓口入力メモ';
  let status = '';
  if (error) status = error;
  else if (memo && !memo.ok) status = '窓口入力メモを作れません: ' + partText(memo, 'notes').replace(/^・/, '');
  else if (!memo) status = '計算すると、みどりの窓口でマルス端末に入力する内容をここに出します。';
  $('memo-status').textContent = status;
  const parts = $('memo-parts');
  parts.textContent = '';
  for (const [key, label] of MEMO_PARTS) {
    const text = partText(memo, key);
    const copy = el('button', { type: 'button', text: 'コピー', disabled: !text, onclick: () => copyText(text) });
    parts.append(el('div', { class: 'memo-part' },
      el('div', { class: 'memo-part-head' }, el('h3', { class: 'memo-title', text: `■ ${label}` }), copy),
      el('pre', { class: 'memo-box', 'data-part': key, text })));
  }
  const tbody = $('memo-rows').tBodies[0];
  tbody.textContent = '';
  for (const r of (memo && memo.rows) || []) {
    const j = r.junction ? (r.obvious ? `（${r.junction}）` : r.junction) : '';
    tbody.append(el('tr', {}, el('td', { text: ROW_KINDS[r.kind] || r.kind || '' }), el('td', { text: r.name || '' }),
      el('td', { text: r.kana || '' }), el('td', { text: j })));
  }
  $('copy-memo').disabled = !(memo && memo.text);
}

// ------------------------------------------------------------------ ボタン

function reverse() {
  closeCandidates();
  if (!state.ready) return;
  api.call('reverse', { input: currentInput() }).then((res) => {
    setInput(res.input);
    afterInputChange();
  }).catch((e) => setStatus(e.message, 'error'));
}

function clearRoute() {
  if (!trimmedRoute().length) return;
  if (!SELFTEST && !window.confirm('経由をすべて消去しますか？')) return;
  state.input.route = [];
  afterInputChange();
  renderRoute();
  focusCell(0, 0);
}

function clearAll() {
  closeCandidates();
  state.input = blankInput();
  state.passenger = { ...NO_DISCOUNT };
  state.noCorrection = false;
  state.result = null;
  state.snapshot = null;
  state.minRows = MIN_ROWS;
  renderStations();
  renderRoute();
  renderPassenger();
  $('ticket').textContent = '';
  $('ticket').append(renderTicket({ state: 'empty', width_mm: 85, message: '計算開始で、ここに券面の見本を表示します。', caption: '' }));
  $('caption').textContent = '';
  $('checks').textContent = '';
  $('result-text').textContent = '';
  $('suburban').hidden = true;
  $('stale').hidden = true;
  renderMemo(null, null);
  setStatus('');
  refreshCheapest();
  if (FINE_POINTER) $('dep').focus();
}

function activeRow() {
  return state.active && typeof state.active === 'object' ? state.active.row : null;
}

async function saveSettings() {
  if (!state.ready) return null;
  try {
    const res = await api.call('exportSettings', { input: currentInput(), noCorrection: state.noCorrection,
      passenger: state.passenger });
    const i = state.input;
    const base = [i.departureStation, i.arrivalStation].filter(Boolean).map((s) => safeName(s.name)).join('-') || 'marsapp';
    const text = JSON.stringify(res.settings, null, 1) + '\n';
    if (!SELFTEST) downloadText(`${base}.json`, text);
    setStatus(`設定を保存しました: ${base}.json`);
    return res.settings;
  } catch (e) {
    setStatus('設定を保存できません: ' + e.message, 'error');
    return null;
  }
}

async function loadSettingsData(data, name = '') {
  try {
    const res = await api.call('importSettings', { settings: data });
    state.passenger = { ...NO_DISCOUNT, ...res.passenger };
    state.noCorrection = Boolean(res.noCorrection);
    renderPassenger();
    setInput(res.input);
    state.result = null;
    state.snapshot = null;
    afterInputChange();
    let out = null;
    if (state.input.departureStation && state.input.arrivalStation) out = await calculate();
    if (!$('status').textContent) setStatus(`設定を読み込みました${name ? ': ' + name : ''}`);
    return out;
  } catch (e) {
    setStatus('設定を読み込めません: ' + e.message, 'error');
    return null;
  }
}

async function openSettingsFile(file) {
  if (!file) return;
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch (e) {
    setStatus('設定を読み込めません: JSON として読めません。', 'error');
    return;
  }
  await loadSettingsData(data, file.name);
}

async function showJson() {
  try {
    const res = await api.call('json');
    $('json-text').textContent = res.text;
    $('json-dialog').showModal();
  } catch (e) {
    setStatus(e.message, 'error');
  }
}

function selectTab(which) {
  const memo = which === 'memo';
  $('tab-text').setAttribute('aria-selected', String(!memo));
  $('tab-memo').setAttribute('aria-selected', String(memo));
  $('panel-text').hidden = memo;
  $('panel-memo').hidden = !memo;
}

function bindButtons() {
  bindStation('departure');
  bindStation('arrival');
  $('dep-single').addEventListener('change', (e) => { state.input.isDepartureSingleStation = e.target.checked; afterInputChange(); refreshCheapest(); });
  $('arr-single').addEventListener('change', (e) => { state.input.isArrivalSingleStation = e.target.checked; afterInputChange(); refreshCheapest(); });
  $('swap').addEventListener('click', reverse);
  $('child').addEventListener('click', () => setPassenger({ child: !state.passenger.child }));
  $('student').addEventListener('click', () => setPassenger({ discount: state.passenger.discount === 'student' ? 'none' : 'student' }));
  $('disability').addEventListener('click', openDisability);
  $('no-correction').addEventListener('change', (e) => setNoCorrection(e.target.checked));
  $('add-row').addEventListener('click', () => { const n = trimmedRoute().length; ensureRow(n); renderRoute(); focusCell(n, 0); });
  $('insert-row').addEventListener('click', () => { const r = activeRow(); if (r !== null) insertRow(r); });
  $('remove-row').addEventListener('click', () => { const r = activeRow(); if (r !== null) { removeRow(r); focusCell(r, 0); } });
  $('clear-route').addEventListener('click', clearRoute);
  $('calc').addEventListener('click', calculate);
  $('cheapest').addEventListener('click', cheapest);
  $('clear-all').addEventListener('click', clearAll);
  $('suburban').addEventListener('click', recalcSuburban);
  $('save-settings').addEventListener('click', saveSettings);
  $('open-settings').addEventListener('click', () => $('settings-file').click());
  $('settings-file').addEventListener('change', (e) => { openSettingsFile(e.target.files[0]); e.target.value = ''; });
  $('copy-text').addEventListener('click', () => copyText($('result-text').textContent));
  $('show-json').addEventListener('click', showJson);
  $('copy-json').addEventListener('click', () => copyText($('json-text').textContent));
  $('download-json').addEventListener('click', () => downloadText('marsapp-result.json', $('json-text').textContent));
  $('copy-memo').addEventListener('click', () => copyText(state.result && state.result.memo ? state.result.memo.text : ''));
  $('tab-text').addEventListener('click', () => selectTab('text'));
  $('tab-memo').addEventListener('click', () => selectTab('memo'));
  window.addEventListener('resize', closeCandidates);
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.key === 'Enter') { e.preventDefault(); calculate(); }
    else if (ctrl && (e.key === 's' || e.key === 'S')) { e.preventDefault(); saveSettings(); }
    else if (ctrl && (e.key === 'o' || e.key === 'O')) { e.preventDefault(); $('settings-file').click(); }
    else if (e.key === 'F2' && (state.active === 'departure' || state.active === 'arrival')) { e.preventDefault(); showHistory(state.active); }
    else if (e.key === 'F3') { e.preventDefault(); clearRoute(); }
    else if (e.key === 'F4') { e.preventDefault(); reverse(); }
    else if (e.key === 'F5') { e.preventDefault(); cheapest(); }
    else if (e.key === 'F6' && (state.active === 'departure' || state.active === 'arrival')) {
      e.preventDefault();
      const key = state.active === 'departure' ? 'isDepartureSingleStation' : 'isArrivalSingleStation';
      state.input[key] = !state.input[key];
      renderStations();
      afterInputChange();
    }
    else if (e.key === 'F7') { e.preventDefault(); const r = activeRow(); if (r !== null) insertRow(r); }
    else if (e.key === 'F8') { e.preventDefault(); const r = activeRow(); if (r !== null) { removeRow(r); focusCell(r, 0); } }
    else if (e.key === 'F9') { e.preventDefault(); setNoCorrection(!state.noCorrection); }
  });
}

// ------------------------------------------------------------------ Service Worker（オフライン・更新）

const UPDATE_CHECK_MS = 60 * 60 * 1000;      // 開いたままでも1時間ごとに新しい版を確かめる

// 待っている（新しい）Service Worker の版を聞く。答えがなければ null
function askVersion(worker) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 3000);
    channel.port1.onmessage = (e) => { clearTimeout(timer); resolve(e.data && e.data.version); };
    worker.postMessage({ type: 'version' }, [channel.port2]);
  });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || SELFTEST || params.has('nosw') || location.protocol === 'file:') return;
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    // サイトの公開はタグ（v1.00 など）を出したときだけなので、ここに来るのは新しいタグを出したとき
    const offer = async () => {
      const waiting = reg.waiting;
      if (!waiting || !navigator.serviceWorker.controller) return;
      const version = await askVersion(waiting);
      $('update-text').textContent = version ? `新しい版（${version}）があります。` : '新しい版があります。';
      $('update').hidden = false;
      $('update-button').onclick = () => (reg.waiting || waiting).postMessage('skipWaiting');
    };
    offer();
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      if (w) w.addEventListener('statechange', () => { if (w.state === 'installed') offer(); });
    });
    // ホーム画面のアプリは開いたままのことが多いので、表に出たときと1時間ごとに新しい版を確かめる
    const check = () => reg.update().catch(() => {});
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    setInterval(check, UPDATE_CHECK_MS);
  }).catch((e) => console.warn('Service Worker を登録できません', e));
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    location.reload();
  });
}

// ------------------------------------------------------------------ 起動

async function boot() {
  bindButtons();
  renderStations();
  renderRoute();
  renderPassenger();
  clearAll();
  $('cheapest').disabled = true;
  registerServiceWorker();
  fetch('build.json').then((r) => (r.ok ? r.json() : null)).then((b) => {
    if (!b) return;
    $('app-version').textContent = b.version || '';
    $('build-info').textContent = `${b.version || ''} ビルド ${b.build}・Pyodide ${b.pyodide}`.trim();
  }).catch(() => {});
  const bootEl = $('boot');
  api.onProgress((text) => { bootEl.textContent = text; });
  try {
    const t0 = performance.now();
    const ready = await api.start();
    state.ready = true;
    bootEl.textContent = `準備ができました（駅 ${ready.info.stations}・路線 ${ready.info.lines}、${((performance.now() - t0) / 1000).toFixed(1)}秒）`;
    refreshCheapest();
    if (FINE_POINTER && !SELFTEST) $('dep').focus();
    if (SELFTEST) await selftest();
  } catch (e) {
    bootEl.textContent = '起動できません: ' + e.message;
    bootEl.classList.add('error');
    if (SELFTEST) document.title = 'SELFTEST FAIL boot';
  }
}

// ------------------------------------------------------------------ 自己テスト（?selftest。ヘッドレスのブラウザで確かめる）

async function selftest() {
  const log = [];
  const ok = (cond, what) => { log.push(`${cond ? 'OK ' : 'NG '} ${what}`); return cond; };
  const station = async (name) => (await api.call('searchStations', { text: name, exact: true })).items[0];
  const line = async (name, inp, row) => (await api.call('searchRoute', { input: inp, row, col: 0, text: name, exact: true }))
    .items.find((x) => x.name === name);
  try {
    // 1. 足利→東京（精神障害者割引・単独）: ￥1,040、健割、（幹）
    clearAll();
    const inp = { ...blankInput(), departureStation: await station('足利'), arrivalStation: await station('東京'), route: [] };
    for (const [ln, st] of [['両毛', '小山'], ['東北', '大宮'], ['東北新幹線', null]]) {
      inp.route.push({ line: await line(ln, inp, inp.route.length), transferStation: st ? await station(st) : null });
    }
    setInput(inp);
    await setPassenger({ discount: 'disability', kind: 'sei', mode: 'single' });
    let res = await calculate();
    ok(res && res.status === 'SUCCESS', '足利→東京 計算');
    ok(res && res.face.fare === '￥1,040' && res.face.stamp && res.face.stamp.box === '健割', '足利→東京 ￥1,040・健割');
    ok($('ticket').querySelector('svg') !== null, '券面の見本（SVG）');
    ok(res && res.memo && res.memo.auto && res.memo.auto.via.join() === '大宮', '経路自動案内 経由駅 大宮');
    // 2. 問い合わせ（新宿→千葉 中央東・総武 → 経由を選択 → 総武２）
    clearAll();
    const q = { ...blankInput(), departureStation: await station('新宿'), arrivalStation: await station('千葉'), route: [] };
    q.route.push({ line: await line('中央東', q, 0), transferStation: null });
    q.route.push({ line: await line('総武', q, 1), transferStation: null });
    setInput(q);
    const asked = [];
    askQuery = async (query) => { asked.push(query.message); return query.candidates.find((c) => c.name === '総武２').code; };
    res = await calculate();
    askQuery = askQueryWithDialog;
    ok(asked.join() === '経由を選択', '問い合わせ「経由を選択」');
    ok(res && res.status === 'SUCCESS' && state.input.route[1].transferStation.name === '錦糸町', '新宿→千葉 補完（錦糸町）');
    // 3. 幹在識別記号（東京→彦根 新幹線・米原・東海道）
    clearAll();
    const h = { ...blankInput(), departureStation: await station('東京'), arrivalStation: await station('彦根'), route: [] };
    h.route.push({ line: await line('新幹線', h, 0), transferStation: await station('米原') });
    h.route.push({ line: await line('東海道', h, 1), transferStation: null });
    setInput(h);
    res = await calculate();
    ok(res && res.face.kanzai_marks === '■■■■□□□□・・・・', '幹在識別記号 ■■■■□□□□・・・・');
    ok($('ticket').textContent.includes('■'), '券面に ■');
    // 4. 設定の保存・読み出し
    await setPassenger({ child: true });
    setNoCorrection(true);
    const saved = await saveSettings();
    clearAll();
    res = await loadSettingsData(saved, 'selftest.json');
    ok(state.passenger.child && state.noCorrection && res && res.status === 'SUCCESS', '設定の保存・読み出し');
    ok(res && res.face.child_mark === true, '読み出し後の計算（小児）');
    // 5. エラー（発駅なし）
    clearAll();
    res = await calculate();
    ok(res && res.kind === 'routeError' && $('status').textContent === '発駅を入力してください。', '発駅なしのエラー');
  } catch (e) {
    log.push('NG 例外: ' + (e.stack || e.message));
  }
  const pass = log.every((l) => l.startsWith('OK'));
  const out = $('selftest');
  out.hidden = false;
  out.textContent = log.join('\n');
  document.title = pass ? 'SELFTEST OK' : 'SELFTEST FAIL';
}

if (SELFTEST || params.has('hooks')) {
  window.marsTest = { loadSettingsData, calculate, setPassenger, selectTab, state };
}

boot();
