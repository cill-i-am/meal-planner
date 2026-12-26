/** Browser-native WebAuthn for the account gateway. */
export const passkeyAction = (register: boolean, nonce: string) => `
<button type="button" id="passkey">${register ? "Create passkey" : "Sign in with a passkey"}</button>
<p id="passkey-status" role="status" aria-live="polite"></p>
<script nonce="${nonce}" type="module">
const register = ${register};
const button = document.getElementById("passkey");
const status = document.getElementById("passkey-status");
const proof = register ? location.hash.slice(1) : "";
if (proof) history.replaceState(null, "", location.pathname + location.search);
const supported = window.PublicKeyCredential &&
  PublicKeyCredential.parseCreationOptionsFromJSON &&
  PublicKeyCredential.parseRequestOptionsFromJSON &&
  PublicKeyCredential.prototype.toJSON;
const request = async (path, init) => {
  const response = await fetch("/api/auth/passkey/" + path, {
    ...init, cache: "no-store", mode: "same-origin", redirect: "error"
  });
  if (!response.ok) throw new Error("Cannot finish");
  return response.json();
};
const owner = document.querySelector("main").dataset.owner;
if (!supported) {
  button.disabled = true;
  status.textContent = "Use an up-to-date browser on a device with a screen lock to use passkeys.";
} else if (register && owner && proof) {
  button.disabled = true;
  status.textContent = "You are already signed in. Open the link in a signed-out browser.";
} else if (register && !owner && !proof) {
  button.disabled = true;
  status.textContent = "Sign in again or open your setup link to continue.";
}
button.addEventListener("click", async () => {
  button.disabled = true;
  status.textContent = "Follow the prompt on your device.";
  try {
    const headers = {};
    if (proof) headers["x-meal-planner-enrollment"] = proof;
    if (owner) headers["x-meal-planner-user"] = owner;
    const options = await request(register ? "generate-register-options" : "generate-authenticate-options", {headers});
    const credential = register
      ? await navigator.credentials.create({publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options)})
      : await navigator.credentials.get({publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options)});
    if (!credential) throw new DOMException("Cancelled", "NotAllowedError");
    await request(register ? "verify-registration" : "verify-authentication", {
      method: "POST",
      headers: {"content-type": "application/json", ...(owner ? {"x-meal-planner-user":owner} : {})},
      body: JSON.stringify({response: credential.toJSON(), createSession: register && Boolean(proof)})
    });
    if (new URLSearchParams(location.search).has("sig")) {
      location.assign("/oauth/consent" + location.search);
      return;
    }
    button.hidden = true;
    status.textContent = register
      ? "Your passkey is ready. Return to your connected app."
      : "You’re signed in. Return to your connected app.";
    document.querySelector("details")?.remove();
  } catch (error) {
    status.textContent = error.name === "NotAllowedError"
      ? "Verification was cancelled or unavailable. You can try again."
      : register ? "Couldn’t create a passkey. Sign in again or request a new invitation link."
                 : "Couldn’t sign in. Try your passkey again or use your existing password.";
  } finally {
    button.disabled = false;
  }
});
</script>`;

export const accountStyle = `
* { box-sizing: border-box }
body { margin: 0; background: #f7f8f3; color: #1b3028; font: 1rem/1.5 system-ui, sans-serif }
main { width: min(28rem, 92%); margin: clamp(2rem, 12vh, 7rem) auto; padding: clamp(1.25rem, 5vw, 2rem); background: white; border: 1px solid #dfe5da; border-radius: 1rem; overflow-wrap: anywhere }
h1 { margin: .25rem 0 1.2rem; font-size: 1.65rem; line-height: 1.18 }
small { color: #38644d; font-weight: 650 }
a, summary { color: #205a43; text-underline-offset: .18em }
label { font-weight: 520 }
input, button { display: block; width: 100%; padding: .75rem; border-radius: .55rem; font: inherit }
input { color: inherit; margin-top: .25rem; border: 1px solid #87978b }
button { border: 0; background: #18543d; color: white; font-weight: 620; margin: .5rem 0 }
button:disabled { opacity: .63 }
button:not(:disabled), summary { cursor: pointer }
summary { padding: .5rem 0 }
:focus-visible { outline: 3px solid #a34a15; outline-offset: 3px }
[hidden], p:empty { display: none }
`;
