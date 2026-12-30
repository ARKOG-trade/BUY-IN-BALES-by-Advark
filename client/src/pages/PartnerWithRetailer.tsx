import { useEffect, useState } from "react";
import { Link } from "wouter";
import { ArrowRight, MapPin, Store } from "lucide-react";
import SiteShell from "@/components/SiteShell";
import { trpc } from "@/lib/trpc";
import { useMarketplaceCart } from "@/contexts/MarketplaceCartContext";
export default function PartnerWithRetailer() {
  const cart = useMarketplaceCart();
  const cartEligibilityKey = cart.items
    .map(({ listingId, quantity }) => `${listingId}:${quantity}`)
    .sort()
    .join(",");
  const retailers = (trpc as any).marketplace.eligibleRetailers.useQuery({
    items: cart.items,
  });
  type Retailer = { id: number; businessName: string; location: string };
  const eligible: Retailer[] = (retailers.data ?? []) as Retailer[];
  const [selected, setSelected] = useState<number | null>(null);
  useEffect(() => {
    setSelected(null);
  }, [cartEligibilityKey]);
  const selectedEligible =
    retailers.isSuccess && eligible.some(retailer => retailer.id === selected);
  return (
    <SiteShell>
      <section className="retailer-partner-page">
        <p className="eyebrow">BALE PARTNERSHIP</p>
        <h1>
          Choose an eligible
          <br />
          <em>retailer partner.</em>
        </h1>
        <p className="partner-intro">
          Select the approved retailer who will sell your bale. Only business
          names and physical locations are shown here.
        </p>
        <div className="return-terms">
          <h2>Fixed return terms</h2>
          <p>
            The buyer receives the invested bale amount back plus 50% profit.
            Total payout is 150% of the investment.
          </p>
          <strong>
            Example: {"\u20A6"}100,000 investment {"\u2192"} {"\u20A6"}150,000
            total payout
          </strong>
        </div>
        <div id="retailers">
          {cart.items.length === 0 ? (
            <div className="retailer-state">
              Your cart is empty.{" "}
              <Link href="/cart">Return to your cart</Link> to add bales first.
            </div>
          ) : retailers.isLoading ? (
            <p className="retailer-state">{"Loading eligible retailers\u2026"}</p>
          ) : retailers.isError ? (
            <p className="retailer-state">
              Eligible retailers could not be loaded right now.
            </p>
          ) : eligible.length ? (
            <div className="eligible-retailers">
              {eligible.map(r => (
                <label
                  className={`eligible-retailer ${selected === r.id ? "selected" : ""}`}
                  key={r.id}
                >
                  <input
                    type="radio"
                    name="retailer"
                    value={r.id}
                    checked={selected === r.id}
                    onChange={() => setSelected(r.id)}
                  />
                  <Store size={21} />
                  <span>
                    <strong>{r.businessName}</strong>
                    <small>
                      <MapPin size={14} />
                      {r.location}
                    </small>
                  </span>
                </label>
              ))}
            </div>
          ) : (
            <div className="retailer-state">
              No approved retailer currently has sufficient approved quantity
              for every bale in your cart.
            </div>
          )}
        </div>
        <div className="partner-actions">
          <Link href="/cart" className="text-link text-link-ink">
            Back to cart
          </Link>
          <Link
            href={
              selectedEligible
                ? `/checkout?mode=retailer_partner&retailerId=${selected}`
                : "#retailers"
            }
            onClick={e => {
              if (!selectedEligible) e.preventDefault();
            }}
            className={`button button-orange ${!selectedEligible ? "is-disabled" : ""}`}
          >
            Continue to checkout <ArrowRight size={16} />
          </Link>
        </div>
      </section>
    </SiteShell>
  );
}
