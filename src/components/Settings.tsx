// The person and their preferences, on one page: who they are and how they sign in, the look they
// chose, which agents the rail shows, and (for an admin) the door to the separated administration
// console. The page is the chat's shape — a full-width band and a scrolling body — so it reads as a
// place, not a dialog.
// Nothing here is authoritative data (SPEC §6): the bridge stores the preferences per user, this
// browser caches them. The agent's own colour is a per-conversation control on the content home tab.

import { useEffect, useState } from "react";
import { browserSupportsWebAuthn, WebAuthnAbortService } from "@simplewebauthn/browser";
import type { Agent, Me } from "../types";
import { readSpeechLanguage, readSpeechVoiceId, writeSpeechLanguage, writeSpeechVoiceId, type TypeScale } from "../lib/prefs";
import { resolveAvatar, type Scheme } from "../lib/theme";
import { Avatar } from "../ui/Avatar";
import { Icon } from "../ui/Icon";
import { Button, IconButton } from "../ui/primitives";
import { SectionHeader } from "../ui/SectionHeader";
import { ColorPicker } from "../ui/ColorPicker";
import { Switch, SwitchRow } from "../ui/Switch";
import { InlineNotice } from "../ui/Feedback";
import { authClient } from "../lib/authClient";
import { desktopBridge } from "../lib/desktop";
import { useSpeechCatalog } from "../lib/speech";
import { platformLabel, type NativeDevice } from "../lib/devices";
const SCALES: { key: TypeScale; label: string }[] = [
  { key: "sm", label: "small" },
  { key: "md", label: "medium" },
  { key: "lg", label: "large" },
];
const SCHEMES: { key: "system" | Scheme; label: string }[] = [
  { key: "system", label: "system" },
  { key: "light", label: "light" },
  { key: "dark", label: "dark" },
];

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="settings-row">
      <span className="settings-label">{label}</span>
      <div className="settings-choices">{children}</div>
    </div>
  );
}

/** A VAPID key is base64url in the manifest and bytes to the browser. */
function applicationServerKey(value: string): Uint8Array {
  const padded = value.padEnd(value.length + ((4 - (value.length % 4)) % 4), "=").replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded);
  return Uint8Array.from(raw, (character) => character.charCodeAt(0));
}

/**
 * Native apps signed in through device approval. The bridge lists them per person and a revoke
 * invalidates the bearer (and closes its live event streams) immediately.
 */
