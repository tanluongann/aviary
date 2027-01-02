package com.aviary.app

/**
 * The Android side of the web client's native speech contract. The web app sees the same
 * `window.aviaryDesktop.speech` surface as the macOS shell; capture and call work run in
 * AudioBridge / AviaryAudioService instead of WebView's Web Speech / MediaRecorder.
 */
internal const val VOICE_SHIM_SCRIPT = """
(function () {
  if (window.aviaryDesktop && window.aviaryDesktop.speech && window.__aviaryVoiceShimInstalled) return;
  window.__aviaryVoiceShimInstalled = true;

  var speechListeners = [];
  var pendingPlay = {};

  function bridge() { return window.AviarySpeech || null; }

  function call(name, args) {
    var b = bridge();
    if (!b || typeof b[name] !== 'function') return { ok: false, error: 'native audio is unavailable' };
    try {
      var raw = b[name].apply(b, args);
      var parsed = JSON.parse(String(raw || '{}'));
      return parsed && typeof parsed === 'object' ? parsed : { ok: false, error: 'audio bridge returned no result' };
    } catch (e) {
      return { ok: false, error: 'audio bridge failed' };
    }
  }

  function toBase64(bytes) {
    var binary = '';
    var step = 0x8000;
    for (var i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(bytes.length, i + step)));
    }
    return btoa(binary);
  }

  function fromBase64(text) {
    var binary = atob(String(text || ''));
    var out = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  }

  function route(event) {
    if (!event || typeof event !== 'object') return;
    if (event.type === 'play_finished') {
      var pending = pendingPlay[event.id];
      if (pending) {
        delete pendingPlay[event.id];
        pending(event.result || { ok: false, reason: 'error' });
      }
      return;
    }
    if (event.audio) {
      try { event.audio = fromBase64(event.audio); } catch (e) { delete event.audio; }
    }
    for (var i = 0; i < speechListeners.length; i += 1) {
      try { speechListeners[i](event); } catch (e) {}
    }
  }

  window.__aviarySpeechEvent = route;

  var speech = {
    onEvent: function (listener) {
      if (typeof listener === 'function') speechListeners.push(listener);
    },
    callStart: function (request) {
      return Promise.resolve(call('callStart', [String((request && request.lang) || '')]));
    },
    callStop: function () { return Promise.resolve(call('callStop', [])); },
    callListen: function () { return Promise.resolve(call('callListen', [])); },
    stop: function () { return Promise.resolve(call('stopAudio', [])); },
    playStreamStart: function (request) {
      return Promise.resolve(call('playStreamStart', [
        String((request && request.id) || ''),
        Number(request && request.sampleRate) || 24000,
        Number(request && request.channels) || 1,
        String((request && request.lang) || '')
      ]));
    },
    playStreamChunk: function (request) {
      var audio = request && request.audio;
      if (!audio || typeof audio.length !== 'number') return Promise.resolve({ ok: false, reason: 'error' });
      return Promise.resolve(call('playStreamChunk', [
        String((request && request.id) || ''),
        toBase64(audio)
      ]));
    },
    playStreamEnd: function (request) {
      return new Promise(function (resolve) {
        var id = String((request && request.id) || '');
        pendingPlay[id] = resolve;
        var result = call('playStreamEnd', [id]);
        if (!result || !result.ok) {
          delete pendingPlay[id];
          resolve(result || { ok: false, reason: 'error', error: 'audio playback failed' });
        }
      });
    },
    captureStart: function (request) {
      return Promise.resolve(call('captureStart', [
        String((request && request.mode) || 'voice'),
        String((request && request.lang) || '')
      ]));
    },
    captureStop: function () { return Promise.resolve(call('captureStop', [])); },
    captureCancel: function () { call('captureCancel', []); }
  };

  var desktop = window.aviaryDesktop || {};
  desktop.platform = desktop.platform || 'android';
  desktop.speech = speech;
  window.aviaryDesktop = desktop;
})();
"""
