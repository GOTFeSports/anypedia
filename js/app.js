import { limits } from './limits.js';
import { autoDescription } from './autodesc.js';
// Anypedia — страницы турниров.
// Данные: tournaments/<slug>/{information,roster,result}.json (список, статистика и матчи — tournaments/index.json)

const app = document.getElementById('app');
const cache = new Map();
let currentCtx = null; // данные открытой страницы турнира (нужны для картинки-афиши)

/* ---------- Утилиты ---------- */

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const enc = (s) => esc(encodeURIComponent(s));
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? esc(u) : '');
const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);
const num = (n) => (n == null || n === '' || isNaN(Number(n)) ? '—' : Number(n).toLocaleString('ru-RU'));
const hasScore = (m) => m.score1 != null && m.score2 != null && m.score1 !== '' && m.score2 !== '' && !isNaN(m.score1) && !isNaN(m.score2);

// Сайт может стоять не в корне домена (GitHub Pages: /anypedia/) — адрес берётся из <base href> в index.html
const BASE = new URL(document.baseURI).pathname.replace(/[^/]*$/, '');

// Путь к файлу: полный URL как есть, иначе относительно base
const asset = (base, p) =>
  !p ? '' : /^https?:\/\//i.test(p) ? esc(p) : esc(base + String(p).split('/').map(encodeURIComponent).join('/'));

// Язык трансляции: подпись из двух букв. Без внешних картинок — флаги с чужого CDN могли не грузиться у части провайдеров.
const flag = (cc) =>
  /^[a-z]{2}$/i.test(cc || '') ? `<span class="flag" title="${esc(cc.toUpperCase())}">${esc(cc.toUpperCase())}</span>` : '';


// Логотип по умолчанию: цветной кружок с инициалами (цвет зависит от названия)
function initials(name) {
  const words = String(name || '').trim().split(/\s+/).filter((w) => /^[\p{L}\d]/u.test(w) && !(w.length === 1 && /\p{Ll}/u.test(w)));
  const text = words.length >= 2 ? words[0][0] + words[1][0] : (words[0] || String(name || '?')).slice(0, 2);
  return text.toUpperCase();
}
function hue(name) {
  let h = 0;
  for (const ch of String(name || '')) h = (h * 31 + ch.codePointAt(0)) % 360;
  return h;
}
const mono = (name, size = '') =>
  `<span class="tlogo mono ${size}" style="--h:${hue(name)}" aria-hidden="true">${esc(initials(name))}</span>`;

const STATUS = { upcoming: 'Скоро', live: 'Идёт сейчас', finished: 'Завершён' };

// Статус считается сам по датам и результатам, поэтому его не нужно менять вручную:
// есть победитель → завершён; сегодня раньше начала → скоро; между началом и концом → идёт сейчас; после конца → завершён.
// Явно заданные в information.json "live" и "finished" учитываются, "upcoming" — нет (это значение по умолчанию).
function effectiveStatus(t) {
  if (t.winner) return 'finished';
  if (t.status === 'live' || t.status === 'finished') return t.status;
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const start = t.date_start, end = t.date_end || t.date_start;
  if (!start) return 'upcoming';
  if (today > end) return 'finished';
  if (today >= start) {
    // В день старта до указанного start_time турнир ещё «Скоро» (и идёт обратный отсчёт)
    if (today === start && hasTime(t) && Date.now() < startMs(t)) return 'upcoming';
    return 'live';
  }
  return 'upcoming';
}
/* ---------- Обратный отсчёт до старта ---------- */

// Время старта: date_start + необязательные start_time ("18:00") и timezone ("МСК", "+03:00", "UTC+5"); по умолчанию МСК.
function tzMinutes(tz) {
  const v = String(tz ?? '').trim().toUpperCase().replace(/^UTC|^GMT/, '');
  if (!v || v === 'MSK' || v === 'МСК') return 180;
  const m = v.match(/^([+-])?(\d{1,2})(?::?(\d{2}))?$/);
  return m ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +(m[3] || 0)) : 180;
}
const tzLabel = (tz) => {
  const m = tzMinutes(tz);
  if (m === 180) return 'МСК';
  const a = Math.abs(m);
  return `UTC${m < 0 ? '−' : '+'}${Math.floor(a / 60)}${a % 60 ? `:${String(a % 60).padStart(2, '0')}` : ''}`;
};
const hasTime = (t) => /^\d{1,2}:\d{2}$/.test(String(t.start_time ?? '').trim());
function startMs(t) {
  if (!t.date_start) return null;
  const [hh, mm] = hasTime(t) ? String(t.start_time).trim().split(':').map(Number) : [0, 0];
  const [Y, M, D] = String(t.date_start).split('-').map(Number);
  if (!Y || !M || !D) return null;
  return Date.UTC(Y, M - 1, D, hh, mm) - tzMinutes(t.timezone) * 60000;
}
const plural = (n, a, b, c) => (n % 10 === 1 && n % 100 !== 11 ? a : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? b : c);
function cdText(ms, precise, date) {
  const left = ms - Date.now();
  if (left <= 0) return 'Турнир начинается';
  if (!precise && date) {
    // без времени считаем календарные дни до даты старта
    const [Y, M, D] = date.split('-').map(Number), n = new Date();
    const days = Math.round((Date.UTC(Y, M - 1, D) - Date.UTC(n.getFullYear(), n.getMonth(), n.getDate())) / 86400000);
    return days >= 2 ? `через ${days} ${plural(days, 'день', 'дня', 'дней')}` : days === 1 ? 'завтра' : 'сегодня';
  }
  const sec = Math.floor(left / 1000);
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60;
  const p2 = (n) => String(n).padStart(2, '0');
  if (precise) return `${d ? `${d} ${plural(d, 'день', 'дня', 'дней')} ` : ''}${p2(h)}:${p2(m)}:${p2(x)}`;
  // время старта не указано — считаем по дням
  return d >= 2 ? `Через ${d} ${plural(d, 'день', 'дня', 'дней')}` : d === 1 ? 'Завтра' : 'Сегодня';
}
function countdown(t, status, cls = '') {
  if (status !== 'upcoming') return '';
  const ms = startMs(t);
  if (ms == null || ms <= Date.now()) return '';
  const precise = hasTime(t);
  return `<span class="cd ${cls}" data-cd="${ms}" data-precise="${precise ? 1 : 0}" data-date="${esc(t.date_start)}"><span class="cd-l">${precise ? 'До старта' : 'Старт'}</span> <b>${cdText(ms, precise, t.date_start)}</b></span>`;
}
let cdTimer = null;
function tickCountdowns() {
  const els = document.querySelectorAll('[data-cd]');
  if (!els.length) { clearInterval(cdTimer); cdTimer = null; return; }
  els.forEach((el) => {
    const b = el.querySelector('b');
    const txt = cdText(+el.dataset.cd, el.dataset.precise === '1', el.dataset.date);
    if (b && b.textContent !== txt) b.textContent = txt;
  });
}
const startCountdowns = () => { if (!cdTimer && document.querySelector('[data-cd]')) cdTimer = setInterval(tickCountdowns, 1000); };

