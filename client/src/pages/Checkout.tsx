import { FormEvent, useEffect, useState } from "react";
import { useLocation } from "wouter";
import { ArrowRight, CircleCheck } from "lucide-react";
import { toast } from "sonner";
import SiteShell from "@/components/SiteShell";
import { trpc } from "@/lib/trpc";
import { useMarketplaceCart } from "@/contexts/MarketplaceCartContext";
import {
  nigeriaLocations,
  nigerianStates,
  type NigerianState,
} from "@/data/nigeriaLocations";
const naira = (n: number | string) => `\u20A6${Number(n).toLocaleString("en-NG")}`;
export default function Checkout() {
  const params = new URLSearchParams(window.location.search);
  const paymentRef = params.get("reference");
  const callbackFailed = params.get("state") === "failed";
  const [mode, setMode] = useState<"direct" | "retailer_partner">(
    params.get("mode") === "retailer_partner" ? "retailer_partner" : "direct"
  );
  const retailerId = params.get("retailerId");
  const cart = useMarketplaceCart();
  const eligible = (trpc as any).marketplace.eligibleRetailers.useQuery({
    items: cart.items,
  });
  const selectedRetailer = (eligible.data ?? []).find(
    (r: { id: number }) => String(r.id) === retailerId
  );
  const retailerVerified = eligible.isSuccess && Boolean(selectedRetailer);
  const catalogue = trpc.marketplace.listings.useQuery({});
  const checkoutLines = cart.items.map(line => ({
    ...line,
    listing: catalogue.data?.find(item => item.id === line.listingId),
  }));
  const investment = checkoutLines.reduce(
    (sum, line) =>
      sum + (line.listing ? Number(line.listing.price) * line.quantity : 0),
    0
  );
  const fixedProfit = Math.round(investment * 50) / 100;
  const [, setLocation] = useLocation();
  const [result, setResult] = useState<PlaceOrderResult | null>(null);
  const [paymentError, setPaymentError] = useState("");
  const [deliveryState, setDeliveryState] = useState<NigerianState | "">("");
  const [deliveryLga, setDeliveryLga] = useState("");
  const deliveryLgas = deliveryState ? nigeriaLocations[deliveryState] : [];
  const logisticsQuote = trpc.marketplace.logisticsFee.useQuery(
    {
      deliveryState: deliveryState || "Lagos",
      totalBales: Math.max(cart.itemCount, 1),
    },
    { enabled: Boolean(deliveryState) && cart.itemCount > 0 },
  );
  const paymentStatus = trpc.marketplace.paymentStatus.useQuery(
    { reference: paymentRef ?? "" },
    {
      enabled: Boolean(paymentRef),
      refetchInterval: query =>
        query.state.data?.status === "initialized" ? 3000 : false,
    }
  );
  const verifyPayment = trpc.marketplace.verifyPayment.useMutation({
    onSuccess: () => void paymentStatus.refetch(),
    onError: error => toast.error(error.message),
  });
  useEffect(() => {
    if (paymentStatus.data?.status === "successful") cart.clearCart();
  }, [cart.clearCart, paymentStatus.data?.status]);
  const initializePayment = trpc.marketplace.initializePayment.useMutation({
    onSuccess: data => {
      setPaymentError("");
      window.location.assign(data.authorizationUrl);
    },
    onError: error => {
      setPaymentError(error.message);
      toast.error(error.message);
    },
  });
  const place = trpc.marketplace.placeOrder.useMutation({
    onSuccess: data => {
      setResult(data);
      setPaymentError("");
    },
    onError: e => {
      toast.error(e.message);
    },
  });
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!cart.items.length) {
      toast.error("Your cart is empty.");
      return;
    }
    const d = new FormData(e.currentTarget);
    const stateValue = String(d.get("deliveryState") ?? "");
    const state = nigerianStates.find(item => item === stateValue) ?? "";
    const lga = String(d.get("deliveryLga") ?? "");
    if (!state || !lga) {
      toast.error("Select a state and Local Government Area.");
      return;
    }
    if (!logisticsQuote.data) {
      toast.error("Delivery charges are still being calculated. Please retry.");
      return;
    }
    if (mode === "retailer_partner" && !retailerVerified) {
      if (eligible.isLoading) {
        toast.error("Please wait while we verify the selected retailer.");
        return;
      }
      if (eligible.isError) {
        toast.error(
          "We could not verify eligible retailers. Please try again shortly."
        );
        return;
      }
      toast.error(
        "The selected retailer is not eligible. Please choose an eligible retailer."
      );
      setLocation("/partner-with-retailer");
      return;
    }
    place.mutate({
      buyerName: String(d.get("buyerName")),
      buyerEmail: String(d.get("buyerEmail")),
      buyerPhone: String(d.get("buyerPhone")),
      deliveryLocation: `${state}, ${lga}`,
      deliveryState: state,
      mode,
      ...(mode === "retailer_partner"
        ? { retailerId: Number(retailerId) }
        : {}),
      items: cart.items.map(({ listingId, quantity }) => ({
        listingId,
        quantity,
      })),
    });
  }
  const displayedOrderRef = result?.orderRef ?? paymentStatus.data?.orderRef;
  const displayedStatus = paymentStatus.data?.status;
  const paymentMode = result ? mode : paymentStatus.data?.mode;
  const displayedInvestment =
    result?.investmentAmount ?? paymentStatus.data?.investmentAmount;
  const displayedProfit = result?.profitAmount ?? paymentStatus.data?.profitAmount;
  const displayedPayout =
    result?.totalPayoutAmount ?? paymentStatus.data?.totalPayoutAmount;
  const displayedLogisticsFee =
    result?.logisticsFee ?? paymentStatus.data?.logisticsFee;
  const displayedPayableAmount =
    result?.payableAmount ?? paymentStatus.data?.payableAmount;
  const showCheckoutResult = Boolean(
    result || paymentRef || callbackFailed
  );
  if (showCheckoutResult)
    return (
      <SiteShell>
        <section className="checkout-result">
          {displayedStatus === "successful" ? (
            <CircleCheck size={36} />
          ) : null}
          <p className="eyebrow">
            {displayedStatus === "successful"
              ? "PAYMENT CONFIRMED"
              : "CHECKOUT PAYMENT"}
          </p>
          <h1>
            {displayedOrderRef
              ? `Order ${displayedOrderRef}`
              : "Payment status"}
          </h1>
          {displayedStatus === "successful" ? (
            <p>Your payment is confirmed and the order is funded.</p>
          ) : displayedStatus === "refund_required" ||
            displayedStatus === "reconciliation_required" ? (
            <p>
              Payment needs review before this order can be fulfilled. Please
              contact support with your order reference.
            </p>
          ) : displayedStatus === "failed" || displayedStatus === "expired" ? (
            <p>Payment was not completed. You can retry checkout below.</p>
          ) : paymentStatus.isError ? (
            <p>
              Payment status could not be loaded. Check the reference or retry
              the status check.
            </p>
          ) : paymentStatus.isLoading || initializePayment.isPending ? (
            <p>{"Checking payment status\u2026"}</p>
          ) : callbackFailed && !paymentRef ? (
            <p>
              We could not verify the payment return. No order has been
              confirmed.
            </p>
          ) : paymentError ? (
            <p>{paymentError}</p>
          ) : result ? (
            <p>
              Review the full payable amount below, then continue to Paystack
              when ready.
            </p>
          ) : (
            <p>
              Payment is pending. This page will show confirmation only after
              the server verifies the transaction with Paystack.
            </p>
          )}
          {displayedInvestment !== undefined && (
            <div className="payout-summary">
              <p>
                Merchandise subtotal{" "}
                <strong>{naira(displayedInvestment)}</strong>
              </p>
              <p>
                Delivery fee{" "}
                <strong>{naira(displayedLogisticsFee ?? "0.00")}</strong>
              </p>
              <p>
                Total payable{" "}
                <strong>{naira(displayedPayableAmount ?? displayedInvestment)}</strong>
              </p>
            </div>
          )}
          {paymentMode === "retailer_partner" && displayedInvestment && (
            <div className="payout-summary">
              <p>
                Investment <strong>{naira(displayedInvestment)}</strong>
              </p>
              <p>
                Fixed profit (50%) <strong>{naira(displayedProfit ?? 0)}</strong>
              </p>
              <p>
                Total payout (150%){" "}
                <strong>{naira(displayedPayout ?? 0)}</strong>
              </p>
            </div>
          )}
          {paymentRef && displayedStatus !== "successful" && (
            <button
              className="button button-light"
              type="button"
              disabled={verifyPayment.isPending}
              onClick={() => verifyPayment.mutate({ reference: paymentRef })}
            >
              {verifyPayment.isPending ? "Checking\u2026" : "Check payment status"}
            </button>
          )}
          {displayedOrderRef &&
            (displayedStatus === "failed" ||
              displayedStatus === "expired" ||
              (!paymentRef && Boolean(paymentError || result))) && (
              <button
                className="button button-orange"
                type="button"
                disabled={initializePayment.isPending}
                onClick={() =>
                  initializePayment.mutate({ orderRef: displayedOrderRef })
                }
              >
                {initializePayment.isPending
                  ? "Starting payment\u2026"
                  : paymentError
                    ? "Retry Paystack payment"
                    : "Continue to Paystack checkout"}
              </button>
            )}
          <a className="button button-dark" href="/">
            {displayedStatus === "successful"
              ? "Return to marketplace"
              : "Back to marketplace"}
          </a>
        </section>
      </SiteShell>
    );
  return (
    <SiteShell>
      <section className="checkout-page">
        <p className="eyebrow">GUEST CHECKOUT</p>
        <h1>
          Request your <em>bale order.</em>
        </h1>
        <p>
          Complete secure payment through Paystack to confirm your order.
        </p>
        <div className="checkout-mode">
          <label>
            <input
              type="radio"
              checked={mode === "direct"}
              onChange={() => setMode("direct")}
            />{" "}
            Direct purchase
          </label>
          <label>
            <input
              type="radio"
              checked={mode === "retailer_partner"}
              onChange={() => setMode("retailer_partner")}
            />{" "}
            Partner with a retailer
          </label>
        </div>
        {mode === "retailer_partner" && (
          <p className="checkout-retailer">
            {eligible.isLoading
              ? "Checking retailer eligibility\u2026"
              : eligible.isError
                ? "Eligible retailers could not be verified. Please try again shortly."
                : selectedRetailer
                  ? `Selected retailer: ${selectedRetailer.businessName} \u00B7 ${selectedRetailer.location}`
                  : retailerId
                    ? "Selected retailer is no longer eligible. Please choose another."
                    : "No eligible retailer selected. Choose a retailer before checkout."}{" "}
            <a href="/partner-with-retailer">Change retailer</a>
          </p>
        )}
        <div className="checkout-order-summary">
          <h2>Order summary</h2>
          {catalogue.isLoading ? (
            <p>{"Loading current catalogue prices\u2026"}</p>
          ) : checkoutLines.length === 0 ? (
            <p>Your cart is empty. Add bales from the marketplace first.</p>
          ) : checkoutLines.some(line => !line.listing) ? (
            <p>
              One or more cart items are no longer listed. Return to your cart
              to review.
            </p>
          ) : (
            <>
              {checkoutLines.map(line => (
                <p className="checkout-summary-line" key={line.listingId}>
                  <span>
                    {line.listing!.title} {"\u00D7"} {line.quantity}
                  </span>
                  <strong>
                    {naira(Number(line.listing!.price) * line.quantity)}
                  </strong>
                </p>
              ))}
              <p className="checkout-summary-line">
                <span>
                  {mode === "retailer_partner"
                    ? "Merchandise investment"
                    : "Merchandise subtotal"}
                </span>
                <strong>{naira(investment)}</strong>
              </p>
              <p className="checkout-summary-line">
                <span>Delivery fee</span>
                <strong>
                  {logisticsQuote.data
                    ? naira(logisticsQuote.data)
                    : deliveryState
                      ? "Calculating\u2026"
                      : "Select a state"}
                </strong>
              </p>
              <p className="checkout-summary-line payout-total">
                <span>Estimated total payable</span>
                <strong>
                  {logisticsQuote.data
                    ? naira(investment + Number(logisticsQuote.data))
                    : "\u2014"}
                </strong>
              </p>
              {mode === "retailer_partner" && (
                <>
                  <p className="checkout-summary-line">
                    <span>Fixed profit (50%)</span>
                    <strong>{naira(fixedProfit)}</strong>
                  </p>
                  <p className="checkout-summary-line payout-total">
                    <span>Total payout (150%)</span>
                    <strong>{naira(investment + fixedProfit)}</strong>
                  </p>
                </>
              )}
              <small>
                Estimate based on current listed bale prices; the server
                rechecks prices and stock when you submit. The order review
                shows the final server-calculated total before payment.
              </small>
            </>
          )}
        </div>
        <form className="form-stack checkout-form" onSubmit={submit}>
          <label>
            Buyer name
            <input
              name="buyerName"
              autoComplete="name"
              required
              minLength={2}
              maxLength={120}
            />
          </label>
          <label>
            Email
            <input
              name="buyerEmail"
              type="email"
              autoComplete="email"
              required
              maxLength={320}
            />
          </label>
          <label>
            Phone
            <input
              name="buyerPhone"
              type="tel"
              autoComplete="tel"
              required
              minLength={7}
              maxLength={48}
            />
          </label>
          <div className="form-row">
            <label>
              State
              <select
                name="deliveryState"
                required
                value={deliveryState}
                onChange={event => {
                  const selectedState =
                    nigerianStates.find(
                      state => state === event.currentTarget.value
                    ) ?? "";
                  setDeliveryState(selectedState);
                  setDeliveryLga("");
                }}
              >
                <option value="">Select a state</option>
                {nigerianStates.map(state => (
                  <option key={state} value={state}>
                    {state}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Local Government Area (LGA)
              <select
                name="deliveryLga"
                required
                disabled={!deliveryState}
                value={deliveryLga}
                onChange={event => setDeliveryLga(event.currentTarget.value)}
              >
                <option value="">Select an LGA</option>
                {deliveryLgas.map(lga => (
                  <option key={lga} value={lga}>
                    {lga}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="checkout-retailer">
            Delivery will be made to the nearest landmark within your selected
            location. Please provide an accurate location to help us coordinate
            delivery.
          </p>
          <button
            className="button button-orange"
            type="submit"
            disabled={
              place.isPending ||
              logisticsQuote.isPending ||
              !logisticsQuote.data ||
              cart.items.length === 0 ||
              catalogue.isLoading ||
              checkoutLines.some(line => !line.listing) ||
              (mode === "retailer_partner" && !retailerVerified)
            }
          >
            {place.isPending
              ? "Creating checkout\u2026"
              : "Create order and review total"}
            <ArrowRight size={16} />
          </button>
        </form>
      </section>
    </SiteShell>
  );
}
type PlaceOrderResult = {
  orderId: number;
  orderRef: string;
  investmentAmount: string;
  logisticsFee: string;
  payableAmount: string;
  profitAmount: string;
  totalPayoutAmount: string | number;
  paymentStatus: string;
};
