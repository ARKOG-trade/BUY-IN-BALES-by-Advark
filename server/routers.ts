import { randomBytes } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { sendPortalPasswordResetEmail } from "./email";
import {
  portalMemberProcedure,
  retailerProcedure,
  supplierProcedure,
  wholesalerProcedure,
} from "./_core/portalProcedures";
import { systemRouter } from "./_core/systemRouter";
import {
  adminPasswordChangeProcedure,
  adminProcedure,
  publicProcedure,
  router,
  superAdminProcedure,
} from "./_core/trpc";
import { marketplaceListings } from "../drizzle/schema";
import { NIGERIAN_STATES } from "../shared/nigerianStates";
import { getDb } from "./db";
import { aggregateReservePositions } from "./finance/reserve";
import { calculateLogisticsFee } from "./marketplaceLogistics";
import {
  deleteMarketplaceImage,
  uploadMarketplaceImage,
} from "./r2Storage";
import { endAdminSession, startAdminSession } from "./adminAuth";
import {
  createAdminAccount,
  getAdminAccountByEmail,
  getAdminAccountById,
  listAdminAccounts,
  setAdminAccountActive,
  toPublicAdminAccount,
  updateAdminPassword,
  updateAdminRole,
} from "./adminDb";
import {
  BuyerRefundError,
  getReserveBalances,
  listBuyerRefunds,
  listReserveDeposits,
  listReserveTransactions,
  recordBuyerRefund,
  recordReserveDeposit,
  ReserveDepositError,
  reviewReserveDeposit,
  verifyBuyerRefund,
} from "./reserveDb";
import {
    addBaleDeal,
  addProgressReport,
  associateListingImage,
  adminDashboard,
  adminCustomers,
  adminListingInventory,
  adminMarketplaceOrderDetails,
  searchAdminMarketplaceListings,
  softDeleteMarketplaceListing,
  adminMarketplaceOrders,
  adminPaystackTransactions,
  adminRetailers,
  adminSuppliers,
  adminWorkspaceOverview,
  pendingCustomerRetailerRepayments,
  reviewCustomerRetailerRepayment,
  approveRetailer,
  approveSupplier,
  confirmOrderPayment,
  consumePortalPasswordReset,
  createListing,
  createPartnerInquiry,
  createPortalAccount,
  createPortalPasswordReset,
  eligibleRetailers,
  fundedRetailerOrders,
  acceptCustomerFundedAllocation,
  completeCustomerFundedAllocation,
  getPartnerDirectory,
  getPortalAccountByEmail,
  getRetailerSnapshot,
  invalidatePortalPasswordReset,
  getWholesalerSnapshot,
  mySupplierOrders,
  ownsFundedOrder,
  placeMarketOrder,
  publicListings,
  recordOrderProgress,
  recordCustomerFundedOrderProgress,
  recordRemittance,  submitCustomerRetailerRepayment,
  RemittanceReviewError,
  UnresolvedPaystackAttemptError,
  reviewRemittance,
  reviewRetailerListingOffer,
  retailerOwnsDeal,
  setRetailerPerformanceSharing,
  supplierListings,
  toPublicPortalAccount,
  updateListing,
} from "./portalDb";
import {
  getPaystackPaymentStatus,
  getPaystackCallbackUrl,
  initializePaystackPayment,
  verifyPaystackPayment,
} from "./paystack";
import {
  adminBankTransferPayments,
  getBankTransferReceiptDownload,
  getBankTransferStatus,
  notifyBankTransfer,
  rejectBankTransferPayment,
  verifyBankTransferPayment,
} from "./bankTransfer";
import { getBankTransferDetails } from "./bankTransferConfig";
import {
  endPortalSession,
  hashPassword,
  startPortalSession,
  verifyPassword,
} from "./portalAuth";
const emailSchema = z
  .string()
  .trim()
  .email()
  .max(320)
  .transform(x => x.toLowerCase());
const passwordSchema = z.string().min(10).max(128);
const nonNegativeAmount = z.number().int().min(0).max(2_000_000_000);
const positiveInt = z.number().int().positive().max(1_000_000);
function getPortalPasswordResetUrl(token: string) {
  const configuredOrigin = process.env.APP_URL;

  if (!configuredOrigin) {
    throw new Error("APP_URL must be configured for password recovery.");
  }

  let baseUrl: URL;

  try {
    baseUrl = new URL(configuredOrigin);
  } catch {
    throw new Error("Password recovery URL is not configured correctly.");
  }

  const isProduction = process.env.NODE_ENV === "production";

  if (
    !["https:", "http:"].includes(baseUrl.protocol) ||
    !baseUrl.hostname ||
    baseUrl.username ||
    baseUrl.password ||
    (isProduction && baseUrl.protocol !== "https:")
  ) {
    throw new Error("Password recovery URL is not configured correctly.");
  }

  const resetUrl = new URL("/reset-password", baseUrl);
  resetUrl.searchParams.set("token", token);

  return resetUrl.toString();
}
function paystackProcedureError(error: unknown, operation: string) {
  const message = error instanceof Error ? error.message : "";
  const safeMessages = [
    "Order not found.",
    "Payment reference not found.",
    "Payment reference is invalid.",
    "This order is no longer awaiting payment.",
    "This order belongs to a different payment provider.",
    "A payment attempt is already active for this order.",
    "The retailer-partner reserve hold is unavailable.",
    "The checkout stock hold has expired.",
    "A prior payment requires review before retrying checkout.",
  ];
  if (
    safeMessages.includes(message) ||
    message.startsWith("Insufficient available") ||
    message.startsWith("Retailer-partner orders require")
  ) {
    return new TRPCError({ code: "BAD_REQUEST", message });
  }
  return new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: `Unable to ${operation} right now.`,
  });
}

