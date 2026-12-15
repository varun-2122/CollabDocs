import { createContext, useContext } from 'react';

export interface User {
  id: string;
  name: string;
  email: string;
  avatar_url?: string | null;
  color: string;
}

export const DEMO_PROFILES: User[] = [
  {
    id: 'demo-divya',
    name: 'Divya Singh',
    email: 'divya@collabdocs.dev',
    avatar_url: null,
    color: '#2563eb',
  },
  {
    id: 'demo-alex',
    name: 'Alex Chen',
    email: 'alex.chen@collabdocs.dev',
    avatar_url: null,
    color: '#7c3aed',
  },
  {
    id: 'demo-sarah',
    name: 'Sarah Connor',
    email: 'sarah.c@collabdocs.dev',
    avatar_url: null,
    color: '#059669',
  },
];

export interface AuthContextType {
  currentUser: User;
  authToken: string | null;
  isLoggedIn: boolean;
  isAuthReady: boolean;
  googleClientId: string;
  loginWithDemo: (profile: User) => Promise<void>;
  loginWithGoogle: (credential: string) => Promise<void>;
  logout: () => void;
}

export const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
