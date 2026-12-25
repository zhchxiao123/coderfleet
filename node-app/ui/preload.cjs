'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('coderFleet', {
  list: () => ipcRenderer.invoke('backends:list'),
  browserFocus: focused => ipcRenderer.invoke('browser:focus', focused),
  addLocal: () => ipcRenderer.invoke('backends:addLocal'),
  addRemote: input => ipcRenderer.invoke('backends:addRemote', input),
  /** Joins another computer's CoderFleet with the link made there; resolves to the new backend's id. */
  addLink: link => ipcRenderer.invoke('backends:addLink', link),
  /** Replaces the addresses tried for another computer's CoderFleet (in order); resolves to the profiles. */
  setUrls: (id, urls) => ipcRenderer.invoke('backends:setUrls', id, urls),
  /** Changes the name this App shows for a saved connection; resolves to the profiles. */
  rename: (id, name) => ipcRenderer.invoke('backends:rename', id, name),
  remove: id => ipcRenderer.invoke('backends:remove', id),
  connect: id => ipcRenderer.invoke('backends:connect', id),
  restartLocal: id => ipcRenderer.invoke('backends:restartLocal', id),
  setLan: (id, enabled) => ipcRenderer.invoke('backends:setLan', id, enabled),
  request: (id, method, path, body) => ipcRenderer.invoke('backends:request', { id, method, path, body }),
  /** The same request, an HTTP failure resolving to { ok: false, status, error } instead of throwing (its status survives the bridge). */
  call: (id, method, path, body) => ipcRenderer.invoke('backends:call', { id, method, path, body }),
  /** Uploads a File into a project (null: to 领航): streamed from disk when it has a path, else (pasted) from memory. */
  upload: async (id, projectId, name, file) => {
    const path = webUtils.getPathForFile(file);
    return ipcRenderer.invoke('backends:upload', { id, ...(projectId === null ? { lead: true } : { projectId }), name, ...(path ? { path } : { data: await file.arrayBuffer() }) });
  },
  /** Streams a backend file directly to disk with progress updates and cancellation. */
  download: (id, path, name) => ipcRenderer.invoke('backends:download', { id, path, name }),
  cancelDownload: downloadId => ipcRenderer.invoke('backends:downloadCancel', downloadId),
  revealDownload: filePath => ipcRenderer.invoke('downloads:reveal', filePath),
  onDownloadProgress: callback => ipcRenderer.on('downloads:progress', (_event, event) => callback(event)),
  setupLocal: () => ipcRenderer.invoke('backends:setupLocal'),
  pickDirectory: () => ipcRenderer.invoke('dialog:directory'),
  pickFile: () => ipcRenderer.invoke('dialog:file'),
  addSsh: input => ipcRenderer.invoke('remote:addSsh', input),
  reinstallSsh: id => ipcRenderer.invoke('remote:reinstall', id),
  job: id => ipcRenderer.invoke('jobs:get', id),
  bundle: () => ipcRenderer.invoke('remote:bundle'),
  /** Shows one system notification now: { ok, error? }. */
  testNotification: () => ipcRenderer.invoke('notifications:test'),
  /** A clicked system notification: { backendId, conversationId, projectId }. */
  onOpenConversation: callback => ipcRenderer.on('notifications:open', (_event, target) => callback(target)),
  /** Copies an image (a PNG data: URL) to the clipboard as an image. */
  copyImage: url => ipcRenderer.invoke('clipboard:image', url),
  platform: process.platform,
  /** The processor this App was built for (arm64, x64): which installer a new version's download is. */
  arch: process.arch,
});
