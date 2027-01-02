
import { useEffect, useState, type FormEvent } from "react";
import { useLocation } from "wouter";
import {
  RefreshCw,
  ShieldCheck,
  XCircle,
  CheckCircle2,
  CircleDollarSign,
  Info,
  ChevronLeft,
  ChevronRight,
  Search,
  Trash2,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import SiteShell from "@/components/SiteShell";
import { trpc } from "@/lib/trpc";
import AdminWorkspace, { AdminWorkspaceNavigation } from "./AdminWorkspace";

type ReserveCurrency = "NGN" | "GBP" | "USD" | "JPY";
type CurrencyFilter = ReserveCurrency | "all";

const reserveCurrencies: ReserveCurrency[] = ["NGN", "GBP", "USD", "JPY"];

function money(value: number) {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    maximumFractionDigits: 0,
  }).format(value || 0);
}

function moneyExact(value: string | number) {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(value) || 0);
}

function formatReserveMoney(value: string, currency: string) {
  const formatter = new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency,
    minimumFractionDigits: currency === "JPY" ? 0 : 2,
    maximumFractionDigits: currency === "JPY" ? 0 : 2,
  });
  const [whole = "0", fraction = ""] = value.split(".");
  const fractionDigits =
    formatter.resolvedOptions().maximumFractionDigits ?? 2;
  const normalizedFraction = fraction.padEnd(fractionDigits, "0").slice(
    0,
    fractionDigits
  );
  return formatter
    .formatToParts(BigInt(whole))
    .map(part =>
      part.type === "fraction" ? normalizedFraction : part.value
    )
    .join("");
}

function localDateInputValue() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function dateTime(value: Date | null | undefined) {
  return value ? new Date(value).toLocaleString() : "—";
}

function dateOnly(value: Date | null | undefined) {
  return value ? new Date(value).toLocaleDateString() : "—";
}

