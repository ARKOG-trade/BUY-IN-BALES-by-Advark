import { FormEvent, useEffect, useState } from "react";
import { useLocation } from "wouter";
import { ArrowRight, CircleCheck } from "lucide-react";
import { toast } from "sonner";
import SiteShell from "@/components/SiteShell";
import { trpc } from "@/lib/trpc";
import {
  clearBrowserBankTransferRecovery,
  restoreLatestBankTransferRecovery,
  saveBrowserBankTransferRecovery,
} from "@/lib/bankTransferRecovery";
import { useMarketplaceCart } from "@/contexts/MarketplaceCartContext";
import {
  nigeriaLocations,
  nigerianStates,
  type NigerianState,
} from "@/data/nigeriaLocations";
type ReceiptContentType =
  | "image/jpeg"
  | "image/png"
  | "image/webp"
  | "application/pdf";
function isReceiptContentType(value: string): value is ReceiptContentType {
  return (
    value === "image/jpeg" ||
    value === "image/png" ||
    value === "image/webp" ||
    value === "application/pdf"
  );
}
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
  const [result, setResult] = useState<CheckoutResult | null>(
    () =>
      paymentRef || callbackFailed ? null : restoreLatestBankTransferRecovery(),
  );
  const [bankTransferRecoverySaved, setBankTransferRecoverySaved] =
    useState(true);
  const [deliveryState, setDeliveryState] = useState<NigerianState | "">("");
  const [deliveryLga, setDeliveryLga] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<"" | "bank_transfer">("");
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const deliveryLgas = deliveryState ? nigeriaLocations[deliveryState] : [];
  const bankTransferDetails = trpc.marketplace.bankTransferDetails.useQuery();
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
  const place = trpc.marketplace.placeOrder.useMutation({
    onSuccess: data => {
      setResult(data);
      if (
        data.transferReference &&
        data.customerAccessToken &&
        data.paymentExpiresAt
      ) {
        let saved = false;
        try {
          saved = saveBrowserBankTransferRecovery(data);
        } catch {
          saved = false;
        }
        setBankTransferRecoverySaved(saved);
        if (!saved) {
          toast.error(
            "The order was created, but transfer recovery could not be saved in this browser session.",
          );
        }
      }
    },
    onError: e => {
      toast.error(e.message);
    },
  });
  const bankTransferStatusMutation =
    trpc.marketplace.bankTransferStatus.useMutation({ gcTime: 0 });
  const [bankTransferStatusData, setBankTransferStatusData] =
    useState<typeof bankTransferStatusMutation.data>();
  const [bankTransferStatusError, setBankTransferStatusError] =
    useState(false);
  const transferReference = result?.transferReference;
  const customerAccessToken = result?.customerAccessToken;
  useEffect(() => {
    if (!transferReference || !customerAccessToken) {
      setBankTransferStatusData(undefined);
      return;
    }

    let cancelled = false;
    let timer: number | undefined;
    setBankTransferStatusData(undefined);
    setBankTransferStatusError(false);

    const pollStatus = async () => {
      try {
        const status = await bankTransferStatusMutation.mutateAsync({
          transferReference,
          customerAccessToken,
        });
        if (cancelled) return;
        setBankTransferStatusData(status);
        setBankTransferStatusError(false);
        if (status.status === "verified" || status.status === "expired") {
          if (!clearBrowserBankTransferRecovery(transferReference)) {
            toast.error(
              "Transfer recovery details could not be cleared from this browser session.",
            );
          }
          if (status.status === "verified") cart.clearCart();
          return;
        }
      } catch {
        if (cancelled) return;
        setBankTransferStatusError(true);
      }
      if (!cancelled) {
        timer = window.setTimeout(() => void pollStatus(), 5000);
      }
    };

    void pollStatus();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [
    bankTransferStatusMutation.mutateAsync,
    cart.clearCart,
    customerAccessToken,
    transferReference,
  ]);
  const notifyBankTransfer = trpc.marketplace.notifyBankTransfer.useMutation({
    onSuccess: () => {
      toast.success("Transfer notification submitted for admin review.");
      setReceiptFile(null);
    },
    onError: () =>
      toast.error("Transfer notification could not be submitted. Please retry."),
  });
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!cart.items.length) {
      toast.error("Your cart is empty.");
      return;
    }
    if (paymentMethod !== "bank_transfer") {
      toast.error("Select Direct Bank Transfer to continue.");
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
      paymentProvider: "bank_transfer",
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
  const showPaystackResult = Boolean(paymentRef || callbackFailed);
  if (result && transferReference && customerAccessToken) {
    return (
      <SiteShell>
        <section className="checkout-result">
          {bankTransferStatusData?.status === "verified" ? (
            <CircleCheck size={36} />
          ) : null}
          <p className="eyebrow">
            {bankTransferStatusData?.status === "verified"
              ? "PAYMENT VERIFIED"
              : "DIRECT BANK TRANSFER"}
          </p>
          <h1>Order {result.orderRef}</h1>
          <p>
            {bankTransferStatusData?.status === "verified"
              ? "Your transfer has been verified and the order is funded."
              : bankTransferStatusData?.status === "expired"
                ? "The one-hour payment reservation has expired and stock was released."
                : "Transfer notification does not confirm payment. We will confirm the order only after an administrator verifies the bank credit."}
          </p>
          {!bankTransferRecoverySaved && (
            <aside
                className="mb-6 rounded-lg border-2 border-amber-700 bg-amber-50 p-5 text-amber-950 shadow-sm"
                role="alert"
                aria-live="assertive"
            >
                <h2 className="mb-2 text-lg font-bold">
                  Important: keep this browser tab open
                </h2>
                <p>
                  We could not save transfer recovery details for this browser
                  session. Refreshing or closing this tab may prevent you from
                  checking payment status or submitting your transfer
                  notification. Retain your order reference{" "}
                  <strong>{result.orderRef}</strong> and transfer reference{" "}
                  <strong>{transferReference}</strong>. This does not cancel your
                  order or payment.
                </p>
            </aside>
          )}
          <div className="payout-summary">
            <p>
              Beneficiary <strong>{bankTransferDetails.data?.beneficiary}</strong>
            </p>
            <p>
              Bank <strong>{bankTransferDetails.data?.bankName}</strong>
            </p>
            <p>
              Account number{" "}
              <strong>{bankTransferDetails.data?.accountNumber}</strong>
            </p>
            <p>
              Exact amount{" "}
              <strong>{naira(result.payableAmount)}</strong>
            </p>
            <p>
              Transfer reference <strong>{result.transferReference}</strong>
            </p>
            <p>
              Pay before{" "}
              <strong>
                {result.paymentExpiresAt
                  ? new Date(String(result.paymentExpiresAt)).toLocaleString()
                  : "—"}
              </strong>
            </p>
          </div>
          {bankTransferStatusError && (
            <p role="alert">
              Transfer status could not be refreshed. Retrying automatically.
            </p>
          )}
          {bankTransferStatusData?.status !== "verified" &&
            bankTransferStatusData?.status !== "expired" && (
              <form
                className="form-stack checkout-form"
                onSubmit={async event => {
                  event.preventDefault();
                  let receipt:
                    | {
                        fileName: string;
                        contentType:
                          | "image/jpeg"
                          | "image/png"
                          | "image/webp"
                          | "application/pdf";
                        base64: string;
                      }
                    | undefined;
                  if (receiptFile) {
                    const contentType = receiptFile.type;
                    if (
                      !isReceiptContentType(contentType) ||
                      receiptFile.size > 4 * 1024 * 1024
                    ) {
                      toast.error("Attach a JPEG, PNG, WebP, or PDF up to 4 MiB.");
                      return;
                    }
                    try {
                      const dataUrl = await new Promise<string>(
                        (resolve, reject) => {
                          const reader = new FileReader();
                          reader.onload = () =>
                            typeof reader.result === "string"
                              ? resolve(reader.result)
                              : reject(new Error("Could not read the receipt."));
                          reader.onerror = () =>
                            reject(new Error("Could not read the receipt."));
                          reader.readAsDataURL(receiptFile);
                        },
                      );
                      receipt = {
                        fileName: receiptFile.name,
                        contentType,
                        base64: dataUrl.split(",", 2)[1] ?? "",
                      };
                    } catch (error) {
                      toast.error(
                        error instanceof Error
                          ? error.message
                          : "Could not read the receipt.",
                      );
                      return;
                    }
                  }
                  notifyBankTransfer.mutate({
                    transferReference,
                    customerAccessToken,
                    ...(receipt ? { receipt } : {}),
                  });
                }}
              >
                <label>
                  Receipt (optional)
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,application/pdf"
                    onChange={event =>
                      setReceiptFile(event.currentTarget.files?.[0] ?? null)
                    }
                  />
                </label>
                {receiptFile && <small>{receiptFile.name}</small>}
                {bankTransferStatusData?.status === "rejected" && (
                  <p role="alert">
                    The previous transfer notification was rejected. You may
                    submit a corrected transfer notification.
                  </p>
                )}
                <button
                  className="button button-orange"
                  type="submit"
                  disabled={
                    notifyBankTransfer.isPending
                  }
                >
                  {notifyBankTransfer.isPending
                    ? "Submitting notification…"
                    : "I've made the transfer"}
                </button>
              </form>
            )}
          <a className="button button-dark" href="/">
            Return to marketplace
          </a>
        </section>
      </SiteShell>
    );
  }
  if (showPaystackResult)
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
            <p>
              Payment was not completed. New orders can be placed with Direct
              Bank Transfer.
            </p>
          ) : paymentStatus.isError ? (
            <p>
              Payment status could not be loaded. Check the reference or retry
              the status check.
            </p>
          ) : paymentStatus.isLoading ? (
            <p>{"Checking payment status\u2026"}</p>
          ) : callbackFailed && !paymentRef ? (
            <p>
              We could not verify the payment return. No order has been
              confirmed.
            </p>
          ) : (
            <p>
              Payment is pending. This page will show confirmation only after
              the server verifies the existing payment.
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
          Review your order, then select Direct Bank Transfer to create it and
          reserve stock for one hour.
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
                rechecks prices, logistics, retailer eligibility, and stock
                when you select the payment method and place the order.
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
          <fieldset className="checkout-mode">
            <legend>Payment method</legend>
            <label>
              <input
                type="radio"
                name="paymentMethod"
                value="bank_transfer"
                checked={paymentMethod === "bank_transfer"}
                disabled={!bankTransferDetails.data}
                onChange={() => setPaymentMethod("bank_transfer")}
              />{" "}
              Direct Bank Transfer
            </label>
            {bankTransferDetails.isLoading ? (
              <small>Loading bank transfer details…</small>
            ) : bankTransferDetails.isError ? (
              <small role="alert">
                Bank transfer checkout is temporarily unavailable.
              </small>
            ) : !bankTransferDetails.data ? (
              <small role="alert">
                Bank transfer details have not been configured yet.
              </small>
            ) : (
              <small>
                Beneficiary: {bankTransferDetails.data.beneficiary} ·{" "}
                {bankTransferDetails.data.bankName}
              </small>
            )}
          </fieldset>
          <button
            className="button button-orange"
            type="submit"
            disabled={
              place.isPending ||
              logisticsQuote.isPending ||
              !logisticsQuote.data ||
              paymentMethod !== "bank_transfer" ||
              !bankTransferDetails.data ||
              cart.items.length === 0 ||
              catalogue.isLoading ||
              checkoutLines.some(line => !line.listing) ||
              (mode === "retailer_partner" && !retailerVerified)
            }
          >
            {place.isPending
              ? "Creating order and reserving stock…"
              : "Place order and reserve stock for one hour"}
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
  transferReference?: string;
  customerAccessToken?: string;
  paymentExpiresAt?: Date | string;
};

type CheckoutResult = Partial<PlaceOrderResult> &
  Pick<PlaceOrderResult, "orderRef" | "payableAmount">;
