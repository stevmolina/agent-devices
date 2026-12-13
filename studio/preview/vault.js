import { initialProfile } from "./initial-profile.js";
// Local vaults never send credentials or project data over the network.
const bytes = new TextEncoder();
const prefix = "agent-studio.v1.";
let current;
const random = (n) => crypto.getRandomValues(new Uint8Array(n));
function encode(buffer) {
  const data = new Uint8Array(buffer);
  let result = "";
  for (let i = 0; i < data.length; i += 8192)
    result += String.fromCharCode(...data.subarray(i, i + 8192));
  return btoa(result);
}
const decode = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function read(id, key, retain = true, raw = localStorage.getItem(id)) {
  const { salt, iv, body } = JSON.parse(raw);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: decode(iv), additionalData: bytes.encode(id) },
    key,
    decode(body),
  );
  if (retain) current = { id, key, salt, raw };
  return JSON.parse(new TextDecoder().decode(plain));
}
export async function save(state) {
  const { id, key, salt, raw } = current;
  const iv = random(12);
  const body = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: bytes.encode(id) },
    key,
    bytes.encode(JSON.stringify(state)),
  );
  if (localStorage.getItem(id) !== raw)
    throw Error("Project changed in another tab. Reload before editing.");
  const value = JSON.stringify({ iv: encode(iv), body: encode(body), salt });
  localStorage.setItem(id, value);
  current.raw = value;
}
export async function unlock(email, password, initial, retain = true) {
  const id = prefix + email.trim().toLowerCase();
  const raw = localStorage.getItem(id);
  if (initial && raw)
    throw Error("This profile already exists in this browser.");
  // Only try the encrypted starter on first sign-in. AES-GCM binds both
  // the normalized email (additional data) and the password to this record.
  const starter = !initial && raw === null;
  const salt = raw
    ? JSON.parse(raw).salt
    : starter
      ? initialProfile.salt
      : encode(random(16));
  const base = await crypto.subtle.importKey(
    "raw",
    bytes.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: decode(salt), iterations: 600000 },
    base,
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"],
  );
  let state;
  if (initial) {
    current = { id, key, salt, raw };
    state = initial;
    await save(state);
  } else {
    try {
      state = await read(
        id,
        key,
        retain,
        starter ? JSON.stringify(initialProfile) : raw,
      );
    } catch {
      throw Error("Check your email and password or create a local profile.");
    }
    if (starter && retain) {
      // Save only after successful authentication and check for another
      // tab creating the same profile while the key was being derived.
      current.raw = null;
      await save(state);
    }
  }
  if (retain)
    sessionStorage.setItem(
      "studio.ticket",
      JSON.stringify({
        id,
        expires: Date.now() + 8 * 3600000,
        key: encode(await crypto.subtle.exportKey("raw", key)),
      }),
    );
  return state;
}
export async function restore() {
  const saved = JSON.parse(sessionStorage.getItem("studio.ticket") || "null");
  if (!saved) return;
  if (saved.expires <= Date.now()) return signOut();
  const key = await crypto.subtle.importKey(
    "raw",
    decode(saved.key),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
  return read(saved.id, key);
}
export function signOut() {
  current = null;
  sessionStorage.removeItem("studio.ticket");
}
