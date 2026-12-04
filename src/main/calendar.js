'use strict';

/*
 * Google Calendar, two ways:
 *
 *  - "Sign in with Google": OAuth 2.0 for installed apps. Google requires each
 *    app to bring its own OAuth client id, so the person pastes a free Desktop
 *    client id once. The sign-in runs on a loopback listener with PKCE, so no
 *    client secret is ever shipped or stored.
 *  - A secret iCal address: no sign-in at all, works with Google and anything
 *    else that publishes an .ics feed.
 *
 * Either way the events land in one local cache that the island renders. The
 * refresh token is encrypted with Electron's safeStorage when Windows offers it.
 */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { app, shell, safeStorage } = require('electron');

const WINDOW_DAYS = 365;
const SYNC_EVERY = 3 * 60 * 1000;
const SCOPES = 'openid email https://www.googleapis.com/auth/calendar.readonly';

const file = () => path.join(app.getPath('userData'), 'calendar.json');

let cfg = { mode: null, icalUrl: '', clientId: '', email: '', tokens: null };
let events = [];
let lastSync = 0;
let error = '';
let syncing = false;
let timer = null;
let listener = () => {};
let holidayPrefs = { showChristian: false, showPublic: false, country: 'auto' };
let holidayCache = new Map();
let countries = [];

const COUNTRIES = {
  AU: 'Australia', AT: 'Austria', BE: 'Belgium', BR: 'Brazil', CA: 'Canada', CN: 'China',
  CO: 'Colombia', CZ: 'Czechia', DK: 'Denmark', EG: 'Egypt', FI: 'Finland', FR: 'France',
  DE: 'Germany', GH: 'Ghana', GR: 'Greece', IN: 'India', ID: 'Indonesia', IE: 'Ireland',
  IL: 'Israel', IT: 'Italy', JP: 'Japan', KE: 'Kenya', MY: 'Malaysia', MX: 'Mexico',
  NL: 'Netherlands', NZ: 'New Zealand', NG: 'Nigeria', NO: 'Norway', PK: 'Pakistan',
  PH: 'Philippines', PL: 'Poland', PT: 'Portugal', RO: 'Romania', RU: 'Russia', SA: 'Saudi Arabia',
  SG: 'Singapore', ZA: 'South Africa', KR: 'South Korea', ES: 'Spain', SE: 'Sweden',
  CH: 'Switzerland', TZ: 'Tanzania', TH: 'Thailand', TR: 'Turkey', UG: 'Uganda', UA: 'Ukraine',
  AE: 'United Arab Emirates', GB: 'United Kingdom', US: 'United States', VN: 'Vietnam', ZW: 'Zimbabwe'
};

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/* ------------------------------------------------------------ secret at rest */

function seal(value) {
  if (!value) return '';
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return `enc:${safeStorage.encryptString(value).toString('base64')}`;
    }
  } catch { /* fall through to plain */ }
  return `raw:${value}`;
}

function unseal(value) {
  if (!value) return '';
  try {
    if (value.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(value.slice(4), 'base64'));
    if (value.startsWith('raw:')) return value.slice(4);
  } catch { /* corrupt or a different Windows profile */ }
  return '';
}

function loadCfg() {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
    cfg = {
      mode: raw.mode || null,
      icalUrl: raw.icalUrl || '',
      clientId: raw.clientId || '',
      email: raw.email || '',
      tokens: raw.refresh ? { refresh: unseal(raw.refresh), access: '', expiry: 0 } : null,
      holidayPrefs: { ...holidayPrefs, ...(raw.holidayPrefs || {}) }
    };
    holidayPrefs = { ...holidayPrefs, ...(raw.holidayPrefs || {}) };
  } catch {
    cfg = { mode: null, icalUrl: '', clientId: '', email: '', tokens: null };
  }
}

function saveCfg() {
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), JSON.stringify({
      mode: cfg.mode,
      icalUrl: cfg.icalUrl,
      clientId: cfg.clientId,
      email: cfg.email,
      holidayPrefs,
      refresh: cfg.tokens ? seal(cfg.tokens.refresh) : ''
    }, null, 2));
  } catch (err) {
    console.error('[calendar] save failed', err.message);
  }
}

