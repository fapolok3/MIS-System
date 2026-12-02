import QRCode from 'qrcode';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/**
 * Generates a cryptographically random Base32 TOTP secret (160 bits / 32 chars).
 * Compatible with Google Authenticator, Microsoft Authenticator, Authy, etc.
 */
export function generateTotpSecret(byteLength: number = 20): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);

  let bits = 0;
  let value = 0;
  let output = '';

  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }

  return output;
}

/**
 * Formats a Base32 secret into 4-character groups for easy manual entry.
 */
export function formatTotpSecretForDisplay(secret: string): string {
  const clean = secret.replace(/[^A-Za-z2-7]/g, '').toUpperCase();
  return clean.match(/.{1,4}/g)?.join(' ') || clean;
}

/**
 * Decodes an RFC 4648 Base32 string into raw bytes.
 */
export function base32ToBytes(secret: string): Uint8Array {
  const clean = secret.toUpperCase().replace(/[\s\-=]/g, '');
  if (!clean) {
    throw new Error('Empty TOTP secret');
  }

  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) {
      throw new Error('Invalid Base32 character in TOTP secret');
    }
    value = (value << 5) | idx;
    bits += 5;

    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return new Uint8Array(bytes);
}

/**
 * Generates a 6-digit RFC 6238 TOTP code using HMAC-SHA1 via Web Crypto API.
 */
export async function generateTotpCode(
  secret: string,
  timeStepOffset: number = 0,
  periodSeconds: number = 30
): Promise<string> {
  const keyBytes = base32ToBytes(secret);
  const counter = Math.floor(Date.now() / 1000 / periodSeconds) + timeStepOffset;

  const counterBytes = new Uint8Array(8);
  const high = Math.floor(counter / 0x100000000);
  const low = counter >>> 0;
  counterBytes[0] = (high >>> 24) & 0xff;
  counterBytes[1] = (high >>> 16) & 0xff;
  counterBytes[2] = (high >>> 8) & 0xff;
  counterBytes[3] = high & 0xff;
  counterBytes[4] = (low >>> 24) & 0xff;
  counterBytes[5] = (low >>> 16) & 0xff;
  counterBytes[6] = (low >>> 8) & 0xff;
  counterBytes[7] = low & 0xff;

  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes.buffer as ArrayBuffer,
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign('HMAC', cryptoKey, counterBytes);
  const hmac = new Uint8Array(signature);

  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const otp = binary % 1_000_000;
  return otp.toString().padStart(6, '0');
}

function timingSafeEqualString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Verifies a 6-digit Google Authenticator code against a Base32 secret.
 * Allows +/- 1 step (30s) window for minor clock drift.
 */
export async function verifyTotpCode(
  secret: string,
  userToken: string,
  windowSteps: number = 1
): Promise<boolean> {
  const sanitized = userToken.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(sanitized)) return false;
  if (!secret || !secret.trim()) return false;

  try {
    for (let offset = -windowSteps; offset <= windowSteps; offset++) {
      const expected = await generateTotpCode(secret, offset);
      if (timingSafeEqualString(expected, sanitized)) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Builds standard otpauth:// URI recognized by Google Authenticator.
 */
export function buildOtpAuthUri(params: {
  secret: string;
  accountEmail: string;
  issuer: string;
}): string {
  const cleanSecret = params.secret.replace(/[^A-Za-z2-7]/g, '').toUpperCase();
  const issuer = (params.issuer || 'BBL DM System').trim();
  const account = (params.accountEmail || 'admin').trim();
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  return `otpauth://totp/${label}?secret=${cleanSecret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

/**
 * Generates a crisp QR code image data URL completely offline in the browser.
 */
export async function generateTotpQrDataUrl(otpAuthUri: string): Promise<string> {
  return QRCode.toDataURL(otpAuthUri, {
    width: 220,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  });
}
