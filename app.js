/* Круговая тренировка A, B и C: план, таймер кругов, история.
   Без зависимостей, данные — в localStorage, офлайн через service worker. */

'use strict';

const STORE_KEY = 'circuit-pwa-v1';
const APP_VERSION = '9';
const RING_CIRCUMFERENCE = 2 * Math.PI * 96;

const PLAN = window.TRAINING_PLAN;
const DETAILS = window.EXERCISE_DETAILS && typeof window.EXERCISE_DETAILS === 'object'
  ? window.EXERCISE_DETAILS
  : {};

const DETAIL_IMAGE_BASE = 'https://raw.githubusercontent.com/yuhonas/free-exercise-db/main/exercises/';
const DETAIL_SOURCE_URL = 'https://github.com/yuhonas/free-exercise-db';
const DETAIL_FALLBACK_IMAGES = {
  Burpees: ['./illustrations/burpee-1.svg', './illustrations/burpee-2.svg'],
  Jumping_Jacks: ['./illustrations/jumping-jack-1.svg', './illustrations/jumping-jack-2.svg'],
  Shadow_Boxing: ['./illustrations/shadow-box-1.svg', './illustrations/shadow-box-2.svg'],
};

const MUSCLE_LABELS = {
  abdominals: 'Пресс',
  hamstrings: 'Бицепс бедра',
  adductors: 'Приводящие мышцы',
  quadriceps: 'Квадрицепс',
  biceps: 'Бицепс',
  shoulders: 'Плечи',
  chest: 'Грудь',
  'middle back': 'Середина спины',
  'lower back': 'Поясница',
  lats: 'Широчайшие',
  triceps: 'Трицепс',
  traps: 'Трапеции',
  forearms: 'Предплечья',
  glutes: 'Ягодицы',
  calves: 'Икры',
  neck: 'Шея',
  abductors: 'Отводящие мышцы',
  'hip flexors': 'Сгибатели бедра',
};

const EQUIPMENT_LABELS = {
  barbell: 'Штанга',
  dumbbell: 'Гантели',
  machine: 'Тренажёр',
  cable: 'Блок',
  'body only': 'Своё тело',
  kettlebells: 'Гиря',
  bands: 'Резинка',
  'medicine ball': 'Медбол',
  'exercise ball': 'Фитбол',
  'e-z curl bar': 'EZ-гриф',
  'foam roll': 'Массажный ролик',
  other: 'Другое',
};

const LEVEL_LABELS = {
  beginner: 'Начальный',
  intermediate: 'Средний',
  expert: 'Продвинутый',
};

const CATEGORY_LABELS = {
  strength: 'Сила',
  stretching: 'Растяжка',
  plyometrics: 'Плиометрика',
  strongman: 'Стронгмен',
  powerlifting: 'Пауэрлифтинг',
  cardio: 'Кардио',
  'olympic weightlifting': 'Тяжёлая атлетика',
};

