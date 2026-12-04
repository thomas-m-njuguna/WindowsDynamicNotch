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
  if (island.classList.contains('open')) {
    const width = Math.min(620, window.innerWidth * 0.92);
    const height = Math.min(cardInner.getBoundingClientRect().height, window.innerHeight);
    const top = card.getBoundingClientRect().top;
    const left = (window.innerWidth - width) / 2;
    api.setBounds({ left, top, right: left + width, bottom: top + height });
    return;
  }
  const r = pill.getBoundingClientRect();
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
/* the pill changes width with the track title; keep the hit area on the real box */
if (window.ResizeObserver) new ResizeObserver(() => { reportBounds(); }).observe(pill);

const openIsland = () => {
  clearTimeout(closeTimer);
  if (island.classList.contains('open')) return;
  measure();
  island.classList.add('open');
  pill.setAttribute('aria-expanded', 'true');
  reportBounds();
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
  closeTimer = setTimeout(closeIsland, 700);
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
  agents: [],
  calendar: {}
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
  seek: document.getElementById('mediaSeek'),
  cur: document.getElementById('mediaCur'),
  dur: document.getElementById('mediaDur'),
  note: document.getElementById('mediaNote')
};

const sessionList = document.getElementById('sessions');
let mediaIndex = 0;
let mediaApp = '';
let anchor = { key: '', at: 0, pos: 0, dur: 0, playing: false, reliable: false, last: 0 };

/* Some players (Chromium browsers with a backgrounded tab) report a real
   duration but a position that sits near zero forever. A player is trusted once
   it is seen moving forward; until then the playhead runs on the local clock so
   it never looks frozen. */
function syncAnchor(src, playing) {
  const key = `${src.app || ''}|${src.title || ''}`;
  const dur = Number(src.duration) || 0;
  const reported = Number(src.position) || 0;
  if (key !== anchor.key) {
    anchor = { key, at: Date.now(), pos: reported, dur, playing, reliable: false, last: reported };
    return anchor;
  }
  const est = anchor.pos + (anchor.playing && playing ? (Date.now() - anchor.at) / 1000 : 0);
  if (playing && reported > anchor.last + 0.25) anchor.reliable = true;
  anchor.last = reported;

  let pos;
  if (!playing) pos = reported;
  else if (anchor.reliable) pos = reported;
  else if (reported > 10 && Math.abs(reported - est) > 10) pos = reported;
  else pos = dur ? Math.min(dur, est) : est;
  anchor = { ...anchor, at: Date.now(), pos: Math.max(0, pos), dur, playing };
  return anchor;
}

/* where the playhead should sit right now, between polls */
const currentPos = () => {
  const pos = anchor.pos + (anchor.playing ? (Date.now() - anchor.at) / 1000 : 0);
  return anchor.dur ? Math.min(anchor.dur, pos) : Math.max(0, pos);
};

/* "msedgewebview2.exe" or "Spotify.exe!Spotify" -> "Spotify" */
const appLabel = (id) => {
  const raw = String(id || '').split('!')[0].split(/[\\/]/).pop().replace(/\.exe$/i, '');
  return raw.replace(/([a-z])([A-Z])/g, '$1 $2') || 'Player';
};

/* several sessions can be open at once: render one chip each, and every button
   press is sent with the index of the player it belongs to */
let sessionSig = '';

