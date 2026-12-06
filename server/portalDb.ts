import { and, asc, desc, eq, inArray, gt, sql } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import {
  baleDeals,
  partnerInquiries,
  portalAccounts,
  portalSessions,
  progressReports,
  marketplaceListings,
  marketplaceListingImages,
  marketplaceOrders,
  marketplaceOrderLines,
  retailerOrderProgress,
  buyerRemittances,
  reserveAccounts,
  reserveAllocations,
  reserveTransactions,
  type PortalAccount,
} from "../drizzle/schema";
import { getDb } from "./db";
import { addMoney, fromMinorUnits, toMinorUnits } from "./finance/money";
import {
  activatePartnerAllocationInTransaction,
  CHECKOUT_HOLD_DURATION_MS,
  reservePartnerPrincipal,
  type MarketplaceTransaction,
} from "./marketplaceCheckout";
import {
  ensureDueBuyerRefundInTransaction,
  normalizeStoredAmount,
  type ReserveDbTransaction,
  type ReserveOrderContext,
} from "./reserveDb";

function dbOrThrow() {
  return getDb().then(db => {
    if (!db) throw new Error("The portal database is not available.");
    return db;
  });
}
export type PublicPortalAccount = Omit<PortalAccount, "passwordHash">;
export function toPublicPortalAccount(
  account: PortalAccount
): PublicPortalAccount {
  const { passwordHash: _passwordHash, ...safe } = account;
  return safe;
}
export async function getPortalAccountByEmail(email: string) {
  const db = await dbOrThrow();
  return (
    (
      await db
        .select()
        .from(portalAccounts)
        .where(eq(portalAccounts.email, email))
        .limit(1)
    )[0] ?? null
  );
}
export async function getPortalAccountById(id: number) {
  const db = await dbOrThrow();
  return (
    (
      await db
        .select()
        .from(portalAccounts)
        .where(eq(portalAccounts.id, id))
        .limit(1)
    )[0] ?? null
  );
}
export async function createPortalAccount(input: {
  email: string;
  passwordHash: string;
  fullName: string;
  businessName: string;
  phone: string | null;
  location: string;
  role: "retailer" | "wholesaler" | "supplier";
  performanceSharing: "private" | "shared";
  approvalStatus?: "pending" | "approved";
}) {
  const db = await dbOrThrow();
  await db.insert(portalAccounts).values(input);
  const a = await getPortalAccountByEmail(input.email);
  if (!a) throw new Error("Could not load the new portal account.");
  return a;
}
export function hashSessionToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
export async function createPortalSession(
  accountId: number,
  token: string,
  expiresAt: Date
) {
  const db = await dbOrThrow();
  await db
    .insert(portalSessions)
    .values({ accountId, tokenHash: hashSessionToken(token), expiresAt });
}
export async function getPortalAccountBySessionToken(
  token: string
): Promise<PublicPortalAccount | null> {
  const db = await dbOrThrow();
  const s = (
    await db
      .select()
      .from(portalSessions)
      .where(eq(portalSessions.tokenHash, hashSessionToken(token)))
      .limit(1)
  )[0];
  if (!s || s.expiresAt.getTime() <= Date.now()) return null;
  const a = await getPortalAccountById(s.accountId);
  return a ? toPublicPortalAccount(a) : null;
}
export async function deletePortalSession(token: string) {
  const db = await dbOrThrow();
  await db
    .delete(portalSessions)
    .where(eq(portalSessions.tokenHash, hashSessionToken(token)));
}
export async function getRetailerSnapshot(id: number) {
  const db = await dbOrThrow();
  const deals = await db
    .select()
    .from(baleDeals)
    .where(eq(baleDeals.retailerId, id))
    .limit(500);
  const ids = deals.map(x => x.id);
  const reports = ids.length
    ? await db
        .select()
        .from(progressReports)
        .where(inArray(progressReports.dealId, ids))
        .limit(2000)
    : [];
  return { deals, reports };
}
export async function addBaleDeal(input: {
  retailerId: number;
  label: string;
  buyerName: string | null;
  dealType: "own_business" | "fixed_return" | "profit_split";
  capital: number;
  fixedProfitPercent: string | null;
  currency: "NGN" | "GBP" | "USD";
}) {
  const db = await dbOrThrow();
  await db.insert(baleDeals).values(input);
  return (
    await db
      .select()
      .from(baleDeals)
      .where(eq(baleDeals.retailerId, input.retailerId))
      .limit(500)
  ).sort((a, b) => b.id - a.id)[0];
}
export async function addProgressReport(input: {
  retailerId: number;
  dealId: number;
  itemsSold: number;
  revenue: number;
  expenses: number;
  note: string | null;
}) {
  const db = await dbOrThrow();
  await db.insert(progressReports).values(input);
}
export async function retailerOwnsDeal(retailerId: number, dealId: number) {
  const db = await dbOrThrow();
  return (
    (
      await db
        .select({ id: baleDeals.id })
        .from(baleDeals)
        .where(
          and(eq(baleDeals.id, dealId), eq(baleDeals.retailerId, retailerId))
        )
        .limit(1)
    ).length > 0
  );
}
export async function getWholesalerSnapshot() {
  const db = await dbOrThrow();
  const retailers = await db
    .select({
      id: portalAccounts.id,
      fullName: portalAccounts.fullName,
      businessName: portalAccounts.businessName,
      location: portalAccounts.location,
    })
    .from(portalAccounts)
    .where(
      and(
        eq(portalAccounts.role, "retailer"),
        eq(portalAccounts.performanceSharing, "shared")
      )
    )
    .limit(500);
  const ids = retailers.map(x => x.id);
  if (!ids.length) return [];
  const deals = await db
    .select()
    .from(baleDeals)
    .where(inArray(baleDeals.retailerId, ids))
    .limit(2000);
  const reports = await db
    .select()
    .from(progressReports)
    .where(inArray(progressReports.retailerId, ids))
    .limit(5000);
  return retailers
    .map(r => {
      const d = deals.filter(x => x.retailerId === r.id),
        p = reports.filter(x => x.retailerId === r.id),
        revenue = p.reduce((s, x) => s + x.revenue, 0),
        expenses = p.reduce((s, x) => s + x.expenses, 0);
      return {
        id: r.id,
        fullName: r.fullName,
        businessName: r.businessName,
        location: r.location,
        dealCount: d.length,
        activeDeals: d.filter(x => x.status === "active").length,
        itemsSold: p.reduce((s, x) => s + x.itemsSold, 0),
        revenue,
        expenses,
        reportedProfit: revenue - expenses,
        updateCount: p.length,
      };
    })
    .sort((a, b) => b.reportedProfit - a.reportedProfit);
}
export async function createPartnerInquiry(input: {
  requesterType: "supplier" | "retailer";
  corridor: "china" | "london" | "local";
  directoryVisibility: "private" | "listed";
  contactName: string;
  companyName: string;
  email: string;
  phone: string;
  message: string;
}) {
  const db = await dbOrThrow();
  await db.insert(partnerInquiries).values(input);
}
export async function getPartnerDirectory() {
  const db = await dbOrThrow();
  return db
    .select({
      id: partnerInquiries.id,
      requesterType: partnerInquiries.requesterType,
      corridor: partnerInquiries.corridor,
      contactName: partnerInquiries.contactName,
      companyName: partnerInquiries.companyName,
      email: partnerInquiries.email,
      phone: partnerInquiries.phone,
      message: partnerInquiries.message,
      createdAt: partnerInquiries.createdAt,
    })
    .from(partnerInquiries)
    .where(eq(partnerInquiries.directoryVisibility, "listed"))
    .orderBy(desc(partnerInquiries.createdAt))
    .limit(100);
}
export async function setRetailerPerformanceSharing(
  id: number,
  shared: boolean
) {
  const db = await dbOrThrow();
  await db
    .update(portalAccounts)
    .set({ performanceSharing: shared ? "shared" : "private" })
    .where(eq(portalAccounts.id, id));
}
export async function publicListings(search?: string) {
  const db = await dbOrThrow();
  const rows = await db
    .select({
      id: marketplaceListings.id,
      title: marketplaceListings.title,
      category: marketplaceListings.category,
      grade: marketplaceListings.grade,
      description: marketplaceListings.description,
      imageUrl: marketplaceListings.imageUrl,
      baleOrigin: marketplaceListings.baleOrigin,
      weightKg: marketplaceListings.weightKg,
      quantityAvailable: marketplaceListings.quantityAvailable,
      price: marketplaceListings.price,
      currency: marketplaceListings.currency,
      location: marketplaceListings.location,
      supplierName: portalAccounts.businessName,
    })
    .from(marketplaceListings)
    .innerJoin(
      portalAccounts,
      eq(portalAccounts.id, marketplaceListings.supplierId)
    )
    .where(
      and(
        eq(marketplaceListings.status, "published"),
        gt(marketplaceListings.quantityAvailable, 0),
        ...(search ? [] : [])
      )
    )
    .limit(300);
  const filteredRows = search
    ? rows.filter(r =>
        `${r.title} ${r.category} ${r.grade} ${r.location}`
          .concat(` ${r.baleOrigin ?? ""}`)
          .toLowerCase()
          .includes(search.toLowerCase())
      )
    : rows;
  const imagesByListingId = await getListingImageUrls(
    db,
    filteredRows.map(row => row.id)
  );
  return filteredRows.map(row => {
    const images = imagesByListingId.get(row.id) ?? [];
    return {
      ...row,
      images,
      imageUrl: images[0] ?? row.imageUrl,
    };
  });
}
export async function eligibleRetailers() {
  const db = await dbOrThrow();
  return db
    .select({
      id: portalAccounts.id,
      businessName: portalAccounts.businessName,
      location: portalAccounts.location,
    })
    .from(portalAccounts)
    .where(
      and(
        eq(portalAccounts.role, "retailer"),
        eq(portalAccounts.approvalStatus, "approved")
      )
    )
    .limit(500);
}
export async function createListing(v: any) {
  const db = await dbOrThrow();

  const [inserted] = await db
    .insert(marketplaceListings)
    .values(v)
    .$returningId();

  if (!inserted) {
    throw new Error("Listing creation did not return an inserted ID.");
  }

  const [listing] = await db
    .select()
    .from(marketplaceListings)
    .where(eq(marketplaceListings.id, inserted.id))
    .limit(1);

  if (!listing) {
    throw new Error("Created listing could not be retrieved.");
  }

  return listing;
}
export async function updateListing(id: number, supplierId: number, v: any) {
  const db = await dbOrThrow();
  await db
    .update(marketplaceListings)
    .set(v)
    .where(
      and(
        eq(marketplaceListings.id, id),
        eq(marketplaceListings.supplierId, supplierId)
      )
    );
}
export async function supplierListings(id: number) {
  const db = await dbOrThrow();
  const rows = await db
    .select()
    .from(marketplaceListings)
    .where(eq(marketplaceListings.supplierId, id))
    .orderBy(desc(marketplaceListings.createdAt))
    .limit(500);
  const imagesByListingId = await getListingImageUrls(
    db,
    rows.map(row => row.id)
  );
  return rows.map(row => {
    const images = imagesByListingId.get(row.id) ?? [];
    return {
      ...row,
      images,
      imageUrl: images[0] ?? row.imageUrl,
    };
  });
}

