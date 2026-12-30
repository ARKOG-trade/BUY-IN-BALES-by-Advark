import { FormEvent, useState } from "react";
import { ArrowLeft, ArrowRight, Eye, EyeOff, Package } from "lucide-react";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";
import SiteShell from "@/components/SiteShell";
import { trpc } from "@/lib/trpc";

export default function ResetPassword() {
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [, setLocation] = useLocation();

  const token = new URLSearchParams(window.location.search).get("token") ?? "";

  const resetPassword = trpc.account.resetPassword.useMutation({
    onSuccess: () => {
      toast.success("Your password has been changed. Please sign in.");
      setLocation("/login");
    },
    onError: error => toast.error(error.message),
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const data = new FormData(event.currentTarget);
    const password = String(data.get("password"));
    const confirmPassword = String(data.get("confirmPassword"));

    if (password !== confirmPassword) {
      toast.error("Your passwords do not match.");
      return;
    }

    if (!token) {
      toast.error("This recovery link is invalid. Request a new one.");
      return;
    }

    resetPassword.mutate({ token, password });
  }

  return (
    <SiteShell>
      <section className="account-layout login-layout">
        <aside className="account-aside login-aside">
          <Link href="/login" className="back-link">
            <ArrowLeft size={15} /> Back to sign in
          </Link>
          <p className="eyebrow eyebrow-light">Secure account access</p>
          <h1>
            A fresh
            <br />
            start for
            <br />
            <em>your account.</em>
          </h1>
          <p>
            Choose a new password to continue managing your business.
          </p>
          <div className="aside-note">
            <Package size={18} /> Keep your account access secure.
          </div>
        </aside>

        <div className="account-form-wrap login-form-wrap">
          <div className="account-form-heading">
            <p className="eyebrow">New password</p>
            <h2>Choose a new password</h2>
            <p>
              Use at least 10 characters. Your previous portal sessions will
              be signed out.
            </p>
          </div>

          {!token ? (
            <>
              <p>This recovery link is missing its token or is invalid.</p>
              <p className="form-switch">
                <Link href="/forgot-password">
                  Request another recovery link <ArrowRight size={14} />
                </Link>
              </p>
            </>
          ) : (
            <form className="form-stack" onSubmit={submit}>
              <label>
                New password
                <span className="password-wrap">
                  <input
                    name="password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    placeholder="At least 10 characters"
                    required
                    minLength={10}
                    maxLength={128}
                  />
                  <button
                    type="button"
                    className="password-toggle"
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    onClick={() => setShowPassword(!showPassword)}
                  >
                    {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </span>
              </label>

              <label>
                Confirm new password
                <span className="password-wrap">
                  <input
                    name="confirmPassword"
                    type={showConfirmPassword ? "text" : "password"}
                    autoComplete="new-password"
                    placeholder="Enter your new password again"
                    required
                    minLength={10}
                    maxLength={128}
                  />
                  <button
                    type="button"
                    className="password-toggle"
                    aria-label={
                      showConfirmPassword ? "Hide password" : "Show password"
                    }
                    onClick={() =>
                      setShowConfirmPassword(!showConfirmPassword)
                    }
                  >
                    {showConfirmPassword ? (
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
                disabled={resetPassword.isPending}
              >
                {resetPassword.isPending ? "Updating..." : "Update password"}
                <ArrowRight size={17} />
              </button>
            </form>
          )}

          <p className="form-switch">
            Remembered your password?{" "}
            <Link href="/login">
              Sign in <ArrowRight size={14} />
            </Link>
          </p>
        </div>
      </section>
    </SiteShell>
  );
}
