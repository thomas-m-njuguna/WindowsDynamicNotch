'use strict';

const {
  app, BrowserWindow, ipcMain, screen, clipboard, nativeImage, globalShortcut,
  Notification, shell, Tray, Menu, session
} = require('electron');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { load, save } = require('./store');
const cal = require('./calendar');

const isDev = process.argv.includes('--dev');
const ROOT = path.join(__dirname, '..', '..');

/* PowerShell helpers are unpacked next to app.asar in an installed build,
   because Windows cannot execute a script from inside the archive */
const scriptPath = (name) => {
  const full = path.join(__dirname, name);
  return app.isPackaged ? full.replace('app.asar', 'app.asar.unpacked') : full;
};
const WIN_W = 720;
const WIN_H = 620;

/* Some Windows GPU drivers refuse per-pixel alpha for layered windows
   (electron#40515), so the whole transparent window paints solid black around
   the island. This app is nothing but a transparent window, so composite in
   software unless the user opts back in with --gpu. Must run before ready. */
if (!process.argv.includes('--gpu')) app.disableHardwareAcceleration();

let win = null;
let tray = null;
let quitting = false;
let share = null;

const data = load();

/* ------------------------------------------------------------------ utils */
const runPS = (script, args = [], timeout = 6000) =>
  new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath(script), ...args],
      { windowsHide: true, timeout },
      (err, stdout) => resolve(err ? '' : String(stdout).trim())
    );
  });

const pending = [];
const send = (channel, payload) => {
  if (!win || win.isDestroyed()) return;
  if (win.webContents.isLoading()) {
    pending.push([channel, payload]);
    return;
  }
  win.webContents.send(channel, payload);
};

const pushEvent = (title, body) => {
  data.events.unshift({ id: crypto.randomUUID(), title, body, at: Date.now() });
  data.events = data.events.slice(0, 40);
  save();
  send('events', data.events);
};

const notify = (title, body) => {
  if (Notification.isSupported()) new Notification({ title, body, silent: false }).show();
};

/* ------------------------------------------------------------------ media */
let media = { playing: false };

/* media.ps1 runs as a long-lived worker: WinRT is warmed up once and each
   command is a single line in, one JSON line out, so play/pause is immediate
   instead of paying a PowerShell process start every time. */
let mediaWorker = null;
let mediaWorkerBroken = false;
let mediaBuf = '';
let mediaQueue = [];

function flushMediaQueue() {
  for (const item of mediaQueue) {
    clearTimeout(item.timer);
    item.resolve('');
  }
  mediaQueue = [];
}

function ensureMediaWorker() {
  if (mediaWorker) return mediaWorker;
  if (mediaWorkerBroken) return null;
  try {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath('media.ps1'), 'serve'],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }
    );
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      mediaBuf += chunk;
      let cut;
      while ((cut = mediaBuf.indexOf('\n')) >= 0) {
        const line = mediaBuf.slice(0, cut).trim();
        mediaBuf = mediaBuf.slice(cut + 1);
        const item = mediaQueue.shift();
        if (!item) continue;
        clearTimeout(item.timer);
        item.resolve(line);
        if (mediaQueue.length) {
          try { mediaWorker.stdin.write(`${mediaQueue[0].action}\n`); } catch { /* worker died */ }
        }
      }
    });
    child.stdin.on('error', () => {});
    child.on('error', () => {
      mediaWorkerBroken = true;
      mediaWorker = null;
      flushMediaQueue();
    });
    child.on('exit', () => {
      if (mediaWorker === child) {
        mediaWorker = null;
        flushMediaQueue();
      }
    });
    mediaWorker = child;
  } catch {
    mediaWorkerBroken = true;
  }
  return mediaWorker;
}

