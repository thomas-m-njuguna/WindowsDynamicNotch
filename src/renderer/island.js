'use strict';

window.addEventListener('error', (e) => { window.__err = `${e.message} @ ${e.filename}:${e.lineno}`; });

const api = window.np;

/* ------------------------------------------------------------------ basics */
const root = document.documentElement;
const island = document.getElementById('island');
const pill = document.getElementById('pill');
const card = document.getElementById('card');
const toastEl = document.getElementById('toast');
const tabs = [...document.querySelectorAll('.tab')];
const views = [...document.querySelectorAll('.view')];

let toastTimer = null;
const toast = (msg) => {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 1900);
};

/* ------------------------------------------------------- open / pass-through */
let closeTimer = null;

/* report the real on-screen area of the island so the main process can hit-test
   the cursor against it (the .island anchor itself is a 0x0 point) */
const reportBounds = () => {
  const target = island.classList.contains('open') ? card : pill;
  const r = target.getBoundingClientRect();
  api.setBounds({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
};

/* the closed card is laid out at the pill's exact size, so the growth starts from
   the pill itself. Measure both boxes before every open. */
const cardInner = document.querySelector('.card-inner');
const measure = () => {
  const w = pill.getBoundingClientRect().width;
  if (w) card.style.setProperty('--pill-w', `${Math.ceil(w)}px`);
  const h = cardInner.getBoundingClientRect().height;
  if (h > 0) card.style.setProperty('--open-h', `${Math.ceil(h)}px`);
};

if (window.ResizeObserver) new ResizeObserver(measure).observe(cardInner);

const openIsland = () => {
  clearTimeout(closeTimer);
  if (island.classList.contains('open')) return;
  measure();
  island.classList.add('open');
  pill.setAttribute('aria-expanded', 'true');
  /* the card grows into place, so sample its box mid-way and once it settles */
  setTimeout(reportBounds, 190);
  setTimeout(reportBounds, 540);
};

const closeIsland = () => {
  if (!island.classList.contains('open')) return;
  island.classList.remove('open');
  pill.setAttribute('aria-expanded', 'false');
  reportBounds();
  setTimeout(reportBounds, 540);
};

card.addEventListener('transitionend', (e) => {
  if (e.target === card) reportBounds();
});

const queueClose = () => {
  clearTimeout(closeTimer);
  closeTimer = setTimeout(closeIsland, 300);
};

api.onPointer((over) => {
  if (over) openIsland();
  else queueClose();
});

window.addEventListener('resize', () => { measure(); reportBounds(); });
measure();
reportBounds();

pill.addEventListener('click', () => openIsland());
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeIsland();
});

const showView = (name) => {
  tabs.forEach((t) => {
    const on = t.dataset.view === name;
    t.classList.toggle('on', on);
    t.setAttribute('aria-selected', String(on));
  });
  views.forEach((v) => v.classList.toggle('on', v.dataset.view === name));
};

tabs.forEach((t) => t.addEventListener('click', () => showView(t.dataset.view)));
api.onOpenView((name) => { openIsland(); showView(name); });
api.onOpenIsland(() => openIsland());

/* ------------------------------------------------------------------- state */
let state = {
  settings: {},
  clips: [],
  shelf: [],
  reminders: [],
  events: [],
  media: { playing: false },
  mic: { muted: false },
  stats: {},
  agents: []
};

