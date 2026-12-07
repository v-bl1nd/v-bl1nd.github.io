import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

const supabaseUrl = 'https://mjbrglbpnyyenqjldkju.supabase.co';
const supabaseKey = 'sb_publishable_4gTA83E3WwxLcA0IqIQokA_qFALxpta';
const supabase = createClient(supabaseUrl, supabaseKey);

const CATS = [
  'Еда на улице', 'Обеды на работе', 'Одежда', 'Детское', 'Подарки',
  'Средства для ухода', 'Услуги по уходу', 'Развлечения', 'В дом',
  'Еда/Химия', 'Транспорт', 'Машина', 'Займы', 'Сервисы/Подписки', 'Иные списания'
];

const CAT_COLORS = {
  'Еда на улице': '#f97316', 'Обеды на работе': '#ca8a04', 'Одежда': '#a855f7',
  'Детское': '#ec4899', 'Подарки': '#ef4444', 'Средства для ухода': '#06b6d4',
  'Услуги по уходу': '#14b8a6', 'Развлечения': '#6366f1', 'В дом': '#16a34a',
  'Еда/Химия': '#65a30d', 'Транспорт': '#0284c7', 'Машина': '#be123c',
  'Займы': '#78716c', 'Сервисы/Подписки': '#3b82f6', 'Иные списания': '#64748b'
};

const $ = s => document.querySelector(s);
const nf = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const pctFmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const money = n => nf.format(Math.round(n * 100) / 100) + ' ₽';

const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayISO = () => iso(new Date());
const parseISO = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const diffDays = (a, b) => Math.round((parseISO(b) - parseISO(a)) / 86400000);

const fmtDay = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' });
const fmtWd = new Intl.DateTimeFormat('ru-RU', { weekday: 'short' });
function dayLabel(key) {
  const d = parseISO(key);
  const label = `${fmtDay.format(d)}, ${fmtWd.format(d)}`;
  return key === todayISO() ? `Сегодня · ${label}` : label;
}

let state = { amount: '', salaryDate: '', savings: 0, days: {}, saved: {}, covered: {}, deducted: {}, finished: {}, calc: null };
let currentUser = null;
let realtimeChannel = null;
let saveMainTimer = null;
let isApplyingRemote = false;

let editingDay = null;
let editBackup = null;

function recalc() {
  const raw = state.amount === '' ? NaN : parseFloat(state.amount);
  const amount = Number.isFinite(raw) && raw >= 0 ? raw : null;
  let days = null;
  if (state.salaryDate) {
    const d = diffDays(todayISO(), state.salaryDate);
    if (d >= 0) days = d + 1;
  }
  if (amount !== null && days !== null) {
    state.calc = { perDay: amount / days, days, baseAmount: amount, salaryDate: state.salaryDate };
  } else {
    state.calc = null;
  }
  if (!isApplyingRemote) saveMain();
}

const sumOf = list => list.reduce((s, x) => s + x.amount, 0);
const keysSorted = () => Object.keys(state.days).sort();

function currentDaysLeft() {
  if (!state.salaryDate) return null;
  const d = diffDays(todayISO(), state.salaryDate);
  return d >= 0 ? d + 1 : null;
}

// Вычисляет бюджет на конкретный день (с учетом оставшихся дней до зарплаты)
function getPdForDay(key) {
  if (state.finished[key] && Number.isFinite(state.finished[key].pd)) return state.finished[key].pd;
  if (!state.calc) return null;
  const daysForDay = diffDays(key, state.salaryDate) + 1;
  if (daysForDay <= 0) return null;
  return state.calc.baseAmount / daysForDay;
}