function runMedia(action) {
  if (mediaWorkerBroken) return runPS('media.ps1', [action], 8000);
  return new Promise((resolve) => {
    const worker = ensureMediaWorker();
    if (!worker) return resolve('');
    const item = { action, resolve, timer: null };
    item.timer = setTimeout(() => {
      const at = mediaQueue.indexOf(item);
      if (at >= 0) mediaQueue.splice(at, 1);
      if (!mediaQueue.length) {
        mediaWorkerBroken = true;
        try { worker.kill(); } catch { /* already gone */ }
        if (mediaWorker === worker) mediaWorker = null;
      }
      resolve('');
    }, 6000);
    mediaQueue.push(item);
    if (mediaQueue.length === 1) {
      try { worker.stdin.write(`${action}\n`); } catch { /* handled on exit */ }
    }
  });
}

function applyMedia(raw) {
  if (!raw) return false;
  let next;
  try { next = JSON.parse(raw); } catch { return false; }
  if (!next || next.err) return false;
  media = { ...next, at: Date.now() };
  send('media', media);
  return true;
}

let mediaPollBusy = false;
async function pollMedia() {
  if (!data.settings.pollMedia || mediaPollBusy) return;
  mediaPollBusy = true;
  try {
    applyMedia(await runMedia('get'));
  } finally {
    mediaPollBusy = false;
  }
}

/* -------------------------------------------------------------------- mic */
let micState = { muted: false };

async function refreshMic(action = 'get') {
  const raw = await runPS('mic.ps1', [action], 8000);
  if (!raw) return micState;
  try {
    micState = JSON.parse(raw);
    send('mic', micState);
  } catch { /* ignore */ }
  return micState;
}

/* -------------------------------------------------------------- clipboard */
let lastText = '';
let lastImageHash = '';
const clipDir = path.join(app.getPath('userData'), 'clips');

function addClip(item) {
  data.clips.unshift(item);
  const pinned = data.clips.filter((c) => c.pinned);
  const rest = data.clips.filter((c) => !c.pinned).slice(0, 40);
  data.clips = [...pinned, ...rest].slice(0, 60);
  save();
  send('clips', data.clips);
}

function classify(text) {
  const t = text.trim();
  if (/^https?:\/\/\S+$/i.test(t)) return 'link';
  if (t.includes('\n') || (/[{};=<>]/.test(t) && t.length > 40)) return 'snippet';
  return 'text';
}

async function readClipboardImage() {
  // Electron 45 exposes an async, W3C-style clipboard: read() returns ClipboardItems.
  try {
    if (!(await clipboard.has('image/png'))) return null;
    const items = await clipboard.read();
    for (const item of items) {
      const type = (item.types || []).find((t) => t.startsWith('image/'));
      if (!type) continue;
      const blob = await item.getType(type);
      if (blob && typeof blob.arrayBuffer === 'function') return Buffer.from(await blob.arrayBuffer());
    }
  } catch { /* text-only clipboard */ }
  return null;
}

let clipBusy = false;
async function pollClipboard() {
  if (clipBusy) return;
  clipBusy = true;
  try {
    const text = String((await clipboard.readText()) ?? '').trim();
    if (text && text !== lastText) {
      lastText = text;
      addClip({
        id: crypto.randomUUID(),
        kind: classify(text),
        text,
        at: Date.now(),
        pinned: false
      });
    } else if (!text) {
      lastText = '';
    }

    const png = await readClipboardImage();
    if (png && png.length) {
      const hash = crypto.createHash('sha1').update(png).digest('hex');
      if (hash !== lastImageHash) {
        lastImageHash = hash;
        fs.mkdirSync(clipDir, { recursive: true });
        const file = path.join(clipDir, `${hash.slice(0, 12)}.png`);
        fs.writeFileSync(file, png);
        const image = nativeImage.createFromBuffer(png);
        const size = image.getSize();
        const thumb = image.resize({ width: 320 }).toDataURL();
        addClip({
          id: crypto.randomUUID(),
          kind: 'image',
          text: `${size.width} × ${size.height}`,
          file,
          thumb,
          at: Date.now(),
          pinned: false
        });
      }
    }
  } catch (err) {
    console.error('[clipboard]', err.message);
  } finally {
    clipBusy = false;
  }
}