const MAX_LISTING_IMAGES = 5;

function marketplaceImageUrl(storageKey: string) {
  return `/marketplace-images/${storageKey}`;
}

async function getListingImageUrls(
  db: Awaited<ReturnType<typeof dbOrThrow>>,
  listingIds: number[]
) {
  const imagesByListingId = new Map<number, string[]>();
  if (!listingIds.length) return imagesByListingId;
  const images = await db
    .select({
      listingId: marketplaceListingImages.listingId,
      storageKey: marketplaceListingImages.storageKey,
      displayOrder: marketplaceListingImages.displayOrder,
      id: marketplaceListingImages.id,
    })
    .from(marketplaceListingImages)
    .where(inArray(marketplaceListingImages.listingId, listingIds))
    .orderBy(
      asc(marketplaceListingImages.listingId),
      asc(marketplaceListingImages.displayOrder),
      asc(marketplaceListingImages.id)
    );
  images.sort(
    (left, right) =>
      left.listingId - right.listingId ||
      left.displayOrder - right.displayOrder ||
      left.id - right.id
  );
  for (const image of images) {
    const urls = imagesByListingId.get(image.listingId) ?? [];
    urls.push(marketplaceImageUrl(image.storageKey));
    imagesByListingId.set(image.listingId, urls);
  }
  return imagesByListingId;
}