// Откатывает завершение дня (возвращает бюджет и накопления)
function rollbackDay(key) {
  const fin = state.finished[key];
  if (!fin) return null;
  if (state.calc) {
    state.calc.baseAmount = Math.max(0, state.calc.baseAmount + (fin.baseDelta || 0));
    state.calc.days = Math.max(1, (state.calc.days || 0) + (fin.daysDelta || 1));
    state.calc.perDay = state.calc.baseAmount / state.calc.days;
    state.amount = String(Math.round(state.calc.baseAmount * 100) / 100);
  }
  state.savings = Math.max(0, (state.savings || 0) - (fin.savingsDelta || 0));
  delete state.saved[key];
  delete state.covered[key];
  delete state.deducted[key];
  delete state.finished[key];
  return fin;
}

// Завершает день, фиксируя его бюджет и распределяя перерасход/экономию
function finalizeDay(key, isAuto = false, fixedPd = null) {
  const list = state.days[key] || [];
  const total = sumOf(list);
  let pd = fixedPd !== null ? fixedPd : getPdForDay(key);
  if (pd === null) return;

  const overage = total - pd;
  const available = state.savings || 0;
  let status, baseDelta, savingsDelta;

  if (overage <= 0) {
    state.savings = available + (-overage); state.saved[key] = -overage;
    baseDelta = pd; savingsDelta = -overage; status = 'saved';
  } else if (available >= overage) {
    state.savings = available - overage; state.covered[key] = overage;
    baseDelta = pd; savingsDelta = -overage; status = 'covered';
  } else {
    state.savings = 0; state.deducted[key] = overage;
    baseDelta = pd + (overage - available); savingsDelta = -available; status = 'deducted';
  }
  
  if (state.calc) {
    state.calc.baseAmount = Math.max(0, state.calc.baseAmount - baseDelta);
    state.calc.days = Math.max(1, (state.calc.days || 1) - 1);
    state.calc.perDay = state.calc.baseAmount / state.calc.days;
    state.amount = String(Math.round(state.calc.baseAmount * 100) / 100);
  }
  
  state.finished[key] = { status, pd, baseDelta, savingsDelta, daysDelta: 1, auto: isAuto };
}

function updateStats() {
  const daysLeft = currentDaysLeft();
  const pd = state.calc ? state.calc.perDay : null;
  $('#stDays').textContent = daysLeft !== null ? daysLeft : '—';
  $('#stPerDay').textContent = pd !== null ? money(pd) : '—';
  const todaySpent = sumOf(state.days[todayISO()] || []);
  const tEl = $('#stToday');
  tEl.textContent = money(todaySpent);
  tEl.classList.remove('ok', 'bad');
  if (pd !== null) {
    if (todaySpent > pd) tEl.classList.add('bad');
    else tEl.classList.add('ok');
  }
  $('#stSaved').textContent = money(state.savings || 0);
}

/* ---------- Сохранение в Supabase ---------- */
async function saveMain(immediate = false) {
  if (!currentUser) return;
  
  clearTimeout(saveMainTimer);
  const doSave = async () => {
    const { error } = await supabase.from('profiles').upsert({
      id: currentUser.id,
      amount: state.amount,
      salary_date: state.salaryDate,
      savings: state.savings,
      updated_at: new Date().toISOString()
    });
    if (error) {
      console.error('Ошибка сохранения настроек:', error);
      alert('Ошибка сохранения настроек: ' + error.message);
    }
  };

  if (immediate) {
    await doSave();
  } else {
    saveMainTimer = setTimeout(doSave, 300);
  }
}