/* ------------------------------------------------------------------ shelf */
async function shelfAdd(paths) {
  for (const p of paths.slice(0, 20)) {
    try {
      const st = await fsp.stat(p);
      if (!st.isFile()) continue;
      if (data.shelf.some((f) => f.path === p)) continue;
      const ext = path.extname(p).slice(1).toLowerCase();
      data.shelf.unshift({
        id: crypto.randomUUID(),
        path: p,
        name: path.basename(p),
        ext,
        size: st.size,
        at: Date.now()
      });
    } catch { /* missing file */ }
  }
  data.shelf = data.shelf.slice(0, 24);
  save();
  send('shelf', data.shelf);
  return data.shelf;
}

/* ------------------------------------------------------------------ share */
function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return '127.0.0.1';
}

async function startShare() {
  if (share) return share;
  const http = require('node:http');
  const qrcode = require('qrcode');
  const port = 43110;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/f/')) {
      const item = data.shelf.find((f) => f.id === url.pathname.slice(3));
      if (!item || !fs.existsSync(item.path)) {
        res.writeHead(404).end('File is no longer on the shelf');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${encodeURIComponent(item.name)}"`
      });
      fs.createReadStream(item.path).pipe(res);
      return;
    }
    const rows = data.shelf
      .map((f) => `<li><a href="/f/${f.id}">${f.name}</a><span>${(f.size / 1024).toFixed(0)} KB</span></li>`)
      .join('') || '<li class="empty">The shelf is empty.</li>';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>NotchPixel shelf</title>
      <style>
        body{font:16px/1.5 -apple-system,"Segoe UI",sans-serif;margin:0;padding:28px;background:#f6f7f9;color:#0b0d10}
        h1{font-size:20px;margin:0 0 4px} p{color:#5f6a78;margin:0 0 20px;font-size:14px}
        ul{list-style:none;padding:0;margin:0;display:grid;gap:8px}
        li{display:flex;justify-content:space-between;gap:12px;background:#fff;border:1px solid rgba(10,13,18,.09);border-radius:12px;padding:14px}
        a{color:#0b0d10;text-decoration:none;font-weight:600} span{color:#7d8794;font-size:13px}
        .empty{color:#7d8794;justify-content:center}
      </style>
      <h1>NotchPixel shelf</h1><p>Tap a file to download it over this Wi-Fi.</p><ul>${rows}</ul>`);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', resolve);
  });

  const url = `http://${lanAddress()}:${port}`;
  const qr = await qrcode.toDataURL(url, { margin: 1, width: 240, color: { dark: '#0b0d10', light: '#ffffff' } });
  share = { server, url, qr };
  return share;
}

function stopShare() {
  if (share) {
    try { share.server.close(); } catch { /* already closed */ }
    share = null;
  }
}

/* ------------------------------------------------------------------ stats */
let stats = {};
let powerPollBusy = false;
function pollPower() {
  if (powerPollBusy) return;
  powerPollBusy = true;
  const script = `$src='using System; using System.Runtime.InteropServices; [StructLayout(LayoutKind.Sequential)] public struct NP_POWER_STATUS { public byte ACLineStatus; public byte BatteryFlag; public byte BatteryLifePercent; public byte SystemStatusFlag; public uint BatteryLifeTime; public uint BatteryFullLifeTime; } public class NP_POWER { [DllImport("kernel32.dll")] public static extern bool GetSystemPowerStatus(out NP_POWER_STATUS s); }'; Add-Type -TypeDefinition $src; $s=New-Object NP_POWER_STATUS; [void][NP_POWER]::GetSystemPowerStatus([ref]$s); $t=$null; try { $z=Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction Stop | Where-Object { $_.CurrentTemperature -gt 0 } | Select-Object -First 1; if ($z) { $t=[math]::Round(($z.CurrentTemperature / 10) - 273.15,1) } } catch {}; [pscustomobject]@{ batterySeconds=$(if($s.BatteryLifeTime -ne [uint32]::MaxValue){$s.BatteryLifeTime}else{$null}); batterySaver=($s.SystemStatusFlag -eq 1); temperatureC=$t } | ConvertTo-Json -Compress`;
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 }, (err, stdout) => {
    powerPollBusy = false;
    if (err) return;
    try {
      const power = JSON.parse(stdout.trim());
      stats = { ...stats, ...power };
      send('stats', stats);
    } catch { /* keep the last available power readings */ }
  });
}
async function pollStats() {
  try {
    const cpus = os.cpus();
    const idle = cpus.reduce((a, c) => a + c.times.idle, 0);
    const total = cpus.reduce((a, c) => a + Object.values(c.times).reduce((x, y) => x + y, 0), 0);
    const load = Math.max(0, Math.min(100, 100 - (idle / total) * 100));
    const root = path.parse(app.getPath('documents')).root;
    let disk = null;
    try {
      const st = await fsp.statfs(root);
      disk = Math.round(((st.blocks - st.bfree) / st.blocks) * 100);
    } catch { /* statfs may be unavailable */ }
    stats = {
      cpu: Math.round(load),
      ram: Math.round(((os.totalmem() - os.freemem()) / os.totalmem()) * 100),
      ramUsed: ((os.totalmem() - os.freemem()) / 1024 ** 3).toFixed(1),
      ramTotal: (os.totalmem() / 1024 ** 3).toFixed(0),
      disk,
      uptime: Math.round(os.uptime() / 60)
    };
    send('stats', stats);
  } catch { /* ignore */ }
}

/* ----------------------------------------------------------------- agents */
const AGENTS = [
  { key: 'claude', label: 'Claude Code', procs: ['claude'] },
  { key: 'codex', label: 'Codex', procs: ['codex'] },
  { key: 'antigravity', label: 'Antigravity', procs: ['antigravity'] },
  { key: 'hermes', label: 'Hermes', procs: ['hermes'] }
];

let agents = AGENTS.map((a) => ({ ...a, running: false }));

function pollAgents() {
  try {
    const tasklist = path.join(process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows', 'System32', 'tasklist.exe');
    execFile(tasklist, ['/fo', 'csv', '/nh'], { windowsHide: true, timeout: 8000 }, (err, stdout) => {
      if (err || !stdout) return;
      const names = String(stdout)
        .split(/\r?\n/)
        .map((line) => (line.match(/^"([^"]+)"/) || [])[1])
        .filter(Boolean)
        .map((n) => n.toLowerCase().replace(/\.exe$/, ''));
      agents = AGENTS.map((a) => ({ ...a, running: a.procs.some((p) => names.includes(p)) }));
      send('agents', agents);
    });
  } catch {
    /* Agent detection is optional; restricted Windows environments may block tasklist. */
  }
}

/* --------------------------------------------------------------- reminders */
function checkReminders() {
  const now = Date.now();
  let changed = false;
  for (const r of data.reminders) {
    if (!r.done && r.at && r.at <= now) {
      r.done = true;
      changed = true;
      notify('NotchPixel reminder', r.text);
      pushEvent('Reminder', r.text);
    }
  }
  if (changed) {
    save();
    send('reminders', data.reminders.filter((r) => !r.done));
  }
}

/* ------------------------------------------------------------------ window */
function createWindow() {
  const { bounds } = screen.getPrimaryDisplay();
  win = new BrowserWindow({
    width: WIN_W,
    height: WIN_H,
    x: Math.round(bounds.x + (bounds.width - WIN_W) / 2),
    y: bounds.y,
    frame: false,
    transparent: !process.argv.includes('--shot'),
    backgroundColor: process.argv.includes('--shot') ? '#1d232c' : '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    roundedCorners: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.showInactive());

  win.webContents.on('console-message', (...args) => {
    const detail = args[1];
    const msg = detail && typeof detail === 'object' ? detail.message : args[2];
    if (msg) console.log('[renderer]', msg);
  });
  win.webContents.on('did-fail-load', (e, code, desc) => console.error('[load]', code, desc));
  win.webContents.on('did-finish-load', () => {
    while (pending.length) {
      const [channel, payload] = pending.shift();
      win.webContents.send(channel, payload);
    }
  });

  if (process.argv.includes('--shot')) {
    const dbg = path.join(os.tmpdir(), 'notch-debug.log');
    const log = (line) => fs.appendFileSync(dbg, `${line}\n`);
    fs.writeFileSync(dbg, 'start\n');
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    win.webContents.on('preload-error', (e, p, err) => log(`preload-error ${p}: ${err.message}`));
    win.webContents.on('render-process-gone', (e, d) => log(`renderer gone: ${d.reason}`));
    win.webContents.on('did-finish-load', async () => {
      try {
        await wait(900);
        const closed = await win.webContents.executeJavaScript(
          `(() => { const c = document.getElementById('card'); const r = c.getBoundingClientRect();
            return JSON.stringify({ w: Math.round(r.width), h: Math.round(r.height), opacity: getComputedStyle(c).opacity,
              pillW: c.style.getPropertyValue('--pill-w'), openH: c.style.getPropertyValue('--open-h'),
              pillBox: [Math.round(document.getElementById('pill').getBoundingClientRect().width),
                Math.round(document.getElementById('pill').getBoundingClientRect().height)],
              sites: document.querySelectorAll('.site').length,
              sitesEmpty: (document.querySelector('#sites .empty') || {}).textContent || null,
              agents: document.querySelectorAll('#agents .item').length,
              agentsEmpty: (document.querySelector('#agents .empty') || {}).textContent || null }); })()`
        );
        log(`closed ${closed}`);
        send('open-island');
        send('open-view', 'shelf');
        log('sent open');
        await wait(700);
        const info = await win.webContents.executeJavaScript(
          `(() => { const c = document.getElementById('card'); const cs = getComputedStyle(c); const r = c.getBoundingClientRect();
            return JSON.stringify({ open: document.getElementById('island').classList.contains('open'), view: (document.querySelector('.view.on')||{}).dataset,
              opacity: cs.opacity, bg: cs.backgroundColor, radii: cs.borderRadius,
              rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
              innerH: Math.round(document.querySelector('.card-inner').getBoundingClientRect().height),
              tips: document.querySelectorAll('[data-tip]').length,
              sessionsHidden: document.getElementById('sessions').hidden,
              sessionChips: Array.from(document.querySelectorAll('.sess')).map((s) => s.textContent),
              clips: document.querySelectorAll('.clip').length, files: document.querySelectorAll('.file').length,
              qr: !document.getElementById('sharePanel').hidden, err: window.__err || null }); })()`
        );
        log(info);
        log(`bounds ${JSON.stringify(islandRect)} pointerOver=${pointerOver}`);

        const clipInfo = await win.webContents.executeJavaScript(`(async () => {
          document.querySelector('.tab[data-view="clips"]').click();
          await new Promise((r) => setTimeout(r, 320));
          const box = document.querySelector('.clips');
          const first = document.querySelector('.clip-text');
          return JSON.stringify({
            items: document.querySelectorAll('.clip').length,
            client: box.clientHeight, scroll: box.scrollHeight,
            overflowY: getComputedStyle(box).overflowY,
            clamp: first ? getComputedStyle(first).webkitLineClamp : null,
            sample: first ? first.textContent.slice(0, 48) : null,
            cardH: Math.round(document.getElementById('card').getBoundingClientRect().height)
          });
        })()`);
        log(`clips ${clipInfo}`);

        if (process.env.NP_CAL_TEST) {
          const st = await cal.connectIcal(process.env.NP_CAL_TEST);
          log(`calendar ${JSON.stringify({
            connected: st.connected,
            error: st.error,
            n: st.events.length,
            list: st.events.slice(0, 12).map((e) => `${new Date(e.start).toISOString()} | ${e.title}${e.allDay ? ' (all day)' : ''}`)
          })}`);
          const ui = await win.webContents.executeJavaScript(`(async () => {
            document.querySelector('.tab[data-view="calendar"]').click();
            await new Promise((r) => setTimeout(r, 420));
            const list = document.querySelector('.cal-list');
            const who = document.querySelector('.cal-who');
            const when = document.querySelector('.cal-when');
            return JSON.stringify({
              days: document.querySelectorAll('.cal-day').length,
              rows: document.querySelectorAll('.cal-ev').length,
              who: who ? who.textContent : null,
              when: when ? when.textContent : null,
              scroll: list ? [list.clientHeight, list.scrollHeight] : null,
              setupShown: !!document.getElementById('calGForm')
            });
          })()`);
          log(`calendar-ui ${ui}`);
          cal.disconnect();
        }

        const smoke = await win.webContents.executeJavaScript(`(async () => {
          const file = 'C:/Windows/System32/drivers/etc/hosts';
          const before = (await window.np.bootstrap()).shelf.length;
          const shelf = await window.np.addToShelf([file]);
          const rems = await window.np.addReminder('smoke test', Date.now() + 3600000);
          const mic = await window.np.micGet();
          const settings = await window.np.setSettings({ shape: 'notch' });
          for (const f of shelf) if (f.name === 'hosts') await window.np.removeFromShelf(f.id);
          const added = rems.find((r) => r.text === 'smoke test');
          if (added) await window.np.doneReminder(added.id);
          const after = (await window.np.bootstrap()).shelf.length;
          return JSON.stringify({ before, after, shelfCount: shelf.length, remCount: rems.length, micMuted: mic && mic.muted, shape: settings.shape, err: window.__err || null });
        })()`);
        log(smoke);
      } catch (err) {
        log(`shot failed: ${err.message}`);
      }
      quitting = true;
      app.quit();
    });
  }

  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });

  if (isDev) win.webContents.openDevTools({ mode: 'detach' });
}

/* -------------------------------------------------------------------- tray */
function createTray() {
  const iconPath = path.join(ROOT, 'assets', 'icon.png');
  let icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) icon = nativeImage.createEmpty();
  else icon = icon.resize({ width: 16, height: 16 });

  tray = new Tray(icon);
  tray.setToolTip('NotchPixel');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Show the island', click: () => showIsland() },
      { label: 'Send files to phone', click: () => { showIsland(); send('open-view', 'shelf'); } },
      { type: 'separator' },
      { label: 'Open data folder', click: () => shell.openPath(app.getPath('userData')) },
      { label: 'Quit NotchPixel', click: () => { quitting = true; app.quit(); } }
    ])
  );
  tray.on('click', () => showIsland());
}