export async function getListingImagesByListingIds(listingIds: number[]) {
  const db = await dbOrThrow();
  return getListingImageUrls(db, [...new Set(listingIds)]);
}

export async function associateListingImage(
  listingId: number,
  supplierId: number,
  storageKey: string
) {
  const db = await dbOrThrow();
  return db.transaction(async tx => {
    const listing = (
      await tx
        .select({
          id: marketplaceListings.id,
          supplierId: marketplaceListings.supplierId,
        })
        .from(marketplaceListings)
        .where(
          and(
            eq(marketplaceListings.id, listingId),
            eq(marketplaceListings.supplierId, supplierId)
          )
        )
        .limit(1)
        .for("update")
    )[0];
    if (!listing || listing.supplierId !== supplierId) {
      throw new Error("Listing not found or does not belong to this supplier.");
    }

    const existingImages = await tx
      .select({
        id: marketplaceListingImages.id,
        storageKey: marketplaceListingImages.storageKey,
        displayOrder: marketplaceListingImages.displayOrder,
      })
      .from(marketplaceListingImages)
      .where(eq(marketplaceListingImages.listingId, listingId))
      .orderBy(
        asc(marketplaceListingImages.displayOrder),
        asc(marketplaceListingImages.id)
      )
      .for("update");
    if (existingImages.length >= MAX_LISTING_IMAGES) {
      throw new Error("A listing can have no more than five images.");
    }
    if (
      existingImages.some(
        (image, index) => image.displayOrder !== index
      )
    ) {
      throw new Error("Listing image display order is inconsistent.");
    }
    const displayOrder = existingImages.length;
    await tx
      .insert(marketplaceListingImages)
      .values({ listingId, storageKey, displayOrder });

    const images = [
      ...existingImages.map(image => marketplaceImageUrl(image.storageKey)),
      marketplaceImageUrl(storageKey),
    ];
    return {
      displayOrder,
      images,
      imageUrl: images[0] ?? null,
    };
  });
}
export async function placeMarketOrder(v: {
  buyerName: string;
  buyerEmail: string;
  buyerPhone: string;
  deliveryLocation: string;
  mode: "direct" | "retailer_partner";
  retailerId: number | null;
  items: { listingId: number; quantity: number }[];
}) {
  const db = await dbOrThrow();
  const quantities = new Map<number, number>();
  for (const item of v.items) {
    quantities.set(
      item.listingId,
      (quantities.get(item.listingId) ?? 0) + item.quantity
    );
  }
  const items = [...quantities].map(([listingId, quantity]) => ({
    listingId,
    quantity,
  })).sort((left, right) => left.listingId - right.listingId);
  if (items.length === 0) throw new Error("The order must contain at least one item.");
  const ids = items.map(item => item.listingId);
  const now = new Date();
  const orderRef = `BIB-${randomUUID().replace(/-/g, "").toUpperCase()}`;
  return db.transaction(async tx => {
    const listings = await tx
      .select()
      .from(marketplaceListings)
      .where(inArray(marketplaceListings.id, ids))
      .orderBy(asc(marketplaceListings.id))
      .for("update");
    if (listings.length !== ids.length)
      throw new Error("One or more listings are unavailable.");
    const lines = items.map(item => {
      const listing = listings.find(x => x.id === item.listingId);
      if (
        !listing ||
        listing.status !== "published" ||
        listing.quantityAvailable < item.quantity
      ) {
        throw new Error(
          `Insufficient available stock for ${listing?.title ?? "a listing"}.`,
        );
      }
      if (v.mode === "retailer_partner" && listing.currency !== "NGN") {
        throw new Error("Retailer-partner orders require NGN listings.");
      }
      const unitPriceMinor = toMinorUnits(listing.price, "NGN");
      const lineAmountMinor = unitPriceMinor * BigInt(item.quantity);
      return {
        listingId: listing.id,
        supplierId: listing.supplierId,
        titleSnapshot: listing.title,
        baleOriginSnapshot: listing.baleOrigin,
        weightKgSnapshot: listing.weightKg,
        quantity: item.quantity,
        unitPrice: fromMinorUnits(unitPriceMinor, "NGN"),
        lineAmount: fromMinorUnits(lineAmountMinor, "NGN"),
        lineAmountMinor,
      };
    });
    const totalMinor = lines.reduce(
      (sum, line) => sum + line.lineAmountMinor,
      0n,
    );
    const profitMinor = (totalMinor + 1n) / 2n;
    if (
      totalMinor > 999_999_999_999n ||
      (v.mode === "retailer_partner" &&
        totalMinor + profitMinor > 999_999_999_999n)
    ) {
      throw new RangeError("Order total exceeds the supported storage range.");
    }
    const total = fromMinorUnits(totalMinor, "NGN");
    const profit = fromMinorUnits(profitMinor, "NGN");
    const totalPayout = addMoney(total, profit, "NGN");
    const paymentExpiresAt = new Date(now.getTime() + CHECKOUT_HOLD_DURATION_MS);
    await tx.insert(marketplaceOrders).values({
      orderRef,
      buyerName: v.buyerName,
      buyerEmail: v.buyerEmail,
      buyerPhone: v.buyerPhone,
      deliveryLocation: v.deliveryLocation,
      mode: v.mode,
      retailerId: v.retailerId,
      investmentAmount: total,
      profitAmount: v.mode === "direct" ? "0.00" : profit,
      totalPayoutAmount: v.mode === "direct" ? "0.00" : totalPayout,
      paymentStatus: "pending",
      status: "payment_pending",
      manualPaymentConfirmed: 0,
      stockReservedAt: now,
      paymentExpiresAt,
    });
    const order = (
      await tx
        .select()
        .from(marketplaceOrders)
        .where(eq(marketplaceOrders.orderRef, orderRef))
        .limit(1)
    )[0];
    if (!order) throw new Error("Could not save the order request.");
    await tx
      .insert(marketplaceOrderLines)
      .values(
        lines.map(({ lineAmountMinor: _lineAmountMinor, ...line }) => ({
          ...line,
          orderId: order.id,
        })),
      );
    for (const item of items) {
      await tx
        .update(marketplaceListings)
        .set({
          quantityAvailable: sql`${marketplaceListings.quantityAvailable} - ${item.quantity}`,
        })
        .where(eq(marketplaceListings.id, item.listingId));
    }
    if (v.mode === "retailer_partner") {
      await reservePartnerPrincipal(tx, order, "payment_pending");
    }
    return {
      orderId: order.id,
      orderRef,
      investmentAmount: total,
      profitAmount: v.mode === "direct" ? "0.00" : profit,
      totalPayoutAmount: v.mode === "direct" ? "0.00" : totalPayout,
      paymentStatus: "pending",
    };
  });
}
export async function approveRetailer(id: number, approved: boolean) {
  const db = await dbOrThrow();
  await db
    .update(portalAccounts)
    .set({ approvalStatus: approved ? "approved" : "rejected" })
    .where(and(eq(portalAccounts.id, id), eq(portalAccounts.role, "retailer")));
}
export function addCalendarMonths(date: Date, months: number) {
  const result = new Date(date);
  const day = result.getDate();
  result.setDate(1);
  result.setMonth(result.getMonth() + months);
  const lastDay = new Date(
    result.getFullYear(),
    result.getMonth() + 1,
    0
  ).getDate();
  result.setDate(Math.min(day, lastDay));
  return result;
}
export async function confirmOrderPayment(id: number, confirmed: boolean) {
  const db = await dbOrThrow();
  await db.transaction(async tx => {
    const order = (
      await tx
        .select()
        .from(marketplaceOrders)
        .where(eq(marketplaceOrders.id, id))
        .limit(1)
        .for("update")
    )[0];
    if (!order) throw new Error("Order not found.");
    if (confirmed && order.status === "funded") return;
    if (!confirmed && order.status === "funded")
      throw new Error("A funded order cannot be unconfirmed.");
    if (!confirmed) {
      await tx
        .update(marketplaceOrders)
        .set({
          manualPaymentConfirmed: 0,
          paymentStatus: "pending",
          status: "payment_pending",
          fundedAt: null,
          repaymentDueAt: null,
        })
        .where(eq(marketplaceOrders.id, id));
      return;
    }

    const now = new Date();
    const hasStockHold = order.stockReservedAt !== null;
    if (
      hasStockHold &&
      (!order.paymentExpiresAt || order.paymentExpiresAt <= now)
    ) {
      throw new Error("The checkout stock hold has expired.");
    }
    const lines = await tx
      .select({
        listingId: marketplaceOrderLines.listingId,
        quantity: marketplaceOrderLines.quantity,
      })
      .from(marketplaceOrderLines)
      .where(eq(marketplaceOrderLines.orderId, id));
    const quantities = new Map<number, number>();
    for (const line of lines)
      quantities.set(
        line.listingId,
        (quantities.get(line.listingId) ?? 0) + line.quantity
      );
    const listingIds = [...quantities.keys()].sort((left, right) => left - right);
    if (!listingIds.length) throw new Error("The order has no stock lines.");
    const listings = listingIds.length
      ? await tx
          .select()
          .from(marketplaceListings)
          .where(inArray(marketplaceListings.id, listingIds))
          .orderBy(asc(marketplaceListings.id))
          .for("update")
      : [];
    if (!hasStockHold) {
      for (const [listingId, quantity] of quantities) {
        const listing = listings.find(item => item.id === listingId);
        if (
          !listing ||
          listing.status !== "published" ||
          listing.quantityAvailable < quantity
        ) {
          throw new Error(
            "There is not enough current stock to confirm this order."
          );
        }
      }
      for (const [listingId, quantity] of quantities) {
        await tx
          .update(marketplaceListings)
          .set({
            quantityAvailable: sql`${marketplaceListings.quantityAvailable} - ${quantity}`,
          })
          .where(eq(marketplaceListings.id, listingId));
      }
    }
    if (order.mode === "retailer_partner") {
      if (
        listings.length === 0 ||
        listings.some(listing => listing.currency !== "NGN")
      ) {
        throw new Error(
          "Retailer-partner orders can only be funded for NGN listings.",
        );
      }
      const allocation = (
        await tx
          .select()
          .from(reserveAllocations)
          .where(eq(reserveAllocations.orderId, id))
          .limit(1)
          .for("update")
      )[0];
      if (allocation?.status === "payment_pending") {
        await activatePartnerAllocationInTransaction(tx, order);
      } else {
        await reservePartnerPrincipal(tx, order, "active");
      }
    }
    const fundedAt = now;
    await tx
      .update(marketplaceOrders)
      .set({
        manualPaymentConfirmed: 1,
        paymentStatus: "confirmed",
        status: "funded",
        fundedAt,
        repaymentDueAt: order.mode === "retailer_partner"
          ? addCalendarMonths(fundedAt, 3)
          : null,
        paymentExpiresAt: null,
      })
      .where(eq(marketplaceOrders.id, id));
  });
}
export async function adminDashboard() {
  const db = await dbOrThrow();
  const pendingRetailers = await db
    .select({
      accountId: portalAccounts.id,
      fullName: portalAccounts.fullName,
      businessName: portalAccounts.businessName,
      location: portalAccounts.location,
      email: portalAccounts.email,
      createdAt: portalAccounts.createdAt,
    })
    .from(portalAccounts)
    .where(
      and(
        eq(portalAccounts.role, "retailer"),
        eq(portalAccounts.approvalStatus, "pending")
      )
    )
    .limit(500);
  const orders = await db
    .select()
    .from(marketplaceOrders)
    .where(eq(marketplaceOrders.status, "payment_pending"))
    .limit(500);
  const pendingOrders = [] as any[];
  for (const o of orders) {
    const ls = await db
      .select({
        title: marketplaceOrderLines.titleSnapshot,
        baleOrigin: marketplaceOrderLines.baleOriginSnapshot,
        weightKg: marketplaceOrderLines.weightKgSnapshot,
        quantity: marketplaceOrderLines.quantity,
        amount: marketplaceOrderLines.lineAmount,
        supplierId: marketplaceOrderLines.supplierId,
      })
      .from(marketplaceOrderLines)
      .where(eq(marketplaceOrderLines.orderId, o.id));
    const acc = o.retailerId
      ? (
          await db
            .select({ businessName: portalAccounts.businessName })
            .from(portalAccounts)
            .where(eq(portalAccounts.id, o.retailerId))
            .limit(1)
        )[0]
      : null;
    pendingOrders.push({
      orderId: o.id,
      orderRef: o.orderRef,
      title: ls.map(x => x.title).join(", "),
      quantity: ls.reduce((s, x) => s + x.quantity, 0),
      amount: o.investmentAmount,
      businessName: acc?.businessName ?? o.buyerName,
      supplierName: "",
      createdAt: o.createdAt,
      paymentStatus: o.paymentStatus,
    });
  }
  const pendingRemittances = await db
    .select({
      id: buyerRemittances.id,
      orderId: marketplaceOrders.id,
      orderRef: marketplaceOrders.orderRef,
      retailerBusinessName: portalAccounts.businessName,
      amount: buyerRemittances.amount,
      note: buyerRemittances.note,
      submittedAt: buyerRemittances.createdAt,
      investmentAmount: marketplaceOrders.investmentAmount,
      profitAmount: marketplaceOrders.profitAmount,
      totalPayoutAmount: marketplaceOrders.totalPayoutAmount,
    })
    .from(buyerRemittances)
    .innerJoin(
      marketplaceOrders,
      eq(buyerRemittances.orderId, marketplaceOrders.id)
    )
    .innerJoin(
      portalAccounts,
      eq(buyerRemittances.retailerId, portalAccounts.id)
    )
    .where(eq(buyerRemittances.status, "recorded"))
    .orderBy(desc(buyerRemittances.createdAt))
    .limit(500);
  return { pendingRetailers, pendingOrders, pendingRemittances };
}
export async function mySupplierOrders(id: number) {
  const db = await dbOrThrow();
  const lines = await db
    .select()
    .from(marketplaceOrderLines)
    .where(eq(marketplaceOrderLines.supplierId, id))
    .limit(2000);
  const ids = [...new Set(lines.map(x => x.orderId))];
  if (!ids.length) return [];
  const orders = await db
    .select({
      id: marketplaceOrders.id,
      orderRef: marketplaceOrders.orderRef,
      status: marketplaceOrders.status,
      paymentStatus: marketplaceOrders.paymentStatus,
      mode: marketplaceOrders.mode,
      createdAt: marketplaceOrders.createdAt,
    })
    .from(marketplaceOrders)
    .where(inArray(marketplaceOrders.id, ids));
  return orders.map(o => ({
    ...o,
    lines: lines
      .filter(l => l.orderId === o.id)
      .map(({ titleSnapshot, baleOriginSnapshot, weightKgSnapshot, quantity, unitPrice, lineAmount }) => ({
        title: titleSnapshot,
        baleOrigin: baleOriginSnapshot,
        weightKg: weightKgSnapshot,
        quantity,
        unitPrice,
        lineAmount,
      })),
  }));
}
export async function fundedRetailerOrders(id: number) {
  const db = await dbOrThrow();
  const orders = await db
    .select()
    .from(marketplaceOrders)
    .where(
      and(
        eq(marketplaceOrders.retailerId, id),
        eq(marketplaceOrders.status, "funded")
      )
    )
    .limit(500);
  return Promise.all(
    orders.map(async o => ({
      id: o.id,
      orderRef: o.orderRef,
      status: o.status,
      createdAt: o.createdAt,
      investmentAmount: o.investmentAmount,
      profitAmount: o.profitAmount,
      totalPayoutAmount: o.totalPayoutAmount,
      lines: await db
        .select({
          title: marketplaceOrderLines.titleSnapshot,
          baleOrigin: marketplaceOrderLines.baleOriginSnapshot,
          weightKg: marketplaceOrderLines.weightKgSnapshot,
          quantity: marketplaceOrderLines.quantity,
          unitPrice: marketplaceOrderLines.unitPrice,
          lineAmount: marketplaceOrderLines.lineAmount,
        })
        .from(marketplaceOrderLines)
        .where(eq(marketplaceOrderLines.orderId, o.id)),
      progress: await db
        .select()
        .from(retailerOrderProgress)
        .where(eq(retailerOrderProgress.orderId, o.id)),
      remittances: await db
        .select()
        .from(buyerRemittances)
        .where(eq(buyerRemittances.orderId, o.id)),
    }))
  );
}
export async function ownsFundedOrder(id: number, retailerId: number) {
  const db = await dbOrThrow();
  return (
    (
      await db
        .select({ id: marketplaceOrders.id })
        .from(marketplaceOrders)
        .where(
          and(
            eq(marketplaceOrders.id, id),
            eq(marketplaceOrders.retailerId, retailerId),
            eq(marketplaceOrders.status, "funded")
          )
        )
        .limit(1)
    ).length > 0
  );
}
export async function recordOrderProgress(v: any) {
  const db = await dbOrThrow();
  await db.insert(retailerOrderProgress).values(v);
}
function amountToMinorUnits(amount: string) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(amount);
  if (!match)
    throw new Error("A remittance amount has an invalid monetary value.");
  const minorUnits =
    Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(minorUnits))
    throw new Error(
      "A remittance amount exceeds the supported monetary range."
    );
  return minorUnits;
}
export async function recordRemittance(v: {
  orderId: number;
  retailerId: number;
  amount: string;
  note: string | null;
}) {
  const db = await dbOrThrow();
  await db.transaction(async tx => {
    const order = (
      await tx
        .select({
          totalPayoutAmount: marketplaceOrders.totalPayoutAmount,
          status: marketplaceOrders.status,
        })
        .from(marketplaceOrders)
        .where(
          and(
            eq(marketplaceOrders.id, v.orderId),
            eq(marketplaceOrders.retailerId, v.retailerId)
          )
        )
        .limit(1)
        .for("update")
    )[0];
    if (!order || order.status !== "funded")
      throw new Error(
        "Only an assigned funded order can receive a remittance record."
      );
    const existing = await tx
      .select({ amount: buyerRemittances.amount })
      .from(buyerRemittances)
      .where(
        and(
          eq(buyerRemittances.orderId, v.orderId),
          inArray(buyerRemittances.status, ["recorded", "successful"])
        )
      );
    const alreadyReserved = existing.reduce(
      (sum, row) => sum + amountToMinorUnits(row.amount),
      0
    );
    if (
      alreadyReserved + amountToMinorUnits(v.amount) >
      amountToMinorUnits(order.totalPayoutAmount)
    )
      throw new Error(
        "This remittance exceeds the remaining fixed payout amount."
      );
    await tx.insert(buyerRemittances).values({ ...v, status: "recorded" });
  });
}
export class RemittanceReviewError extends Error {
  constructor(
    message: string,
    readonly code: "NOT_FOUND" | "BAD_REQUEST" | "CONFLICT" = "BAD_REQUEST"
  ) {
    super(message);
    this.name = "RemittanceReviewError";
  }
}