const badge = (s) => `<span class="badge st-${esc(s)}">${esc(STATUS[s] || s || '')}</span>`;

const toDate = (d) => (d ? new Date(`${d}T00:00:00`) : null);
function fmtDate(d) {
  const x = toDate(d);
  if (!x) return '';
  return isNaN(x) ? esc(d) : x.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }).replace(/ г\.$/, '');
}
const shortDate = (d) => {
  const x = toDate(d);
  return x && !isNaN(x) ? x.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }).replace('.', '') : '';
};
function dateRange(a, b) {
  if (!a && !b) return 'Дата уточняется';
  if (!a || !b || a === b) return fmtDate(a || b);
  const x = toDate(a), y = toDate(b);
  if (!isNaN(x) && !isNaN(y) && x.getMonth() === y.getMonth() && x.getFullYear() === y.getFullYear()) {
    return `${x.getDate()}–${fmtDate(b)}`;
  }
  return `${fmtDate(a)} — ${fmtDate(b)}`;
}

function getJson(url) {
  if (!cache.has(url)) {
    cache.set(
      url,
      fetch(url, { cache: 'no-cache' })
        .then((r) => {
          // При rewrites на index.html отсутствующий файл приходит как HTML с кодом 200 — считаем его «не найден»
          if (r.ok) return (r.headers.get('content-type') || '').includes('json') ? r.json() : null;
          if (r.status === 404) return null;
          throw new Error(`${url} — ${r.status}`);
        })
        .catch((e) => {
          cache.delete(url);
          throw e;
        }),
    );
  }
  return cache.get(url);
}

/* ---------- Команды: логотип, чип, аббревиатура ---------- */

const hasLogo = (ctx, name) => !!ctx.teams.get(name)?.logo;

// Логотип команды; если не задан — кружок с инициалами
function tlogo(ctx, name, size = '') {
  const t = ctx.teams.get(name);
  if (!t?.logo) return mono(name, size);
  return `<img class="tlogo ${size}" src="${asset(ctx.base, t.logo)}" alt="" loading="lazy">`;
}
const teamChip = (ctx, name) =>
  name
    ? `<span class="chip">${tlogo(ctx, name)}<span class="txt">${esc(name)}</span></span>`
    : `<span class="chip tbd"><span class="txt">Определится</span></span>`;

function abbr(name) {
  const words = String(name).trim().split(/\s+/);
  if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
  return words.map((w) => (/^\d+$/.test(w) ? w : w[0].toUpperCase())).join('');
}
// Короткая метка соперника в таблицах: свой логотип или аббревиатура
const teamMark = (ctx, name) =>
  hasLogo(ctx, name) ? tlogo(ctx, name) : `<span class="abbr">${esc(abbr(name))}</span>`;

/* ---------- Главная ---------- */

const ORDER = { live: 0, upcoming: 1, finished: 2 };
function sortTournaments(list) {
  const d = (t) => String(t.date_start ?? '');
  return [...list].sort(
    (a, b) =>
      (ORDER[a.status] ?? 3) - (ORDER[b.status] ?? 3) ||
      (a.status === 'finished' ? d(b).localeCompare(d(a)) : d(a).localeCompare(d(b))),
  );
}

const tourLogo = (t, size) =>
  t.logo
    ? `<img class="tlogo ${size}" src="${asset(`tournaments/${encodeURIComponent(t.slug)}/`, t.logo)}" alt="" loading="lazy">`
    : mono(t.name, size);
const matchLogo = (p, name) => (p ? `<img class="tlogo sm" src="${asset('', p)}" alt="" loading="lazy">` : mono(name, 'sm'));

const tournamentCard = (t) => `
  <a class="card tcard" href="${BASE}${enc(t.slug)}">
    <div class="tcard-top">${badge(t.status)}<span class="muted">${dateRange(t.date_start, t.date_end)}</span></div>
    <div class="tcard-title">${tourLogo(t, 'lg')}<h3>${esc(t.name)}</h3></div>
    <dl class="mini">
      ${t.prize_pool ? `<div><dt>Призовой фонд</dt><dd>${esc(t.prize_pool)}</dd></div>` : ''}
      ${limits(t).map((l) => `<div><dt>${l.label}</dt><dd>${num(l.value)}</dd></div>`).join('')}
      <div><dt>Команд</dt><dd>${t.teams_count || '—'}</dd></div>
      ${t.winner ? `<div><dt>Победитель</dt><dd>${esc(t.winner)}</dd></div>` : ''}
    </dl>
  </a>`;

function featureCard(t) {
  const fact = (label, value) => (value ? `<div><dt>${label}</dt><dd>${value}</dd></div>` : '');
  const chips = (t.sections || [])
    .slice(0, 5)
    .map((s) => `<a class="pill-link" href="${BASE}${enc(t.slug)}/${enc(s.id)}">${esc(s.label)}</a>`)
    .join('');
  return `
    <article class="feature">
      <a class="f-head" href="${BASE}${enc(t.slug)}">
        <span class="f-kicker">${esc(STATUS[t.status] || '')}${t.organizer ? ` · ${esc(t.organizer)}` : ''}</span>
        <span class="f-title">${esc(t.name)}</span>
        ${countdown(t, t.status, 'on-grad')}
      </a>
      <div class="f-body">
        ${tourLogo(t, 'xl')}
        <dl class="f-facts">
          ${fact('Даты', dateRange(t.date_start, t.date_end) + (hasTime(t) ? esc(`, ${String(t.start_time).trim()} ${tzLabel(t.timezone)}`) : ''))}
          ${fact('Призовой фонд', esc(t.prize_pool))}
          ${limits(t).map((l) => fact(l.label, num(l.value))).join('')}
          ${fact('Команд', t.teams_count || '')}
          ${t.winner ? fact('Победитель', `<span class="chip">${matchLogo(t.winner_logo, t.winner)}<span class="txt">${esc(t.winner)}</span></span>`) : ''}
        </dl>
      </div>
      ${chips ? `<nav class="f-links">${chips}</nav>` : ''}
    </article>`;
}