function DevicesSection() {
  const [devices, setDevices] = useState<NativeDevice[]>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [notice, setNotice] = useState<string>();

  useEffect(() => {
    let live = true;
    void fetch("/api/me/devices", { headers: { accept: "application/json" } })
      .then(async (response) => {
        const body = (await response.json().catch(() => ({}))) as { devices?: NativeDevice[]; error?: string };
        if (!response.ok) throw new Error(body.error || "could not load devices");
        if (live) setDevices(Array.isArray(body.devices) ? body.devices : []);
      })
      .catch((cause) => {
        if (!live) return;
        setDevices([]);
        setError(String((cause as Error)?.message ?? cause));
      });
    return () => {
      live = false;
    };
  }, []);

  const revoke = async (device: NativeDevice) => {
    setBusy(device.id);
    setError(undefined);
    setNotice(undefined);
    try {
      const response = await fetch(`/api/me/devices/${encodeURIComponent(device.id)}`, { method: "DELETE" });
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(body.error || "could not revoke this device");
      setDevices((current) => current?.filter((entry) => entry.id !== device.id));
      setNotice(`${device.name} was signed out.`);
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    } finally {
      setBusy(undefined);
    }
  };

  const when = (iso: string) => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime())
      ? iso
      : date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  };

  return (
    <section className="settings-section" aria-label="devices">
      <SectionHeader icon="window">devices</SectionHeader>
      <p className="settings-hint">
        Native Aviary apps signed in through device approval appear here. Revoking signs that device out.
      </p>
      {devices === undefined ? (
        <p className="settings-hint" role="status">loading devices…</p>
      ) : devices.length ? (
        <ul className="settings-device-list list-card">
          {devices.map((device) => (
            <li key={device.id} className="settings-device-row">
              <span className="settings-device-main">
                <span className="settings-device-name">
                  {device.name}
                  {device.current && <span className="settings-device-current">this device</span>}
                </span>
                <span className="settings-device-meta">
                  {platformLabel(device.platform)} · added {when(device.createdAt)}
                  {device.lastSeenAt ? ` · last seen ${when(device.lastSeenAt)}` : ""}
                </span>
              </span>
              <button
                type="button"
                className="settings-device-revoke"
                onClick={() => void revoke(device)}
                disabled={busy === device.id}
                aria-label={`revoke ${device.name}`}
                data-testid={`device-revoke-${device.id}`}
              >
                {busy === device.id ? "revoking…" : "revoke"}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="settings-hint" data-testid="settings-devices-empty">no native devices are signed in</p>
      )}
      {notice && <InlineNotice tone="info">{notice}</InlineNotice>}
      {error && <InlineNotice tone="danger">{error}</InlineNotice>}
    </section>
  );
}

/**
 * Web Push for the installed/background app. The bridge stores one subscription per device and gates
 * notices by the person's grants; the service worker suppresses a notice when Aviary is already in
 * front. The desktop shell has its own native notifications, so it skips this.
 */
function NotificationsSection({ inDesktop }: { inDesktop: boolean }) {
  const supported =
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window;
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  useEffect(() => {
    if (inDesktop || !supported) return;
    let live = true;
    void navigator.serviceWorker
      .getRegistration()
      .then(async (registration) => {
        if (!registration) return;
        const subscription = await registration.pushManager.getSubscription();
        if (live) setSubscribed(Boolean(subscription));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [inDesktop, supported]);

  const enable = async () => {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") throw new Error("Notifications are blocked for Aviary in this browser.");
      const registration = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Open the installed Aviary app to enable notifications.")), 4000),
        ),
      ]);
      const keyResponse = await fetch("/api/push/key", { headers: { accept: "application/json" } });
      if (!keyResponse.ok) throw new Error("This bridge does not send notifications yet.");
      const { key } = (await keyResponse.json()) as { key: string };
      const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: applicationServerKey(key) as BufferSource,
        }));
      const saved = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(subscription.toJSON()),
      });
      if (!saved.ok) throw new Error("The bridge refused this device's push subscription.");
      setSubscribed(true);
      setNotice("Notifications are on for this device.");
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        const endpoint = subscription.endpoint;
        await subscription.unsubscribe();
        await fetch("/api/push/unsubscribe", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ endpoint }),
        });
      }
      setSubscribed(false);
      setNotice("Notifications are off for this device.");
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const response = await fetch("/api/push/test", { method: "POST" });
      const result = (await response.json().catch(() => ({}))) as { sent?: number; error?: string };
      if (!response.ok) throw new Error(result.error || "The test notification could not be sent.");
      if (!result.sent) throw new Error("No device is subscribed yet.");
      setNotice("A test notification was sent.");
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="settings-section" aria-label="notifications">
      <SectionHeader icon="bell">notifications</SectionHeader>
      {inDesktop ? (
        <p className="settings-hint">The desktop app sends its own notifications while Aviary is in the background.</p>
      ) : !supported ? (
        <p className="settings-hint">This browser does not support notifications from Aviary.</p>
      ) : (
        <>
          <p className="settings-hint">
            {subscribed
              ? "This device gets a notification when an agent replies, finishes a task, or needs you — even when Aviary is closed."
              : "Get a notification on this device when an agent replies, finishes a task, or needs you, even when Aviary is closed."}
          </p>
          <div className="settings-admin-actions">
            {subscribed ? (
              <Button onClick={() => void disable()} disabled={busy} testId="push-disable">
                turn off notifications
              </Button>
            ) : (
              <Button onClick={() => void enable()} disabled={busy} testId="push-enable">
                enable notifications
              </Button>
            )}
            {subscribed && (
              <Button onClick={() => void test()} disabled={busy} testId="push-test">
                send test
              </Button>
            )}
          </div>
          {notice && <InlineNotice tone="info">{notice}</InlineNotice>}
          {error && <InlineNotice tone="danger">{error}</InlineNotice>}
        </>
      )}
    </section>
  );
}