async function saveDay(key) {
  if (!currentUser) {
    alert('Ошибка: вы не авторизованы. Попробуйте обновить страницу.');
    return;
  }
  
  const list = state.days[key] || [];
  const fin = state.finished[key] || null;
  const sv = state.saved[key] !== undefined ? state.saved[key] : null;
  const cv = state.covered[key] !== undefined ? state.covered[key] : null;
  const dd = state.deducted[key] !== undefined ? state.deducted[key] : null;

  if (list.length === 0 && !fin && sv === null && cv === null && dd === null) {
    const { error } = await supabase.from('days').delete().eq('user_id', currentUser.id).eq('date_key', key);
    if (error && error.code !== 'PGRST116') {
      console.error('Ошибка удаления пустого дня:', error);
      alert('Ошибка удаления дня: ' + error.message);
    }
    return;
  }

  const { error } = await supabase.from('days').upsert({
    user_id: currentUser.id,
    date_key: key,
    expenses: list,
    finished: fin,
    saved: sv,
    covered: cv,
    deducted: dd,
    updated_at: new Date().toISOString()
  }, { onConflict: 'user_id,date_key' }).select();

  if (error) {
    console.error('Ошибка сохранения дня:', error);
    alert(`Ошибка сохранения дня:\n${error.message}\nКод: ${error.code}\nДетали: ${error.details}`);
  }
}

async function deleteDay(key) {
  if (editingDay === key) { editingDay = null; editBackup = null; }
  
  rollbackDay(key);
  
  delete state.saved[key];
  delete state.covered[key];
  delete state.deducted[key];
  delete state.finished[key];
  delete state.days[key];

  await saveMain(true);

  if (!currentUser) return;
  const { error } = await supabase.from('days').delete().eq('user_id', currentUser.id).eq('date_key', key);
  if (error && error.code !== 'PGRST116') {
    console.error('Ошибка удаления дня:', error);
    alert('Ошибка удаления дня: ' + error.message);
  }
  
  render();
}