const fmtTime = (d) => new Date(d).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fmtSec = (s) => {
  if (!s || Number.isNaN(s)) return '0:00';
  const total = Math.floor(s);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ------------------------------------------------------------------- music */
const mediaEls = {
  art: document.getElementById('mediaArt'),
  title: document.getElementById('mediaTitle'),
  artist: document.getElementById('mediaArtist'),
  play: document.getElementById('playBtn'),
  fill: document.getElementById('mediaFill'),
  cur: document.getElementById('mediaCur'),
  dur: document.getElementById('mediaDur'),
  note: document.getElementById('mediaNote')
};

function renderMedia(m) {
  state.media = m || { playing: false };
  const live = state.media.playing && (state.media.title || state.media.artist);
  if (!live) {
    mediaEls.title.textContent = 'Nothing playing';
    mediaEls.artist.textContent = 'Start music in any app';
    mediaEls.fill.style.width = '0%';
    mediaEls.cur.textContent = '0:00';
    mediaEls.dur.textContent = '0:00';
    mediaEls.play.textContent = '▶';
    mediaEls.note.textContent = 'Windows has no player open. Spotify, YouTube, Apple Music or a browser will show up here.';
    pill.classList.add('paused');
    return;
  }
  mediaEls.title.textContent = state.media.title || 'Unknown track';
  mediaEls.artist.textContent = [state.media.artist, state.media.album].filter(Boolean).join(' · ') || 'Unknown artist';
  mediaEls.play.textContent = state.media.status === 'Playing' ? '❚❚' : '▶';
  mediaEls.cur.textContent = fmtSec(state.media.position);
  mediaEls.dur.textContent = fmtSec(state.media.duration);
  const pct = state.media.duration ? (state.media.position / state.media.duration) * 100 : 0;
  mediaEls.fill.style.width = `${Math.min(100, pct)}%`;
  mediaEls.note.textContent = state.media.app ? `From ${state.media.app.split('!').pop()}` : 'Windows media controls';
  pill.classList.toggle('paused', state.media.status !== 'Playing');
}

document.querySelectorAll('.cbtn').forEach((btn) => {
  btn.addEventListener('click', () => {
    /* the main process answers with the new state straight away, so nothing waits
       on the player before the button reacts */
    api.mediaCommand(btn.dataset.act);
  });
});
api.onMedia(renderMedia);

/* -------------------------------------------------------------------- web */
/* nothing is pinned until the person pins it */
let sites = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem('np.sites.v2') || '[]');
    return Array.isArray(saved) ? saved : [];
  } catch { return []; }
})();

const saveSites = () => localStorage.setItem('np.sites.v2', JSON.stringify(sites));

function renderSites() {
  const wrap = document.getElementById('sites');
  wrap.innerHTML = '';
  saveSites();
  if (!sites.length) {
    wrap.innerHTML = '<p class="empty"><b>No sites pinned yet</b>Add one below and it is one click away from this drawer.</p>';
    return;
  }
  sites.forEach((s) => {
    const el = document.createElement('div');
    el.className = 'site';
    el.innerHTML = `<span class="sico">${esc((s.name[0] || '?').toUpperCase())}</span><span><b>${esc(s.name)}</b><em>${esc(s.url.replace(/^https?:\/\//, ''))}</em></span>
      <button class="srm" type="button" aria-label="Unpin ${esc(s.name)}"><svg class="ico"><use href="#i-x"/></svg></button>`;
    el.addEventListener('click', () => api.openExternal(s.url));
    el.querySelector('.srm').addEventListener('click', (ev) => {
      ev.stopPropagation();
      sites = sites.filter((x) => x.url !== s.url);
      renderSites();
      toast(`${s.name} unpinned`);
    });
    wrap.appendChild(el);
  });
}

document.getElementById('siteForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = document.getElementById('siteInput');
  let value = input.value.trim();
  if (!value) return;
  const url = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  const name = value.replace(/^https?:\/\//i, '').split('/')[0].replace(/^www\./, '');
  sites.push({ name, url });
  input.value = '';
  renderSites();
  toast(`${name} pinned`);
});
renderSites();

/* ----------------------------------------------------------------- events */
function renderEvents(list) {
  state.events = list || [];
  const wrap = document.getElementById('events');
  const dot = document.getElementById('eventDot');
  dot.classList.toggle('show', state.events.length > 0);
  if (!state.events.length) {
    wrap.innerHTML = '<p class="empty">Nothing yet. Reminders and clipboard activity show up here.</p>';
    return;
  }
  wrap.innerHTML = state.events
    .slice(0, 12)
    .map((e) => `<div class="item"><span class="dot"></span><div class="body"><b>${esc(e.title)}</b><p>${esc(e.body)} · ${fmtTime(e.at)}</p></div></div>`)
    .join('');
}
document.getElementById('clearEvents').addEventListener('click', async () => renderEvents(await api.clearEvents()));
api.onEvents(renderEvents);