async function successfulRemittanceTotal(
  tx: ReserveDbTransaction,
  orderId: number
) {
  const successfulRemittances = await tx
    .select({ amount: buyerRemittances.amount })
    .from(buyerRemittances)
    .where(
      and(
        eq(buyerRemittances.orderId, orderId),
        eq(buyerRemittances.status, "successful")
      )
    )
    .for("update");

  return successfulRemittances.reduce(
    (total, remittance) =>
      addMoney(total, normalizeStoredAmount(remittance.amount, "NGN"), "NGN"),
    fromMinorUnits(0n, "NGN")
  );
}

async function releaseCompletedRetailerAllocation(
  tx: ReserveDbTransaction,
  order: ReserveOrderContext,
  adminId: number,
  releasedAt: Date
) {
  const allocation = (
    await tx
      .select()
      .from(reserveAllocations)
      .where(eq(reserveAllocations.orderId, order.id))
      .limit(1)
      .for("update")
  )[0];
  if (!allocation || allocation.status !== "active") return;
  if (allocation.currency !== "NGN") {
    throw new RemittanceReviewError(
      "Retailer-partner reserve allocations must use NGN."
    );
  }

  const account = (
    await tx
      .select()
      .from(reserveAccounts)
      .where(eq(reserveAccounts.id, allocation.reserveAccountId))
      .limit(1)
      .for("update")
  )[0];
  if (!account || account.currency !== "NGN") {
    throw new RemittanceReviewError(
      "The NGN reserve account for this allocation was not found.",
      "NOT_FOUND"
    );
  }

  const eventKey = `reserve-allocation-release:order:${order.id}`;
  const existingEvent = (
    await tx
      .select({ id: reserveTransactions.id })
      .from(reserveTransactions)
      .where(eq(reserveTransactions.eventKey, eventKey))
      .limit(1)
      .for("update")
  )[0];
  if (existingEvent) {
    throw new RemittanceReviewError(
      "This order already has a reserve allocation release event.",
      "CONFLICT"
    );
  }

  const allocationAmount = fromMinorUnits(
    toMinorUnits(normalizeStoredAmount(allocation.amount, "NGN"), "NGN"),
    "NGN"
  );
  await tx
    .update(reserveAllocations)
    .set({ status: "released", releasedAt })
    .where(
      and(
        eq(reserveAllocations.id, allocation.id),
        eq(reserveAllocations.status, "active")
      )
    );
  await tx.insert(reserveTransactions).values({
    reserveAccountId: account.id,
    currency: "NGN",
    amount: allocationAmount,
    transactionType: "allocation_release",
    direction: "memo",
    eventKey,
    referenceType: "marketplace_order",
    referenceId: order.id,
    description: `Released NGN reserve allocation for fully repaid retailer-partner order ${order.orderRef}.`,
    performedByAdminId: adminId,
  });
}