function renderSessions(list, active) {
  if (!list || list.length < 2) {
    if (sessionSig) { sessionList.hidden = true; sessionList.innerHTML = ''; sessionSig = ''; }
    return;
  }
  const activeId = active ? active.i : -1;
  const sig = list.map((s) => `${s.i}|${s.app}|${s.title}|${s.playing ? 1 : 0}|${s.i === activeId ? 1 : 0}`).join('~');
  /* the poll fires every second or so; rebuilding the chips under the pointer
     would swallow clicks, so only touch the DOM when something actually changed */
  if (sig === sessionSig) return;
  sessionSig = sig;
  sessionList.hidden = false;
  sessionList.innerHTML = '';
  list.forEach((s) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `sess${active && s.i === active.i ? ' on' : ''}${s.playing ? ' live' : ''}`;
    chip.textContent = `${appLabel(s.app)} · ${s.title || 'No title'}`;
    chip.title = `${appLabel(s.app)} — ${s.title || 'No title'}\nClick to open ${appLabel(s.app)}`;
    chip.addEventListener('click', async () => {
      mediaIndex = s.i;
      mediaApp = s.app;
      renderMedia(state.media);
      const label = appLabel(s.app);
      const raised = await api.mediaFocus(s.i);
      toast(raised ? `Brought ${label} to the front` : `Could not find a ${label} window`);
    });
    sessionList.appendChild(chip);
  });
}

function renderMedia(m) {
  state.media = m || { playing: false };
  const list = Array.isArray(state.media.sessions) ? state.media.sessions : [];
  /* session indexes shift when a player closes, so remember the app too: a stale
     index must never leave the card showing a player that already stopped */
  let active = list.find((s) => s.i === mediaIndex && (!mediaApp || s.app === mediaApp));
  if (!active && mediaApp) active = list.find((s) => s.app === mediaApp);
  if (!active) active = list.find((s) => s.current) || list[0] || null;
  if (active) { mediaIndex = active.i; mediaApp = active.app; }
  renderSessions(list, active);

  const src = active || state.media;
  const live = Boolean(src.title || src.artist);
  if (!live) {
    mediaEls.title.textContent = 'Nothing playing';
    mediaEls.artist.textContent = 'Start music in any app';
    mediaEls.fill.style.width = '0%';
    mediaEls.seek.max = '0';
    mediaEls.seek.value = '0';
    mediaEls.cur.textContent = '0:00';
    mediaEls.dur.textContent = '0:00';
    mediaEls.play.textContent = '▶';
    mediaEls.play.dataset.tip = 'Play';
    mediaEls.note.textContent = 'Windows has no player open. Spotify, YouTube, Apple Music or a browser will show up here.';
    anchor = { key: '', at: Date.now(), pos: 0, dur: 0, playing: false, reliable: false, last: 0 };
    pill.classList.add('paused');
    return;
  }
  const playing = src.status === 'Playing';
  mediaEls.title.textContent = src.title || 'Unknown track';
  mediaEls.artist.textContent = [src.artist, src.album].filter(Boolean).join(' · ') || 'Unknown artist';
  mediaEls.play.textContent = playing ? '❚❚' : '▶';
  mediaEls.play.dataset.tip = playing ? 'Pause' : 'Play';
  syncAnchor(src, playing);
  const shown = currentPos();
  mediaEls.cur.textContent = fmtSec(shown);
  mediaEls.dur.textContent = fmtSec(anchor.dur);
  const pct = anchor.dur ? (shown / anchor.dur) * 100 : 0;
  mediaEls.fill.style.width = `${Math.min(100, pct)}%`;
  mediaEls.seek.max = String(Math.max(0, Math.floor(anchor.dur)));
  if (!mediaEls.seek.matches(':active') && !mediaEls.seek.dataset.dragging) {
    mediaEls.seek.value = String(Math.max(0, Math.floor(shown)));
  }
  const others = list.filter((s) => s.i !== src.i).length;
  mediaEls.note.textContent = src.app
    ? `From ${appLabel(src.app)}${others ? ` · ${list.length} players open` : ''}`
    : 'Windows media controls';
  pill.classList.toggle('paused', !playing);
}

setInterval(() => {
  if (!anchor.playing || !anchor.dur) return;
  if (mediaEls.seek.matches(':active') || mediaEls.seek.dataset.dragging) return;
  const pos = currentPos();
  mediaEls.cur.textContent = fmtSec(pos);
  mediaEls.fill.style.width = `${Math.min(100, (pos / anchor.dur) * 100)}%`;
  if (document.activeElement !== mediaEls.seek) mediaEls.seek.value = String(Math.floor(pos));
}, 250);

