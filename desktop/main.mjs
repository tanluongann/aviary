// Aviary for macOS: the bridge in a window.
//
// The app is a client, not a second backend. It loads the tenant's bridge origin in a Chromium
// window with the same cookies, SSE, microphone and content-panel behaviour as the browser. There is
// no baked-in backend: the first run asks for the tenant's bridge and Change Server revisits it. No
// local server, no SSH forwards, no bundled UI.
import {
  app,
  BrowserWindow,
  Menu,
  Notification,
  ShareMenu,
  Tray,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  protocol,
  session,
  shell,
} from "electron";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { connect as netConnect } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openLocalStore } from "./local-store.mjs";
import {
  appBundlePath,
  downloadVerified,
  extractUpdate,
  findAppBundle,
  installScript,
  parseUpdateManifest,
  verifyAppBundle,
} from "./updater.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ALLOWED_PERMISSIONS = new Set(["media", "clipboard-read", "clipboard-sanitized-write"]);

// Aviary is self-hosted per tenant: there is no baked-in backend. The connect dialog supplies the
// bridge URL, or `AVIARY_URL` does for development. A tenant is its bridge origin.
let appUrl;
let appOrigin;
/** Every app window; the most recently focused is the tray/menu/global-shortcut target. */
const windows = new Set();
/** Badge counts per renderer (webContents id); the active window's count is what the dock/tray shows. */
const windowBadges = new Map();
let activeWindow;
let signInDialog;
let connectDialog;
let tray;
let badge = { working: 0, attention: 0, unread: 0 };
let localStore;
const UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;
let updateTimer;
let updateState = { status: "idle", version: undefined, error: undefined, staged: undefined };
let installingUpdate = false;