const REST_META = {
  transition: { label: 'Переход', caption: 'к следующему упражнению' },
  round: { label: 'Отдых', caption: 'до следующего круга' },
  switch: { label: 'Перед прессом', caption: 'до блока пресса' },
  abs: { label: 'Отдых', caption: 'до следующего круга пресса' },
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function on(selector, type, handler) {
  const element = $(selector);
  if (element) element.addEventListener(type, handler);
  return element;
}

let state = null;
let currentTab = 'plan';
let confirmResolver = null;
let toastTimer = null;
let restTickSecond = null;
let holdTickSecond = null;
let lastClockText = '';
let wakeLock = null;
let deferredInstallPrompt = null;
let audioCtx = null;
let detailContext = null;

/* ────────────────────────────────────────────────────────────────
   Утилиты
   ──────────────────────────────────────────────────────────────── */

function uid() {
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatClock(totalSeconds) {
  const seconds = Math.max(0, Math.round(Number(totalSeconds) || 0));
  const minutes = Math.floor(seconds / 60);
  return `${pad2(minutes)}:${pad2(seconds % 60)}`;
}

function formatDuration(totalSeconds) {
  const seconds = Math.max(0, Math.round(Number(totalSeconds) || 0));
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} мин`;
  return `${Math.floor(minutes / 60)} ч ${minutes % 60} мин`;
}

function formatShortDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' }).format(date);
}

function plural(n, forms) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2];
}

/* ────────────────────────────────────────────────────────────────
   Хранилище
   ──────────────────────────────────────────────────────────────── */

function defaultState() {
  return {
    settings: { transition: 15, absRounds: 2, sound: true, vibrate: true },
    history: [],
    active: null,
  };
}

function normalizeHistory(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const date = new Date(raw.date);
  if (Number.isNaN(date.getTime())) return null;
  const entries = Array.isArray(raw.entries)
    ? raw.entries
        .filter((item) => item && typeof item.name === 'string')
        .map((item) => ({
          block: item.block === 'abs' ? 'abs' : 'main',
          round: Math.max(1, Math.round(Number(item.round) || 1)),
          name: String(item.name).slice(0, 80),
          detailId: typeof item.detailId === 'string' ? item.detailId : '',
          reps: Math.max(0, Math.round(Number(item.reps) || 0)),
          unit: item.unit === 'сек' ? 'сек' : 'повт.',
          skipped: Boolean(item.skipped) || Number(item.reps) === 0,
          at: Number(item.at) || date.getTime(),
        }))
    : [];
  if (!entries.length) return null;
  const totalReps = entries.reduce((sum, item) => sum + (item.skipped ? 0 : item.reps), 0);
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : uid(),
    workout: ['A', 'B', 'C'].includes(raw.workout) ? raw.workout : 'A',
    date: date.toISOString(),
    durationSec: Math.max(1, Math.round(Number(raw.durationSec) || 0)),
    rounds: Math.max(1, Math.round(Number(raw.rounds) || 3)),
    absRounds: clamp(Math.round(Number(raw.absRounds) || 2), 1, 6),
    sets: entries.length,
    totalReps,
    drops: Array.isArray(raw.drops) ? raw.drops.slice(0, 6) : [],
    entries,
  };
}

function normalizeHold(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const totalMs = clamp(Math.round(Number(raw.totalMs) || 0), 1000, 600000);
  const remainingMs = raw.remainingMs == null
    ? totalMs
    : clamp(Math.round(Number(raw.remainingMs) || 0), 0, totalMs);
  const laps = Number(raw.laps) === 2 ? 2 : 1;
  const lap = clamp(Math.round(Number(raw.lap) || 1), 1, laps);
  const endsAt = Number(raw.endsAt) || null;
  return {
    totalMs,
    remainingMs,
    endsAt,
    running: Boolean(raw.running) && Boolean(endsAt),
    lap,
    laps,
  };
}

function normalizeActive(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!['A', 'B', 'C'].includes(raw.workout)) return null;
  if (!Array.isArray(raw.steps) || !raw.steps.length) return null;
  const step = Math.round(Number(raw.step));
  if (!Number.isFinite(step) || step < 0 || step >= raw.steps.length) return null;
  const logs = Array.isArray(raw.logs)
    ? raw.logs
        .filter((item) => item && typeof item.name === 'string')
        .map((item) => ({
          block: item.block === 'abs' ? 'abs' : 'main',
          round: Math.max(1, Math.round(Number(item.round) || 1)),
          name: String(item.name).slice(0, 80),
          detailId: typeof item.detailId === 'string' ? item.detailId : '',
          reps: Math.max(0, Math.round(Number(item.reps) || 0)),
          unit: item.unit === 'сек' ? 'сек' : 'повт.',
          skipped: Boolean(item.skipped) || Number(item.reps) === 0,
          at: Number(item.at) || Date.now(),
        }))
    : [];
  const restEndsAt = Number(raw.restEndsAt) || null;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : uid(),
    workout: raw.workout,
    startedAt: Number(raw.startedAt) || Date.now(),
    steps: raw.steps,
    step,
    logs,
    reps: raw.reps == null ? null : Math.max(0, Math.round(Number(raw.reps) || 0)),
    restTotal: Math.max(0, Math.round(Number(raw.restTotal) || 0)),
    restEndsAt: restEndsAt && restEndsAt > Date.now() ? restEndsAt : null,
    hold: normalizeHold(raw.hold),
    drops: Array.isArray(raw.drops) ? raw.drops.slice(0, 8) : [],
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const settings = parsed.settings || {};
    return {
      settings: {
        transition: clamp(Math.round(Number(settings.transition) || 0), 0, 20),
        absRounds: Number(settings.absRounds) === 3 ? 3 : 2,
        sound: settings.sound !== false,
        vibrate: settings.vibrate !== false,
      },
      history: Array.isArray(parsed.history)
        ? parsed.history.map(normalizeHistory).filter(Boolean).slice(0, 200)
        : [],
      active: normalizeActive(parsed.active),
    };
  } catch (error) {
    return null;
  }
}

function saveState() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
  } catch (error) {
    showToast('Не удалось сохранить данные');
  }
}

/* ────────────────────────────────────────────────────────────────
   Звук, вибрация, уведомления
   ──────────────────────────────────────────────────────────────── */

function ensureAudio() {
  if (audioCtx) return audioCtx;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  audioCtx = new Ctx();
  return audioCtx;
}

function tone(frequency, delay, duration, volume) {
  const ctx = ensureAudio();
  if (!ctx) return;
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  const start = ctx.currentTime + (delay || 0);
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(frequency, start);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(volume, start + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(start);
  osc.stop(start + duration + 0.03);
}

function playBeep(kind) {
  if (!state || !state.settings.sound) return;
  if (kind === 'tick') tone(720, 0, 0.08, 0.12);
  else if (kind === 'go') {
    tone(660, 0, 0.12, 0.16);
    tone(880, 0.14, 0.16, 0.16);
  } else {
    tone(520, 0, 0.16, 0.18);
    tone(780, 0.18, 0.18, 0.18);
    tone(1040, 0.38, 0.24, 0.16);
  }
}

function buzz(pattern) {
  if (!state || !state.settings.vibrate) return;
  if (navigator.vibrate) navigator.vibrate(pattern);
}

function showToast(message) {
  const toast = $('#toast');
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 2600);
}

function askConfirm({ title, text, okText = 'Подтвердить', danger = false }) {
  return new Promise((resolve) => {
    const dialog = $('#confirmDialog');
    $('#confirmTitle').textContent = title;
    $('#confirmText').textContent = text;
    const ok = $('#confirmOk');
    ok.textContent = okText;
    ok.classList.toggle('btn--primary', !danger);
    ok.classList.toggle('btn--danger', danger);
    confirmResolver = resolve;
    if (!dialog.open) dialog.showModal();
  });
}

/* ────────────────────────────────────────────────────────────────
   План
   ──────────────────────────────────────────────────────────────── */

function targetText(ex) {
  return ex.target;
}

function repPresets(ex) {
  const step = ex.step || 1;
  const mid = Math.round((ex.min + ex.max) / 2 / step) * step;
  return [...new Set([ex.min, mid, ex.max])].sort((a, b) => a - b);
}

function detailButton(ex, label = 'Техника') {
  return `<button class="link-btn link-btn--accent" type="button" data-detail="${escapeHtml(ex.detail)}" data-name="${escapeHtml(ex.name)}">${label}</button>`;
}

function nextWorkoutId() {
  const day = new Date().getDay();
  const today = new Date().toDateString();
  const doneTodayC = state.history.some(
    (item) => item.workout === 'C' && new Date(item.date).toDateString() === today
  );
  if ((day === 2 || day === 4) && !doneTodayC) return 'C';
  const last = state.history.find((item) => item.workout === 'A' || item.workout === 'B');
  if (!last) return 'A';
  return last.workout === 'A' ? 'B' : 'A';
}

function exerciseRow(ex, index) {
  return `
    <li class="plan-ex">
      <span class="plan-ex__index">${index}</span>
      <button class="plan-ex__name" type="button" data-detail="${escapeHtml(ex.detail)}" data-name="${escapeHtml(ex.name)}">
        ${escapeHtml(ex.name)}
        ${ex.perSide ? `<span class="plan-ex__side">на каждую ${escapeHtml(ex.perSide)}</span>` : ''}
      </button>
      <span class="plan-ex__target">${escapeHtml(targetText(ex))}</span>
    </li>`;
}

function workoutCard(id) {
  const w = PLAN.workouts[id];
  const next = nextWorkoutId() === id;
  return `
    <section class="card workout-card${next ? ' workout-card--next' : ''}">
      <div class="workout-card__head">
        <div>
          <p class="eyebrow eyebrow--accent">${escapeHtml(w.title)}</p>
          <h2>${escapeHtml(w.focus)}</h2>
        </div>
        <span class="chip${next ? ' chip--accent' : ''}">${next ? 'Следующая' : escapeHtml(w.minutes)}</span>
      </div>
      <ol class="plan-exercises">
        ${w.exercises.map((ex, index) => exerciseRow(ex, index + 1)).join('')}
      </ol>
      <p class="workout-card__meta">${w.when ? `${escapeHtml(w.when)} · ` : ''}${escapeHtml(w.minutes)} · ${w.rounds} ${plural(w.rounds, ['круг', 'круга', 'кругов'])} · отдых между кругами ${w.roundRest} с · переход ${state.settings.transition} с</p>
      <button class="btn btn--primary btn--block btn--lg" type="button" data-start="${id}">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
          <path d="M8 5.1v13.8c0 .8.9 1.3 1.6.9l10.5-6.9c.6-.4.6-1.4 0-1.8L9.6 4.2c-.7-.4-1.6.1-1.6.9Z"/>
        </svg>
        Начать тренировку ${id}
      </button>
    </section>`;
}

function absCard() {
  const abs = PLAN.abs;
  const rounds = state.settings.absRounds;
  return `
    <section class="card workout-card">
      <div class="workout-card__head">
        <div>
          <p class="eyebrow eyebrow--accent">${escapeHtml(abs.title)}</p>
          <h2>3 упражнения подряд</h2>
        </div>
        <span class="chip">${escapeHtml(abs.minutes)}</span>
      </div>
      <ol class="plan-exercises">
        ${abs.exercises
          .map(
            (ex, index) => `
          <li class="plan-ex">
            <span class="plan-ex__index">${index + 1}</span>
            <button class="plan-ex__name" type="button" data-detail="${escapeHtml(ex.detail)}" data-name="${escapeHtml(ex.name)}">
              ${escapeHtml(ex.name)}
              ${ex.note ? `<span class="plan-ex__side">${escapeHtml(ex.note)}</span>` : ''}
            </button>
            <span class="plan-ex__target">${escapeHtml(ex.target)}</span>
          </li>`
          )
          .join('')}
      </ol>
      <p class="workout-card__meta">После A и B · ${rounds} ${plural(rounds, ['круг', 'круга', 'кругов'])} · отдых ${abs.rest} с · переход ${Math.min(state.settings.transition, abs.transition)} с</p>
      <p class="hint">${escapeHtml(abs.note)}</p>
    </section>`;
}

function infoRow(name, value) {
  return `<div class="info-row"><strong>${escapeHtml(name)}</strong><span>${escapeHtml(value)}</span></div>`;
}

function ruleBlock(title, text) {
  return `<div class="rule"><b>${escapeHtml(title)}</b><p>${escapeHtml(text)}</p></div>`;
}

function accordion(title, subtitle, body, open = false) {
  return `
    <details class="acc"${open ? ' open' : ''}>
      <summary>
        <span class="acc__text">
          <span class="acc__title">${escapeHtml(title)}</span>
          <span class="acc__sub">${escapeHtml(subtitle)}</span>
        </span>
        <svg class="acc__chev" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m9 5 7 7-7 7"/>
        </svg>
      </summary>
      <div class="acc__body">${body}</div>
    </details>`;
}

function renderPlan() {
  if (!PLAN) {
    $('#planRoot').innerHTML = '<p class="hint">План не загрузился. Настройки → Проверить обновление.</p>';
    return;
  }

  const next = nextWorkoutId();
  const summary = $('#planSummary');
  if (summary) {
    summary.textContent = `3 круга · отдых 90 с · A и B с блоком пресса · C — вторник и четверг`;
  }

  const nextPlanText =
    next === 'C'
      ? `Разминка ${PLAN.warmup.minutes} → 3 круга по ${PLAN.workouts.C.exercises.length} упражнений → заминка. Около 20–25 минут.`
      : `Разминка ${PLAN.warmup.minutes} → 3 круга → блок пресса → заминка. Около 45–55 минут.`;

  const nextCard = `
    <section class="card start-card">
      <div class="start-card__icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="currentColor">
          <path d="M8 5.1v13.8c0 .8.9 1.3 1.6.9l10.5-6.9c.6-.4.6-1.4 0-1.8L9.6 4.2c-.7-.4-1.6.1-1.6.9Z"/>
        </svg>
      </div>
      <h2>Следующая — тренировка ${next}</h2>
      <p>${nextPlanText}</p>
      <button class="btn btn--primary btn--block btn--lg" type="button" data-start="${next}">Начать тренировку ${next}</button>
    </section>`;

  const schedule = `
    <section class="card">
      <p class="card__title">Расписание</p>
      <div class="schedule">
        ${PLAN.schedule.weeks
          .map(
            (week) => `
          <div class="schedule__week">
            <span class="schedule__title">${escapeHtml(week.title)}</span>
            <div class="schedule__days">${week.days.map((day) => `<span class="schedule__day">${escapeHtml(day)}</span>`).join('')}</div>
          </div>`
          )
          .join('')}
      </div>
      <p class="hint">${escapeHtml(PLAN.schedule.note)}</p>
    </section>`;

  const warmupBody = PLAN.warmup.items.map((item) => infoRow(item.name, item.value)).join('');
  const cooldownBody = PLAN.cooldown.items.map((item) => infoRow(item.name, item.value)).join('');

  const progressionBody = `
    ${PLAN.progression.map((row) => `<div class="rule"><b>${escapeHtml(row.period)}</b><p>${escapeHtml(row.text)}</p></div>`).join('')}
    <div class="rule">
      <b>Примеры усложнения</b>
      <ul class="rule-list">${PLAN.progressionExamples.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
    </div>`;

  const lifestyleBody = `
    <p class="card__title">Кардио</p>
    ${PLAN.cardio.map((item) => ruleBlock(item.title, item.text)).join('')}
    <p class="card__title" style="margin-top:16px">Питание</p>
    ${PLAN.nutrition.map((item) => ruleBlock(item.title, item.text)).join('')}`;

  $('#planRoot').innerHTML = `
    ${nextCard}
    <div class="section-label">Тренировки</div>
    ${workoutCard('A')}
    ${workoutCard('B')}
    ${workoutCard('C')}
    ${absCard()}
    <div class="section-label">Вокруг тренировки</div>
    ${accordion('Разминка', `${PLAN.warmup.minutes} · таймер и счётчик`, `<div class="info-list">${warmupBody}</div>`)}
    ${accordion('Заминка', `${PLAN.cooldown.minutes} · таймер`, `<div class="info-list">${cooldownBody}</div>`)}
    ${accordion('Правила и техника', `${PLAN.rules.length} пунктов`, PLAN.rules.map((rule) => ruleBlock(rule.title, rule.text)).join(''))}
    ${accordion('Прогрессия по неделям', '8 недель', progressionBody)}
    ${accordion('Кардио и питание', 'отдельно от силовых', lifestyleBody)}
    ${schedule}
  `;
}

/* ────────────────────────────────────────────────────────────────
   Движок тренировки
   ──────────────────────────────────────────────────────────────── */

function prepSteps(phase) {
  const source = phase === 'warmup' ? PLAN.warmup : PLAN.cooldown;
  return source.items.map((item, index) => ({
    kind: 'prep',
    phase,
    item,
    index,
    total: source.items.length,
  }));
}

function buildSteps(workoutId, settings) {
  const w = PLAN.workouts[workoutId];
  const abs = PLAN.abs;
  const steps = prepSteps('warmup');

  for (let round = 1; round <= w.rounds; round += 1) {
    w.exercises.forEach((ex, index) => {
      steps.push({ kind: 'ex', block: 'main', round, ex });
      const last = index === w.exercises.length - 1;
      if (!last && settings.transition > 0) {
        steps.push({ kind: 'rest', restKind: 'transition', seconds: settings.transition, block: 'main', round });
      }
    });
    if (round < w.rounds) {
      steps.push({ kind: 'rest', restKind: 'round', seconds: w.roundRest, block: 'main', round });
    } else if (w.abs !== false) {
      steps.push({ kind: 'rest', restKind: 'switch', seconds: w.roundRest, block: 'abs', round: 0 });
    }
  }

  if (w.abs !== false) {
    const absTransition = Math.min(settings.transition, abs.transition);
    for (let round = 1; round <= settings.absRounds; round += 1) {
      abs.exercises.forEach((ex, index) => {
        steps.push({ kind: 'ex', block: 'abs', round, ex });
        const last = index === abs.exercises.length - 1;
        if (!last && absTransition > 0) {
          steps.push({ kind: 'rest', restKind: 'transition', seconds: absTransition, block: 'abs', round });
        }
      });
      if (round < settings.absRounds) {
        steps.push({ kind: 'rest', restKind: 'abs', seconds: abs.rest, block: 'abs', round });
      }
    }
  }

  steps.push(...prepSteps('cooldown'));
  return steps;
}

function startWorkout(workoutId) {
  if (!PLAN.workouts[workoutId]) return;
  if (state.active) {
    confirmStartOver(workoutId);
    return;
  }
  state.active = {
    id: uid(),
    workout: workoutId,
    startedAt: Date.now(),
    steps: buildSteps(workoutId, state.settings),
    step: 0,
    logs: [],
    reps: null,
    restTotal: 0,
    restEndsAt: null,
    drops: [],
  };
  saveState();
  switchTab('workout');
  enterStep();
  requestWakeLock();
}

async function confirmStartOver(workoutId) {
  const ok = await askConfirm({
    title: 'Начать заново?',
    text: 'Текущая незавершённая тренировка будет потеряна.',
    okText: 'Начать заново',
    danger: true,
  });
  if (!ok) return;
  hideRestOverlay();
  state.active = null;
  saveState();
  startWorkout(workoutId);
}

function currentStep() {
  const active = state.active;
  return active ? active.steps[active.step] : null;
}

function enterStep() {
  const active = state.active;
  if (!active) return;
  const step = active.steps[active.step];
  if (!step) {
    finishWorkout();
    return;
  }
  if (step.kind === 'ex') {
    if (active.reps == null) active.reps = step.ex.min;
    active.reps = clamp(active.reps, 0, step.ex.max * 2);
  }
  if (step.kind === 'prep') {
    active.reps = step.item.kind === 'reps' ? step.item.reps : null;
  }
  if (step.kind === 'rest') {
    active.restTotal = step.seconds;
    active.restEndsAt = Date.now() + step.seconds * 1000;
    restTickSecond = null;
  }
  if (isTimedStep(step)) initHold(step);
  else active.hold = null;
  saveState();
  renderWorkout();
  if (step.kind === 'rest') showRestOverlay();
  else hideRestOverlay();
}

function advanceStep() {
  const active = state.active;
  if (!active) return;
  active.restEndsAt = null;
  restTickSecond = null;
  holdTickSecond = null;
  active.hold = null;
  hideRestOverlay();
  active.step += 1;
  active.reps = null;
  if (active.step >= active.steps.length) {
    finishWorkout();
    return;
  }
  enterStep();
}

function isTimedStep(step) {
  if (!step) return false;
  if (step.kind === 'ex') return step.ex.unit === 'сек';
  if (step.kind === 'prep') return step.item.kind === 'time';
  return false;
}

function holdLaps(step) {
  const perSide = step.kind === 'ex' ? step.ex.perSide : step.item.perSide;
  return perSide ? 2 : 1;
}

function sideWord(step) {
  const perSide = step.kind === 'ex' ? step.ex.perSide : step.item.perSide;
  return perSide === 'ногу' ? 'Нога' : 'Сторона';
}

function sideNoun(step) {
  const perSide = step.kind === 'ex' ? step.ex.perSide : step.item.perSide;
  return perSide === 'ногу' ? 'ногу' : 'сторону';
}

function initHold(step) {
  const active = state.active;
  if (!isTimedStep(step)) {
    active.hold = null;
    return;
  }
  const seconds = step.kind === 'ex' ? active.reps ?? step.ex.min : step.item.seconds;
  const totalMs = clamp(Math.round(Number(seconds) || 0), 5, 600) * 1000;
  active.hold = {
    totalMs,
    remainingMs: totalMs,
    endsAt: Date.now() + totalMs,
    running: true,
    lap: 1,
    laps: holdLaps(step),
  };
  holdTickSecond = null;
}

function syncHoldTarget() {
  const active = state.active;
  const hold = active && active.hold;
  const step = currentStep();
  if (!hold || !step || step.kind !== 'ex') return;
  const totalMs = Math.max(1, Math.round(Number(active.reps) || 0)) * 1000;
  const elapsed = Math.max(0, hold.totalMs - hold.remainingMs);
  hold.totalMs = totalMs;
  hold.remainingMs = clamp(totalMs - elapsed, 0, totalMs);
  if (hold.running) hold.endsAt = Date.now() + hold.remainingMs;
  updateHoldUI();
}

function updateHoldUI() {
  const active = state.active;
  const hold = active && active.hold;
  if (!hold) return;
  const step = currentStep();
  const remaining = Math.max(0, hold.remainingMs);
  const seconds = Math.ceil(remaining / 1000);
  const time = $('#holdTime');
  if (time) time.textContent = formatClock(seconds);
  const ring = $('#holdRing');
  if (ring) {
    const fraction = clamp(remaining / Math.max(1, hold.totalMs), 0, 1);
    ring.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - fraction));
    ring.classList.toggle('is-low', seconds <= 5);
  }
  const caption = $('#holdCaption');
  if (caption && step) {
    let text = hold.laps > 1 ? `${sideWord(step)} ${hold.lap} из ${hold.laps}` : 'осталось';
    if (!hold.running) text += ' · пауза';
    caption.textContent = text;
  }
  const toggle = $('#holdToggle');
  if (toggle) {
    if (hold.running) toggle.textContent = 'Пауза';
    else if (hold.remainingMs >= hold.totalMs) toggle.textContent = 'Старт';
    else toggle.textContent = 'Продолжить';
  }
}

function tickHold(active) {
  const hold = active.hold;
  if (!hold) return;
  if (hold.running) {
    hold.remainingMs = Math.max(0, hold.endsAt - Date.now());
  }
  updateHoldUI();
  if (!hold.running) return;
  const seconds = Math.ceil(hold.remainingMs / 1000);
  if (seconds !== holdTickSecond) {
    holdTickSecond = seconds;
    if (seconds > 0 && seconds <= 3) playBeep('tick');
  }
  if (hold.remainingMs <= 0) completeHoldLap();
}

function completeHoldLap() {
  const active = state.active;
  const hold = active && active.hold;
  const step = currentStep();
  if (!hold || !step) return;
  playBeep('end');
  if (hold.lap < hold.laps) {
    hold.lap += 1;
    hold.remainingMs = hold.totalMs;
    hold.endsAt = null;
    hold.running = false;
    holdTickSecond = null;
    saveState();
    updateHoldUI();
    buzz([40, 60, 40]);
    showToast(`Смените ${sideNoun(step)} — нажмите «Старт»`);
    return;
  }
  hold.running = false;
  hold.remainingMs = 0;
  hold.endsAt = null;
  saveState();
  buzz([60, 40, 60]);
  if (step.kind === 'ex') logCurrent(false);
  else advanceStep();
}

function toggleHold() {
  const active = state.active;
  const hold = active && active.hold;
  if (!hold) return;
  if (hold.running) {
    hold.remainingMs = Math.max(0, hold.endsAt - Date.now());
    hold.endsAt = null;
    hold.running = false;
    if (hold.remainingMs <= 0) {
      completeHoldLap();
      return;
    }
  } else {
    if (hold.remainingMs <= 0) hold.remainingMs = hold.totalMs;
    hold.endsAt = Date.now() + hold.remainingMs;
    hold.running = true;
  }
  saveState();
  updateHoldUI();
}

function adjustHold(deltaSeconds) {
  const active = state.active;
  const hold = active && active.hold;
  const step = currentStep();
  if (!hold) return;
  const nextTotal = clamp(hold.totalMs + deltaSeconds * 1000, 5000, 600000);
  const delta = nextTotal - hold.totalMs;
  hold.totalMs = nextTotal;
  hold.remainingMs = clamp(hold.remainingMs + delta, 0, nextTotal);
  if (hold.running) hold.endsAt = Date.now() + hold.remainingMs;
  if (step && step.kind === 'ex') {
    active.reps = clamp(Math.round(nextTotal / 1000), 0, step.ex.max * 2);
    syncRepUI();
  }
  saveState();
  updateHoldUI();
}

function repStepInfo(step) {
  if (!step) return null;
  if (step.kind === 'ex') return step.ex;
  if (step.kind === 'prep' && step.item.kind === 'reps') {
    return {
      min: step.item.reps,
      max: Math.max(step.item.reps * 3, 30),
      step: 1,
      perSide: step.item.perSide,
    };
  }
  return null;
}

function adjustReps(delta) {
  const active = state.active;
  const step = currentStep();
  const info = repStepInfo(step);
  if (!active || !info) return;
  const stepSize = info.step || 1;
  active.reps = clamp((active.reps ?? info.min) + delta * stepSize, 0, info.max * 2);
  if (isTimedStep(step)) syncHoldTarget();
  saveState();
  syncRepUI();
}

function setReps(value) {
  const active = state.active;
  const step = currentStep();
  const info = repStepInfo(step);
  if (!active || !info) return;
  active.reps = clamp(Math.round(Number(value) || 0), 0, info.max * 2);
  if (isTimedStep(step)) syncHoldTarget();
  saveState();
  syncRepUI();
}

function syncRepUI() {
  const active = state.active;
  if (!active) return;
  const value = $('#repValue');
  if (value) value.textContent = active.reps;
  $$('#repPresets .preset').forEach((button) => {
    button.classList.toggle('is-active', Number(button.dataset.setrep) === active.reps);
  });
  const log = $('#logBtn');
  if (log) log.disabled = active.reps === 0;
}

function logCurrent(skipped = false) {
  const active = state.active;
  const step = currentStep();
  if (!active || !step || step.kind !== 'ex') return;
  const value = skipped ? 0 : clamp(Number(active.reps ?? step.ex.min) || 0, 0, step.ex.max * 2);
  active.logs.push({
    block: step.block,
    round: step.round,
    name: step.ex.name,
    detailId: step.ex.detail,
    reps: value,
    unit: step.ex.unit,
    skipped: value === 0,
    at: Date.now(),
  });
  if (value > 0) detectDrop(step, value);
  buzz(18);
  advanceStep();
}

function detectDrop(step, value) {
  if (step.block !== 'main' || step.round !== PLAN.workouts[state.active.workout].rounds) return;
  if (state.active.drops.some((item) => item.name === step.ex.name)) return;
  const first = state.active.logs.find(
    (log) => log.block === 'main' && log.round === 1 && log.name === step.ex.name && !log.skipped
  );
  if (!first) return;
  const diff = first.reps - value;
  if (diff < 2) return;
  state.active.drops.push({ name: step.ex.name, first: first.reps, last: value });
  showToast(`Повторения упали на ${diff}: уменьшите на 1–2 или увеличьте отдых`);
}

function finishWorkout(early = false) {
  const active = state.active;
  if (!active) return;

  const logs = active.logs;
  const w = PLAN.workouts[active.workout];
  const durationSec = Math.max(1, Math.round((Date.now() - active.startedAt) / 1000));
  const totalReps = logs.reduce((sum, log) => sum + (log.skipped ? 0 : log.reps), 0);

  if (logs.length) {
    const record = {
      id: active.id,
      workout: active.workout,
      date: new Date().toISOString(),
      durationSec,
      rounds: w.rounds,
      absRounds: state.settings.absRounds,
      sets: logs.length,
      totalReps,
      drops: active.drops,
      entries: logs,
    };
    state.history.unshift(record);
    state.history = state.history.slice(0, 200);
  }

  const hadLogs = logs.length > 0;
  state.active = null;
  saveState();
  hideRestOverlay();
  releaseWakeLock();
  lastClockText = '';
  renderAll();

  if (early) {
    showToast(hadLogs ? 'Тренировка сохранена частично' : 'Тренировка отменена');
    switchTab(hadLogs ? 'history' : 'plan');
    return;
  }

  showResult({
    workout: active.workout,
    durationSec,
    sets: logs.length,
    totalReps,
    drops: active.drops,
    absRounds: state.settings.absRounds,
  });
}

function showResult({ workout, durationSec, sets, totalReps, drops, absRounds }) {
  const dialog = $('#resultDialog');
  const w = PLAN.workouts[workout];
  const absPart = w.abs === false ? '' : ` + пресс ${absRounds} ${plural(absRounds, ['круг', 'круга', 'кругов'])}`;
  $('#resultSub').textContent = `Тренировка ${workout} · ${w.rounds} ${plural(w.rounds, ['круг', 'круга', 'кругов'])}${absPart}`;
  $('#resultStats').innerHTML = `
    <div class="stat"><span class="stat__label">Время</span><span class="stat__value">${formatClock(durationSec)}</span></div>
    <div class="stat"><span class="stat__label">Подходы</span><span class="stat__value">${sets}</span></div>
    <div class="stat"><span class="stat__label">Повторения</span><span class="stat__value">${totalReps}</span></div>`;
  const dropNote = $('#resultDrop');
  if (drops.length) {
    dropNote.hidden = false;
    dropNote.textContent = `Повторения в 3-м круге упали: ${drops
      .map((item) => `${item.name} ${item.first} → ${item.last}`)
      .join('; ')}. В следующий раз сделайте на 1–2 повторения меньше или увеличьте отдых между кругами.`;
  } else {
    dropNote.hidden = true;
    dropNote.textContent = '';
  }
  if (!dialog.open) dialog.showModal();
}

async function cancelActive() {
  if (!state.active) return;
  const ok = await askConfirm({
    title: 'Завершить тренировку?',
    text: 'Выполненные подходы сохранятся в историю. Оставшиеся упражнения будут пропущены.',
    okText: 'Завершить',
    danger: true,
  });
  if (!ok) return;
  finishWorkout(true);
}

/* ────────────────────────────────────────────────────────────────
   Экран тренировки
   ──────────────────────────────────────────────────────────────── */

function updateSessionClock() {
  const active = state.active;
  const clock = $('#sessionClock');
  if (!clock) return;
  if (!active) {
    clock.hidden = true;
    lastClockText = '';
    return;
  }
  clock.hidden = false;
  const text = formatClock((Date.now() - active.startedAt) / 1000);
  if (text !== lastClockText) {
    lastClockText = text;
    $('#sessionClockText').textContent = text;
  }
}

function blockLabel(step, active) {
  const w = PLAN.workouts[active.workout];
  if (step.block === 'abs') {
    return `Блок пресса · круг ${step.round} из ${state.settings.absRounds}`;
  }
  return `Круг ${step.round} из ${w.rounds}`;
}

function roundExerciseList(active, step) {
  const list = step.block === 'abs' ? PLAN.abs.exercises : PLAN.workouts[active.workout].exercises;
  return list
    .map((ex, index) => {
      const done = active.logs.some(
        (log) => log.block === step.block && log.round === step.round && log.name === ex.name && log.at >= active.startedAt
      );
      const isCurrent = ex.name === step.ex.name;
      const cls = done ? 'is-done' : isCurrent ? 'is-current' : '';
      const mark = done
        ? '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 12.5 5 5L20 6.5"/></svg>'
        : String(index + 1);
      return `
        <div class="step-row ${cls}">
          <span class="step-row__mark">${mark}</span>
          <span class="step-row__name">${escapeHtml(ex.name)}</span>
          <span class="step-row__target">${escapeHtml(ex.target)}</span>
        </div>`;
    })
    .join('');
}

function renderWarmupStep() {
  const warmup = PLAN.warmup;
  return `
    <section class="card exercise-now">
      <p class="eyebrow eyebrow--accent">Перед началом · ${escapeHtml(warmup.minutes)}</p>
      <h2>Разминка</h2>
      <p class="tip">Разогрейте суставы и сделайте разминочный подход первого упражнения. Отмечайте пункты по ходу.</p>
      <div class="info-list info-list--check">
        ${warmup.items
          .map(
            (item, index) => `
          <label class="check-row">
            <input type="checkbox" class="check-row__box">
            <span class="check-row__text"><b>${index + 1}. ${escapeHtml(item.name)}</b><span>${escapeHtml(item.value)}</span></span>
          </label>`
          )
          .join('')}
      </div>
      <button class="btn btn--primary btn--block btn--lg" type="button" id="warmupDoneBtn">Разминка выполнена — к кругу 1</button>
      <div class="skip-row">
        <button class="link-btn" type="button" id="skipWarmupBtn">Пропустить разминку</button>
      </div>
    </section>
    <p class="hint">Дальше: ${PLAN.workouts[state.active.workout].rounds} ${plural(PLAN.workouts[state.active.workout].rounds, ['круг', 'круга', 'кругов'])} по ${PLAN.workouts[state.active.workout].exercises.length} упражнений, отдых между кругами ${PLAN.workouts[state.active.workout].roundRest} секунд.</p>`;
}

function renderPrepStep(active, step) {
  const item = step.item;
  const isWarmup = step.phase === 'warmup';
  const phaseTitle = isWarmup ? 'Разминка' : 'Заминка';
  const position = step.index + 1;
  const timed = item.kind === 'time';
  const info = repStepInfo(step);
  const reps = active.reps ?? (info ? info.min : 0);

  return `
    <section class="card exercise-now exercise-now--prep">
      <p class="eyebrow eyebrow--accent">${phaseTitle} · шаг ${position} из ${step.total}</p>
      <h2>${escapeHtml(item.name)}</h2>

      ${timed
        ? renderHoldBlock(step)
        : `<div class="logger">
        <button class="logger__btn" type="button" data-rep="-1" aria-label="Меньше">−</button>
        <div class="logger__center">
          <span class="logger__value" id="repValue">${reps}</span>
          <span class="logger__unit">${item.perSide ? `на каждую ${escapeHtml(item.perSide)}` : 'повторений'}</span>
        </div>
        <button class="logger__btn" type="button" data-rep="1" aria-label="Больше">+</button>
      </div>`}

      <p class="logger__hint">${escapeHtml(item.value)}</p>

      <button class="btn btn--primary btn--block btn--lg btn--complete" type="button" id="logBtn">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m4 12.5 5 5L20 6.5"/>
        </svg>
        Готово
      </button>
      <div class="skip-row">
        <button class="link-btn" type="button" id="skipExerciseBtn">Пропустить</button>
      </div>
    </section>

    ${isWarmup
      ? `<p class="hint">Дальше: ${PLAN.workouts[active.workout].rounds} ${plural(PLAN.workouts[active.workout].rounds, ['круг', 'круга', 'кругов'])} по ${PLAN.workouts[active.workout].exercises.length} упражнений, отдых между кругами ${PLAN.workouts[active.workout].roundRest} секунд.</p>`
      : `<p class="hint">После последнего шага заминки тренировка завершится автоматически.</p>`}

    <div class="cancel-row">
      <button class="link-btn link-btn--danger" type="button" id="cancelWorkoutBtn">Завершить тренировку досрочно</button>
    </div>`;
}

function renderHoldBlock(step) {
  const active = state.active;
  const hold = active.hold || { totalMs: 1000, remainingMs: 1000, lap: 1, laps: 1, running: false };
  const remaining = clamp(hold.remainingMs, 0, hold.totalMs);
  const fraction = clamp(remaining / Math.max(1, hold.totalMs), 0, 1);
  const seconds = Math.ceil(remaining / 1000);
  const caption = hold.laps > 1 ? `${sideWord(step)} ${hold.lap} из ${hold.laps}` : 'осталось';
  return `
    <div class="hold">
      <div class="ring ring--hold">
        <svg class="ring__svg" viewBox="0 0 220 220" aria-hidden="true">
          <circle class="ring__track" cx="110" cy="110" r="96"></circle>
          <circle class="ring__fill" id="holdRing" cx="110" cy="110" r="96" style="stroke-dashoffset:${RING_CIRCUMFERENCE * (1 - fraction)}"></circle>
        </svg>
        <div class="ring__center">
          <div class="ring__time" id="holdTime">${formatClock(seconds)}</div>
          <div class="ring__caption" id="holdCaption">${caption}</div>
        </div>
      </div>
      <div class="hold__actions">
        <button class="btn btn--ghost" type="button" data-hold="minus">−15 с</button>
        <button class="btn btn--primary" type="button" data-hold="toggle" id="holdToggle">${hold.running ? 'Пауза' : 'Старт'}</button>
        <button class="btn btn--ghost" type="button" data-hold="plus">+15 с</button>
      </div>
    </div>`;
}

function renderExerciseStep(active, step) {
  const ex = step.ex;
  const timed = ex.unit === 'сек';
  const total = step.block === 'abs' ? PLAN.abs.exercises.length : PLAN.workouts[active.workout].exercises.length;
  const position = (step.block === 'abs' ? PLAN.abs.exercises : PLAN.workouts[active.workout].exercises).findIndex(
    (item) => item.name === ex.name
  );
  const progress = Math.round((active.step / Math.max(1, active.steps.length - 1)) * 100);
  const reps = active.reps ?? ex.min;
  const presets = repPresets(ex);

  return `
    <div class="session-progress">
      <div class="session-progress__row">
        <span>${escapeHtml(blockLabel(step, active))}</span>
        <strong>${position + 1} / ${total}</strong>
      </div>
      <div class="progress"><span style="width:${progress}%"></span></div>
    </div>

    <section class="card exercise-now">
      <p class="eyebrow eyebrow--accent">${escapeHtml(blockLabel(step, active))} · упражнение ${position + 1} из ${total}</p>
      <h2>${escapeHtml(ex.name)}</h2>

      ${timed
        ? renderHoldBlock(step)
        : `<div class="logger">
        <button class="logger__btn" type="button" data-rep="-1" aria-label="Меньше">−</button>
        <div class="logger__center">
          <span class="logger__value" id="repValue">${reps}</span>
          <span class="logger__unit">повторений${ex.perSide ? ` · на каждую ${ex.perSide}` : ''}</span>
        </div>
        <button class="logger__btn" type="button" data-rep="1" aria-label="Больше">+</button>
      </div>`}

      <p class="logger__hint">
        Цель: ${escapeHtml(ex.target)}${ex.tempo ? ` · темп ${escapeHtml(ex.tempo)}` : ''}${ex.pause ? ` · пауза ${escapeHtml(ex.pause)}` : ''}
      </p>
      ${presets.length > 1
        ? `<div class="preset-row preset-row--reps" id="repPresets">
        ${presets
          .map(
            (value) =>
              `<button class="preset${value === reps ? ' is-active' : ''}" type="button" data-setrep="${value}">${value}${timed ? ' с' : ''}</button>`
          )
          .join('')}
      </div>`
        : ''}
      ${ex.tip ? `<p class="tip">${escapeHtml(ex.tip)}</p>` : ''}
      ${ex.note ? `<p class="tip">${escapeHtml(ex.note)}</p>` : ''}

      <button class="btn btn--primary btn--block btn--lg btn--complete" type="button" id="logBtn">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m4 12.5 5 5L20 6.5"/>
        </svg>
        Выполнено
      </button>
      <div class="skip-row">
        <button class="link-btn" type="button" id="skipExerciseBtn">Пропустить</button>
        <span class="skip-row__sep" aria-hidden="true"></span>
        ${detailButton(ex)}
      </div>
    </section>

    <div class="card">
      <p class="card__title">${step.block === 'abs' ? 'Круг пресса' : `Круг ${step.round}`} · упражнения</p>
      <div class="step-list">${roundExerciseList(active, step)}</div>
    </div>

    <div class="cancel-row">
      <button class="link-btn link-btn--danger" type="button" id="cancelWorkoutBtn">Завершить тренировку досрочно</button>
    </div>`;
}

function renderRestStep(active, step) {
  const next = active.steps[active.step + 1];
  const meta = REST_META[step.restKind] || REST_META.round;
  return `
    <section class="card exercise-now">
      <p class="eyebrow eyebrow--accent">${escapeHtml(meta.label)}</p>
      <h2>${escapeHtml(meta.caption)}</h2>
      <p class="tip">${next && next.kind === 'ex' ? `Далее: ${escapeHtml(next.ex.name)} · ${escapeHtml(next.ex.target)}` : 'После отдыха — заминка.'}</p>
      <button class="btn btn--primary btn--block btn--lg" type="button" id="restSkipBtn">Пропустить отдых</button>
    </section>
    <p class="hint">Таймер показан на весь экран. Отдых можно сократить или продлить на 15 секунд.</p>`;
}

function renderCooldownStep() {
  const cooldown = PLAN.cooldown;
  return `
    <section class="card exercise-now">
      <p class="eyebrow eyebrow--accent">Финиш · ${escapeHtml(cooldown.minutes)}</p>
      <h2>Заминка</h2>
      <p class="tip">Спокойная растяжка без боли. Подышите, отметьте пункты и завершите тренировку.</p>
      <div class="info-list info-list--check">
        ${cooldown.items
          .map(
            (item, index) => `
          <label class="check-row">
            <input type="checkbox" class="check-row__box">
            <span class="check-row__text"><b>${index + 1}. ${escapeHtml(item.name)}</b><span>${escapeHtml(item.value)}</span></span>
          </label>`
          )
          .join('')}
      </div>
      <button class="btn btn--primary btn--block btn--lg" type="button" id="finishWorkoutBtn">Завершить тренировку</button>
    </section>`;
}

function renderStartScreen() {
  const next = nextWorkoutId();
  return `
    <section class="card start-card">
      <div class="start-card__icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="currentColor">
          <path d="M8 5.1v13.8c0 .8.9 1.3 1.6.9l10.5-6.9c.6-.4.6-1.4 0-1.8L9.6 4.2c-.7-.4-1.6.1-1.6.9Z"/>
        </svg>
      </div>
      <h2>Пора тренироваться</h2>
      <p>Разминка → 3 круга → заминка. У A и B ещё блок пресса. Приложение само отсчитает переходы, отдых и подскажет следующий шаг.</p>
      <div class="stack">
        <button class="btn btn--primary btn--block btn--lg" type="button" data-start="A">Тренировка A</button>
        <button class="btn btn--ghost btn--block btn--lg" type="button" data-start="B">Тренировка B</button>
        <button class="btn btn--ghost btn--block btn--lg" type="button" data-start="C">Тренировка C · вторник и четверг</button>
      </div>
      <p class="hint">${next === 'C'
        ? 'Сегодня промежуточная C: 5 упражнений, 3 круга. A и B — в понедельник, среду и пятницу.'
        : `По плану сейчас: ${next}. Во вторник и четверг — промежуточная C.`}</p>
    </section>
    ${accordion('Разминка перед стартом', `${PLAN.warmup.minutes} · таймер и счётчик`, `<div class="info-list">${PLAN.warmup.items.map((item) => infoRow(item.name, item.value)).join('')}</div>`, true)}`;
}

function renderWorkout() {
  const root = $('#workoutRoot');
  if (!root) return;
  const active = state.active;
  const eyebrow = $('#workoutEyebrow');
  const title = $('#workoutTitle');

  if (!active) {
    if (eyebrow) eyebrow.textContent = 'Сейчас';
    if (title) title.textContent = 'Тренировка';
    updateSessionClock();
    root.innerHTML = renderStartScreen();
    return;
  }

  if (eyebrow) eyebrow.textContent = `Тренировка ${active.workout}`;
  if (title) title.textContent = PLAN.workouts[active.workout].title;
  updateSessionClock();

  const step = active.steps[active.step];
  if (!step) {
    root.innerHTML = '';
    return;
  }

  if (step.kind === 'warmup') root.innerHTML = renderWarmupStep();
  else if (step.kind === 'prep') root.innerHTML = renderPrepStep(active, step);
  else if (step.kind === 'ex') root.innerHTML = renderExerciseStep(active, step);
  else if (step.kind === 'rest') root.innerHTML = renderRestStep(active, step);
  else root.innerHTML = renderCooldownStep();
  if (active.hold) updateHoldUI();
}

/* ────────────────────────────────────────────────────────────────
   Оверлей отдыха
   ──────────────────────────────────────────────────────────────── */

function restNextHtml() {
  const active = state.active;
  if (!active) return '';
  const next = active.steps[active.step + 1];
  if (!next) return 'Заминка и завершение';
  if (next.kind === 'ex') {
    const where = next.block === 'abs' ? 'пресс' : `круг ${next.round}`;
    return `Далее: <b>${escapeHtml(next.ex.name)}</b> · ${where}`;
  }
  if (next.kind === 'prep') {
    return `Далее: ${next.phase === 'warmup' ? 'разминка' : 'заминка'} · <b>${escapeHtml(next.item.name)}</b>`;
  }
  if (next.kind === 'cooldown') return 'Далее: заминка';
  if (next.kind === 'warmup') return 'Далее: разминка';
  return '';
}

function showRestOverlay() {
  const active = state.active;
  if (!active || !active.restEndsAt) return;
  const step = active.steps[active.step];
  if (!step || step.kind !== 'rest') return;
  const meta = REST_META[step.restKind] || REST_META.round;
  $('#restKind').textContent = meta.label;
  $('#restCaption').textContent = meta.caption;
  $('#restNext').innerHTML = restNextHtml();
  const overlay = $('#restOverlay');
  overlay.hidden = false;
  document.body.classList.add('no-scroll');
  updateRestUI(Math.max(0, active.restEndsAt - Date.now()));
}

function hideRestOverlay() {
  const overlay = $('#restOverlay');
  if (!overlay) return;
  overlay.hidden = true;
  document.body.classList.remove('no-scroll');
  restTickSecond = null;
  $('#ringFill').classList.remove('is-low');
}

function updateRestUI(remainingMs) {
  const active = state.active;
  if (!active) return;
  const totalMs = Math.max(1, (active.restTotal || 0) * 1000);
  const remaining = Math.max(0, remainingMs);
  const fraction = clamp(remaining / totalMs, 0, 1);
  const seconds = Math.ceil(remaining / 1000);
  $('#restTime').textContent = formatClock(seconds);
  const ring = $('#ringFill');
  ring.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - fraction));
  ring.classList.toggle('is-low', seconds <= 5);
}

function adjustRest(deltaSeconds) {
  const active = state.active;
  if (!active || !active.restEndsAt) return;
  active.restEndsAt += deltaSeconds * 1000;
  if (active.restEndsAt <= Date.now()) {
    advanceStep();
    return;
  }
  active.restTotal = Math.max(1, (active.restTotal || 0) + deltaSeconds);
  saveState();
  updateRestUI(active.restEndsAt - Date.now());
}

function completeRest(finished = true) {
  const active = state.active;
  if (!active) return;
  active.restEndsAt = null;
  saveState();
  if (finished) {
    playBeep('end');
    buzz([60, 40, 60]);
  }
  advanceStep();
}

function tick() {
  const active = state.active;
  if (!active) return;
  updateSessionClock();
  tickHold(active);
  if (!active.restEndsAt) return;
  const remainingMs = active.restEndsAt - Date.now();
  updateRestUI(remainingMs);
  const seconds = Math.ceil(Math.max(0, remainingMs) / 1000);
  if (seconds !== restTickSecond) {
    restTickSecond = seconds;
    if (seconds > 0 && seconds <= 3) playBeep('tick');
  }
  if (remainingMs <= 0) completeRest(true);
}

/* ────────────────────────────────────────────────────────────────
   История
   ──────────────────────────────────────────────────────────────── */

function computeRecords() {
  const best = new Map();
  state.history.forEach((session) => {
    session.entries.forEach((entry) => {
      if (entry.skipped || entry.reps <= 0) return;
      const current = best.get(entry.name);
      if (!current || entry.reps > current.reps) {
        best.set(entry.name, { name: entry.name, reps: entry.reps, unit: entry.unit, date: session.date });
      }
    });
  });
  return [...best.values()].sort((a, b) => b.reps - a.reps);
}

function sessionRows(session) {
  const map = new Map();
  session.entries.forEach((entry) => {
    if (!map.has(entry.name)) map.set(entry.name, { name: entry.name, unit: entry.unit, values: [] });
    map.get(entry.name).values.push(entry.skipped ? '—' : entry.reps);
  });
  return [...map.values()]
    .map((item) => {
      const suffix = item.unit === 'сек' ? ' с' : '';
      return `<div class="session__row"><span>${escapeHtml(item.name)}</span><span>${item.values.join(' / ')}${suffix}</span></div>`;
    })
    .join('');
}

function renderHistory() {
  const root = $('#historyRoot');
  const history = state.history;

  if (!history.length) {
    root.innerHTML = `
      <div class="empty" style="margin-top:8px">
        <div class="empty__icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>
          </svg>
        </div>
        <h2>Пока нет тренировок</h2>
        <p>Завершите первую тренировку — здесь появятся результаты по кругам, график и личные рекорды.</p>
        <button class="btn btn--primary" type="button" data-start="A">Начать тренировку A</button>
      </div>`;
    return;
  }

  const workouts = history.length;
  const sets = history.reduce((sum, item) => sum + item.sets, 0);
  const reps = history.reduce((sum, item) => sum + item.totalReps, 0);
  const duration = history.reduce((sum, item) => sum + item.durationSec, 0);
  const avgDuration = Math.round(duration / workouts);

  const chartSessions = history.slice(0, 8).reverse();
  const maxReps = Math.max(...chartSessions.map((item) => item.totalReps), 1);
  const chart = chartSessions
    .map((item) => {
      const height = Math.max(6, Math.round((item.totalReps / maxReps) * 78));
      return `
        <div class="chart__col" title="${escapeHtml(formatShortDate(item.date))}: ${item.totalReps} повт.">
          <span class="chart__val">${item.totalReps}</span>
          <div class="chart__bar" style="height:${height}%"></div>
          <span class="chart__date">${formatShortDate(item.date)}</span>
        </div>`;
    })
    .join('');

  const records = computeRecords();
  const recordRows = records
    .slice(0, 6)
    .map(
      (record, index) => `
      <div class="record">
        <span class="record__rank">${index + 1}</span>
        <span class="record__name">${escapeHtml(record.name)}</span>
        <span class="record__val">${record.reps} ${record.unit === 'сек' ? 'с' : 'повт.'} · ${formatShortDate(record.date)}</span>
      </div>`
    )
    .join('');

  const sessionRowsHtml = history
    .slice(0, 20)
    .map((session) => {
      const dropped = session.drops && session.drops.length;
      return `
      <details class="session">
        <summary>
          <span class="session__main">
            <span class="session__date">${formatShortDate(session.date)} · тренировка ${session.workout}${dropped ? ' · повторения упали' : ''}</span>
            <span class="session__meta">${session.sets} ${plural(session.sets, ['подход', 'подхода', 'подходов'])} · ${session.totalReps} ${plural(session.totalReps, ['повторение', 'повторения', 'повторений'])}</span>
          </span>
          <span class="session__dur">${formatDuration(session.durationSec)}</span>
          <svg class="session__chev" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m9 5 7 7-7 7"/>
          </svg>
        </summary>
        <div class="session__body">${sessionRows(session)}</div>
      </details>`;
    })
    .join('');

  root.innerHTML = `
    <div class="stats-grid">
      <div class="stat-card"><span class="stat-card__value">${workouts}</span><span class="stat-card__label">${plural(workouts, ['тренировка', 'тренировки', 'тренировок'])}</span></div>
      <div class="stat-card"><span class="stat-card__value">${sets}</span><span class="stat-card__label">${plural(sets, ['подход', 'подхода', 'подходов'])}</span></div>
      <div class="stat-card"><span class="stat-card__value">${reps}</span><span class="stat-card__label">${plural(reps, ['повторение', 'повторения', 'повторений'])}</span></div>
      <div class="stat-card"><span class="stat-card__value">${Math.round(avgDuration / 60)}<small> мин</small></span><span class="stat-card__label">в среднем</span></div>
    </div>

    <div class="panel">
      <div class="panel__head">
        <div>
          <p class="panel__title">Повторения по тренировкам</p>
          <p class="panel__sub">${chartSessions.length === 1 ? 'Последняя тренировка' : `Последние ${chartSessions.length} ${plural(chartSessions.length, ['тренировка', 'тренировки', 'тренировок'])}`}</p>
        </div>
      </div>
      <div class="chart">${chart}</div>
    </div>

    <div class="panel">
      <div class="panel__head">
        <div>
          <p class="panel__title">Личные рекорды</p>
          <p class="panel__sub">Лучший подход за всё время</p>
        </div>
      </div>
      <div class="records">${recordRows}</div>
    </div>

    <p class="card__title" style="margin:18px 2px 8px">Тренировки</p>
    <div class="sessions">${sessionRowsHtml}</div>
    <p class="hint" style="margin-top:10px">Если в 3-м круге повторения падают на 2 и больше — уменьшите на 1–2 или увеличьте отдых между кругами.</p>`;
}

/* ────────────────────────────────────────────────────────────────
   Техника упражнения
   ──────────────────────────────────────────────────────────────── */

function detailImages(id) {
  if (DETAIL_FALLBACK_IMAGES[id]) return DETAIL_FALLBACK_IMAGES[id];
  const base = `${DETAIL_IMAGE_BASE}${encodeURIComponent(id)}/`;
  return [`${base}0.jpg`, `${base}1.jpg`];
}

function labelFrom(map, value, fallback = '') {
  if (!value) return fallback;
  return map[value] || value;
}

function openDetail(id, name) {
  const data = DETAILS[id];
  if (!data) {
    showToast(
      Object.keys(DETAILS).length
        ? 'Описание не найдено'
        : 'Описания не загрузились: Настройки → Проверить обновление'
    );
    return;
  }
  detailContext = { id, name: name || data.n || 'Упражнение' };
  renderDetail();
  const dialog = $('#detailDialog');
  if (!dialog.open) dialog.showModal();
}

function renderDetail() {
  const ctx = detailContext;
  if (!ctx) return;
  const data = DETAILS[ctx.id];
  if (!data) return;

  $('#detailTitle').textContent = ctx.name;
  const muscles = [...new Set([...(data.m || []), ...(data.s || [])])]
    .map((muscle) => labelFrom(MUSCLE_LABELS, muscle))
    .filter(Boolean);

  const tags = [];
  if (data.e) tags.push(labelFrom(EQUIPMENT_LABELS, data.e));
  if (data.l) tags.push(labelFrom(LEVEL_LABELS, data.l));
  if (data.c) tags.push(labelFrom(CATEGORY_LABELS, data.c));

  const images = detailImages(ctx.id);
  const steps = (data.i || []).map((step) => String(step).trim()).filter(Boolean);

  $('#detailBody').innerHTML = `
    <div class="detail-gallery" id="detailGallery">
      ${images
        .map(
          (src, index) => `
        <figure class="detail-shot">
          <img src="${escapeHtml(src)}" alt="${escapeHtml(ctx.name)} — изображение ${index + 1}" loading="lazy" decoding="async" referrerpolicy="no-referrer">
          <figcaption>${index + 1} / ${images.length}</figcaption>
        </figure>`
        )
        .join('')}
      <div class="detail-shot detail-shot--failed" id="detailGalleryFallback" hidden>
        <span>Изображение недоступно без интернета</span>
      </div>
    </div>

    <div class="detail-content">
      ${tags.length ? `<div class="detail-tags">${tags.map((tag) => `<span class="detail-tag">${escapeHtml(tag)}</span>`).join('')}</div>` : ''}
      ${
        muscles.length
          ? `<div class="detail-muscles">
              <span class="field__label">Работают мышцы</span>
              <p>${escapeHtml(muscles.join(' · '))}</p>
            </div>`
          : ''
      }
      <section class="detail-section">
        <h3>Как выполнять</h3>
        ${
          steps.length
            ? `<ol class="detail-steps">${steps.map((step) => `<li>${escapeHtml(step)}</li>`).join('')}</ol>`
            : '<p class="detail-empty">Пошаговое описание для этого упражнения пока недоступно.</p>'
        }
      </section>
      <p class="detail-source">
        Описание и фото: <a href="${DETAIL_SOURCE_URL}" target="_blank" rel="noopener noreferrer">free-exercise-db</a>,
        общественное достояние (Unlicense).
      </p>
    </div>`;

  $('#detailBody').scrollTop = 0;
  bindDetailImages();
  $('#detailActions').innerHTML = '<button class="btn btn--ghost btn--block" type="button" data-detail-action="close">Закрыть</button>';
}

function bindDetailImages() {
  const gallery = $('#detailGallery');
  if (!gallery) return;
  [...gallery.querySelectorAll('img')].forEach((img) => {
    const fail = () => {
      const shot = img.closest('.detail-shot');
      if (shot) shot.remove();
      const left = gallery.querySelectorAll('img').length;
      if (!left) {
        const fallback = $('#detailGalleryFallback');
        if (fallback) fallback.hidden = false;
      }
    };
    img.addEventListener('error', fail, { once: true });
    if (img.complete && img.naturalWidth === 0) fail();
  });
}

/* ────────────────────────────────────────────────────────────────
   Настройки, вкладки, установка
   ──────────────────────────────────────────────────────────────── */

function renderSettings() {
  const presets = $('#transitionPresets');
  if (presets) {
    presets.innerHTML = [0, 10, 15, 20]
      .map(
        (value) => `<button class="preset${state.settings.transition === value ? ' is-active' : ''}" type="button" data-transition="${value}">${value === 0 ? 'Без паузы' : `${value} с`}</button>`
      )
      .join('');
  }
  const absPresets = $('#absRoundPresets');
  if (absPresets) {
    absPresets.innerHTML = [2, 3]
      .map(
        (value) => `<button class="preset${state.settings.absRounds === value ? ' is-active' : ''}" type="button" data-abs-rounds="${value}">${value} ${plural(value, ['круг', 'круга', 'кругов'])}${value === 2 ? ' · старт' : ''}</button>`
      )
      .join('');
  }
  const sound = $('#settingSound');
  const vibrate = $('#settingVibrate');
  if (sound) sound.checked = state.settings.sound;
  if (vibrate) vibrate.checked = state.settings.vibrate;
  const version = $('#appVersionHint');
  if (version) version.textContent = `Данные хранятся только на этом устройстве · версия ${APP_VERSION}`;
}

function switchTab(tab) {
  if (!['plan', 'workout', 'history'].includes(tab)) tab = 'plan';
  currentTab = tab;
  $$('.view').forEach((view) => {
    const isCurrent = view.id === `view-${tab}`;
    view.hidden = !isCurrent;
    view.classList.toggle('is-active', isCurrent);
  });
  $$('.tab').forEach((button) => button.classList.toggle('is-active', button.dataset.tab === tab));
  window.scrollTo({ top: 0, behavior: 'auto' });
}

function renderAll() {
  renderPlan();
  renderWorkout();
  renderHistory();
  renderSettings();
  updateSessionClock();
}

async function requestWakeLock() {
  if (!('wakeLock' in navigator)) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
  } catch (error) {
    wakeLock = null;
  }
}

function releaseWakeLock() {
  if (wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
}

/* ────────────────────────────────────────────────────────────────
   События
   ──────────────────────────────────────────────────────────────── */

document.addEventListener('click', (event) => {
  const start = event.target.closest('[data-start]');
  if (start) {
    startWorkout(start.dataset.start);
    return;
  }

  const detail = event.target.closest('[data-detail]');
  if (detail) {
    openDetail(detail.dataset.detail, detail.dataset.name);
    return;
  }

  const rep = event.target.closest('[data-rep]');
  if (rep) {
    adjustReps(Number(rep.dataset.rep));
    return;
  }

  const repPreset = event.target.closest('[data-setrep]');
  if (repPreset) {
    setReps(Number(repPreset.dataset.setrep));
    return;
  }

  const holdAction = event.target.closest('[data-hold]');
  if (holdAction) {
    if (holdAction.dataset.hold === 'toggle') toggleHold();
    else adjustHold(holdAction.dataset.hold === 'minus' ? -15 : 15);
    return;
  }

  if (event.target.closest('#logBtn')) {
    const step = currentStep();
    if (!step) return;
    if (step.kind === 'ex') logCurrent(false);
    else if (step.kind === 'prep') advanceStep();
    return;
  }
  if (event.target.closest('#skipExerciseBtn')) {
    const step = currentStep();
    if (step && step.kind === 'ex') logCurrent(true);
    else if (step) advanceStep();
    return;
  }
  if (event.target.closest('#warmupDoneBtn') || event.target.closest('#skipWarmupBtn')) {
    advanceStep();
    return;
  }
  if (event.target.closest('#finishWorkoutBtn')) {
    finishWorkout(false);
    return;
  }
  if (event.target.closest('#cancelWorkoutBtn')) {
    cancelActive();
    return;
  }
  if (event.target.closest('#restSkipBtn')) {
    advanceStep();
    return;
  }

  const restAction = event.target.closest('[data-rest]');
  if (restAction) {
    if (restAction.dataset.rest === 'skip') completeRest(false);
    else adjustRest(restAction.dataset.rest === 'minus' ? -15 : 15);
    return;
  }

  const closeDetail = event.target.closest('[data-detail-action="close"]');
  if (closeDetail) {
    $('#detailDialog').close();
  }
});

$$('[data-close]').forEach((button) => {
  button.addEventListener('click', () => {
    const dialog = document.getElementById(button.dataset.close);
    if (dialog) dialog.close();
  });
});

on('#settingsBtn', 'click', () => {
  renderSettings();
  const dialog = $('#settingsDialog');
  if (!dialog.open) dialog.showModal();
});

on('#transitionPresets', 'click', (event) => {
  const button = event.target.closest('[data-transition]');
  if (!button) return;
  state.settings.transition = clamp(Number(button.dataset.transition) || 0, 0, 20);
  saveState();
  renderSettings();
  renderPlan();
});

on('#absRoundPresets', 'click', (event) => {
  const button = event.target.closest('[data-abs-rounds]');
  if (!button) return;
  state.settings.absRounds = Number(button.dataset.absRounds) === 3 ? 3 : 2;
  saveState();
  renderSettings();
  renderPlan();
  showToast(`Блок пресса: ${state.settings.absRounds} ${plural(state.settings.absRounds, ['круг', 'круга', 'кругов'])}`);
});

on('#settingSound', 'change', (event) => {
  state.settings.sound = event.target.checked;
  saveState();
});

on('#settingVibrate', 'change', (event) => {
  state.settings.vibrate = event.target.checked;
  saveState();
});

on('#updateAppBtn', 'click', async () => {
  const button = $('#updateAppBtn');
  if (!navigator.onLine) {
    showToast('Нет интернета — обновиться не получится');
    return;
  }
  button.disabled = true;
  button.textContent = 'Обновляем…';
  try {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith('circuit-pwa-')).map((key) => caches.delete(key)));
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((registration) => registration.unregister()));
    }
  } catch (error) {
    /* перезагрузка всё равно попробует взять свежие файлы из сети */
  }
  button.textContent = 'Готово, перезагружаем…';
  location.reload();
});

on('#clearHistoryBtn', 'click', async () => {
  const confirmed = await askConfirm({
    title: 'Очистить историю?',
    text: 'Все завершённые тренировки, график и рекорды будут удалены. Программа останется.',
    okText: 'Очистить',
    danger: true,
  });
  if (!confirmed) return;
  state.history = [];
  saveState();
  renderAll();
  $('#settingsDialog').close();
  showToast('История очищена');
});

on('#resetAllBtn', 'click', async () => {
  const confirmed = await askConfirm({
    title: 'Сбросить всё?',
    text: 'История и текущая тренировка будут удалены, настройки вернутся к стандартным.',
    okText: 'Сбросить',
    danger: true,
  });
  if (!confirmed) return;
  hideRestOverlay();
  releaseWakeLock();
  state = defaultState();
  saveState();
  renderAll();
  switchTab('plan');
  $('#settingsDialog').close();
  showToast('Все данные сброшены');
});

on('#confirmOk', 'click', () => {
  const dialog = $('#confirmDialog');
  dialog.returnValue = 'confirm';
  dialog.close();
});

on('#confirmCancel', 'click', () => {
  const dialog = $('#confirmDialog');
  dialog.returnValue = 'cancel';
  dialog.close();
});

on('#confirmDialog', 'close', () => {
  const resolver = confirmResolver;
  confirmResolver = null;
  const dialog = $('#confirmDialog');
  if (resolver) resolver(dialog.returnValue === 'confirm');
});

on('#resultCloseBtn', 'click', () => $('#resultDialog').close());
on('#resultHistoryBtn', 'click', () => {
  $('#resultDialog').close();
  switchTab('history');
});

on('#detailDialog', 'close', () => {
  detailContext = null;
});

$$('.tab').forEach((button) => {
  button.addEventListener('click', () => switchTab(button.dataset.tab));
});

on('#installBtn', 'click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  try {
    await deferredInstallPrompt.userChoice;
  } catch (error) {
    /* пользователь закрыл окно установки */
  }
  deferredInstallPrompt = null;
  $('#installBtn').hidden = true;
});

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  const button = $('#installBtn');
  if (button) button.hidden = false;
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  const button = $('#installBtn');
  if (button) button.hidden = true;
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.active) {
    requestWakeLock();
    tick();
  }
});

/* ────────────────────────────────────────────────────────────────
   Запуск
   ──────────────────────────────────────────────────────────────── */

function restoreActive() {
  const active = state.active;
  if (!active) return;
  if (active.restEndsAt) {
    switchTab('workout');
    renderWorkout();
    showRestOverlay();
    return;
  }
  const step = active.steps[active.step];
  if (step && step.kind === 'rest') {
    switchTab('workout');
    advanceStep();
    return;
  }
  if (step && step.kind === 'ex' && active.reps == null) active.reps = step.ex.min;
  if (step && (step.kind === 'ex' || step.kind === 'prep')) {
    if (step.kind === 'prep' && step.item.kind === 'reps' && active.reps == null) {
      active.reps = step.item.reps;
    }
    if (isTimedStep(step)) {
      if (!active.hold) initHold(step);
    } else {
      active.hold = null;
    }
    saveState();
  }
  switchTab('workout');
  renderWorkout();
}

function init() {
  state = loadState() || defaultState();
  if (!state.active) {
    renderAll();
    switchTab('plan');
  } else {
    renderAll();
    restoreActive();
  }

  setInterval(tick, 250);

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }
}

init();
