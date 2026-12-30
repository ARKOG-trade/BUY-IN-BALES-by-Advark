import { FormEvent } from "react";
import { ArrowLeft, ArrowRight, Mail, Package } from "lucide-react";
import { Link } from "wouter";
import { toast } from "sonner";
import SiteShell from "@/components/SiteShell";
import { trpc } from "@/lib/trpc";

export default function ForgotPassword() {
  const requestReset = trpc.account.requestPasswordReset.useMutation({
    onSuccess: () => {
      toast.success("If an eligible account exists, recovery instructions may be sent to its registered email.");
    },
    onError: () => {
      toast.error("Unable to process your request. Please try again later.");
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);

    requestReset.mutate({
      email: String(data.get("email")),
    });
  }

  return (
    <SiteShell>
      <section className="account-layout login-layout">
        <aside className="account-aside login-aside">
          <Link href="/login" className="back-link">
            <ArrowLeft size={15} /> Back to sign in
          </Link>
          <p className="eyebrow eyebrow-light">Account recovery</p>
          <h1>
            Your next
            <br />
            move is
            <br />
            <em>still yours.</em>
          </h1>
          <p>
            Get back into your BUY-IN-BALES business account securely.
          </p>
          <div className="aside-note">
            <Package size={18} /> Your account, your business, your progress.
          </div>
        </aside>

        <div className="account-form-wrap login-form-wrap">
          <div className="account-form-heading">
            <p className="eyebrow">Forgot your password?</p>
            <h2>Reset your password</h2>
            <p>
              Enter the email address you used to register your retailer or
              supplier account.
            </p>
          </div>

          <form className="form-stack" onSubmit={submit}>
            <label>
              Email address
              <input
                name="email"
                type="email"
                autoComplete="email"
                placeholder="you@business.com"
                required
                maxLength={320}
              />
            </label>

            <button
              className="button button-orange button-wide"
              type="submit"
              disabled={requestReset.isPending}
            >
              {requestReset.isPending ? "Sending..." : "Send recovery link"}
              <ArrowRight size={17} />
            </button>
          </form>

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