function matchRow(m, withStage = true) {
  const wo = !hasScore(m) && (m.winner === 1 || m.winner === 2);
  const known = hasScore(m) || wo;
  const s1 = wo ? (m.winner === 1 ? 1 : 0) : +m.score1, s2 = wo ? (m.winner === 2 ? 1 : 0) : +m.score2;
  const c1 = known ? (s1 > s2 ? 'win' : s1 < s2 ? 'lose' : '') : '';
  const c2 = known ? (s2 > s1 ? 'win' : s2 < s1 ? 'lose' : '') : '';
  return `
    <a class="mrow" href="${BASE}${enc(m.slug)}">
      <div class="mtop"><span class="mt-name">${esc(m.tournament)}${withStage && m.stage ? ` · ${esc(m.stage)}` : ''}</span>${m.date ? `<span>${esc(shortDate(m.date))}</span>` : ''}</div>
      <div class="mbody">
        <span class="side l ${c1}"><span class="txt">${esc(m.team1)}</span>${matchLogo(m.logo1, m.team1)}</span>
        <span class="mscore">${wo ? (m.winner === 1 ? 'W:L' : 'L:W') : known ? `${s1}:${s2}` : 'vs'}</span>
        <span class="side r ${c2}">${matchLogo(m.logo2, m.team2)}<span class="txt">${esc(m.team2)}</span></span>
      </div>
    </a>`;
}

