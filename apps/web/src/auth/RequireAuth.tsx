import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { useAuth } from "./AuthContext";

export default function RequireAuth({ children }: { children: ReactNode }) {
  const { email, loading } = useAuth();

  if (loading) return null;
  if (!email) return <Navigate to="/login" replace />;
  return <>{children}</>;
}
