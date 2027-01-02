import {
  bigint,
  decimal,
  foreignKey,
  int,
  index,
  mysqlEnum,
  mysqlTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";
/** Platform OAuth accounts remain separate from public BUY IN BALES portal accounts. */
export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});
export const portalAccounts = mysqlTable("portal_accounts", {
  id: int("id").autoincrement().primaryKey(),
  email: varchar("email", { length: 320 }).notNull().unique(),
  passwordHash: varchar("passwordHash", { length: 255 }).notNull(),
  fullName: varchar("fullName", { length: 120 }).notNull(),
  businessName: varchar("businessName", { length: 160 }).notNull(),
  phone: varchar("phone", { length: 48 }),
  location: varchar("location", { length: 160 }).notNull(),
  role: mysqlEnum("portalRole", ["retailer", "wholesaler", "supplier"]).notNull(),
  approvalStatus: mysqlEnum("approvalStatus", ["pending", "approved", "rejected"]),
  performanceSharing: mysqlEnum("performanceSharing", ["private", "shared"]).default("private").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export const portalSessions = mysqlTable("portal_sessions", {
  id: int("id").autoincrement().primaryKey(),
  accountId: int("accountId").notNull().references(() => portalAccounts.id, { onDelete: "cascade" }),
  tokenHash: varchar("tokenHash", { length: 64 }).notNull().unique(),
  expiresAt: timestamp("expiresAt").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export const portalPasswordResets = mysqlTable(
  "portal_password_resets",
  {
    id: int("id").autoincrement().primaryKey(),
    accountId: int("accountId")
      .notNull()
      .references(() => portalAccounts.id, { onDelete: "cascade" }),
    tokenHash: varchar("tokenHash", { length: 64 }).notNull().unique(),
    expiresAt: timestamp("expiresAt").notNull(),
    usedAt: timestamp("usedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("portal_password_resets_account_idx").on(table.accountId),
    index("portal_password_resets_expiry_idx").on(table.expiresAt),
  ],
);
export const baleDeals = mysqlTable("bale_deals", {
  id: int("id").autoincrement().primaryKey(),
  retailerId: int("retailerId").notNull().references(() => portalAccounts.id, { onDelete: "cascade" }),
  label: varchar("label", { length: 120 }).notNull(),
  buyerName: varchar("buyerName", { length: 120 }),
  dealType: mysqlEnum("dealType", ["own_business", "fixed_return", "profit_split"]).notNull(),
  capital: int("capital").notNull(),
  fixedProfitPercent: decimal("fixedProfitPercent", { precision: 5, scale: 2 }),
  currency: mysqlEnum("currency", ["NGN", "GBP", "USD"]).default("NGN").notNull(),
  status: mysqlEnum("dealStatus", ["active", "completed"]).default("active").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export const progressReports = mysqlTable("progress_reports", {
  id: int("id").autoincrement().primaryKey(),
  retailerId: int("retailerId").notNull().references(() => portalAccounts.id, { onDelete: "cascade" }),
  dealId: int("dealId").notNull().references(() => baleDeals.id, { onDelete: "cascade" }),
  itemsSold: int("itemsSold").default(0).notNull(),
  revenue: int("revenue").default(0).notNull(),
  expenses: int("expenses").default(0).notNull(),
  note: varchar("note", { length: 500 }),
  reportDate: timestamp("reportDate").defaultNow().notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export const marketplaceListings = mysqlTable("marketplace_listings", {
  id: int("id").autoincrement().primaryKey(),
  supplierId: int("supplierId").notNull().references(() => portalAccounts.id, { onDelete: "restrict" }),
  title: varchar("title", { length: 180 }).notNull(),
  category: varchar("category", { length: 100 }).notNull(),
  grade: varchar("grade", { length: 100 }).notNull(),
  description: text("description").notNull(),
  imageUrl: varchar("imageUrl", { length: 500 }),
  baleOrigin: varchar("baleOrigin", { length: 120 }),
  weightKg: decimal("weightKg", { precision: 10, scale: 2 }),
  quantityAvailable: int("quantityAvailable").notNull(),
  price: decimal("price", { precision: 12, scale: 2 }).notNull(),
  currency: mysqlEnum("currency", ["NGN"]).default("NGN").notNull(),
  location: varchar("location", { length: 160 }).notNull(),
  status: mysqlEnum("listingStatus", ["published", "archived"]).default("published").notNull(),
  deletedAt: timestamp("deletedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export const marketplaceOrders = mysqlTable("marketplace_orders", {
  id: int("id").autoincrement().primaryKey(),
  orderRef: varchar("orderRef", { length: 40 }).notNull().unique(),
  buyerName: varchar("buyerName", { length: 120 }).notNull(),
  buyerEmail: varchar("buyerEmail", { length: 320 }).notNull(),
  buyerPhone: varchar("buyerPhone", { length: 48 }).notNull(),
  deliveryLocation: varchar("deliveryLocation", { length: 200 }).notNull(),
  mode: mysqlEnum("orderMode", [
    "direct",
    "retailer_partner",
    "customer_funded",
  ]).notNull(),
  retailerId: int("retailerId").references(() => portalAccounts.id, { onDelete: "restrict" }),
  investmentAmount: decimal("investmentAmount", { precision: 12, scale: 2 }).notNull(),
  logisticsFee: decimal("logisticsFee", { precision: 12, scale: 2 })
    .default("0.00")
    .notNull(),
  profitAmount: decimal("profitAmount", { precision: 12, scale: 2 }).notNull(),
  totalPayoutAmount: decimal("totalPayoutAmount", { precision: 12, scale: 2 }).notNull(),
  paymentStatus: mysqlEnum("paymentStatus", ["pending", "confirmed", "rejected"]).default("pending").notNull(),
  status: mysqlEnum("marketplaceOrderStatus", ["payment_pending", "funded", "cancelled"]).default("payment_pending").notNull(),
  manualPaymentConfirmed: int("manualPaymentConfirmed").default(0).notNull(),
  paymentProvider: mysqlEnum("paymentProvider", [
    "bank_transfer",
    "paystack",
    "manual",
  ]),
  fundedAt: timestamp("fundedAt"),
  repaymentDueAt: timestamp("repaymentDueAt"),
  paymentExpiresAt: timestamp("paymentExpiresAt"),
  stockReservedAt: timestamp("stockReservedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => [
  index("marketplace_orders_payment_provider_idx").on(table.paymentProvider),
]);
export const paystackPayments = mysqlTable(
  "paystack_payments",
  {
    id: int("id").autoincrement().primaryKey(),
    orderId: int("orderId")
      .notNull()
      .references(() => marketplaceOrders.id, { onDelete: "restrict" }),
    reference: varchar("reference", { length: 100 }).notNull(),
    amount: bigint("amount", { mode: "bigint", unsigned: true }).notNull(),
    currency: mysqlEnum("currency", ["NGN"]).default("NGN").notNull(),
    status: mysqlEnum("status", [
      "initialized",
      "successful",
      "failed",
      "expired",
      "refund_required",
      "reconciliation_required",
    ])
      .default("initialized")
      .notNull(),
    transactionId: varchar("transactionId", { length: 64 }),
    observedTransactionId: varchar("observedTransactionId", { length: 64 }),
    authorizationUrl: varchar("authorizationUrl", { length: 2048 }),
    accessCode: varchar("accessCode", { length: 100 }),
    paidAt: timestamp("paidAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    index("paystack_payments_order_idx").on(table.orderId),
    index("paystack_payments_status_idx").on(table.status),
    uniqueIndex("paystack_payments_reference_uidx").on(table.reference),
    uniqueIndex("paystack_payments_transaction_id_uidx").on(
      table.transactionId,
    ),
  ],
);
export const marketplaceOrderLines = mysqlTable(
  "marketplace_order_lines",
  {
    id: int("id").autoincrement().primaryKey(),
    orderId: int("orderId")
      .notNull()
      .references(() => marketplaceOrders.id, { onDelete: "cascade" }),
    listingId: int("listingId")
      .notNull()
      .references(() => marketplaceListings.id, { onDelete: "restrict" }),
    supplierId: int("supplierId")
      .notNull()
      .references(() => portalAccounts.id, { onDelete: "restrict" }),
    retailerId: int("retailerId").references(() => portalAccounts.id, {
      onDelete: "restrict",
    }),
    titleSnapshot: varchar("titleSnapshot", { length: 180 }).notNull(),
    baleOriginSnapshot: varchar("baleOriginSnapshot", { length: 120 }),
    weightKgSnapshot: decimal("weightKgSnapshot", {
      precision: 10,
      scale: 2,
    }),
    quantity: int("quantity").notNull(),
    unitPrice: decimal("unitPrice", { precision: 12, scale: 2 }).notNull(),
    lineAmount: decimal("lineAmount", { precision: 12, scale: 2 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [index("marketplace_order_lines_retailer_idx").on(table.retailerId)],
);
export const retailerListingOffers = mysqlTable(
  "retailer_listing_offers",
  {
    id: int("id").autoincrement().primaryKey(),
    listingId: int("listingId")
      .notNull()
      .references(() => marketplaceListings.id, { onDelete: "restrict" }),
    retailerId: int("retailerId")
      .notNull()
      .references(() => portalAccounts.id, { onDelete: "restrict" }),
    requestedQuantity: int("requestedQuantity").notNull(),
    approvedQuantity: int("approvedQuantity").default(0).notNull(),
    status: mysqlEnum("status", ["pending", "approved", "rejected"])
      .default("pending")
      .notNull(),
    reviewedByAdminId: int("reviewedByAdminId").references(
      () => adminAccounts.id,
      { onDelete: "restrict" },
    ),
    reviewedAt: timestamp("reviewedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt")
      .defaultNow()
      .onUpdateNow()
      .notNull(),
  },
  table => [
    uniqueIndex("retailer_listing_offers_listing_retailer_uidx").on(
      table.listingId,
      table.retailerId,
    ),
    index("retailer_listing_offers_retailer_idx").on(table.retailerId),
    index("retailer_listing_offers_status_idx").on(table.status),
  ],
);
export const retailerOrderAllocations = mysqlTable(
  "retailer_order_allocations",
  {
    id: int("id").autoincrement().primaryKey(),
    orderId: int("orderId")
      .notNull()
      .references(() => marketplaceOrders.id, { onDelete: "restrict" }),
    retailerId: int("retailerId")
      .notNull()
      .references(() => portalAccounts.id, { onDelete: "restrict" }),
    quantity: int("quantity").notNull(),
    principalAmount: decimal("principalAmount", {
      precision: 12,
      scale: 2,
    }).notNull(),
    status: mysqlEnum("status", ["pending", "accepted", "completed", "cancelled"])
      .default("pending")
      .notNull(),
    acceptedAt: timestamp("acceptedAt"),
    completedAt: timestamp("completedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt")
      .defaultNow()
      .onUpdateNow()
      .notNull(),
  },
  table => [
    uniqueIndex("retailer_order_allocations_order_retailer_uidx").on(
      table.orderId,
      table.retailerId,
    ),
    index("retailer_order_allocations_retailer_status_idx").on(
      table.retailerId,
      table.status,
    ),
  ],
);
export const customerRetailerPartnerships = mysqlTable(
  "customer_retailer_partnerships",
  {
    id: int("id").autoincrement().primaryKey(),
    allocationId: int("allocationId").notNull(),
    customerName: varchar("customerName", { length: 255 }).notNull(),
    customerEmail: varchar("customerEmail", { length: 320 }).notNull(),
    retailerId: int("retailerId")
      .notNull()
      .references(() => portalAccounts.id, { onDelete: "restrict" }),
    principalAmount: decimal("principalAmount", {
      precision: 12,
      scale: 2,
    }).notNull(),
    profitAmount: decimal("profitAmount", {
      precision: 12,
      scale: 2,
    }).notNull(),
    totalPayoutAmount: decimal("totalPayoutAmount", {
      precision: 12,
      scale: 2,
    }).notNull(),
    amountRepaid: decimal("amountRepaid", {
      precision: 12,
      scale: 2,
    }).default("0.00").notNull(),
    fundedAt: timestamp("fundedAt").notNull(),
    dueAt: timestamp("dueAt").notNull(),
    status: mysqlEnum("status", ["active", "partially_repaid", "repaid"])
      .default("active")
      .notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt")
      .defaultNow()
      .onUpdateNow()
      .notNull(),
  },
  table => [
    foreignKey({
      name: "crp_alloc_fk",
      columns: [table.allocationId],
      foreignColumns: [retailerOrderAllocations.id],
    }).onDelete("restrict"),
    uniqueIndex("customer_retailer_partnerships_allocation_uidx").on(
      table.allocationId,
    ),
    index("customer_retailer_partnerships_retailer_status_idx").on(
      table.retailerId,
      table.status,
    ),
    index("customer_retailer_partnerships_due_idx").on(table.dueAt),
  ],
);
export const customerRetailerRepayments = mysqlTable(
  "customer_retailer_repayments",
  {
    id: int("id").autoincrement().primaryKey(),
    partnershipId: int("partnershipId").notNull(),
    amount: decimal("amount", {
      precision: 12,
      scale: 2,
    }).notNull(),
    paymentReference: varchar("paymentReference", { length: 255 }),
    evidenceUrl: text("evidenceUrl"),
    status: mysqlEnum("status", ["pending", "verified", "rejected"])
      .default("pending")
      .notNull(),
    reviewedByAdminId: int("reviewedByAdminId"),
    reviewedAt: timestamp("reviewedAt"),
    rejectionReason: text("rejectionReason"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt")
      .defaultNow()
      .onUpdateNow()
      .notNull(),
  },
  table => [
    foreignKey({
      name: "crr_part_fk",
      columns: [table.partnershipId],
      foreignColumns: [customerRetailerPartnerships.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "crr_admin_fk",
      columns: [table.reviewedByAdminId],
      foreignColumns: [adminAccounts.id],
    }).onDelete("restrict"),
    index("customer_retailer_repayments_partnership_idx").on(
      table.partnershipId,
    ),
    index("customer_retailer_repayments_status_idx").on(table.status),
  ],
);
export const retailerOrderProgress = mysqlTable("retailer_order_progress", {
  id: int("id").autoincrement().primaryKey(),
  orderId: int("orderId").notNull().references(() => marketplaceOrders.id, { onDelete: "cascade" }),
  retailerId: int("retailerId").notNull().references(() => portalAccounts.id, { onDelete: "cascade" }),
  itemsSold: int("itemsSold").notNull(),
  revenue: decimal("revenue", { precision: 12, scale: 2 }).notNull(),
  expenses: decimal("expenses", { precision: 12, scale: 2 }).notNull(),
  note: varchar("note", { length: 500 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export const buyerRemittances = mysqlTable("buyer_remittances", {
  id: int("id").autoincrement().primaryKey(),
  orderId: int("orderId").notNull().references(() => marketplaceOrders.id, { onDelete: "cascade" }),
  retailerId: int("retailerId").notNull().references(() => portalAccounts.id, { onDelete: "cascade" }),
  amount: decimal("amount", { precision: 12, scale: 2 }).notNull(),
  note: varchar("note", { length: 500 }),
  status: mysqlEnum("remittanceStatus", ["recorded", "successful", "failed"]).default("recorded").notNull(),
  reviewedByAdminId: int("reviewedByAdminId").references(() => adminAccounts.id, { onDelete: "restrict" }),
  reviewedAt: timestamp("reviewedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export const partnerInquiries = mysqlTable("partner_inquiries", {
  id: int("id").autoincrement().primaryKey(),
  requesterType: mysqlEnum("requesterType", ["supplier", "retailer"]).notNull(),
  corridor: mysqlEnum("corridor", ["china", "london", "local"]).notNull(),
  contactName: varchar("contactName", { length: 120 }).notNull(),
  companyName: varchar("companyName", { length: 160 }).notNull(),
  email: varchar("email", { length: 320 }).notNull(),
  phone: varchar("phone", { length: 48 }).notNull(),
  message: varchar("message", { length: 1000 }).notNull(),
  directoryVisibility: mysqlEnum("directoryVisibility", ["private", "listed"]).default("private").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;
export type PortalAccount = typeof portalAccounts.$inferSelect;
export type BaleDeal = typeof baleDeals.$inferSelect;
export type ProgressReport = typeof progressReports.$inferSelect;

/** Independent administrator accounts; separate from public portal accounts. */
export const adminAccounts = mysqlTable("admin_accounts", {
  id: int("id").autoincrement().primaryKey(),
  email: varchar("email", { length: 320 }).notNull().unique(),
  passwordHash: varchar("passwordHash", { length: 255 }).notNull(),
  fullName: varchar("fullName", { length: 120 }).notNull(),
  role: mysqlEnum("adminRole", ["admin", "super_admin"]).default("admin").notNull(),
  isActive: int("isActive").default(1).notNull(),
  mustChangePassword: int("mustChangePassword").default(0).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export const adminSessions = mysqlTable("admin_sessions", {
  id: int("id").autoincrement().primaryKey(),
  accountId: int("accountId").notNull().references(() => adminAccounts.id, { onDelete: "cascade" }),
  tokenHash: varchar("tokenHash", { length: 64 }).notNull().unique(),
  expiresAt: timestamp("expiresAt").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type AdminAccount = typeof adminAccounts.$inferSelect;

export const bankTransferPayments = mysqlTable(
  "bank_transfer_payments",
  {
    id: int("id").autoincrement().primaryKey(),
    orderId: int("orderId")
      .notNull()
      .references(() => marketplaceOrders.id, { onDelete: "restrict" }),
    transferReference: varchar("transferReference", { length: 100 }).notNull(),
    expectedAmount: bigint("expectedAmount", {
      mode: "bigint",
      unsigned: true,
    }).notNull(),
    currency: mysqlEnum("currency", ["NGN"]).default("NGN").notNull(),
    status: mysqlEnum("status", [
      "pending",
      "customer_notified",
      "verified",
      "rejected",
      "expired",
    ])
      .default("pending")
      .notNull(),
    reservationExpiresAt: timestamp("reservationExpiresAt").notNull(),
    customerAccessTokenHash: varchar("customerAccessTokenHash", {
      length: 64,
    }).notNull(),
    customerNotifiedAt: timestamp("customerNotifiedAt"),
    receiptStorageKey: varchar("receiptStorageKey", { length: 500 }),
    receiptFileName: varchar("receiptFileName", { length: 255 }),
    verifiedAt: timestamp("verifiedAt"),
    verifiedByAdminId: int("verifiedByAdminId").references(
      () => adminAccounts.id,
      { onDelete: "restrict" },
    ),
    rejectedAt: timestamp("rejectedAt"),
    rejectedByAdminId: int("rejectedByAdminId").references(
      () => adminAccounts.id,
      { onDelete: "restrict" },
    ),
    rejectionReason: varchar("rejectionReason", { length: 500 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("bank_transfer_payments_transfer_reference_uidx").on(
      table.transferReference,
    ),
    uniqueIndex("bank_transfer_payments_customer_token_hash_uidx").on(
      table.customerAccessTokenHash,
    ),
    uniqueIndex("bank_transfer_payments_order_uidx").on(table.orderId),
    index("bank_transfer_payments_status_idx").on(table.status),
    index("bank_transfer_payments_created_at_idx").on(table.createdAt),
  ],
);

/** Tracks verified platform-owned reserve cash, not retailer-held funds. */
export const reserveAccounts = mysqlTable(
  "reserve_accounts",
  {
    id: int("id").autoincrement().primaryKey(),
    currency: varchar("currency", { length: 3 }).notNull().unique(),
    verifiedCashBalance: decimal("verifiedCashBalance", {
      precision: 24,
      scale: 8,
    })
      .default("0")
      .notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [index("reserve_accounts_created_at_idx").on(table.createdAt)],
);

export const reserveDeposits = mysqlTable(
  "reserve_deposits",
  {
    id: int("id").autoincrement().primaryKey(),
    reserveAccountId: int("reserveAccountId")
      .notNull()
      .references(() => reserveAccounts.id, { onDelete: "restrict" }),
    amount: decimal("amount", { precision: 24, scale: 8 }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    paymentReference: varchar("paymentReference", { length: 160 }).notNull(),
    depositDate: timestamp("depositDate").notNull(),
    status: mysqlEnum("status", ["pending", "verified", "rejected"])
      .default("pending")
      .notNull(),
    recordedByAdminId: int("recordedByAdminId")
      .notNull()
      .references(() => adminAccounts.id, { onDelete: "restrict" }),
    verifiedByAdminId: int("verifiedByAdminId").references(
      () => adminAccounts.id,
      { onDelete: "restrict" },
    ),
    recordedAt: timestamp("recordedAt").defaultNow().notNull(),
    verifiedAt: timestamp("verifiedAt"),
    reviewerNote: varchar("reviewerNote", { length: 500 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    index("reserve_deposits_account_idx").on(table.reserveAccountId),
    index("reserve_deposits_currency_idx").on(table.currency),
    index("reserve_deposits_status_idx").on(table.status),
    index("reserve_deposits_created_at_idx").on(table.createdAt),
    uniqueIndex("reserve_deposits_currency_payment_reference_uidx").on(
      table.currency,
      table.paymentReference,
    ),
  ],
);

/** One allocation per retailer-partner order; the amount is the full principal. */
export const reserveAllocations = mysqlTable(
  "reserve_allocations",
  {
    id: int("id").autoincrement().primaryKey(),
    reserveAccountId: int("reserveAccountId")
      .notNull()
      .references(() => reserveAccounts.id, { onDelete: "restrict" }),
    orderId: int("orderId")
      .notNull()
      .unique()
      .references(() => marketplaceOrders.id, { onDelete: "restrict" }),
    amount: decimal("amount", { precision: 24, scale: 8 }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    status: mysqlEnum("status", [
      "active",
      "refund_committed",
      "released",
      "consumed",
      "payment_pending",
    ])
      .default("active")
      .notNull(),
    allocatedAt: timestamp("allocatedAt").defaultNow().notNull(),
    releasedAt: timestamp("releasedAt"),
    consumedAt: timestamp("consumedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    index("reserve_allocations_account_idx").on(table.reserveAccountId),
    index("reserve_allocations_currency_idx").on(table.currency),
    index("reserve_allocations_status_idx").on(table.status),
    index("reserve_allocations_created_at_idx").on(table.createdAt),
  ],
);

/** Refund obligations remain representable even when reserve funds are insufficient. */
export const buyerRefunds = mysqlTable(
  "buyer_refunds",
  {
    id: int("id").autoincrement().primaryKey(),
    reserveAccountId: int("reserveAccountId")
      .notNull()
      .references(() => reserveAccounts.id, { onDelete: "restrict" }),
    orderId: int("orderId")
      .notNull()
      .unique()
      .references(() => marketplaceOrders.id, { onDelete: "restrict" }),
    allocationId: int("allocationId").references(
      () => reserveAllocations.id,
      { onDelete: "restrict" },
    ),
    amount: decimal("amount", { precision: 24, scale: 8 }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    status: mysqlEnum("status", ["due", "recorded", "verified"])
      .default("due")
      .notNull(),
    dueAt: timestamp("dueAt").notNull(),
    recordedByAdminId: int("recordedByAdminId").references(
      () => adminAccounts.id,
      { onDelete: "restrict" },
    ),
    verifiedByAdminId: int("verifiedByAdminId").references(
      () => adminAccounts.id,
      { onDelete: "restrict" },
    ),
    paymentReference: varchar("paymentReference", { length: 160 }),
    recordedAt: timestamp("recordedAt"),
    verifiedAt: timestamp("verifiedAt"),
    reviewerNote: varchar("reviewerNote", { length: 500 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    index("buyer_refunds_account_idx").on(table.reserveAccountId),
    index("buyer_refunds_allocation_idx").on(table.allocationId),
    index("buyer_refunds_currency_idx").on(table.currency),
    index("buyer_refunds_status_idx").on(table.status),
    index("buyer_refunds_created_at_idx").on(table.createdAt),
    index("buyer_refunds_status_due_at_idx").on(table.status, table.dueAt),
  ],
);

export const reserveTransactions = mysqlTable(
  "reserve_transactions",
  {
    id: int("id").autoincrement().primaryKey(),
    reserveAccountId: int("reserveAccountId")
      .notNull()
      .references(() => reserveAccounts.id, { onDelete: "restrict" }),
    currency: varchar("currency", { length: 3 }).notNull(),
    amount: decimal("amount", { precision: 24, scale: 8 }).notNull(),
    transactionType: mysqlEnum("transactionType", [
      "deposit",
      "allocation",
      "allocation_release",
      "buyer_refund",
      "retailer_recovery",
      "adjustment",
    ]).notNull(),
    direction: mysqlEnum("direction", ["credit", "debit", "memo"]).notNull(),
    eventKey: varchar("eventKey", { length: 120 }).notNull(),
    referenceType: varchar("referenceType", { length: 40 }).notNull(),
    referenceId: int("referenceId").notNull(),
    description: varchar("description", { length: 500 }),
    performedByAdminId: int("performedByAdminId").references(
      () => adminAccounts.id,
      { onDelete: "restrict" },
    ),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("reserve_transactions_account_idx").on(table.reserveAccountId),
    index("reserve_transactions_currency_idx").on(table.currency),
    index("reserve_transactions_reference_idx").on(
      table.referenceType,
      table.referenceId,
    ),
    index("reserve_transactions_created_at_idx").on(table.createdAt),
    uniqueIndex("reserve_transactions_event_key_uidx").on(table.eventKey),
  ],
);
export const marketplaceListingImages = mysqlTable(
  "marketplace_listing_images",
  {
    id: int("id").autoincrement().primaryKey(),
    listingId: int("listingId")
      .notNull()
      .references(() => marketplaceListings.id, { onDelete: "cascade" }),
    storageKey: varchar("storageKey", { length: 500 }).notNull(),
    displayOrder: int("displayOrder").default(0).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("marketplace_listing_images_listing_idx").on(table.listingId),
    uniqueIndex("marketplace_listing_images_order_uidx").on(
      table.listingId,
      table.displayOrder,
    ),
    uniqueIndex("marketplace_listing_images_storage_key_uidx").on(
      table.storageKey,
    ),
  ],
);