/* ------------------------------------------------------------------ shelf */
const shelfFiles = document.getElementById('shelfFiles');
const drop = document.getElementById('drop');
const sharePanel = document.getElementById('sharePanel');

function renderShelf(list) {
  state.shelf = list || [];
  document.getElementById('shelfCount').textContent = `Shelf · ${state.shelf.length} file${state.shelf.length === 1 ? '' : 's'}`;
  shelfFiles.innerHTML = '';
  state.shelf.forEach((f) => {
    const el = document.createElement('div');
    el.className = 'file';
    el.draggable = true;
    el.title = f.path;
    el.innerHTML = `
      <button class="rm" aria-label="Remove"><svg class="ico"><use href="#i-x"/></svg></button>
      <span class="thumb">${esc((f.ext || 'file').toUpperCase().slice(0, 4))}</span>
      <em>${esc(f.name)}</em>`;
    el.querySelector('.thumb').addEventListener('click', () => api.openShelfItem(f.id));
    el.querySelector('em').addEventListener('dblclick', () => api.revealShelfItem(f.id));
    el.querySelector('.rm').addEventListener('click', async (ev) => {
      ev.stopPropagation();
      renderShelf(await api.removeFromShelf(f.id));
    });
    el.addEventListener('dragstart', (ev) => {
      ev.preventDefault();
      api.startDrag(f.path);
    });
    shelfFiles.appendChild(el);
  });
}
api.onShelf(renderShelf);

const addPaths = async (paths) => {
  if (!paths.length) return;
  renderShelf(await api.addToShelf(paths));
  toast(`${paths.length} file${paths.length === 1 ? '' : 's'} on the shelf`);
};

drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const paths = [...e.dataTransfer.files].map((f) => api.filePath(f)).filter(Boolean);
  addPaths(paths);
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  const paths = [...(e.dataTransfer?.files || [])].map((f) => api.filePath(f)).filter(Boolean);
  addPaths(paths);
});

const picker = document.getElementById('filePicker');
document.getElementById('pickBtn').addEventListener('click', () => picker.click());
picker.addEventListener('change', () => {
  const paths = [...picker.files].map((f) => api.filePath(f)).filter(Boolean);
  picker.value = '';
  addPaths(paths);
});

async function openShare() {
  if (sharePanel.dataset.open === '1') return;
  sharePanel.hidden = false;
  sharePanel.dataset.open = '1';
  const res = await api.startShare();
  if (res.error) {
    sharePanel.hidden = true;
    sharePanel.dataset.open = '';
    toast(`Sharing failed: ${res.error}`);
    return;
  }
  document.getElementById('qrImg').src = res.qr;
  document.getElementById('shareUrl').textContent = res.url;
}
document.getElementById('shareBtn').addEventListener('click', () => {
  if (sharePanel.dataset.open === '1') {
    sharePanel.hidden = true;
    sharePanel.dataset.open = '';
    api.stopShare();
  } else {
    openShare();
  }
});

/* -------------------------------------------------------------- clipboard */
let clipKind = 'all';

