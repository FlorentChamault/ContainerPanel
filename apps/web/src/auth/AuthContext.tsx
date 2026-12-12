import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { LoginResult } from "@containerpanel/shared";
import { api } from "../lib/api";

interface AuthState {
  email: string | null;
  loading: boolean;
  // true = mot de passe accepté, code de double authentification attendu.
  login: (email: string, password: string) => Promise<boolean>;
  submitCode: (code: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [email, setEmail] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api
      .get<{ email: string }>("/api/auth/me")
      .then((res) => setEmail(res.email))
      .catch(() => setEmail(null))
      .finally(() => setLoading(false));
  }, []);

  async function login(loginEmail: string, password: string) {
    const res = await api.post<LoginResult>("/api/auth/login", { email: loginEmail, password });
    setEmail(res.email);
    return res.twoFactorRequired;
  }

  async function submitCode(code: string) {
    const res = await api.post<LoginResult>("/api/auth/login/code", { code });
    setEmail(res.email);
  }

  async function logout() {
    await api.post("/api/auth/logout");
    setEmail(null);
  }

  return <AuthContext.Provider value={{ email, loading, login, submitCode, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