/* ----------------------------------------------------------------- state out */

const connected = () => (cfg.mode === 'google' ? !!cfg.tokens?.refresh : cfg.mode === 'ical' ? !!cfg.icalUrl : false);

const snapshot = () => ({
  mode: cfg.mode,
  connected: connected(),
  email: cfg.email,
  clientId: cfg.clientId,
  events: mergeHolidays(events),
  holidayPrefs,
  detectedCountry: autoCountry(),
  detectedCountryName: (() => {
    const code = autoCountry();
    if (!code) return '';
    return countries.find((item) => item.code === code)?.name || COUNTRIES[code]
      || (() => { try { return new Intl.DisplayNames([app.getLocale?.() || 'en'], { type: 'region' }).of(code); } catch { return ''; } })();
  })(),
  countries,
  lastSync,
  error,
  syncing
});

function easterSunday(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

function dateEvent(date, title, id) {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  return { id, title, start, end: start + 864e5, allDay: true, location: '', holiday: true };
}

function christianEvents() {
  if (!holidayPrefs.showChristian) return [];
  const year = new Date().getFullYear();
  const out = [];
  for (let y = year; y <= year + 1; y++) {
    const easter = easterSunday(y);
    const offset = (n) => new Date(easter.getFullYear(), easter.getMonth(), easter.getDate() + n);
    out.push(dateEvent(new Date(y, 11, 25), 'Christmas Day', `christian-${y}-christmas`));
    out.push(dateEvent(new Date(y, 11, 24), 'Christmas Eve', `christian-${y}-christmas-eve`));
    out.push(dateEvent(offset(-2), 'Good Friday', `christian-${y}-good-friday`));
    out.push(dateEvent(easter, 'Easter Sunday', `christian-${y}-easter`));
    out.push(dateEvent(offset(1), 'Easter Monday', `christian-${y}-easter-monday`));
    out.push(dateEvent(offset(39), 'Ascension Day', `christian-${y}-ascension`));
    out.push(dateEvent(offset(49), 'Pentecost', `christian-${y}-pentecost`));
  }
  return out;
}

function autoCountry() {
  const locale = app.getLocale?.() || Intl.DateTimeFormat().resolvedOptions().locale || '';
  const region = /[-_]([A-Za-z]{2})(?:$|[-_])/.exec(locale)?.[1]?.toUpperCase();
  return region && /^[A-Z]{2}$/.test(region) ? region : '';
}

async function publicHolidayEvents() {
  if (!holidayPrefs.showPublic) return [];
  const country = selectedCountry();
  if (!country) return [];
  const year = new Date().getFullYear();
  const found = [];
  for (const y of [year, year + 1]) {
    const key = `${country}-${y}`;
    let items = holidayCache.get(key);
    if (!items) {
      try {
        const res = await fetch(`https://nagerholidays.com/api/v4/Holidays/${country}/${y}`);
        if (!res.ok) continue;
        items = await res.json();
        if (!Array.isArray(items)) continue;
        holidayCache.set(key, items);
      } catch { continue; }
    }
    for (const h of items) {
      if (!h.date || !h.name || !/^\d{4}-\d{2}-\d{2}$/.test(h.date)) continue;
      const [yy, mm, dd] = h.date.split('-').map(Number);
      found.push(dateEvent(new Date(yy, mm - 1, dd), h.name, `public-${country}-${h.date}-${h.name}`));
    }
  }
  return found;
}

async function loadCountries() {
  try {
    const res = await fetch('https://nagerholidays.com/api/v4/Countries/Available');
    if (!res.ok) return;
    const list = await res.json();
    if (!Array.isArray(list)) return;
    countries = list.map((item) => ({
      code: String(item.countryCode || item.code || '').toUpperCase(),
      name: String(item.name || item.commonName || item.countryName || '')
    })).filter((item) => /^[A-Z]{2}$/.test(item.code) && item.name).sort((a, b) => a.name.localeCompare(b.name));
  } catch { /* names are a convenience; country codes remain accepted */ }
}

function selectedCountry() {
  const rawCountry = String(holidayPrefs.country || 'auto').trim();
  return rawCountry.toLowerCase() === 'auto' ? autoCountry()
    : (/^[A-Za-z]{2}$/.test(rawCountry) ? rawCountry.toUpperCase()
      : (countries.find((item) => item.name.toLowerCase() === rawCountry.toLowerCase())?.code
        || Object.entries(COUNTRIES).find(([, name]) => name.toLowerCase() === rawCountry.toLowerCase())?.[0]));
}

function mergeHolidays(base) {
  const combined = [...(base || []), ...christianEvents()];
  const country = selectedCountry();
  const cachedPublic = holidayPrefs.showPublic
    ? [...holidayCache.entries()].filter(([key]) => key.startsWith(`${country}-`)).flatMap(([, list]) => list.map((h) => {
      const [y, m, d] = h.date.split('-').map(Number);
      return dateEvent(new Date(y, m - 1, d), h.name, `public-${country}-${h.date}-${h.name}`);
    })) : [];
  combined.push(...cachedPublic);
  const seen = new Set();
  return combined.filter((e) => {
    const key = `${e.start}|${String(e.title).toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => a.start - b.start);
}

async function setHolidayPrefs(patch = {}) {
  holidayPrefs = {
    showChristian: !!patch.showChristian,
    showPublic: !!patch.showPublic,
    country: String(patch.country || 'auto').trim().slice(0, 80) || 'auto'
  };
  saveCfg();
  await publicHolidayEvents();
  emit();
  return snapshot();
}

const emit = () => { try { listener(snapshot()); } catch { /* window gone */ } };

/* ------------------------------------------------------------------ ical feed */

const unfold = (text) => String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, '');

const unescapeText = (v) => String(v)
  .replace(/\\n/gi, ' ')
  .replace(/\\,/g, ',')
  .replace(/\\;/g, ';')
  .replace(/\\\\/g, '\\');

/* 20261203T090000Z, 20261203T090000 (floating) or 20261203 (all day).
   TZID is not resolved — a feed's floating times are read as local time, which
   is what Google publishes for the calendar owner's own zone. */
function parseWhen(value) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(String(value).trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  if (h === undefined) return { at: new Date(+y, +mo - 1, +d).getTime(), allDay: true };
  if (z) return { at: Date.UTC(+y, +mo - 1, +d, +h, +mi, +s), allDay: false };
  return { at: new Date(+y, +mo - 1, +d, +h, +mi, +s).getTime(), allDay: false };
}

const DAY_INDEX = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

/* Expand a repeating event between its start and the sync window. Handles the
   parts Google actually emits: frequency, interval, count/until, BYDAY,
   BYMONTHDAY. Anything stranger simply shows its first occurrence. */
function expand(carry, first, limit) {
  const rule = {};
  String(carry.rrule).split(';').forEach((part) => {
    const [k, v] = part.split('=');
    if (k) rule[k.toUpperCase()] = v;
  });
  const freq = String(rule.FREQ || '').toUpperCase();
  const interval = Math.max(1, Number(rule.INTERVAL || 1) || 1);
  const max = Math.min(Number(rule.COUNT || 80) || 80, 80);
  const until = rule.UNTIL ? (parseWhen(rule.UNTIL)?.at ?? Infinity) : Infinity;

  const start = new Date(first);
  const midnight = new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime();
  const timeOfDay = first - midnight;
  const out = [];

  if (freq === 'DAILY') {
    for (let i = 0; i < max; i++) {
      const t = first + i * interval * 864e5;
      if (t > limit || t > until) break;
      out.push(t);
    }
    return out;
  }

  if (freq === 'WEEKLY') {
    const days = (rule.BYDAY || '')
      .split(',')
      .map((d) => DAY_INDEX[d.trim().slice(-2)])
      .filter((n) => n !== undefined)
      .sort((a, b) => a - b);
    const weekdays = days.length ? days : [start.getDay()];
    let cursor = midnight - start.getDay() * 864e5; /* Sunday of the first week */
    for (let w = 0; w < 60 && out.length < max; w++) {
      for (const dow of weekdays) {
        const t = cursor + dow * 864e5 + timeOfDay;
        if (t < first) continue;
        if (t > limit || t > until || out.length >= max) return out;
        out.push(t);
      }
      cursor += interval * 7 * 864e5;
      if (cursor > limit && cursor > until) break;
    }
    return out;
  }

  if (freq === 'MONTHLY' || freq === 'YEARLY') {
    const doms = (rule.BYMONTHDAY || String(start.getDate()))
      .split(',')
      .map((n) => Number(n))
      .filter((n) => n > 0 && n <= 31);
    const months = freq === 'YEARLY' ? 12 * interval : interval;
    const monthsDom = doms.length ? doms : [start.getDate()];
    for (let step = 0; step < 60 && out.length < max; step++) {
      const anchor = new Date(start.getFullYear(), start.getMonth() + step * months, 1);
      for (const dom of monthsDom) {
        const day = new Date(anchor.getFullYear(), anchor.getMonth(), dom);
        if (day.getMonth() !== anchor.getMonth()) continue; /* 31st of a short month */
        const t = day.getTime() + timeOfDay;
        if (t < first) continue;
        if (t > limit || t > until || out.length >= max) return out;
        out.push(t);
      }
      if (anchor.getTime() > limit) break;
    }
  }
  return out;
}

function parseIcs(text) {
  const now = Date.now();
  const limit = now + WINDOW_DAYS * 864e5;
  const from = now - 12 * 3600e3;
  const out = [];
  let cur = null;

  for (const line of unfold(text).split('\n')) {
    if (line.startsWith('BEGIN:VEVENT')) { cur = {}; continue; }
    if (line.startsWith('END:VEVENT')) {
      if (cur && cur.start) {
        const dur = cur.end && cur.end.at > cur.start.at
          ? cur.end.at - cur.start.at
          : (cur.start.allDay ? 864e5 : 3600e3);
        const skip = new Set((cur.exdate || []).map((d) => d.at));
        const starts = cur.rrule ? expand(cur, cur.start.at, limit) : [cur.start.at];
        starts.forEach((at) => {
          if (at < from || at > limit || skip.has(at)) return;
          out.push({
            id: `${cur.uid || cur.summary || 'event'}-${at}`,
            title: cur.summary || 'Untitled',
            start: at,
            end: at + dur,
            allDay: !!cur.start.allDay,
            location: cur.location || ''
          });
        });
      }
      cur = null;
      continue;
    }
    if (!cur) continue;

    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const head = line.slice(0, colon);
    const value = line.slice(colon + 1);
    const [rawKey, ...params] = head.split(';');
    const key = rawKey.toUpperCase();

    if (key === 'SUMMARY') cur.summary = unescapeText(value);
    else if (key === 'LOCATION') cur.location = unescapeText(value);
    else if (key === 'UID') cur.uid = value;
    else if (key === 'RRULE') cur.rrule = value;
    else if (key === 'DTSTART') cur.start = parseWhen(value);
    else if (key === 'DTEND') cur.end = parseWhen(value);
    else if (key === 'EXDATE' && params) {
      cur.exdate = (cur.exdate || []).concat(value.split(',').map(parseWhen).filter(Boolean));
    }
  }

  out.sort((a, b) => a.start - b.start);
  return out.slice(0, 1000);
}

async function icalEvents() {
  const res = await fetch(cfg.icalUrl, { headers: { 'user-agent': 'NotchPixel' } });
  if (!res.ok) throw new Error(`The feed answered ${res.status}. Check the address is still shared.`);
  return parseIcs(await res.text());
}

/* ------------------------------------------------------------------ oauth */

async function tokenRequest(params) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString()
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error_description || json.error || `Google answered ${res.status}`);
  return json;
}

async function accessToken() {
  const tokens = cfg.tokens;
  if (!tokens?.refresh) throw new Error('Sign in first.');
  if (tokens.access && tokens.expiry > Date.now() + 60_000) return tokens.access;
  const json = await tokenRequest({
    client_id: cfg.clientId,
    refresh_token: tokens.refresh,
    grant_type: 'refresh_token'
  });
  tokens.access = json.access_token;
  tokens.expiry = Date.now() + (json.expires_in || 3600) * 1000;
  return tokens.access;
}

async function fetchEmail(access) {
  try {
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { authorization: `Bearer ${access}` }
    });
    if (!res.ok) return '';
    return (await res.json()).email || '';
  } catch {
    return '';
  }
}

/* Loopback listener + PKCE: Google's supported flow for installed apps. The
   browser talks to 127.0.0.1 only; nothing leaves this machine but the code. */
function loopbackSignIn(clientId) {
  return new Promise((resolve, reject) => {
    const verifier = b64url(crypto.randomBytes(32));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));
    let settled = false;

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      try { server.close(); } catch { /* already closed */ }
      if (err) reject(err);
      else resolve(value);
    };

    const page = (msg, ok) => `<!doctype html><meta charset="utf-8"><title>NotchPixel</title>
      <body style="font:15px system-ui;background:#0b0d11;color:#f4f6f9;display:grid;place-items:center;height:100vh;margin:0">
      <div style="text-align:center"><h1 style="font-size:19px;margin:0 0 8px">${ok ? 'Connected' : 'Not connected'}</h1>
      <p style="color:#9aa3af;margin:0">${msg}</p></div></body>`;

    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname !== '/') { res.writeHead(404).end(); return; }
      const code = url.searchParams.get('code');
      const back = url.searchParams.get('state');
      const denied = url.searchParams.get('error');

      if (denied) {
        res.writeHead(200, { 'content-type': 'text/html' }).end(page('Access was not granted. You can close this tab.', false));
        finish(new Error(denied === 'access_denied' ? 'Sign-in was cancelled.' : denied));
        return;
      }
      if (!code || back !== state) {
        res.writeHead(400, { 'content-type': 'text/html' }).end(page('That response did not match this sign-in. Try again.', false));
        finish(new Error('The sign-in response did not match.'));
        return;
      }
      try {
        const json = await tokenRequest({
          code,
          client_id: clientId,
          code_verifier: verifier,
          grant_type: 'authorization_code',
          redirect_uri: `http://127.0.0.1:${server.address().port}`
        });
        res.writeHead(200, { 'content-type': 'text/html' }).end(page('NotchPixel can read your calendars. You can close this tab.', true));
        finish(null, {
          refresh: json.refresh_token || '',
          access: json.access_token || '',
          expiry: Date.now() + (json.expires_in || 3600) * 1000
        });
      } catch (err) {
        res.writeHead(500, { 'content-type': 'text/html' }).end(page('Google returned an error. You can close this tab and try again.', false));
        finish(err);
      }
    });

    const timeout = setTimeout(() => finish(new Error('Sign-in timed out. Try again.')), 300_000);

    server.on('error', (err) => finish(err));
    server.listen(0, '127.0.0.1', () => {
      const redirect = `http://127.0.0.1:${server.address().port}`;
      const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      auth.searchParams.set('client_id', clientId);
      auth.searchParams.set('redirect_uri', redirect);
      auth.searchParams.set('response_type', 'code');
      auth.searchParams.set('scope', SCOPES);
      auth.searchParams.set('access_type', 'offline');
      auth.searchParams.set('prompt', 'consent');
      auth.searchParams.set('state', state);
      auth.searchParams.set('code_challenge', challenge);
      auth.searchParams.set('code_challenge_method', 'S256');
      shell.openExternal(auth.toString());
    });
  });
}

