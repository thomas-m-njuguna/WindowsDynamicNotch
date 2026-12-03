/* NotchPixel — the island app */

(function () {
  const root = document.documentElement;
  const island = document.getElementById('island');
  const pill = document.getElementById('pill');
  const card = document.getElementById('card');
  const hint = document.getElementById('hint');

  /* ---------------- open / close ---------------- */
  let hideTimer = null;

  const openIsland = () => {
    clearTimeout(hideTimer);
    island.classList.add('open');
    pill.setAttribute('aria-expanded', 'true');
    hint.classList.add('hide');
  };

  const closeIsland = () => {
    island.classList.remove('open');
    pill.setAttribute('aria-expanded', 'false');
  };

  const queueClose = () => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(closeIsland, 280);
  };

  pill.addEventListener('click', (e) => { e.stopPropagation(); openIsland(); });
  island.addEventListener('mouseenter', openIsland);
  island.addEventListener('mouseleave', queueClose);
  island.addEventListener('focusin', openIsland);
  document.addEventListener('click', (e) => { if (!island.contains(e.target)) queueClose(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeIsland(); });

  /* ---------------- tabs ---------------- */
  const tabs = [...document.querySelectorAll('.tab')];
  const views = [...document.querySelectorAll('.view')];

  const showView = (name) => {
    tabs.forEach((t) => {
      const on = t.dataset.view === name;
      t.classList.toggle('on', on);
      t.setAttribute('aria-selected', String(on));
    });
    views.forEach((v) => v.classList.toggle('on', v.dataset.view === name));
  };

  tabs.forEach((tab) => tab.addEventListener('click', (e) => { e.stopPropagation(); showView(tab.dataset.view); }));
  showView('music');

  /* ---------------- toast ---------------- */
  const toastEl = document.getElementById('toast');
  let toastTimer = null;
  const toast = (msg) => {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 1900);
  };

  /* ---------------- music ---------------- */
  const tracks = [
    { title: 'Midnight City', artist: 'M83 · Hurry Up, We\'re Dreaming', dur: 202, lyric: 'Waiting for a ride in the dark…', art: 'linear-gradient(140deg,#ff9d5c,#ff4d6d 45%,#4b2bff)' },
    { title: 'Sunset Lover', artist: 'Petit Biscuit · Presence', dur: 238, lyric: 'Take me where the lights go down…', art: 'linear-gradient(150deg,#2a3d6b,#ff8a4c 58%,#2b1a34)' },
    { title: 'Night Drive', artist: 'Kavinsky · OutRun', dur: 249, lyric: 'The city is a tape that never ends…', art: 'linear-gradient(140deg,#ff2d6f,#221436 55%,#0b0d10)' }
  ];

  const artEl = document.getElementById('art');
  const titleEl = document.getElementById('trackTitle');
  const artistEl = document.getElementById('trackArtist');
  const lyricEl = document.getElementById('lyric');
  const playBtn = document.getElementById('playBtn');
  const fillEl = document.getElementById('fill');
  const curEl = document.getElementById('tCur');
  const durEl = document.getElementById('tDur');
  const scrub = document.getElementById('scrub');

  let idx = 0;
  let pos = 0;
  let playing = false;

  const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

  const paint = () => {
    const t = tracks[idx];
    artEl.style.background = t.art;
    titleEl.textContent = t.title;
    artistEl.textContent = t.artist;
    lyricEl.textContent = t.lyric;
    durEl.textContent = fmt(t.dur);
    curEl.textContent = fmt(pos);
    fillEl.style.width = `${(pos / t.dur) * 100}%`;
    playBtn.textContent = playing ? '❚❚' : '▶';
    playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  };

  const step = (dir) => {
    idx = (idx + dir + tracks.length) % tracks.length;
    pos = 0;
    paint();
  };

  setInterval(() => {
    if (!playing) return;
    pos += 1;
    if (pos >= tracks[idx].dur) { pos = 0; step(1); return; }
    paint();
  }, 1000);

  playBtn.addEventListener('click', () => { playing = !playing; paint(); });
  document.querySelector('[data-act="prev"]').addEventListener('click', () => { step(-1); });
  document.querySelector('[data-act="next"]').addEventListener('click', () => { step(1); if (!playing) { playing = true; paint(); } });

  scrub.addEventListener('click', (e) => {
    const r = scrub.querySelector('.bar').getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    pos = Math.round(ratio * tracks[idx].dur);
    paint();
  });

  paint();

  /* ---------------- web drawer ---------------- */
  const sites = document.getElementById('sites');
  const addSite = document.getElementById('addSite');
  const pinned = ['Figma', 'Linear', 'GitHub', 'Notion'];

  sites.addEventListener('click', (e) => {
    const site = e.target.closest('.site');
    if (!site || site === addSite) return;
    toast(`${site.dataset.site} — opening in the drawer`);
  });

  addSite.addEventListener('click', () => {
    if (!pinned.length) { toast('No more suggestions'); return; }
    const name = pinned.shift();
    const el = document.createElement('button');
    el.className = 'site';
    el.dataset.site = name;
    el.innerHTML = `<span class="sico web">${name[0]}</span><span><b>${name}</b><em>${name.toLowerCase()}.com</em></span>`;
    sites.insertBefore(el, addSite);
    toast(`${name} pinned to the drawer`);
  });

  /* ---------------- notifications ---------------- */
  const notifs = [
    { app: 'Spotify', msg: 'Now playing: Midnight City' },
    { app: 'Downloads', msg: 'invoice-october.pdf is ready' },
    { app: 'Teams', msg: 'Kwame mentioned you in #design' }
  ];
  const notifList = document.getElementById('notifs');
  const notifNote = document.getElementById('notifNote');
  const notifDot = document.getElementById('notifDot');

  const renderNotifs = () => {
    notifList.innerHTML = '';
    if (!notifs.length) {
      notifList.innerHTML = '<p class="empty">Nothing right now. The island will catch the next one.</p>';
      notifNote.textContent = 'Notifications never leave your PC.';
    } else {
      notifs.forEach((n, i) => {
        const row = document.createElement('div');
        row.className = 'item';
        row.innerHTML = `<span class="dot"></span><div><b>${n.app}</b><p>${n.msg}</p></div>
          <button class="close" aria-label="Dismiss"><svg class="ico"><use href="#i-x"/></svg></button>`;
        row.querySelector('.close').addEventListener('click', (e) => {
          e.stopPropagation();
          notifs.splice(i, 1);
          renderNotifs();
          toast('Dismissed');
        });
        notifList.appendChild(row);
      });
    }
    notifDot.classList.toggle('show', notifs.length > 0);
  };
  renderNotifs();

  /* ---------------- shelf ---------------- */
  const qr = document.getElementById('qr');
  document.getElementById('sendBtn').addEventListener('click', () => {
    qr.hidden = !qr.hidden;
    if (!qr.hidden) toast('Scan with your phone camera');
  });
  document.querySelectorAll('.file').forEach((f) => {
    f.addEventListener('click', () => toast(`Dragged out: ${f.querySelector('em').textContent}`));
  });

  /* ---------------- clipboard ---------------- */
  const clips = [
    { kind: 'file', label: 'Files', time: 'now', title: '3 files', sub: 'notchpixel-dem…', art: 'folder' },
    { kind: 'file', label: 'File', time: 'now', title: 'Invoice October.pdf', sub: 'NotchPixel demo', art: 'pdf' },
    { kind: 'image', label: 'Image', time: 'now', title: '240 × 240', sub: 'Copied 2 min ago', art: 'photo' },
    { kind: 'text', label: 'Text', time: '4m', title: 'Standup notes · 10:30', sub: 'Ship the island build friday' },
    { kind: 'link', label: 'Link', time: '12m', title: 'notchpixel.com/guides', sub: 'Pinned for later' },
    { kind: 'snippet', label: 'Snippet', time: '1h', title: 'const island = open()', sub: 'Pinned · used daily' }
  ];
  const clipWrap = document.getElementById('clips');
  let clipKind = 'all';

  const renderClips = () => {
    const list = clips.filter((c) => clipKind === 'all' || c.kind === clipKind);
    clipWrap.innerHTML = '';
    if (!list.length) {
      clipWrap.innerHTML = '<p class="empty">Nothing here yet.</p>';
      return;
    }
    list.forEach((c) => {
      const el = document.createElement('button');
      el.className = 'clip';
      el.innerHTML = `
        <span class="clip-top"><svg class="ico"><use href="#i-clipboard"/></svg>${c.label}<span>${c.time}</span></span>
        ${c.art ? `<span class="clip-art ${c.art}">${c.art === 'pdf' ? 'PDF' : ''}</span>` : `<span class="clip-art"></span>`}
        <b>${c.title}</b><em>${c.sub}</em>`;
      el.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(c.title); } catch (err) { /* clipboard may be blocked */ }
        toast(`Copied: ${c.title}`);
      });
      clipWrap.appendChild(el);
    });
  };

  document.getElementById('clipChips').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    clipKind = chip.dataset.kind;
    [...document.querySelectorAll('#clipChips .chip')].forEach((c) => c.classList.toggle('on', c === chip));
    renderClips();
  });
  renderClips();

  /* ---------------- widgets ---------------- */
  const clockMain = document.getElementById('clockMain');
  const clockAm = document.getElementById('clockAm');
  const clockDay = document.getElementById('clockDay');
  const tokyoEl = document.getElementById('tokyo');

  const tickClock = () => {
    const now = new Date();
    let h = now.getHours();
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    clockMain.textContent = `${h}:${String(now.getMinutes()).padStart(2, '0')}`;
    clockAm.textContent = ampm;
    clockDay.textContent = now.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
    tokyoEl.textContent = now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' });
  };
  tickClock();
  setInterval(tickClock, 1000);

  const todoCount = document.getElementById('todoCount');
  document.querySelectorAll('.todo input').forEach((box) => {
    box.addEventListener('change', () => {
      const left = [...document.querySelectorAll('.todo input')].filter((b) => !b.checked).length;
      todoCount.textContent = left;
      toast(box.checked ? 'Done' : 'Back on the list');
    });
  });

  /* ---------------- reminders ---------------- */
  const rems = [
    { text: 'Team standup', when: 'in 12 minutes' },
    { text: 'Call mum', when: 'today, 7:00 PM' }
  ];
  const remList = document.getElementById('rems');
  const remForm = document.getElementById('remForm');
  const remInput = document.getElementById('remInput');

  const renderRems = () => {
    remList.innerHTML = '';
    if (!rems.length) {
      remList.innerHTML = '<p class="empty">No reminders. Add one above.</p>';
      return;
    }
    rems.forEach((r, i) => {
      const el = document.createElement('div');
      el.className = 'item';
      el.innerHTML = `<span class="dot"></span><div><b>${r.text}</b><p>${r.when}</p>
        <span class="rem-actions"><button class="chip" data-a="snooze">Snooze</button><button class="chip on" data-a="done">Done</button></span></div>`;
      el.querySelector('[data-a="snooze"]').addEventListener('click', (e) => {
        e.stopPropagation();
        rems[i].when = 'snoozed 10 minutes';
        renderRems();
        toast('Snoozed for 10 minutes');
      });
      el.querySelector('[data-a="done"]').addEventListener('click', (e) => {
        e.stopPropagation();
        const [done] = rems.splice(i, 1);
        renderRems();
        toast(`Done: ${done.text}`);
      });
      remList.appendChild(el);
    });
  };

  remForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = remInput.value.trim();
    if (!text) return;
    rems.unshift({ text, when: 'just now · in 1 hour' });
    remInput.value = '';
    renderRems();
    toast('Reminder set');
  });
  renderRems();

  /* ---------------- mic ---------------- */
  const micCard = document.querySelector('.mic-card');
  const micState = document.getElementById('micState');
  const micTimer = document.getElementById('micTimer');
  const micBtn = document.getElementById('micBtn');
  let muted = false;
  let micSeconds = 0;
  let micTick = null;

  const paintMic = () => {
    micCard.classList.toggle('muted', muted);
    micState.innerHTML = `<svg class="ico"><use href="#i-${muted ? 'mic-off' : 'mic'}"/></svg>${muted ? 'Muted in every app' : 'Mic is live'}`;
    micBtn.textContent = muted ? 'Unmute' : 'Mute every app';
    micTimer.textContent = `${String(Math.floor(micSeconds / 60)).padStart(2, '0')}:${String(micSeconds % 60).padStart(2, '0')}`;
  };

  const toggleMic = () => {
    muted = !muted;
    clearInterval(micTick);
    if (muted) {
      micSeconds = 0;
      micTick = setInterval(() => { micSeconds += 1; paintMic(); }, 1000);
      toast('Mic muted in every app');
    } else {
      toast('Mic is live again');
    }
    paintMic();
  };

  micBtn.addEventListener('click', toggleMic);
  paintMic();

  document.addEventListener('keydown', (e) => {
    if (e.altKey && e.ctrlKey && (e.key === 'm' || e.key === 'M')) {
      e.preventDefault();
      openIsland();
      showView('mic');
      toggleMic();
    }
  });

  /* ---------------- settings ---------------- */
  const shapeChips = [...document.querySelectorAll('#shapeChips .chip')];
  const surfaceChips = [...document.querySelectorAll('#surfaceChips .chip')];
  const progressChips = [...document.querySelectorAll('#progressChips .chip')];

  const syncChips = () => {
    shapeChips.forEach((c) => c.classList.toggle('on', c.dataset.shape === root.dataset.shape));
    surfaceChips.forEach((c) => c.classList.toggle('on', c.dataset.surface === root.dataset.surface));
    progressChips.forEach((c) => c.classList.toggle('on', c.dataset.progress === root.dataset.progress));
  };

  const save = () => {
    try {
      localStorage.setItem('notchpixel', JSON.stringify({
        shape: root.dataset.shape,
        surface: root.dataset.surface,
        progress: root.dataset.progress
      }));
    } catch (err) { /* storage can be disabled */ }
  };

  shapeChips.forEach((c) => c.addEventListener('click', () => {
    root.dataset.shape = c.dataset.shape;
    syncChips(); save();
    toast(c.dataset.shape === 'notch' ? 'Notch — hanging from the top edge' : 'Island — floating under the top edge');
  }));

  surfaceChips.forEach((c) => c.addEventListener('click', () => {
    root.dataset.surface = c.dataset.surface;
    syncChips(); save();
    toast(`Surface: ${c.textContent.trim()}`);
  }));

  progressChips.forEach((c) => c.addEventListener('click', () => {
    root.dataset.progress = c.dataset.progress;
    syncChips(); save();
    toast(`Progress: ${c.dataset.progress}`);
  }));

  try {
    const saved = JSON.parse(localStorage.getItem('notchpixel') || '{}');
    if (saved.shape) root.dataset.shape = saved.shape;
    if (saved.surface) root.dataset.surface = saved.surface;
    if (saved.progress) root.dataset.progress = saved.progress;
  } catch (err) { /* ignore */ }
  syncChips();

  /* keep the card inside the window on short screens */
  const fit = () => {
    const h = card.getBoundingClientRect().height;
    card.style.maxWidth = h > window.innerHeight - 40 ? 'min(620px, 80vw)' : '';
  };
  window.addEventListener('resize', fit);
})();
