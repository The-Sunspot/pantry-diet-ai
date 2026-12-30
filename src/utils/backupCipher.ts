const BACKUP_CIPHER_KEY = 'PantryDietAI_LocalVault_2026_KeySalt!#9';

export function encryptApiKeyForBackup(plainKey: string): string {
  const bytes = new TextEncoder().encode(plainKey);
  const keyBytes = new TextEncoder().encode(BACKUP_CIPHER_KEY);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    const k = keyBytes[i % keyBytes.length] ^ ((i * 31 + 17) & 0xff);
    const enc = bytes[i] ^ k;
    hex += enc.toString(16).padStart(2, '0');
  }
  return `enc_v1:${hex}`;
}

export function decryptApiKeyFromBackup(stored: string): string {
  if (!stored) return '';
  if (!stored.startsWith('enc_v1:')) {
    return stored;
  }
  const hex = stored.slice('enc_v1:'.length);
  if (hex.length % 2 !== 0) return '';
  const bytes = new Uint8Array(hex.length / 2);
  const keyBytes = new TextEncoder().encode(BACKUP_CIPHER_KEY);
  for (let i = 0; i < bytes.length; i++) {
    const encByte = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    const k = keyBytes[i % keyBytes.length] ^ ((i * 31 + 17) & 0xff);
    bytes[i] = encByte ^ k;
  }
  return new TextDecoder().decode(bytes);
}
