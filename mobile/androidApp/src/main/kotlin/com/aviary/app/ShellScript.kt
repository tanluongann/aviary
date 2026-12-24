package com.aviary.app

/**
 * Injected at document start on the bridge origin. It keeps native chrome in step with the web
 * theme, routes downloads/blob links through the native file bridge, and sends external or
 * new-window links to the system browser instead of stranding them in the single WebView.
 */
internal const val SHELL_SCRIPT = """
(function () {
  if (window.__aviaryShellInstalled) return;
  window.__aviaryShellInstalled = true;

  function shell() { return window.AviaryShell || null; }
  function toast(message) {
    try { var s = shell(); if (s && s.toast) s.toast(String(message)); } catch (e) {}
  }

  function reportTheme() {
    try {
      var body = document.body || document.documentElement;
      var bg = body ? getComputedStyle(body).backgroundColor : '';
      if (!bg || bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent') {
        bg = getComputedStyle(document.documentElement).backgroundColor;
      }
      var m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(bg || '');
      if (!m) return;
      var lum = (0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3])) / 255;
      var dark = lum < 0.5;
      var key = bg + '|' + dark;
      if (window.__aviaryThemeKey === key) return;
      window.__aviaryThemeKey = key;
      var s = shell();
      if (s && s.setTheme) s.setTheme(bg, dark);
    } catch (e) {}
  }
  setInterval(reportTheme, 800);
  window.addEventListener('load', reportTheme);
  window.addEventListener('pageshow', reportTheme);
  document.addEventListener('visibilitychange', reportTheme);
  reportTheme();

  function cleanName(name) {
    var n = String(name || '').replace(/\\/g, '/');
    n = n.substring(n.lastIndexOf('/') + 1);
    n = n.replace(/[\x00-\x1f<>:"|?*]/g, '_').trim();
    return n || 'download';
  }

  function guessName(href, fallback) {
    var fb = cleanName(fallback);
    if (fallback && fb && fb !== 'download') return fb;
    try {
      var u = new URL(href, location.href);
      if (u.protocol === 'blob:' || u.protocol === 'data:') return fb;
      var last = decodeURIComponent(u.pathname.split('/').pop() || '');
      if (last) return cleanName(last);
    } catch (e) {}
    return fb;
  }

  function extForMime(mime) {
    var m = String(mime || '').split(';')[0].trim().toLowerCase();
    var map = {
      'application/pdf': 'pdf', 'application/json': 'json', 'application/zip': 'zip',
      'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
      'video/mp4': 'mp4', 'video/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a',
      'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/webm': 'weba',
      'text/plain': 'txt', 'text/markdown': 'md', 'text/html': 'html', 'text/csv': 'csv'
    };
    if (map[m]) return '.' + map[m];
    if (m.indexOf('image/') === 0) return '.' + m.substring(6).replace(/[^a-z0-9]/g, '');
    if (m.indexOf('audio/') === 0) return '.' + m.substring(6).replace(/[^a-z0-9]/g, '');
    if (m.indexOf('video/') === 0) return '.' + m.substring(6).replace(/[^a-z0-9]/g, '');
    return '';
  }

  async function sendBlob(blob, name, mode) {
    var s = shell();
    if (!s || !s.beginFile) throw new Error('native bridge unavailable');
    var id = s.beginFile(cleanName(name), String(blob.type || 'application/octet-stream'), String(mode));
    if (!id) throw new Error('could not create file');
    try {
      var step = 256 * 1024;
      for (var off = 0; off < blob.size; off += step) {
        var part = await blob.slice(off, off + step).arrayBuffer();
        var bytes = new Uint8Array(part);
        var binary = '';
        var batch = 0x8000;
        for (var i = 0; i < bytes.length; i += batch) {
          binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(bytes.length, i + batch)));
        }
        var ok = s.writeFile(id, btoa(binary));
        if (ok === false) throw new Error('write failed');
      }
      var done = s.finishFile(id);
      if (done === false) throw new Error('finish failed');
    } catch (e) {
      try { s.abortFile(id); } catch (_) {}
      throw e;
    }
  }

  document.addEventListener('click', function (e) {
    var target = e.target;
    if (!target || !target.closest) return;
    var a = target.closest('a[href]');
    if (!a) return;
    var href = a.href || '';
    var hasDownload = a.hasAttribute('download');
    var downloadName = hasDownload ? (a.getAttribute('download') || '') : '';
    var blank = String(a.getAttribute('target') || '').toLowerCase() === '_blank';
    var isBlob = /^(blob:|data:)/i.test(href);
    var isHttp = /^https?:/i.test(href);
    if (isBlob) {
      e.preventDefault();
      e.stopPropagation();
      (async function () {
        try {
          var res = await fetch(href);
          var blob = await res.blob();
          var name = guessName(href, downloadName || a.textContent || '');
          var ext = extForMime(blob.type);
          if (ext && !/\.[A-Za-z0-9]{1,8}$/.test(name)) name += ext;
          await sendBlob(blob, name, hasDownload ? 'download' : 'open');
        } catch (err) { toast('Could not open this file'); }
      })();
      return;
    }
    if (hasDownload && isHttp) {
      e.preventDefault();
      e.stopPropagation();
      var s = shell();
      if (s && s.downloadUrl) s.downloadUrl(href, guessName(href, downloadName || a.textContent || ''));
      return;
    }
    if (blank && isHttp) {
      e.preventDefault();
      e.stopPropagation();
      try {
        var u = new URL(href, location.href);
        var admin = u.origin === location.origin && (u.pathname === '/admin' || u.pathname.startsWith('/admin/'));
        if (admin || u.origin !== location.origin || u.pathname === '/downloads.html') {
          if (window.AviaryShell && window.AviaryShell.openExternal) window.AviaryShell.openExternal(u.href);
        } else {
          location.assign(u.href);
        }
      } catch (err) {}
    }
  }, true);

  var nativeOpen = window.open;
  window.open = function (url) {
    try {
      if (url) {
        var abs = new URL(String(url), location.href);
        if (/^https?:/i.test(abs.href)) {
          var admin = abs.origin === location.origin && (abs.pathname === '/admin' || abs.pathname.startsWith('/admin/'));
          if (admin || abs.origin !== location.origin || abs.pathname === '/downloads.html') {
            if (window.AviaryShell && window.AviaryShell.openExternal) window.AviaryShell.openExternal(abs.href);
            return null;
          }
          location.assign(abs.href);
          return null;
        }
      }
    } catch (e) {}
    return nativeOpen ? nativeOpen.apply(window, arguments) : null;
  };

  try {
    var nav = window.navigator;
    if (nav) {
      var shareFn = async function (data) {
        if (!data) throw new TypeError('Invalid share data');
        var s = shell();
        if (!s) throw new Error('sharing is not available');
        if (data.files && data.files.length > 0) {
          var file = data.files[0];
          var name = cleanName(file.name || 'shared-file');
          var ext = extForMime(file.type);
          if (ext && !/\.[A-Za-z0-9]{1,8}$/.test(name)) name += ext;
          await sendBlob(file, name, 'share');
          return;
        }
        var text = String(data.text || data.url || '');
        if (data.title && data.url && text.indexOf(data.url) === -1) text = data.title + '\n' + data.url;
        else if (data.title && !text) text = String(data.title);
        if (s.shareText) {
          var ok = s.shareText(String(data.title || ''), text);
          if (ok === false) throw new Error('could not share');
        } else throw new Error('sharing is not available');
      };
      Object.defineProperty(nav, 'share', { configurable: true, value: shareFn });
      Object.defineProperty(nav, 'canShare', {
        configurable: true,
        value: function (data) { return !!data && (!!data.url || (!!data.files && data.files.length === 1)); }
      });
    }
  } catch (e) {}
})();
"""
