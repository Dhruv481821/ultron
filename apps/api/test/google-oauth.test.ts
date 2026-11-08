import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { SqliteEncryptedTokenVault } from '../src/security/token-vault.js';
import {
  GoogleOAuthService,
  LEAST_PRIVILEGE_SCOPES,
  GMAIL_READONLY_SCOPE,
  GMAIL_COMPOSE_SCOPE
} from '../src/auth/google-oauth.js';

describe('Phase 6b: Google OAuth 2.0 PKCE & Encrypted Token Vault', () => {
  function setupOAuthService() {
    const db = new DatabaseSync(':memory:');
    const secret = 'test-secret-key-32-chars-long!!';
    const vault = new SqliteEncryptedTokenVault(db, secret);
    const oauth = new GoogleOAuthService(
      {
        clientId: 'mock-client-id.apps.googleusercontent.com',
        clientSecret: 'mock-client-secret',
        redirectUri: 'http://localhost:5173/auth/callback'
      },
      vault
    );
    return { db, vault, oauth };
  }

  it('encrypts tokens with AES-256-GCM and retrieves them intact', async () => {
    const { vault } = setupOAuthService();

    await vault.saveTokens('google', {
      accessToken: 'ya29.mock-access-token',
      refreshToken: '1//mock-refresh-token',
      expiresAtMs: Date.now() + 3600_000,
      scopes: [GMAIL_READONLY_SCOPE, GMAIL_COMPOSE_SCOPE]
    });

    const loaded = await vault.loadTokens('google');
    expect(loaded).toBeTruthy();
    expect(loaded?.accessToken).toBe('ya29.mock-access-token');
    expect(loaded?.refreshToken).toBe('1//mock-refresh-token');
    expect(loaded?.scopes).toContain(GMAIL_READONLY_SCOPE);

    const connected = await vault.isConnected('google');
    expect(connected).toBe(true);

    const revoked = await vault.revokeTokens('google');
    expect(revoked).toBe(true);
    expect(await vault.loadTokens('google')).toBeNull();
  });

  it('generates PKCE authorization URL with S256 challenge', () => {
    const { oauth } = setupOAuthService();

    const result = oauth.generateAuthUrl();
    expect(result.url).toContain('https://accounts.google.com/o/oauth2/v2/auth');
    expect(result.url).toContain('code_challenge_method=S256');
    expect(result.url).toContain('access_type=offline');
    expect(result.codeVerifier.length).toBeGreaterThan(40);
    expect(result.state).toBeTruthy();

    for (const scope of LEAST_PRIVILEGE_SCOPES) {
      expect(result.url).toContain(encodeURIComponent(scope));
    }
  });

  it('exchanges code with matching state and saves tokens', async () => {
    const { oauth } = setupOAuthService();

    const { state } = oauth.generateAuthUrl();

    const exchangeResult = await oauth.exchangeCode('mock-auth-code', state, {
      access_token: 'mock-token-from-exchange',
      refresh_token: 'mock-refresh-from-exchange',
      expires_in: 3600
    });

    expect(exchangeResult.success).toBe(true);

    const status = await oauth.getStatus();
    expect(status.connected).toBe(true);
    expect(status.scopes).toEqual(LEAST_PRIVILEGE_SCOPES);

    // Verify state cannot be replayed (single-use)
    await expect(
      oauth.exchangeCode('mock-auth-code-2', state, {
        access_token: 'mock',
        expires_in: 3600
      })
    ).rejects.toThrow(/Invalid or expired OAuth state/);
  });

  it('connects a local mock / sandbox account instantly for offline testing', async () => {
    const { oauth } = setupOAuthService();

    const connectResult = await oauth.connectMock('developer@sandbox.local');
    expect(connectResult.success).toBe(true);
    expect(connectResult.email).toBe('developer@sandbox.local');

    const status = await oauth.getStatus();
    expect(status.connected).toBe(true);
    expect(status.isMock).toBe(true);
    expect(status.email).toBe('developer@sandbox.local');
    expect(status.scopes).toEqual(LEAST_PRIVILEGE_SCOPES);
  });
});
