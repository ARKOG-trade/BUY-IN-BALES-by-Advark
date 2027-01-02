import { and, asc, desc, eq, inArray, gt, isNull, like, or, sql } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import {
  baleDeals,
  partnerInquiries,
  portalAccounts,
  portalSessions,
  portalPasswordResets,
  progressReports,
  marketplaceListings,
  marketplaceListingImages,
  marketplaceOrders,
  marketplaceOrderLines,
  paystackPayments,
    retailerListingOffers,
  retailerOrderAllocations,
  customerRetailerPartnerships,
  customerRetailerRepayments,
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
import {
  calculateLogisticsFee,
  getOrderPayableAmount,
} from "./marketplaceLogistics";
import {
  BANK_TRANSFER_HOLD_DURATION_MS,
  createBankTransferPaymentInTransaction,
  getBankTransferDetails,
} from "./bankTransferConfig";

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
        isNull(marketplaceListings.deletedAt),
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
    const images = withLegacyListingCover(
      row.imageUrl,
      imagesByListingId.get(row.id) ?? []
    );
    return {
      ...row,
      images,
      imageUrl: images[0] ?? null,
    };
  });
}
export async function eligibleRetailers(input: {
  items: { listingId: number; quantity: number }[];
}) {
  const quantitiesByListing = new Map<number, number>();
  for (const item of input.items) {
    if (
      !Number.isSafeInteger(item.listingId) ||
      item.listingId <= 0 ||
      !Number.isSafeInteger(item.quantity) ||
      item.quantity <= 0
    ) {
      throw new Error("Invalid retailer eligibility cart.");
    }
    const quantity =
      (quantitiesByListing.get(item.listingId) ?? 0) + item.quantity;
    if (!Number.isSafeInteger(quantity)) {
      throw new Error("Invalid retailer eligibility cart.");
    }
    quantitiesByListing.set(item.listingId, quantity);
  }

  const items = [...quantitiesByListing]
    .map(([listingId, quantity]) => ({ listingId, quantity }))
    .sort((left, right) => left.listingId - right.listingId);
  if (!items.length) return [];

  const db = await dbOrThrow();
  const listingRows = await db
    .select({
      id: marketplaceListings.id,
      status: marketplaceListings.status,
      deletedAt: marketplaceListings.deletedAt,
      currency: marketplaceListings.currency,
      quantityAvailable: marketplaceListings.quantityAvailable,
    })
    .from(marketplaceListings)
    .where(inArray(marketplaceListings.id, items.map(item => item.listingId)));
  if (
    listingRows.length !== items.length ||
    items.some(item => {
      const listing = listingRows.find(row => row.id === item.listingId);
      return (
        !listing ||
        listing.status !== "published" ||
        listing.deletedAt != null ||
        listing.currency !== "NGN" ||
        listing.quantityAvailable < item.quantity
      );
    })
  ) {
    return [];
  }

  const offerRows = await db
    .select({
      retailerId: retailerListingOffers.retailerId,
      listingId: retailerListingOffers.listingId,
      approvedQuantity: retailerListingOffers.approvedQuantity,
      offerStatus: retailerListingOffers.status,
      retailerRole: portalAccounts.role,
      approvalStatus: portalAccounts.approvalStatus,
      businessName: portalAccounts.businessName,
      location: portalAccounts.location,
    })
    .from(retailerListingOffers)
    .innerJoin(
      portalAccounts,
      eq(portalAccounts.id, retailerListingOffers.retailerId),
    )
    .where(
      and(
        inArray(
          retailerListingOffers.listingId,
          items.map(item => item.listingId),
        ),
        eq(retailerListingOffers.status, "approved"),
        eq(portalAccounts.role, "retailer"),
        eq(portalAccounts.approvalStatus, "approved"),
      ),
    );

  const retailersById = new Map<
    number,
    {
      id: number;
      businessName: string;
      location: string;
      approvedQuantityByListing: Map<number, number>;
    }
  >();
  for (const offer of offerRows) {
    if (
      offer.offerStatus !== "approved" ||
      offer.retailerRole !== "retailer" ||
      offer.approvalStatus !== "approved"
    ) {
      continue;
    }
    const retailer = retailersById.get(offer.retailerId) ?? {
      id: offer.retailerId,
      businessName: offer.businessName,
      location: offer.location,
      approvedQuantityByListing: new Map<number, number>(),
    };
    retailer.approvedQuantityByListing.set(
      offer.listingId,
      offer.approvedQuantity,
    );
    retailersById.set(offer.retailerId, retailer);
  }

  const candidates = [...retailersById.values()].filter(retailer =>
    items.every(
      item =>
        (retailer.approvedQuantityByListing.get(item.listingId) ?? 0) > 0,
    ),
  );
  if (!candidates.length) return [];

  const now = new Date();
  const committedLines = await db
    .select({
      listingId: marketplaceOrderLines.listingId,
      retailerId: sql<number>`coalesce(${marketplaceOrderLines.retailerId}, ${marketplaceOrders.retailerId})`,
      quantity: marketplaceOrderLines.quantity,
    })
    .from(marketplaceOrderLines)
    .innerJoin(
      marketplaceOrders,
      eq(marketplaceOrders.id, marketplaceOrderLines.orderId),
    )
    .where(
      and(
        inArray(
          marketplaceOrderLines.listingId,
          items.map(item => item.listingId),
        ),
        inArray(
          marketplaceOrders.mode,
          ["retailer_partner", "customer_funded"],
        ),
        or(
          inArray(
            marketplaceOrderLines.retailerId,
            candidates.map(retailer => retailer.id),
          ),
          and(
            eq(marketplaceOrders.mode, "retailer_partner"),
            inArray(
              marketplaceOrders.retailerId,
              candidates.map(retailer => retailer.id),
            ),
          ),
        ),
        or(
          eq(marketplaceOrders.status, "funded"),
          and(
            eq(marketplaceOrders.status, "payment_pending"),
            gt(marketplaceOrders.paymentExpiresAt, now),
          ),
        ),
      ),
    );
  const committedByPair = new Map<string, number>();
  for (const line of committedLines) {
    if (line.retailerId === null) continue;
    const key = `${line.retailerId}:${line.listingId}`;
    committedByPair.set(
      key,
      (committedByPair.get(key) ?? 0) + line.quantity,
    );
  }

  return candidates
    .filter(retailer =>
      items.every(item => {
        const approvedQuantity =
          retailer.approvedQuantityByListing.get(item.listingId) ?? 0;
        const committedQuantity =
          committedByPair.get(`${retailer.id}:${item.listingId}`) ?? 0;
        return approvedQuantity - committedQuantity >= item.quantity;
      }),
    )
    .slice(0, 500)
    .map(({ id, businessName, location }) => ({
      id,
      businessName,
      location,
    }));
}

export async function submitRetailerListingOffer(
  retailerId: number,
  listingId: number,
  requestedQuantity: number,
) {
  if (
    !Number.isSafeInteger(requestedQuantity) ||
    requestedQuantity <= 0
  ) {
    throw new Error("Requested quantity must be a positive whole number.");
  }

  const db = await dbOrThrow();

  return db.transaction(async tx => {


    const retailer = (
      await tx
        .select({
          id: portalAccounts.id,
          role: portalAccounts.role,
          approvalStatus: portalAccounts.approvalStatus,
        })
        .from(portalAccounts)
        .where(eq(portalAccounts.id, retailerId))
        .limit(1)
        .for("update")
    )[0];

    if (
      !retailer ||
      retailer.role !== "retailer" ||
      retailer.approvalStatus !== "approved"
    ) {
      throw new Error("Only approved retailers can submit offers.");
    }

    const listing = (
      await tx
        .select()
        .from(marketplaceListings)
        .where(eq(marketplaceListings.id, listingId))
        .limit(1)
        .for("update")
    )[0];

    if (
      !listing ||
      listing.status !== "published" ||
      listing.deletedAt != null ||
      listing.quantityAvailable <= 0
    ) {
      throw new Error("This listing is not currently available.");
    }

    if (requestedQuantity > listing.quantityAvailable) {
      throw new Error(
        "Requested quantity cannot exceed the listing's available stock.",
      );
    }

    const existingOffer = (
      await tx
        .select()
        .from(retailerListingOffers)
        .where(
          and(
            eq(retailerListingOffers.listingId, listingId),
            eq(retailerListingOffers.retailerId, retailerId),
          ),
        )
        .limit(1)
        .for("update")
    )[0];

    if (existingOffer?.status === "approved") {
      throw new Error(
        "An approved offer cannot be changed. Contact Super Admin for review.",
      );
    }

    if (existingOffer) {
      await tx
        .update(retailerListingOffers)
        .set({
          requestedQuantity,
          approvedQuantity: 0,
          status: "pending",
          reviewedByAdminId: null,
          reviewedAt: null,
        })
        .where(eq(retailerListingOffers.id, existingOffer.id));

      return (
        await tx
          .select()
          .from(retailerListingOffers)
          .where(eq(retailerListingOffers.id, existingOffer.id))
          .limit(1)
      )[0];
    }

    const [inserted] = await tx
      .insert(retailerListingOffers)
      .values({
        listingId,
        retailerId,
        requestedQuantity,
      })
      .$returningId();

    if (!inserted) {
      throw new Error("Could not create the retailer offer.");
    }

    return (
      await tx
        .select()
        .from(retailerListingOffers)
        .where(eq(retailerListingOffers.id, inserted.id))
        .limit(1)
    )[0];
  });
}