export default function Admin() {
  const queryClient = useQueryClient();
  const [, setLocation] = useLocation();

  // The server enforces administrator authentication.
  const dashboard = (trpc as any).admin.dashboard.useQuery();
  const adminAccount = trpc.admin.me.useQuery(undefined, { retry: false });
  const adminLogout = trpc.admin.logout.useMutation({
  onSuccess: async () => {
    await queryClient.invalidateQueries();
    setLocation("/admin/login");
  },
  onError: (error) => toast.error(error.message),
});
  const role = adminAccount.data?.role;
  const hasAdminRole = role === "admin" || role === "super_admin";

  const isSuperAdmin = role === "super_admin";

  const [expandedRetailerApprovals, setExpandedRetailerApprovals] = useState<Record<string, boolean>>({});
  const [expandedManualPayments, setExpandedManualPayments] = useState<Record<string, boolean>>({});
  const [expandedReserveBalances, setExpandedReserveBalances] = useState<Record<string, boolean>>({});
  const [expandedBuyerRefunds, setExpandedBuyerRefunds] = useState<Record<number, boolean>>({});
  const [listingManagementOpen, setListingManagementOpen] = useState(false);
  const [listingSearch, setListingSearch] = useState("");
  const [listingPendingDelete, setListingPendingDelete] = useState<any>(null);

  const [newAdmin, setNewAdmin] = useState({
    fullName: "",
    email: "",
  });

  const [temporaryPassword, setTemporaryPassword] = useState("");

  const adminAccounts = (trpc as any).admin.listAccounts.useQuery(
    undefined,
    { enabled: isSuperAdmin }
  );
  const marketplaceListingSearch = (trpc as any).admin.marketplaceListingSearch.useQuery(
    { search: listingSearch },
    { enabled: isSuperAdmin && listingManagementOpen }
  );
  const deleteMarketplaceListing = (trpc as any).admin.deleteMarketplaceListing.useMutation({
    onSuccess: async () => {
      setListingPendingDelete(null);
      await marketplaceListingSearch.refetch();
      toast.success("Marketplace listing deleted.");
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const createAdmin = (trpc as any).admin.createAccount.useMutation({
    onSuccess: async (result: any) => {
      setTemporaryPassword(result.temporaryPassword);
      setNewAdmin({ fullName: "", email: "" });
      toast.success("Administrator account created.");
      await queryClient.invalidateQueries();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const changeAdminRole = (trpc as any).admin.setAccountRole.useMutation({
    onSuccess: async () => {
      toast.success("Administrator role updated.");
      await queryClient.invalidateQueries();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const changeAdminStatus = (trpc as any).admin.setAccountActive.useMutation({
    onSuccess: async () => {
      toast.success("Administrator account status updated.");
      await queryClient.invalidateQueries();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  function submitNewAdmin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    createAdmin.mutate({
      fullName: newAdmin.fullName.trim(),
      email: newAdmin.email.trim(),
    });
  }
  const [depositCurrency, setDepositCurrency] =
    useState<CurrencyFilter>("all");
  const [depositStatus, setDepositStatus] = useState<
    "all" | "pending" | "verified" | "rejected"
  >("all");
  const [refundCurrency, setRefundCurrency] = useState<CurrencyFilter>("all");
  const [refundStatus, setRefundStatus] = useState<
    "all" | "due" | "recorded" | "verified"
  >("all");
  const [ledgerCurrency, setLedgerCurrency] =
    useState<CurrencyFilter>("all");
  const [ledgerPage, setLedgerPage] = useState(1);
  const [depositForm, setDepositForm] = useState({
    amount: "",
    currency: "NGN" as ReserveCurrency,
    paymentReference: "",
    depositDate: localDateInputValue(),
  });
  const [depositNotes, setDepositNotes] = useState<Record<number, string>>({});
  const [refundReferences, setRefundReferences] = useState<
    Record<number, string>
  >({});

  const reserveBalances = trpc.admin.getReserveBalances.useQuery(undefined, {
    enabled: hasAdminRole,
  });
  const deposits = trpc.admin.listReserveDeposits.useQuery(
    {
      page: 1,
      pageSize: 50,
      currency: depositCurrency === "all" ? undefined : depositCurrency,
      status: depositStatus === "all" ? undefined : depositStatus,
    },
    { enabled: hasAdminRole }
  );
  const refunds = trpc.admin.listBuyerRefunds.useQuery(
    {
      page: 1,
      pageSize: 50,
      currency: refundCurrency === "all" ? undefined : refundCurrency,
      status: refundStatus === "all" ? undefined : refundStatus,
    },
    { enabled: hasAdminRole }
  );
  const ledger = trpc.admin.listReserveTransactions.useQuery(
    {
      page: ledgerPage,
      pageSize: 20,
      currency: ledgerCurrency === "all" ? undefined : ledgerCurrency,
    },
    { enabled: hasAdminRole }
  );
  const balanceRows = reserveBalances.data ?? [];
  const depositRows = deposits.data ?? [];
  const refundRows = refunds.data ?? [];
  const ledgerRows = ledger.data ?? [];

  const recordDeposit = trpc.admin.recordReserveDeposit.useMutation({
    onSuccess: async () => {
      toast.success("Reserve deposit recorded.");
      setDepositForm(current => ({
        ...current,
        amount: "",
        paymentReference: "",
        depositDate: localDateInputValue(),
      }));
      await queryClient.invalidateQueries();
    },
    onError: error => toast.error(error.message),
  });

  const reviewDeposit = trpc.admin.reviewReserveDeposit.useMutation({
    onSuccess: async (_result, input) => {
      toast.success(
        input.decision === "verified"
          ? "Reserve deposit verified."
          : "Reserve deposit rejected."
      );
      setDepositNotes(current => {
        const next = { ...current };
        delete next[input.depositId];
        return next;
      });
      await queryClient.invalidateQueries();
    },
    onError: error => toast.error(error.message),
  });

  const recordRefund = trpc.admin.recordBuyerRefund.useMutation({
    onSuccess: async (_result, input) => {
      toast.success("Buyer refund payment reference recorded.");
      setRefundReferences(current => {
        const next = { ...current };
        delete next[input.refundId];
        return next;
      });
      await queryClient.invalidateQueries();
    },
    onError: error => toast.error(error.message),
  });

  const verifyRefund = trpc.admin.verifyBuyerRefund.useMutation({
    onSuccess: async () => {
      toast.success("Buyer refund verified.");
      await queryClient.invalidateQueries();
    },
    onError: error => toast.error(error.message),
  });

  const approveRetailer = (trpc as any).admin.approveRetailer.useMutation({
    onSuccess: async (_: unknown, input: { approved: boolean }) => {
      toast.success(
        input.approved ? "Retailer approved." : "Retailer rejected."
      );
      await queryClient.invalidateQueries();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const approveSupplier = (trpc as any).admin.approveSupplier.useMutation({
    onSuccess: async (_: unknown, input: { approved: boolean }) => {
      toast.success(
        input.approved ? "Supplier approved." : "Supplier rejected."
      );
      await queryClient.invalidateQueries();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const confirmPayment = (trpc as any).admin.confirmManualPayment.useMutation({
    onSuccess: async (_: unknown, input: { confirmed: boolean }) => {
      toast.success(
        input.confirmed
          ? "Off-site payment recorded as confirmed."
          : "Payment confirmation cleared."
      );
      await queryClient.invalidateQueries();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const reviewRemittance = (trpc as any).admin.reviewRemittance.useMutation({
    onSuccess: async (
      _: unknown,
      input: { status: "successful" | "failed" }
    ) => {
      toast.success(
        input.status === "successful"
          ? "Remittance marked successful."
          : "Remittance marked failed."
      );
      await queryClient.invalidateQueries();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const customerRetailerRepayments = (trpc as any).admin.pendingCustomerRetailerRepayments.useQuery(
    undefined,
    { enabled: isSuperAdmin }
  );

  const reviewCustomerRetailerRepayment = (trpc as any).admin.reviewCustomerRetailerRepayment.useMutation({
    onSuccess: async (_: unknown, input: { status: "verified" | "rejected" }) => {
      toast.success(
        input.status === "verified"
          ? "Customer-funded repayment verified."
          : "Customer-funded repayment rejected."
      );
      await queryClient.invalidateQueries();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const errorMessage = String(dashboard.error?.message ?? "");

  const denied =
    dashboard.isError &&
    /unauthor|forbidden|admin|sign.?in|unauthenticated/i.test(errorMessage);

  useEffect(() => {
    if (denied) {
      setLocation("/admin/login");
    }
  }, [denied, setLocation]);

  const data = dashboard.data as
    | {
        pendingRetailers?: any[];
        pendingSuppliers?: any[];
        pendingOrders?: any[];
        pendingRemittances?: any[];
      }
    | undefined;

  const submitDeposit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    recordDeposit.mutate({
      amount: depositForm.amount,
      currency: depositForm.currency,
      paymentReference: depositForm.paymentReference,
      depositDate: new Date(`${depositForm.depositDate}T00:00:00`),
    });
  };

  return (
    <SiteShell hideFooter>
      <section className="admin-page dashboard-page">
        <div className="dashboard-heading">
          <div>
            <p className="eyebrow">Administration</p>
            <h1>
              Admin
              <br />
              <em>workspace.</em>
            </h1>
            <p>
              Monitor marketplace orders, payment activity, inventory, and
              operational review queues.
            </p>
          </div>

         <div>
  <div className="dashboard-role-badge">
    <ShieldCheck size={17} /> Admin workspace
  </div>
  <button
    type="button"
    className="button button-dark"
    onClick={() => adminLogout.mutate()}
    disabled={adminLogout.isPending}
  >
    {adminLogout.isPending ? "Signing out..." : "Sign out"}
  </button>
</div>
        </div>

        {dashboard.isLoading ? (
          <div className="page-loading">
            <RefreshCw className="spin" />
            Checking administrator access...
          </div>
        ) : denied ? (
          <div className="page-loading">
            <RefreshCw className="spin" />
            Redirecting to administrator sign in...
          </div>
        ) : dashboard.isError ? (
          <div className="admin-access-denied">
            <XCircle size={28} />
            <h2>Couldn't load admin records</h2>
            <p>
              {errorMessage ||
                "The administrator service is temporarily unavailable."}
            </p>
          </div>
        ) : (
          <>

    <AdminWorkspaceNavigation role={role} />
    <AdminWorkspace role={role} />

    {isSuperAdmin && (
      <section className="dashboard-panel admin-review-panel" id="marketplace-listing-management">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Marketplace operations</p>
            <h2>Marketplace Listing Management</h2>
            <p>Search listings across all suppliers and safely remove listings from the marketplace.</p>
          </div>
          <button
            type="button"
            className="button button-dark"
            aria-expanded={listingManagementOpen}
            onClick={() => setListingManagementOpen(open => !open)}
          >
            {listingManagementOpen ? "Close management" : "Manage listings"}
          </button>
        </div>

        {listingManagementOpen && (
          <div className="admin-record-list">
            <label>
              Search by listing or supplier
              <span className="search-field">
                <Search size={18} aria-hidden="true" />
                <input
                  type="search"
                  maxLength={120}
                  placeholder="Listing name, supplier, category, location..."
                  value={listingSearch}
                  onChange={event => {
                    setListingSearch(event.target.value);
                    setListingPendingDelete(null);
                  }}
                />
              </span>
            </label>

            {marketplaceListingSearch.isLoading ? (
              <p>Searching marketplace listings...</p>
            ) : marketplaceListingSearch.isError ? (
              <div className="inline-empty">
                <p>{marketplaceListingSearch.error.message}</p>
                <button
                  type="button"
                  className="button button-light"
                  onClick={() => void marketplaceListingSearch.refetch()}
                >
                  Retry search
                </button>
              </div>
            ) : marketplaceListingSearch.data?.length ? (
              marketplaceListingSearch.data.map((listing: any) => (
                <article className="admin-record" key={listing.id}>
                  {listing.imageUrl ? (
                    <img
                      src={listing.imageUrl}
                      alt={listing.title}
                      width={96}
                      height={72}
                      loading="lazy"
                    />
                  ) : (
                    <div className="panel-empty" aria-label="No listing photo">
                      No photo
                    </div>
                  )}
                  <div className="admin-record-content">
                    <h3>{listing.title}</h3>
                    <p>
                      {listing.supplierName}
                      {listing.supplierFullName
                        ? ` · ${listing.supplierFullName}`
                        : ""}
                    </p>
                    <p>
                      {formatReserveMoney(String(listing.price), listing.currency)}
                      {" · "}
                      {listing.category}
                      {listing.grade ? ` · ${listing.grade}` : ""}
                    </p>
                    <small>
                      Listing status: {listing.status}
                      {" · "}
                      Publication status: {listing.status === "published"
                        ? "Published"
                        : listing.status === "archived"
                          ? "Archived"
                          : "Not published"}
                      {" · "}
                      {listing.location}
                    </small>
                  </div>
                  <div className="admin-record-actions">
                    <button
                      type="button"
                      className="button button-light"
                      disabled={deleteMarketplaceListing.isPending}
                      onClick={() => setListingPendingDelete(listing)}
                    >
                      <Trash2 size={15} /> Delete
                    </button>
                  </div>
                  {listingPendingDelete?.id === listing.id && (
                    <div className="inline-empty" role="alertdialog" aria-label="Confirm listing deletion">
                      <p>
                        Delete “{listing.title}” from the marketplace? Historical orders and offers will be preserved.
                      </p>
                      <div className="admin-record-actions">
                        <button
                          type="button"
                          className="button button-orange"
                          disabled={deleteMarketplaceListing.isPending}
                          onClick={() =>
                            deleteMarketplaceListing.mutate({ listingId: listing.id })
                          }
                        >
                          {deleteMarketplaceListing.isPending ? "Deleting..." : "Confirm deletion"}
                        </button>
                        <button
                          type="button"
                          className="button button-light"
                          disabled={deleteMarketplaceListing.isPending}
                          onClick={() => setListingPendingDelete(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              ))
            ) : (
              <div className="panel-empty">
                <Search size={25} />
                <h3>No matching listings</h3>
                <p>Try a different listing name, supplier, category, or location.</p>
              </div>
            )}
          </div>
        )}
      </section>
    )}

    {isSuperAdmin && (
      <section className="dashboard-panel admin-review-panel" id="admin-accounts">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Platform security</p>
            <h2>Administrator accounts</h2>
          </div>
          <span className="count-pill">
            {adminAccounts.data?.length ?? 0} accounts
          </span>
        </div>

        <form className="form-stack compact-form" onSubmit={submitNewAdmin}>
          <h3>Create administrator</h3>

          <label>
            Full name
            <input
              required
              minLength={2}
              maxLength={120}
              value={newAdmin.fullName}
              onChange={event =>
                setNewAdmin(current => ({
                  ...current,
                  fullName: event.target.value,
                }))
              }
            />
          </label>

          <label>
            Email address
            <input
              required
              type="email"
              maxLength={320}
              value={newAdmin.email}
              onChange={event =>
                setNewAdmin(current => ({
                  ...current,
                  email: event.target.value,
                }))
              }
            />
          </label>

          <button
            type="submit"
            className="button button-orange"
            disabled={createAdmin.isPending}
          >
            {createAdmin.isPending
              ? "Creating account..."
              : "Create administrator"}
          </button>
        </form>

        {temporaryPassword && (
          <div className="inline-empty">
            <h3>Temporary password</h3>
            <p>
              Copy this password and give it securely to the new
              administrator. It will not be displayed again.
            </p>
            <p>
              <strong>{temporaryPassword}</strong>
            </p>
            <button
              type="button"
              className="button button-dark"
              onClick={() => {
                void navigator.clipboard.writeText(temporaryPassword)
                  .then(() => toast.success("Temporary password copied."))
                  .catch(() => toast.error("Could not copy password."));
              }}
            >
              Copy temporary password
            </button>
            <button
              type="button"
              className="button button-light"
              onClick={() => setTemporaryPassword("")}
            >
              Hide password
            </button>
          </div>
        )}

        <div className="admin-record-list">
          {adminAccounts.isLoading ? (
            <p>Loading administrator accounts...</p>
          ) : adminAccounts.isError ? (
            <div className="inline-empty">
              <p>{adminAccounts.error.message}</p>
              <button
                type="button"
                className="button button-light"
                onClick={() => void adminAccounts.refetch()}
              >
                Retry
              </button>
            </div>
          ) : (
            (adminAccounts.data ?? []).map((account: any) => (
              <article className="admin-record" key={account.id}>
                <div>
                  <span className="deal-row-tag">
                    {account.role === "super_admin"
                      ? "Super Admin"
                      : "Admin"}
                  </span>
                  <h3>{account.fullName}</h3>
                  <p>{account.email}</p>
                  <small>
                    {account.isActive === 1 ? "Active" : "Deactivated"}
                    {" · "}
                    {account.mustChangePassword === 1
                      ? "Password change required"
                      : "Password established"}
                  </small>
                </div>

                <div className="admin-record-actions">
                  {account.id !== adminAccount.data?.id && (
                    <>
                      <button
                        type="button"
                        className="button button-light"
                        disabled={changeAdminRole.isPending}
                        onClick={() =>
                          changeAdminRole.mutate({
                            accountId: account.id,
                            role:
                              account.role === "super_admin"
                                ? "admin"
                                : "super_admin",
                          })
                        }
                      >
                        {account.role === "super_admin"
                          ? "Make Admin"
                          : "Make Super Admin"}
                      </button>

                      <button
                        type="button"
                        className="button button-light"
                        disabled={changeAdminStatus.isPending}
                        onClick={() =>
                          changeAdminStatus.mutate({
                            accountId: account.id,
                            isActive: account.isActive !== 1,
                          })
                        }
                      >
                        {account.isActive === 1
                          ? "Deactivate"
                          : "Activate"}
                      </button>
                    </>
                  )}
                </div>
              </article>
            ))
          )}
        </div>
      </section>
    )}

            <div className="admin-review-grid">
            <section className="dashboard-panel admin-review-panel" id="admin-retailer-approvals">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Retailer applications</p>
                  <h2>Pending retailer approvals</h2>
                </div>

                <span className="count-pill">
                  {data?.pendingRetailers?.length ?? 0} pending
                </span>
              </div>

              {data?.pendingRetailers?.length ? (
                <div className="admin-record-list">
                  {data.pendingRetailers.map((retailer: any) => (
                    <article
                      className="admin-record"
                      key={retailer.accountId ?? retailer.id}
                    >
                      <div className="admin-record-content">
                        <div className="admin-mobile-record-summary">
                          <div>
                            <span className="deal-row-tag">Retailer application</span>
                            <h3>{retailer.businessName ?? "Retailer"}</h3>
                            <p>{retailer.fullName ?? retailer.name ?? ""}</p>
                          </div>
                          <button
                            type="button"
                            className="admin-info-toggle"
                            aria-label="Toggle retailer application details"
                            aria-expanded={!!expandedRetailerApprovals[String(retailer.accountId ?? retailer.id)]}
                            onClick={() => {
                              const key = String(retailer.accountId ?? retailer.id);
                              setExpandedRetailerApprovals(previous => ({ ...previous, [key]: !previous[key] }));
                            }}
                          >
                            <Info size={17} />
                          </button>
                        </div>
                        <div className={`admin-record-details ${expandedRetailerApprovals[String(retailer.accountId ?? retailer.id)] ? "is-expanded" : ""}`}>
                          <p>
                            {retailer.fullName ?? retailer.name ?? ""}
                            {retailer.location ? ` | ${retailer.location}` : ""}
                          </p>
                          {retailer.email && <small>{retailer.email}</small>}
                          {retailer.createdAt && <small>Submitted {new Date(retailer.createdAt).toLocaleDateString()}</small>}
                        </div>
                      </div>

                      <div className="admin-record-actions">
                        <button
                          type="button"
                          className="button button-orange"
                          disabled={approveRetailer.isPending}
                          onClick={() =>
                            approveRetailer.mutate({
                              accountId: retailer.accountId ?? retailer.id,
                              approved: true,
                            })
                          }
                        >
                          <CheckCircle2 size={15} /> Approve
                        </button>

                        <button
                          type="button"
                          className="button button-light"
                          disabled={approveRetailer.isPending}
                          onClick={() =>
                            approveRetailer.mutate({
                              accountId: retailer.accountId ?? retailer.id,
                              approved: false,
                            })
                          }
                        >
                          <XCircle size={15} /> Reject
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="panel-empty">
                  <CheckCircle2 size={25} />
                  <h3>No pending retailers</h3>
                  <p>
                    New retailer applications awaiting review will appear
                    here.
                  </p>
                </div>
              )}
            </section>

            {isSuperAdmin && (
              <section
                className="dashboard-panel admin-review-panel"
                id="admin-supplier-approvals"
              >
                <div className="panel-heading">
                  <div>
                    <p className="eyebrow">Supplier applications</p>
                    <h2>Pending supplier approvals</h2>
                  </div>
                  <span className="count-pill">
                    {data?.pendingSuppliers?.length ?? 0} pending
                  </span>
                </div>

                {data?.pendingSuppliers?.length ? (
                  <div className="admin-record-list">
                    {data.pendingSuppliers.map((supplier: any) => (
                      <article className="admin-record" key={supplier.accountId}>
                        <div className="admin-record-content">
                          <div className="admin-mobile-record-summary">
                            <div>
                              <span className="deal-row-tag">
                                Supplier application
                              </span>
                              <h3>{supplier.businessName}</h3>
                              <p>{supplier.fullName}</p>
                            </div>
                          </div>
                          <div className="admin-record-details is-expanded">
                            <p>
                              {supplier.fullName}
                              {supplier.location
                                ? ` | ${supplier.location}`
                                : ""}
                            </p>
                            {supplier.phone && <small>{supplier.phone}</small>}
                            {supplier.email && <small>{supplier.email}</small>}
                            {supplier.createdAt && (
                              <small>
                                Submitted{" "}
                                {new Date(
                                  supplier.createdAt
                                ).toLocaleDateString()}
                              </small>
                            )}
                          </div>
                        </div>
                        <div className="admin-record-actions">
                          <button
                            type="button"
                            className="button button-orange"
                            disabled={approveSupplier.isPending}
                            onClick={() =>
                              approveSupplier.mutate({
                                accountId: supplier.accountId,
                                approved: true,
                              })
                            }
                          >
                            <CheckCircle2 size={15} /> Approve
                          </button>
                          <button
                            type="button"
                            className="button button-light"
                            disabled={approveSupplier.isPending}
                            onClick={() =>
                              approveSupplier.mutate({
                                accountId: supplier.accountId,
                                approved: false,
                              })
                            }
                          >
                            <XCircle size={15} /> Reject
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                ) : (
                  <div className="panel-empty">
                    <CheckCircle2 size={25} />
                    <h3>No pending suppliers</h3>
                    <p>New supplier applications awaiting review will appear here.</p>
                  </div>
                )}
              </section>
            )}

            <section className="dashboard-panel admin-review-panel" id="admin-manual-payments">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Order requests</p>
                  <h2>Payment pending</h2>
                </div>

                <span className="count-pill">
                  {data?.pendingOrders?.length ?? 0} orders
                </span>
              </div>

              <p className="admin-payment-note">
                <CircleDollarSign size={17} /> Checkout records an order
                request only. No online payment is processed here.
              </p>

              {data?.pendingOrders?.length ? (
                <div className="admin-record-list">
                  {data.pendingOrders.map((order: any) => (
                    <article
                      className="admin-record"
                      key={order.orderId ?? order.id}
                    >
                      <div className="admin-record-content">
                        <div className="admin-mobile-record-summary">
                          <div>
                            <span className="deal-row-tag">{order.paymentStatus ?? "Payment pending"}</span>
                            <h3>{order.title ?? order.listingTitle ?? `Order ${order.orderId ?? order.id}`}</h3>
                            <p>{order.businessName ?? order.retailerName ?? "Retailer"}</p>
                          </div>
                          <button
                            type="button"
                            className="admin-info-toggle"
                            aria-label="Toggle payment order details"
                            aria-expanded={!!expandedManualPayments[String(order.orderId ?? order.id)]}
                            onClick={() => {
                              const key = String(order.orderId ?? order.id);
                              setExpandedManualPayments(previous => ({ ...previous, [key]: !previous[key] }));
                            }}
                          >
                            <Info size={17} />
                          </button>
                        </div>
                        <div className={`admin-record-details ${expandedManualPayments[String(order.orderId ?? order.id)] ? "is-expanded" : ""}`}>
                          <p>
                            {order.businessName ?? order.retailerName ?? "Retailer"}
                            {order.supplierName ? ` | Supplier: ${order.supplierName}` : ""}
                          </p>
                          <p className="deal-row-meta">
                            {order.quantity != null ? `${order.quantity} units | ` : ""}
                            {order.investmentAmount != null ? (
                              <>Subtotal {moneyExact(order.investmentAmount)} | Delivery {moneyExact(order.logisticsFee ?? "0.00")} | Total payable {moneyExact(order.payableAmount ?? order.amount)}</>
                            ) : order.amount != null ? money(Number(order.amount)) : order.total != null ? money(Number(order.total)) : "Amount not provided"}
                            {order.createdAt ? ` | ${new Date(order.createdAt).toLocaleDateString()}` : ""}
                          </p>
                          <small>Confirming records an off-site payment only; it never charges or transfers funds.</small>
                        </div>
                      </div>

                      <div className="admin-record-actions">
                        <button
                          type="button"
                          className="button button-dark"
                          disabled={confirmPayment.isPending}
                          onClick={() =>
                            confirmPayment.mutate({
                              orderId: order.orderId ?? order.id,
                              confirmed: true,
                            })
                          }
                        >
                          <CheckCircle2 size={15} /> Mark off-site payment
                          confirmed
                        </button>

                        <button
                          type="button"
                          className="button button-light"
                          disabled={confirmPayment.isPending}
                          onClick={() =>
                            confirmPayment.mutate({
                              orderId: order.orderId ?? order.id,
                              confirmed: false,
                            })
                          }
                        >
                          Clear confirmation
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="panel-empty">
                  <CircleDollarSign size={25} />
                  <h3>No pending order requests</h3>
                  <p>
                    Orders returned to this authorized admin account will
                    appear here.
                  </p>
                </div>
              )}
            </section>
            {isSuperAdmin && (
              <section className="dashboard-panel admin-review-panel" id="admin-repayments">
                <div className="panel-heading">
                  <div>
                    <p className="eyebrow">Customer-funded partnerships</p>
                    <h2>Repayment submissions</h2>
                  </div>
                  <span className="count-pill">
                    {customerRetailerRepayments.data?.length ?? 0} pending
                  </span>
                </div>

                <p className="admin-payment-note">
                  <CircleDollarSign size={17} /> Only verified repayments reduce
                  the retailer's outstanding payout. Review payment details
                  before approving.
                </p>

                {customerRetailerRepayments.isLoading ? (
                  <div className="page-loading">
                    <RefreshCw className="spin" /> Loading repayment submissions...
                  </div>
                ) : customerRetailerRepayments.isError ? (
                  <div className="admin-access-denied">
                    <XCircle size={22} />
                    <p>{customerRetailerRepayments.error.message}</p>
                  </div>
                ) : customerRetailerRepayments.data?.length ? (
                  <div className="admin-record-list">
                    {customerRetailerRepayments.data.map((repayment: any) => (
                      <article className="admin-record" key={repayment.id}>
                        <div>
                          <span className="deal-row-tag">Pending verification</span>
                          <h3>{repayment.orderRef ?? `Repayment ${repayment.id}`}</h3>
                          <p>Customer: {repayment.customerName ?? "Not provided"}</p>
                          <p>
                            Retailer: {repayment.retailerBusinessName ?? repayment.retailerName ?? "Retailer"}
                          </p>
                          <p className="deal-row-meta">
                            Submitted amount: {moneyExact(repayment.amount)}
                          </p>
                          <small>
                            Payment reference: {repayment.paymentReference || "Not provided"}
                          </small>
                          {repayment.evidenceUrl && (
                            <p>
                              <a href={repayment.evidenceUrl} target="_blank" rel="noopener noreferrer">
                                View payment evidence
                              </a>
                            </p>
                          )}
                          <small>
                            Principal: {moneyExact(repayment.principalAmount)} ·
                            Total payout: {moneyExact(repayment.totalPayoutAmount)}
                          </small>
                          <small>
                            Previously verified: {moneyExact(repayment.amountRepaid)} ·
                            Due: {dateOnly(repayment.dueAt)}
                          </small>
                        </div>

                        <div className="admin-record-actions">
                          <button
                            type="button"
                            className="button button-orange"
                            disabled={reviewCustomerRetailerRepayment.isPending}
                            onClick={() =>
                              reviewCustomerRetailerRepayment.mutate({
                                repaymentId: repayment.id,
                                status: "verified",
                              })
                            }
                          >
                            <CheckCircle2 size={15} /> Verify payment
                          </button>

                          <button
                            type="button"
                            className="button button-light"
                            disabled={reviewCustomerRetailerRepayment.isPending}
                            onClick={() => {
                              const reason = window.prompt(
                                "Enter the reason for rejecting this repayment:"
                              );
                              if (reason === null) return;
                              if (!reason.trim()) {
                                toast.error("A rejection reason is required.");
                                return;
                              }
                              reviewCustomerRetailerRepayment.mutate({
                                repaymentId: repayment.id,
                                status: "rejected",
                                rejectionReason: reason.trim(),
                              });
                            }}
                          >
                            <XCircle size={15} /> Reject payment
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                ) : (
                  <div className="panel-empty">
                    <CheckCircle2 size={25} />
                    <h3>No pending customer-funded repayments</h3>
                    <p>
                      Retailer repayment submissions awaiting verification will
                      appear here.
                    </p>
                  </div>
                )}
              </section>
            )}

            <section className="dashboard-panel admin-review-panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Repayment verification</p>
                  <h2>Pending remittances</h2>
                </div>

                <span className="count-pill">
                  {data?.pendingRemittances?.length ?? 0} pending
                </span>
              </div>

              <p className="admin-payment-note">
                <CircleDollarSign size={17} /> A recorded remittance is not
                proof of payment. Only successful reviews reduce repayment.
              </p>

              {data?.pendingRemittances?.length ? (
                <div className="admin-record-list">
                  {data.pendingRemittances.map((remittance: any) => (
                    <article className="admin-record" key={remittance.id}>
                      <div>
                        <span className="deal-row-tag">
                          Recorded · pending review
                        </span>
                        <h3>{remittance.orderRef}</h3>
                        <p>{remittance.retailerBusinessName}</p>
                        <p className="deal-row-meta">
                          {moneyExact(remittance.amount)}
                          {remittance.submittedAt
                            ? ` · Submitted ${new Date(
                                remittance.submittedAt
                              ).toLocaleString()}`
                            : ""}
                        </p>
                        {remittance.note && (
                          <small>Note: {remittance.note}</small>
                        )}
                        <small>
                          Payout context:{" "}
                          {moneyExact(remittance.investmentAmount)}{" "}
                          investment + {moneyExact(remittance.profitAmount)}{" "}
                          profit = {moneyExact(remittance.totalPayoutAmount)}{" "}
                          total payout
                        </small>
                      </div>

                      <div className="admin-record-actions">
                        <button
                          type="button"
                          className="button button-orange"
                          disabled={reviewRemittance.isPending}
                          onClick={() =>
                            reviewRemittance.mutate({
                              remittanceId: remittance.id,
                              status: "successful",
                            })
                          }
                        >
                          <CheckCircle2 size={15} /> Mark successful
                        </button>

                        <button
                          type="button"
                          className="button button-light"
                          disabled={reviewRemittance.isPending}
                          onClick={() =>
                            reviewRemittance.mutate({
                              remittanceId: remittance.id,
                              status: "failed",
                            })
                          }
                        >
                          <XCircle size={15} /> Mark failed
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="panel-empty">
                  <CheckCircle2 size={25} />
                  <h3>No pending remittances</h3>
                  <p>
                    Recorded retailer remittances awaiting verification will
                    appear here.
                  </p>
                </div>
              )}
            </section>
          </div>
          <div className="funded-order-list funded-orders-panel" id="admin-reserve">
            <section className="dashboard-panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Reserve workspace</p>
                  <h2>Reserve Management</h2>
                </div>
                <div className="dashboard-role-badge">
                  <ShieldCheck size={17} />
                  {adminAccount.isLoading
                    ? "Checking role..."
                    : role === "super_admin"
                      ? "Super admin"
                      : role === "admin"
                        ? "Admin"
                        : "Role unavailable"}
                </div>
              </div>
              <p className="admin-payment-note">
                Reserve balances are shown separately by currency. Buyer
                refunds are principal only; amounts and deadlines are not
                editable here.
              </p>
            </section>

            {adminAccount.isLoading ? (
              <div className="page-loading">
                <RefreshCw className="spin" />
                Checking administrator role...
              </div>
            ) : adminAccount.isError || !hasAdminRole ? (
              <div className="inline-empty">
                <p>
                  {adminAccount.error?.message ??
                    "Could not determine the administrator role."}
                </p>
                <button
                  type="button"
                  className="button button-light"
                  onClick={() => void adminAccount.refetch()}
                >
                  Retry
                </button>
              </div>
            ) : (
              <>
                <section className="dashboard-panel">
                  <div className="panel-heading">
                    <div>
                      <p className="eyebrow">Server-calculated balances</p>
                      <h2>Reserve balances</h2>
                    </div>
                    <button
                      type="button"
                      className="button button-light"
                      disabled={reserveBalances.isFetching}
                      onClick={() => void reserveBalances.refetch()}
                    >
                      <RefreshCw size={15} /> Refresh
                    </button>
                  </div>

                  {reserveBalances.isLoading ? (
                    <div className="page-loading">
                      <RefreshCw className="spin" /> Loading reserve balances...
                    </div>
                  ) : reserveBalances.isError ? (
                    <div className="inline-empty">
                      <p>{reserveBalances.error.message}</p>
                      <button
                        type="button"
                        className="button button-light"
                        onClick={() => void reserveBalances.refetch()}
                      >
                        Retry
                      </button>
                    </div>
                  ) : balanceRows.length ? (
                    <div className="admin-review-grid">
                      {balanceRows.map(balance => (
                        <article className="deal-row admin-reserve-balance-card" key={balance.accountId}>
                          <div className="admin-mobile-record-summary">
                            <div className="deal-row-top">
                              <span className="deal-row-tag">Currency</span>
                              <strong>{balance.currency}</strong>
                            </div>
                            <button
                              type="button"
                              className="admin-info-toggle"
                              aria-label={`Toggle ${balance.currency} reserve balance details`}
                              aria-expanded={!!expandedReserveBalances[balance.currency]}
                              onClick={() => setExpandedReserveBalances(previous => ({
                                ...previous,
                                [balance.currency]: !previous[balance.currency],
                              }))}
                            >
                              <Info size={17} />
                            </button>
                          </div>
                          <div className={`admin-reserve-balance-details ${expandedReserveBalances[balance.currency] ? "is-expanded" : ""}`}>
                          <div className="deal-row-top">
                            <span className="deal-row-tag">Currency</span>
                            <strong>{balance.currency}</strong>
                          </div>
                          <div className="deal-stats">
                            <span>
                              Verified cash{" "}
                              <strong>
                                {formatReserveMoney(
                                  balance.verifiedCashBalance,
                                  balance.currency
                                )}
                              </strong>
                            </span>
                            <span>
                              Active allocations{" "}
                              <strong>
                                {formatReserveMoney(
                                  balance.activeAllocations,
                                  balance.currency
                                )}
                              </strong>
                            </span>
                            <span>
                              Payment-pending holds{" "}
                              <strong>
                                {formatReserveMoney(
                                  balance.paymentPendingAllocations,
                                  balance.currency
                                )}
                              </strong>
                            </span>
                            <span>
                              Refund commitments{" "}
                              <strong>
                                {formatReserveMoney(
                                  balance.refundCommitments,
                                  balance.currency
                                )}
                              </strong>
                            </span>
                            <span>
                              Available balance{" "}
                              <strong>
                                {formatReserveMoney(
                                  balance.availableBalance,
                                  balance.currency
                                )}
                              </strong>
                            </span>
                            <span>
                              Shortfall{" "}
                              <strong>
                                {formatReserveMoney(
                                  balance.shortfall,
                                  balance.currency
                                )}
                              </strong>
                            </span>
                          </div>
                          </div>
                        </article>
                      ))}
                    </div>
                  ) : (
                    <div className="panel-empty">
                      <CircleDollarSign size={25} />
                      <h3>No reserve balances</h3>
                      <p>Reserve accounts will appear here when available.</p>
                    </div>
                  )}
                </section>

                <div className="admin-review-grid">
                  <section className="dashboard-panel">
                    <div className="panel-heading">
                      <div>
                        <p className="eyebrow">Cash deposits</p>
                        <h2>Reserve deposits</h2>
                      </div>
                      <span className="count-pill">
                        {deposits.data?.length ?? 0} records
                      </span>
                    </div>

                    <form
                      className="form-stack compact-form"
                      onSubmit={submitDeposit}
                    >
                      <div className="form-row">
                        <label>
                          Amount
                          <input
                            required
                            inputMode="decimal"
                            value={depositForm.amount}
                            onChange={event =>
                              setDepositForm(current => ({
                                ...current,
                                amount: event.target.value,
                              }))
                            }
                          />
                        </label>
                        <label>
                          Currency
                          <select
                            value={depositForm.currency}
                            onChange={event =>
                              setDepositForm(current => ({
                                ...current,
                                currency: event.target.value as ReserveCurrency,
                              }))
                            }
                          >
                            {reserveCurrencies.map(currency => (
                              <option key={currency} value={currency}>
                                {currency}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <div className="form-row">
                        <label>
                          Payment reference
                          <input
                            required
                            maxLength={160}
                            value={depositForm.paymentReference}
                            onChange={event =>
                              setDepositForm(current => ({
                                ...current,
                                paymentReference: event.target.value,
                              }))
                            }
                          />
                        </label>
                        <label>
                          Deposit date
                          <input
                            required
                            type="date"
                            value={depositForm.depositDate}
                            onChange={event =>
                              setDepositForm(current => ({
                                ...current,
                                depositDate: event.target.value,
                              }))
                            }
                          />
                        </label>
                      </div>
                      <button
                        type="submit"
                        className="button button-orange"
                        disabled={recordDeposit.isPending}
                      >
                        {recordDeposit.isPending
                          ? "Recording..."
                          : "Record deposit"}
                      </button>
                    </form>

                    <div className="form-row compact-form">
                      <label>
                        Filter currency
                        <select
                          value={depositCurrency}
                          onChange={event =>
                            setDepositCurrency(
                              event.target.value as CurrencyFilter
                            )
                          }
                        >
                          <option value="all">All currencies</option>
                          {reserveCurrencies.map(currency => (
                            <option key={currency} value={currency}>
                              {currency}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Filter status
                        <select
                          value={depositStatus}
                          onChange={event =>
                            setDepositStatus(
                              event.target.value as typeof depositStatus
                            )
                          }
                        >
                          <option value="all">All statuses</option>
                          <option value="pending">Pending</option>
                          <option value="verified">Verified</option>
                          <option value="rejected">Rejected</option>
                        </select>
                      </label>
                    </div>

                    {deposits.isLoading ? (
                      <div className="inline-empty">
                        <p>Loading reserve deposits...</p>
                      </div>
                    ) : deposits.isError ? (
                      <div className="inline-empty">
                        <p>{deposits.error.message}</p>
                        <button
                          type="button"
                          className="button button-light"
                          onClick={() => void deposits.refetch()}
                        >
                          Retry
                        </button>
                      </div>
                    ) : depositRows.length ? (
                      <div className="admin-record-list">
                        {depositRows.map(deposit => {
                          const note = depositNotes[deposit.id] ?? "";
                          return (
                            <article className="admin-record" key={deposit.id}>
                              <div>
                                <span className="deal-row-tag">
                                  {deposit.status}
                                </span>
                                <h3>
                                  {formatReserveMoney(
                                    deposit.amount,
                                    deposit.currency
                                  )}
                                </h3>
                                <p>
                                  {deposit.currency} ·{" "}
                                  {deposit.paymentReference}
                                </p>
                                <small>
                                  Deposit date: {dateOnly(deposit.depositDate)}
                                  {" · "}Recorded by admin #
                                  {deposit.recordedByAdminId}
                                </small>
                                <small>
                                  Recorded: {dateTime(deposit.recordedAt)}
                                </small>
                                {deposit.verifiedAt && (
                                  <small>
                                    Reviewed by admin #
                                    {deposit.verifiedByAdminId} ·{" "}
                                    {dateTime(deposit.verifiedAt)}
                                  </small>
                                )}
                                {deposit.reviewerNote && (
                                  <small>Reviewer note: {deposit.reviewerNote}</small>
                                )}
                              </div>
                              {role === "super_admin" &&
                                deposit.status === "pending" && (
                                  <div>
                                    <label className="form-stack compact-form">
                                      Reviewer note (required to reject)
                                      <input
                                        value={note}
                                        onChange={event =>
                                          setDepositNotes(current => ({
                                            ...current,
                                            [deposit.id]: event.target.value,
                                          }))
                                        }
                                      />
                                    </label>
                                    <div className="admin-record-actions">
                                      <button
                                        type="button"
                                        className="button button-orange"
                                        disabled={reviewDeposit.isPending}
                                        onClick={() =>
                                          reviewDeposit.mutate({
                                            depositId: deposit.id,
                                            decision: "verified",
                                            note: note.trim() || null,
                                          })
                                        }
                                      >
                                        <CheckCircle2 size={15} /> Verify
                                      </button>
                                      <button
                                        type="button"
                                        className="button button-light"
                                        disabled={
                                          reviewDeposit.isPending ||
                                          !note.trim()
                                        }
                                        onClick={() =>
                                          reviewDeposit.mutate({
                                            depositId: deposit.id,
                                            decision: "rejected",
                                            note: note.trim(),
                                          })
                                        }
                                      >
                                        <XCircle size={15} /> Reject
                                      </button>
                                    </div>
                                  </div>
                                )}
                            </article>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="panel-empty">
                        <h3>No reserve deposits</h3>
                        <p>Deposits matching these filters will appear here.</p>
                      </div>
                    )}
                  </section>

                  <section className="dashboard-panel">
                    <div className="panel-heading">
                      <div>
                        <p className="eyebrow">Principal obligations</p>
                        <h2>Buyer refunds</h2>
                      </div>
                      <span className="count-pill">
                        {refunds.data?.length ?? 0} records
                      </span>
                    </div>
                    <p className="admin-payment-note">
                      Buyer refunds return principal only. Recording a payment
                      reference does not verify or change the obligation.
                    </p>

                    <div className="form-row compact-form">
                      <label>
                        Filter currency
                        <select
                          value={refundCurrency}
                          onChange={event =>
                            setRefundCurrency(
                              event.target.value as CurrencyFilter
                            )
                          }
                        >
                          <option value="all">All currencies</option>
                          {reserveCurrencies.map(currency => (
                            <option key={currency} value={currency}>
                              {currency}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Filter status
                        <select
                          value={refundStatus}
                          onChange={event =>
                            setRefundStatus(
                              event.target.value as typeof refundStatus
                            )
                          }
                        >
                          <option value="all">All statuses</option>
                          <option value="due">Due</option>
                          <option value="recorded">Recorded</option>
                          <option value="verified">Verified</option>
                        </select>
                      </label>
                    </div>

                    {refunds.isLoading ? (
                      <div className="inline-empty">
                        <p>Loading buyer refunds...</p>
                      </div>
                    ) : refunds.isError ? (
                      <div className="inline-empty">
                        <p>{refunds.error.message}</p>
                        <button
                          type="button"
                          className="button button-light"
                          onClick={() => void refunds.refetch()}
                        >
                          Retry
                        </button>
                      </div>
                    ) : refundRows.length ? (
                      <div className="admin-record-list">
                        {refundRows.map(refund => (
                          <article className="admin-record" key={refund.id}>
                            <div className="admin-record-content">
                              <div className="admin-mobile-record-summary">
                                <div>
                                  <span className="deal-row-tag">{refund.status}</span>
                                  <h3>{refund.orderRef ?? `Order ${refund.orderId}`}</h3>
                                  <p>{refund.buyerName ?? "Buyer details unavailable"}</p>
                                  <p className="deal-row-meta">
                                    Principal:{" "}
                                    {formatReserveMoney(refund.amount, refund.currency)}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  className="admin-info-toggle"
                                  aria-label={`Toggle refund details for ${refund.orderRef ?? refund.orderId}`}
                                  aria-expanded={!!expandedBuyerRefunds[refund.id]}
                                  onClick={() => setExpandedBuyerRefunds(previous => ({
                                    ...previous,
                                    [refund.id]: !previous[refund.id],
                                  }))}
                                >
                                  <Info size={17} />
                                </button>
                              </div>
                              <div className={`admin-record-details ${expandedBuyerRefunds[refund.id] ? "is-expanded" : ""}`}>
                                {(refund.buyerEmail || refund.buyerPhone) && (
                                  <p>
                                    {[refund.buyerEmail, refund.buyerPhone].filter(Boolean).join(" | ")}
                                  </p>
                                )}
                                <p className="deal-row-meta">
                                  Due {dateOnly(refund.dueAt)}
                                </p>
                                <small>
                                  {refund.currency} | Payment reference:{" "}
                                  {refund.paymentReference ?? "Not recorded"}
                                </small>
                                {refund.recordedByAdminId !== null && (
                                  <small>
                                    Recorded by admin #{refund.recordedByAdminId}
                                    {" | "}
                                    {dateTime(refund.recordedAt)}
                                  </small>
                                )}
                                {refund.verifiedAt && (
                                  <small>
                                    Verified by admin #{refund.verifiedByAdminId}
                                    {" | "}
                                    {dateTime(refund.verifiedAt)}
                                  </small>
                                )}
                                {refund.reviewerNote && (
                                  <small>Reviewer note: {refund.reviewerNote}</small>
                                )}
                              </div>
                            </div>
                            {refund.status === "due" ? (
                              <form
                                className="form-stack compact-form"
                                onSubmit={event => {
                                  event.preventDefault();
                                  recordRefund.mutate({
                                    refundId: refund.id,
                                    paymentReference: refundReferences[refund.id] ?? "",
                                  });
                                }}
                              >
                                <label>
                                  Payment reference
                                  <input
                                    required
                                    maxLength={160}
                                    value={refundReferences[refund.id] ?? ""}
                                    onChange={event =>
                                      setRefundReferences(current => ({
                                        ...current,
                                        [refund.id]: event.target.value,
                                      }))
                                    }
                                  />
                                </label>
                                <button
                                  type="submit"
                                  className="button button-orange"
                                  disabled={recordRefund.isPending}
                                >
                                  {recordRefund.isPending
                                    ? "Recording..."
                                    : "Record payment reference"}
                                </button>
                              </form>
                            ) : role === "super_admin" &&
                              refund.status === "recorded" ? (
                              <div className="admin-record-actions">
                                <button
                                  type="button"
                                  className="button button-orange"
                                  disabled={verifyRefund.isPending}
                                  onClick={() =>
                                    verifyRefund.mutate({ refundId: refund.id })
                                  }
                                >
                                  <CheckCircle2 size={15} />
                                  {verifyRefund.isPending
                                    ? "Verifying..."
                                    : "Verify refund"}
                                </button>
                              </div>
                            ) : null}
                          </article>
                        ))}
                      </div>
                    ) : (
                      <div className="panel-empty">
                        <h3>No buyer refunds</h3>
                        <p>Refunds matching these filters will appear here.</p>
                      </div>
                    )}
                  </section>
                </div>

                <section className="dashboard-panel">
                  <div className="panel-heading">
                    <div>
                      <p className="eyebrow">Immutable reserve activity</p>
                      <h2>Reserve ledger</h2>
                    </div>
                    <label className="compact-form">
                      Currency
                      <select
                        value={ledgerCurrency}
                        onChange={event => {
                          setLedgerCurrency(
                            event.target.value as CurrencyFilter
                          );
                          setLedgerPage(1);
                        }}
                      >
                        <option value="all">All currencies</option>
                        {reserveCurrencies.map(currency => (
                          <option key={currency} value={currency}>
                            {currency}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <p className="panel-helper">
                    Ledger entries are read-only and cannot be edited or deleted.
                  </p>

                  {ledger.isLoading ? (
                    <div className="page-loading">
                      <RefreshCw className="spin" /> Loading reserve ledger...
                    </div>
                  ) : ledger.isError ? (
                    <div className="inline-empty">
                      <p>{ledger.error.message}</p>
                      <button
                        type="button"
                        className="button button-light"
                        onClick={() => void ledger.refetch()}
                      >
                        Retry
                      </button>
                    </div>
                  ) : ledgerRows.length ? (
                    <div className="performance-table-wrap">
                      <table className="performance-table">
                        <thead>
                          <tr>
                            <th>Date</th>
                            <th>Type</th>
                            <th>Direction</th>
                            <th>Amount</th>
                            <th>Description</th>
                            <th>Reference</th>
                          </tr>
                        </thead>
                        <tbody>
                          {ledgerRows.map(transaction => (
                            <tr key={transaction.id}>
                              <td>{dateTime(transaction.createdAt)}</td>
                              <td>{transaction.transactionType}</td>
                              <td>{transaction.direction}</td>
                              <td>
                                {formatReserveMoney(
                                  transaction.amount,
                                  transaction.currency
                                )}
                              </td>
                              <td>
                                {transaction.description ?? "—"}
                              </td>
                              <td>
                                {transaction.referenceType} #
                                {transaction.referenceId}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="panel-empty">
                      <h3>No reserve transactions</h3>
                      <p>Ledger entries matching this currency will appear here.</p>
                    </div>
                  )}

                  <div className="admin-record-actions">
                    <button
                      type="button"
                      className="button button-light"
                      disabled={ledgerPage === 1 || ledger.isFetching}
                      onClick={() => setLedgerPage(page => Math.max(1, page - 1))}
                    >
                      <ChevronLeft size={15} /> Previous
                    </button>
                    <span className="count-pill">Page {ledgerPage}</span>
                    <button
                      type="button"
                      className="button button-light"
                      disabled={
                        ledger.isFetching || (ledger.data?.length ?? 0) < 20
                      }
                      onClick={() => setLedgerPage(page => page + 1)}
                    >
                      Next <ChevronRight size={15} />
                    </button>
                  </div>
                </section>
              </>
            )}
          </div>
          </>
        )}
      </section>
    </SiteShell>
  );
}
