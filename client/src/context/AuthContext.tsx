import React, { useState, useEffect, useCallback } from 'react';
import { API_BASE_URL, GOOGLE_CLIENT_ID } from '../config';
import { AuthContext, DEMO_PROFILES, type User } from './authTypes';

const USER_STORAGE_KEY = 'collabdocs_auth_user';
const LEGACY_USER_STORAGE_KEY = 'colabdocs_auth_user';
const TOKEN_STORAGE_KEY = 'collabdocs_auth_token';

function loadInitialUser(): { user: User; loggedOut: boolean } {
  const saved =
    localStorage.getItem(USER_STORAGE_KEY) ||
    localStorage.getItem(LEGACY_USER_STORAGE_KEY);
  if (saved) {
    try {
      const parsed = JSON.parse(saved) as User;
      if (parsed && parsed.id && parsed.name) {
        return { user: parsed, loggedOut: parsed.id.startsWith('guest-') };
      }
    } catch {
      // fall through to default profile
    }
  }
  return { user: DEMO_PROFILES[0], loggedOut: false };
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [initialState] = useState(loadInitialUser);
  const [currentUser, setCurrentUser] = useState<User>(initialState.user);
  const [authToken, setAuthToken] = useState<string | null>(() =>
    localStorage.getItem(TOKEN_STORAGE_KEY)
  );
  const [isLoggedIn, setIsLoggedIn] = useState(!initialState.loggedOut);
  const [isAuthReady, setIsAuthReady] = useState(initialState.loggedOut);

  const persistSession = useCallback((user: User, token: string | null) => {
    setCurrentUser(user);
    setAuthToken(token);
    setIsLoggedIn(true);
    localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(user));
    if (token) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  }, []);

  // Sync demo/local user with backend on mount to obtain a fresh signed session token
  useEffect(() => {
    if (initialState.loggedOut) {
      return;
    }

    // If user already holds a token from a Google sign-in, preserve it without calling demo login
    const existingToken = localStorage.getItem(TOKEN_STORAGE_KEY);
    if (!initialState.user.id.startsWith('demo-') && existingToken) {
      const timer = setTimeout(() => setIsAuthReady(true), 0);
      return () => clearTimeout(timer);
    }

    let cancelled = false;
    const syncDemoSession = async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ demoUser: initialState.user }),
        });
        if (!cancelled && res.ok) {
          const data = (await res.json()) as { user?: User; token?: string };
          if (data.user && data.token) {
            persistSession(data.user, data.token);
          }
        }
      } catch (err) {
        console.warn('Could not sync user with backend on startup:', err);
      } finally {
        if (!cancelled) {
          setIsAuthReady(true);
        }
      }
    };

    syncDemoSession();
    return () => {
      cancelled = true;
    };
  }, [initialState, persistSession]);

  const loginWithDemo = useCallback(
    async (profile: User) => {
      try {
        const res = await fetch(`${API_BASE_URL}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ demoUser: profile }),
        });
        if (res.ok) {
          const data = (await res.json()) as { user: User; token: string };
          persistSession(data.user, data.token);
          setIsAuthReady(true);
          return;
        }
      } catch (err) {
        console.warn('Demo login fallback (backend unreachable):', err);
      }
      persistSession(profile, null);
      setIsAuthReady(true);
    },
    [persistSession]
  );

  const loginWithGoogle = useCallback(
    async (credential: string) => {
      try {
        const res = await fetch(`${API_BASE_URL}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ credential }),
        });
        if (res.ok) {
          const data = (await res.json()) as { user: User; token: string };
          persistSession(data.user, data.token);
          setIsAuthReady(true);
        } else {
          const errData = (await res.json().catch(() => ({}))) as { error?: string };
          console.error('Google login rejected:', errData.error || res.status);
        }
      } catch (err) {
        console.error('Google login failed:', err);
      }
    },
    [persistSession]
  );

  const logout = useCallback(() => {
    setIsLoggedIn(false);
    setAuthToken(null);
    const guestId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? 'guest-' + crypto.randomUUID().slice(0, 6)
        : 'guest-user';
    const guestUser: User = {
      id: guestId,
      name: 'Guest User',
      email: 'guest@collabdocs.dev',
      avatar_url: null,
      color: '#6b7280',
    };
    setCurrentUser(guestUser);
    localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(guestUser));
    localStorage.removeItem(LEGACY_USER_STORAGE_KEY);
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        currentUser,
        authToken,
        isLoggedIn,
        isAuthReady,
        googleClientId: GOOGLE_CLIENT_ID,
        loginWithDemo,
        loginWithGoogle,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};
