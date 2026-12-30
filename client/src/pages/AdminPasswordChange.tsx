
import { FormEvent, useEffect, useState } from "react";
import { ArrowRight, Eye, EyeOff, ShieldCheck } from "lucide-react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import SiteShell from "@/components/SiteShell";
import { trpc } from "@/lib/trpc";

export default function AdminPasswordChange() {
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const [showPasswords, setShowPasswords] = useState(false);

  const me = (trpc as any).admin.me.useQuery(undefined, {
    retry: false,
  });

  const changePassword = (trpc as any).admin.changePassword.useMutation({
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      toast.success("Password changed successfully.");
      setLocation("/admin");
    },
    onError: (error: Error) => {
      toast.error(error.message || "Could not change password.");
    },
  });

  useEffect(() => {
    if (!me.isLoading && !me.data) {
      setLocation("/admin/login");
    }

    if (
      !me.isLoading &&
      me.data &&
      me.data.mustChangePassword !== 1
    ) {
      setLocation("/admin");
    }
  }, [me.isLoading, me.data, setLocation]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const data = new FormData(event.currentTarget);
    const currentPassword = String(data.get("currentPassword"));
    const newPassword = String(data.get("newPassword"));
    const confirmPassword = String(data.get("confirmPassword"));

    if (newPassword.length < 14) {
      toast.error("Your new password must contain at least 14 characters.");
      return;
    }

    if (newPassword !== confirmPassword) {
      toast.error("The new passwords do not match.");
      return;
    }

    if (newPassword === currentPassword) {
      toast.error("Your new password must be different.");
      return;
    }

    changePassword.mutate({
      currentPassword,
      newPassword,
    });
  }

  if (me.isLoading || !me.data || me.data.mustChangePassword !== 1) {
    return (
      <SiteShell>
        <section className="account-layout login-layout">
          <div className="account-form-wrap login-form-wrap">
            <p>Checking administrator session...</p>
          </div>
        </section>
      </SiteShell>
    );
  }

  return (
    <SiteShell>
      <section className="account-layout login-layout">
        <aside className="account-aside login-aside">
          <p className="eyebrow eyebrow-light">Account security</p>

          <h1>
            Secure your
            <br />
            administrator
            <br />
            <em>account.</em>
          </h1>

          <p>
            Before accessing the administrator workspace, replace your
            temporary password with a private password only you know.
          </p>

          <div className="aside-note">
            <ShieldCheck size={18} /> Protected administrator access.
          </div>
        </aside>

        <div className="account-form-wrap login-form-wrap">
          <div className="account-form-heading">
            <p className="eyebrow">First-time sign in</p>
            <h2>Change your password</h2>
            <p>
              Choose a new password with at least 14 characters.
            </p>
          </div>

          <form className="form-stack" onSubmit={submit}>
            <label>
              Temporary password
              <input
                name="currentPassword"
                type={showPasswords ? "text" : "password"}
                autoComplete="current-password"
                required
                maxLength={128}
              />
            </label>

            <label>
              New password
              <span className="password-wrap">
                <input
                  name="newPassword"
                  type={showPasswords ? "text" : "password"}
                  autoComplete="new-password"
                  minLength={14}
                  maxLength={128}
                  required
                />
                <button
                  type="button"
                  className="password-toggle"
                  aria-label={showPasswords ? "Hide passwords" : "Show passwords"}
                  onClick={() => setShowPasswords(!showPasswords)}
                >
                  {showPasswords ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </span>
            </label>

            <label>
              Confirm new password
              <input
                name="confirmPassword"
                type={showPasswords ? "text" : "password"}
                autoComplete="new-password"
                minLength={14}
                maxLength={128}
                required
              />
            </label>

            <button
              className="button button-orange button-wide"
              type="submit"
              disabled={changePassword.isPending}
            >
              {changePassword.isPending
                ? "Updating password..."
                : "Save new password"}
              <ArrowRight size={17} />
            </button>
          </form>

          <p className="form-switch">
            Your temporary password will no longer work after this change.
          </p>
        </div>
      </section>
    </SiteShell>
  );
}
