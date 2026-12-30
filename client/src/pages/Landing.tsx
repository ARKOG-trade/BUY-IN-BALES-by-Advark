import { useState } from "react";
import { ArrowRight, Info } from "lucide-react";
import { Link } from "wouter";
import SiteShell from "@/components/SiteShell";
import { trpc } from "@/lib/trpc";

function formatReserveMoney(amount: string, currency: string) {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency,
    minimumFractionDigits: currency === "JPY" ? 0 : 2,
    maximumFractionDigits: currency === "JPY" ? 0 : 2,
  }).format(Number(amount));
}

export default function Landing() {
  const [showReserveInfo, setShowReserveInfo] = useState(false);
  const reserveSummary = trpc.marketplace.reserveSummary.useQuery();
  const account = trpc.account.me.useQuery();
  const admin = trpc.admin.me.useQuery();

  return (
    <SiteShell>
      <section className="marketplace-page">
        <figure className="marketplace-hero-visual">
          <img
            src="/hero-bales.png"
            alt="Bales of clothing ready for marketplace buyers"
            loading="eager"
            fetchPriority="high"
          />

          <div className="marketplace-intro">
            <p className="eyebrow">BUY IN BALES BY ADVARK</p>
            <h1>
              Your next
              <br />
              <em>bale business starts here.</em>
            </h1>
            <p>
              Discover inspected second-hand clothing bales, connect with
              suppliers, and build your resale business with BUY IN BALES.
            </p>

            <div className="marketplace-signup-links">
              <Link href="/marketplace" className="button button-orange">
                Shop available bales <ArrowRight size={16} />
              </Link>

              {!account.isLoading && !admin.isLoading && !account.data && !admin.data && (
                <>
                  <Link href="/register?role=retailer" className="button button-dark">
                    Retailer registration <ArrowRight size={16} />
                  </Link>
                  <Link href="/register?role=supplier" className="button button-orange">
                    Supplier registration <ArrowRight size={16} />
                  </Link>
                </>
              )}
            </div>
          </div>

          <div className="hero-reserve-banner" aria-label="Our Reserve">
            <div className="hero-reserve-top">
              <div className="hero-reserve-title">
                <span>Our Reserve</span>
                <button
                  type="button"
                  className="hero-reserve-info-button"
                  aria-label="What is the reserve used for?"
                  aria-expanded={showReserveInfo}
                  aria-controls="hero-reserve-info"
                  onClick={() => setShowReserveInfo(value => !value)}
                >
                  <Info size={16} />
                </button>
              </div>
              <span className="hero-reserve-label">Available Reserve</span>
            </div>

            <div className="hero-reserve-values">
              {reserveSummary.isLoading ? (
                <span className="hero-reserve-state">Loading...</span>
              ) : reserveSummary.isError || reserveSummary.data === undefined ? (
                <span className="hero-reserve-state">
                  Figures temporarily unavailable
                </span>
              ) : reserveSummary.data.length === 0 ? (
                <span className="hero-reserve-state">
                  No verified reserve figures available
                </span>
              ) : (
                reserveSummary.data.map(position => (
                  <div className="hero-reserve-value" key={position.currency}>
                    <span>{position.currency}</span>
                    <strong>
                      {formatReserveMoney(
                        position.availableBalance,
                        position.currency
                      )}
                    </strong>
                  </div>
                ))
              )}
            </div>

            {showReserveInfo && (
              <p id="hero-reserve-info" className="hero-reserve-info-text">
                Our reserve is set aside to support eligible investor refunds
                in Retailer-Partner orders if a retailer cannot successfully
                sell the bale and return the investor’s money. Support depends
                on available reserve funds and the applicable order terms; it
                is not an unlimited guarantee.
              </p>
            )}
          </div>
        </figure>
      </section>
    </SiteShell>
  );
}