function renderClips(list) {
  state.clips = list || [];
  const wrap = document.getElementById('clips');
  const items = state.clips.filter((c) => clipKind === 'all' || c.kind === clipKind);
  if (!items.length) {
    wrap.innerHTML = '<p class="empty">Copy something — text, a link or an image — and it lands here.</p>';
    return;
  }
  wrap.innerHTML = '';
  items.forEach((c) => {
    const el = document.createElement('div');
    el.className = `clip${c.pinned ? ' pinned' : ''}`;
    const preview = c.kind === 'image' && c.thumb
      ? `<span class="clip-art"><img src="${c.thumb}" alt="" /></span>`
      : '<span class="clip-art"></span>';
    el.innerHTML = `
      <span class="clip-top"><svg class="ico"><use href="#i-clipboard"/></svg>${esc(c.kind)}<span>${fmtTime(c.at)}</span></span>
      ${preview}
      <b>${esc((c.text || '').slice(0, 80))}</b>
      <em>${c.pinned ? 'Pinned' : 'Click to copy'}</em>
      <span class="acts">
        <button data-a="pin" aria-label="Pin"><svg class="ico"><use href="#i-pin"/></svg></button>
        <button data-a="del" aria-label="Delete"><svg class="ico"><use href="#i-x"/></svg></button>
      </span>`;
    el.addEventListener('click', async () => {
      const ok = await api.copyClip(c.id);
      toast(ok ? 'Copied back to the clipboard' : 'Could not copy that item');
    });
    el.querySelector('[data-a="pin"]').addEventListener('click', async (e) => {
      e.stopPropagation();
      renderClips(await api.pinClip(c.id));
    });
    el.querySelector('[data-a="del"]').addEventListener('click', async (e) => {
      e.stopPropagation();
      renderClips(await api.removeClip(c.id));
    });
    wrap.appendChild(el);
  });
}
api.onClips(renderClips);
document.getElementById('clipChips').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  clipKind = chip.dataset.kind;
  [...document.querySelectorAll('#clipChips .chip')].forEach((c) => c.classList.toggle('on', c === chip));
  renderClips(state.clips);
});
document.getElementById('clearClips').addEventListener('click', async () => renderClips(await api.clearClips()));

/* ---------------------------------------------------------------- widgets */
function tickClock() {
  const now = new Date();
  let h = now.getHours();
  const ampm = h >= 12 ? 'PM' : 'AM';
  document.getElementById('clockMain').textContent = `${h % 12 || 12}:${String(now.getMinutes()).padStart(2, '0')}`;
  document.getElementById('clockAm').textContent = ampm;
  document.getElementById('clockDay').textContent = now.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  document.getElementById('tokyo').textContent = now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' });
}
tickClock();
setInterval(tickClock, 1000);

if (navigator.getBattery) {
  navigator.getBattery().then((b) => {
    const paint = () => {
      document.getElementById('battPct').textContent = `${Math.round(b.level * 100)}%`;
      document.getElementById('battBar').style.width = `${Math.round(b.level * 100)}%`;
      document.getElementById('battPlug').textContent = b.charging ? 'charging' : '';
    };
    paint();
    b.addEventListener('levelchange', paint);
    b.addEventListener('chargingchange', paint);
  }).catch(() => {});
}

api.onStats((s) => {
  state.stats = s;
  document.getElementById('cpuPct').textContent = `${s.cpu}%`;
  document.getElementById('cpuBar').style.width = `${s.cpu}%`;
  document.getElementById('ramTxt').textContent = `${s.ramUsed} / ${s.ramTotal} GB · ${s.ram}%`;
  document.getElementById('ramBar').style.width = `${s.ram}%`;
  document.getElementById('diskTxt').textContent = s.disk === null ? '—' : `${s.disk}% used`;
});

let place = null;

/* work out where this PC is from its time zone, then geocode that city, so the
   weather widget is never showing some other city's numbers */
async function resolvePlace() {
  if (place) return place;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  const city = (zone.split('/').pop() || '').replace(/_/g, ' ').trim();
  if (!city || city === 'UTC') return null;
  try {
    const res = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`
    );
    const hit = ((await res.json()).results || [])[0];
    if (!hit) return null;
    place = { lat: hit.latitude, lon: hit.longitude, name: hit.name };
    return place;
  } catch {
    return null;
  }
}

const WEATHER_TEXT = {
  0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast',
  45: 'Fog', 48: 'Freezing fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle',
  61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow',
  80: 'Showers', 81: 'Showers', 82: 'Heavy showers', 95: 'Thunderstorm'
};

async function loadWeather() {
  const here = await resolvePlace();
  if (!here) {
    document.getElementById('weatherTemp').textContent = '—';
    document.getElementById('weatherText').textContent = 'Location unknown';
    document.getElementById('weatherPlace').textContent = '';
    return;
  }
  try {
    const res = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${here.lat}&longitude=${here.lon}&current=temperature_2m,weather_code`
    );
    const json = await res.json();
    document.getElementById('weatherTemp').textContent = `${Math.round(json.current.temperature_2m)}°`;
    document.getElementById('weatherText').textContent = WEATHER_TEXT[json.current.weather_code] || 'Weather';
    document.getElementById('weatherPlace').textContent = here.name;
  } catch {
    document.getElementById('weatherText').textContent = 'No connection';
  }
}
loadWeather();
setInterval(loadWeather, 15 * 60 * 1000);