async function recordLateRetailerRecovery(
  tx: ReserveDbTransaction,
  remittanceId: number,
  amount: string,
  adminId: number
) {
  const account = (
    await tx
      .select()
      .from(reserveAccounts)
      .where(eq(reserveAccounts.currency, "NGN"))
      .limit(1)
      .for("update")
  )[0];
  if (!account) {
    throw new RemittanceReviewError(
      "The NGN reserve account for retailer recovery was not found.",
      "NOT_FOUND"
    );
  }

  const eventKey = `retailer-recovery:remittance:${remittanceId}`;
  const existingEvent = (
    await tx
      .select({ id: reserveTransactions.id })
      .from(reserveTransactions)
      .where(eq(reserveTransactions.eventKey, eventKey))
      .limit(1)
      .for("update")
  )[0];
  if (existingEvent) {
    throw new RemittanceReviewError(
      "This remittance already has a retailer recovery entry.",
      "CONFLICT"
    );
  }

  const recoveredAmount = fromMinorUnits(
    toMinorUnits(normalizeStoredAmount(amount, "NGN"), "NGN"),
    "NGN"
  );
  const verifiedCashBalance = addMoney(
    normalizeStoredAmount(account.verifiedCashBalance, "NGN"),
    recoveredAmount,
    "NGN"
  );
  await tx
    .update(reserveAccounts)
    .set({ verifiedCashBalance })
    .where(eq(reserveAccounts.id, account.id));
  await tx.insert(reserveTransactions).values({
    reserveAccountId: account.id,
    currency: "NGN",
    amount: recoveredAmount,
    transactionType: "retailer_recovery",
    direction: "credit",
    eventKey,
    referenceType: "buyer_remittance",
    referenceId: remittanceId,
    description: `Recorded late retailer remittance ${remittanceId} as platform recovery.`,
    performedByAdminId: adminId,
  });
}

