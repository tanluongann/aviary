// Web Push for installed phones and background browsers. The bridge owns the VAPID keypair and the
// per-person subscriptions; a push is a small JSON notice with a URL back into the app. The service
// worker decides whether a visible window is already showing the conversation before it interrupts.
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

// web-push is CommonJS; createRequire gives the real module under both Node ESM and Vitest.
const webpush = createRequire(import.meta.url)("web-push");

const MAX_SUBSCRIPTIONS = 10;

function readState(file) {
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function saveState(file, state) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  writeFileSync(temp, JSON.stringify(state, null, 2), { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
}

function cleanSubscription(value) {
  if (!value || typeof value !== "object") throw Object.assign(new Error("a push subscription needs an endpoint and keys"), { status: 400 });
  let endpoint;
  try {
    endpoint = new URL(String(value.endpoint ?? ""));
  } catch {
    throw Object.assign(new Error("the push endpoint is not a URL"), { status: 400 });
  }
  if (endpoint.protocol !== "https:" || endpoint.toString().length > 2048) {
    throw Object.assign(new Error("the push endpoint must be an https URL"), { status: 400 });
  }
  const keys = value.keys;
  if (
    !keys ||
    typeof keys.p256dh !== "string" ||
    typeof keys.auth !== "string" ||
    keys.p256dh.length < 16 ||
    keys.auth.length < 8 ||
    keys.p256dh.length > 256 ||
    keys.auth.length > 128
  ) {
    throw Object.assign(new Error("the push subscription has invalid keys"), { status: 400 });
  }
  return {
    endpoint: endpoint.toString(),
    expirationTime: Number.isFinite(Number(value.expirationTime)) ? Number(value.expirationTime) : null,
    keys: { p256dh: keys.p256dh, auth: keys.auth },
  };
}

/**
 * @param {object} [options]
 * @param {string} [options.file] subscriptions + VAPID state on disk
 * @param {string} [options.subject] VAPID contact
 * @param {Function} [options.send] injected transport for tests
 */
export function createPush({
  file = process.env.AVIARY_PUSH_FILE ?? join(process.cwd(), "data", "push.json"),
  subject = process.env.AVIARY_VAPID_SUBJECT ?? "mailto:admin@aviary.local",
  send = webpush.sendNotification,
  env = process.env,
  log = console,
} = {}) {
  const state = readState(file);
  const fromEnv = env.AVIARY_VAPID_PUBLIC_KEY?.trim() && env.AVIARY_VAPID_PRIVATE_KEY?.trim();
  let vapid = fromEnv
    ? { publicKey: env.AVIARY_VAPID_PUBLIC_KEY.trim(), privateKey: env.AVIARY_VAPID_PRIVATE_KEY.trim() }
    : state.vapid;
  let dirty = false;
  if (!vapid || typeof vapid.publicKey !== "string" || typeof vapid.privateKey !== "string") {
    const generated = webpush.generateVAPIDKeys();
    vapid = { publicKey: generated.publicKey, privateKey: generated.privateKey };
    state.vapid = vapid;
    dirty = true;
  }
  if (!state.subscriptions || typeof state.subscriptions !== "object") state.subscriptions = {};
  if (dirty) saveState(file, state);
  webpush.setVapidDetails(subject, vapid.publicKey, vapid.privateKey);

  const listOf = (principalId) => (Array.isArray(state.subscriptions[principalId]) ? state.subscriptions[principalId] : []);

  return {
    publicKey: vapid.publicKey,

    subscribe(principalId, raw) {
      const subscription = cleanSubscription(raw);
      const list = listOf(principalId).filter((entry) => entry.endpoint !== subscription.endpoint);
      list.unshift({ ...subscription, at: new Date().toISOString() });
      state.subscriptions[principalId] = list.slice(0, MAX_SUBSCRIPTIONS);
      saveState(file, state);
      return state.subscriptions[principalId].length;
    },

    unsubscribe(principalId, endpoint) {
      const target = String(endpoint ?? "");
      const list = listOf(principalId);
      const next = list.filter((entry) => entry.endpoint !== target);
      if (next.length !== list.length) {
        if (next.length) state.subscriptions[principalId] = next;
        else delete state.subscriptions[principalId];
        saveState(file, state);
      }
      return list.length - next.length;
    },

    subscriptionsFor(principalId) {
      return listOf(principalId);
    },

    async sendTo(principalId, payload) {
      const list = listOf(principalId);
      if (!list.length) return { sent: 0, removed: 0 };
      const body = JSON.stringify(payload);
      const options = { TTL: 900, urgency: payload?.urgency === "high" ? "high" : "normal" };
      let sent = 0;
      let removed = 0;
      const gone = new Set();
      for (const subscription of list) {
        try {
          await send(subscription, body, options);
          sent += 1;
        } catch (error) {
          // 404/410 mean the browser dropped the subscription; anything else is transient
          if (Number(error?.statusCode) === 404 || Number(error?.statusCode) === 410) gone.add(subscription.endpoint);
          else log.warn?.(`aviary: push failed — ${error?.message ?? error}`);
        }
      }
      if (gone.size) {
        const remaining = list.filter((entry) => !gone.has(entry.endpoint));
        if (remaining.length) state.subscriptions[principalId] = remaining;
        else delete state.subscriptions[principalId];
        removed = list.length - remaining.length;
        saveState(file, state);
      }
      return { sent, removed };
    },
  };
}