document.querySelectorAll('.cbtn').forEach((btn) => {
  btn.addEventListener('click', () => {
    /* the main process answers with the new state straight away, so nothing waits
       on the player before the button reacts */
    api.mediaCommand(`${btn.dataset.act}:${mediaIndex}`);
  });
});
api.onMedia(renderMedia);
mediaEls.seek.addEventListener('input', () => {
  mediaEls.seek.dataset.dragging = 'true';
  mediaEls.cur.textContent = fmtSec(Number(mediaEls.seek.value));
});
mediaEls.seek.addEventListener('change', () => {
  api.mediaCommand(`seek:${mediaIndex}:${mediaEls.seek.value}`);
  anchor = { ...anchor, at: Date.now(), pos: Number(mediaEls.seek.value) || 0 };
  delete mediaEls.seek.dataset.dragging;
});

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
    el.title = f.path;
    el.innerHTML = `
      <button type="button" class="rm" aria-label="Remove ${esc(f.name)} from shelf" data-tip="Remove from shelf" data-tip-side="up"><svg class="ico"><use href="#i-x"/></svg></button>
      <span class="thumb" draggable="true">${esc((f.ext || 'file').toUpperCase().slice(0, 4))}</span>
      <em>${esc(f.name)}</em>`;
    el.querySelector('.thumb').addEventListener('click', () => api.openShelfItem(f.id));
    el.querySelector('em').addEventListener('dblclick', () => api.revealShelfItem(f.id));
    el.querySelector('.rm').addEventListener('click', async (ev) => {
      ev.stopPropagation();
      try {
        renderShelf(await api.removeFromShelf(f.id));
        toast('Removed from shelf');
      } catch {
        toast('Could not remove this file');
      }
    });
    el.querySelector('.thumb').addEventListener('dragstart', () => {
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
    const isImage = c.kind === 'image' && !!c.thumb;
    const preview = isImage ? `<span class="clip-art"><img src="${c.thumb}" alt="" /></span>` : '';
    /* text clips get room to show the actual words; the grid scrolls from there */
    const full = String(c.text || '').replace(/\s+/g, ' ').trim();
    const shown = full.slice(0, 400);
    el.innerHTML = `
      <span class="clip-top"><svg class="ico"><use href="#i-clipboard"/></svg>${esc(c.kind)}<span>${fmtTime(c.at)}</span></span>
      ${preview}
      <b class="clip-text${isImage ? ' one' : ''}">${esc(shown)}</b>
      ${full.length > 400 ? '<span class="clip-more">more…</span>' : ''}
      <em>${c.pinned ? 'Pinned' : 'Click to copy'}</em>
      <span class="acts">
        <button data-a="pin" aria-label="Pin" data-tip="Pin to top" data-tip-side="up"><svg class="ico"><use href="#i-pin"/></svg></button>
        <button data-a="del" aria-label="Delete" data-tip="Delete" data-tip-side="up"><svg class="ico"><use href="#i-x"/></svg></button>
      </span>`;
    if (full) el.title = full.slice(0, 600);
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
      const seconds = b.charging ? b.chargingTime : b.dischargingTime;
      document.getElementById('battRemaining').textContent = Number.isFinite(seconds) && seconds >= 0
        ? `${b.charging ? 'Until full' : 'Remaining'} · ${formatDuration(seconds)}`
        : 'Time remaining unavailable';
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
  if (Number.isFinite(s.batterySeconds) && s.batterySeconds >= 0) {
    document.getElementById('battRemaining').textContent = `Remaining · ${formatDuration(s.batterySeconds)}`;
  }
  document.getElementById('saverState').textContent = typeof s.batterySaver === 'boolean'
    ? `Battery saver ${s.batterySaver ? 'On' : 'Off'}` : 'Battery saver status unavailable';
  document.getElementById('deviceTemp').textContent = Number.isFinite(s.temperatureC) ? `${s.temperatureC}°C` : '—';
  document.getElementById('deviceTempNote').textContent = Number.isFinite(s.temperatureC)
    ? 'Reported by a Windows thermal sensor' : 'No compatible thermal sensor exposed to Windows';
});