/* ----------------------------------------------------------------- agents */
api.onAgents((list) => {
  state.agents = list || [];
  const wrap = document.getElementById('agents');
  const running = state.agents.filter((a) => a.running);
  if (!running.length) {
    wrap.innerHTML = '<p class="empty"><b>No agents running</b>Start Claude Code, Codex, Antigravity or Hermes and it shows up here.</p>';
    return;
  }
  wrap.innerHTML = running
    .map((a) => `<div class="item"><span class="dot" style="background:#4ade80"></span>
      <div class="body"><b>${esc(a.label)}</b><p>Running on this PC</p></div></div>`)
    .join('');
});

/* -------------------------------------------------------------- reminders */
function renderRems(list) {
  state.reminders = list || [];
  const wrap = document.getElementById('rems');
  if (!state.reminders.length) {
    wrap.innerHTML = '<p class="empty">No reminders. Set one in seconds.</p>';
    return;
  }
  wrap.innerHTML = '';
  state.reminders.forEach((r) => {
    const el = document.createElement('div');
    el.className = 'item';
    const when = r.at ? new Date(r.at) : null;
    const label = when
      ? when.toDateString() === new Date().toDateString()
        ? fmtTime(r.at)
        : when.toLocaleDateString([], { day: 'numeric', month: 'short' }) + ' ' + fmtTime(r.at)
      : 'no time set';
    el.innerHTML = `<span class="dot"></span><div class="body"><b>${esc(r.text)}</b><p>${esc(label)}</p>
      <span class="rem-actions"><button class="chip" data-a="snooze">Snooze 10 min</button><button class="chip on" data-a="done">Done</button></span></div>`;
    el.querySelector('[data-a="snooze"]').addEventListener('click', async () => renderRems(await api.snoozeReminder(r.id)));
    el.querySelector('[data-a="done"]').addEventListener('click', async () => renderRems(await api.doneReminder(r.id)));
    wrap.appendChild(el);
  });
}
api.onReminders(renderRems);

const remInput = document.getElementById('remInput');
const remTime = document.getElementById('remTime');
let quickMinutes = null;

document.querySelectorAll('.quick .chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    quickMinutes = Number(chip.dataset.min);
    remTime.value = '';
    document.querySelectorAll('.quick .chip').forEach((c) => c.classList.toggle('on', c === chip));
    remInput.focus();
  });
});

document.getElementById('remForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = remInput.value.trim();
  if (!text) return;
  let at = null;
  if (remTime.value) {
    const [h, m] = remTime.value.split(':').map(Number);
    const when = new Date();
    when.setHours(h, m, 0, 0);
    if (when.getTime() < Date.now()) when.setDate(when.getDate() + 1);
    at = when.getTime();
  } else if (quickMinutes) {
    at = Date.now() + quickMinutes * 60 * 1000;
  }
  renderRems(await api.addReminder(text, at));
  remInput.value = '';
  remTime.value = '';
  quickMinutes = null;
  document.querySelectorAll('.quick .chip').forEach((c) => c.classList.remove('on'));
  toast('Reminder set');
});

/* -------------------------------------------------------------------- mic */
let micTimer = null;
let micSeconds = 0;

