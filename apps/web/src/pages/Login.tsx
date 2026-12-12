import { useState, type FormEvent } from "react";
import { Navigate } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { Button, ErrorText, Field, Input } from "../components/ui";
import { ApiError } from "../lib/api";

export default function Login() {
  const { email, login, submitCode } = useAuth();
  const [form, setForm] = useState({ email: "", password: "" });
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"password" | "code">("password");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (email) return <Navigate to="/" replace />;

  function backToPassword() {
    setStep("password");
    setCode("");
    setForm((f) => ({ ...f, password: "" }));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (step === "code") await submitCode(code);
      else if (await login(form.email, form.password)) setStep("code");
    } catch (err) {
      // Délai dépassé entre les deux étapes : il faut refaire la première.
      if (step === "code" && err instanceof ApiError && err.status === 409) backToPassword();
      setCode("");
      setError(err instanceof ApiError ? err.message : "Erreur de connexion.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4">
      <div className="w-full max-w-[360px]">
        <div className="mb-5 flex items-center justify-center gap-2.5">
          <span className="grid h-8 w-8 place-items-center rounded-md bg-accent font-mono text-sm font-bold text-accent-fg">cp</span>
          <span className="text-[17px] font-semibold">ContainerPanel</span>
        </div>
        <form onSubmit={handleSubmit} className="space-y-4 rounded-md border border-slate-800 bg-slate-900 p-5">
          {step === "code" ? (
            <Field
              label="Code de double authentification"
              htmlFor="code"
              help="Les 6 chiffres de votre application, ou un code de secours."
            >
              <Input
                key="code"
                id="code"
                required
                autoFocus
                autoComplete="one-time-code"
                autoCapitalize="characters"
                spellCheck={false}
                className="font-mono tracking-widest"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </Field>
          ) : (
            <>
              <Field label="Email" htmlFor="email">
                <Input
                  id="email"
                  type="email"
                  autoComplete="username"
                  required
                  autoFocus
                  value={form.email}
                  onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                />
              </Field>

              <Field label="Mot de passe" htmlFor="password">
                <Input
                  id="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={form.password}
                  onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
                />
              </Field>
            </>
          )}

          {error && <ErrorText>{error}</ErrorText>}

          <Button type="submit" variant="primary" disabled={submitting} className="w-full py-2">
            {submitting ? "Connexion…" : step === "code" ? "Valider" : "Se connecter"}
          </Button>
          {step === "code" && (
            <Button variant="ghost" size="sm" className="w-full" onClick={() => [backToPassword(), setError(null)]}>
              Utiliser un autre compte
            </Button>
          )}
        </form>
      </div>
    </main>
  );
}
