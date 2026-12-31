// The only bridge between the bridge's page and the shell. No Node in the renderer.
const { contextBridge, ipcRenderer } = require("electron");

const transferRequest = (request) => ({
  ...(typeof request?.url === "string" ? { url: request.url } : {}),
  ...(typeof request?.text === "string" ? { text: request.text } : {}),
  ...(typeof request?.filename === "string" ? { filename: request.filename } : {}),
  ...(typeof request?.mime === "string" ? { mime: request.mime } : {}),
});

const nativeSpeech =
  process.platform === "darwin" && ipcRenderer.sendSync("aviary:speech:available") === true;

const desktop = {
  platform: process.platform,
  // Electron-owned persistence: a SQLite key/value cache and a filesystem blob cache served through
  // the aviary-blob:// protocol, both under userData.
  kv: {
    get: (key) => ipcRenderer.sendSync("aviary:kv:get", String(key)),
    set: (key, value) => ipcRenderer.sendSync("aviary:kv:set", String(key), String(value)),
    delete: (key) => ipcRenderer.sendSync("aviary:kv:delete", String(key)),
    keys: (prefix) => ipcRenderer.sendSync("aviary:kv:keys", prefix === undefined ? null : String(prefix)),
  },
  media: {
    cached: (key) => ipcRenderer.sendSync("aviary:blob:cached", String(key)),
    cache: (key, url, mime) => ipcRenderer.invoke("aviary:blob:cache", String(key), String(url), mime == null ? null : String(mime)),
  },
  setBadge: (value) =>
    ipcRenderer.send("aviary:badge", {
      working: Number(value?.working) || 0,
      attention: Number(value?.attention) || 0,
      unread: Number(value?.unread) || 0,
      unreadFresh: Boolean(value?.unreadFresh),
    }),
  notify: (notice) =>
    ipcRenderer.send("aviary:notify", {
      title: String(notice?.title ?? ""),
      body: String(notice?.body ?? ""),
    }),
  retry: () => ipcRenderer.send("aviary:retry"),
  openConnect: () => ipcRenderer.send("aviary:open-connect"),
  openExternal: (url) => ipcRenderer.send("aviary:open-external", String(url ?? "")),
  openWindow: (url) => ipcRenderer.send("aviary:open-window", String(url ?? "")),
  saveFile: (request) => ipcRenderer.invoke("aviary:file:save", transferRequest(request)),
  startDrag: (request) => ipcRenderer.invoke("aviary:file:start-drag", transferRequest(request)),
  ...(process.platform === "darwin"
    ? {
        share: (request) =>
          ipcRenderer.invoke("aviary:file:share", {
            ...transferRequest(request),
            ...(typeof request?.link === "string" ? { link: request.link } : {}),
            ...(typeof request?.title === "string" ? { title: request.title } : {}),
          }),
      }
    : {}),
  ...(nativeSpeech
    ? {
        speech: {
          transcribe: (request) =>
            ipcRenderer.invoke("aviary:speech:transcribe", {
              audio: request?.audio,
              lang: String(request?.lang ?? ""),
            }),
          play: (request) =>
            ipcRenderer.invoke("aviary:speech:play", {
              id: request?.id,
              audio: request?.audio,
              mime: request?.mime,
              lang: String(request?.lang ?? ""),
            }),
          playStreamStart: (request) =>
            ipcRenderer.invoke("aviary:speech:play-stream-start", {
              id: request?.id,
              sampleRate: request?.sampleRate,
              channels: request?.channels,
              lang: String(request?.lang ?? ""),
            }),
          playStreamChunk: (request) =>
            ipcRenderer.invoke("aviary:speech:play-stream-chunk", {
              id: request?.id,
              audio: request?.audio,
            }),
          playStreamEnd: (request) =>
            ipcRenderer.invoke("aviary:speech:play-stream-end", { id: request?.id }),
          stop: () => ipcRenderer.invoke("aviary:speech:stop"),
          callStart: (request) =>
            ipcRenderer.invoke("aviary:speech:call-start", {
              lang: String(request?.lang ?? ""),
            }),
          callStop: () => ipcRenderer.invoke("aviary:speech:call-stop"),
          callListen: () => ipcRenderer.invoke("aviary:speech:call-listen"),
          onEvent: (listener) => {
            if (typeof listener !== "function") return;
            ipcRenderer.on("aviary:speech:event", (_event, payload) => listener(payload));
          },
        },
      }
    : {}),
};

contextBridge.exposeInMainWorld("aviaryDesktop", desktop);

// The rail's top band makes room for the macOS traffic lights in this window only.
window.addEventListener("DOMContentLoaded", () => {
  document.documentElement.classList.add("is-desktop");
});