export async function getRetailerListingOffers(retailerId: number) {
  const db = await dbOrThrow();

  return db
    .select({
      id: retailerListingOffers.id,
      listingId: retailerListingOffers.listingId,
      listingTitle: marketplaceListings.title,
      listingPrice: marketplaceListings.price,
      listingLocation: marketplaceListings.location,
      requestedQuantity: retailerListingOffers.requestedQuantity,
      approvedQuantity: retailerListingOffers.approvedQuantity,
      status: retailerListingOffers.status,
      reviewedAt: retailerListingOffers.reviewedAt,
      createdAt: retailerListingOffers.createdAt,
      updatedAt: retailerListingOffers.updatedAt,
    })
    .from(retailerListingOffers)
    .innerJoin(
      marketplaceListings,
      eq(marketplaceListings.id, retailerListingOffers.listingId),
    )
    .where(eq(retailerListingOffers.retailerId, retailerId))
    .orderBy(desc(retailerListingOffers.createdAt))
    .limit(500);
}

export async function reviewRetailerListingOffer(
  offerId: number,
  decision: "approved" | "rejected",
  adminId: number,
  approvedQuantity?: number,
) {
  if (!Number.isSafeInteger(offerId) || offerId <= 0) {
    throw new Error("Invalid retailer offer ID.");
  }
  if (!Number.isSafeInteger(adminId) || adminId <= 0) {
    throw new Error("Invalid Super Admin ID.");
  }
  if (decision !== "approved" && decision !== "rejected") {
    throw new Error("Invalid retailer offer decision.");
  }
  if (
    decision === "approved" &&
    (!Number.isSafeInteger(approvedQuantity) || approvedQuantity! <= 0)
  ) {
    throw new Error("Approved quantity must be a positive whole number.");
  }

  const db = await dbOrThrow();

  return db.transaction(async tx => {
    const offer = (
      await tx
        .select()
        .from(retailerListingOffers)
        .where(eq(retailerListingOffers.id, offerId))
        .limit(1)
        .for("update")
    )[0];

    if (!offer) {
      throw new Error("Retailer offer not found.");
    }
    if (offer.status !== "pending") {
      throw new Error("Only pending retailer offers can be reviewed.");
    }

    const listing = (
      await tx
        .select()
        .from(marketplaceListings)
        .where(eq(marketplaceListings.id, offer.listingId))
        .limit(1)
        .for("update")
    )[0];

    if (!listing) {
      throw new Error("The listing for this offer was not found.");
    }

    let finalApprovedQuantity = 0;

    if (decision === "approved") {
      if (
        listing.status !== "published" ||
        listing.deletedAt != null ||
        listing.quantityAvailable <= 0
      ) {
        throw new Error("This listing is not currently available for approval.");
      }

      if (approvedQuantity! > offer.requestedQuantity) {
        throw new Error("Approved quantity cannot exceed the requested quantity.");
      }

      if (approvedQuantity! > listing.quantityAvailable) {
        throw new Error("Approved quantity exceeds the listing's available stock.");
      }

      finalApprovedQuantity = approvedQuantity!;
    }

    const reviewedAt = new Date();

    await tx
      .update(retailerListingOffers)
      .set({
        status: decision,
        approvedQuantity: finalApprovedQuantity,
        reviewedByAdminId: adminId,
        reviewedAt,
      })
      .where(eq(retailerListingOffers.id, offerId));

    return {
      ...offer,
      status: decision,
      approvedQuantity: finalApprovedQuantity,
      reviewedByAdminId: adminId,
      reviewedAt,
    };
  });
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
        eq(marketplaceListings.supplierId, supplierId),
        isNull(marketplaceListings.deletedAt),
      )
    );
}
export async function supplierListings(id: number) {
  const db = await dbOrThrow();
  const rows = await db
    .select()
    .from(marketplaceListings)
    .where(
      and(
        eq(marketplaceListings.supplierId, id),
        isNull(marketplaceListings.deletedAt),
      ),
    )
    .orderBy(desc(marketplaceListings.createdAt))
    .limit(500);
  const imagesByListingId = await getListingImageUrls(
    db,
    rows.map(row => row.id)
  );
  return rows.map(row => {
    const images = withLegacyListingCover(
      row.imageUrl,
      imagesByListingId.get(row.id) ?? []
    );
    return {
      ...row,
      images,
      imageUrl: images[0] ?? null,
    };
  });
}

const MAX_LISTING_IMAGES = 5;

function marketplaceImageUrl(storageKey: string) {
  return `/marketplace-images/${storageKey}`;
}