function formatDuration(seconds) {
  const mins = Math.max(0, Math.floor(seconds / 60));
  const hours = Math.floor(mins / 60);
  const days = Math.floor(hours / 24);
  if (days) return `${days}d ${hours % 24}h`;
  if (hours) return `${hours}h ${mins % 60}m`;
  return `${mins}m`;
}
document.getElementById('saverSettings').addEventListener('click', () => api.openExternal('ms-settings:batterysaver'));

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
  /* the calendar's task column reads the same list */
  if (state.calendar) { calSig = ''; renderCalendar(state.calendar); }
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

/* --------------------------------------------------------------- calendar */
const calBody = document.getElementById('calBody');
let calSig = '';
/* month shown on the left and the day picked from it, kept across re-renders */
const calView = { ym: null, sel: null };

const calMidnight = (t) => {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
const calDayLabel = (t) => {
  const days = Math.round((calMidnight(t) - calMidnight(Date.now())) / 864e5);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days < 0) return 'Earlier';
  return new Date(t).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
};
const calClock = (e) => (e.allDay ? 'All day' : new Date(e.start).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
const calAgo = (ts) => {
  if (!ts) return 'not synced yet';
  const min = Math.round((Date.now() - ts) / 60000);
  if (min < 1) return 'synced just now';
  if (min < 60) return `synced ${min} min ago`;
  return `synced ${Math.round(min / 60)} h ago`;
};

function renderCalendar(c) {
  const cal = c || {};
  state.calendar = cal;
  /* the poll and the push both land here; rebuilding while the person types a
     client id would wipe the field, so only touch the DOM when state moved */
  const sig = [cal.connected, cal.mode, cal.syncing, cal.error, cal.email, cal.lastSync,
    (cal.events || []).map((e) => `${e.id}:${e.start}:${e.title}`).join(','), JSON.stringify(cal.holidayPrefs || {}),
    JSON.stringify(cal.countries || []), cal.clientId,
    calView.ym ? calView.ym.getTime() : 0, calView.sel,
    (state.reminders || []).map((r) => r.id).join(',')].join('|');
  if (sig === calSig) return;
  calSig = sig;

  const evs = cal.events || [];
  const today = calMidnight(Date.now());
  if (!calView.ym) {
    const n = new Date();
    calView.ym = new Date(n.getFullYear(), n.getMonth(), 1);
  }

  const byDay = new Map();
  evs.forEach((e) => {
    const key = calMidnight(e.start);
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(e);
  });

  const year = calView.ym.getFullYear();
  const month = calView.ym.getMonth();
  const firstDow = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const weeks = Math.ceil((firstDow + daysInMonth) / 7);

  const cells = [];
  for (let i = 0; i < weeks * 7; i++) {
    const d = new Date(year, month, 1 - firstDow + i);
    const ts = d.getTime();
    const n = (byDay.get(ts) || []).length;
    const cls = ['cal-cell', d.getMonth() !== month ? 'out' : '', ts === today ? 'today' : '', ts === calView.sel ? 'sel' : '']
      .filter(Boolean).join(' ');
    const tip = `${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}${n ? ` · ${n} event${n > 1 ? 's' : ''}` : ''}`;
    cells.push(`<button class="${cls}" data-day="${ts}" data-tip="${tip}" data-tip-side="up"><span>${d.getDate()}</span>${n ? '<i class="dot"></i>' : ''}</button>`);
  }

  const evRow = (e) => `<div class="cal-ev${e.allDay ? ' allday' : ''}${e.holiday ? ' holiday' : ''}"><i>${calClock(e)}</i><div><b>${esc(e.title)}</b>${e.location ? `<em>${esc(e.location)}</em>` : ''}</div></div>`;

  const shown = calView.sel
    ? (byDay.get(calView.sel) || []).slice()
    : evs.filter((e) => calMidnight(e.start) >= today).sort((a, b) => new Date(a.start) - new Date(b.start));

  let evHtml;
  if (!shown.length) {
    evHtml = calView.sel
      ? '<p class="empty"><b>Nothing that day</b>No events on this date.</p>'
      : (cal.connected
        ? '<p class="empty"><b>Nothing scheduled</b>No upcoming events.</p>'
        : '<p class="empty"><b>Your calendar is ready</b>Connect an account below to sync events. Reminders stay on this device.</p>');
  } else if (calView.sel) {
    evHtml = `<div class="cal-list">${shown.map(evRow).join('')}</div>`;
  } else {
    const groups = new Map();
    shown.forEach((e) => {
      const key = calMidnight(e.start);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(e);
    });
    evHtml = `<div class="cal-list">${[...groups.values()]
      .map((day) => `<div class="cal-day">${calDayLabel(day[0].start)}<span>${day.length}</span></div>${day.map(evRow).join('')}`)
      .join('')}</div>`;
  }

  const tasks = (state.reminders || []).filter((r) => !r.done);
  const taskHtml = tasks.length
    ? `<div class="cal-tasks">${tasks
      .map((r) => `<button class="cal-task" data-task="${r.id}" data-tip="Mark as done"><span class="tick"><svg class="ico"><use href="#i-check"/></svg></span><b>${esc(r.text)}</b><em>${r.at ? calClock({ start: r.at }) : ''}</em></button>`)
      .join('')}</div>`
    : '<p class="cal-notask">No reminders yet. Add one here to save it on this device.</p>';

  const sideTitle = calView.sel
    ? new Date(calView.sel).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' })
    : 'Next up';

  const calActions = cal.connected
    ? '<div class="chips cal-acts"><button class="chip" id="calSync" data-tip="Check for new events now">Refresh</button><button class="chip" id="calOff" data-tip="Disconnect event syncing">Disconnect</button></div>'
    : '';
  const holidayCountries = Array.isArray(cal.countries) && cal.countries.length
    ? cal.countries
    : Object.entries({ KE: 'Kenya', UG: 'Uganda', TZ: 'Tanzania', ZA: 'South Africa', GB: 'United Kingdom', US: 'United States' }).map(([code, name]) => ({ code, name }));
  calBody.innerHTML = `
    <div class="cal-top">
      <span class="cal-who">${esc(cal.connected ? (cal.email || (cal.mode === 'ical' ? 'iCal feed' : 'Google Calendar')) : 'My calendar')}</span>
      <span class="cal-when">${cal.syncing ? 'Syncing…' : cal.connected ? calAgo(cal.lastSync) : 'Ready offline'}</span>
    </div>
    ${calActions}
    ${cal.error ? `<p class="cal-err">${esc(cal.error)}</p>` : ''}
    <div class="cal-wrap">
      <div class="cal-month">
        <div class="cal-mhead">
          <button class="cal-nav" id="calPrev" aria-label="Previous month" data-tip="Previous month">‹</button>
          <span class="cal-mname">${calView.ym.toLocaleDateString([], { month: 'long', year: 'numeric' })}</span>
          <button class="cal-nav" id="calNext" aria-label="Next month" data-tip="Next month">›</button>
        </div>
        <div class="cal-dow">${['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d) => `<span>${d}</span>`).join('')}</div>
        <div class="cal-grid">${cells.join('')}</div>
      </div>
      <div class="cal-side">
        <div class="cal-sidehead"><span>${sideTitle}</span>${calView.sel ? '<button class="chip" id="calAll" data-tip="Back to what is next">Next up</button>' : ''}</div>
        ${evHtml}
        <div class="cal-sec">Tasks</div>
        ${taskHtml}
        <form class="cal-add-form" id="calTaskForm">
          <input id="calTaskText" type="text" placeholder="Add a reminder…" autocomplete="off" aria-label="Reminder text" />
          <input id="calTaskTime" type="time" aria-label="Reminder time (optional)" />
          <button class="ghost" type="submit">Add</button>
        </form>
      </div>
    </div>
    <details class="cal-connect cal-settings">
      <summary>Calendar settings</summary>
      <div class="cal-connect-body cal-holiday-options">
        <label class="toggle"><input id="calChristian" type="checkbox" ${cal.holidayPrefs?.showChristian ? 'checked' : ''}/> Show Christian holidays</label>
        <label class="toggle"><input id="calPublic" type="checkbox" ${cal.holidayPrefs?.showPublic ? 'checked' : ''}/> Show public holidays</label>
        <label class="cal-country-label" for="calCountry">Country <span>(Auto detects from Windows region)</span></label>
        <input id="calCountry" class="cal-country" list="calCountries" value="${esc(cal.holidayPrefs?.country || 'auto')}" placeholder="Auto or type a country" />
        <p class="cal-detected">${String(cal.holidayPrefs?.country || 'auto').toLowerCase() === 'auto'
          ? (cal.detectedCountry ? `Auto detected: ${esc(cal.detectedCountryName || cal.detectedCountry)} (${esc(cal.detectedCountry)})` : 'Auto detection did not find a country. Choose one above.')
          : `Using selected country: ${esc(holidayCountries.find((item) => item.name.toLowerCase() === String(cal.holidayPrefs.country).toLowerCase() || item.code.toLowerCase() === String(cal.holidayPrefs.country).toLowerCase())?.name || cal.holidayPrefs.country)}`}</p>
        <datalist id="calCountries">${[['auto', 'Auto detect'], ...holidayCountries.map((item) => [item.code, item.name])].map(([code, name]) => `<option value="${esc(code === 'auto' ? 'auto' : name)}" label="${esc(code === 'auto' ? name : code)}"></option>`).join('')}</datalist>
        <p class="note">Public holidays are loaded online for the selected country. Your synced calendar and reminders work independently.</p>
      </div>
    </details>
    <details class="cal-connect">
      <summary>Connect or manage calendar sync</summary>
      <div class="cal-connect-body">
        <div class="cal-opt">
          <b>Sign in with Google</b>
          <p class="note">Connect once to sync Google Calendar events. Your calendar and reminders stay available when signed out.</p>
          <form class="add-rem" id="calGForm">
            <input id="calClient" type="text" placeholder="Google OAuth client ID" autocomplete="off" />
            <button class="ghost" type="submit">Sign in</button>
          </form>
          <details class="cal-how"><summary>How to get a Client ID</summary>
            <ol><li>Open console.cloud.google.com and choose a project.</li>
            <li>Enable Google Calendar API.</li>
            <li>Create an OAuth client ID for a Desktop app, then paste it above.</li></ol>
          </details>
        </div>
        <div class="cal-opt">
          <b>Or sync an iCal feed</b>
          <p class="note">Paste a private calendar feed address. Google sign-in is not required.</p>
          <form class="add-rem" id="calIForm">
            <input id="calUrl" type="text" placeholder="https://…/basic.ics" autocomplete="off" />
            <button class="ghost" type="submit">Connect</button>
          </form>
        </div>
      </div>
    </details>`;

  const saveHolidayPrefs = async () => {
    const next = await api.calendarHolidayPrefs({
      showChristian: document.getElementById('calChristian').checked,
      showPublic: document.getElementById('calPublic').checked,
      country: document.getElementById('calCountry').value.trim() || 'auto'
    });
    calSig = '';
    renderCalendar(next);
  };
  document.getElementById('calChristian').addEventListener('change', saveHolidayPrefs);
  document.getElementById('calPublic').addEventListener('change', saveHolidayPrefs);
  document.getElementById('calCountry').addEventListener('change', saveHolidayPrefs);

  calBody.querySelectorAll('.cal-cell').forEach((b) => {
    b.addEventListener('click', () => {
      const ts = Number(b.dataset.day);
      calView.sel = calView.sel === ts ? null : ts;
      calSig = '';
      renderCalendar(cal);
    });
  });
  const calAll = document.getElementById('calAll');
  if (calAll) calAll.addEventListener('click', () => { calView.sel = null; calSig = ''; renderCalendar(cal); });
  document.getElementById('calPrev').addEventListener('click', () => {
    calView.ym = new Date(year, month - 1, 1);
    calSig = '';
    renderCalendar(cal);
  });
  document.getElementById('calNext').addEventListener('click', () => {
    calView.ym = new Date(year, month + 1, 1);
    calSig = '';
    renderCalendar(cal);
  });
  calBody.querySelectorAll('.cal-task').forEach((b) => {
    b.addEventListener('click', async () => renderRems(await api.doneReminder(b.dataset.task)));
  });

  document.getElementById('calTaskForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const text = document.getElementById('calTaskText').value.trim();
    if (!text) return;
    let at = null;
    const time = document.getElementById('calTaskTime').value;
    if (time) {
      const [h, m] = time.split(':').map(Number);
      const date = new Date(calView.sel || Date.now());
      date.setHours(h, m, 0, 0);
      if (!calView.sel && date.getTime() < Date.now()) date.setDate(date.getDate() + 1);
      at = date.getTime();
    }
    renderRems(await api.addReminder(text, at));
    toast('Reminder saved on this device');
  });

  document.getElementById('calGForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = ev.target.querySelector('button');
    btn.disabled = true;
    btn.textContent = 'Waiting…';
    toast('Finish sign-in in the browser window');
    const next = await api.calendarGoogle(document.getElementById('calClient').value);
    calSig = '';
    renderCalendar(next);
    toast(next.error ? next.error : 'Calendar connected');
  });

  document.getElementById('calIForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = ev.target.querySelector('button');
    btn.disabled = true;
    btn.textContent = 'Connecting…';
    const next = await api.calendarIcal(document.getElementById('calUrl').value);
    calSig = '';
    renderCalendar(next);
    toast(next.error ? next.error : next.events?.length ? 'Synced ' + next.events.length + ' events' : 'Feed connected');
  });

  const calSync = document.getElementById('calSync');
  if (calSync) calSync.addEventListener('click', async () => {
    const next = await api.calendarSync();
    calSig = '';
    renderCalendar(next);
    toast(next.error ? next.error : 'Calendar refreshed');
  });
  const calOff = document.getElementById('calOff');
  if (calOff) calOff.addEventListener('click', async () => {
    const next = await api.calendarOff();
    calSig = '';
    renderCalendar(next);
    toast('Calendar disconnected');
  });
}

api.onCalendar(renderCalendar);
setInterval(() => {
  if (state.calendar?.connected) { calSig = ''; renderCalendar(state.calendar); }
}, 60_000);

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
  /* palettes were replaced; map anything saved from the old set */
  const surfaces = surfaceChips.map((c) => c.dataset.surface);
  root.dataset.surface = surfaces.includes(s.settings.surface) ? s.settings.surface : 'emerald';
  if (s.settings.progress) root.dataset.progress = s.settings.progress;
  syncChips();
  document.getElementById('startupToggle').checked = !!s.settings.launchAtStartup;
  document.getElementById('mediaToggle').checked = !!s.settings.pollMedia;
  document.getElementById('versionNote').textContent = `NotchPixel ${s.versions.app} · Electron ${s.versions.electron}`;
  renderClips(s.clips);
  renderShelf(s.shelf);
  renderRems(s.reminders);
  renderEvents(s.events);
  renderCalendar(s.calendar);
  renderMedia(s.media);
  paintMic(s.mic);
  showView('music');
  measure();
  reportBounds();
})();
