import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// Format: v1:<iv b64>:<auth tag b64>:<ciphertext b64>
const VERSION = "v1";

function loadKey(keyB64 = process.env.TOKEN_ENCRYPTION_KEY): Buffer {
  if (!keyB64) throw new Error("TOKEN_ENCRYPTION_KEY is not set (generate with: openssl rand -base64 32)");
  const key = Buffer.from(keyB64, "base64");
  if (key.length !== 32) throw new Error("TOKEN_ENCRYPTION_KEY must be 32 bytes encoded in base64");
  return key;
}

export function encrypt(plaintext: string, keyB64?: string): string {
  const key = loadKey(keyB64);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64"), tag.toString("base64"), data.toString("base64")].join(":");
}

export function decrypt(payload: string, keyB64?: string): string {
  const [version, iv, tag, data] = payload.split(":");
  if (version !== VERSION || !iv || !tag || !data) throw new Error("Unsupported encrypted payload format");
  const decipher = createDecipheriv("aes-256-gcm", loadKey(keyB64), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}
