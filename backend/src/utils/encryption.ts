import crypto from "crypto";

/**
 * Hashes ciphertext bytes for integrity checks. Encryption and decryption belong
 * in a trusted client; this backend must never handle record keys or plaintext.
 */
export function hashData(data: string | Buffer): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}