function withLegacyListingCover(
  imageUrl: string | null,
  images: string[]
) {
  const gallery = imageUrl && !images.includes(imageUrl)
    ? [imageUrl, ...images]
    : images;
  return gallery.slice(0, MAX_LISTING_IMAGES);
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
          imageUrl: marketplaceListings.imageUrl,
        })
        .from(marketplaceListings)
        .where(
          and(
            eq(marketplaceListings.id, listingId),
            eq(marketplaceListings.supplierId, supplierId),
            isNull(marketplaceListings.deletedAt),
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
    const existingImageUrls = existingImages.map(image =>
      marketplaceImageUrl(image.storageKey)
    );
    const legacyCoverCount =
      listing.imageUrl && !existingImageUrls.includes(listing.imageUrl) ? 1 : 0;
    if (existingImages.length + legacyCoverCount >= MAX_LISTING_IMAGES) {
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

    const images = withLegacyListingCover(listing.imageUrl, [
      ...existingImageUrls,
      marketplaceImageUrl(storageKey),
    ]);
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
  deliveryState: string;
  mode: "direct" | "retailer_partner" | "customer_funded";
  paymentProvider?: "bank_transfer";
  retailerId: number | null;
  allocations?: {
    listingId: number;
    retailerId: number;
    quantity: number;
  }[];
  items: { listingId: number; quantity: number }[];
}) {
  if (v.paymentProvider === "bank_transfer" && !getBankTransferDetails()) {
    throw new Error("Bank transfer payment details are not configured.");
  }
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
  if (
    v.deliveryLocation !== v.deliveryState &&
    !v.deliveryLocation.startsWith(`${v.deliveryState}, `)
  ) {
    throw new Error("Delivery location must match the delivery state.");
  }
  const totalBales = items.reduce((sum, item) => sum + item.quantity, 0);
  const logisticsFee = calculateLogisticsFee(v.deliveryState, totalBales);
  const logisticsFeeMinor = toMinorUnits(logisticsFee, "NGN");
  const now = new Date();
  const db = await dbOrThrow();
  const ids = items.map(item => item.listingId);
  const orderRef = `BIB-${randomUUID().replace(/-/g, "").toUpperCase()}`;
  return db.transaction(async tx => {
    if (v.mode === "customer_funded") {
      if (!v.allocations?.length) {
        throw new Error("Allocate every item to an approved retailer.");
      }

      const allocatedQuantities = new Map<number, number>();

      for (const allocation of v.allocations) {
        if (
          !Number.isSafeInteger(allocation.listingId) ||
          !Number.isSafeInteger(allocation.retailerId) ||
          !Number.isSafeInteger(allocation.quantity) ||
          allocation.listingId <= 0 ||
          allocation.retailerId <= 0 ||
          allocation.quantity <= 0
        ) {
          throw new Error("Invalid retailer allocation.");
        }

        allocatedQuantities.set(
          allocation.listingId,
          (allocatedQuantities.get(allocation.listingId) ?? 0) +
            allocation.quantity,
        );
      }

      if (
        allocatedQuantities.size !== quantities.size ||
        [...quantities].some(
          ([listingId, quantity]) =>
            allocatedQuantities.get(listingId) !== quantity,
        )
      ) {
        throw new Error("Allocate every ordered quantity to a retailer.");
      }
    }

    const listings = await tx
      .select()
      .from(marketplaceListings)
      .where(inArray(marketplaceListings.id, ids))
      .orderBy(asc(marketplaceListings.id))
      .for("update");
    if (listings.length !== ids.length)
      throw new Error("One or more listings are unavailable.");
    if (v.mode === "retailer_partner") {
      if (!v.retailerId) {
        throw new Error("Choose an approved retailer.");
      }
      const retailer = (
        await tx
          .select({
            id: portalAccounts.id,
            role: portalAccounts.role,
            approvalStatus: portalAccounts.approvalStatus,
          })
          .from(portalAccounts)
          .where(eq(portalAccounts.id, v.retailerId))
          .limit(1)
          .for("update")
      )[0];
      if (
        !retailer ||
        retailer.role !== "retailer" ||
        retailer.approvalStatus !== "approved"
      ) {
        throw new Error("The selected retailer is not eligible.");
      }

      for (const item of items) {
        const offer = (
          await tx
            .select()
            .from(retailerListingOffers)
            .where(
              and(
                eq(retailerListingOffers.listingId, item.listingId),
                eq(retailerListingOffers.retailerId, v.retailerId),
              ),
            )
            .limit(1)
            .for("update")
        )[0];

        if (!offer || offer.status !== "approved") {
          throw new Error("The selected retailer is not eligible.");
        }

        const committedLines = await tx
          .select({
            quantity: marketplaceOrderLines.quantity,
          })
          .from(marketplaceOrderLines)
          .innerJoin(
            marketplaceOrders,
            eq(marketplaceOrderLines.orderId, marketplaceOrders.id),
          )
          .where(
            and(
              eq(marketplaceOrderLines.listingId, item.listingId),
              inArray(
                marketplaceOrders.mode,
                ["retailer_partner", "customer_funded"],
              ),
              or(
                eq(marketplaceOrderLines.retailerId, v.retailerId),
                and(
                  eq(marketplaceOrders.mode, "retailer_partner"),
                  eq(marketplaceOrders.retailerId, v.retailerId),
                ),
              ),
              or(
                eq(marketplaceOrders.status, "funded"),
                and(
                  eq(marketplaceOrders.status, "payment_pending"),
                  gt(marketplaceOrders.paymentExpiresAt, new Date()),
                ),
              ),
            ),
          )
          .for("update");
        const committedQuantity = committedLines.reduce(
          (sum, line) => sum + line.quantity,
          0,
        );

        if (item.quantity + committedQuantity > offer.approvedQuantity) {
          throw new Error(
            "The requested quantity exceeds the retailer's remaining approved offer.",
          );
        }
      }
    }
    if (v.mode === "customer_funded") {
      const allocations = v.allocations ?? [];
      const retailerIds = [...new Set(
        allocations.map(allocation => allocation.retailerId),
      )].sort((a, b) => a - b);

      const retailers = await tx
        .select({
          id: portalAccounts.id,
          role: portalAccounts.role,
          approvalStatus: portalAccounts.approvalStatus,
        })
        .from(portalAccounts)
        .where(inArray(portalAccounts.id, retailerIds))
        .orderBy(asc(portalAccounts.id))
        .for("update");

      if (
        retailers.length !== retailerIds.length ||
        retailers.some(
          retailer =>
            retailer.role !== "retailer" ||
            retailer.approvalStatus !== "approved",
        )
      ) {
        throw new Error("Every allocated retailer must be approved.");
      }

      const offerPairs = [
        ...new Map(
          allocations.map(allocation => [
            `${allocation.listingId}:${allocation.retailerId}`,
            {
              listingId: allocation.listingId,
              retailerId: allocation.retailerId,
            },
          ]),
        ).values(),
      ].sort(
        (a, b) =>
          a.listingId - b.listingId ||
          a.retailerId - b.retailerId,
      );

      for (const pair of offerPairs) {
        const offer = (
          await tx
            .select()
            .from(retailerListingOffers)
            .where(
              and(
                eq(retailerListingOffers.listingId, pair.listingId),
                eq(retailerListingOffers.retailerId, pair.retailerId),
              ),
            )
            .limit(1)
            .for("update")
        )[0];

        if (!offer || offer.status !== "approved") {
          throw new Error(
            "Every allocated retailer must have an approved listing offer.",
          );
        }

        const fundedLines = await tx
          .select({
            quantity: marketplaceOrderLines.quantity,
          })
          .from(marketplaceOrderLines)
          .innerJoin(
            marketplaceOrders,
            eq(marketplaceOrderLines.orderId, marketplaceOrders.id),
          )
          .where(
            and(
              eq(marketplaceOrderLines.listingId, pair.listingId),
              eq(marketplaceOrderLines.retailerId, pair.retailerId),
              eq(marketplaceOrders.status, "funded"),
            ),
          );

        const pendingLines = await tx
          .select({
            quantity: marketplaceOrderLines.quantity,
          })
          .from(marketplaceOrderLines)
          .innerJoin(
            marketplaceOrders,
            eq(marketplaceOrderLines.orderId, marketplaceOrders.id),
          )
          .where(
            and(
              eq(marketplaceOrderLines.listingId, pair.listingId),
              eq(marketplaceOrderLines.retailerId, pair.retailerId),
              eq(marketplaceOrders.status, "payment_pending"),
              gt(marketplaceOrders.paymentExpiresAt, now),
            ),
          );

        const committedQuantity = [
          ...fundedLines,
          ...pendingLines,
        ].reduce((sum, line) => sum + line.quantity, 0);

        const requestedQuantity = allocations
          .filter(
            allocation =>
              allocation.listingId === pair.listingId &&
              allocation.retailerId === pair.retailerId,
          )
          .reduce((sum, allocation) => sum + allocation.quantity, 0);

        if (
          requestedQuantity + committedQuantity >
          offer.approvedQuantity
        ) {
          throw new Error(
            "The requested quantity exceeds the retailer's remaining approved offer.",
          );
        }
      }
    }
    const allocationsByListing = new Map<number, Map<number, number>>();

    if (v.mode === "customer_funded") {
      for (const allocation of v.allocations ?? []) {
        const retailerQuantities =
          allocationsByListing.get(allocation.listingId) ??
          new Map<number, number>();

        retailerQuantities.set(
          allocation.retailerId,
          (retailerQuantities.get(allocation.retailerId) ?? 0) +
            allocation.quantity,
        );

        allocationsByListing.set(allocation.listingId, retailerQuantities);
      }
    }

    const lines = items.flatMap(item => {
      const listing = listings.find(x => x.id === item.listingId);

      if (
        !listing ||
        listing.status !== "published" ||
        listing.deletedAt != null ||
        listing.quantityAvailable < item.quantity
      ) {
        throw new Error(
          `Insufficient available stock for ${listing?.title ?? "a listing"}.`,
        );
      }

      if (
        (v.mode === "retailer_partner" ||
          v.mode === "customer_funded") &&
        listing.currency !== "NGN"
      ) {
        throw new Error(
          "Retailer-partner orders require NGN listings.",
        );
      }

      const unitPriceMinor = toMinorUnits(listing.price, "NGN");

      const lineAllocations =
        v.mode === "customer_funded"
          ? [...(allocationsByListing.get(item.listingId) ?? new Map())].map(
              ([retailerId, quantity]) => ({ retailerId, quantity }),
            )
            : [{
                retailerId:
                  v.mode === "retailer_partner" ? v.retailerId : null,
                quantity: item.quantity,
              }];

      return lineAllocations.map(allocation => {
        const lineAmountMinor =
          unitPriceMinor * BigInt(allocation.quantity);

        return {
          listingId: listing.id,
          retailerId: allocation.retailerId,
          supplierId: listing.supplierId,
          titleSnapshot: listing.title,
          baleOriginSnapshot: listing.baleOrigin,
          weightKgSnapshot: listing.weightKg,
          quantity: allocation.quantity,
          unitPrice: fromMinorUnits(unitPriceMinor, "NGN"),
          lineAmount: fromMinorUnits(lineAmountMinor, "NGN"),
          lineAmountMinor,
        };
      });
    });
    const totalMinor = lines.reduce(
      (sum, line) => sum + line.lineAmountMinor,
      0n,
    );
    let profitMinor: bigint;

    if (v.mode === "customer_funded") {
      const retailerPrincipals = new Map<number, bigint>();

      for (const line of lines) {
        if (line.retailerId === null) {
          throw new Error("Every customer-funded order line must have a retailer.");
        }

        retailerPrincipals.set(
          line.retailerId,
          (retailerPrincipals.get(line.retailerId) ?? 0n) +
            line.lineAmountMinor,
        );
      }

      profitMinor = [...retailerPrincipals.values()].reduce(
        (sum, principal) => sum + (principal + 1n) / 2n,
        0n,
      );
    } else {
      profitMinor = (totalMinor + 1n) / 2n;
    }

    if (
      totalMinor > 999_999_999_999n ||
      totalMinor + logisticsFeeMinor > 999_999_999_999n ||
      (v.mode !== "direct" &&
        totalMinor + profitMinor > 999_999_999_999n)
    ) {
      throw new RangeError("Order total exceeds the supported storage range.");
    }
    const total = fromMinorUnits(totalMinor, "NGN");
    const profit = fromMinorUnits(profitMinor, "NGN");
    const totalPayout = addMoney(total, profit, "NGN");
    const holdStartedAt = new Date();
    const paymentExpiresAt = new Date(
      holdStartedAt.getTime() +
        (v.paymentProvider === "bank_transfer"
          ? BANK_TRANSFER_HOLD_DURATION_MS
          : CHECKOUT_HOLD_DURATION_MS),
    );
    await tx.insert(marketplaceOrders).values({
      orderRef,
      buyerName: v.buyerName,
      buyerEmail: v.buyerEmail,
      buyerPhone: v.buyerPhone,
      deliveryLocation: v.deliveryLocation,
      mode: v.mode,
      retailerId: v.retailerId,
      investmentAmount: total,
      logisticsFee,
      profitAmount: v.mode === "direct" ? "0.00" : profit,
      totalPayoutAmount: v.mode === "direct" ? "0.00" : totalPayout,
      paymentStatus: "pending",
      status: "payment_pending",
      manualPaymentConfirmed: 0,
      paymentProvider: v.paymentProvider ?? null,
      stockReservedAt: holdStartedAt,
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
    const bankTransfer =
      v.paymentProvider === "bank_transfer"
        ? await createBankTransferPaymentInTransaction(
            tx,
            order,
            holdStartedAt,
          )
        : undefined;
    return {
      orderId: order.id,
      orderRef,
      investmentAmount: total,
      logisticsFee,
      payableAmount: getOrderPayableAmount(total, logisticsFee),
      profitAmount: v.mode === "direct" ? "0.00" : profit,
      totalPayoutAmount: v.mode === "direct" ? "0.00" : totalPayout,
      paymentStatus: "pending",
      ...(bankTransfer
        ? {
            transferReference: bankTransfer.transferReference,
            customerAccessToken: bankTransfer.accessToken,
            paymentExpiresAt,
          }
        : {}),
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
export async function approveSupplier(id: number, approved: boolean) {
  const db = await dbOrThrow();
  await db
    .update(portalAccounts)
    .set({ approvalStatus: approved ? "approved" : "rejected" })
    .where(and(eq(portalAccounts.id, id), eq(portalAccounts.role, "supplier")));
}
export function addCalendarMonths(date: Date, months: number) {
  const result = new Date(date);
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const lastDay = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
  ).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}
export class UnresolvedPaystackAttemptError extends Error {
  constructor() {
    super(
      "A Paystack payment attempt must be resolved before manually confirming this order.",
    );
    this.name = "UnresolvedPaystackAttemptError";
  }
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
    if (!confirmed && order.status === "funded")
      throw new Error("A funded order cannot be unconfirmed.");
    if (!confirmed) {
      if (order.paymentProvider && order.paymentProvider !== "manual") {
        throw new Error("This order cannot be changed through manual payment review.");
      }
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

    await confirmOrderPaymentInTransaction(tx, order, new Date(), "manual");
  });
}

export async function confirmOrderPaymentInTransaction(
  tx: MarketplaceTransaction,
  order: typeof marketplaceOrders.$inferSelect,
  now: Date,
  provider: "manual" | "bank_transfer",
) {
  const id = order.id;
  if (order.status === "funded") return;
  if (order.status !== "payment_pending" || order.paymentStatus !== "pending") {
    throw new Error("This order is no longer awaiting payment.");
  }
  if (
    (provider === "bank_transfer" &&
      order.paymentProvider !== "bank_transfer") ||
    (provider === "manual" &&
      order.paymentProvider &&
      order.paymentProvider !== "manual" &&
      order.paymentProvider !== "paystack")
  ) {
    throw new Error("This order belongs to a different payment provider.");
  }
  const unresolvedPaystackAttempt = (
    await tx
      .select({ id: paystackPayments.id })
      .from(paystackPayments)
      .where(
        and(
          eq(paystackPayments.orderId, id),
          ...(provider === "bank_transfer"
            ? []
            : [
                inArray(paystackPayments.status, [
                  "initialized",
                  "successful",
                  "refund_required",
                  "reconciliation_required",
                ]),
              ]),
        ),
      )
      .limit(1)
      .for("update")
  )[0];
  if (unresolvedPaystackAttempt) {
    if (provider === "bank_transfer") {
      throw new Error("This order already has a Paystack payment attempt.");
    }
    throw new UnresolvedPaystackAttemptError();
  }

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
      retailerId: marketplaceOrderLines.retailerId,
      quantity: marketplaceOrderLines.quantity,
      lineAmount: marketplaceOrderLines.lineAmount,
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
  const listings = await tx
    .select()
    .from(marketplaceListings)
    .where(inArray(marketplaceListings.id, listingIds))
    .orderBy(asc(marketplaceListings.id))
    .for("update");
  if (!hasStockHold) {
    for (const [listingId, quantity] of quantities) {
      const listing = listings.find(item => item.id === listingId);
      if (
        !listing ||
        listing.status !== "published" ||
        listing.deletedAt != null ||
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

  if (order.mode === "customer_funded") {
    const retailerSettlements = new Map<
      number,
      { quantity: number; principalMinor: bigint }
    >();

    for (const line of await tx
      .select({
        retailerId: marketplaceOrderLines.retailerId,
        quantity: marketplaceOrderLines.quantity,
        lineAmount: marketplaceOrderLines.lineAmount,
      })
      .from(marketplaceOrderLines)
      .where(eq(marketplaceOrderLines.orderId, id))) {
      if (line.retailerId === null) {
        throw new Error(
          "Every customer-funded order line must have a retailer.",
        );
      }

      const current = retailerSettlements.get(line.retailerId) ?? {
        quantity: 0,
        principalMinor: 0n,
      };

      current.quantity += line.quantity;
      current.principalMinor += toMinorUnits(line.lineAmount, "NGN");
      retailerSettlements.set(line.retailerId, current);
    }

    const totalPrincipalMinor = [...retailerSettlements.values()].reduce(
      (sum, item) => sum + item.principalMinor,
      0n,
    );

    if (
      retailerSettlements.size === 0 ||
      totalPrincipalMinor !== toMinorUnits(order.investmentAmount, "NGN")
    ) {
      throw new Error(
        "Customer-funded retailer allocations do not match the order total.",
      );
    }

    for (const [retailerId, settlement] of [...retailerSettlements].sort(
      ([left], [right]) => left - right,
    )) {
      const principal = fromMinorUnits(
        settlement.principalMinor,
        "NGN",
      );
      const profit = fromMinorUnits(
        (settlement.principalMinor + 1n) / 2n,
        "NGN",
      );
      const totalPayout = addMoney(principal, profit, "NGN");

      await tx.insert(retailerOrderAllocations).values({
        orderId: id,
        retailerId,
        quantity: settlement.quantity,
        principalAmount: principal,
        status: "pending",
      });

      const allocation = (
        await tx
          .select()
          .from(retailerOrderAllocations)
          .where(
            and(
              eq(retailerOrderAllocations.orderId, id),
              eq(retailerOrderAllocations.retailerId, retailerId),
            ),
          )
          .limit(1)
      )[0];

      if (!allocation) {
        throw new Error("Could not create a retailer order allocation.");
      }

      await tx.insert(customerRetailerPartnerships).values({
        allocationId: allocation.id,
        customerName: order.buyerName,
        customerEmail: order.buyerEmail,
        retailerId,
        principalAmount: principal,
        profitAmount: profit,
        totalPayoutAmount: totalPayout,
        fundedAt,
        dueAt: addCalendarMonths(fundedAt, 3),
        status: "active",
      });
    }
  }
  if (
    provider === "bank_transfer" &&
    (!order.paymentExpiresAt || order.paymentExpiresAt <= new Date())
  ) {
    throw new Error("The checkout stock hold has expired.");
  }
  await tx
    .update(marketplaceOrders)
    .set({
      manualPaymentConfirmed: 1,
      paymentStatus: "confirmed",
      status: "funded",
      paymentProvider: provider,
      fundedAt,
      repaymentDueAt: order.mode === "retailer_partner"
        ? addCalendarMonths(fundedAt, 3)
        : null,
      paymentExpiresAt: null,
    })
    .where(eq(marketplaceOrders.id, id));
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
  const pendingSuppliers = await db
    .select({
      accountId: portalAccounts.id,
      businessName: portalAccounts.businessName,
      fullName: portalAccounts.fullName,
      phone: portalAccounts.phone,
      email: portalAccounts.email,
      location: portalAccounts.location,
      createdAt: portalAccounts.createdAt,
    })
    .from(portalAccounts)
    .where(
      and(
        eq(portalAccounts.role, "supplier"),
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
      investmentAmount: o.investmentAmount,
      logisticsFee: o.logisticsFee,
      payableAmount: getOrderPayableAmount(o.investmentAmount, o.logisticsFee),
      amount: getOrderPayableAmount(o.investmentAmount, o.logisticsFee),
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
  return {
    pendingRetailers,
    pendingSuppliers,
    pendingOrders,
    pendingRemittances,
  };
}

const paymentAttentionStatuses = [
  "failed",
  "refund_required",
  "reconciliation_required",
] as const;

function adminListOffset(page: number, pageSize: number) {
  const offset = (page - 1) * pageSize;
  if (!Number.isSafeInteger(offset)) {
    throw new RangeError("The requested admin page is too large.");
  }
  return offset;
}

export async function adminWorkspaceOverview() {
  const db = await dbOrThrow();
  const [orderSummary] = await db
    .select({
      totalOrders: sql<number>`count(*)`,
      pendingPayments: sql<number>`coalesce(sum(case when ${marketplaceOrders.status} = 'payment_pending' and ${marketplaceOrders.paymentStatus} = 'pending' then 1 else 0 end), 0)`,
    })
    .from(marketplaceOrders);
  const [received] = await db
    .select({
      amount: sql<string>`coalesce(sum(${marketplaceOrders.investmentAmount} + ${marketplaceOrders.logisticsFee}), 0)`,
    })
    .from(marketplaceOrders)
    .where(eq(marketplaceOrders.paymentStatus, "confirmed"));
  const [attention] = await db
    .select({
      orderCount: sql<number>`count(distinct ${paystackPayments.orderId})`,
    })
    .from(paystackPayments)
    .where(inArray(paystackPayments.status, [...paymentAttentionStatuses]));

  return {
    totalOrders: Number(orderSummary?.totalOrders ?? 0),
    paymentsReceived: String(received?.amount ?? "0"),
    pendingPayments: Number(orderSummary?.pendingPayments ?? 0),
    ordersRequiringAttention: Number(attention?.orderCount ?? 0),
  };
}

export async function adminMarketplaceOrders(input: {
  page: number;
  pageSize: number;
  search?: string;
  mode?: "direct" | "retailer_partner" | "customer_funded";
  paymentStatus?: "pending" | "confirmed" | "rejected";
  status?: "payment_pending" | "funded" | "cancelled";
}) {
  const db = await dbOrThrow();
  const search = input.search?.trim();
  const pattern = search ? `%${search}%` : undefined;
  const where = and(
    input.mode ? eq(marketplaceOrders.mode, input.mode) : undefined,
    input.paymentStatus
      ? eq(marketplaceOrders.paymentStatus, input.paymentStatus)
      : undefined,
    input.status ? eq(marketplaceOrders.status, input.status) : undefined,
    pattern
      ? or(
          like(marketplaceOrders.orderRef, pattern),
          like(marketplaceOrders.buyerName, pattern),
          like(marketplaceOrders.buyerEmail, pattern),
        )
      : undefined,
  );
  const [totalRow] = await db
    .select({ total: sql<number>`count(*)` })
    .from(marketplaceOrders)
    .where(where);
  const orders = await db
    .select({
      id: marketplaceOrders.id,
      orderRef: marketplaceOrders.orderRef,
      buyerName: marketplaceOrders.buyerName,
      investmentAmount: marketplaceOrders.investmentAmount,
      logisticsFee: marketplaceOrders.logisticsFee,
      profitAmount: marketplaceOrders.profitAmount,
      totalPayoutAmount: marketplaceOrders.totalPayoutAmount,
      mode: marketplaceOrders.mode,
      paymentStatus: marketplaceOrders.paymentStatus,
      status: marketplaceOrders.status,
      createdAt: marketplaceOrders.createdAt,
    })
    .from(marketplaceOrders)
    .where(where)
    .orderBy(desc(marketplaceOrders.createdAt), desc(marketplaceOrders.id))
    .limit(input.pageSize)
    .offset(adminListOffset(input.page, input.pageSize));
  const orderIds = orders.map(order => order.id);
  const lineRows = orderIds.length
    ? await db
        .select({
          orderId: marketplaceOrderLines.orderId,
          title: marketplaceOrderLines.titleSnapshot,
          quantity: marketplaceOrderLines.quantity,
          lineAmount: marketplaceOrderLines.lineAmount,
        })
        .from(marketplaceOrderLines)
        .where(inArray(marketplaceOrderLines.orderId, orderIds))
    : [];
  const linesByOrder = new Map<
    number,
    Array<{ title: string; quantity: number; lineAmount: string }>
  >();
  for (const line of lineRows) {
    const lines = linesByOrder.get(line.orderId) ?? [];
    lines.push({
      title: line.title,
      quantity: line.quantity,
      lineAmount: line.lineAmount,
    });
    linesByOrder.set(line.orderId, lines);
  }

  return {
    rows: orders.map(order => ({
      ...order,
      payableAmount: getOrderPayableAmount(
        order.investmentAmount,
        order.logisticsFee,
      ),
      items: linesByOrder.get(order.id) ?? [],
    })),
    total: Number(totalRow?.total ?? 0),
    page: input.page,
    pageSize: input.pageSize,
  };
}

export async function adminMarketplaceOrderDetails(orderId: number) {
  const db = await dbOrThrow();
  const order = (
    await db
      .select({
        id: marketplaceOrders.id,
        orderRef: marketplaceOrders.orderRef,
        buyerName: marketplaceOrders.buyerName,
        buyerEmail: marketplaceOrders.buyerEmail,
        buyerPhone: marketplaceOrders.buyerPhone,
        deliveryLocation: marketplaceOrders.deliveryLocation,
        mode: marketplaceOrders.mode,
        investmentAmount: marketplaceOrders.investmentAmount,
        logisticsFee: marketplaceOrders.logisticsFee,
        profitAmount: marketplaceOrders.profitAmount,
        totalPayoutAmount: marketplaceOrders.totalPayoutAmount,
        paymentStatus: marketplaceOrders.paymentStatus,
        status: marketplaceOrders.status,
        createdAt: marketplaceOrders.createdAt,
        fundedAt: marketplaceOrders.fundedAt,
        repaymentDueAt: marketplaceOrders.repaymentDueAt,
      })
      .from(marketplaceOrders)
      .where(eq(marketplaceOrders.id, orderId))
      .limit(1)
  )[0];
  if (!order) return null;
  const items = await db
    .select({
      title: marketplaceOrderLines.titleSnapshot,
      quantity: marketplaceOrderLines.quantity,
      unitPrice: marketplaceOrderLines.unitPrice,
      lineAmount: marketplaceOrderLines.lineAmount,
    })
    .from(marketplaceOrderLines)
    .where(eq(marketplaceOrderLines.orderId, orderId));
  return {
    ...order,
    payableAmount: getOrderPayableAmount(
      order.investmentAmount,
      order.logisticsFee,
    ),
    items,
  };
}

export async function adminPaystackTransactions(input: {
  page: number;
  pageSize: number;
  search?: string;
  status?:
    | "initialized"
    | "successful"
    | "failed"
    | "expired"
    | "refund_required"
    | "reconciliation_required";
  attentionOnly?: boolean;
}) {
  const db = await dbOrThrow();
  const pattern = input.search?.trim()
    ? `%${input.search.trim()}%`
    : undefined;
  const where = and(
    input.status ? eq(paystackPayments.status, input.status) : undefined,
    input.attentionOnly
      ? inArray(paystackPayments.status, [...paymentAttentionStatuses])
      : undefined,
    pattern
      ? or(
          like(paystackPayments.reference, pattern),
          like(paystackPayments.transactionId, pattern),
          like(marketplaceOrders.orderRef, pattern),
        )
      : undefined,
  );
  const [totalRow] = await db
    .select({ total: sql<number>`count(*)` })
    .from(paystackPayments)
    .innerJoin(
      marketplaceOrders,
      eq(paystackPayments.orderId, marketplaceOrders.id),
    )
    .where(where);
  const rows = await db
    .select({
      id: paystackPayments.id,
      reference: paystackPayments.reference,
      amount: paystackPayments.amount,
      currency: paystackPayments.currency,
      transactionId: paystackPayments.transactionId,
      observedTransactionId: paystackPayments.observedTransactionId,
      status: paystackPayments.status,
      createdAt: paystackPayments.createdAt,
      paidAt: paystackPayments.paidAt,
      orderRef: marketplaceOrders.orderRef,
      orderMode: marketplaceOrders.mode,
    })
    .from(paystackPayments)
    .innerJoin(
      marketplaceOrders,
      eq(paystackPayments.orderId, marketplaceOrders.id),
    )
    .where(where)
    .orderBy(desc(paystackPayments.createdAt), desc(paystackPayments.id))
    .limit(input.pageSize)
    .offset(adminListOffset(input.page, input.pageSize));
  return {
    rows,
    total: Number(totalRow?.total ?? 0),
    page: input.page,
    pageSize: input.pageSize,
  };
}

export async function adminListingInventory(input: {
  page: number;
  pageSize: number;
  search?: string;
  status?: "published" | "archived";
}) {
  const db = await dbOrThrow();
  const pattern = input.search?.trim()
    ? `%${input.search.trim()}%`
    : undefined;
  const where = and(
    isNull(marketplaceListings.deletedAt),
    input.status ? eq(marketplaceListings.status, input.status) : undefined,
    pattern
      ? or(
          like(marketplaceListings.title, pattern),
          like(marketplaceListings.category, pattern),
          like(portalAccounts.businessName, pattern),
        )
      : undefined,
  );
  const [totalRow] = await db
    .select({ total: sql<number>`count(*)` })
    .from(marketplaceListings)
    .innerJoin(
      portalAccounts,
      eq(portalAccounts.id, marketplaceListings.supplierId),
    )
    .where(where);
  const rows = await db
    .select({
      id: marketplaceListings.id,
      title: marketplaceListings.title,
      category: marketplaceListings.category,
      quantityAvailable: marketplaceListings.quantityAvailable,
      price: marketplaceListings.price,
      currency: marketplaceListings.currency,
      status: marketplaceListings.status,
      supplierName: portalAccounts.businessName,
      createdAt: marketplaceListings.createdAt,
    })
    .from(marketplaceListings)
    .innerJoin(
      portalAccounts,
      eq(portalAccounts.id, marketplaceListings.supplierId),
    )
    .where(where)
    .orderBy(desc(marketplaceListings.createdAt), desc(marketplaceListings.id))
    .limit(input.pageSize)
    .offset(adminListOffset(input.page, input.pageSize));
  return {
    rows,
    total: Number(totalRow?.total ?? 0),
    page: input.page,
    pageSize: input.pageSize,
  };
}

export async function searchAdminMarketplaceListings(search?: string) {
  const db = await dbOrThrow();
  const normalizedSearch = search?.trim();
  const pattern = normalizedSearch ? `%${normalizedSearch}%` : undefined;
  const where = and(
    isNull(marketplaceListings.deletedAt),
    pattern
      ? or(
          like(marketplaceListings.title, pattern),
          like(marketplaceListings.category, pattern),
          like(marketplaceListings.grade, pattern),
          like(marketplaceListings.description, pattern),
          like(marketplaceListings.location, pattern),
          like(portalAccounts.businessName, pattern),
          like(portalAccounts.fullName, pattern),
          like(portalAccounts.email, pattern),
        )
      : undefined,
  );
  const rows = await db
    .select({
      id: marketplaceListings.id,
      title: marketplaceListings.title,
      category: marketplaceListings.category,
      grade: marketplaceListings.grade,
      description: marketplaceListings.description,
      imageUrl: marketplaceListings.imageUrl,
      price: marketplaceListings.price,
      currency: marketplaceListings.currency,
      quantityAvailable: marketplaceListings.quantityAvailable,
      location: marketplaceListings.location,
      status: marketplaceListings.status,
      supplierName: portalAccounts.businessName,
      supplierFullName: portalAccounts.fullName,
      createdAt: marketplaceListings.createdAt,
    })
    .from(marketplaceListings)
    .innerJoin(
      portalAccounts,
      eq(portalAccounts.id, marketplaceListings.supplierId),
    )
    .where(where)
    .orderBy(desc(marketplaceListings.createdAt), desc(marketplaceListings.id))
    .limit(100);
  const imagesByListingId = await getListingImageUrls(
    db,
    rows.map(row => row.id),
  );
  return rows.map(row => {
    const images = withLegacyListingCover(
      row.imageUrl,
      imagesByListingId.get(row.id) ?? [],
    );
    return { ...row, images, imageUrl: images[0] ?? null };
  });
}

export async function softDeleteMarketplaceListing(listingId: number) {
  const db = await dbOrThrow();
  return db.transaction(async tx => {
    const listing = (
      await tx
        .select({
          id: marketplaceListings.id,
          deletedAt: marketplaceListings.deletedAt,
        })
        .from(marketplaceListings)
        .where(eq(marketplaceListings.id, listingId))
        .limit(1)
        .for("update")
    )[0];
    if (!listing || listing.deletedAt) {
      throw new Error("Marketplace listing not found or already deleted.");
    }

    await tx
      .update(marketplaceListings)
      .set({ status: "archived", deletedAt: new Date() })
      .where(
        and(
          eq(marketplaceListings.id, listingId),
          isNull(marketplaceListings.deletedAt),
        ),
      );
    return { success: true as const };
  });
}

export async function adminCustomers(input: {
  page: number;
  pageSize: number;
  search?: string;
}) {
  const db = await dbOrThrow();
  const pattern = input.search?.trim()
    ? `%${input.search.trim()}%`
    : undefined;
  const where = pattern
    ? or(
        like(marketplaceOrders.buyerName, pattern),
        like(marketplaceOrders.buyerEmail, pattern),
      )
    : undefined;
  const [totalRow] = await db
    .select({
      total: sql<number>`count(distinct ${marketplaceOrders.buyerEmail})`,
    })
    .from(marketplaceOrders)
    .where(where);
  const rows = await db
    .select({
      email: marketplaceOrders.buyerEmail,
      name: sql<string>`max(${marketplaceOrders.buyerName})`,
      orderCount: sql<number>`count(*)`,
      lastOrderAt: sql<Date>`max(${marketplaceOrders.createdAt})`,
    })
    .from(marketplaceOrders)
    .where(where)
    .groupBy(marketplaceOrders.buyerEmail)
    .orderBy(desc(sql`max(${marketplaceOrders.createdAt})`))
    .limit(input.pageSize)
    .offset(adminListOffset(input.page, input.pageSize));
  return {
    rows,
    total: Number(totalRow?.total ?? 0),
    page: input.page,
    pageSize: input.pageSize,
  };
}

export async function adminRetailers(input: {
  page: number;
  pageSize: number;
  search?: string;
  approvalStatus?: "pending" | "approved" | "rejected";
}) {
  const db = await dbOrThrow();
  const pattern = input.search?.trim()
    ? `%${input.search.trim()}%`
    : undefined;
  const where = and(
    eq(portalAccounts.role, "retailer"),
    input.approvalStatus
      ? eq(portalAccounts.approvalStatus, input.approvalStatus)
      : undefined,
    pattern
      ? or(
          like(portalAccounts.businessName, pattern),
          like(portalAccounts.fullName, pattern),
          like(portalAccounts.email, pattern),
        )
      : undefined,
  );
  const [totalRow] = await db
    .select({ total: sql<number>`count(*)` })
    .from(portalAccounts)
    .where(where);
  const rows = await db
    .select({
      id: portalAccounts.id,
      fullName: portalAccounts.fullName,
      businessName: portalAccounts.businessName,
      email: portalAccounts.email,
      location: portalAccounts.location,
      approvalStatus: portalAccounts.approvalStatus,
      createdAt: portalAccounts.createdAt,
    })
    .from(portalAccounts)
    .where(where)
    .orderBy(desc(portalAccounts.createdAt), desc(portalAccounts.id))
    .limit(input.pageSize)
    .offset(adminListOffset(input.page, input.pageSize));
  return {
    rows,
    total: Number(totalRow?.total ?? 0),
    page: input.page,
    pageSize: input.pageSize,
  };
}

export async function adminSuppliers(input: {
  page: number;
  pageSize: number;
  search?: string;
}) {
  const db = await dbOrThrow();
  const pattern = input.search?.trim()
    ? `%${input.search.trim()}%`
    : undefined;
  const where = and(
    eq(portalAccounts.role, "supplier"),
    pattern
      ? or(
          like(portalAccounts.businessName, pattern),
          like(portalAccounts.fullName, pattern),
          like(portalAccounts.email, pattern),
        )
      : undefined,
  );
  const [totalRow] = await db
    .select({ total: sql<number>`count(*)` })
    .from(portalAccounts)
    .where(where);
  const accounts = await db
    .select({
      id: portalAccounts.id,
      fullName: portalAccounts.fullName,
      businessName: portalAccounts.businessName,
      email: portalAccounts.email,
      location: portalAccounts.location,
      createdAt: portalAccounts.createdAt,
    })
    .from(portalAccounts)
    .where(where)
    .orderBy(desc(portalAccounts.createdAt), desc(portalAccounts.id))
    .limit(input.pageSize)
    .offset(adminListOffset(input.page, input.pageSize));
  const supplierIds = accounts.map(account => account.id);
  const counts = supplierIds.length
    ? await db
        .select({
          supplierId: marketplaceListings.supplierId,
          listingCount: sql<number>`count(*)`,
        })
        .from(marketplaceListings)
        .where(inArray(marketplaceListings.supplierId, supplierIds))
        .groupBy(marketplaceListings.supplierId)
    : [];
  const countBySupplier = new Map(
    counts.map(row => [row.supplierId, Number(row.listingCount)]),
  );
  return {
    rows: accounts.map(account => ({
      ...account,
      listingCount: countBySupplier.get(account.id) ?? 0,
    })),
    total: Number(totalRow?.total ?? 0),
    page: input.page,
    pageSize: input.pageSize,
  };
}

export async function pendingCustomerRetailerRepayments() {
  const db = await dbOrThrow();

  return db
    .select({
      id: customerRetailerRepayments.id,
      partnershipId: customerRetailerRepayments.partnershipId,
      amount: customerRetailerRepayments.amount,
      paymentReference: customerRetailerRepayments.paymentReference,
      evidenceUrl: customerRetailerRepayments.evidenceUrl,
      submittedAt: customerRetailerRepayments.createdAt,
      customerName: customerRetailerPartnerships.customerName,
      customerEmail: customerRetailerPartnerships.customerEmail,
      retailerId: portalAccounts.id,
      retailerName: portalAccounts.fullName,
      retailerBusinessName: portalAccounts.businessName,
      orderRef: marketplaceOrders.orderRef,
      principalAmount: customerRetailerPartnerships.principalAmount,
      totalPayoutAmount: customerRetailerPartnerships.totalPayoutAmount,
      amountRepaid: customerRetailerPartnerships.amountRepaid,
      dueAt: customerRetailerPartnerships.dueAt,
    })
    .from(customerRetailerRepayments)
    .innerJoin(
      customerRetailerPartnerships,
      eq(customerRetailerRepayments.partnershipId, customerRetailerPartnerships.id),
    )
    .innerJoin(
      portalAccounts,
      eq(customerRetailerPartnerships.retailerId, portalAccounts.id),
    )
    .innerJoin(
      retailerOrderAllocations,
      eq(customerRetailerPartnerships.allocationId, retailerOrderAllocations.id),
    )
    .innerJoin(
      marketplaceOrders,
      eq(retailerOrderAllocations.orderId, marketplaceOrders.id),
    )
    .where(eq(customerRetailerRepayments.status, "pending"))
    .orderBy(desc(customerRetailerRepayments.createdAt))
    .limit(500);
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

  const legacyOrders = await Promise.all(
    orders.map(async o => ({
      allocationType: "legacy" as const,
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
        .where(
          and(
            eq(retailerOrderProgress.orderId, o.id),
            eq(retailerOrderProgress.retailerId, id)
          )
        ),
      remittances: await db
        .select()
        .from(buyerRemittances)
        .where(eq(buyerRemittances.orderId, o.id)),
    }))
  );

  const allocations = await db
    .select()
    .from(retailerOrderAllocations)
    .where(eq(retailerOrderAllocations.retailerId, id))
    .limit(500);

  const customerFundedOrders = await Promise.all(
    allocations.map(async allocation => {
      const order = (
        await db
          .select()
          .from(marketplaceOrders)
          .where(
            and(
              eq(marketplaceOrders.id, allocation.orderId),
              eq(marketplaceOrders.status, "funded"),
              eq(marketplaceOrders.mode, "customer_funded")
            )
          )
          .limit(1)
      )[0];

      if (!order) return null;

      const partnership = (
        await db
          .select()
          .from(customerRetailerPartnerships)
          .where(
            eq(customerRetailerPartnerships.allocationId, allocation.id)
          )
          .limit(1)
      )[0] ?? null;

      const repayments = partnership
        ? await db
            .select()
            .from(customerRetailerRepayments)
            .where(
              eq(customerRetailerRepayments.partnershipId, partnership.id)
            )
        : [];

      return {
        allocationType: "customer_funded" as const,
        id: order.id,
        allocationId: allocation.id,
        allocationStatus: allocation.status,
        orderRef: order.orderRef,
        status: order.status,
        createdAt: order.createdAt,
        investmentAmount: partnership?.principalAmount ?? allocation.principalAmount,
        profitAmount: partnership?.profitAmount ?? "0.00",
        totalPayoutAmount: partnership?.totalPayoutAmount ?? "0.00",
        partnership,
        repayments,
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
          .where(
            and(
              eq(marketplaceOrderLines.orderId, order.id),
              eq(marketplaceOrderLines.retailerId, id)
            )
          ),
        progress: await db
          .select()
          .from(retailerOrderProgress)
          .where(
            and(
              eq(retailerOrderProgress.orderId, order.id),
              eq(retailerOrderProgress.retailerId, id)
            )
          ),
        remittances: [],
      };
    })
  );

  return [
    ...legacyOrders,
    ...customerFundedOrders.filter(
      (order): order is NonNullable<typeof order> => order !== null
    ),
  ];
}export async function ownsFundedOrder(id: number, retailerId: number) {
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

export async function recordCustomerFundedOrderProgress(v: {
  orderId: number;
  retailerId: number;
  itemsSold: number;
  revenue: string;
  expenses: string;
  note: string | null;
}) {
  const db = await dbOrThrow();

  await db.transaction(async tx => {
    const allocation = (
      await tx
        .select({
          id: retailerOrderAllocations.id,
          orderId: retailerOrderAllocations.orderId,
          status: retailerOrderAllocations.status,
        })
        .from(retailerOrderAllocations)
        .where(
          and(
            eq(retailerOrderAllocations.orderId, v.orderId),
            eq(retailerOrderAllocations.retailerId, v.retailerId),
          ),
        )
        .limit(1)
        .for("update")
    )[0];

    if (!allocation || allocation.status !== "accepted") {
      throw new Error("Only an accepted customer-funded allocation can receive progress updates.");
    }

    const order = (
      await tx
        .select({
          status: marketplaceOrders.status,
          mode: marketplaceOrders.mode,
        })
        .from(marketplaceOrders)
        .where(eq(marketplaceOrders.id, v.orderId))
        .limit(1)
        .for("update")
    )[0];

    if (!order || order.status !== "funded" || order.mode !== "customer_funded") {
      throw new Error("Funded customer-funded order not found.");
    }

    await tx.insert(retailerOrderProgress).values(v);
  });
}

export async function acceptCustomerFundedAllocation(
  allocationId: number,
  retailerId: number,
) {
  const db = await dbOrThrow();

  await db.transaction(async tx => {
    const retailer = (
      await tx
        .select({
          id: portalAccounts.id,
          role: portalAccounts.role,
          approvalStatus: portalAccounts.approvalStatus,
        })
        .from(portalAccounts)
        .where(eq(portalAccounts.id, retailerId))
        .limit(1)
        .for("update")
    )[0];

    if (
      !retailer ||
      retailer.role !== "retailer" ||
      retailer.approvalStatus !== "approved"
    ) {
      throw new Error("Only approved retailers can accept customer-funded orders.");
    }

    const allocation = (
      await tx
        .select()
        .from(retailerOrderAllocations)
        .where(
          and(
            eq(retailerOrderAllocations.id, allocationId),
            eq(retailerOrderAllocations.retailerId, retailerId),
          ),
        )
        .limit(1)
        .for("update")
    )[0];

    if (!allocation) {
      throw new Error("Customer-funded allocation not found.");
    }

    const order = (
      await tx
        .select({
          status: marketplaceOrders.status,
          mode: marketplaceOrders.mode,
        })
        .from(marketplaceOrders)
        .where(eq(marketplaceOrders.id, allocation.orderId))
        .limit(1)
        .for("update")
    )[0];

    if (!order || order.status !== "funded" || order.mode !== "customer_funded") {
      throw new Error("Only funded customer-funded allocations can be accepted.");
    }

    if (allocation.status !== "pending") {
      throw new Error("This allocation is no longer available to accept.");
    }

    const partnership = (
      await tx
        .select({ id: customerRetailerPartnerships.id })
        .from(customerRetailerPartnerships)
        .where(eq(customerRetailerPartnerships.allocationId, allocationId))
        .limit(1)
    )[0];

    if (!partnership) {
      throw new Error("The customer repayment record for this allocation is missing.");
    }

    const activeAllocations = await tx
      .select({ id: retailerOrderAllocations.id })
      .from(retailerOrderAllocations)
      .where(
        and(
          eq(retailerOrderAllocations.retailerId, retailerId),
          eq(retailerOrderAllocations.status, "accepted"),
        ),
      )
      .for("update");

    if (activeAllocations.some(row => row.id !== allocationId)) {
      throw new Error(
        "Complete your current customer-funded order before accepting another.",
      );
    }

    await tx
      .update(retailerOrderAllocations)
      .set({ status: "accepted", acceptedAt: new Date() })
      .where(eq(retailerOrderAllocations.id, allocationId));
  });
}

export async function completeCustomerFundedAllocation(
  allocationId: number,
  retailerId: number,
) {
  const db = await dbOrThrow();

  await db.transaction(async tx => {
    const retailer = (
      await tx
        .select({ id: portalAccounts.id })
        .from(portalAccounts)
        .where(eq(portalAccounts.id, retailerId))
        .limit(1)
        .for("update")
    )[0];

    if (!retailer) {
      throw new Error("Retailer account not found.");
    }

    const allocation = (
      await tx
        .select()
        .from(retailerOrderAllocations)
        .where(
          and(
            eq(retailerOrderAllocations.id, allocationId),
            eq(retailerOrderAllocations.retailerId, retailerId),
          ),
        )
        .limit(1)
        .for("update")
    )[0];

    if (!allocation) {
      throw new Error("Customer-funded allocation not found.");
    }

    const order = (
      await tx
        .select({
          status: marketplaceOrders.status,
          mode: marketplaceOrders.mode,
        })
        .from(marketplaceOrders)
        .where(eq(marketplaceOrders.id, allocation.orderId))
        .limit(1)
        .for("update")
    )[0];

    if (!order || order.status !== "funded" || order.mode !== "customer_funded") {
      throw new Error("Only funded customer-funded allocations can be completed.");
    }

    if (allocation.status !== "accepted") {
      throw new Error("Only an accepted allocation can be completed.");
    }

    await tx
      .update(retailerOrderAllocations)
      .set({ status: "completed", completedAt: new Date() })
      .where(eq(retailerOrderAllocations.id, allocationId));
  });
}
function amountToMinorUnits(amount: string) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(amount);
  if (!match)
    throw new Error("A remittance amount has an invalid monetary value.");
  const minorUnits =
    Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(minorUnits))
    throw new Error("A remittance amount exceeds the supported monetary range.");
  return minorUnits;
}
export async function submitCustomerRetailerRepayment(v: {
  partnershipId: number;
  retailerId: number;
  amount: string;
  paymentReference: string | null;
  evidenceUrl: string | null;
}) {
  const db = await dbOrThrow();

  await db.transaction(async tx => {
    const partnership = (
      await tx
        .select()
        .from(customerRetailerPartnerships)
        .where(
          and(
            eq(customerRetailerPartnerships.id, v.partnershipId),
            eq(customerRetailerPartnerships.retailerId, v.retailerId),
          ),
        )
        .limit(1)
        .for("update")
    )[0];

    if (!partnership) {
      throw new Error("Customer repayment record not found.");
    }

    if (partnership.status === "repaid") {
      throw new Error("This customer repayment has already been completed.");
    }

    const pendingRepayments = await tx
      .select({ amount: customerRetailerRepayments.amount })
      .from(customerRetailerRepayments)
      .where(
        and(
          eq(customerRetailerRepayments.partnershipId, v.partnershipId),
          eq(customerRetailerRepayments.status, "pending"),
        ),
      )
      .for("update");

    const alreadyRepaidMinor = amountToMinorUnits(partnership.amountRepaid);
    const pendingMinor = pendingRepayments.reduce(
      (total, repayment) => total + amountToMinorUnits(repayment.amount),
      0,
    );
    const submittedMinor = amountToMinorUnits(v.amount);
    const totalPayoutMinor = amountToMinorUnits(partnership.totalPayoutAmount);

    if (
      submittedMinor <= 0 ||
      alreadyRepaidMinor + pendingMinor + submittedMinor > totalPayoutMinor
    ) {
      throw new Error(
        "This repayment exceeds the available outstanding balance.",
      );
    }

    if (!v.paymentReference && !v.evidenceUrl) {
      throw new Error(
        "Provide a payment reference or payment evidence before submitting.",
      );
    }

    await tx.insert(customerRetailerRepayments).values({
      partnershipId: v.partnershipId,
      amount: v.amount,
      paymentReference: v.paymentReference,
      evidenceUrl: v.evidenceUrl,
      status: "pending",
    });
  });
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

export async function reviewCustomerRetailerRepayment(
  repaymentId: number,
  status: "verified" | "rejected",
  adminId: number,
  rejectionReason: string | null = null,
) {
  const db = await dbOrThrow();

  await db.transaction(async tx => {
    const initial = (
      await tx
        .select({ partnershipId: customerRetailerRepayments.partnershipId })
        .from(customerRetailerRepayments)
        .where(eq(customerRetailerRepayments.id, repaymentId))
        .limit(1)
    )[0];

    if (!initial) {
      throw new Error("Customer repayment submission not found.");
    }

    const partnership = (
      await tx
        .select()
        .from(customerRetailerPartnerships)
        .where(eq(customerRetailerPartnerships.id, initial.partnershipId))
        .limit(1)
        .for("update")
    )[0];

    if (!partnership) {
      throw new Error("Customer repayment record not found.");
    }

    const repayment = (
      await tx
        .select()
        .from(customerRetailerRepayments)
        .where(eq(customerRetailerRepayments.id, repaymentId))
        .limit(1)
        .for("update")
    )[0];

    if (!repayment || repayment.partnershipId !== partnership.id) {
      throw new Error("Customer repayment submission not found.");
    }

    if (repayment.status !== "pending") {
      throw new Error("This repayment submission has already been reviewed.");
    }

    const reviewedAt = new Date();

    if (status === "verified") {
      const updatedRepaidMinor =
        amountToMinorUnits(partnership.amountRepaid) +
        amountToMinorUnits(repayment.amount);
      const totalPayoutMinor =
        amountToMinorUnits(partnership.totalPayoutAmount);

      if (updatedRepaidMinor > totalPayoutMinor) {
        throw new Error("This verification would exceed the outstanding balance.");
      }

      await tx
        .update(customerRetailerPartnerships)
        .set({
          amountRepaid: fromMinorUnits(BigInt(updatedRepaidMinor), "NGN"),
          status:
            updatedRepaidMinor === totalPayoutMinor
              ? "repaid"
              : "partially_repaid",
        })
        .where(eq(customerRetailerPartnerships.id, partnership.id));
    }

    await tx
      .update(customerRetailerRepayments)
      .set({
        status,
        reviewedByAdminId: adminId,
        reviewedAt,
        rejectionReason: status === "rejected" ? rejectionReason : null,
      })
      .where(
        and(
          eq(customerRetailerRepayments.id, repaymentId),
          eq(customerRetailerRepayments.status, "pending"),
        ),
      );
  });
}
export async function createPortalPasswordReset(
  accountId: number,
  token: string,
  expiresAt: Date,
) {
  const db = await dbOrThrow();

  return db.transaction(async tx => {
    const account = (
      await tx
        .select({
          id: portalAccounts.id,
          role: portalAccounts.role,
        })
        .from(portalAccounts)
        .where(eq(portalAccounts.id, accountId))
        .limit(1)
        .for("update")
    )[0];

    if (
      !account ||
      (account.role !== "retailer" && account.role !== "supplier")
    ) {
      return false;
    }

    const now = new Date();

    const recentReset = (
      await tx
        .select({ createdAt: portalPasswordResets.createdAt })
        .from(portalPasswordResets)
        .where(eq(portalPasswordResets.accountId, accountId))
        .orderBy(desc(portalPasswordResets.createdAt))
        .limit(1)
    )[0];

    if (
      recentReset &&
      now.getTime() - recentReset.createdAt.getTime() < 60_000
    ) {
      return false;
    }

    await tx
      .update(portalPasswordResets)
      .set({ usedAt: now })
      .where(
        and(
          eq(portalPasswordResets.accountId, accountId),
          sql`${portalPasswordResets.usedAt} IS NULL`,
        ),
      );

    await tx.insert(portalPasswordResets).values({
      accountId,
      tokenHash: hashSessionToken(token),
      expiresAt,
    });

    return true;
  });
}

export async function consumePortalPasswordReset(
  token: string,
  newPasswordHash: string,
) {
  const db = await dbOrThrow();
  const tokenHash = hashSessionToken(token);

  return db.transaction(async tx => {
    const reset = (
      await tx
        .select()
        .from(portalPasswordResets)
        .where(eq(portalPasswordResets.tokenHash, tokenHash))
        .limit(1)
        .for("update")
    )[0];

    const now = new Date();

    if (
      !reset ||
      reset.usedAt !== null ||
      reset.expiresAt.getTime() <= now.getTime()
    ) {
      return false;
    }

    const account = (
      await tx
        .select()
        .from(portalAccounts)
        .where(eq(portalAccounts.id, reset.accountId))
        .limit(1)
        .for("update")
    )[0];

    if (
      !account ||
      (account.role !== "retailer" && account.role !== "supplier")
    ) {
      return false;
    }

    await tx
      .update(portalAccounts)
      .set({ passwordHash: newPasswordHash })
      .where(eq(portalAccounts.id, account.id));

    await tx
      .update(portalPasswordResets)
      .set({ usedAt: now })
      .where(
        and(
          eq(portalPasswordResets.accountId, account.id),
          sql`${portalPasswordResets.usedAt} IS NULL`,
        ),
      );

    await tx
      .delete(portalSessions)
      .where(eq(portalSessions.accountId, account.id));

    return true;
  });
}

export async function invalidatePortalPasswordReset(token: string) {
  const db = await dbOrThrow();
  const tokenHash = hashSessionToken(token);

  await db
    .update(portalPasswordResets)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(portalPasswordResets.tokenHash, tokenHash),
        sql`${portalPasswordResets.usedAt} IS NULL`,
      ),
    );
}
