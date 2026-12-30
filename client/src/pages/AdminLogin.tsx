
import { FormEvent, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Eye,
  EyeOff,
  ShieldCheck,
} from "lucide-react";
import { Link, useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import SiteShell from "@/components/SiteShell";
import { trpc } from "@/lib/trpc";

export default function AdminLogin() {
  const [showPassword, setShowPassword] = useState(false);
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();

  const login = (trpc as any).admin.login.useMutation({
    onSuccess: async (account: { mustChangePassword?: number }) => {
      await queryClient.invalidateQueries();
      toast.success("Administrator signed in.");

      if (account.mustChangePassword === 1) {
        setLocation("/admin/change-password");
      } else {
        setLocation("/admin");
      }
    },
    onError: (error: Error) => {
      toast.error(error.message || "Administrator sign-in failed.");
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const data = new FormData(event.currentTarget);

    login.mutate({
      email: String(data.get("email")).trim(),
      password: String(data.get("password")),
    });
  }

  return (
    <SiteShell>
      <section className="account-layout login-layout">
        <aside className="account-aside login-aside">
          <Link href="/" className="back-link">
            <ArrowLeft size={15} /> Back to marketplace
          </Link>

          <p className="eyebrow eyebrow-light">Restricted access</p>

          <h1>
            Protect the
            <br />
            platform.
            <br />
            <em>Lead responsibly.</em>
          </h1>

          <p>
            The administrator workspace is reserved for authorized
            BUY-IN-BALES administrators.
          </p>

          <div className="aside-note">
            <ShieldCheck size={18} /> Secure administrator access.
          </div>
        </aside>

        <div className="account-form-wrap login-form-wrap">
          <div className="account-form-heading">
            <p className="eyebrow">Administrator portal</p>
            <h2>Admin sign in</h2>
            <p>Enter your administrator account credentials.</p>
          </div>

          <form className="form-stack" onSubmit={submit}>
            <label>
              Administrator email
              <input
                name="email"
                type="email"
                autoComplete="username"
                placeholder="admin@yourcompany.com"
                required
                maxLength={320}
              />
            </label>

            <label>
              Password
              <span className="password-wrap">
                <input
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  placeholder="Your administrator password"
                  required
                  maxLength={128}
                />

                <button
                  type="button"
                  className="password-toggle"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  onClick={() => setShowPassword(!showPassword)}
                >
                  {showPassword ? (
                    <EyeOff size={17} />
                  ) : (
                    <Eye size={17} />
                  )}
                </button>
              </span>
            </label>

            <button
              className="button button-orange button-wide"
              type="submit"
              disabled={login.isPending}
            >
              {login.isPending ? "Signing in..." : "Access admin workspace"}
              <ArrowRight size={17} />
            </button>
          </form>

          <p className="form-switch">
            This portal has no public administrator registration.
          </p>
        </div>
      </section>
    </SiteShell>
  );
}