function bankTransferProcedureError(error: unknown, operation: string) {
  const message = error instanceof Error ? error.message : "";
  if (message === "Bank transfer access details are invalid.") {
    return new TRPCError({ code: "UNAUTHORIZED", message });
  }
  const safeMessages = [
    "Bank transfer payment details are not configured.",
    "This order belongs to a different payment provider.",
    "This order is not assigned to bank transfer.",
    "This bank transfer cannot be rejected.",
    "This bank transfer is not eligible for verification.",
    "The expected bank transfer amount does not match the order.",
    "This order cannot be verified as a bank transfer.",
    "Receipt must be no larger than 4 MiB.",
    "Receipt content does not match its file type.",
    "Unsupported bank transfer receipt file type.",
    "No receipt was provided for this transfer.",
  ];
  if (safeMessages.includes(message)) {
    return new TRPCError({ code: "BAD_REQUEST", message });
  }
  if (
    message === "Bank transfer payment not found." ||
    message === "Order not found."
  ) {
    return new TRPCError({ code: "NOT_FOUND", message });
  }
  if (
    message === "The checkout stock hold has expired." ||
    message === "The bank transfer reservation has expired."
  ) {
    return new TRPCError({ code: "CONFLICT", message });
  }
  console.error(`Bank transfer ${operation} failed:`, error);
  return new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: `Unable to ${operation} right now.`,
  });
}

function decodeBankTransferReceipt(input: {
  base64: string;
  contentType: "image/jpeg" | "image/png" | "image/webp" | "application/pdf";
  fileName: string;
}) {
  if (
    input.base64.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      input.base64,
    )
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Receipt data must use valid base64 encoding.",
    });
  }
  const bytes = Buffer.from(input.base64, "base64");
  if (
    bytes.length === 0 ||
    bytes.length > 4 * 1024 * 1024 ||
    bytes.toString("base64") !== input.base64
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Receipt must be valid and no larger than 4 MiB.",
    });
  }
  return { ...input, bytes };
}
export const listingFields = z.object({
  title: z.string().trim().min(2).max(180),
  category: z.string().trim().min(1).max(100),
  grade: z.string().trim().min(1).max(100),
  description: z.string().trim().min(1).max(1000),
  imageUrl: z.string().trim().max(500).nullable().optional(),
  baleOrigin: z.string().trim().min(1).max(120),
  weightKg: z
    .string()
    .trim()
    .regex(/^\d+(?:\.\d{1,2})?$/, "Weight must be a valid number.")
    .refine(value => Number(value) > 0, "Weight must be greater than zero.")
    .refine(
      value => Number(value) <= 5_000,
      "Weight must not exceed 5,000 kilograms."
    ),
  quantityAvailable: z.number().int().min(0).max(1_000_000),
  price: z
    .string()
    .trim()
    .regex(/^\d+(?:\.\d{1,2})?$/)
    .max(13)
    .refine(v => Number(v) > 0, "Price must be greater than zero."),
  location: z.string().trim().min(2).max(160),
});

function decodeListingImage(imageDataUrl: string) {
  const match = imageDataUrl.match(
    /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/
  );
  if (!match) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Upload a JPEG, PNG, or WebP image.",
    });
  }
  const [, contentType, encoded] = match;
  if (encoded.length % 4 !== 0) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Image data must use valid base64 encoding.",
    });
  }
  const bytes = Buffer.from(encoded, "base64");
  if (
    !bytes.length ||
    bytes.length > 4 * 1024 * 1024 ||
    bytes.toString("base64") !== encoded
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Image must be valid and no larger than 4 MiB.",
    });
  }

  const hasMatchingMagicBytes =
    (contentType === "image/jpeg" &&
      bytes.length >= 3 &&
      bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes[2] === 0xff) ||
    (contentType === "image/png" &&
      bytes.length >= 8 &&
      bytes.subarray(0, 8).equals(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      )) ||
    (contentType === "image/webp" &&
      bytes.length >= 12 &&
      bytes.toString("ascii", 0, 4) === "RIFF" &&
      bytes.toString("ascii", 8, 12) === "WEBP");
  if (!hasMatchingMagicBytes) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Image content does not match its declared format.",
    });
  }
  return { bytes, contentType };
}

const money = z.number().finite().min(0).max(2_000_000_000);
export const appRouter = router({
  system: systemRouter,
  account: router({
    me: publicProcedure.query(({ ctx }) => ctx.portalAccount),
    register: publicProcedure
      .input(
        z
          .object({
            email: emailSchema,
            password: passwordSchema,
            fullName: z.string().trim().min(2).max(120),
            businessName: z.string().trim().min(2).max(160),
            phone: z.string().trim().min(7).max(48).optional(),
            location: z.string().trim().min(2).max(160),
            role: z.enum(["retailer", "supplier"]),
            performanceSharing: z.boolean().default(false),
          })
          .superRefine((v, c) => {
            if (v.role === "supplier" && !v.phone)
              c.addIssue({
                code: "custom",
                path: ["phone"],
                message: "Phone is required for suppliers.",
              });
          })
      )
      .mutation(async ({ ctx, input }) => {
        if (await getPortalAccountByEmail(input.email))
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "An account with this email already exists. Sign in instead.",
          });
        let account;
        try {
          account = await createPortalAccount({
            email: input.email,
            passwordHash: await hashPassword(input.password),
            fullName: input.fullName,
            businessName: input.businessName,
            phone: input.role === "retailer" ? null : (input.phone ?? null),
            location: input.location,
            role: input.role,
            performanceSharing:
              input.role === "retailer" && input.performanceSharing
                ? "shared"
                : "private",
            approvalStatus: "pending",
          });
        } catch (e) {
          if (/duplicate|unique/i.test(e instanceof Error ? e.message : ""))
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "An account with this email already exists. Sign in instead.",
            });
          throw e;
        }
        await startPortalSession(ctx.req, ctx.res, account.id);
        return toPublicPortalAccount(account);
      }),
    login: publicProcedure
      .input(
        z.object({ email: emailSchema, password: z.string().min(1).max(128) })
      )
      .mutation(async ({ ctx, input }) => {
        const a = await getPortalAccountByEmail(input.email);
        if (!a || !(await verifyPassword(input.password, a.passwordHash)))
          throw new TRPCError({
            code: "UNAUTHORIZED",
            message: "Email or password is incorrect.",
          });
        await startPortalSession(ctx.req, ctx.res, a.id);
        return toPublicPortalAccount(a);
      }),
      requestPasswordReset: publicProcedure
  .input(z.object({ email: emailSchema }))
  .mutation(async ({ ctx, input }) => {
    const genericResponse = {
      success: true as const,
      message:
        "If an eligible account exists, password recovery instructions will be sent to its registered email address.",
    };

    const account = await getPortalAccountByEmail(input.email);

    if (
      !account ||
      (account.role !== "retailer" && account.role !== "supplier")
    ) {
      return genericResponse;
    }

    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

    const created = await createPortalPasswordReset(
      account.id,
      token,
      expiresAt,
    );

    if (!created) {
      return genericResponse;
    }
try {
  const resetUrl = getPortalPasswordResetUrl(token);
  await sendPortalPasswordResetEmail(account.email, resetUrl);
} catch (error) {
      try {
        await invalidatePortalPasswordReset(token);
      } catch (invalidationError) {
        console.error(
          "Failed to invalidate password reset token after email failure:",
          invalidationError,
        );
      }

      console.error("Portal password recovery email failed:", error);
    }

    return genericResponse;
  }),