export async function reviewRemittance(
  remittanceId: number,
  status: "successful" | "failed",
  adminId: number
) {
  const db = await dbOrThrow();
  await db.transaction(async tx => {
    const initialRemittance = (
      await tx
        .select({ orderId: buyerRemittances.orderId })
        .from(buyerRemittances)
        .where(eq(buyerRemittances.id, remittanceId))
        .limit(1)
    )[0];
    if (!initialRemittance)
      throw new RemittanceReviewError("Remittance not found.", "NOT_FOUND");

    const order = (
      await tx
        .select({
          id: marketplaceOrders.id,
          retailerId: marketplaceOrders.retailerId,
          mode: marketplaceOrders.mode,
          status: marketplaceOrders.status,
          repaymentDueAt: marketplaceOrders.repaymentDueAt,
          investmentAmount: marketplaceOrders.investmentAmount,
          totalPayoutAmount: marketplaceOrders.totalPayoutAmount,
          orderRef: marketplaceOrders.orderRef,
        })
        .from(marketplaceOrders)
        .where(eq(marketplaceOrders.id, initialRemittance.orderId))
        .limit(1)
        .for("update")
    )[0];
    if (!order)
      throw new RemittanceReviewError(
        "The remittance order was not found.",
        "NOT_FOUND"
      );

    const remittance = (
      await tx
        .select()
        .from(buyerRemittances)
        .where(eq(buyerRemittances.id, remittanceId))
        .limit(1)
        .for("update")
    )[0];
    if (!remittance)
      throw new RemittanceReviewError("Remittance not found.", "NOT_FOUND");
    if (
      remittance.orderId !== order.id ||
      remittance.retailerId !== order.retailerId
    )
      throw new RemittanceReviewError(
        "The remittance does not belong to this order."
      );
    if (order.status !== "funded")
      throw new RemittanceReviewError(
        "Only remittances for funded orders can be reviewed."
      );
    if (remittance.status !== "recorded")
      throw new RemittanceReviewError(
        "This remittance has already been reviewed."
      );

    const reviewedAt = new Date();
    const deadlinePassed =
      order.mode === "retailer_partner" &&
      order.repaymentDueAt !== null &&
      reviewedAt >= order.repaymentDueAt;
    if (status === "successful" && deadlinePassed) {
      await ensureDueBuyerRefundInTransaction(tx, order, reviewedAt);
    }

    await tx
      .update(buyerRemittances)
      .set({
        status,
        reviewedByAdminId: adminId,
        reviewedAt,
      })
      .where(
        and(
          eq(buyerRemittances.id, remittanceId),
          eq(buyerRemittances.status, "recorded")
        )
      );

    if (status !== "successful" || order.mode !== "retailer_partner") return;

    if (deadlinePassed) {
      await recordLateRetailerRecovery(
        tx,
        remittance.id,
        remittance.amount,
        adminId
      );
      return;
    }

    const successfulTotal = await successfulRemittanceTotal(tx, order.id);
    if (
      toMinorUnits(successfulTotal, "NGN") >=
      toMinorUnits(normalizeStoredAmount(order.totalPayoutAmount, "NGN"), "NGN")
    ) {
      await releaseCompletedRetailerAllocation(tx, order, adminId, reviewedAt);
    }
  });
}
