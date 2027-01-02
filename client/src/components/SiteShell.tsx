import { useState } from "react";
import { Link, useLocation } from "wouter";
import { ArrowUpRight, Menu, MessageCircle, Music2, Package, ShoppingCart, X } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useQueryClient } from "@tanstack/react-query";
import { useMarketplaceCart } from "@/contexts/MarketplaceCartContext";
export function BrandMark() {
  return (
    <Link href="/" className="brand-lockup" aria-label="BUY IN BALES home">
      <span className="brand-icon">
        <Package size={18} strokeWidth={2.2} />
      </span>
      <span className="brand-name">
        BUY IN BALES<span className="brand-by">by Advark</span>
      </span>
    </Link>
  );
}
export default function SiteShell({
  children,
  hideFooter = false,
}: {
  children: React.ReactNode;
  hideFooter?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [location, setLocation] = useLocation();
  const isAdminRoute =
    location === "/admin" || location.startsWith("/admin/");
  const queryClient = useQueryClient();
  const cart = useMarketplaceCart();
  const account = trpc.account.me.useQuery();
  const admin = trpc.admin.me.useQuery();
  const logout = trpc.account.logout.useMutation({
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      setOpen(false);
      setLocation("/");
    },
  });
  const close = () => setOpen(false);
  return (
    <div className="site-frame">
      <header className="site-header">
        <div className="header-inner">
          <BrandMark />
          <nav
            className={`main-nav ${open ? "is-open" : ""}`}
            aria-label="Main navigation"
          >
            <Link href="/marketplace" className={location === "/marketplace" ? "nav-active" : ""} aria-current={location === "/marketplace" ? "page" : undefined} onClick={close}>
              Marketplace
            </Link>
 {admin.isLoading || account.isLoading ? null : admin.data ? (
  <Link href="/admin" onClick={close}>
    Admin Dashboard
  </Link>
) : account.data ? (
  <>
    <Link href="/dashboard" onClick={close}>
      My dashboard
    </Link>
    <button
      className="nav-text-button"
      onClick={() => logout.mutate()}
      disabled={logout.isPending}
    >
      {logout.isPending ? "Signing out..." : "Sign out"}
    </button>
  </>
) : (
  <>
    <Link href="/register?role=retailer" onClick={close}>
      Retailer registration
    </Link>
    <Link href="/register?role=supplier" onClick={close}>
      Supplier registration
    </Link>
    <Link href="/login" onClick={close}>
      Sign in
    </Link>
  </>
)}
            {!isAdminRoute && (
              <Link href="/cart" className="nav-cart" onClick={close}>
                <ShoppingCart size={16} /> Cart{" "}
                <span className="cart-count">{cart.itemCount}</span>
              </Link>
            )}
          </nav>
          <button
            className="menu-toggle"
            aria-label={open ? "Close menu" : "Open menu"}
            onClick={() => setOpen(!open)}
          >
            {open ? <X size={22} /> : <Menu size={22} />}
          </button>
        </div>
      </header>
      <main>{children}</main>
      {location === "/marketplace" && (
        <Link
          href="/cart"
          className="floating-marketplace-cart"
          aria-label={`Open cart with ${cart.itemCount} items`}
          title="Open cart"
        >
          <ShoppingCart size={17} strokeWidth={2} />
          {cart.itemCount > 0 && (
            <span className="floating-marketplace-cart-count">
              {cart.itemCount > 99 ? "99+" : cart.itemCount}
            </span>
          )}
        </Link>
      )}
      {!hideFooter && (
        <footer className="site-footer">
          <div className="footer-main">
            <div>
              <BrandMark />
              <p>
                Good bales. Local hustle.
                <br />A better way to move okrika.
              </p>
            </div>
            <div className="footer-links">
              <Link href="/marketplace">Marketplace</Link>
              <Link href="/partners">Become a Business Partner</Link>
{!account.isLoading &&
  !admin.isLoading &&
  !admin.data &&
  (!account.data ? (
    <Link href="/register?role=supplier">Publish a listing</Link>
  ) : account.data.role === "supplier" ? (
    <Link href="/dashboard">Publish a listing</Link>
  ) : null)}            </div>
            <div className="footer-socials" aria-label="Follow BUY IN BALES">
              <a href="https://wa.me/2349134419852" target="_blank" rel="noopener noreferrer" aria-label="Chat with BUY IN BALES on WhatsApp" title="WhatsApp">
                <MessageCircle size={20} />
              </a>
              <a href="https://www.tiktok.com/@buyinbales?_r=1&_t=ZS-9CkL80qFfU4" target="_blank" rel="noopener noreferrer" aria-label="Follow BUY IN BALES on TikTok" title="TikTok">
                <Music2 size={20} />
              </a>
              <a href="https://x.com/buyinbales" target="_blank" rel="noopener noreferrer" aria-label="Follow BUY IN BALES on X" title="X">
                <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
                  <path d="M18.9 1.5h3.3l-7.2 8.2 8.5 12.8h-6.7l-5.2-7.7-6.8 7.7H1.5l7.7-8.8L1.2 1.5h6.9l4.7 7 6.1-7Zm-1.2 18.7h1.8L7.1 3.7H5.2l12.5 16.5Z" />
                </svg>
              </a>
            </div>
            <div className="footer-note">
              BUY IN BALES by Advark
              <br />
              <span>Built for business in motion.</span>
            </div>
          </div>
          <div className="footer-bottom">
            <span>© {new Date().getFullYear()} BUY IN BALES by Advark</span>
            <span>Every bale has a next chapter.</span>
          </div>
        </footer>
      )}
    </div>
  );
}





