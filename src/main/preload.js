'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const on = (channel) => (handler) => {
  const wrapped = (event, payload) => handler(payload);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
};

contextBridge.exposeInMainWorld('np', {
  bootstrap: () => ipcRenderer.invoke('bootstrap'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),

  copyClip: (id) => ipcRenderer.invoke('clips:copy', id),
  pinClip: (id) => ipcRenderer.invoke('clips:pin', id),
  removeClip: (id) => ipcRenderer.invoke('clips:remove', id),
  clearClips: () => ipcRenderer.invoke('clips:clear'),

  addToShelf: (paths) => ipcRenderer.invoke('shelf:add', paths),
  removeFromShelf: (id) => ipcRenderer.invoke('shelf:remove', id),
  openShelfItem: (id) => ipcRenderer.invoke('shelf:open', id),
  revealShelfItem: (id) => ipcRenderer.invoke('shelf:reveal', id),
  startDrag: (filePath) => ipcRenderer.send('drag:start', filePath),
  filePath: (file) => {
    try { return webUtils.getPathForFile(file); } catch { return ''; }
  },

  startShare: () => ipcRenderer.invoke('share:start'),
  stopShare: () => ipcRenderer.invoke('share:stop'),

  addReminder: (text, at) => ipcRenderer.invoke('reminders:add', { text, at }),
  doneReminder: (id) => ipcRenderer.invoke('reminders:done', id),
  snoozeReminder: (id) => ipcRenderer.invoke('reminders:snooze', id),

  calendarState: () => ipcRenderer.invoke('calendar:state'),
  calendarIcal: (url) => ipcRenderer.invoke('calendar:ical', url),
  calendarGoogle: (clientId) => ipcRenderer.invoke('calendar:google', clientId),
  calendarSync: () => ipcRenderer.invoke('calendar:sync'),
  calendarOff: () => ipcRenderer.invoke('calendar:off'),
  calendarHolidayPrefs: (prefs) => ipcRenderer.invoke('calendar:holidays', prefs),

  mediaCommand: (action) => ipcRenderer.invoke('media:cmd', action),
  mediaFocus: (index) => ipcRenderer.invoke('media:focus', index),
  micGet: () => ipcRenderer.invoke('mic:get'),
  micToggle: () => ipcRenderer.invoke('mic:toggle'),

  clearEvents: () => ipcRenderer.invoke('events:clear'),
  openExternal: (url) => ipcRenderer.invoke('app:open', url),
  openDataFolder: () => ipcRenderer.invoke('app:dataFolder'),
  quit: () => ipcRenderer.send('quit'),
  setBounds: (rect) => ipcRenderer.send('island:bounds', rect),
  onPointer: on('pointer'),

  onClips: on('clips'),
  onShelf: on('shelf'),
  onReminders: on('reminders'),
  onEvents: on('events'),
  onMedia: on('media'),
  onCalendar: on('calendar'),
  onMic: on('mic'),
  onStats: on('stats'),
  onAgents: on('agents'),
  onOpenIsland: on('open-island'),
  onOpenView: on('open-view')
});
