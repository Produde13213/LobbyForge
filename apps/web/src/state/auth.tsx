import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { MeResponse, User } from '@lobbyforge/shared';
import { api } from '../api';

interface AuthContextValue {
  me: MeResponse | null;
  user: User | null;
  loading: boolean;
  refresh: () => Promise<MeResponse | null>;
  login: (email: string, password: string) => Promise<User>;
  register: (name: string, email: string, password: string) => Promise<User>;
  logout: () => Promise<void>;
  applyMe: (me: MeResponse) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async (): Promise<MeResponse | null> => {
    try {
      const next = await api.get<MeResponse>('/api/auth/me');
      setMe(next);
      return next;
    } catch {
      setMe({ user: null, billingEnabled: false });
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const login = useCallback(async (email: string, password: string) => {
    const next = await api.post<MeResponse>('/api/auth/login', { email, password });
    setMe(next);
    if (!next.user) throw new Error('The API did not return a user after signing in.');
    return next.user;
  }, []);

  const register = useCallback(async (name: string, email: string, password: string) => {
    const next = await api.post<MeResponse>('/api/auth/register', { name, email, password });
    setMe(next);
    if (!next.user) throw new Error('The API did not return a user after creating the account.');
    return next.user;
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.post('/api/auth/logout', {});
    } catch {
      // Even if the request fails, treat the browser as signed out and refresh the truth.
    }
    await refresh();
  }, [refresh]);

  const applyMe = useCallback((next: MeResponse) => setMe(next), []);

  const value = useMemo<AuthContextValue>(
    () => ({ me, user: me?.user ?? null, loading, refresh, login, register, logout, applyMe }),
    [me, loading, refresh, login, register, logout, applyMe],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