/* ---------- Рендер ---------- */
function buildDay(key) {
  const list = state.days[key] || [];
  const total = sumOf(list);
  const isEditing = (editingDay === key);
  const finished = state.finished[key];
  const savedAmount = state.saved[key];
  const coveredAmount = state.covered[key];
  const deductedAmount = state.deducted[key];

  let finishStatus = null;
  if (finished && finished.status) finishStatus = finished.status;
  else if (savedAmount != null) finishStatus = 'saved';
  else if (coveredAmount != null) finishStatus = 'covered';
  else if (deductedAmount != null) finishStatus = 'deducted';

  const isFinished = !!finishStatus;
  const isFuture = key > todayISO();
  const pdDisplay = getPdForDay(key);

  const el = document.createElement('div');
  el.className = 'day';
  el.dataset.date = key;

  const head = document.createElement('div');
  head.className = 'day-head';

  const headLeft = document.createElement('div');
  headLeft.className = 'day-head-left';
  const dateEl = document.createElement('div');
  dateEl.className = 'day-date';
  dateEl.textContent = dayLabel(key);
  const budgetEl = document.createElement('div');
  budgetEl.className = 'day-budget';
  budgetEl.textContent = pdDisplay !== null ? `бюджет ${money(pdDisplay)}` : 'бюджет не задан';
  headLeft.append(dateEl, budgetEl);

  const headRight = document.createElement('div');
  headRight.className = 'day-head-right';

  if (isEditing) {
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'action-btn cancel';
    cancelBtn.textContent = 'Отмена';
    cancelBtn.onclick = () => {
      if (editBackup) state.days[key] = editBackup;
      editingDay = null; editBackup = null;
      render();
    };
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'action-btn save';
    saveBtn.textContent = 'Сохранить';
    saveBtn.onclick = () => {
      editingDay = null; editBackup = null;
      // Если день был завершен, пересчитываем его бюджет с новыми тратами
      if (state.finished[key]) {
        const oldFin = rollbackDay(key);
        finalizeDay(key, false, oldFin.pd);
      }
      saveMain(true); saveDay(key); render();
    };
    headRight.append(cancelBtn, saveBtn);
  } else {
    if (isFinished) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'day-edit';
      editBtn.innerHTML = '✎';
      editBtn.onclick = () => { editingDay = key; editBackup = JSON.parse(JSON.stringify(state.days[key] || [])); render(); };
      headRight.appendChild(editBtn);
    }
    const delDay = document.createElement('button');
    delDay.type = 'button';
    delDay.className = 'day-del';
    delDay.textContent = '×';
    delDay.onclick = () => { if (confirm('Удалить карточку этого дня и все её расходы?')) deleteDay(key); };
    headRight.append(delDay);
  }
  head.append(headLeft, headRight);
  el.appendChild(head);

  const form = document.createElement('form');
  form.className = 'day-form';
  form.autocomplete = 'off';
  if (!isEditing && (isFinished || isFuture)) form.style.display = 'none';

  const sel = document.createElement('select');
  CATS.forEach(c => { const o = document.createElement('option'); o.textContent = c; sel.appendChild(o); });

  const inp = document.createElement('input');
  inp.type = 'number'; inp.step = 'any'; inp.min = '0'; inp.inputMode = 'decimal'; inp.placeholder = 'Сумма';

  const add = document.createElement('button');
  add.type = 'submit'; add.className = 'add'; add.textContent = '+';

  form.append(sel, inp, add);
  form.addEventListener('submit', e => {
    e.preventDefault();
    if (!isEditing && (isFinished || isFuture)) return;
    const val = parseFloat(inp.value);
    if (!Number.isFinite(val) || val <= 0) { inp.focus(); return; }
    if (!state.days[key]) state.days[key] = [];
    state.days[key].push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8), amount: val, category: sel.value });
    saveDay(key); render();
  });
  el.appendChild(form);

  const ul = document.createElement('ul');
  ul.className = 'expenses';
  list.forEach(item => {
    const li = document.createElement('li');
    li.className = 'expense';
    const cat = document.createElement('span'); cat.className = 'cat'; cat.textContent = item.category;
    const amt = document.createElement('span'); amt.className = 'amt'; amt.textContent = money(item.amount);
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'del'; del.textContent = '×';
    if (isEditing || (!isFinished && !isFuture)) {
      del.onclick = () => { state.days[key] = (state.days[key] || []).filter(x => x.id !== item.id); saveDay(key); render(); };
    } else { del.style.display = 'none'; }
    li.append(cat, amt, del);
    ul.appendChild(li);
  });

  const totalRow = document.createElement('li');
  totalRow.className = 'expense total-row';
  totalRow.innerHTML = `<span class="cat">Итого</span><span class="amt">${money(total)}</span>`;
  ul.appendChild(totalRow);
  el.appendChild(ul);

  const foot = document.createElement('div');
  foot.className = 'day-foot';
  const tot = document.createElement('div');
  tot.className = 'day-total';
  if (pdDisplay === null) {
    tot.classList.add('neutral'); tot.textContent = 'Бюджет не задан';
  } else {
    const diff = pdDisplay - total;
    if (diff >= 0) { tot.classList.add('ok'); tot.textContent = `Остаток: ${money(diff)}`; }
    else { tot.classList.add('over'); tot.textContent = `Перерасход: ${money(-diff)}`; }
  }
  foot.appendChild(tot);

  if (!isEditing) {
    if (finishStatus === 'saved') {
      foot.innerHTML += `<span class="status-badge ok">Накоплено ✓</span>`;
    } else if (finishStatus === 'covered') {
      foot.innerHTML += `<span class="status-badge warn">Перерасход покрыт ✓</span>`;
    } else if (finishStatus === 'deducted') {
      foot.innerHTML += `<span class="status-badge bad">Сумма пересчитана ✓</span>`;
    } else if (!isFuture && pdDisplay !== null) {
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'finish-btn'; btn.textContent = 'Завершить день';
      btn.onclick = () => {
        if (!confirm('Завершить день и зафиксировать результат?')) return;
        finalizeDay(key);
        saveMain(true); saveDay(key); render();
      };
      foot.appendChild(btn);
    }
  }
  el.appendChild(foot);
  return el;
}

