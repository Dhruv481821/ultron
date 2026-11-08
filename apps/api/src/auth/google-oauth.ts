import { createHash, randomBytes } from 'node:crypto';
import type { TokenVault } from '../security/token-vault.js';

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface AuthUrlResult {
  url: string;
  state: string;
  codeVerifier: string;
}

export const GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
export const GMAIL_COMPOSE_SCOPE = 'https://www.googleapis.com/auth/gmail.compose';
export const CALENDAR_READONLY_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';
export const CALENDAR_EVENTS_SCOPE = 'https://www.googleapis.com/auth/calendar.events';

export const LEAST_PRIVILEGE_SCOPES = [
  GMAIL_READONLY_SCOPE,
  GMAIL_COMPOSE_SCOPE,
  CALENDAR_READONLY_SCOPE,
  CALENDAR_EVENTS_SCOPE
];

/**
 * GoogleOAuthService (Phase 6b & Phase 7):
 * Implements standard OAuth 2.0 PKCE flow (RFC 7636) for Google Workspace APIs.
 */
export class GoogleOAuthService {
  private readonly pendingStates = new Map<string, { codeVerifier: string; createdAtMs: number }>();

  constructor(
    private readonly config: GoogleOAuthConfig,
    private readonly tokenVault: TokenVault
  ) {}

  /**
   * Generate an authorization URL with S256 PKCE challenge.
   */
  generateAuthUrl(): AuthUrlResult {
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    const state = randomBytes(16).toString('hex');

    // Store state with 10-minute expiry
    this.pendingStates.set(state, { codeVerifier, createdAtMs: Date.now() });

    const params = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      response_type: 'code',
      scope: LEAST_PRIVILEGE_SCOPES.join(' '),
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state,
      access_type: 'offline',
      prompt: 'consent'
    });

    return {
      url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
      state,
      codeVerifier
    };
  }

  /**
   * Exchange the authorization code for tokens and store them securely in the vault.
   */
  async exchangeCode(
    code: string,
    state: string,
    mockTokenResponse?: { access_token: string; refresh_token?: string; expires_in: number }
  ): Promise<{ success: boolean; scopes: string[] }> {
    const stored = this.pendingStates.get(state);
    if (!stored) {
      throw new Error('Invalid or expired OAuth state parameter.');
    }

    // Single-use state
    this.pendingStates.delete(state);

    if (Date.now() - stored.createdAtMs > 10 * 60 * 1000) {
      throw new Error('OAuth state parameter has expired.');
    }

    let tokenData: { access_token: string; refresh_token?: string; expires_in: number };

    if (mockTokenResponse) {
      tokenData = mockTokenResponse;
    } else {
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({
          client_id: this.config.clientId,
          client_secret: this.config.clientSecret,
          code,
          code_verifier: stored.codeVerifier,
          grant_type: 'authorization_code',
          redirect_uri: this.config.redirectUri
        }).toString()
      });

      if (!tokenRes.ok) {
        const errorText = await tokenRes.text();
        throw new Error(`Token exchange failed: ${tokenRes.status} ${errorText}`);
      }

      tokenData = (await tokenRes.json()) as {
        access_token: string;
        refresh_token?: string;
        expires_in: number;
      };
    }

    await this.tokenVault.saveTokens('google', {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      expiresAtMs: Date.now() + tokenData.expires_in * 1000,
      scopes: LEAST_PRIVILEGE_SCOPES
    });

    return {
      success: true,
      scopes: LEAST_PRIVILEGE_SCOPES
    };
  }

  /**
   * Connect a local mock / sandbox account for offline evaluation without Google Cloud credentials.
   */
  async connectMock(
    email = 'developer@sandbox.local'
  ): Promise<{ success: boolean; scopes: string[]; email: string }> {
    await this.tokenVault.saveTokens('google', {
      accessToken: 'mock-access-token-' + randomBytes(16).toString('hex'),
      refreshToken: 'mock-refresh-token-' + randomBytes(16).toString('hex'),
      expiresAtMs: Date.now() + 30 * 24 * 3600 * 1000,
      scopes: LEAST_PRIVILEGE_SCOPES
    });

    return {
      success: true,
      scopes: LEAST_PRIVILEGE_SCOPES,
      email
    };
  }

  async isConnected(): Promise<boolean> {
    return await this.tokenVault.isConnected('google');
  }

  /**
   * Returns a valid access token, refreshing it automatically if expired or expiring soon.
   */
  async getValidAccessToken(): Promise<string | null> {
    const tokens = await this.tokenVault.loadTokens('google');
    if (!tokens) return null;
    if (tokens.accessToken.startsWith('mock-')) return tokens.accessToken;

    // Refresh if expires within 2 minutes and refresh token exists
    const twoMinutesMs = 2 * 60 * 1000;
    if (Date.now() + twoMinutesMs > tokens.expiresAtMs && tokens.refreshToken) {
      try {
        const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: new URLSearchParams({
            client_id: this.config.clientId,
            client_secret: this.config.clientSecret,
            refresh_token: tokens.refreshToken,
            grant_type: 'refresh_token'
          }).toString()
        });

        if (tokenRes.ok) {
          const refreshed = (await tokenRes.json()) as {
            access_token: string;
            expires_in: number;
          };
          await this.tokenVault.saveTokens('google', {
            ...tokens,
            accessToken: refreshed.access_token,
            expiresAtMs: Date.now() + refreshed.expires_in * 1000
          });
          return refreshed.access_token;
        }
      } catch {
        // Fall back to existing token if refresh fails
      }
    }

    return tokens.accessToken;
  }

  async getStatus(): Promise<{
    connected: boolean;
    configured: boolean;
    scopes: string[];
    email?: string | undefined;
    isMock?: boolean | undefined;
    expiresAt?: string | undefined;
  }> {
    const tokens = await this.tokenVault.loadTokens('google');
    const configured = Boolean(
      this.config.clientId &&
        !this.config.clientId.startsWith('ultron-local') &&
        this.config.clientSecret &&
        this.config.clientSecret !== 'local-secret'
    );
    const isMock = Boolean(tokens && tokens.accessToken.startsWith('mock-'));
    return {
      connected: tokens !== null,
      configured: configured || isMock,
      scopes: tokens ? tokens.scopes : [],
      ...(tokens
        ? {
            email: isMock ? 'developer@sandbox.local' : 'user@workspace.google.com',
            expiresAt: new Date(tokens.expiresAtMs).toISOString(),
            isMock
          }
        : {})
    };
  }

  async revoke(): Promise<boolean> {
    return await this.tokenVault.revokeTokens('google');
  }
}
