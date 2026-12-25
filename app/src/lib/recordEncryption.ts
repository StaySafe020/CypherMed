const ALGORITHM = "AES-256-GCM" as const;
const KEY_REFERENCE = "browser-local-v1";
const KEY_STORAGE_PREFIX = "cyphermed-record-key:v1:";

export interface EncryptedRecordEnvelope {
  algorithm: typeof ALGORITHM;
  nonce: string;
  keyReference: typeof KEY_REFERENCE;
  encryptedPayload: string;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(value: string): ArrayBuffer {
  const decoded = atob(value);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index++) {
    bytes[index] = decoded.charCodeAt(index);
  }
  return bytes.buffer;
}

async function walletKey(walletAddress: string): Promise<CryptoKey> {
  const storageKey = `${KEY_STORAGE_PREFIX}${walletAddress}`;
  const stored = localStorage.getItem(storageKey);

  if (stored) {
    return crypto.subtle.importKey(
      "raw",
      fromBase64(stored),
      { name: "AES-GCM" },
      false,
      ["encrypt", "decrypt"]
    );
  }

  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"]
  );
  const rawKey = await crypto.subtle.exportKey("raw", key);
  localStorage.setItem(storageKey, toBase64(new Uint8Array(rawKey)));
  return crypto.subtle.importKey(
    "raw",
    rawKey,
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function encryptRecordContent(
  walletAddress: string,
  content: { title: string; description: string }
): Promise<EncryptedRecordEnvelope> {
  const key = await walletKey(walletAddress);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(content));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce },
    key,
    plaintext
  );

  return {
    algorithm: ALGORITHM,
    nonce: toBase64(nonce),
    keyReference: KEY_REFERENCE,
    encryptedPayload: toBase64(new Uint8Array(ciphertext)),
  };
}

export async function decryptRecordContent(
  walletAddress: string,
  envelope: EncryptedRecordEnvelope
): Promise<{ title: string; description: string }> {
  if (
    envelope.algorithm !== ALGORITHM ||
    envelope.keyReference !== KEY_REFERENCE
  ) {
    throw new Error("Unsupported record encryption envelope");
  }

  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(envelope.nonce) },
    await walletKey(walletAddress),
    fromBase64(envelope.encryptedPayload)
  );
  const content: unknown = JSON.parse(new TextDecoder().decode(plaintext));
  if (
    typeof content !== "object" ||
    content === null ||
    !("title" in content) ||
    !("description" in content) ||
    typeof content.title !== "string" ||
    typeof content.description !== "string"
  ) {
    throw new Error("Invalid encrypted record content");
  }
  return { title: content.title, description: content.description };
}