function render() {
  updateStats();
  // Синхронизируем поле "Накоплено" при рендере
  if ($('#savings')) $('#savings').value = state.savings || '';
  
  const keys = keysSorted();
  const mainWrap = $('#daysMain');
  if (mainWrap) {
    mainWrap.innerHTML = '';
    if (!keys.length) mainWrap.innerHTML = '<p class="empty">Пока нет карточек дней. Выберите дату и нажмите «Добавить расход».</p>';
    else mainWrap.appendChild(buildDay(keys[keys.length - 1]));
  }

  const histWrap = $('#daysHistory');
  if (histWrap) {
    histWrap.innerHTML = '';
    if (!keys.length) histWrap.innerHTML = '<p class="empty">История пуста.</p>';
    else keys.slice().reverse().forEach(k => histWrap.appendChild(buildDay(k)));
  }

  renderStats();
  updateAddButton();
}

function updateAddButton() {
  const eDate = $('#eDate');
  if (!eDate) return;
  const key = eDate.value || todayISO();
  const exists = !!state.days[key];
  const btn = $('#addDayBtn');
  if (btn) {
    btn.disabled = exists;
    btn.textContent = exists ? 'Карточка уже создана' : 'Добавить расход';
  }
}

function renderStats() {
  const wrap = $('#statsResult');
  if (!wrap) return;
  wrap.innerHTML = '';
  const from = $('#statsFrom').value || null;
  const to = $('#statsTo').value || null;
  const map = new Map();
  let total = 0, dayCount = 0;

  keysSorted().forEach(k => {
    if (from && k < from) return;
    if (to && k > to) return;
    const list = state.days[k] || [];
    if (!list.length) return;
    dayCount++;
    list.forEach(it => { total += it.amount; map.set(it.category, (map.get(it.category) || 0) + it.amount); });
  });

  if (!map.size) {
    wrap.innerHTML = `<p class="empty">${from || to ? 'Нет трат за выбранный период.' : 'Пока нет трат.'}</p>`;
    return;
  }

  const plural = (n) => { const a = Math.abs(n) % 100; const b = a % 10; if (a > 10 && a < 20) return 'дней'; if (b === 1) return 'день'; if (b >= 2 && b <= 4) return 'дня'; return 'дней'; };
  wrap.innerHTML = `<p class="stats-summary">Итого: <b>${money(total)}</b> · ${dayCount} ${plural(dayCount)} с тратами</p>`;

  Array.from(map.entries()).sort((a, b) => b[1] - a[1]).forEach(([cat, sum]) => {
    const pct = total > 0 ? (sum / total) * 100 : 0;
    const color = CAT_COLORS[cat] || 'var(--muted)';
    const row = document.createElement('div');
    row.className = 'stat-row';
    row.innerHTML = `
      <div class="stat-top">
        <span class="stat-dot" style="background:${color}"></span>
        <span class="stat-cat">${cat}</span>
        <span class="stat-sum">${money(sum)}</span>
        <span class="stat-pct">${pctFmt.format(pct)}%</span>
      </div>
      <div class="stat-bar"><i style="width:${Math.min(100, pct)}%;background:${color}"></i></div>
    `;
    wrap.appendChild(row);
  });
}

/* ---------- Supabase Auth & Realtime ---------- */
const authScreen = $('#auth-screen');
const appScreen = $('#app');
const authForm = $('#auth-form');
const authMsg = $('#auth-msg');
const authTitle = $('#auth-title');
const authSubmit = $('#auth-submit');
let authMode = 'login';

function setAuthMode(mode) {
  authMode = mode;
  authMsg.textContent = ''; authMsg.classList.remove('ok');
  if (mode === 'login') {
    authTitle.textContent = 'Вход'; authSubmit.textContent = 'Войти';
    $('#auth-switch-text').textContent = 'Нет аккаунта?';
    $('#auth-switch-btn').textContent = 'Зарегистрироваться';
    $('#auth-pass').autocomplete = 'current-password';
  } else {
    authTitle.textContent = 'Регистрация'; authSubmit.textContent = 'Создать аккаунт';
    $('#auth-switch-text').textContent = 'Уже есть аккаунт?';
    $('#auth-switch-btn').textContent = 'Войти';
    $('#auth-pass').autocomplete = 'new-password';
  }
}