// A private scheme for files in the Electron-owned blob cache. Standard + secure so <audio>/<img>
// and fetch() inside the remote page treat it as a trustworthy, same-page resource.
protocol.registerSchemesAsPrivileged([
  { scheme: "aviary-blob", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

app.setName("Aviary");

if (process.platform === "darwin") {
  app.setAboutPanelOptions({
    applicationName: "Aviary",
    applicationVersion: app.getVersion(),
    version: app.getVersion(),
    copyright: "Copyright © 2026 Aviary contributors",
  });
}

/** Where the shell keeps a non-default bridge URL: userData/settings.json (`{"url": "…"}`). */
function readSettings() {
  try {
    return JSON.parse(readFileSync(join(app.getPath("userData"), "settings.json"), "utf8"));
  } catch {
    return {};
  }
}

/** Accept only a bridge origin: https everywhere except loopback, no path/query/credentials. */
function parseServer(raw) {
  const url = new URL(String(raw ?? "").trim());
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Use an https:// address.");
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (url.protocol === "http:" && !loopback) throw new Error("Use https:// for a remote bridge.");
  if (url.username || url.password) throw new Error("Do not put credentials in the address.");
  if ((url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) {
    throw new Error("Use the bridge's root address, without a path.");
  }
  return url.origin;
}

async function saveSettings(url) {
  const file = join(app.getPath("userData"), "settings.json");
  const next = { ...readSettings(), url };
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  await rename(tmp, file);
}

function configuredUrl() {
  const raw = process.env.AVIARY_URL || readSettings().url;
  if (!raw) return undefined;
  try {
    return parseServer(raw);
  } catch (error) {
    console.warn(`aviary: ignoring the saved bridge address — ${error.message}`);
    return undefined;
  }
}

/** Ask the bridge who it is before saving it: the public config names the auth mode. */
async function validateServer(raw) {
  let base;
  try {
    base = parseServer(raw);
  } catch (error) {
    return { ok: false, error: error.message };
  }
  try {
    const response = await fetch(`${base}/api/auth-config`, {
      headers: { accept: "application/json" },
      redirect: "follow",
      signal: AbortSignal.timeout(8000),
    });
    if (new URL(response.url).origin !== new URL(base).origin) {
      return { ok: false, error: "That address redirected to another host." };
    }
    if (!response.ok) return { ok: false, error: `That bridge answered ${response.status}.` };
    const config = await response.json().catch(() => undefined);
    const local = new URL(base).protocol === "http:";
    const modes = local ? ["better", "oidc", "off"] : ["better", "oidc"];
    if (!config || !modes.includes(config.mode)) {
      return { ok: false, error: "That address is not an Aviary bridge with sign-in." };
    }
    return { ok: true, url: base };
  } catch {
    return { ok: false, error: "Could not reach that bridge. Check the address and its certificate." };
  }
}

async function connectTo(raw) {
  const checked = await validateServer(raw);
  if (!checked.ok) return checked;
  try {
    await saveSettings(checked.url);
  } catch {
    return { ok: false, error: "Could not save the bridge address." };
  }
  appUrl = checked.url;
  appOrigin = new URL(appUrl).origin;
  signInDialog?.close();
  connectDialog?.close();
  createMenu();
  tray?.setContextMenu(trayMenu());
  for (const existing of windows) loadApp(existing);
  const target = currentWindow() ?? createWindow();
  target?.show();
  target?.focus();
  scheduleUpdateChecks();
  return { ok: true };
}

/** The first-run door: a tenant is its bridge origin, so the app asks instead of assuming one. */
function openConnectDialog(firstRun = !appUrl) {
  if (connectDialog) {
    connectDialog.focus();
    return;
  }
  const parent = firstRun ? undefined : currentWindow();
  connectDialog = new BrowserWindow({
    parent,
    modal: Boolean(parent),
    width: 560,
    height: 440,
    resizable: false,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: "Connect to Aviary",
    backgroundColor: "#161616",
    webPreferences: {
      preload: join(__dirname, "connect-preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  connectDialog.loadFile(join(__dirname, "connect.html"), {
    query: { url: appUrl ?? "", firstRun: firstRun ? "1" : "0" },
  });
  connectDialog.once("ready-to-show", () => connectDialog?.show());
  connectDialog.on("closed", () => {
    connectDialog = undefined;
  });
  captureForTest(connectDialog);
}

const assets = () => join(app.isPackaged ? join(process.resourcesPath, "assets") : join(__dirname, "assets"));

function sameOrigin(raw) {
  try {
    return new URL(raw).origin === appOrigin;
  } catch {
    return false;
  }
}

function openExternal(raw) {
  try {
    const url = new URL(String(raw));
    if (url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:") {
      void shell.openExternal(url.toString());
    }
  } catch {
    /* not a URL */
  }
}

function currentWindow() {
  if (activeWindow && !activeWindow.isDestroyed()) return activeWindow;
  for (const candidate of windows) if (!candidate.isDestroyed()) return candidate;
  return undefined;
}

function showWindow() {
  if (!appUrl) {
    openConnectDialog(true);
    return;
  }
  const target = currentWindow();
  if (!target) {
    createWindow();
    return;
  }
  if (target.isMinimized()) target.restore();
  target.show();
  target.focus();
}

function loadApp(target = currentWindow()) {
  if (!target || target.isDestroyed() || !appUrl) return;
  target.loadURL(appUrl).catch(() => {
    /* did-fail-load owns the fallback */
  });
}

/** A one-time Better Auth link is the reliable bootstrap when the OS does not offer a passkey. */
function openSignInDialog() {
  if (!appUrl) {
    openConnectDialog(true);
    return;
  }
  const parent = currentWindow() ?? createWindow();
  if (!parent) return;
  if (signInDialog) {
    signInDialog.focus();
    return;
  }
  signInDialog = new BrowserWindow({
    parent,
    modal: true,
    width: 520,
    height: 300,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: "Sign in to Aviary",
    backgroundColor: "#161616",
    webPreferences: {
      preload: join(__dirname, "signin-preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  signInDialog.loadFile(join(__dirname, "signin.html"));
  signInDialog.once("ready-to-show", () => signInDialog?.show());
  signInDialog.on("closed", () => {
    signInDialog = undefined;
  });
}

function showFallback(target, message) {
  if (!target || target.isDestroyed()) return;
  target
    .loadFile(join(__dirname, "fallback.html"), { query: { url: appUrl, error: String(message ?? "") } })
    .catch(() => undefined);
  target.show();
}

function updateBadge() {
  if (process.platform === "darwin" && app.dock) {
    // Unread is the number a chat app's icon carries, so it comes first. A decision that waits, then
    // work in flight, still show when nothing is unread; with neither, the badge clears.
    const dock = badge.unread > 0 ? badge.unread : badge.attention > 0 ? badge.attention : badge.working;
    app.dock.setBadge(dock > 0 ? String(dock) : "");
  }
  if (tray) {
    tray.setTitle(badge.working > 0 ? String(badge.working) : "");
    const parts = [
      badge.unread > 0 ? `${badge.unread} unread` : "",
      badge.working > 0 ? `${badge.working} working` : "",
      badge.attention > 0 ? `${badge.attention} need you` : "",
    ].filter(Boolean);
    tray.setToolTip(parts.length > 0 ? `Aviary — ${parts.join(" · ")}` : "Aviary");
  }
  if (!app.isPackaged) console.log(`aviary: badge ${badge.unread} unread / ${badge.working} working / ${badge.attention} need you`);
}

/** The update feed lives beside the app on the tenant's origin: `<origin>/downloads/latest.json`. */
function updateFeedUrl() {
  const custom = String(process.env.AVIARY_UPDATE_URL ?? "").trim().replace(/\/+$/, "");
  if (custom) return custom;
  return appOrigin ? `${appOrigin}/downloads` : undefined;
}

function updateMenuLabel() {
  if (updateState.status === "ready" && updateState.version) return `Restart to Update (${updateState.version})`;
  if (updateState.status === "downloading") return `Downloading Update ${updateState.version ?? ""}…`.trim();
  if (updateState.status === "checking") return "Checking for Updates…";
  return "Check for Updates…";
}

function refreshMenus() {
  createMenu();
  tray?.setContextMenu(trayMenu());
}

function showUpdateDialog(message, detail) {
  void dialog.showMessageBox({
    type: "info",
    buttons: ["OK"],
    message,
    ...(detail ? { detail } : {}),
  });
}

function notifyUpdateReady() {
  if (!Notification.isSupported()) return;
  const notification = new Notification({
    title: `Aviary ${updateState.version} is ready`,
    body: "Restart to install the update.",
  });
  notification.on("click", () => installUpdate(true));
  notification.show();
}

function spawnUpdateInstaller(relaunch) {
  if (!updateState.staged || installingUpdate) return false;
  const dir = join(app.getPath("userData"), "updates");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const script = join(dir, "install-update.sh");
  const log = join(dir, "install-update.log");
  writeFileSync(script, installScript(), { mode: 0o700 });
  const appPath = appBundlePath(process.execPath);
  const child = spawn(
    "/bin/sh",
    [script, String(process.pid), appPath, updateState.staged, relaunch ? "1" : "0", log],
    { detached: true, stdio: "ignore" },
  );
  child.unref();
  installingUpdate = true;
  return true;
}

function installUpdate(relaunch) {
  if (installingUpdate) return;
  if (!spawnUpdateInstaller(relaunch)) return;
  app.quit();
}

/** Download and stage a newer shell into userData; the bundle is swapped next time Aviary quits. */
async function checkForUpdates(manual = false) {
  if (!app.isPackaged) {
    if (manual) showUpdateDialog("Updates are handled by the installed app.", `This is a development build (${app.getVersion()}).`);
    return;
  }
  if (updateState.status === "checking" || updateState.status === "downloading") {
    if (manual) showUpdateDialog("Aviary is already checking for an update.");
    return;
  }
  if (updateState.status === "ready") {
    if (manual) installUpdate(true);
    return;
  }
  const feed = updateFeedUrl();
  if (!feed) {
    if (manual) showUpdateDialog("No update feed is configured.");
    return;
  }
  updateState = { status: "checking", version: undefined, error: undefined, staged: undefined };
  refreshMenus();
  try {
    const manifestUrl = `${feed}/latest.json`;
    const response = await session.defaultSession.fetch(manifestUrl, {
      signal: AbortSignal.timeout(30_000),
      cache: "no-store",
    });
    if (response.status === 404) {
      updateState = { status: "idle", version: undefined, error: undefined, staged: undefined };
      refreshMenus();
      if (manual) showUpdateDialog(`Aviary ${app.getVersion()} is up to date.`, "No update feed is published at this server.");
      return;
    }
    if (!response.ok) throw new Error(`the update feed answered HTTP ${response.status}`);
    if (response.url) {
      let finalOrigin;
      try {
        finalOrigin = new URL(response.url).origin;
      } catch {
        finalOrigin = undefined;
      }
      if (finalOrigin && finalOrigin !== new URL(manifestUrl).origin) {
        throw new Error("the update feed redirected off its origin");
      }
    }
    const raw = await response.json();
    const manifest = parseUpdateManifest(raw, manifestUrl, app.getVersion());
    if (!manifest.available) {
      updateState = { status: "idle", version: undefined, error: undefined, staged: undefined };
      refreshMenus();
      if (manual) showUpdateDialog(`Aviary ${app.getVersion()} is up to date.`);
      return;
    }
    updateState = { status: "downloading", version: manifest.version, error: undefined, staged: undefined };
    refreshMenus();
    const baseDir = join(app.getPath("userData"), "updates", manifest.version);
    mkdirSync(baseDir, { recursive: true, mode: 0o700 });
    const zipPath = join(baseDir, "Aviary.zip");
    const extractDir = join(baseDir, "extracted");
    await downloadVerified({
      url: manifest.mac.zip.url,
      sha256: manifest.mac.zip.sha256,
      dest: zipPath,
      fetchImpl: (url, init) => session.defaultSession.fetch(url, init),
    });
    await extractUpdate(zipPath, extractDir);
    const staged = await findAppBundle(extractDir);
    if (!staged) throw new Error("the update archive did not contain Aviary.app");
    await verifyAppBundle(staged, manifest.version);
    updateState = { status: "ready", version: manifest.version, error: undefined, staged };
    refreshMenus();
    notifyUpdateReady();
  } catch (error) {
    updateState = {
      status: "error",
      version: undefined,
      error: String(error?.message ?? error),
      staged: undefined,
    };
    refreshMenus();
    console.warn(`aviary: update check failed — ${updateState.error}`);
    if (manual) showUpdateDialog("Could not update Aviary.", updateState.error);
  }
}

function onUpdateMenuClick() {
  if (updateState.status === "ready") installUpdate(true);
  else void checkForUpdates(true);
}

function scheduleUpdateChecks() {
  if (updateTimer) clearInterval(updateTimer);
  updateTimer = undefined;
  if (!app.isPackaged || !updateFeedUrl()) return;
  updateTimer = setInterval(() => void checkForUpdates(false), UPDATE_INTERVAL_MS);
  if (typeof updateTimer.unref === "function") updateTimer.unref();
  setTimeout(() => void checkForUpdates(false), 5000);
}

/** Test hook: capture the window that matters and quit. */
function captureForTest(target) {
  if (!process.env.AVIARY_SCREENSHOT) return;
  target.webContents.once("did-finish-load", () => {
    const delay = Number(process.env.AVIARY_SCREENSHOT_DELAY ?? 2500);
    setTimeout(async () => {
      try {
        const image = await target.webContents.capturePage();
        await writeFile(process.env.AVIARY_SCREENSHOT, image.toPNG());
      } finally {
        app.quit();
      }
    }, delay);
  });
}

function createWindow(targetUrl = appUrl) {
  if (!appUrl) {
    openConnectDialog(true);
    return undefined;
  }
  // A same-origin route (a session deep link, a new blank window) or the tenant's root.
  let url = appUrl;
  if (targetUrl) {
    try {
      const parsed = new URL(targetUrl, `${appOrigin}/`);
      if (parsed.origin === appOrigin && parsed.pathname === "/") url = parsed.toString();
    } catch {
      /* fall back to the root */
    }
  }
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 760,
    minHeight: 520,
    show: false,
    title: "Aviary",
    backgroundColor: "#161616",
    // The rail's top band carries the logo; the web app adds `is-desktop` padding for the lights.
    // y centers the 12 px traffic lights in the 58 px top band, level with the sidebar toggle
    // (top 15 + 28 px button => centre 29 px).
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 22 },
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      spellcheck: true,
    },
  });
  windows.add(win);
  activeWindow = win;
  const contentsId = win.webContents.id;
  win.on("focus", () => {
    activeWindow = win;
  });

  win.once("ready-to-show", () => {
    if (!win.isDestroyed() && !win.isVisible()) win.show();
  });

  win.webContents.setWindowOpenHandler(({ url: link }) => {
    openExternal(link);
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, target) => {
    // The fallback page is the only local document this window may show; same-origin navigation is
    // the app. Anything else is a link the person meant for their browser (OAuth is opened the same
    // way; public sign-in will use the system browser then hand a token back).
    if (target.startsWith("file://")) {
      if (!target.includes("/fallback.html")) event.preventDefault();
      return;
    }
    if (!sameOrigin(target)) {
      event.preventDefault();
      openExternal(target);
    }
  });

  win.webContents.on("did-fail-load", (_event, code, description, _url, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3: a load we replaced (fallback/retry)
    showFallback(win, description || `load failed (${code})`);
  });

  win.on("closed", () => {
    windows.delete(win);
    windowBadges.delete(contentsId);
    if (activeWindow === win) activeWindow = [...windows].find((candidate) => !candidate.isDestroyed());
    const remaining = currentWindow();
    const next = remaining ? windowBadges.get(remaining.webContents.id) : undefined;
    if (next && (next.working !== badge.working || next.attention !== badge.attention || next.unread !== badge.unread)) {
      badge = next;
      updateBadge();
    }
  });

  win.loadURL(url).catch(() => {
    /* did-fail-load owns the fallback */
  });
  captureForTest(win);
  return win;
}

function createMenu() {
  const template = [
    {
      label: "Aviary",
      submenu: [
        { role: "about" },
        { type: "separator" },
        { label: "New Window", accelerator: "Command+Shift+N", enabled: Boolean(appUrl), click: () => createWindow() },
        { label: "Open in Browser", enabled: Boolean(appUrl), click: () => openExternal(appUrl) },
        { label: "Sign In with Link…", accelerator: "Command+Shift+L", enabled: Boolean(appUrl), click: openSignInDialog },
        { label: "Change Server…", click: () => openConnectDialog(!appUrl) },
        { type: "separator" },
        { label: updateMenuLabel(), enabled: Boolean(appUrl), click: onUpdateMenuClick },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        ...(app.isPackaged ? [] : [{ role: "toggleDevTools" }]),
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [{ label: "Aviary on the web", enabled: Boolean(appUrl), click: () => openExternal(appUrl) }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function trayMenu() {
  return Menu.buildFromTemplate([
    { label: "Show Aviary", click: showWindow },
    { label: "Open in Browser", enabled: Boolean(appUrl), click: () => openExternal(appUrl) },
    { label: "Sign In with Link…", enabled: Boolean(appUrl), click: openSignInDialog },
    { label: "Change Server…", click: () => openConnectDialog(!appUrl) },
    { label: updateMenuLabel(), enabled: Boolean(appUrl), click: onUpdateMenuClick },
    { type: "separator" },
    {
      label: "Open at Login",
      type: "checkbox",
      checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
    },
    { type: "separator" },
    { label: "Quit Aviary", accelerator: "Command+Q", click: () => app.quit() },
  ]);
}

function createTray() {
  let image = nativeImage.createFromPath(join(assets(), "trayTemplate.png"));
  if (image.isEmpty()) image = nativeImage.createFromPath(join(assets(), "trayTemplate@2x.png"));
  if (image.isEmpty()) return;
  image.setTemplateImage(true);
  tray = new Tray(image);
  tray.setToolTip("Aviary");
  tray.setContextMenu(trayMenu());
  tray.on("click", showWindow);
  updateBadge();
}

function registerShortcut() {
  const ok = globalShortcut.register("CommandOrControl+K", () => {
    showWindow();
    const target = currentWindow();
    if (!target) return;
    // The page listens on window; a synthetic event is exact, while sendInputEvent depends on the
    // platform accepting the accelerator mapping.
    setTimeout(() => {
      target.webContents
        .executeJavaScript(
          `window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", code: "KeyK", metaKey: ${process.platform === "darwin"}, ctrlKey: ${process.platform !== "darwin"}, bubbles: true, cancelable: true }))`,
        )
        .catch(() => undefined);
    }, 60);
  });
  if (!ok) console.warn("aviary: could not register the global ⌘K shortcut");
}

function installLocalStore() {
  try {
    localStore = openLocalStore({ dir: join(app.getPath("userData"), "local") });
    console.log(`aviary: local store ready at ${join(app.getPath("userData"), "local")}`);
  } catch (error) {
    console.warn(`aviary: local store unavailable — ${error?.message ?? error}`);
    localStore = undefined;
  }
}

function installBlobProtocol() {
  protocol.handle("aviary-blob", async (request) => {
    try {
      const url = new URL(request.url);
      if (url.hostname !== "media" || !localStore) return new Response("not found", { status: 404 });
      const id = decodeURIComponent(url.pathname.replace(/^\//, ""));
      const blob = localStore.readBlob(id);
      if (!blob) return new Response("not found", { status: 404 });
      const headers = {
        "content-type": blob.mime,
        "cache-control": "private, max-age=31536000, immutable",
        "accept-ranges": "bytes",
        "x-content-type-options": "nosniff",
      };
      const range = request.headers.get("range");
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (match) {
          const start = match[1] ? Number(match[1]) : 0;
          const end = match[2] ? Math.min(Number(match[2]), blob.bytes.length - 1) : blob.bytes.length - 1;
          if (start <= end && start < blob.bytes.length) {
            const chunk = blob.bytes.subarray(start, end + 1);
            return new Response(chunk, {
              status: 206,
              headers: {
                ...headers,
                "content-range": `bytes ${start}-${end}/${blob.bytes.length}`,
                "content-length": String(chunk.length),
              },
            });
          }
          return new Response(null, { status: 416, headers: { "content-range": `bytes */${blob.bytes.length}` } });
        }
      }
      return new Response(blob.bytes, { status: 200, headers: { ...headers, "content-length": String(blob.bytes.length) } });
    } catch {
      return new Response("not found", { status: 404 });
    }
  });
}

/** A display filename that is safe as a path segment in the save dialog and in the share temp dir. */
function cleanTransferName(raw) {
  const text = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 180)
    .trim()
    .replace(/[. ]+$/g, "");
  return text && text !== "." && text !== ".." ? text : "download";
}

/** A transfer URL may be relative to the tenant, same-origin, a signed CDN URL, or a cached blob. */
function transferUrl(raw) {
  const text = String(raw ?? "").trim();
  if (!text) throw new Error("nothing to transfer");
  if (text.startsWith("aviary-blob://")) return new URL(text);
  if (text.startsWith("/")) {
    if (!appOrigin) throw new Error("no bridge is connected");
    return new URL(text, `${appOrigin}/`);
  }
  const url = new URL(text);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("unsupported link");
  return url;
}

/** Bytes for a save/share, read in the main process so the renderer never needs a Node file API.
 * Same-origin bridge URLs carry the session cookie; third-party signed URLs are fetched without it. */
async function transferBytes(request) {
  if (typeof request?.text === "string") {
    const mime = typeof request.mime === "string" && request.mime.trim() ? request.mime.trim() : "text/plain;charset=utf-8";
    return { bytes: Buffer.from(request.text, "utf8"), mime };
  }
  const url = transferUrl(request?.url);
  if (url.protocol === "aviary-blob:") {
    if (url.hostname !== "media" || !localStore) throw new Error("the cached file is no longer available");
    const id = decodeURIComponent(url.pathname.replace(/^\//, ""));
    const blob = localStore.readBlob(id);
    if (!blob) throw new Error("the cached file is no longer available");
    return { bytes: blob.bytes, mime: blob.mime };
  }
  const sameOrigin = Boolean(appOrigin && url.origin === appOrigin);
  const response = await session.defaultSession.fetch(url.toString(), {
    credentials: sameOrigin ? "include" : "omit",
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`download failed (HTTP ${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length) throw new Error("the file is empty");
  const mime = response.headers.get("content-type") || (typeof request.mime === "string" ? request.mime : "application/octet-stream");
  return { bytes, mime };
}

async function saveTransferFile(_event, request) {
  const filename = cleanTransferName(request?.filename);
  const parent = BrowserWindow.fromWebContents(_event.sender) ?? currentWindow();
  try {
    const options = { defaultPath: join(app.getPath("downloads"), filename), title: "Save file" };
    const picked = parent && !parent.isDestroyed() ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
    if (picked.canceled || !picked.filePath) return { ok: false, canceled: true };
    const { bytes } = await transferBytes(request);
    await writeFile(picked.filePath, bytes);
    return { ok: true, path: picked.filePath };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  }
}

function popupShare(sharingItem, target) {
  const menu = new ShareMenu(sharingItem);
  if (target && !target.isDestroyed()) menu.popup({ window: target });
  else menu.popup();
}

async function shareTransfer(_event, request) {
  if (process.platform !== "darwin") return { ok: false, error: "sharing is not available in this app" };
  const target = BrowserWindow.fromWebContents(_event.sender) ?? currentWindow();
  try {
    const link = typeof request?.link === "string" ? request.link.trim() : "";
    if (link) {
      const url = transferUrl(link);
      popupShare({ urls: [url.toString()] }, target);
      return { ok: true };
    }
    const { bytes } = await transferBytes(request);
    const filename = cleanTransferName(request?.filename);
    const dir = await mkdtemp(join(app.getPath("temp"), "aviary-share-"));
    const path = join(dir, filename);
    await writeFile(path, bytes, { mode: 0o600 });
    popupShare({ filePaths: [path] }, target);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  }
}

/**
 * Start a native file drag from the window: the renderer asks on dragstart, the main process reads the
 * bytes through its authenticated session (or the blob cache) and hands Finder/Explorer a temp copy.
 * The temp file lives beside the share temp files and is pruned after a day; the original content is
 * untouched, so a drop is a copy.
 */
async function startDragTransfer(event, request) {
  try {
    const { bytes } = await transferBytes(request);
    const filename = cleanTransferName(request?.filename);
    const dir = await mkdtemp(join(app.getPath("temp"), "aviary-drag-"));
    const path = join(dir, filename);
    await writeFile(path, bytes, { mode: 0o600 });
    let icon = nativeImage.createFromPath(join(assets(), "icon.icns"));
    if (icon.isEmpty()) icon = nativeImage.createFromPath(join(assets(), "trayTemplate@2x.png"));
    if (icon.isEmpty()) icon = nativeImage.createFromPath(join(assets(), "trayTemplate.png"));
    event.sender.startDrag({ file: path, icon });
    return { ok: true, path };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  }
}

/** Shared temp files are for the share sheet and native drag; old ones are not kept around. */
async function cleanupShareTemps() {
  try {
    const base = app.getPath("temp");
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const entry of await readdir(base, { withFileTypes: true })) {
      if (!entry.isDirectory() || (!entry.name.startsWith("aviary-share-") && !entry.name.startsWith("aviary-drag-"))) continue;
      const dir = join(base, entry.name);
      const info = await stat(dir).catch(() => undefined);
      if (info && info.mtimeMs < cutoff) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  } catch {
    /* temp cleanup is best effort */
  }
}

async function cacheBlobInMain(key, rawUrl, mime) {
  if (!localStore) return null;
  const existing = localStore.cachedBlobUrl(key);
  if (existing) return existing;
  try {
    const target = rawUrl.startsWith("/") && appOrigin ? new URL(rawUrl, `${appOrigin}/`).toString() : rawUrl;
    const response = await session.defaultSession.fetch(target, { credentials: "include", signal: AbortSignal.timeout(30_000) });
    if (!response.ok) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length) return null;
    const requested = typeof mime === "string" && mime.trim() && mime !== "null" ? mime.trim() : null;
    const type = requested || response.headers.get("content-type") || "application/octet-stream";
    return localStore.putBlob(key, bytes, type, target).url;
  } catch {
    return null;
  }
}

function speechHelperPath() {
  if (process.platform !== "darwin") return undefined;
  const candidate = app.isPackaged
    ? join(process.resourcesPath, "native", "AviarySpeech.app")
    : join(__dirname, "native", "bin", "AviarySpeech.app");
  return existsSync(candidate) ? candidate : undefined;
}

function parseSpeechJson(text) {
  const line = String(text ?? "")
    .split(/\r?\n/)
    .map((part) => part.trim())
    .filter(Boolean)
    .pop();
  if (!line) return undefined;
  try {
    const parsed = JSON.parse(line);
    return parsed && typeof parsed === "object" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

// Read-aloud playback + hands-free barge-in live in the long-lived AviarySpeech helper. It is one
// LaunchServices-launched app bundle so TCC attributes the microphone and Speech Recognition to the
// helper, not Electron; main talks to it over a per-process Unix socket in /tmp.
let voiceSession;

function voiceCryptoId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
}

class NativeVoiceSession {
  constructor(helper) {
    this.helper = helper;
    this.socketPath = join("/tmp", `aviary-voice-${process.pid}-${randomBytes(4).toString("hex")}.sock`);
    this.dir = undefined;
    this.client = undefined;
    this.buffer = "";
    this.starting = undefined;
    this.pending = new Map();
    this.listening = new Map();
    this.closed = false;
  }

  async ensure() {
    if (this.closed) throw new Error("the voice session is closed");
    if (this.client && !this.client.destroyed) return;
    if (this.starting) return this.starting;
    this.starting = this.start().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  async start() {
    try {
      rmSync(this.socketPath, { force: true });
    } catch {
      /* no old socket */
    }
    this.dir = await mkdtemp(join(app.getPath("temp"), "aviary-voice-"));
    const chrome = spawn(
      "/usr/bin/open",
      ["-W", "-n", this.helper, "--args", "--session", this.socketPath, "--lang", "en-US"],
      { stdio: ["ignore", "ignore", "ignore"] },
    );
    this.chrome = chrome;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (existsSync(this.socketPath)) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (!existsSync(this.socketPath)) {
      try {
        chrome.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      throw new Error("the macOS speech helper did not open its voice channel");
    }
    const socket = netConnect(this.socketPath);
    await new Promise((resolve, reject) => {
      const onError = (error) => reject(error);
      socket.once("error", onError);
      socket.once("connect", () => {
        socket.off("error", onError);
        resolve();
      });
    });
    this.client = socket;
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => this.onData(chunk));
    socket.on("error", () => undefined);
    socket.on("close", () => this.onClose());
  }

  write(command) {
    if (!this.client || this.client.destroyed) return false;
    try {
      return this.client.write(`${JSON.stringify(command)}\n`);
    } catch {
      return false;
    }
  }

  onData(chunk) {
    this.buffer += chunk;
    let index;
    while ((index = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (!line) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event && typeof event === "object") this.onEvent(event).catch(() => undefined);
    }
  }

  async onEvent(event) {
    const id = typeof event.id === "string" ? event.id : undefined;
    const pending = id ? this.pending.get(id) : undefined;
    const listening = id ? this.listening.get(id) : undefined;
    const owner = pending?.owner ?? listening?.owner;
    const forward = (payload) => {
      if (owner && !owner.isDestroyed()) owner.send("aviary:speech:event", payload);
    };
    switch (event.event) {
      case "finished":
      case "stopped":
      case "error": {
        if (!pending) return;
        this.pending.delete(id);
        await this.removeFile(pending.clipFile);
        if (event.event === "finished") pending.resolve({ ok: true, reason: "finished" });
        else if (event.event === "stopped") pending.resolve({ ok: false, reason: "stopped" });
        else pending.resolve({ ok: false, reason: "error", error: String(event.error ?? "read aloud failed") });
        return;
      }
      case "barge_in": {
        if (!pending) return;
        this.pending.delete(id);
        await this.removeFile(pending.clipFile);
        pending.resolve({ ok: false, reason: "barge_in" });
        this.listening.set(id, { owner: pending.owner, captureFile: pending.captureFile });
        forward({ type: "barge_in", id });
        return;
      }
      case "partial": {
        if (!listening) return;
        forward({ type: "partial", id, text: String(event.text ?? "") });
        return;
      }
      case "final": {
        if (!listening) return;
        this.listening.delete(id);
        let audio;
        const captureFile = typeof event.captureFile === "string" && event.captureFile ? event.captureFile : listening.captureFile;
        try {
          const bytes = await readFile(captureFile);
          if (bytes.length > 44) audio = new Uint8Array(bytes);
        } catch {
          /* no captured audio for this utterance */
        }
        await this.removeFile(captureFile);
        forward({
          type: "final",
          id,
          text: String(event.text ?? ""),
          ...(Number.isFinite(Number(event.durationMs)) ? { durationMs: Number(event.durationMs) } : {}),
          ...(audio ? { audio, mime: "audio/wav" } : {}),
        });
        return;
      }
      case "recognition_error": {
        if (!listening) return;
        this.listening.delete(id);
        await this.removeFile(listening.captureFile);
        forward({ type: "error", id, error: String(event.error ?? "speech recognition failed") });
        return;
      }
      case "cancelled": {
        if (listening) {
          this.listening.delete(id);
          await this.removeFile(listening.captureFile);
        }
        forward({ type: "cancelled", id });
        return;
      }
      default:
        return;
    }
  }

  async removeFile(file) {
    if (!file) return;
    await rm(file, { force: true }).catch(() => undefined);
  }

  async play({ owner, id, audio, mime, lang }) {
    const raw = audio instanceof Uint8Array ? audio : audio instanceof ArrayBuffer ? new Uint8Array(audio) : audio?.type === "Buffer" ? new Uint8Array(audio) : undefined;
    if (!raw || raw.length === 0 || raw.length > 24 * 1024 * 1024) {
      return { ok: false, reason: "error", error: "no playable audio was provided" };
    }
    const clipId = typeof id === "string" && /^[A-Za-z0-9_.:-]{1,120}$/.test(id) ? id : voiceCryptoId("clip");
    await this.ensure();
    if (!this.dir) return { ok: false, reason: "error", error: "the voice session is unavailable" };
    const ext = mime === "audio/wav" ? "wav" : mime === "audio/mp4" ? "m4a" : "mp3";
    const clipFile = join(this.dir, `clip-${clipId}.${ext}`);
    const captureFile = join(this.dir, `capture-${clipId}.wav`);
    await writeFile(clipFile, Buffer.from(raw), { mode: 0o600 });
    return new Promise((resolve) => {
      this.pending.set(clipId, { resolve, owner, clipFile, captureFile });
      const sent = this.write({
        cmd: "speak",
        id: clipId,
        file: clipFile,
        captureFile,
        lang: typeof lang === "string" && lang ? lang : "en-US",
      });
      if (!sent) {
        this.pending.delete(clipId);
        void this.removeFile(clipFile);
        resolve({ ok: false, reason: "error", error: "the voice helper is not connected" });
      }
    });
  }

  async stop() {
    if (!this.client || this.client.destroyed) {
      for (const [id, pending] of this.pending) {
        pending.resolve({ ok: false, reason: "stopped" });
        void this.removeFile(pending.clipFile);
        this.pending.delete(id);
      }
      return;
    }
    this.write({ cmd: "stop" });
  }

  onClose() {
    this.client = undefined;
    for (const [id, pending] of this.pending) {
      pending.resolve({ ok: false, reason: "error", error: "the voice helper closed" });
      void this.removeFile(pending.clipFile);
      this.pending.delete(id);
    }
    for (const [id, listening] of this.listening) {
      if (listening.owner && !listening.owner.isDestroyed()) {
        listening.owner.send("aviary:speech:event", { type: "error", id, error: "the voice helper closed" });
      }
      void this.removeFile(listening.captureFile);
      this.listening.delete(id);
    }
    if (this.dir) {
      const dir = this.dir;
      this.dir = undefined;
      void rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  shutdown() {
    this.closed = true;
    try {
      this.write({ cmd: "shutdown" });
    } catch {
      /* already gone */
    }
    try {
      this.client?.end();
    } catch {
      /* already closed */
    }
    try {
      this.chrome?.kill("SIGTERM");
    } catch {
      /* already gone */
    }
    try {
      rmSync(this.socketPath, { force: true });
    } catch {
      /* no socket */
    }
    if (this.dir) {
      try {
        rmSync(this.dir, { recursive: true, force: true });
      } catch {
        /* already cleaned up */
      }
      this.dir = undefined;
    }
  }
}

function nativeVoiceSession() {
  const helper = speechHelperPath();
  if (!helper) return undefined;
  if (!voiceSession) voiceSession = new NativeVoiceSession(helper);
  return voiceSession;
}

async function playNativeSpeech(event, request) {
  const session = nativeVoiceSession();
  if (!session) return { ok: false, reason: "unavailable" };
  const raw = request?.audio;
  const audio = raw instanceof Uint8Array ? raw : raw instanceof ArrayBuffer ? new Uint8Array(raw) : raw && raw.type === "Buffer" ? new Uint8Array(raw) : undefined;
  if (!audio) return { ok: false, reason: "error", error: "no playable audio was provided" };
  try {
    return await session.play({
      owner: event.sender,
      id: typeof request?.id === "string" ? request.id : undefined,
      audio,
      mime: typeof request?.mime === "string" ? request.mime : undefined,
      lang: typeof request?.lang === "string" ? request.lang : undefined,
    });
  } catch (error) {
    return { ok: false, reason: "error", error: error?.message || "native playback failed" };
  }
}

/** Transcribe one recorded WAV clip through the macOS Speech framework. */
async function transcribeSpeech(request) {
  const helper = speechHelperPath();
  if (!helper) return { ok: false, error: "native dictation is unavailable in this build", code: "unavailable" };
  const raw = request?.audio;
  let bytes;
  if (raw instanceof Uint8Array) bytes = Buffer.from(raw);
  else if (raw instanceof ArrayBuffer) bytes = Buffer.from(new Uint8Array(raw));
  else if (Buffer.isBuffer(raw)) bytes = raw;
  else return { ok: false, error: "no audio was provided", code: "bad-request" };
  if (bytes.length < 44 || bytes.length > 12 * 1024 * 1024 || bytes.subarray(0, 4).toString("ascii") !== "RIFF") {
    return { ok: false, error: "unsupported recording", code: "bad-audio" };
  }
  const rawLang = typeof request?.lang === "string" ? request.lang : "en-US";
  const lang = /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/.test(rawLang) ? rawLang.slice(0, 35) : "en-US";
  let dir;
  try {
    dir = await mkdtemp(join(app.getPath("temp"), "aviary-speech-"));
    const file = join(dir, "input.wav");
    const outFile = join(dir, "result.json");
    await writeFile(file, bytes);
    const result = await new Promise((resolve) => {
      let stderr = "";
      let settled = false;
      // LaunchServices starts the helper bundle so TCC attributes Speech Recognition to it, not to
      // Electron. `open -W` waits for the helper to exit and cannot forward its stdout; the result
      // is written to outFile instead.
      const child = spawn(
        "/usr/bin/open",
        ["-W", "-n", helper, "--args", "--file", file, "--lang", lang, "--out", outFile],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch { /* already gone */ }
        finish({ ok: false, error: "speech recognition timed out", code: "timeout" });
      }, 90000);
      child.stdout.on("data", () => undefined);
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
        if (stderr.length > 20000) stderr = stderr.slice(-20000);
      });
      child.on("error", (error) => finish({ ok: false, error: error.message, code: "spawn-failed" }));
      child.on("close", (code) => {
        void (async () => {
          for (let attempt = 0; attempt < 6; attempt += 1) {
            try {
              const parsed = parseSpeechJson(await readFile(outFile, "utf8"));
              if (parsed) { finish(parsed); return; }
            } catch {
              /* the helper may still be flushing its result */
            }
            if (attempt < 5) await new Promise((done) => setTimeout(done, 100));
          }
          finish({
            ok: false,
            error: stderr.trim() || `speech helper exited with status ${code}`,
            code: code === 0 ? "bad-output" : "helper-failed",
          });
        })();
      });
    });
    if (result && typeof result.text === "string") result.text = result.text.slice(0, 200000);
    return result;
  } catch (error) {
    return { ok: false, error: error?.message || "speech recognition failed", code: "failed" };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function installIpc() {
  ipcMain.on("aviary:kv:get", (event, key) => {
    try {
      event.returnValue = localStore ? localStore.get(String(key)) : null;
    } catch {
      event.returnValue = null;
    }
  });
  ipcMain.on("aviary:kv:set", (event, key, value) => {
    try {
      event.returnValue = localStore ? localStore.set(String(key), String(value)) : false;
    } catch {
      event.returnValue = false;
    }
  });
  ipcMain.on("aviary:kv:delete", (event, key) => {
    try {
      if (localStore) localStore.remove(String(key));
      event.returnValue = true;
    } catch {
      event.returnValue = false;
    }
  });
  ipcMain.on("aviary:kv:keys", (event, prefix) => {
    try {
      event.returnValue = localStore ? localStore.keys(prefix === null || prefix === undefined ? "" : String(prefix)) : [];
    } catch {
      event.returnValue = [];
    }
  });
  ipcMain.on("aviary:blob:cached", (event, key) => {
    try {
      event.returnValue = localStore ? localStore.cachedBlobUrl(String(key)) : null;
    } catch {
      event.returnValue = null;
    }
  });
  ipcMain.handle("aviary:blob:cache", (_event, key, url, mime) => cacheBlobInMain(String(key), String(url), mime ?? null));
  ipcMain.handle("aviary:local:stats", () => (localStore ? localStore.stats() : null));
  ipcMain.on("aviary:speech:available", (event) => {
    event.returnValue = Boolean(speechHelperPath());
  });
  ipcMain.handle("aviary:speech:transcribe", (_event, request) => transcribeSpeech(request));
  ipcMain.handle("aviary:speech:play", (event, request) => playNativeSpeech(event, request));
  ipcMain.handle("aviary:speech:stop", async () => {
    await voiceSession?.stop();
    return { ok: true };
  });
  ipcMain.handle("aviary:file:save", saveTransferFile);
  ipcMain.handle("aviary:file:share", shareTransfer);
  ipcMain.handle("aviary:file:start-drag", startDragTransfer);

  ipcMain.on("aviary:badge", (event, value) => {
    const working = Math.max(0, Math.min(999, Number(value?.working) || 0));
    const attention = Math.max(0, Math.min(999, Number(value?.attention) || 0));
    const unread = Math.max(0, Math.min(999, Number(value?.unread) || 0));
    windowBadges.set(event.sender.id, { working, attention, unread });
    const active = currentWindow();
    const next =
      (active && windowBadges.get(active.webContents.id)) ?? [...windowBadges.values()].at(-1);
    if (!next) return;
    if (next.working === badge.working && next.attention === badge.attention && next.unread === badge.unread) return;
    badge = next;
    updateBadge();
  });

  let lastNotice = { key: "", at: 0 };
  ipcMain.on("aviary:notify", (event, notice) => {
    if (!Notification.isSupported()) return;
    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    if (senderWindow && senderWindow.isVisible() && senderWindow.isFocused()) return;
    const title = String(notice?.title ?? "Aviary").slice(0, 90);
    const body = String(notice?.body ?? "").slice(0, 240);
    // Every window watches the fleet; two windows must not raise the same turn-end notice twice.
    const key = `${title}\n${body}`;
    const at = Date.now();
    if (lastNotice.key === key && at - lastNotice.at < 5000) return;
    lastNotice = { key, at };
    const notification = new Notification({ title, body });
    notification.on("click", () => {
      const target = senderWindow && !senderWindow.isDestroyed() ? senderWindow : currentWindow();
      if (target) {
        if (target.isMinimized()) target.restore();
        target.show();
        target.focus();
      } else showWindow();
    });
    notification.show();
  });

  ipcMain.on("aviary:retry", (event) => {
    if (!appUrl) {
      openConnectDialog(true);
      return;
    }
    const target = BrowserWindow.fromWebContents(event.sender) ?? currentWindow();
    if (!target) return;
    loadApp(target);
    target.show();
  });

  ipcMain.on("aviary:open-external", (_event, url) => openExternal(url));

  // A session's route is its own state; the renderer asks the shell for another window on the same
  // origin and the shell loads that URL in a normal BrowserWindow sharing cookies/local storage.
  ipcMain.on("aviary:open-window", (_event, raw) => {
    if (!appUrl || !appOrigin) return;
    try {
      const route = new URL(String(raw ?? "/"), `${appOrigin}/`);
      if (route.origin !== appOrigin || route.pathname !== "/") return;
      createWindow(route.toString());
    } catch {
      /* a malformed request opens nothing */
    }
  });

  ipcMain.handle("aviary:connect", (_event, raw) => connectTo(raw));
  ipcMain.on("aviary:cancel-connect", () => connectDialog?.close());
  ipcMain.on("aviary:open-connect", () => openConnectDialog(!appUrl));

  ipcMain.handle("aviary:signin", (_event, raw) => {
    if (!appUrl) return { ok: false, error: "Connect to a bridge first." };
    try {
      const link = new URL(String(raw ?? "").trim());
      if (link.origin !== appOrigin) return { ok: false, error: "That link is for a different Aviary server." };
      if (link.pathname !== "/api/auth/magic-link/verify") return { ok: false, error: "That is not a sign-in link." };
      signInDialog?.close();
      const target = currentWindow() ?? createWindow();
      if (!target) return { ok: false, error: "Could not open a window." };
      void target.loadURL(link.toString());
      target.show();
      target.focus();
      return { ok: true };
    } catch {
      return { ok: false, error: "That is not a valid link." };
    }
  });

  ipcMain.on("aviary:cancel-signin", () => signInDialog?.close());
}

function installPermissions() {
  const allowed = (origin) => {
    try {
      return new URL(origin).origin === appOrigin;
    } catch {
      return false;
    }
  };
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => {
    const ok = ALLOWED_PERMISSIONS.has(permission) && allowed(contents.getURL());
    callback(ok);
  });
  session.defaultSession.setPermissionCheckHandler((_contents, permission, requestingOrigin) => {
    return ALLOWED_PERMISSIONS.has(permission) && allowed(requestingOrigin);
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", showWindow);

  app.whenReady().then(() => {
    installLocalStore();
    installBlobProtocol();
    appUrl = configuredUrl();
    appOrigin = appUrl ? new URL(appUrl).origin : undefined;
    installPermissions();
    installIpc();
    void cleanupShareTemps();
    createMenu();
    createTray();
    registerShortcut();
    if (appUrl) {
      createWindow();
      scheduleUpdateChecks();
      console.log(`aviary: desktop shell → ${appUrl}`);
    } else {
      openConnectDialog(true);
      console.log("aviary: no bridge configured; showing the connect door");
    }

    app.on("activate", () => {
      if (!appUrl) openConnectDialog(true);
      else if (!currentWindow()) createWindow();
      else showWindow();
    });
  });

  app.on("window-all-closed", () => {
    // The tray is the app's home on macOS; Cmd+Q is the way out.
    if (process.platform !== "darwin") app.quit();
  });

  app.on("before-quit", () => {
    // A staged update installs on a normal quit; next launch is the new version.
    if (!installingUpdate && updateState.staged) spawnUpdateInstaller(false);
  });

  app.on("will-quit", () => {
    if (updateTimer) clearInterval(updateTimer);
    globalShortcut.unregisterAll();
    voiceSession?.shutdown();
    voiceSession = undefined;
    localStore?.close();
  });
}
