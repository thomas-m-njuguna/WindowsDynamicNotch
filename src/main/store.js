'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

const filePath = () => path.join(app.getPath('userData'), 'notchpixel.json');

const DEFAULTS = {
  settings: {
    shape: 'notch',
    surface: 'emerald',
    progress: 'wave',
    launchAtStartup: true,
    pollMedia: true
  },
  clips: [],
  shelf: [],
  reminders: [],
  events: []
};

let data = null;

function load() {
  if (data) return data;
  try {
    data = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(filePath(), 'utf8')) };
    data.settings = { ...DEFAULTS.settings, ...data.settings };
  } catch {
    data = JSON.parse(JSON.stringify(DEFAULTS));
  }
  return data;
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      const file = filePath();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(load(), null, 2));
    } catch (err) {
      console.error('[store] save failed', err.message);
    }
  }, 150);
}

module.exports = { load, save, filePath };