$('#auth-switch-btn').addEventListener('click', () => setAuthMode(authMode === 'login' ? 'signup' : 'login'));

authForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  authMsg.textContent = ''; authSubmit.disabled = true; authSubmit.textContent = 'Подождите...';
  const email = $('#auth-email').value.trim();
  const pass = $('#auth-pass').value;
  try {
    if (authMode === 'login') {
      const { error } = await supabase.auth.signInWithPassword({ email, password: pass });
      if (error) throw error;
    } else {
      const { data, error } = await supabase.auth.signUp({ email, password: pass });
      if (error) throw error;
      if (data.user && data.session === null) {
        authMsg.textContent = 'Аккаунт создан! Проверьте почту для подтверждения.';
        authMsg.classList.add('ok');
      }
    }
  } catch (err) {
    authMsg.textContent = err.message || 'Ошибка авторизации';
    authSubmit.disabled = false; authSubmit.textContent = authMode === 'login' ? 'Войти' : 'Создать аккаунт';
  }
});

async function loadData(userId) {
  const { data: profile, error: profileError } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle();
  
  if (profile) {
    state.amount = profile.amount || '';
    state.salaryDate = profile.salary_date || '';
    state.savings = Number(profile.savings) || 0;
    if (state.amount && state.salaryDate) {
      const raw = parseFloat(state.amount);
      const d = diffDays(todayISO(), state.salaryDate);
      if (d >= 0) state.calc = { perDay: raw / (d + 1), days: d + 1, baseAmount: raw, salaryDate: state.salaryDate };
    } else state.calc = null;
  } else if (!profileError || profileError.code === 'PGRST116') {
    const { error: insertError } = await supabase.from('profiles').insert({ id: userId, amount: '', salary_date: '', savings: 0 });
    if (insertError) console.error('Ошибка создания профиля:', insertError);
  }

  const { data: days, error: daysError } = await supabase.from('days').select('*').eq('user_id', userId);

  if (days) {
    state.days = {}; state.saved = {}; state.covered = {}; state.deducted = {}; state.finished = {};
    days.forEach(d => {
      if (d.expenses && d.expenses.length) state.days[d.date_key] = d.expenses;
      if (d.saved != null) state.saved[d.date_key] = d.saved;
      if (d.covered != null) state.covered[d.date_key] = d.covered;
      if (d.deducted != null) state.deducted[d.date_key] = d.deducted;
      if (d.finished) state.finished[d.date_key] = d.finished;
    });
  }

  // АВТОМАТИЧЕСКОЕ ЗАВЕРШЕНИЕ ПРОШЛЫХ ДНЕЙ
  let needsSave = false;
  const today = todayISO();
  Object.keys(state.days).sort().forEach(key => {
    if (key < today && !state.finished[key] && state.calc) {
      finalizeDay(key, true);
      needsSave = true;
    }
  });

  if (needsSave) {
    await saveMain(true);
    for (const key of Object.keys(state.days)) {
      await saveDay(key);
    }
  }

  $('#amount').value = state.amount;
  $('#salaryDate').value = state.salaryDate;
  $('#savings').value = state.savings || '';
  render();
}