const TROPHY = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4zM17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/></svg>`;

async function homeView() {
  const idx = await getJson('tournaments/index.json');
  if (!idx) throw new Error('tournaments/index.json не найден — запустите npm run build');
  const list = sortTournaments((idx.tournaments || []).map((t) => ({ ...t, status: effectiveStatus(t) })));
  const stats = idx.stats || {};
  const mt = idx.matches || { upcoming: [], completed: [] };

  const hero = `
    <section class="hero">
      <h1>Турниры Dota 2 с ограничением по ПТС</h1>
      <p>Anypedia — энциклопедия турниров по Dota 2 с ограничением по ПТС. Составы команд, сетки, результаты и призовые места любительской и полупрофессиональной сцены СНГ собраны на одной странице для каждого турнира.</p>
      <div class="stats">
        <div class="stat"><b>${num(stats.tournaments ?? list.length)}</b><span>Турниров</span></div>
        <div class="stat"><b>${num(stats.teams ?? 0)}</b><span>Команд</span></div>
        <div class="stat"><b>${num(stats.matches ?? 0)}</b><span>Матчей сыграно</span></div>
        <div class="stat"><b>${num(list.filter((t) => t.status === 'finished').length)}</b><span>Завершено</span></div>
      </div>
    </section>`;

  if (!list.length) {
    return `${hero}<div class="empty" style="margin-top:28px">Турниры скоро появятся. Загляните позже.</div>`;
  }

  const [feat, ...rest] = list;
  const groups = [['live', 'Идут сейчас'], ['upcoming', 'Скоро'], ['finished', 'Завершённые']]
    .map(([k, label]) => {
      const items = rest.filter((t) => t.status === k);
      return items.length ? `<h2>${label}</h2><div class="grid">${items.map(tournamentCard).join('')}</div>` : '';
    })
    .join('');

  const startTab = mt.upcoming?.length ? 'upcoming' : 'completed';
  const pane = (key, empty) => {
    const items = mt[key] || [];
    return `<div class="mlist" data-pane="${key}"${key === startTab ? '' : ' hidden'}>${
      items.length ? items.map((m) => matchRow(m)).join('') : `<div class="mempty">${empty}</div>`
    }</div>`;
  };
  const tab = (key, label) => `<button type="button" data-mtab="${key}" class="${key === startTab ? 'on' : ''}">${label}</button>`;

  const winners = list.filter((t) => t.status === 'finished' && t.winner);
  const winnersHtml = winners.length
    ? `<section class="panel">
        <div class="panel-h">Победители</div>
        <ul class="wlist">${winners
          .slice(0, 8)
          .map(
            (t) =>
              `<li><a href="${BASE}${enc(t.slug)}"><span class="wt">${esc(t.name)}</span><span class="wn">${TROPHY}${matchLogo(t.winner_logo, t.winner)}<span class="txt">${esc(t.winner)}</span></span></a></li>`,
          )
          .join('')}</ul>
      </section>`
    : '';

  return `
    ${hero}
    <div class="home">
      <div class="home-main">
        ${featureCard(feat)}
        ${groups}
      </div>
      <aside class="home-side">
        <section class="panel">
          <div class="panel-h">Матчи</div>
          <div class="mtabs">${tab('upcoming', 'Предстоящие')}${tab('completed', 'Завершённые')}</div>
          ${pane('upcoming', 'Предстоящих матчей нет')}${pane('completed', 'Сыгранных матчей пока нет')}
        </section>
        ${winnersHtml}
      </aside>
    </div>`;
}

/* ---------- Инфобокс ---------- */

const LINK_LABELS = {
  challonge: 'Challonge', registration: 'Регистрация', rules: 'Регламент', stream: 'Трансляция', discord: 'Discord', telegram: 'Telegram',
  vk: 'VK', youtube: 'YouTube', twitch: 'Twitch', site: 'Сайт', telegram_chat: 'Чат', chat: 'Чат', gridsport: 'Gridsport', gridsport_org: 'Gridsport',
};
const TYPES = { online: 'Онлайн', lan: 'LAN', hybrid: 'Онлайн + LAN' };

function infobox(ctx) {
  const i = ctx.info;
  const row = (label, value) => (value ? `<div class="ib-row"><dt>${label}</dt><dd>${value}</dd></div>` : '');
  const lines = (v) => arr(v).map(esc).join('<br>');
  const teamsCount = ctx.roster?.teams?.length || '';

  const links = Object.entries(i.links || {})
    .filter(([, u]) => safeUrl(u))
    .map(([k, u]) => `<a class="pill-link" href="${safeUrl(u)}" target="_blank" rel="noopener noreferrer">${esc(LINK_LABELS[k] || k)}</a>`)
    .join('');

  return `
    <aside class="infobox">
      <div class="ib-title">${esc(i.name)}</div>
      ${i.logo ? `<div class="ib-logo"><img src="${asset(ctx.base, i.logo)}" alt=""></div>` : ''}
      <div class="ib-head">Информация о турнире</div>
      <dl>
        ${row('Серия', esc(i.series))}
        ${row('Организатор', esc(i.organizer))}
        ${row('Спонсоры', lines(i.sponsors))}
        ${row('Тип', esc(TYPES[i.type] || i.type))}
        ${row('Локация', esc(i.location))}
        ${row('Формат', lines(i.format))}
        ${row('Призовой фонд', esc(i.prize_pool))}
        ${limits(i).map((l) => row(l.label, num(l.value))).join('')}
        ${row('Начало', i.date_start ? fmtDate(i.date_start) + (hasTime(i) ? esc(`, ${String(i.start_time).trim()} ${tzLabel(i.timezone)}`) : '') : '')}
        ${row('Окончание', fmtDate(i.date_end))}
        ${row('Игра', esc(i.game || 'Dota 2'))}
        ${row('Версия', esc(i.version))}
        ${row('Команд', teamsCount)}
      </dl>
      ${links ? `<div class="ib-head">Ссылки</div><div class="ib-links">${links}</div>` : ''}
      <div class="ib-head">Картинка для поста</div>
      <div class="ib-links">
        <button type="button" class="pill-link" data-card="landscape" title="1280×720 — для поста в Telegram">Афиша 16:9</button>
        <button type="button" class="pill-link" data-card="square" title="1080×1080">Квадрат</button>
        <button type="button" class="pill-link" data-card="story" title="1080×1920 — для сторис">Сторис</button>
      </div>
    </aside>`;
}

/* ---------- Участники ---------- */

const TEAM_STATUS = { invited: 'Приглашена', qualified: 'Квалификация', registered: 'Зарегистрирована', disqualified: 'Дисквалифицирована' };

function participantsSection(ctx) {
  const teams = ctx.roster?.teams || [];
  if (!teams.length) {
    const reg = ctx.info.links?.registration;
    const hint = ctx.status === 'finished' ? 'Состав участников для этого турнира не добавлен.' : 'Список участников появится после окончания регистрации.';
    return `<section id="participants"><h2>Участники</h2><div class="empty soft"><p>${hint}</p>${reg && ctx.status !== 'finished' ? `<a class="btn" href="${safeUrl(reg)}" target="_blank" rel="noopener noreferrer">Зарегистрироваться</a>` : ''}</div></section>`;
  }
  // Строка «статус / квалификация» есть у всех карточек, если она есть хотя бы у одной — так карточки выровнены
  const anyMeta = teams.some((t) => t.status || t.qualifier);

  const li = (p, badgeHtml) =>
    `<li><span class="nick" title="${esc(p.nick)}">${esc(p.nick)}</span>${badgeHtml}</li>`;

  const cards = teams
    .map((t) => {
      const players = (t.players || []).map((p, i) => li(p, `<span class="pos">${esc(p.pos ?? i + 1)}</span>`)).join('');
      const coach = arr(t.coach).map((p) => li(p, '<span class="pill">Тренер</span>')).join('');
      const subsArr = arr(t.subs);
      const subs = subsArr.map((p, i) => li(p, `<span class="pos">S${i + 1}</span>`)).join('');
      const metaText = t.qualifier || TEAM_STATUS[t.status] || '';
      return `
        <article class="pcard">
          <header data-open tabindex="0" role="button" aria-expanded="false">${tlogo(ctx, t.name, 'md')}<h3 title="${esc(t.name)}">${esc(t.name)}</h3><span class="chev"></span></header>
          ${anyMeta ? `<div class="pmeta st-${esc(t.status || '')}" title="${esc(metaText)}">${metaText ? `<i></i><span>${esc(metaText)}</span>` : ''}</div>` : ''}
          <div class="tabs">
            <button type="button" class="on" data-tab="main">Основа</button>
            <button type="button" data-tab="subs"${subsArr.length ? '' : ' disabled'}>Запас${subsArr.length ? `<i>${subsArr.length}</i>` : ''}</button>
          </div>
          <div class="rbox">
            <ul class="roster main">${players}${coach}</ul>
            <ul class="roster subs">${subs}</ul>
          </div>
        </article>`;
    })
    .join('');

  return `
    <section id="participants">
      <h2>Участники <span class="count">· ${teams.length}</span></h2>
      <div class="participants">
        <div class="controls">
          <label class="sw"><input type="checkbox" data-toggle="rosters-on"><span>Раскрыть все составы</span></label>
          <span class="hint">Нажмите на команду, чтобы увидеть состав</span>
        </div>
        <div class="pgrid">${cards}</div>
      </div>
    </section>`;
}

/* ---------- Призовые места ---------- */

function prizesSection(ctx) {
  const { info, result } = ctx;
  const prizeFor = (place) => {
    const p = (info.prizes || []).find((x) => place >= x.place && place <= (x.place_to ?? x.place));
    return p?.prize || null;
  };

  const placements = [...(result?.placements || [])].sort((a, b) => a.place - b.place);
  let rows;
  if (placements.length) {
    const map = new Map();
    for (const p of placements) {
      const key = p.label || String(p.place);
      if (!map.has(key)) map.set(key, { place: p.place, label: key, teams: [] });
      map.get(key).teams.push(p.team);
    }
    rows = [...map.values()];
  } else {
    // турнир ещё не сыгран — показываем только призовую сетку
    rows = [...(info.prizes || [])]
      .sort((a, b) => a.place - b.place)
      .map((p) => ({ place: p.place, label: p.place_to ? `${p.place}–${p.place_to}` : String(p.place), teams: [] }));
  }
  if (!rows.length) return '';
  rows.forEach((r) => (r.prize = prizeFor(r.place)));

  // По умолчанию — только места с призом (если призов нет — топ‑3). Остальные раскрываются.
  let visible = rows.filter((r) => r.prize);
  if (!visible.length) visible = rows.slice(0, 3);
  const hidden = rows.filter((r) => !visible.includes(r));

  const body = rows
    .map((r) => {
      const cls = r.place <= 3 ? `r${r.place}` : '';
      const extra = hidden.includes(r) ? 'extra' : '';
      const teams = r.teams.length
        ? `<div class="pteams">${r.teams.map((t) => teamChip(ctx, t)).join('')}</div>`
        : teamChip(ctx, null);
      return `<tr class="${cls} ${extra}"><td class="n"><span class="pbadge">${esc(r.label)}</span></td><td class="nm">${teams}</td><td class="r">${r.prize ? esc(r.prize) : '—'}</td></tr>`;
    })
    .join('');

  let more = '';
  if (hidden.length) {
    const start = String(hidden[0].label).split(/[–-]/)[0];
    const end = String(hidden[hidden.length - 1].label).split(/[–-]/).pop();
    const closed = start === end ? `Показать место ${start}` : `Показать места ${start}–${end}`;
    more = `<button type="button" class="more" data-expand data-closed="${esc(closed)}" data-open="Скрыть">${esc(closed)}</button>`;
  }

  return `
    <section id="prizes">
      <h2>Призовые места</h2>
      ${info.prize_pool ? `<p class="note">Призовой фонд <b>${esc(info.prize_pool)}</b> распределяется между участниками:</p>` : ''}
      <div class="tbl prizes">
        <table>
          <thead><tr><th>Место</th><th>Участник</th><th class="r">Приз</th></tr></thead>
          <tbody>${body}</tbody>
        </table>
        ${more}
      </div>
    </section>`;
}

/* ---------- Этапы турнира (stages) ---------- */

const FORMAT_LABELS = {
  round_robin: 'Round Robin',
  single_elim: 'Single Elimination',
  double_elim: 'Double Elimination',
  swiss: 'Швейцарская система',
};
const fmtPill = (f) => (FORMAT_LABELS[f] ? `<span class="fmt">${FORMAT_LABELS[f]}</span>` : '');

// Старый формат (groups / playoffs) тоже понимаем
function stagesOf(result) {
  if (result?.stages?.length) return result.stages;
  const out = [];
  if (result?.groups?.length) out.push({ type: 'groups', name: 'Групповой этап', groups: result.groups });
  const rounds = result?.playoffs?.rounds || [];
  if (rounds.length) {
    out.push({ type: rounds.some((r) => r.bracket === 'lower') ? 'double_elim' : 'single_elim', name: 'Плей-офф', rounds });
  }
  return out;
}

function stageSection(ctx, st, i) {
  let body = '';
  if (st.type === 'groups') body = (st.groups || []).map((g) => groupBlock(ctx, g)).join('');
  else if (st.type === 'swiss') body = swissBlock(ctx, st);
  else if (st.type === 'single_elim' || st.type === 'double_elim') body = bracketHtml(ctx, st.rounds || []);
  if (!body) return '';
  return `<section id="stage-${i}"><h2>${esc(st.name || FORMAT_LABELS[st.type] || 'Этап')}${st.type !== 'groups' ? fmtPill(st.type) : ''}</h2>${body}</section>`;
}

/* --- Группа: round robin / single elimination / double elimination / swiss --- */

function groupBlock(ctx, g) {
  const f = g.format || 'round_robin';
  let body;
  if (f === 'single_elim' || f === 'double_elim') body = bracketHtml(ctx, g.rounds || []);
  else if (f === 'swiss') body = swissBlock(ctx, g);
  else body = roundRobinBody(ctx, g);
  return `<div class="group"><h3>${esc(g.name || 'Группа')}${fmtPill(f)}</h3>${body}</div>`;
}

function computeGroup(g) {
  const names = arr(g.teams).length ? g.teams : [...new Set((g.matches || []).flatMap((m) => [m.team1, m.team2]))];
  const st = new Map(names.map((n) => [n, { name: n, w: 0, d: 0, l: 0, gw: 0, gl: 0 }]));
  for (const m of g.matches || []) {
    if (!hasScore(m)) continue;
    const a = st.get(m.team1), b = st.get(m.team2);
    if (!a || !b) continue;
    const s1 = +m.score1, s2 = +m.score2;
    a.gw += s1; a.gl += s2; b.gw += s2; b.gl += s1;
    if (s1 > s2) { a.w++; b.l++; } else if (s1 < s2) { b.w++; a.l++; } else { a.d++; b.d++; }
  }
  return [...st.values()].sort(
    (x, y) => y.w - x.w || y.d - x.d || y.gw - y.gl - (x.gw - x.gl) || y.gw - x.gw || x.name.localeCompare(y.name, 'ru'),
  );
}

function matchLine(m) {
  const known = hasScore(m);
  const s1 = +m.score1, s2 = +m.score2;
  const c1 = known ? (s1 > s2 ? 'win' : s1 < s2 ? 'lose' : '') : '';
  const c2 = known ? (s2 > s1 ? 'win' : s2 < s1 ? 'lose' : '') : '';
  return `<div class="match"><span class="${c1}">${esc(m.team1)}</span><span class="score">${known ? `${s1} : ${s2}` : 'vs'}</span><span class="t2 ${c2}">${esc(m.team2)}</span></div>`;
}

function roundRobinBody(ctx, g) {
  const rows = computeGroup(g);
  const adv = Number(g.advance) || 0;
  const started = rows.some((r) => r.w + r.d + r.l);
  const anyDraw = rows.some((r) => r.d);

  const trs = rows
    .map((r, i) => {
      const cls = adv && started ? (i < adv ? 'adv' : 'out') : '';
      return `<tr class="${cls}"><td class="n">${i + 1}</td><td class="nm">${teamChip(ctx, r.name)}</td><td class="c">${r.w}-${anyDraw ? `${r.d}-` : ''}${r.l}</td><td class="c">${r.gw} - ${r.gl}</td></tr>`;
    })
    .join('');

  const head = (r) => `<th title="${esc(r.name)}">${teamMark(ctx, r.name)}</th>`;
  const find = (a, b) => (g.matches || []).find((m) => (m.team1 === a && m.team2 === b) || (m.team1 === b && m.team2 === a));
  const cross = rows
    .map((row, i) => {
      const cells = rows
        .map((col, j) => {
          if (i === j) return `<td class="self"></td>`;
          const m = find(row.name, col.name);
          if (!m || !hasScore(m)) return `<td></td>`;
          const mine = m.team1 === row.name ? +m.score1 : +m.score2;
          const other = m.team1 === row.name ? +m.score2 : +m.score1;
          const c = mine > other ? 'w' : mine < other ? 'l' : 'd';
          return `<td class="${c}"><b>${mine}-${other}</b>${m.date ? `<small>${esc(shortDate(m.date))}</small>` : ''}</td>`;
        })
        .join('');
      return `<tr>${head(row)}${cells}</tr>`;
    })
    .join('');

  const list = (g.matches || []).map(matchLine).join('');
  return `
    <div class="gwrap">
      <div class="tbl st">
        <table>
          <thead><tr><th>#</th><th>Участник</th><th class="c">Матчи</th><th class="c">Карты</th></tr></thead>
          <tbody>${trs}</tbody>
        </table>
      </div>
      <div class="tbl xt" style="--n:${rows.length + 1}"><table><tbody>${cross}</tbody></table></div>
    </div>
    ${list ? `<details class="fold"><summary>Все матчи группы</summary><div class="fold-body">${list}</div></details>` : ''}`;
}

/* --- Швейцарская система --- */

function swissBlock(ctx, s) {
  const rounds = s.rounds || [];
  const names = arr(s.teams).length
    ? s.teams
    : [...new Set(rounds.flatMap((r) => (r.matches || []).flatMap((m) => [m.team1, m.team2])))];
  if (!names.length) return '';
  const st = new Map(names.map((n) => [n, { name: n, w: 0, l: 0, d: 0, gw: 0, gl: 0, opps: [], cells: [], bh: 0 }]));

  rounds.forEach((r, ri) => {
    for (const m of r.matches || []) {
      const a = st.get(m.team1), b = st.get(m.team2);
      if (!a || !b) continue;
      const ok = hasScore(m);
      const s1 = ok ? +m.score1 : null, s2 = ok ? +m.score2 : null;
      a.cells[ri] = { opp: m.team2, mine: s1, other: s2 };
      b.cells[ri] = { opp: m.team1, mine: s2, other: s1 };
      if (!ok) continue;
      a.opps.push(m.team2); b.opps.push(m.team1);
      a.gw += s1; a.gl += s2; b.gw += s2; b.gl += s1;
      if (s1 > s2) { a.w++; b.l++; } else if (s1 < s2) { b.w++; a.l++; } else { a.d++; b.d++; }
    }
  });
  // Buchholz: сумма (победы − поражения) всех соперников
  for (const t of st.values()) t.bh = t.opps.reduce((sum, o) => sum + ((st.get(o)?.w || 0) - (st.get(o)?.l || 0)), 0);

  const rows = [...st.values()].sort(
    (x, y) => y.w - x.w || x.l - y.l || y.bh - x.bh || y.gw - y.gl - (x.gw - x.gl) || x.name.localeCompare(y.name, 'ru'),
  );
  const adv = Number(s.advance) || 0;
  const started = rows.some((r) => r.w + r.l);

  const cell = (c) => {
    if (!c) return '<td class="rd"></td>';
    const known = c.mine != null;
    const cls = known ? (c.mine > c.other ? 'w' : c.mine < c.other ? 'l' : 'd') : '';
    return `<td class="rc rd" title="${esc(c.opp)}">${known ? `<span class="sc ${cls}">${c.mine}:${c.other}</span>` : ''}${teamMark(ctx, c.opp)}</td>`;
  };

  const trs = rows
    .map((t, i) => {
      const cls = adv && started ? (i < adv ? 'adv' : 'out') : '';
      return `<tr class="${cls}"><td class="n">${i + 1}</td><td class="nm">${teamChip(ctx, t.name)}</td><td class="c">${t.w}-${t.l}</td><td class="c gm">${t.gw} - ${t.gl}</td><td class="c">${t.bh}</td>${rounds.map((_, ri) => cell(t.cells[ri])).join('')}</tr>`;
    })
    .join('');

  const heads = rounds.map((r, i) => `<th class="c rd" title="${esc(r.name || '')}">Р${i + 1}</th>`).join('');
  const list = rounds
    .map((r, i) => `<div class="round"><h3>${esc(r.name || `Раунд ${i + 1}`)}</h3>${(r.matches || []).map(matchLine).join('')}</div>`)
    .join('');

  return `
    <div class="tbl swiss" data-rounds="${rounds.length}">
      <table>
        <thead><tr><th>#</th><th>Участник</th><th class="c">Матчи</th><th class="c gm">Карты</th><th class="c" title="Сумма (победы − поражения) соперников">Buchholz</th>${heads}</tr></thead>
        <tbody>${trs}</tbody>
      </table>
    </div>
    <details class="fold"><summary>Все матчи по раундам</summary><div class="fold-body">${list}</div></details>`;
}

/* --- Сетки: Single / Double Elimination --- */

function bmatch(ctx, m) {
  const known = hasScore(m);
  const wo = !known && (m.winner === 1 || m.winner === 2); // победа без счёта (W / L)
  const s1 = +m.score1, s2 = +m.score2;
  const cls = (a, b, side) => (wo ? (m.winner === side ? 'win' : 'lose') : !known ? '' : a > b ? 'win' : a < b ? 'lose' : '');
  const val = (score, side) => (wo ? (m.winner === side ? 'W' : 'L') : known ? esc(score) : '');
  const team = (name, score, c, side) =>
    `<div class="bteam ${name ? c : 'tbd'}"><span class="bname">${
      name ? `${tlogo(ctx, name, 'sm')}<span class="txt">${esc(name)}</span>` : m.bye ? '' : '<span class="txt">TBD</span>'
    }</span><span class="bscore">${val(score, side)}</span></div>`;
  return `<div class="bmatch"${m.id ? ` data-id="${esc(m.id)}"` : ''}${m.next ? ` data-next="${esc(m.next)}"` : ''}${m.date ? ` title="${fmtDate(m.date)}"` : ''}>${team(m.team1, m.score1, cls(s1, s2, 1), 1)}${team(m.team2, m.score2, cls(s2, s1, 2), 2)}</div>`;
}

// rounds[].bracket: upper (по умолчанию) | lower | final | third (матч за 3 место)
function bracketHtml(ctx, rounds) {
  if (!rounds.length) return '';
  const by = (k) => rounds.filter((r) => (r.bracket || 'upper') === k);
  const matches = (r) => (r.matches || []).map((m) => bmatch(ctx, m)).join('');
  const col = (r, extra = '') =>
    `<div class="bcol"><div class="bhead">${esc(r.name)}</div><div class="bms">${matches(r)}${extra}</div></div>`;
  const row = (k) => (by(k).length ? `<div class="brow">${by(k).map((r) => col(r)).join('')}</div>` : '');
  const third = by('third')
    .map((r) => `<div class="bthird"><div class="bsub">${esc(r.name)}</div>${matches(r)}</div>`)
    .join('');
  const fin = by('final');
  const finHtml = fin.length ? `<div class="bfinal">${fin.map((r, i) => col(r, i === fin.length - 1 ? third : '')).join('')}</div>` : '';
  return `
    <div class="bracket"><div class="binner">
      <svg class="blines" aria-hidden="true"></svg>
      <div class="bmain">${row('upper')}${row('lower')}</div>
      ${finHtml}
    </div></div>`;
}

// Сетка всегда помещается по ширине: линии рисуем в «естественном» размере, затем
// масштабируем под контейнер. Если пришлось бы слишком мелко — раунды идут списком (класс .stack).
const MIN_SCALE = 0.68;
const padY = (el) => { const c = getComputedStyle(el); return parseFloat(c.paddingTop) + parseFloat(c.paddingBottom); };
const SCROLL_SCALE = 0.8; // на узких экранах: сетка в читаемом масштабе, листается вбок
function fitBrackets() {
  // Швейцарка: если колонки раундов не помещаются рядом с названиями — прячем их (матчи остаются в списке под таблицей)
  document.querySelectorAll('.swiss').forEach((box) => {
    box.classList.remove('compact');
    const need = 340 + (Number(box.dataset.rounds) || 0) * 58;
    box.classList.toggle('compact', box.clientWidth < need);
  });
  document.querySelectorAll('.bracket').forEach((box) => {
    const inner = box.querySelector('.binner');
    const svg = inner?.querySelector('.blines');
    if (!inner || !svg) return;

    box.classList.remove('stack', 'hscroll');
    box.previousElementSibling?.classList.contains('bhint') && box.previousElementSibling.remove();
    inner.style.transform = '';
    box.style.height = '';

    const natural = inner.offsetWidth;
    const r0 = inner.getBoundingClientRect();
    svg.setAttribute('width', inner.scrollWidth);
    svg.setAttribute('height', inner.scrollHeight);
    let d = '';
    inner.querySelectorAll('.bmatch[data-next]').forEach((a) => {
      const b = inner.querySelector(`.bmatch[data-id="${CSS.escape(a.dataset.next)}"]`);
      if (!b) return;
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      const x1 = ra.right - r0.left, y1 = ra.top + ra.height / 2 - r0.top;
      const x2 = rb.left - r0.left, y2 = rb.top + rb.height / 2 - r0.top;
      const xm = x1 + (x2 - x1) / 2;
      d += `M${x1} ${y1}H${xm}V${y2}H${x2}`;
    });
    svg.innerHTML = `<path d="${d}"/>`;

    const scale = box.clientWidth / natural;
    if (scale >= 1) return;
    if (scale >= MIN_SCALE) {
      inner.style.transform = `scale(${scale})`;
      box.style.height = `${inner.offsetHeight * scale + padY(box)}px`;
    } else {
      // слишком широко — не превращаем сетку в список, а даём листать вбок
      box.classList.add('hscroll');
      inner.style.transform = `scale(${SCROLL_SCALE})`;
      box.style.height = `${inner.offsetHeight * SCROLL_SCALE + padY(box)}px`;
      box.insertAdjacentHTML('beforebegin', '<div class="bhint">Листайте сетку вбок →</div>');
    }
  });
}
let fitRaf = 0;
const scheduleFit = () => {
  cancelAnimationFrame(fitRaf);
  fitRaf = requestAnimationFrame(fitBrackets);
};

/* ---------- Матчи списком (если нет этапов) ---------- */

function matchesSection(ctx) {
  const { result } = ctx;
  if (stagesOf(result).length) return '';
  const matches = result?.matches || [];
  if (!matches.length) return '';
  const rounds = new Map();
  for (const m of matches) {
    const k = m.round || 'Матчи';
    if (!rounds.has(k)) rounds.set(k, []);
    rounds.get(k).push(m);
  }
  const html = [...rounds]
    .map(([round, ms]) => `<div class="round"><h3>${esc(round)}</h3>${ms.map(matchLine).join('')}</div>`)
    .join('');
  return `<section id="matches"><h2>Матчи</h2>${html}</section>`;
}

/* ---------- Трансляции ---------- */

const LANGS = { ru: ['Русский', 'ru'], en: ['English', 'gb'], uk: ['Українська', 'ua'], kz: ['Қазақша', 'kz'], by: ['Беларуская', 'by'] };
const PLATFORMS = { twitch: 'Twitch', youtube: 'YouTube', kick: 'Kick', vk: 'VK Видео', telegram: 'Telegram' };

function streamsSection(ctx) {
  const streams = arr(ctx.info.streams).filter((s) => safeUrl(s.url));
  if (!streams.length) return '';
  const groups = new Map();
  for (const s of streams) {
    const k = s.lang || 'ru';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  const cards = [...groups]
    .map(([k, list]) => {
      const [name, cc] = LANGS[k] || [k, k];
      const links = list
        .map((s) => `<a class="pill-link" href="${safeUrl(s.url)}" target="_blank" rel="noopener noreferrer">${esc(PLATFORMS[s.platform] || s.platform || 'Трансляция')}</a>`)
        .join('');
      return `<div class="scard"><div class="slang">${flag(cc)}<span>${esc(name)}</span></div><div class="slinks">${links}</div></div>`;
    })
    .join('');
  return `<section id="streams"><h2>Трансляции</h2><div class="sgrid">${cards}</div></section>`;
}

/* ---------- Страница турнира ---------- */

// Своё описание из information.json; если пустое — собираем из остальных полей (js/autodesc.js)
function describe(ctx) {
  const own = String(ctx.info.description ?? '').trim();
  if (own) return own;
  const pl = ctx.result?.placements || [];
  const at = (n) => pl.find((p) => +p.place === n)?.team || '';
  return autoDescription({
    info: ctx.info,
    status: ctx.status,
    dates: dateRange(ctx.info.date_start, ctx.info.date_end),
    teams: (ctx.roster?.teams || []).length,
    winner: at(1),
    second: at(2),
  });
}

async function tournamentView(slug) {
  const base = `tournaments/${encodeURIComponent(slug)}/`;
  const info = await getJson(`${base}information.json`);
  if (!info) return notFound();
  const [roster, result] = await Promise.all([getJson(`${base}roster.json`), getJson(`${base}result.json`)]);
  const ctx = { slug, base, info, roster, result, status: effectiveStatus({ ...info, winner: (result?.placements || []).find((p) => +p.place === 1)?.team }), teams: new Map((roster?.teams || []).map((t) => [t.name, t])) };

  currentCtx = ctx;
  document.title = `${info.name} — Anypedia`;

  const top = [
    ['participants', 'Участники', participantsSection(ctx)],
    ['prizes', 'Призовые места', prizesSection(ctx)],
  ].filter((s) => s[2]);
  const rest = [
    ...stagesOf(result).map((st, i) => [`stage-${i}`, st.name || FORMAT_LABELS[st.type] || 'Этап', stageSection(ctx, st, i)]),
    ['matches', 'Матчи', matchesSection(ctx)],
    ['streams', 'Трансляции', streamsSection(ctx)],
  ].filter((s) => s[2]);

  const nav = [...top, ...rest].map(([id, label]) => `<a href="${BASE}${enc(slug)}/${id}" data-scroll="${id}">${esc(label)}</a>`).join('');

  return `
    <a class="back" href="${BASE}">← Все турниры</a>
    <div class="layout">
      <div class="main">
        <header class="thead">
          ${badge(ctx.status)}${countdown(info, ctx.status, 'inline')}
          <h1>${esc(info.name)}</h1>
          <p>${esc(describe(ctx))}</p>
          ${nav ? `<nav class="snav">${nav}</nav>` : ''}
        </header>
        ${top.map((s) => s[2]).join('') || '<div class="empty">Данные турнира пока не добавлены.</div>'}
      </div>
      ${infobox(ctx)}
    </div>
    <div class="stages">${rest.map((s) => s[2]).join('')}</div>`;
}

/* ---------- Служебное ---------- */

const notFound = () => `
  <div class="empty"><h2 style="margin-top:0;border:0">Страница не найдена</h2><p><a href="${BASE}" class="btn">К списку турниров</a></p></div>`;

const errorView = (e) => `
  <div class="empty">
    <h2 style="margin-top:0;border:0">Не удалось загрузить данные</h2>
    <p>${esc(e.message)}</p>
    <p class="note">Если открыли <code>index.html</code> двойным кликом — так не работает. Запустите <code>npm run serve</code> и откройте <code>http://localhost:8080</code>.</p>
  </div>`;

// Яндекс.Метрика: первый заход считает сам счётчик, дальше считаем переходы внутри SPA
let lastTracked = location.href;
function trackPageview() {
  if (location.href === lastTracked) return;
  const ref = lastTracked;
  lastTracked = location.href;
  try { if (typeof window.ym === 'function') window.ym(114745451, 'hit', location.href, { title: document.title, referer: ref }); } catch {}
}

async function route() {
  // Старые ссылки вида #/t/<slug>/<раздел> → /<slug>/<раздел>
  const legacy = location.hash.match(/^#\/t\/([^/?]+)(?:\/([A-Za-z0-9_-]+))?/);
  if (legacy) history.replaceState(null, '', `${BASE}${legacy[1]}${legacy[2] ? `/${legacy[2]}` : ''}`);
  const rel = location.pathname.startsWith(BASE) ? location.pathname.slice(BASE.length - 1) : location.pathname;
  const path = rel.replace(/\/+$/, '') || '/';
  const m = path.match(/^\/([^/]+)(?:\/([A-Za-z0-9_-]+))?$/);
  document.title = 'Anypedia — турниры Dota 2 с ограничением по ПТС';
  try {
    if (m) app.innerHTML = await tournamentView(decodeURIComponent(m[1]));
    else if (path === '/') app.innerHTML = await homeView();
    else app.innerHTML = notFound();
  } catch (e) {
    console.error(e);
    app.innerHTML = errorView(e);
  }
  window.scrollTo(0, 0);
  startCountdowns();
  trackPageview();
  fitBrackets();
  scheduleFit();
  // Ссылка вида /<slug>/<раздел> прокручивает к разделу
  if (m?.[2]) requestAnimationFrame(() => document.getElementById(m[2])?.scrollIntoView({ block: 'start' }));
}


/* ---------- Поиск в шапке ---------- */

const norm = (x) => String(x || '').toLowerCase().replace(/ё/g, 'е').trim();
let searchIdx = null;
async function loadSearch() {
  if (searchIdx) return searchIdx;
  const idx = await getJson('tournaments/index.json');
  searchIdx = (idx?.tournaments || []).map((t) => ({ ...t, status: effectiveStatus(t) }));
  return searchIdx;
}
function searchHtml(list, q) {
  const n = norm(q);
  if (!n) return '';
  const tours = list.filter((t) => norm(`${t.name} ${t.series || ''} ${t.organizer || ''}`).includes(n)).slice(0, 5);
  const teams = [];
  for (const t of list) for (const name of t.team_names || []) if (norm(name).includes(n)) teams.push({ name, t });
  const tHtml = tours.map((t) => `<a href="${BASE}${enc(t.slug)}">${tourLogo(t, 'md')}<span class="qt"><b>${esc(t.name)}</b><small>${STATUS[t.status] || ''} · ${dateRange(t.date_start, t.date_end)}</small></span></a>`).join('');
  const mHtml = teams.slice(0, 8).map(({ name, t }) => `<a href="${BASE}${enc(t.slug)}/participants">${mono(name, 'md')}<span class="qt"><b>${esc(name)}</b><small>${esc(t.name)}</small></span></a>`).join('');
  if (!tHtml && !mHtml) return '<div class="none">Ничего не найдено</div>';
  return (tHtml ? `<h4>Турниры</h4>${tHtml}` : '') + (mHtml ? `<h4>Команды</h4>${mHtml}` : '');
}
const sq = document.getElementById('q');
const sres = document.getElementById('qres');
if (sq && sres) {
  const close = () => { sres.hidden = true; sres.innerHTML = ''; };
  let seq = 0;
  sq.addEventListener('input', async () => {
    const my = ++seq;
    if (!sq.value.trim()) return close();
    const html = searchHtml(await loadSearch(), sq.value);
    if (my !== seq) return;
    sres.innerHTML = html; sres.hidden = !html;
  });
  sq.addEventListener('keydown', (e) => {
    const items = [...sres.querySelectorAll('a')];
    const cur = items.findIndex((a) => a.classList.contains('sel'));
    if (e.key === 'Escape') { close(); sq.blur(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!items.length) return;
      items[cur]?.classList.remove('sel');
      const next = e.key === 'ArrowDown' ? (cur + 1) % items.length : (cur - 1 + items.length) % items.length;
      items[next].classList.add('sel'); items[next].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') { (items[cur] || items[0])?.click(); }
  });
  sres.addEventListener('click', (e) => { if (e.target.closest('a')) { sq.value = ''; close(); } });
  document.addEventListener('click', (e) => { if (!e.target.closest('.search')) close(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName)) { e.preventDefault(); sq.focus(); }
  });
}

/* ---------- Взаимодействие ---------- */

app.addEventListener('change', (e) => {
  const t = e.target;
  if (t.matches?.('[data-toggle]')) {
    const box = t.closest('.participants');
    box?.classList.toggle(t.dataset.toggle, t.checked);
    box?.querySelectorAll('.pcard').forEach((c) => c.classList.remove('open'));
    box?.querySelectorAll('[data-open]').forEach((h) => h.setAttribute('aria-expanded', String(t.checked)));
  }
});
const toggleCard = (h) => {
  const card = h.closest('.pcard');
  h.setAttribute('aria-expanded', String(card.classList.toggle('open')));
};
app.addEventListener('keydown', (e) => {
  const h = e.target.closest?.('[data-open]');
  if (h && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleCard(h); }
});
app.addEventListener('click', async (e) => {
  const cb = e.target.closest('[data-card]');
  if (cb && currentCtx) {
    const label = cb.textContent;
    cb.disabled = true; cb.textContent = 'Рисую…';
    try { (await import('./card.js')).downloadCard(currentCtx, cb.dataset.card).catch(() => alert('Не удалось создать картинку')).finally(() => { cb.disabled = false; cb.textContent = label; }); }
    catch { cb.disabled = false; cb.textContent = label; alert('Не удалось создать картинку'); }
    return;
  }
  const op = e.target.closest('[data-open]');
  if (op) { toggleCard(op); return; }
  const tab = e.target.closest('[data-tab]');
  if (tab) {
    const card = tab.closest('.pcard');
    card.classList.toggle('show-subs', tab.dataset.tab === 'subs');
    card.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b === tab));
    return;
  }
  const mtab = e.target.closest('[data-mtab]');
  if (mtab) {
    const panel = mtab.closest('.panel');
    panel.querySelectorAll('[data-mtab]').forEach((b) => b.classList.toggle('on', b === mtab));
    panel.querySelectorAll('[data-pane]').forEach((p) => (p.hidden = p.dataset.pane !== mtab.dataset.mtab));
    return;
  }
  const more = e.target.closest('[data-expand]');
  if (more) {
    const box = more.closest('.prizes');
    const open = box.classList.toggle('open');
    more.textContent = open ? more.dataset.open : more.dataset.closed;
    return;
  }
  const link = e.target.closest('[data-scroll]');
  if (link) {
    e.preventDefault();
    document.getElementById(link.dataset.scroll)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
});

// Тема: светлая / тёмная (начальное значение ставит скрипт в <head>)
document.getElementById('theme')?.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('theme', next); } catch { /* приватный режим */ }
});

// Стрелка «наверх»: появляется после прокрутки
const toTop = document.getElementById('totop');
const onScroll = () => toTop?.classList.toggle('show', window.scrollY > 400);
toTop?.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
window.addEventListener('scroll', onScroll, { passive: true });
onScroll();

// Чистые ссылки без перезагрузки страницы (History API)
document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest('a[href]');
  if (!a || a.target || a.hasAttribute('download') || a.origin !== location.origin) return;
  if (!a.pathname.startsWith(BASE) || /\.[a-z0-9]+$/i.test(a.pathname)) return; // чужой путь или файл (картинка, json)
  e.preventDefault();
  if (a.pathname + a.search !== location.pathname + location.search) history.pushState(null, '', a.pathname + a.search);
  route();
});
window.addEventListener('popstate', route);
window.addEventListener('resize', scheduleFit);
document.fonts?.ready.then(scheduleFit);
route();