function showIsland() {
  if (!win) return;
  win.showInactive();
  send('open-island');
}

/* --------------------------------------------------------------------- ipc */
ipcMain.handle('bootstrap', () => ({
  settings: data.settings,
  clips: data.clips,
  shelf: data.shelf,
  reminders: data.reminders.filter((r) => !r.done),
  events: data.events,
  media,
  mic: micState,
  stats,
  agents,
  calendar: cal.state(),
  share: share ? { url: share.url, qr: share.qr } : null,
  versions: { app: app.getVersion(), electron: process.versions.electron, node: process.versions.node }
}));

ipcMain.handle('settings:set', (e, patch) => {
  data.settings = { ...data.settings, ...patch };
  save();
  if ('launchAtStartup' in patch && app.isPackaged) {
    app.setLoginItemSettings({ openAtLogin: !!patch.launchAtStartup });
  }
  if ('pollMedia' in patch) pollMedia();
  return data.settings;
});

ipcMain.handle('clips:copy', async (e, id) => {
  const clip = data.clips.find((c) => c.id === id);
  if (!clip) return false;
  try {
    if (clip.kind === 'image' && clip.file) {
      const buf = fs.readFileSync(clip.file);
      const { ClipboardItem } = require('electron');
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([buf], { type: 'image/png' }) })]);
    } else {
      await clipboard.writeText(clip.text);
    }
    lastText = String((await clipboard.readText()) ?? '').trim();
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle('clips:pin', (e, id) => {
  const clip = data.clips.find((c) => c.id === id);
  if (clip) clip.pinned = !clip.pinned;
  save();
  send('clips', data.clips);
  return data.clips;
});