function setupRealtime(userId) {
  if (realtimeChannel) supabase.removeChannel(realtimeChannel);
  realtimeChannel = supabase.channel('db-changes')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles', filter: `id=eq.${userId}` }, payload => {
      if (payload.eventType === 'UPDATE') {
        isApplyingRemote = true;
        state.amount = payload.new.amount;
        state.salaryDate = payload.new.salary_date;
        state.savings = payload.new.savings;
        if (document.activeElement !== $('#amount')) $('#amount').value = state.amount;
        if (document.activeElement !== $('#salaryDate')) $('#salaryDate').value = state.salaryDate;
        if (document.activeElement !== $('#savings')) $('#savings').value = state.savings;
        isApplyingRemote = false;
        render();
      }
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'days', filter: `user_id=eq.${userId}` }, payload => {
      isApplyingRemote = true;
      if (payload.eventType === 'DELETE') {
        const key = payload.old.date_key;
        delete state.days[key]; delete state.saved[key]; delete state.covered[key]; delete state.deducted[key]; delete state.finished[key];
      } else {
        const d = payload.new;
        if (d.expenses && d.expenses.length) state.days[d.date_key] = d.expenses; else delete state.days[d.date_key];
        if (d.saved != null) state.saved[d.date_key] = d.saved; else delete state.saved[d.date_key];
        if (d.covered != null) state.covered[d.date_key] = d.covered; else delete state.covered[d.date_key];
        if (d.deducted != null) state.deducted[d.date_key] = d.deducted; else delete state.deducted[d.date_key];
        if (d.finished) state.finished[d.date_key] = d.finished; else delete state.finished[d.date_key];
      }
      isApplyingRemote = false;
      render();
    })
    .subscribe();
}

supabase.auth.onAuthStateChange(async (event, session) => {
  if (session?.user) {
    if (currentUser && currentUser.id === session.user.id) return;
    currentUser = session.user;
    authScreen.style.display = 'none';
    appScreen.style.display = 'block';
    $('#user-email').textContent = currentUser.email;
    $('#eDate').value = todayISO();
    await loadData(currentUser.id);
    setupRealtime(currentUser.id);
    authSubmit.disabled = false;
    authSubmit.textContent = authMode === 'login' ? 'Войти' : 'Создать аккаунт';
  } else {
    currentUser = null;
    authScreen.style.display = 'block';
    appScreen.style.display = 'none';
    if (realtimeChannel) { supabase.removeChannel(realtimeChannel); realtimeChannel = null; }
    state = { amount: '', salaryDate: '', savings: 0, days: {}, saved: {}, covered: {}, deducted: {}, finished: {}, calc: null };
    setAuthMode('login');
    authSubmit.disabled = false;
    authSubmit.textContent = 'Войти';
  }
});

$('#signout-btn').addEventListener('click', () => supabase.auth.signOut());

/* ---------- Привязки UI ---------- */
const amountInput = $('#amount');
const salaryInput = $('#salaryDate');
const savingsInput = $('#savings');

amountInput.addEventListener('input', () => { state.amount = amountInput.value; recalc(); render(); });
salaryInput.addEventListener('input', () => { state.salaryDate = salaryInput.value; recalc(); render(); });

savingsInput.addEventListener('input', () => {
  const val = parseFloat(savingsInput.value);
  state.savings = Number.isFinite(val) && val >= 0 ? val : 0;
  saveMain();
  updateStats();
});

$('#eDate').addEventListener('change', updateAddButton);

$('#expenseForm').addEventListener('submit', e => {
  e.preventDefault();
  const key = $('#eDate').value || todayISO();
  
  if (!state.days[key]) {
    state.days[key] = [];
  }

  const keys = keysSorted();
  setTab(key === keys[keys.length - 1] ? 'main' : 'history');
  render();
});

function setTab(name) {
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tabpane').forEach(p => { p.hidden = p.id !== 'tab-' + name; });
}
document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
$('#statsReset').addEventListener('click', () => { $('#statsFrom').value = ''; $('#statsTo').value = ''; renderStats(); });
['statsFrom', 'statsTo'].forEach(id => document.getElementById(id).addEventListener('input', renderStats));

setAuthMode('login');
$('#eDate').value = todayISO();