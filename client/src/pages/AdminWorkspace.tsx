import { useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Search,
  ShieldAlert,
  ExternalLink,
  Info,
} from "lucide-react";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";

type PageResult = {
  page: number;
  pageSize: number;
  total: number;
};

const paymentStatuses = [
  "initialized",
  "successful",
  "failed",
  "expired",
  "refund_required",
  "reconciliation_required",
] as const;

const workspaceLinks = [
  ["Overview", "#admin-overview"],
  ["Orders", "#admin-orders"],
  ["Payments", "#admin-payments"],
  ["Bank transfers", "#admin-bank-transfers"],
  ["Attention", "#admin-attention"],
  ["Listings & inventory", "#admin-inventory"],
  ["Customers & retailers", "#admin-customers"],
  ["Supplier management", "#admin-suppliers"],
  ["Retailer approvals", "#admin-retailer-approvals"],
  ["Off-site payment review", "#admin-manual-payments"],
  ["Repayments", "#admin-repayments"],
  ["Reserve", "#admin-reserve"],
  ["Administration & security", "#admin-security"],
] as const;

function formatMoney(value: string | number | bigint, currency = "NGN") {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency,
    minimumFractionDigits: currency === "JPY" ? 0 : 2,
    maximumFractionDigits: currency === "JPY" ? 0 : 2,
  }).format(Number(value));
}

function dateTime(value: Date | null | undefined) {
  return value ? new Date(value).toLocaleString() : "—";
}

function Status({ value }: { value: string }) {
  return (
    <span className={`admin-status admin-status-${value}`}>
      {value.replaceAll("_", " ")}
    </span>
  );
}

function Pager({
  page,
  pageSize,
  total,
  isFetching,
  onPageChange,
}: PageResult & {
  isFetching: boolean;
  onPageChange: (page: number) => void;
}) {
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="admin-pager">
      <span>
        {total === 0
          ? "No records"
          : `${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)} of ${total}`}
      </span>
      <div>
        <button
          type="button"
          className="button button-light"
          disabled={page <= 1 || isFetching}
          onClick={() => onPageChange(page - 1)}
        >
          <ChevronLeft size={15} /> Previous
        </button>
        <span>Page {page} of {lastPage}</span>
        <button
          type="button"
          className="button button-light"
          disabled={page >= lastPage || isFetching}
          onClick={() => onPageChange(page + 1)}
        >
          Next <ChevronRight size={15} />
        </button>
      </div>
    </div>
  );
}

function TableState({
  isLoading,
  isError,
  error,
  isEmpty,
}: {
  isLoading: boolean;
  isError: boolean;
  error: { message: string } | null;
  isEmpty: boolean;
}) {
  if (isLoading) return <p className="admin-table-state">Loading records…</p>;
  if (isError) {
    return (
      <p className="admin-table-state admin-table-error">
        Could not load records: {error?.message ?? "Please retry."}
      </p>
    );
  }
  if (isEmpty) return <p className="admin-table-state">No matching records.</p>;
  return null;
}

export function AdminWorkspaceNavigation({ role }: { role?: string }) {
  const visibleLinks =
    role === "super_admin"
      ? workspaceLinks
      : workspaceLinks.filter(
          ([label]) =>
            label !== "Bank transfers" &&
            label !== "Repayments" &&
            label !== "Administration & security",
        );

  return (
    <nav className="admin-workspace-nav" aria-label="Admin workspace sections">
      {visibleLinks.map(([label, href]) => (
        <a key={href} href={href}>
          {label}
        </a>
      ))}
    </nav>
  );
}