ipcMain.handle('clips:remove', (e, id) => {
  data.clips = data.clips.filter((c) => c.id !== id);
  save();
  send('clips', data.clips);
  return data.clips;
});

ipcMain.handle('clips:clear', () => {
  data.clips = data.clips.filter((c) => c.pinned);
  save();
  send('clips', data.clips);
  return data.clips;
});

ipcMain.handle('shelf:add', async (e, paths) => shelfAdd(Array.isArray(paths) ? paths : []));

ipcMain.handle('shelf:remove', (e, id) => {
  data.shelf = data.shelf.filter((f) => f.id !== id);
  save();
  send('shelf', data.shelf);
  return data.shelf;
});

ipcMain.handle('shelf:open', async (e, id) => {
  const item = data.shelf.find((f) => f.id === id);
  if (item) await shell.openPath(item.path);
});

ipcMain.handle('shelf:reveal', (e, id) => {
  const item = data.shelf.find((f) => f.id === id);
  if (item) shell.showItemInFolder(item.path);
});

ipcMain.handle('share:start', async () => {
  try {
    const s = await startShare();
    return { url: s.url, qr: s.qr };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('share:stop', () => {
  stopShare();
  return true;
});

ipcMain.handle('reminders:add', (e, { text, at }) => {
  data.reminders.unshift({ id: crypto.randomUUID(), text, at, done: false });
  save();
  const list = data.reminders.filter((r) => !r.done);
  send('reminders', list);
  return list;
});

ipcMain.handle('reminders:done', (e, id) => {
  data.reminders = data.reminders.map((r) => (r.id === id ? { ...r, done: true } : r));
  save();
  const list = data.reminders.filter((r) => !r.done);
  send('reminders', list);
  return list;
});

ipcMain.handle('reminders:snooze', (e, id) => {
  data.reminders = data.reminders.map((r) =>
    r.id === id ? { ...r, at: Date.now() + 10 * 60 * 1000, done: false } : r
  );
  save();
  const list = data.reminders.filter((r) => !r.done);
  send('reminders', list);
  return list;
});

ipcMain.handle('media:cmd', (e, action) => {
  const cmd = String(action || 'get');
  const base = cmd.split(':')[0];
  if (base === 'toggle') {
    /* flip the button now, confirm with the player a moment later */
    media = {
      ...media,
      playing: true,
      status: media.status === 'Playing' ? 'Paused' : 'Playing',
      at: Date.now()
    };
    send('media', media);
  }
  runMedia(cmd).then((raw) => { if (!applyMedia(raw)) pollMedia(); });
  return true;
});

/* raise the window of the player behind a session chip */
ipcMain.handle('media:focus', async (e, index) => {
  const raw = await runMedia(`focus:${Number(index) || 0}`);
  try {
    return JSON.parse(raw).focus === true;
  } catch {
    return false;
  }
});

/* calendar: reads through Google's API with a saved refresh token, or through
   a shared iCal feed; the state is pushed to the renderer as it changes */
ipcMain.handle('calendar:state', () => cal.state());
ipcMain.handle('calendar:ical', (e, url) => cal.connectIcal(url));
ipcMain.handle('calendar:google', (e, clientId) => cal.connectGoogle(clientId));
ipcMain.handle('calendar:sync', () => cal.sync());
ipcMain.handle('calendar:off', () => cal.disconnect());
ipcMain.handle('calendar:holidays', (e, prefs) => cal.setHolidayPrefs(prefs));

ipcMain.handle('mic:get', () => refreshMic('get'));
ipcMain.handle('mic:toggle', () => refreshMic('toggle'));

ipcMain.handle('events:clear', () => {
  data.events = [];
  save();
  send('events', []);
  return [];
});

ipcMain.handle('app:open', (e, target) => {
  if (/^https?:\/\//i.test(target) || target === 'ms-settings:batterysaver') shell.openExternal(target);
});

ipcMain.handle('app:dataFolder', () => shell.openPath(app.getPath('userData')));

/* ---------------------------------------------------- island hit testing */
let islandRect = null;
let pointerOver = false;

ipcMain.on('island:bounds', (e, rect) => {
  if (!rect || typeof rect.left !== 'number') return;
  islandRect = rect;
});

function trackPointer() {
  if (!win || win.isDestroyed() || !islandRect) return;
  const b = win.getBounds();
  const p = screen.getCursorScreenPoint();
  const x = p.x - b.x;
  const y = p.y - b.y;
  /* exactly the island's own box: no heat zone around it, or the panel opens
     while the cursor is still beside the pill */
  const over =
    x >= islandRect.left &&
    x <= islandRect.right &&
    y >= islandRect.top &&
    y <= islandRect.bottom;

  if (over === pointerOver) return;
  pointerOver = over;
  win.setIgnoreMouseEvents(!over, { forward: true });
  send('pointer', over);
}

ipcMain.on('drag:start', (e, filePath) => {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || !fs.existsSync(filePath)) return;
  const iconPath = path.join(ROOT, 'assets', 'icon.png');
  let icon = nativeImage.createFromPath(iconPath);
  icon = icon.isEmpty() ? nativeImage.createEmpty() : icon.resize({ width: 64, height: 64 });
  try {
    e.sender.startDrag({ file: filePath, icon });
  } catch (err) {
    console.error('[drag]', err.message);
  }
});

ipcMain.on('quit', () => { quitting = true; app.quit(); });

/* -------------------------------------------------------------------- boot */
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showIsland);

  app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
      callback(permission === 'notifications');
    });

    createWindow();
    createTray();
    /* after the window exists: safeStorage needs the app ready to unseal tokens */
    cal.start((s) => send('calendar', s));

    pollStats();
    pollMedia();
    pollClipboard();
    pollAgents();
    refreshMic('get');

    setInterval(pollClipboard, 900);
    setInterval(pollStats, 3000);
    pollPower();
    setInterval(pollPower, 30000);
    /* WinRT is cheap in the long-lived worker, so follow the player closely */
    setInterval(pollMedia, 700);
    setInterval(pollAgents, 12000);
    setInterval(checkReminders, 15000);
    setInterval(trackPointer, 90);
    win.webContents.once('did-finish-load', () => {
      win.setIgnoreMouseEvents(true, { forward: true });
    });

    globalShortcut.register('Control+Alt+M', async () => {
      await refreshMic('toggle');
      showIsland();
      send('open-view', 'mic');
      notify('NotchPixel', micState.muted ? 'Microphone muted' : 'Microphone live');
    });

    globalShortcut.register('Control+Alt+N', showIsland);

    if (app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: !!data.settings.launchAtStartup });
    }
  });

  app.on('will-quit', () => {
    quitting = true;
    globalShortcut.unregisterAll();
    stopShare();
    if (mediaWorker) { try { mediaWorker.kill(); } catch { /* already gone */ } mediaWorker = null; }
  });

  app.on('window-all-closed', (e) => {
    if (!quitting) e.preventDefault?.();
  });
}
