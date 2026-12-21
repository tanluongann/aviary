// The browser's half of the local identity provider. Passkeys are created and asserted on Aviary's
// own origin, so 1Password saves them for this site; there is no external login page. The emailed
// six-digit code is the door that also works inside the desktop shell, where the OS passkey sheet
// is not available to an unsigned build.
import { createAuthClient } from "better-auth/react";
import { passkeyClient } from "@better-auth/passkey/client";
import { emailOTPClient } from "better-auth/client/plugins";

export const authClient = createAuthClient({
  baseURL: window.location.origin,
  plugins: [passkeyClient(), emailOTPClient()],
});
