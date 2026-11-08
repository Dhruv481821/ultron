import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export interface OAuthTokenData {
  accessToken: string;
  refreshToken?: string | undefined;
  expiresAtMs: number;
  scopes: string[];
}

export interface TokenVault {
  saveTokens(provider: string, data: OAuthTokenData): Promise<void>;
  loadTokens(provider: string): Promise<OAuthTokenData | null>;
  revokeTokens(provider: string): Promise<boolean>;
  isConnected(provider: string): Promise<boolean>;
}

export const OAUTH_TOKENS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS oauth_tokens (
  provider TEXT PRIMARY KEY,
  encrypted_data TEXT NOT NULL,
  iv TEXT NOT NULL,
  auth_tag TEXT NOT NULL,
  scopes TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

/**
 * SqliteEncryptedTokenVault:
 * AES-256-GCM authenticated encryption for OAuth credentials at rest.
 */
export class SqliteEncryptedTokenVault implements TokenVault {
  private readonly encryptionKey: Buffer;

  constructor(
    private readonly database: DatabaseSync,
    masterSecret: Buffer | string
  ) {
    // Ensure 32-byte key for AES-256-GCM
    if (Buffer.isBuffer(masterSecret) && masterSecret.length === 32) {
      this.encryptionKey = masterSecret;
    } else {
      const str = typeof masterSecret === 'string' ? masterSecret : masterSecret.toString('utf8');
      this.encryptionKey = Buffer.from(str.padEnd(32, '0').slice(0, 32), 'utf8');
    }

    this.database.exec(OAUTH_TOKENS_SCHEMA_SQL);
  }

  async saveTokens(provider: string, data: OAuthTokenData): Promise<void> {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.encryptionKey, iv);

    const plaintext = JSON.stringify(data);
    let ciphertext = cipher.update(plaintext, 'utf8', 'base64');
    ciphertext += cipher.final('base64');
    const authTag = cipher.getAuthTag().toString('base64');

    const stmt = this.database.prepare(`
      INSERT INTO oauth_tokens (provider, encrypted_data, iv, auth_tag, scopes, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider) DO UPDATE SET
        encrypted_data = excluded.encrypted_data,
        iv = excluded.iv,
        auth_tag = excluded.auth_tag,
        scopes = excluded.scopes,
        updated_at = excluded.updated_at
    `);

    stmt.run(
      provider,
      ciphertext,
      iv.toString('base64'),
      authTag,
      JSON.stringify(data.scopes),
      new Date().toISOString()
    );
  }

  async loadTokens(provider: string): Promise<OAuthTokenData | null> {
    const stmt = this.database.prepare(`
      SELECT encrypted_data, iv, auth_tag FROM oauth_tokens WHERE provider = ?
    `);

    const row = stmt.get(provider) as
      { encrypted_data: string; iv: string; auth_tag: string } | undefined;

    if (!row) {
      return null;
    }

    try {
      const iv = Buffer.from(row.iv, 'base64');
      const authTag = Buffer.from(row.auth_tag, 'base64');
      const decipher = createDecipheriv('aes-256-gcm', this.encryptionKey, iv);
      decipher.setAuthTag(authTag);

      let plaintext = decipher.update(row.encrypted_data, 'base64', 'utf8');
      plaintext += decipher.final('utf8');

      return JSON.parse(plaintext) as OAuthTokenData;
    } catch {
      // If decryption fails (e.g. tampering or bad key), fail closed
      return null;
    }
  }

  async revokeTokens(provider: string): Promise<boolean> {
    const stmt = this.database.prepare(`
      DELETE FROM oauth_tokens WHERE provider = ?
    `);
    const result = stmt.run(provider);
    return Number(result.changes) > 0;
  }

  async isConnected(provider: string): Promise<boolean> {
    const tokens = await this.loadTokens(provider);
    return tokens !== null;
  }
}