export default function AdminWorkspace({ role }: { role?: string }) {
  const [orderSearch, setOrderSearch] = useState("");
  const [orderMode, setOrderMode] = useState<
    "" | "direct" | "retailer_partner" | "customer_funded"
  >("");
  const [orderPaymentStatus, setOrderPaymentStatus] = useState<
    "" | "pending" | "confirmed" | "rejected"
  >("");
  const [orderStatus, setOrderStatus] = useState<
    "" | "payment_pending" | "funded" | "cancelled"
  >("");
  const [orderPage, setOrderPage] = useState(1);
  const [paymentSearch, setPaymentSearch] = useState("");
  const [paymentStatus, setPaymentStatus] = useState<
    "" | (typeof paymentStatuses)[number]
  >("");
  const [paymentPage, setPaymentPage] = useState(1);
  const [bankTransferSearch, setBankTransferSearch] = useState("");
  const [bankTransferStatus, setBankTransferStatus] = useState<
    "" | "pending" | "customer_notified" | "verified" | "rejected" | "expired"
  >("");
  const [bankTransferPage, setBankTransferPage] = useState(1);
  const [receiptPaymentId, setReceiptPaymentId] = useState<number | null>(null);
  const [inventorySearch, setInventorySearch] = useState("");
  const [inventoryStatus, setInventoryStatus] = useState<
    "" | "published" | "archived"
  >("");
  const [inventoryPage, setInventoryPage] = useState(1);
  const [customerSearch, setCustomerSearch] = useState("");
  const [customerPage, setCustomerPage] = useState(1);
  const [retailerSearch, setRetailerSearch] = useState("");
  const [retailerStatus, setRetailerStatus] = useState<
    "" | "pending" | "approved" | "rejected"
  >("");
  const [retailerPage, setRetailerPage] = useState(1);
  const [supplierSearch, setSupplierSearch] = useState("");
  const [supplierPage, setSupplierPage] = useState(1);
  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(null);
  const [expandedOverviewMetrics, setExpandedOverviewMetrics] = useState<Record<string, boolean>>({});

  const overview = trpc.admin.workspaceOverview.useQuery();
  const orders = trpc.admin.marketplaceOrders.useQuery({
    page: orderPage,
    pageSize: 20,
    search: orderSearch || undefined,
    mode: orderMode || undefined,
    paymentStatus: orderPaymentStatus || undefined,
    orderStatus: orderStatus || undefined,
  });
  const payments = trpc.admin.paystackTransactions.useQuery({
    page: paymentPage,
    pageSize: 20,
    search: paymentSearch || undefined,
    status: paymentStatus || undefined,
  });
  const bankTransfers = trpc.admin.bankTransferPayments.useQuery(
    {
      page: bankTransferPage,
      pageSize: 20,
      search: bankTransferSearch || undefined,
      status: bankTransferStatus || undefined,
    },
    { enabled: role === "super_admin" },
  );
  const bankTransferReceipt = trpc.admin.bankTransferReceipt.useQuery(
    { paymentId: receiptPaymentId ?? 1 },
    {
      enabled: role === "super_admin" && receiptPaymentId !== null,
      refetchInterval: 30_000,
    },
  );
  const verifyBankTransfer = trpc.admin.verifyBankTransfer.useMutation({
    onSuccess: async result => {
      toast.success(
        result.alreadyVerified
          ? "This transfer was already verified."
          : "Bank transfer verified and order funded.",
      );
      await Promise.all([
        bankTransfers.refetch(),
        orders.refetch(),
        overview.refetch(),
      ]);
    },
    onError: error => toast.error(error.message),
  });
  const rejectBankTransfer = trpc.admin.rejectBankTransfer.useMutation({
    onSuccess: async () => {
      toast.success("Bank transfer rejected. The stock hold remains unchanged.");
      await bankTransfers.refetch();
    },
    onError: error => toast.error(error.message),
  });
  const attention = trpc.admin.paystackTransactions.useQuery({
    page: 1,
    pageSize: 50,
    attentionOnly: true,
  });
  const inventory = trpc.admin.listingInventory.useQuery({
    page: inventoryPage,
    pageSize: 20,
    search: inventorySearch || undefined,
    status: inventoryStatus || undefined,
  });
  const customers = trpc.admin.customers.useQuery({
    page: customerPage,
    pageSize: 20,
    search: customerSearch || undefined,
  });
  const retailers = trpc.admin.retailers.useQuery({
    page: retailerPage,
    pageSize: 20,
    search: retailerSearch || undefined,
    approvalStatus: retailerStatus || undefined,
  });
  const suppliers = trpc.admin.suppliers.useQuery({
    page: supplierPage,
    pageSize: 20,
    search: supplierSearch || undefined,
  });
  const orderDetails = trpc.admin.marketplaceOrderDetails.useQuery(
    { orderId: selectedOrderId ?? 1 },
    { enabled: selectedOrderId !== null },
  );

  return (
    <>
      <section className="admin-workspace-section" id="admin-overview">
        <div className="admin-section-heading">
          <div>
            <p className="eyebrow">Operations overview</p>
            <h2>Marketplace at a glance</h2>
          </div>
          <span className="admin-section-caption">Live records · read-only metrics</span>
        </div>
        {overview.isError ? (
          <p className="admin-table-state admin-table-error">
            Could not load the overview: {overview.error.message}
          </p>
        ) : (
          <div className="admin-metric-grid">
            <article className="admin-metric-card">
              <div className="admin-metric-summary">
                <span>Total marketplace orders</span>
                <button type="button" className="admin-metric-info" aria-label="Show order metric details" aria-expanded={!!expandedOverviewMetrics.orders} onClick={() => setExpandedOverviewMetrics((current) => ({ ...current, orders: !current.orders }))}>
                  <Info size={15} />
                </button>
              </div>
              <strong>{overview.isLoading ? "—" : overview.data?.totalOrders ?? 0}</strong>
              <div className={`admin-metric-detail ${expandedOverviewMetrics.orders ? "is-expanded" : ""}`}>
                <small>All order modes and statuses</small>
              </div>
            </article>
            <article className="admin-metric-card">
              <div className="admin-metric-summary">
                <span>Payments received</span>
                <button type="button" className="admin-metric-info" aria-label="Show payment metric details" aria-expanded={!!expandedOverviewMetrics.received} onClick={() => setExpandedOverviewMetrics((current) => ({ ...current, received: !current.received }))}>
                  <Info size={15} />
                </button>
              </div>
              <strong>{overview.isLoading ? "—" : formatMoney(overview.data?.paymentsReceived ?? "0")}</strong>
              <div className={`admin-metric-detail ${expandedOverviewMetrics.received ? "is-expanded" : ""}`}>
                <small>Confirmed marketplace order value</small>
              </div>
            </article>
            <article className="admin-metric-card">
              <div className="admin-metric-summary">
                <span>Pending payments</span>
                <button type="button" className="admin-metric-info" aria-label="Show pending payment details" aria-expanded={!!expandedOverviewMetrics.pending} onClick={() => setExpandedOverviewMetrics((current) => ({ ...current, pending: !current.pending }))}>
                  <Info size={15} />
                </button>
              </div>
              <strong>{overview.isLoading ? "—" : overview.data?.pendingPayments ?? 0}</strong>
              <div className={`admin-metric-detail ${expandedOverviewMetrics.pending ? "is-expanded" : ""}`}>
                <small>Orders awaiting payment confirmation</small>
              </div>
            </article>
            <article className="admin-metric-card admin-metric-attention">
              <div className="admin-metric-summary">
                <span>Orders requiring attention</span>
                <button type="button" className="admin-metric-info" aria-label="Show attention metric details" aria-expanded={!!expandedOverviewMetrics.attention} onClick={() => setExpandedOverviewMetrics((current) => ({ ...current, attention: !current.attention }))}>
                  <Info size={15} />
                </button>
              </div>
              <strong>{overview.isLoading ? "—" : overview.data?.ordersRequiringAttention ?? 0}</strong>
              <div className={`admin-metric-detail ${expandedOverviewMetrics.attention ? "is-expanded" : ""}`}>
                <small>Failed, refund, or reconciliation cases</small>
              </div>
            </article></div>
        )}
      </section>

      <section className="admin-workspace-section" id="admin-orders">
        <div className="admin-section-heading">
          <div>
            <p className="eyebrow">Marketplace operations</p>
            <h2>Orders</h2>
          </div>
          <span className="admin-section-caption">
            {orders.data?.total ?? 0} records
          </span>
        </div>
        <div className="admin-table-filters">
          <label className="admin-search">
            <Search size={16} />
            <input
              value={orderSearch}
              placeholder="Search order, buyer, or email"
              aria-label="Search orders"
              onChange={event => {
                setOrderSearch(event.target.value);
                setOrderPage(1);
              }}
            />
          </label>
          <select
            aria-label="Filter order mode"
            value={orderMode}
            onChange={event => {
              setOrderMode(event.target.value as typeof orderMode);
              setOrderPage(1);
            }}
          >
            <option value="">All modes</option>
            <option value="direct">Direct</option>
            <option value="retailer_partner">Retailer partner</option>
            <option value="customer_funded">Customer funded</option>
          </select>
          <select
            aria-label="Filter payment status"
            value={orderPaymentStatus}
            onChange={event => {
              setOrderPaymentStatus(event.target.value as typeof orderPaymentStatus);
              setOrderPage(1);
            }}
          >
            <option value="">All payment statuses</option>
            <option value="pending">Pending</option>
            <option value="confirmed">Confirmed</option>
            <option value="rejected">Rejected</option>
          </select>
          <select
            aria-label="Filter order status"
            value={orderStatus}
            onChange={event => {
              setOrderStatus(event.target.value as typeof orderStatus);
              setOrderPage(1);
            }}
          >
            <option value="">All order statuses</option>
            <option value="payment_pending">Payment pending</option>
            <option value="funded">Funded</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </div>
        <TableState
          isLoading={orders.isLoading}
          isError={orders.isError}
          error={orders.error}
          isEmpty={!orders.data?.rows.length}
        />
        {orders.data?.rows.length ? (
          <>
            <div className="admin-data-table-wrap">
              <table className="admin-data-table">
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>Buyer</th>
                    <th>Items</th>
                    <th>Subtotal</th>
                    <th>Delivery</th>
                    <th>Payable</th>
                    <th>Mode</th>
                    <th>Payment</th>
                    <th>Order status</th>
                    <th>Date</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {orders.data.rows.map(order => (
                    <tr key={order.id}>
                      <td><strong>{order.orderRef}</strong></td>
                      <td>{order.buyerName}</td>
                      <td>
                        {order.items.map(item => `${item.title} × ${item.quantity}`).join(", ") || "—"}
                      </td>
                      <td>{formatMoney(order.investmentAmount)}</td>
                      <td>{formatMoney(order.logisticsFee)}</td>
                      <td>{formatMoney(order.payableAmount)}</td>
                      <td>{order.mode.replaceAll("_", " ")}</td>
                      <td><Status value={order.paymentStatus} /></td>
                      <td><Status value={order.status} /></td>
                      <td>{dateTime(order.createdAt)}</td>
                      <td>
                        <button
                          type="button"
                          className="admin-link-button"
                          onClick={() => setSelectedOrderId(order.id)}
                        >
                          Open
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager
              {...orders.data}
              isFetching={orders.isFetching}
              onPageChange={setOrderPage}
            />
          </>
        ) : null}
      </section>

      <section className="admin-workspace-section" id="admin-payments">
        <div className="admin-section-heading">
          <div>
            <p className="eyebrow">Paystack activity</p>
            <h2>Payments & transactions</h2>
          </div>
          <span className="admin-section-caption">
            {payments.data?.total ?? 0} attempts
          </span>
        </div>
        <div className="admin-table-filters">
          <label className="admin-search">
            <Search size={16} />
            <input
              value={paymentSearch}
              placeholder="Search reference, order, or transaction ID"
              aria-label="Search Paystack transactions"
              onChange={event => {
                setPaymentSearch(event.target.value);
                setPaymentPage(1);
              }}
            />
          </label>
          <select
            aria-label="Filter Paystack status"
            value={paymentStatus}
            onChange={event => {
              setPaymentStatus(event.target.value as typeof paymentStatus);
              setPaymentPage(1);
            }}
          >
            <option value="">All payment statuses</option>
            {paymentStatuses.map(status => (
              <option value={status} key={status}>
                {status.replaceAll("_", " ")}
              </option>
            ))}
          </select>
        </div>
        <TableState
          isLoading={payments.isLoading}
          isError={payments.isError}
          error={payments.error}
          isEmpty={!payments.data?.rows.length}
        />
        {payments.data?.rows.length ? (
          <>
            <div className="admin-data-table-wrap">
              <table className="admin-data-table">
                <thead>
                  <tr>
                    <th>Reference</th>
                    <th>Order</th>
                    <th>Amount</th>
                    <th>Currency</th>
                    <th>Transaction ID</th>
                    <th>Status</th>
                    <th>Date</th>
                  </tr>
                </thead>
                <tbody>
                  {payments.data.rows.map(payment => (
                    <tr key={payment.id}>
                      <td><strong>{payment.reference}</strong></td>
                      <td>{payment.orderRef}</td>
                      <td>{formatMoney(Number(payment.amount) / 100, payment.currency)}</td>
                      <td>{payment.currency}</td>
                      <td>{payment.transactionId ?? payment.observedTransactionId ?? "—"}</td>
                      <td><Status value={payment.status} /></td>
                      <td>{dateTime(payment.paidAt ?? payment.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager
              {...payments.data}
              isFetching={payments.isFetching}
              onPageChange={setPaymentPage}
            />
          </>
        ) : null}
      </section>

      {role === "super_admin" ? (
        <section
          className="admin-workspace-section"
          id="admin-bank-transfers"
        >
          <div className="admin-section-heading">
            <div>
              <p className="eyebrow">Super Admin · manual bank review</p>
              <h2>Direct bank transfers</h2>
            </div>
            <span className="admin-section-caption">
              {bankTransfers.data?.total ?? 0} transfers
            </span>
          </div>
          <p className="admin-workspace-note">
            Independently confirm the credit in the bank account before
            verifying. Customer notifications and receipts are not proof of
            payment. Rejection does not release stock before the reservation
            deadline.
          </p>
          <div className="admin-table-filters">
            <label className="admin-search">
              <Search size={16} />
              <input
                value={bankTransferSearch}
                placeholder="Search transfer reference, order, or buyer"
                aria-label="Search bank transfers"
                onChange={event => {
                  setBankTransferSearch(event.target.value);
                  setBankTransferPage(1);
                }}
              />
            </label>
            <select
              aria-label="Filter bank transfer status"
              value={bankTransferStatus}
              onChange={event => {
                setBankTransferStatus(
                  event.target.value as typeof bankTransferStatus,
                );
                setBankTransferPage(1);
              }}
            >
              <option value="">All transfer statuses</option>
              {[
                "pending",
                "customer_notified",
                "verified",
                "rejected",
                "expired",
              ].map(status => (
                <option value={status} key={status}>
                  {status.replaceAll("_", " ")}
                </option>
              ))}
            </select>
          </div>
          <TableState
            isLoading={bankTransfers.isLoading}
            isError={bankTransfers.isError}
            error={bankTransfers.error}
            isEmpty={!bankTransfers.data?.rows.length}
          />
          {bankTransfers.data?.rows.length ? (
            <>
              <div className="admin-record-list">
                {bankTransfers.data.rows.map(transfer => (
                  <article className="admin-record" key={transfer.id}>
                    <div className="admin-record-heading">
                      <div>
                        <h3>{transfer.orderRef}</h3>
                        <p>{transfer.transferReference}</p>
                      </div>
                      <Status value={transfer.paymentStatus} />
                    </div>
                    <div className="admin-record-details">
                      <p>
                        Buyer: {transfer.buyerName} · {transfer.buyerEmail} ·{" "}
                        {transfer.buyerPhone}
                      </p>
                      <p>
                        Delivery: {transfer.deliveryLocation} · Mode:{" "}
                        {transfer.mode.replaceAll("_", " ")}
                      </p>
                      <p>
                        Expected amount:{" "}
                        <strong>{formatMoney(transfer.expectedAmount)}</strong>
                        {" · "}Reservation expires:{" "}
                        {dateTime(transfer.reservationExpiresAt)}
                      </p>
                      <p>
                        Customer notified:{" "}
                        {dateTime(transfer.customerNotifiedAt)}
                      </p>
                      <ul>
                        {transfer.items.map((item, index) => (
                          <li key={`${transfer.id}-${index}`}>
                            {item.title} × {item.quantity} ·{" "}
                            {formatMoney(item.lineAmount)}
                          </li>
                        ))}
                      </ul>
                      {transfer.receiptFileName && (
                        <div>
                          {receiptPaymentId === transfer.id &&
                          bankTransferReceipt.data ? (
                            <a
                              href={bankTransferReceipt.data.url}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              View receipt: {transfer.receiptFileName}
                            </a>
                          ) : (
                            <button
                              type="button"
                              className="admin-link-button"
                              onClick={() => setReceiptPaymentId(transfer.id)}
                            >
                              Load receipt: {transfer.receiptFileName}
                            </button>
                          )}
                          {receiptPaymentId === transfer.id &&
                            bankTransferReceipt.isError && (
                              <p role="alert">
                                Could not load receipt:{" "}
                                {bankTransferReceipt.error.message}
                              </p>
                            )}
                        </div>
                      )}
                      {transfer.verifiedAt && (
                        <small>
                          Verified {dateTime(transfer.verifiedAt)} by Super
                          Admin #{transfer.verifiedByAdminId}
                        </small>
                      )}
                      {transfer.rejectionReason && (
                        <small>
                          Previous rejection: {transfer.rejectionReason}
                        </small>
                      )}
                    </div>
                    {["pending", "customer_notified"].includes(
                      transfer.paymentStatus,
                    ) && (
                      <div className="admin-record-actions">
                        <button
                          type="button"
                          className="button button-orange"
                          disabled={verifyBankTransfer.isPending}
                          onClick={() => {
                            if (
                              window.confirm(
                                "Confirm that you independently checked the bank account and verified the actual credit for this exact transfer?",
                              )
                            ) {
                              verifyBankTransfer.mutate({
                                paymentId: transfer.id,
                              });
                            }
                          }}
                        >
                          Verify actual bank credit
                        </button>
                        <button
                          type="button"
                          className="button button-light"
                          disabled={rejectBankTransfer.isPending}
                          onClick={() => {
                            const reason = window.prompt(
                              "Reason for rejecting this transfer:",
                            );
                            if (reason?.trim()) {
                              rejectBankTransfer.mutate({
                                paymentId: transfer.id,
                                reason: reason.trim(),
                              });
                            }
                          }}
                        >
                          Reject transfer
                        </button>
                      </div>
                    )}
                  </article>
                ))}
              </div>
              <Pager
                {...bankTransfers.data}
                isFetching={bankTransfers.isFetching}
                onPageChange={setBankTransferPage}
              />
            </>
          ) : null}
        </section>
      ) : null}

      <section className="admin-workspace-section" id="admin-attention">
        <div className="admin-section-heading">
          <div>
            <p className="eyebrow">Manual review only</p>
            <h2><ShieldAlert size={22} /> Attention queue</h2>
          </div>
          <span className="admin-section-caption">
            No payment or refund action is automatic
          </span>
        </div>
        <p className="admin-workspace-note">
          Failed attempts, duplicate transaction evidence, and successful charges
          requiring refund or reconciliation are shown for investigation only.
        </p>
        <TableState
          isLoading={attention.isLoading}
          isError={attention.isError}
          error={attention.error}
          isEmpty={!attention.data?.rows.length}
        />
        {attention.data?.rows.length ? (
          <div className="admin-data-table-wrap">
            <table className="admin-data-table">
              <thead>
                <tr>
                  <th>Review reason</th>
                  <th>Reference</th>
                  <th>Order</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th>Transaction evidence</th>
                  <th>Date</th>
                </tr>
              </thead>
              <tbody>
                {attention.data.rows.map(payment => {
                  const reason =
                    payment.status === "failed"
                      ? "Failed payment"
                      : payment.status === "reconciliation_required"
                        ? "Reconciliation required"
                        : payment.observedTransactionId
                          ? "Duplicate transaction observed"
                          : "Successful charge · refund review";
                  return (
                    <tr key={payment.id}>
                      <td><strong>{reason}</strong></td>
                      <td>{payment.reference}</td>
                      <td>{payment.orderRef}</td>
                      <td>{formatMoney(Number(payment.amount) / 100, payment.currency)}</td>
                      <td><Status value={payment.status} /></td>
                      <td>
                        {payment.observedTransactionId ??
                          payment.transactionId ??
                          "No transaction ID recorded"}
                      </td>
                      <td>{dateTime(payment.paidAt ?? payment.createdAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>

      <section className="admin-workspace-section" id="admin-inventory">
        <div className="admin-section-heading">
          <div>
            <p className="eyebrow">Catalogue operations</p>
            <h2>Listings & inventory</h2>
          </div>
          <span className="admin-section-caption">
            {inventory.data?.total ?? 0} listings
          </span>
        </div>
        <div className="admin-table-filters">
          <label className="admin-search">
            <Search size={16} />
            <input
              value={inventorySearch}
              placeholder="Search listing or supplier"
              aria-label="Search inventory"
              onChange={event => {
                setInventorySearch(event.target.value);
                setInventoryPage(1);
              }}
            />
          </label>
          <select
            aria-label="Filter listing status"
            value={inventoryStatus}
            onChange={event => {
              setInventoryStatus(event.target.value as typeof inventoryStatus);
              setInventoryPage(1);
            }}
          >
            <option value="">All listing statuses</option>
            <option value="published">Published</option>
            <option value="archived">Archived</option>
          </select>
        </div>
        <TableState
          isLoading={inventory.isLoading}
          isError={inventory.isError}
          error={inventory.error}
          isEmpty={!inventory.data?.rows.length}
        />
        {inventory.data?.rows.length ? (
          <>
            <div className="admin-data-table-wrap">
              <table className="admin-data-table">
                <thead>
                  <tr>
                    <th>Listing</th>
                    <th>Supplier</th>
                    <th>Category</th>
                    <th>Price</th>
                    <th>Available stock</th>
                    <th>Status</th>
                    <th>Created</th>
                  </tr>
                </thead>
                <tbody>
                  {inventory.data.rows.map(listing => (
                    <tr key={listing.id}>
                      <td><strong>{listing.title}</strong></td>
                      <td>{listing.supplierName}</td>
                      <td>{listing.category}</td>
                      <td>{formatMoney(listing.price, listing.currency)}</td>
                      <td>{listing.quantityAvailable}</td>
                      <td><Status value={listing.status} /></td>
                      <td>{dateTime(listing.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager
              {...inventory.data}
              isFetching={inventory.isFetching}
              onPageChange={setInventoryPage}
            />
          </>
        ) : null}
      </section>

      <section className="admin-workspace-section" id="admin-customers">
        <div className="admin-section-heading">
          <div>
            <p className="eyebrow">People & access</p>
            <h2>Customers & retailers</h2>
          </div>
        </div>
        <div className="admin-people-grid">
          <div className="admin-workspace-panel">
            <div className="admin-subheading">
              <h3>Marketplace customers</h3>
              <span>{customers.data?.total ?? 0} customers</span>
            </div>
            <label className="admin-search">
              <Search size={16} />
              <input
                value={customerSearch}
                placeholder="Search customer name or email"
                aria-label="Search customers"
                onChange={event => {
                  setCustomerSearch(event.target.value);
                  setCustomerPage(1);
                }}
              />
            </label>
            <TableState
              isLoading={customers.isLoading}
              isError={customers.isError}
              error={customers.error}
              isEmpty={!customers.data?.rows.length}
            />
            {customers.data?.rows.length ? (
              <>
                <div className="admin-data-table-wrap">
                  <table className="admin-data-table">
                    <thead><tr><th>Customer</th><th>Email</th><th>Orders</th><th>Last order</th></tr></thead>
                    <tbody>
                      {customers.data.rows.map(customer => (
                        <tr key={customer.email}>
                          <td>{customer.name}</td>
                          <td>{customer.email}</td>
                          <td>{customer.orderCount}</td>
                          <td>{dateTime(customer.lastOrderAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Pager {...customers.data} isFetching={customers.isFetching} onPageChange={setCustomerPage} />
              </>
            ) : null}
          </div>
          <div className="admin-workspace-panel">
            <div className="admin-subheading">
              <h3>Retailer accounts</h3>
              <span>{retailers.data?.total ?? 0} retailers</span>
            </div>
            <div className="admin-table-filters">
              <label className="admin-search">
                <Search size={16} />
                <input
                  value={retailerSearch}
                  placeholder="Search retailer"
                  aria-label="Search retailers"
                  onChange={event => {
                    setRetailerSearch(event.target.value);
                    setRetailerPage(1);
                  }}
                />
              </label>
              <select
                aria-label="Filter retailer approval"
                value={retailerStatus}
                onChange={event => {
                  setRetailerStatus(event.target.value as typeof retailerStatus);
                  setRetailerPage(1);
                }}
              >
                <option value="">All approvals</option>
                <option value="pending">Pending</option>
                <option value="approved">Approved</option>
                <option value="rejected">Rejected</option>
              </select>
            </div>
            <TableState
              isLoading={retailers.isLoading}
              isError={retailers.isError}
              error={retailers.error}
              isEmpty={!retailers.data?.rows.length}
            />
            {retailers.data?.rows.length ? (
              <>
                <div className="admin-data-table-wrap">
                  <table className="admin-data-table">
                    <thead><tr><th>Retailer</th><th>Business</th><th>Location</th><th>Status</th></tr></thead>
                    <tbody>
                      {retailers.data.rows.map(retailer => (
                        <tr key={retailer.id}>
                          <td>{retailer.fullName}<small>{retailer.email}</small></td>
                          <td>{retailer.businessName}</td>
                          <td>{retailer.location}</td>
                          <td><Status value={retailer.approvalStatus ?? "pending"} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Pager {...retailers.data} isFetching={retailers.isFetching} onPageChange={setRetailerPage} />
              </>
            ) : null}
          </div>
        </div>
      </section>

      <section className="admin-workspace-section" id="admin-suppliers">
        <div className="admin-section-heading">
          <div>
            <p className="eyebrow">Supply network</p>
            <h2>Supplier management</h2>
          </div>
          <span className="admin-section-caption">
            {suppliers.data?.total ?? 0} suppliers
          </span>
        </div>
        <div className="admin-table-filters">
          <label className="admin-search">
            <Search size={16} />
            <input
              value={supplierSearch}
              placeholder="Search supplier, business, or email"
              aria-label="Search suppliers"
              onChange={event => {
                setSupplierSearch(event.target.value);
                setSupplierPage(1);
              }}
            />
          </label>
        </div>
        <TableState
          isLoading={suppliers.isLoading}
          isError={suppliers.isError}
          error={suppliers.error}
          isEmpty={!suppliers.data?.rows.length}
        />
        {suppliers.data?.rows.length ? (
          <>
            <div className="admin-data-table-wrap">
              <table className="admin-data-table">
                <thead><tr><th>Supplier</th><th>Business</th><th>Location</th><th>Listings</th><th>Registered</th></tr></thead>
                <tbody>
                  {suppliers.data.rows.map(supplier => (
                    <tr key={supplier.id}>
                      <td>{supplier.fullName}<small>{supplier.email}</small></td>
                      <td>{supplier.businessName}</td>
                      <td>{supplier.location}</td>
                      <td>{supplier.listingCount}</td>
                      <td>{dateTime(supplier.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager {...suppliers.data} isFetching={suppliers.isFetching} onPageChange={setSupplierPage} />
          </>
        ) : null}
      </section>

      <section className="admin-workspace-section admin-security-section" id="admin-security">
        <div className="admin-section-heading">
          <div>
            <p className="eyebrow">Access control</p>
            <h2>Administration & security</h2>
          </div>
          <Status value={role ?? "role_unavailable"} />
        </div>
        <p>
          Workspace records and administrative actions are protected by the
          existing server-side admin permission checks. Payment attention items
          are informational and never trigger automatic payment or refund actions.
        </p>
        <div className="admin-security-actions">
          <Link className="button button-light" href="/admin/change-password">
            Change password <ExternalLink size={15} />
          </Link>
          {role === "super_admin" && (
            <a className="button button-light" href="#admin-accounts">
              Manage administrator accounts
            </a>
          )}
        </div>
      </section>

      {selectedOrderId !== null && (
        <div className="admin-modal-backdrop">
          <section
            className="admin-order-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-order-detail-title"
          >
            <div className="admin-section-heading">
              <div>
                <p className="eyebrow">Order details</p>
                <h2 id="admin-order-detail-title">
                  {orderDetails.data?.orderRef ?? "Marketplace order"}
                </h2>
              </div>
              <button
                type="button"
                className="button button-light"
                onClick={() => setSelectedOrderId(null)}
              >
                Close
              </button>
            </div>
            {orderDetails.isLoading ? (
              <p className="admin-table-state">Loading order details…</p>
            ) : orderDetails.isError ? (
              <p className="admin-table-state admin-table-error">
                Could not load details: {orderDetails.error.message}
              </p>
            ) : orderDetails.data ? (
              <>
                <div className="admin-order-detail-grid">
                  <p><span>Buyer</span><strong>{orderDetails.data.buyerName}</strong></p>
                  <p><span>Email</span><strong>{orderDetails.data.buyerEmail}</strong></p>
                  <p><span>Phone</span><strong>{orderDetails.data.buyerPhone}</strong></p>
                  <p><span>Delivery</span><strong>{orderDetails.data.deliveryLocation}</strong></p>
                  <p><span>Mode</span><strong>{orderDetails.data.mode.replaceAll("_", " ")}</strong></p>
                  <p><span>Order date</span><strong>{dateTime(orderDetails.data.createdAt)}</strong></p>
                </div>
                <div className="admin-data-table-wrap">
                  <table className="admin-data-table">
                    <thead><tr><th>Item</th><th>Quantity</th><th>Unit price</th><th>Line total</th></tr></thead>
                    <tbody>
                      {orderDetails.data.items.map((item, index) => (
                        <tr key={`${item.title}-${index}`}>
                          <td>{item.title}</td>
                          <td>{item.quantity}</td>
                          <td>{formatMoney(item.unitPrice)}</td>
                          <td>{formatMoney(item.lineAmount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="admin-order-detail-total">
                  <span>Merchandise subtotal</span>
                  <strong>{formatMoney(orderDetails.data.investmentAmount)}</strong>
                  <span>Delivery fee</span>
                  <strong>{formatMoney(orderDetails.data.logisticsFee)}</strong>
                  <span>Total payable</span>
                  <strong>{formatMoney(orderDetails.data.payableAmount)}</strong>
                </div>
              </>
            ) : (
              <p className="admin-table-state">Order not found.</p>
            )}
          </section>
        </div>
      )}
    </>
  );
}