resetPassword: publicProcedure
  .input(
    z.object({
      token: z.string().min(32).max(128),
      password: passwordSchema,
    }),
  )
  .mutation(async ({ input }) => {
    const passwordHash = await hashPassword(input.password);

    const success = await consumePortalPasswordReset(
      input.token,
      passwordHash,
    );

    if (!success) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "This password reset link is invalid or has expired. Request a new one.",
      });
    }

    return { success: true as const };
  }),
    logout: publicProcedure.mutation(async ({ ctx }) => {
      await endPortalSession(ctx.req, ctx.res);
      return { success: true } as const;
    }),
  }),
  marketplace: router({
    listings: publicProcedure
      .input(
        z.object({ search: z.string().trim().max(100).optional() }).optional()
      )
      .query(({ input }) => publicListings(input?.search)),
    reserveSummary: publicProcedure.query(async () =>
      aggregateReservePositions(await getReserveBalances()),
    ),
    eligibleRetailers: publicProcedure
      .input(
        z.object({
          items: z
            .array(
              z.object({
                listingId: positiveInt,
                quantity: z.number().int().min(1).max(10_000),
              }),
            )
            .max(100),
        }),
      )
      .query(({ input }) => eligibleRetailers(input)),
    logisticsFee: publicProcedure
      .input(
        z.object({
          deliveryState: z.enum(NIGERIAN_STATES),
          totalBales: z.number().int().min(1).max(1_000_000),
        }),
      )
      .query(({ input }) =>
        calculateLogisticsFee(input.deliveryState, input.totalBales),
      ),
    bankTransferDetails: publicProcedure.query(() => getBankTransferDetails()),
    placeOrder: publicProcedure
      .input(
        z
          .object({
            buyerName: z.string().trim().min(2).max(120),
            buyerEmail: emailSchema,
            buyerPhone: z.string().trim().min(7).max(48),
            deliveryLocation: z.string().trim().min(2).max(200),
            deliveryState: z.enum(NIGERIAN_STATES),
            mode: z.enum(["direct", "retailer_partner", "customer_funded"]),
            paymentProvider: z.literal("bank_transfer"),
            retailerId: positiveInt.optional(),
            allocations: z
  .array(
    z.object({
      listingId: positiveInt,
      retailerId: positiveInt,
      quantity: z.number().int().min(1).max(10000),
    })
  )
  .max(300)
  .optional(),
            items: z
              .array(
                z.object({
                  listingId: positiveInt,
                  quantity: z.number().int().min(1).max(10000),
                })
              )
              .min(1)
              .max(100),
          })
          .superRefine((v, c) => {
  if (v.mode === "retailer_partner" && !v.retailerId) {
    c.addIssue({
      code: "custom",
      path: ["retailerId"],
      message: "Choose an approved retailer.",
    });
  }

  if (v.mode !== "retailer_partner" && v.retailerId) {
    c.addIssue({
      code: "custom",
      path: ["retailerId"],
      message: "Retailer ID is only used for partner orders.",
    });
  }

  if (v.mode === "customer_funded" && !v.allocations?.length) {
    c.addIssue({
      code: "custom",
      path: ["allocations"],
      message: "Allocate every item to an approved retailer.",
    });
  }

  if (v.mode !== "customer_funded" && v.allocations?.length) {
    c.addIssue({
      code: "custom",
      path: ["allocations"],
      message: "Allocations are only used for customer-funded orders.",
    });
  }
})
      )
      .mutation(async ({ input }) => {
        try {
          return await placeMarketOrder({
            ...input,
            retailerId: input.retailerId ?? null,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : "";
          const expectedMessages = [
            "The order must contain at least one item.",
            "One or more listings are unavailable.",
            "Retailer-partner orders require NGN listings.",
            "Choose an approved retailer.",
            "The selected retailer is not eligible.",
            "The requested quantity exceeds the retailer's remaining approved offer.",
            "Delivery location must match the delivery state.",
            "Bank transfer payment details are not configured.",
            "This order already has a Paystack payment attempt.",
          ];

          if (
            expectedMessages.includes(message) ||
            message.startsWith("Insufficient available stock for") ||
            message.startsWith("Insufficient available NGN reserve")
          ) {
            throw new TRPCError({ code: "BAD_REQUEST", message });
          }

          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Unable to place order right now.",
          });
        }
      }),
    bankTransferStatus: publicProcedure
      .input(
        z.object({
          transferReference: z.string().regex(/^BIB-[A-F0-9]{32}$/),
          customerAccessToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
        }),
      )
      .mutation(async ({ input }) => {
        try {
          return await getBankTransferStatus(
            input.transferReference,
            input.customerAccessToken,
          );
        } catch (error) {
          throw bankTransferProcedureError(error, "load status");
        }
      }),
    notifyBankTransfer: publicProcedure
      .input(
        z.object({
          transferReference: z.string().regex(/^BIB-[A-F0-9]{32}$/),
          customerAccessToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
          receipt: z
            .object({
              fileName: z.string().trim().min(1).max(255),
              contentType: z.enum([
                "image/jpeg",
                "image/png",
                "image/webp",
                "application/pdf",
              ]),
              base64: z.string().max(5_592_408),
            })
            .optional(),
        }),
      )
      .mutation(async ({ input }) => {
        const receipt = input.receipt
          ? decodeBankTransferReceipt(input.receipt)
          : undefined;
        try {
          return await notifyBankTransfer(
            input.transferReference,
            input.customerAccessToken,
            receipt,
          );
        } catch (error) {
          throw bankTransferProcedureError(error, "record customer notification");
        }
      }),
    initializePayment: publicProcedure
      .input(z.object({ orderRef: z.string().trim().min(1).max(64) }))
      .mutation(async ({ ctx, input }) => {
        try {
          return await initializePaystackPayment(
            input.orderRef,
            getPaystackCallbackUrl(ctx.req),
          );
       } catch (error) {
          throw paystackProcedureError(error, "initialize payment");
        }
      }),
    paymentStatus: publicProcedure
      .input(z.object({ reference: z.string().trim().min(1).max(100) }))
      .query(async ({ input }) => {
        try {
          return await getPaystackPaymentStatus(input.reference);
       } catch (error) {
          throw paystackProcedureError(error, "load payment status");
        }
      }),
    verifyPayment: publicProcedure
      .input(z.object({ reference: z.string().trim().min(1).max(100) }))
      .mutation(async ({ input }) => {
        try {
          return await verifyPaystackPayment(input.reference);
       } catch (error) {
          throw paystackProcedureError(error, "verify payment");
        }
      }),
  }),
  supplier: router({
    myListings: supplierProcedure.query(({ ctx }) =>
      supplierListings(ctx.portalAccount.id)
    ),
    createListing: supplierProcedure
      .input(listingFields)
      .mutation(({ ctx, input }) =>
        createListing({
          ...input,
          supplierId: ctx.portalAccount.id,
          price: Number(input.price).toFixed(2),
          weightKg: Number(input.weightKg).toFixed(2),
          imageUrl: input.imageUrl || null,
          currency: "NGN",
          status: "published",
        })
      ),
    updateListing: supplierProcedure
      .input(listingFields.extend({ id: positiveInt }))
      .mutation(async ({ ctx, input }) => {
        const { id, ...values } = input;
        await updateListing(id, ctx.portalAccount.id, {
          ...values,
          price: Number(values.price).toFixed(2),
          weightKg: Number(values.weightKg).toFixed(2),
          imageUrl: values.imageUrl || null,
        });
        return { success: true } as const;
      }),
    archiveListing: supplierProcedure
      .input(z.object({ id: positiveInt }))
      .mutation(async ({ ctx, input }) => {
        const db = await getDb();
        if (!db) throw new Error("Database unavailable");
        await db
          .update(marketplaceListings)
          .set({ status: "archived" })
          .where(
            and(
              eq(marketplaceListings.id, input.id),
              eq(marketplaceListings.supplierId, ctx.portalAccount.id),
              isNull(marketplaceListings.deletedAt)
            )
          );
        return { success: true } as const;
      }),
    unarchiveListing: supplierProcedure
      .input(z.object({ id: positiveInt }))
      .mutation(async ({ ctx, input }) => {
        const db = await getDb();
        if (!db) throw new Error("Database unavailable");
        await db
          .update(marketplaceListings)
          .set({ status: "published" })
          .where(
            and(
              eq(marketplaceListings.id, input.id),
              eq(marketplaceListings.supplierId, ctx.portalAccount.id),
              isNull(marketplaceListings.deletedAt)
            )
          );
        return { success: true } as const;
      }),
    myOrders: supplierProcedure.query(({ ctx }) =>
      mySupplierOrders(ctx.portalAccount.id)
    ),
    uploadListingPhoto: supplierProcedure
      .input(
        z.object({
          listingId: positiveInt,
          imageDataUrl: z.string().max(6_000_000),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const { bytes, contentType } = decodeListingImage(input.imageDataUrl);
        const stored = await uploadMarketplaceImage(
          ctx.portalAccount.id,
          bytes,
          contentType
        );
        try {
          return await associateListingImage(
            input.listingId,
            ctx.portalAccount.id,
            stored.key
          );
       } catch (error) {
          try {
            await deleteMarketplaceImage(ctx.portalAccount.id, stored.key);
          } catch (cleanupError) {
            console.error(
              "[Marketplace] Failed to remove an unassociated listing image.",
              cleanupError instanceof Error
                ? cleanupError.message
                : "Unknown cleanup error."
            );
          }
          const message = error instanceof Error ? error.message : "";
          if (message === "Listing not found or does not belong to this supplier.") {
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "Listing not found.",
            });
          }
          if (message === "A listing can have no more than five images.") {
            throw new TRPCError({ code: "BAD_REQUEST", message });
          }
          throw error;
        }
      }),
  }),
  retailer: router({
    snapshot: retailerProcedure.query(({ ctx }) =>
      getRetailerSnapshot(ctx.portalAccount.id)
    ),
    setPerformanceSharing: retailerProcedure
      .input(z.object({ shared: z.boolean() }))
      .mutation(async ({ ctx, input }) => {
        await setRetailerPerformanceSharing(ctx.portalAccount.id, input.shared);
        return { success: true } as const;
      }),
    addDeal: retailerProcedure
      .input(
        z
          .object({
            label: z.string().trim().min(2).max(120),
            buyerName: z.string().trim().max(120).optional(),
            dealType: z.enum(["own_business", "fixed_return"]),
            capital: nonNegativeAmount,
            fixedProfitPercent: z.number().min(0.01).max(100).optional(),
            currency: z.enum(["NGN", "GBP", "USD"]),
          })
          .superRefine((x, c) => {
            if (x.dealType === "fixed_return" && x.fixedProfitPercent !== 50)
              c.addIssue({
                code: "custom",
                path: ["fixedProfitPercent"],
                message:
                  "The fixed return is set at 50% of the invested amount.",
              });
          })
      )
      .mutation(({ ctx, input }) =>
        addBaleDeal({
          retailerId: ctx.portalAccount.id,
          label: input.label,
          buyerName: input.buyerName || null,
          dealType: input.dealType,
          capital: input.capital,
          fixedProfitPercent:
            input.dealType === "fixed_return"
              ? String(input.fixedProfitPercent?.toFixed(2))
              : null,
          currency: input.currency,
        })
      ),
    addProgress: retailerProcedure
      .input(
        z.object({
          dealId: positiveInt,
          itemsSold: nonNegativeAmount,
          revenue: nonNegativeAmount,
          expenses: nonNegativeAmount,
          note: z.string().trim().max(500).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        if (!(await retailerOwnsDeal(ctx.portalAccount.id, input.dealId)))
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "That bale record could not be found.",
          });
        await addProgressReport({
          retailerId: ctx.portalAccount.id,
          dealId: input.dealId,
          itemsSold: input.itemsSold,
          revenue: input.revenue,
          expenses: input.expenses,
          note: input.note || null,
        });
        return { success: true } as const;
      }),
    acceptCustomerFundedAllocation: retailerProcedure
      .input(z.object({ allocationId: positiveInt }))
      .mutation(async ({ ctx, input }) => {
        try {
          await acceptCustomerFundedAllocation(
            input.allocationId,
            ctx.portalAccount.id,
          );
        } catch (error) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              error instanceof Error
                ? error.message
                : "Could not accept this customer-funded allocation.",
          });
        }
        return { success: true } as const;
      }),
    completeCustomerFundedAllocation: retailerProcedure
      .input(z.object({ allocationId: positiveInt }))
      .mutation(async ({ ctx, input }) => {
        try {
          await completeCustomerFundedAllocation(
            input.allocationId,
            ctx.portalAccount.id,
          );
        } catch (error) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              error instanceof Error
                ? error.message
                : "Could not complete this customer-funded allocation.",
          });
        }
        return { success: true } as const;
      }),
    fundedOrders: retailerProcedure.query(({ ctx }) =>
      fundedRetailerOrders(ctx.portalAccount.id)
    ),
    recordOrderProgress: retailerProcedure
      .input(
        z.object({
          orderId: positiveInt,
          itemsSold: nonNegativeAmount,
          revenue: money,
          expenses: money,
          note: z.string().trim().max(500).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        if (!(await ownsFundedOrder(input.orderId, ctx.portalAccount.id)))
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Funded order not found.",
          });
        await recordOrderProgress({
          orderId: input.orderId,
          retailerId: ctx.portalAccount.id,
          itemsSold: input.itemsSold,
          revenue: input.revenue.toFixed(2),
          expenses: input.expenses.toFixed(2),
          note: input.note || null,
        });
        return { success: true } as const;
      }),
    recordCustomerFundedOrderProgress: retailerProcedure
      .input(
        z.object({
          orderId: positiveInt,
          itemsSold: nonNegativeAmount,
          revenue: money,
          expenses: money,
          note: z.string().trim().max(500).optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        try {
          await recordCustomerFundedOrderProgress({
            orderId: input.orderId,
            retailerId: ctx.portalAccount.id,
            itemsSold: input.itemsSold,
            revenue: input.revenue.toFixed(2),
            expenses: input.expenses.toFixed(2),
            note: input.note || null,
          });
        } catch (error) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              error instanceof Error
                ? error.message
                : "Could not record customer-funded order progress.",
          });
        }
        return { success: true } as const;
      }),

    recordRemittance: retailerProcedure
      .input(
        z.object({
          orderId: positiveInt,
          amount: z.number().positive().max(2_000_000_000).multipleOf(0.01),
          note: z.string().trim().max(500).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        if (!(await ownsFundedOrder(input.orderId, ctx.portalAccount.id)))
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Funded order not found.",
          });
        try {
          await recordRemittance({
            orderId: input.orderId,
            retailerId: ctx.portalAccount.id,
            amount: input.amount.toFixed(2),
            note: input.note || null,
          });
       } catch (error) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              error instanceof Error
                ? error.message
                : "Could not record the remittance.",
          });
        }
        return { success: true, status: "recorded" as const };
      }),
    submitCustomerRetailerRepayment: retailerProcedure
      .input(
        z.object({
          partnershipId: positiveInt,
          amount: z.number().positive().max(2_000_000_000).multipleOf(0.01),
          paymentReference: z.string().trim().max(255).optional(),
          evidenceUrl: z.string().trim().url().max(2048).optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const paymentReference = input.paymentReference || null;
        const evidenceUrl = input.evidenceUrl || null;

        if (!paymentReference && !evidenceUrl) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Provide a payment reference or payment evidence.",
          });
        }

        try {
          await submitCustomerRetailerRepayment({
            partnershipId: input.partnershipId,
            retailerId: ctx.portalAccount.id,
            amount: input.amount.toFixed(2),
            paymentReference,
            evidenceUrl,
          });
        } catch (error) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              error instanceof Error
                ? error.message
                : "Could not submit the customer repayment.",
          });
        }

        return { success: true, status: "pending" as const };
      }),
 }),
  admin: router({
    me: publicProcedure.query(({ ctx }) => ctx.adminAccount),

    login: publicProcedure
      .input(
        z.object({
          email: emailSchema,
          password: z.string().min(1).max(128),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const account = await getAdminAccountByEmail(input.email);

        if (
          !account ||
          account.isActive !== 1 ||
          !(await verifyPassword(input.password, account.passwordHash))
        ) {
          throw new TRPCError({
            code: "UNAUTHORIZED",
            message: "Email or password is incorrect.",
          });
        }

        await startAdminSession(ctx.req, ctx.res, account.id);
        return toPublicAdminAccount(account);
      }),
    logout: publicProcedure.mutation(async ({ ctx }) => {
      await endAdminSession(ctx.req, ctx.res);
      return { success: true } as const;
    }),
    changePassword: adminPasswordChangeProcedure
      .input(
        z.object({
          currentPassword: z.string().min(1).max(128),
          newPassword: z.string().min(14).max(128),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const account = ctx.adminAccount;
        if (!account) {
          throw new TRPCError({
            code: "UNAUTHORIZED",
            message: "Administrator sign-in is required.",
          });
        }
        const current = await getAdminAccountById(account.id);
        if (
          !current ||
          current.isActive !== 1 ||
          !(await verifyPassword(input.currentPassword, current.passwordHash))
        ) {
          throw new TRPCError({
            code: "UNAUTHORIZED",
            message: "Your current password is incorrect.",
          });
        }
        if (input.currentPassword === input.newPassword) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Your new password must be different.",
          });
        }
        const passwordHash = await hashPassword(input.newPassword);
await updateAdminPassword(account.id, passwordHash);
// Issue a fresh session after the previous sessions are revoked.
await startAdminSession(ctx.req, ctx.res, account.id);

        return { success: true } as const;
      }),

    listAccounts: superAdminProcedure.query(() => listAdminAccounts()),

    createAccount: superAdminProcedure
      .input(
        z.object({
          email: emailSchema,
          fullName: z.string().trim().min(2).max(120),
        })
      )
      .mutation(async ({ input }) => {
        const existing = await getAdminAccountByEmail(input.email);

        if (existing) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "An administrator with this email already exists.",
          });
        }

        const temporaryPassword = randomBytes(18).toString("base64url");
        const passwordHash = await hashPassword(temporaryPassword);

        try {
          const account = await createAdminAccount({
            email: input.email,
            fullName: input.fullName,
            passwordHash,
            role: "admin",
            mustChangePassword: 1,
          });

          return {
            account: toPublicAdminAccount(account),
            temporaryPassword,
          };
        } catch {
          throw new TRPCError({
            code: "CONFLICT",
            message: "Could not create the administrator. Check whether the email already exists.",
          });
        }
      }),