async function googleEvents() {
  const token = await accessToken();
  const url = new URL('https://www.googleapis.com/calendar/v3/calendars/primary/events');
  url.searchParams.set('timeMin', new Date(Date.now() - 12 * 3600e3).toISOString());
  url.searchParams.set('timeMax', new Date(Date.now() + WINDOW_DAYS * 864e5).toISOString());
  url.searchParams.set('singleEvents', 'true');
  url.searchParams.set('orderBy', 'startTime');
  url.searchParams.set('maxResults', '2500');
  url.searchParams.set('fields', 'items(id,summary,location,status,start,end)');

  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  if (res.status === 401) {
    if (cfg.tokens) { cfg.tokens.access = ''; cfg.tokens.expiry = 0; }
    throw new Error('Google rejected the saved sign-in. Sign in again.');
  }
  if (!res.ok) throw new Error(`Google answered ${res.status}.`);
  const json = await res.json();

  return (json.items || [])
    .filter((i) => i.status !== 'cancelled' && (i.start?.dateTime || i.start?.date))
    .map((i) => {
      const allDay = !!i.start.date;
      const start = i.start.dateTime ? Date.parse(i.start.dateTime) : new Date(`${i.start.date}T00:00:00`).getTime();
      const endRaw = i.end?.dateTime ? Date.parse(i.end.dateTime) : i.end?.date ? new Date(`${i.end.date}T00:00:00`).getTime() : start;
      return {
        id: i.id || `g-${start}`,
        title: i.summary || 'Untitled',
        start,
        end: endRaw > start ? endRaw : start + (allDay ? 864e5 : 3600e3),
        allDay,
        location: i.location || ''
      };
    });
}