function paintMic(m) {
  state.mic = m || state.mic;
  const muted = !!state.mic.muted;
  const cardEl = document.getElementById('micCard');
  cardEl.classList.toggle('muted', muted);
  document.getElementById('micLabel').textContent = muted ? 'Muted in every app' : 'Microphone is live';
  const icon = document.getElementById('micIcon');
  icon.innerHTML = `<use href="#i-${muted ? 'mic-off' : 'mic'}"/>`;
  document.getElementById('micTabIcon').innerHTML = `<use href="#i-${muted ? 'mic-off' : 'mic'}"/>`;
  document.getElementById('micBtn').textContent = muted ? 'Unmute' : 'Mute every app';
  if (muted && !micTimer) {
    micSeconds = 0;
    micTimer = setInterval(() => {
      micSeconds += 1;
      document.getElementById('micTimer').textContent =
        `${String(Math.floor(micSeconds / 60)).padStart(2, '0')}:${String(micSeconds % 60).padStart(2, '0')}`;
    }, 1000);
  } else if (!muted && micTimer) {
    clearInterval(micTimer);
    micTimer = null;
  }
  document.getElementById('micTimer').textContent = muted
    ? document.getElementById('micTimer').textContent
    : '00:00';
}

document.getElementById('micBtn').addEventListener('click', async () => {
  const m = await api.micToggle();
  if (!m || !('muted' in m)) { toast('Could not reach the microphone'); return; }
  paintMic(m);
  toast(m.muted ? 'Microphone muted' : 'Microphone live');
});
api.onMic(paintMic);

/* --------------------------------------------------------------- settings */
const shapeChips = [...document.querySelectorAll('#shapeChips .chip')];
const surfaceChips = [...document.querySelectorAll('#surfaceChips .chip')];
const progressChips = [...document.querySelectorAll('#progressChips .chip')];

const syncChips = () => {
  shapeChips.forEach((c) => c.classList.toggle('on', c.dataset.shape === root.dataset.shape));
  surfaceChips.forEach((c) => c.classList.toggle('on', c.dataset.surface === root.dataset.surface));
  progressChips.forEach((c) => c.classList.toggle('on', c.dataset.progress === root.dataset.progress));
};

const applySettings = (patch) => {
  Object.assign(state.settings, patch);
  if (patch.shape) root.dataset.shape = patch.shape;
  if (patch.surface) root.dataset.surface = patch.surface;
  if (patch.progress) root.dataset.progress = patch.progress;
  syncChips();
  api.setSettings(patch);
};

shapeChips.forEach((c) => c.addEventListener('click', () => applySettings({ shape: c.dataset.shape })));
surfaceChips.forEach((c) => c.addEventListener('click', () => applySettings({ surface: c.dataset.surface })));
progressChips.forEach((c) => c.addEventListener('click', () => applySettings({ progress: c.dataset.progress })));

document.getElementById('startupToggle').addEventListener('change', (e) => {
  applySettings({ launchAtStartup: e.target.checked });
  toast(e.target.checked ? 'Will start with Windows' : 'Won’t start with Windows');
});
document.getElementById('mediaToggle').addEventListener('change', (e) => {
  applySettings({ pollMedia: e.target.checked });
  toast(e.target.checked ? 'Reading what is playing' : 'Media reading off');
});
document.getElementById('dataBtn').addEventListener('click', () => api.openDataFolder());
document.getElementById('quitBtn').addEventListener('click', () => api.quit());

/* ---------------------------------------------------------------- bootstrap */
(async () => {
  const s = await api.bootstrap();
  state = { ...state, ...s };
  if (s.settings.shape) root.dataset.shape = s.settings.shape;
  if (s.settings.surface) root.dataset.surface = s.settings.surface;
  if (s.settings.progress) root.dataset.progress = s.settings.progress;
  syncChips();
  document.getElementById('startupToggle').checked = !!s.settings.launchAtStartup;
  document.getElementById('mediaToggle').checked = !!s.settings.pollMedia;
  document.getElementById('versionNote').textContent = `NotchPixel ${s.versions.app} · Electron ${s.versions.electron}`;
  renderClips(s.clips);
  renderShelf(s.shelf);
  renderRems(s.reminders);
  renderEvents(s.events);
  renderMedia(s.media);
  paintMic(s.mic);
  showView('music');
  measure();
  reportBounds();
})();