setAccountRole: superAdminProcedure
  .input(
    z.object({
      accountId: positiveInt,
      role: z.enum(["admin", "super_admin"]),
    })
  )
  .mutation(async ({ ctx, input }) => {
    if (
      input.accountId === ctx.adminAccount.id &&
      input.role !== "super_admin"
    ) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "You cannot remove your own Super Admin role.",
      });
    }
    const result = await updateAdminRole(input.accountId, input.role);

    if (result === "not_found") {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Administrator account not found.",
      });
    }

    if (result === "last_active_super_admin") {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "The last active Super Admin cannot be demoted.",
      });
    }

    return { success: true } as const;
  }),


setAccountActive: superAdminProcedure
  .input(
    z.object({
      accountId: positiveInt,
      isActive: z.boolean(),
    })
  )
  .mutation(async ({ ctx, input }) => {
    if (
      input.accountId === ctx.adminAccount.id &&
      !input.isActive
    ) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "You cannot deactivate your own account.",
      });
    }
    const result = await setAdminAccountActive(
      input.accountId,
      input.isActive,
    );

    if (result === "not_found") {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Administrator account not found.",
      });
    }

    if (result === "last_active_super_admin") {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "The last active Super Admin cannot be deactivated.",
      });
    }

    return { success: true } as const;
  }),


    dashboard: adminProcedure.query(() => adminDashboard()),

    workspaceOverview: adminProcedure.query(() => adminWorkspaceOverview()),

    marketplaceOrders: adminProcedure
      .input(
        z.object({
          page: z.number().int().min(1).max(1_000_000).default(1),
          pageSize: z.number().int().min(1).max(100).default(25),
          search: z.string().trim().max(120).optional(),
          mode: z
            .enum(["direct", "retailer_partner", "customer_funded"])
            .optional(),
          paymentStatus: z.enum(["pending", "confirmed", "rejected"]).optional(),
          orderStatus: z
            .enum(["payment_pending", "funded", "cancelled"])
            .optional(),
        }),
      )
      .query(({ input }) =>
        adminMarketplaceOrders({
          ...input,
          status: input.orderStatus,
        }),
      ),

    marketplaceOrderDetails: adminProcedure
      .input(z.object({ orderId: positiveInt }))
      .query(({ input }) => adminMarketplaceOrderDetails(input.orderId)),

    paystackTransactions: adminProcedure
      .input(
        z.object({
          page: z.number().int().min(1).max(1_000_000).default(1),
          pageSize: z.number().int().min(1).max(100).default(25),
          search: z.string().trim().max(120).optional(),
          status: z
            .enum([
              "initialized",
              "successful",
              "failed",
              "expired",
              "refund_required",
              "reconciliation_required",
            ])
            .optional(),
          attentionOnly: z.boolean().optional(),
        }),
      )
      .query(({ input }) => adminPaystackTransactions(input)),

    bankTransferPayments: superAdminProcedure
      .input(
        z.object({
          page: z.number().int().min(1).max(1_000_000).default(1),
          pageSize: z.number().int().min(1).max(100).default(25),
          search: z.string().trim().max(120).optional(),
          status: z
            .enum([
              "pending",
              "customer_notified",
              "verified",
              "rejected",
              "expired",
            ])
            .optional(),
        }),
      )
      .query(({ input }) => adminBankTransferPayments(input)),

    bankTransferReceipt: superAdminProcedure
      .input(z.object({ paymentId: positiveInt }))
      .query(async ({ input }) => {
        try {
          return await getBankTransferReceiptDownload(input.paymentId);
        } catch (error) {
          throw bankTransferProcedureError(error, "load receipt");
        }
      }),

    verifyBankTransfer: superAdminProcedure
      .input(z.object({ paymentId: positiveInt }))
      .mutation(async ({ ctx, input }) => {
        try {
          const result = await verifyBankTransferPayment(
            input.paymentId,
            ctx.adminAccount.id,
          );
          if (result.status === "expired") {
            throw new TRPCError({
              code: "CONFLICT",
              message: "The bank transfer reservation has expired.",
            });
          }
          return result;
        } catch (error) {
          if (error instanceof TRPCError) throw error;
          throw bankTransferProcedureError(error, "verify payment");
        }
      }),

    rejectBankTransfer: superAdminProcedure
      .input(
        z.object({
          paymentId: positiveInt,
          reason: z.string().trim().min(3).max(500),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        try {
          const result = await rejectBankTransferPayment(
            input.paymentId,
            ctx.adminAccount.id,
            input.reason,
          );
          if (result.status === "expired") {
            throw new TRPCError({
              code: "CONFLICT",
              message: "The bank transfer reservation has expired.",
            });
          }
          return result;
        } catch (error) {
          if (error instanceof TRPCError) throw error;
          throw bankTransferProcedureError(error, "reject payment");
        }
      }),

    listingInventory: adminProcedure
      .input(
        z.object({
          page: z.number().int().min(1).max(1_000_000).default(1),
          pageSize: z.number().int().min(1).max(100).default(25),
          search: z.string().trim().max(120).optional(),
          status: z.enum(["published", "archived"]).optional(),
        }),
      )
      .query(({ input }) => adminListingInventory(input)),

    marketplaceListingSearch: superAdminProcedure
      .input(z.object({ search: z.string().trim().max(120).optional() }))
      .query(({ input }) => searchAdminMarketplaceListings(input.search)),

    deleteMarketplaceListing: superAdminProcedure
      .input(z.object({ listingId: positiveInt }))
      .mutation(({ input }) => softDeleteMarketplaceListing(input.listingId)),

    customers: adminProcedure
      .input(
        z.object({
          page: z.number().int().min(1).max(1_000_000).default(1),
          pageSize: z.number().int().min(1).max(100).default(25),
          search: z.string().trim().max(120).optional(),
        }),
      )
      .query(({ input }) => adminCustomers(input)),

    retailers: adminProcedure
      .input(
        z.object({
          page: z.number().int().min(1).max(1_000_000).default(1),
          pageSize: z.number().int().min(1).max(100).default(25),
          search: z.string().trim().max(120).optional(),
          approvalStatus: z.enum(["pending", "approved", "rejected"]).optional(),
        }),
      )
      .query(({ input }) => adminRetailers(input)),

    suppliers: adminProcedure
      .input(
        z.object({
          page: z.number().int().min(1).max(1_000_000).default(1),
          pageSize: z.number().int().min(1).max(100).default(25),
          search: z.string().trim().max(120).optional(),
        }),
      )
      .query(({ input }) => adminSuppliers(input)),

    pendingCustomerRetailerRepayments: superAdminProcedure
      .query(() => pendingCustomerRetailerRepayments()),

    reviewCustomerRetailerRepayment: superAdminProcedure
      .input(
        z.object({
          repaymentId: positiveInt,
          status: z.enum(["verified", "rejected"]),
          rejectionReason: z.string().trim().max(1000).nullable().optional(),
        }).superRefine((input, ctx) => {
          if (input.status === "rejected" && !input.rejectionReason?.trim()) {
            ctx.addIssue({
              code: "custom",
              path: ["rejectionReason"],
              message: "A reason is required when rejecting a repayment.",
            });
          }
        })
      )
      .mutation(async ({ ctx, input }) => {
        try {
          await reviewCustomerRetailerRepayment(
            input.repaymentId,
            input.status,
            ctx.adminAccount.id,
            input.rejectionReason ?? null
          );
          return { success: true, status: input.status } as const;
        } catch (error) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: error instanceof Error
              ? error.message
              : "Unable to review this repayment.",
          });
        }
      }),
    getReserveBalances: adminProcedure.query(() => getReserveBalances()),

    listReserveTransactions: adminProcedure
      .input(
        z.object({
          page: z.number().int().positive().optional(),
          pageSize: z.number().int().min(1).max(100).optional(),
          currency: z.enum(["NGN", "GBP", "USD", "JPY"]).optional(),
        })
      )
      .query(({ input }) => listReserveTransactions(input)),

    listReserveDeposits: adminProcedure
      .input(
        z.object({
          page: z.number().int().positive().optional(),
          pageSize: z.number().int().min(1).max(100).optional(),
          currency: z.enum(["NGN", "GBP", "USD", "JPY"]).optional(),
          status: z.enum(["pending", "verified", "rejected"]).optional(),
        })
      )
      .query(({ input }) => listReserveDeposits(input)),

    listBuyerRefunds: adminProcedure
      .input(
        z.object({
          page: z.number().int().positive().optional(),
          pageSize: z.number().int().min(1).max(100).optional(),
          currency: z.enum(["NGN", "GBP", "USD", "JPY"]).optional(),
          status: z.enum(["due", "recorded", "verified"]).optional(),
        })
      )
      .query(({ input }) => listBuyerRefunds(input)),

    recordReserveDeposit: adminProcedure
      .input(
        z.object({
          amount: z.string().trim().min(1).max(32),
          currency: z.enum(["NGN", "GBP", "USD", "JPY"]),
          paymentReference: z.string().trim().min(1).max(160),
          depositDate: z.coerce.date(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        try {
          const deposit = await recordReserveDeposit({
            ...input,
            adminId: ctx.adminAccount.id,
          });
          return { success: true, deposit };
       } catch (error) {
          if (!(error instanceof ReserveDepositError)) throw error;
          throw new TRPCError({ code: error.code, message: error.message });
        }
      }),

    reviewReserveDeposit: adminProcedure
      .input(
        z
          .object({
            depositId: positiveInt,
            decision: z.enum(["verified", "rejected"]),
            note: z.string().trim().max(500).nullable().optional(),
          })
          .superRefine((input, ctx) => {
            if (input.decision === "rejected" && !input.note?.trim()) {
              ctx.addIssue({
                code: "custom",
                path: ["note"],
                message: "A note is required when rejecting a reserve deposit.",
              });
            }
          })
      )
      .mutation(async ({ ctx, input }) => {
        if (ctx.adminAccount.role !== "super_admin") {
          throw new TRPCError({
            code: "UNAUTHORIZED",
            message: "Only a super administrator may review reserve deposits.",
          });
        }
        try {
          return await reviewReserveDeposit({
            depositId: input.depositId,
            decision: input.decision,
            adminId: ctx.adminAccount.id,
            note: input.note ?? null,
          });
       } catch (error) {
          if (!(error instanceof ReserveDepositError)) throw error;
          throw new TRPCError({ code: error.code, message: error.message });
        }
      }),

    recordBuyerRefund: adminProcedure
      .input(
        z.object({
          refundId: z.number().int().positive(),
          paymentReference: z.string().trim().min(1).max(160),
        })
      )
      .mutation(async ({ ctx, input }) => {
        try {
          return await recordBuyerRefund({
            refundId: input.refundId,
            paymentReference: input.paymentReference,
            adminId: ctx.adminAccount.id,
          });
       } catch (error) {
          if (!(error instanceof BuyerRefundError)) throw error;
          throw new TRPCError({ code: error.code, message: error.message });
        }
      }),

    verifyBuyerRefund: adminProcedure
      .input(z.object({ refundId: z.number().int().positive() }))
      .mutation(async ({ ctx, input }) => {
        if (ctx.adminAccount.role !== "super_admin") {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Only a super administrator may verify buyer refunds.",
          });
        }
        try {
          return await verifyBuyerRefund({
            refundId: input.refundId,
            adminId: ctx.adminAccount.id,
          });
       } catch (error) {
          if (!(error instanceof BuyerRefundError)) throw error;
          throw new TRPCError({ code: error.code, message: error.message });
        }
      }),

    reviewRemittance: adminProcedure
      .input(
        z.object({
          remittanceId: z.number().int().positive(),
          status: z.enum(["successful", "failed"]),
        })
      )
      .mutation(async ({ ctx, input }) => {
        if (!ctx.adminAccount)
          throw new TRPCError({
            code: "UNAUTHORIZED",
            message: "Administrator sign-in is required.",
          });
        try {
          await reviewRemittance(
            input.remittanceId,
            input.status,
            ctx.adminAccount.id
          );
       } catch (error) {
          if (!(error instanceof RemittanceReviewError)) throw error;
          throw new TRPCError({
            code: error.code,
            message: error.message,
          });
        }
        return { success: true, status: input.status } as const;
      }),

    reviewRetailerListingOffer: superAdminProcedure
      .input(
        z.object({
          offerId: positiveInt,
          decision: z.enum(["approved", "rejected"]),
          approvedQuantity: positiveInt.optional(),
        }).refine(
          data => data.decision !== "approved" || data.approvedQuantity !== undefined,
          {
            message: "Approved quantity is required when approving an offer.",
            path: ["approvedQuantity"],
          }
        )
      )
      .mutation(async ({ ctx, input }) => {
        await reviewRetailerListingOffer(
          input.offerId,
          input.decision,
          ctx.adminAccount.id,
          input.approvedQuantity
        );

        return {
          success: true,
          status: input.decision,
        } as const;
      }),
    approveRetailer: adminProcedure
      .input(z.object({ accountId: positiveInt, approved: z.boolean() }))
      .mutation(async ({ input }) => {
        await approveRetailer(input.accountId, input.approved);
        return { success: true } as const;
      }),
    approveSupplier: superAdminProcedure
      .input(z.object({ accountId: positiveInt, approved: z.boolean() }))
      .mutation(async ({ input }) => {
        await approveSupplier(input.accountId, input.approved);
        return { success: true } as const;
      }),

    confirmManualPayment: adminProcedure
      .input(z.object({ orderId: positiveInt, confirmed: z.boolean() }))
      .mutation(async ({ input }) => {
        try {
          await confirmOrderPayment(input.orderId, input.confirmed);
        } catch (error) {
          if (error instanceof UnresolvedPaystackAttemptError) {
            throw new TRPCError({
              code: "CONFLICT",
              message: error.message,
            });
          }
          throw error;
        }
        return { success: true } as const;
      }),
  }),
  wholesaler: router({
    retailerPerformance: wholesalerProcedure.query(() =>
      getWholesalerSnapshot()
    ),
  }),
  partners: router({
    directory: portalMemberProcedure.query(() => getPartnerDirectory()),
    submit: publicProcedure
      .input(
        z.object({
          requesterType: z.enum(["supplier", "retailer"]),
          corridor: z.enum(["china", "london", "local"]),
          directoryVisibility: z.enum(["private", "listed"]).default("private"),
          contactName: z.string().trim().min(2).max(120),
          companyName: z.string().trim().min(2).max(160),
          email: emailSchema,
          phone: z.string().trim().min(7).max(48),
          message: z.string().trim().min(10).max(1000),
        })
      )
      .mutation(async ({ input }) => {
        await createPartnerInquiry(input);
        return { success: true } as const;
      }),
  }),
});
export type AppRouter = typeof appRouter;