/* ------------------------------------------------------------------ public */

async function sync() {
  if (!connected() || syncing) return snapshot();
  syncing = true;
  error = '';
  emit();
  try {
    events = cfg.mode === 'google' ? await googleEvents() : await icalEvents();
    events = events.sort((a, b) => a.start - b.start).slice(0, 1000);
    lastSync = Date.now();
  } catch (err) {
    error = err.message || 'Sync failed.';
  } finally {
    syncing = false;
    emit();
  }
  return snapshot();
}

async function connectIcal(raw) {
  const url = String(raw || '').trim();
  if (!/^https?:\/\/\S+/i.test(url)) {
    error = 'Paste the full https:// address of the calendar feed.';
    emit();
    return snapshot();
  }
  cfg = { ...cfg, mode: 'ical', icalUrl: url, tokens: null, email: '' };
  saveCfg();
  events = [];
  lastSync = 0;
  error = '';
  emit();
  return sync();
}

async function connectGoogle(clientId) {
  const id = String(clientId || '').trim();
  if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(id)) {
    error = 'That is not a Client ID. It ends with .apps.googleusercontent.com — create one as a Desktop app.';
    emit();
    return snapshot();
  }
  cfg.clientId = id;
  saveCfg();
  error = '';
  emit();

  try {
    const tokens = await loopbackSignIn(id);
    if (!tokens.refresh) throw new Error('Google did not return a refresh token. Remove the app at myaccount.google.com/permissions and sign in again.');
    cfg = { ...cfg, mode: 'google', tokens, icalUrl: '' };
    cfg.email = await fetchEmail(tokens.access);
    saveCfg();
    emit();
    await sync();
  } catch (err) {
    error = err.message || 'Sign-in failed.';
    emit();
  }
  return snapshot();
}

function disconnect() {
  cfg = { mode: null, icalUrl: '', clientId: cfg.clientId, email: '', tokens: null };
  events = [];
  lastSync = 0;
  error = '';
  saveCfg();
  emit();
  return snapshot();
}

function start(handler) {
  listener = handler || (() => {});
  loadCfg();
  emit();
  loadCountries().then(() => publicHolidayEvents()).then(emit);
  publicHolidayEvents().then(emit);
  if (connected()) sync();
  clearInterval(timer);
  timer = setInterval(() => { if (connected()) sync(); }, SYNC_EVERY);
}

module.exports = { start, state: snapshot, sync, connectIcal, connectGoogle, disconnect, setHolidayPrefs };