export function Settings({
  me,
  controlPlaneUrl,
  onOpenAdmin,
  agents = [],
  hiddenAgents = [],
  onAgentVisible,
  schemeChoice,
  onScheme,
  typeScale,
  onTypeScale,
  accentHue,
  onAccentHue,
  privacyMode = "private",
  onPrivacyMode,
  onClose,
}: {
  /** the signed-in human, the way they authenticated, and whether passkeys are configured */
  me: Me;
  /** a deployment link, present only when the host configures one */
  controlPlaneUrl?: string;
  /** the separated administration console: communication, people and agent enrollment */
  onOpenAdmin?: () => void;
  agents?: Agent[];
  hiddenAgents?: string[];
  onAgentVisible?: (id: string, visible: boolean) => void;
  schemeChoice: "dark" | "light" | null;
  onScheme: (choice: "dark" | "light" | null) => void;
  typeScale: TypeScale;
  onTypeScale: (scale: TypeScale) => void;
  accentHue: number | undefined;
  onAccentHue: (hue: number | undefined) => void;
  /** public hides sessions tagged NSFW / intimate (or overridden sensitive) */
  privacyMode?: "private" | "public";
  onPrivacyMode?: (mode: "private" | "public") => void;
  onClose: () => void;
}) {
  const user = me.user;
  // The shell has no platform-passkey wiring yet; a browser at the same bridge owns that ceremony.
  const inDesktop = Boolean(desktopBridge());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const { catalog: speechCatalog } = useSpeechCatalog();
  const [speechVoice, setSpeechVoice] = useState(() => readSpeechVoiceId(user.id) ?? "");
  const chooseSpeechVoice = (value: string) => {
    setSpeechVoice(value);
    writeSpeechVoiceId(value || undefined, user.id);
  };
  const [speechLanguage, setSpeechLanguage] = useState(() => readSpeechLanguage(user.id) ?? "");
  const chooseSpeechLanguage = (value: string) => {
    setSpeechLanguage(value);
    writeSpeechLanguage(value || undefined, user.id);
  };

  /** Ask the local provider to create a passkey on this origin; 1Password saves it. */
  const addPasskey = async () => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    let timer: number | undefined;
    try {
      if (me.auth === "better") {
        if (inDesktop) {
          throw new Error(
            "the macOS app cannot create passkeys yet — open this site in Safari or Chrome and add it there",
          );
        }
        if (!browserSupportsWebAuthn()) {
          throw new Error("this browser cannot create a passkey — open Aviary in Safari or Chrome over HTTPS");
        }
        const result = await Promise.race([
          authClient.passkey.addPasskey({ name: "Aviary" }),
          new Promise<never>((_, reject) => {
            timer = window.setTimeout(() => {
              // A browser waiting on a prompt that never appears would otherwise leave the button
              // grey forever, and a second click would queue behind the first ceremony.
              WebAuthnAbortService.cancelCeremony();
              reject(
                new Error(
                  "no passkey prompt appeared — make sure your password manager is unlocked, or open Aviary in Safari or Chrome",
                ),
              );
            }, 60_000);
          }),
        ]);
        if (result.error) throw new Error(result.error.message || "could not add the passkey");
        setNotice("passkey added — sign out and use it next time");
        return;
      }
      const response = await fetch("/api/me/passkey-link", { method: "POST" });
      const body = (await response.json().catch(() => ({}))) as { link?: string; error?: string };
      if (!response.ok || typeof body.link !== "string") {
        throw new Error(body.error || "could not create a passkey link");
      }
      window.location.assign(body.link);
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    } finally {
      if (timer !== undefined) window.clearTimeout(timer);
      setBusy(false);
    }
  };

  const signOut = async () => {
    try {
      if (me.auth === "better") await authClient.signOut();
      else await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      window.location.reload();
    }
  };

  return (
    <section className="settings" aria-label="settings" data-testid="settings">
      <header className="settings-head">
        <h2>settings</h2>
        <IconButton
          icon="close"
          label="close settings"
          size={28}
          iconSize={16}
          onClick={onClose}
          testId="settings-close"
          className="settings-close"
        />
      </header>

      <div className="settings-body">
        <div className="settings-column">
        <section className="settings-account" aria-label="account">
          <Avatar name={user.name} seed={user.id} image={user.avatar} />
          <div className="settings-user">
            <span className="settings-user-name">{user.name}</span>
            {user.email && <span className="settings-user-email">{user.email}</span>}
            <span className="settings-user-role">
              {user.role} ·{" "}
              {me.auth === "better"
                ? "signed in locally"
                : me.auth === "oidc"
                  ? "signed in with the identity provider"
                  : "the development door"}
            </span>
          </div>
          {user.role === "admin" && controlPlaneUrl && (
            <a className="settings-link" href={controlPlaneUrl} target="_blank" rel="noreferrer">
              control plane
              <Icon name="external" size={13} />
            </a>
          )}
          <a
            className="settings-link"
            href="/downloads.html"
            target="_blank"
            rel="noreferrer"
            title="Download the Android APK and macOS DMG"
            data-testid="downloads-link"
          >
            <Icon name="download" size={14} />
            download apps
            <span className="settings-link-meta">APK · DMG</span>
            <Icon name="external" size={13} />
          </a>
        </section>

        {user.role === "admin" && onOpenAdmin && (
          <section className="settings-section" aria-label="administration">
            <SectionHeader icon="settings">administration</SectionHeader>
            <p className="settings-hint">
              the overview, agents and onboarding, users, and the access &amp; interests matrix live on
              their own browser page.
            </p>
            <div className="settings-admin-actions">
              <Button onClick={onOpenAdmin} testId="open-admin">
                <Icon name="external" size={14} />
                open administration console
              </Button>
            </div>
          </section>
        )}

        <section className="settings-section" aria-label="sign-in">
          <SectionHeader icon="key">sign-in</SectionHeader>
          {me.passkeys ? (
            <>
              <p className="settings-hint">
                {me.auth === "better"
                  ? inDesktop
                    ? "passkeys are created in a browser for now: open this site in Safari or Chrome to add one."
                    : "add a passkey to sign in without a link. 1Password will save it for this site. If no prompt appears, open Aviary in Safari or Chrome."
                  : "add a passkey to sign in without a password. 1Password will offer to save it; return to Aviary when the identity provider confirms."}
              </p>
              <Button onClick={() => void addPasskey()} disabled={busy} testId="add-passkey">
                add a passkey
              </Button>
              {busy && me.auth === "better" && (
                <p className="settings-hint" role="status" data-testid="passkey-waiting">
                  waiting for your passkey… complete the prompt from your browser or password manager.
                </p>
              )}
              {notice && <InlineNotice tone="info">{notice}</InlineNotice>}
            </>
          ) : (
            <p className="settings-hint">passkey setup is not configured on this deployment.</p>
          )}
          {error && <InlineNotice tone="danger">{error}</InlineNotice>}
        </section>

        {(me.auth === "better" || me.auth === "oidc") && (
          <section className="settings-section" aria-label="session">
            <SectionHeader icon="lock">session</SectionHeader>
            <p className="settings-hint">
              Signing out ends this browser's session; your passkey stays saved in 1Password.
            </p>
            <Button onClick={() => void signOut()} testId="settings-sign-out">
              sign out
            </Button>
          </section>
        )}

        <DevicesSection />

        <NotificationsSection inDesktop={inDesktop} />
        </div>

        <div className="settings-column">
        <section className="settings-section" aria-label="appearance">
          <SectionHeader icon="palette">appearance</SectionHeader>
          <div className="list-card">
          <Row label="theme">
            {SCHEMES.map((option) => {
              const value = option.key === "system" ? null : option.key;
              const on = schemeChoice === value;
              return (
                <button
                  key={option.key}
                  type="button"
                  className={`choice ${on ? "is-on" : ""}`}
                  aria-pressed={on}
                  onClick={() => onScheme(value)}
                  data-testid={`scheme-${option.key}`}
                >
                  {option.label}
                </button>
              );
            })}
          </Row>
          <Row label="text size">
            {SCALES.map((option) => (
              <button
                key={option.key}
                type="button"
                className={`choice ${typeScale === option.key ? "is-on" : ""}`}
                aria-pressed={typeScale === option.key}
                onClick={() => onTypeScale(option.key)}
                data-testid={`scale-${option.key}`}
              >
                {option.label}
              </button>
            ))}
          </Row>
          <Row label="accent">
            <ColorPicker
              value={accentHue}
              onPick={(hue) => onAccentHue(hue)}
              reset={{
                label: "default",
                active: accentHue === undefined,
                testId: "accent-default",
                onSelect: () => onAccentHue(undefined),
              }}
              testIdPrefix="accent"
              groupLabel="accent colour"
            />
          </Row>
          </div>
          <p className="settings-note">
            the accent is the app's own colour (live, main, send). a conversation's colour is set from the
            home tab of its content panel, per session.
          </p>
        </section>

        <section className="settings-section" aria-label="voice">
          <SectionHeader icon="mic">voice</SectionHeader>
          <div className="list-card">
          <Row label="read aloud">
            <select
              className="settings-select"
              aria-label="read aloud voice"
              value={speechVoice}
              onChange={(event) => chooseSpeechVoice(event.target.value)}
              data-testid="speech-voice"
              disabled={!speechCatalog}
            >
              <option value="">automatic</option>
              <option value="system">system voice</option>
              {speechCatalog?.voices.map((voice) => (
                <option key={voice.id} value={voice.id}>
                  {voice.name}
                </option>
              ))}
              {speechVoice &&
                speechVoice !== "system" &&
                speechCatalog &&
                !speechCatalog.voices.some((voice) => voice.id === speechVoice) && (
                  <option value={speechVoice}>{speechVoice} (unavailable)</option>
                )}
            </select>
          </Row>
          <Row label="recognition">
            <select
              className="settings-select"
              aria-label="speech recognition language"
              value={speechLanguage}
              onChange={(event) => chooseSpeechLanguage(event.target.value)}
              data-testid="speech-language"
            >
              <option value="">automatic (system language)</option>
              <option value="en-US">English (US)</option>
              <option value="en-GB">English (UK)</option>
              <option value="zh-CN">中文（普通话）</option>
              <option value="zh-HK">中文（粵語）</option>
              <option value="zh-TW">中文（台灣）</option>
              <option value="ja-JP">日本語</option>
              <option value="ko-KR">한국어</option>
              <option value="fr-FR">Français</option>
              <option value="de-DE">Deutsch</option>
              <option value="es-ES">Español</option>
              <option value="it-IT">Italiano</option>
              <option value="pt-BR">Português (Brasil)</option>
            </select>
          </Row>
          </div>
          <p className="settings-hint">
            {!speechCatalog
              ? "checking the bridge for read-aloud voices…"
              : speechCatalog.enabled
                ? "ElevenLabs voices are generated in the cloud only when you press read aloud on a reply. Automatic picks the ElevenLabs default; system voice uses this device's own voices."
                : "ElevenLabs is not configured on this bridge; read aloud uses this device's system voices."}
          </p>
          <p className="settings-hint">
            on the Mac app, speaking while a reply is being read stops the reading and turns your words
            into the next message. macOS asks for Microphone and Speech Recognition permission for
            Aviary Speech the first time.
          </p>
        </section>

        <section className="settings-section" aria-label="agents in the left panel">
          <SectionHeader icon="sidebar">agents in the left panel</SectionHeader>
          <p className="settings-hint">Hidden agents stay reachable with ⌘K and from their overview.</p>
          {agents.length ? (
            <ul className="settings-agent-list list-card">
              {agents.map((agent) => {
                const visible = !hiddenAgents.includes(agent.id);
                const avatar = resolveAvatar(agent);
                return (
                  <li key={agent.id} className="settings-agent-row">
                    <Avatar name={agent.name} seed={agent.id} hue={avatar.hue} initials={avatar.initials} image={avatar.image} />
                    <span className="settings-agent-name">{agent.name}</span>
                    <Switch
                      checked={visible}
                      onChange={(next) => onAgentVisible?.(agent.id, next)}
                      ariaLabel={`show ${agent.name} in the left panel`}
                      testId={`agent-visible-${agent.id}`}
                    />
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="settings-hint">no agents are configured</p>
          )}
        </section>

        <section className="settings-section settings-privacy" aria-label="privacy">
          <SwitchRow
            label="private mode"
            checked={privacyMode === "private"}
            onChange={(next) => onPrivacyMode?.(next ? "private" : "public")}
            ariaLabel="private mode"
            testId="privacy-private-mode"
          />
        </section>

        </div>
      </div>
    </section>
  );
}
