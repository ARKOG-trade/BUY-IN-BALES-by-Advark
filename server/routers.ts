import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  portalMemberProcedure,
  retailerProcedure,
  supplierProcedure,
  wholesalerProcedure,
} from "./_core/portalProcedures";
import { systemRouter } from "./_core/systemRouter";
import { adminProcedure, publicProcedure, router } from "./_core/trpc";
import { marketplaceListings } from "../drizzle/schema";
import { getDb } from "./db";
import {
  deleteMarketplaceImage,
  uploadMarketplaceImage,
} from "./r2Storage";
import { endAdminSession, startAdminSession } from "./adminAuth";
import { getAdminAccountByEmail, toPublicAdminAccount } from "./adminDb";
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
  approveRetailer,
  confirmOrderPayment,
  createListing,
  createPartnerInquiry,
  createPortalAccount,
  eligibleRetailers,
  fundedRetailerOrders,
  getPartnerDirectory,
  getPortalAccountByEmail,
  getRetailerSnapshot,
  getWholesalerSnapshot,
  mySupplierOrders,
  ownsFundedOrder,
  placeMarketOrder,
  publicListings,
  recordOrderProgress,
  recordRemittance,
  RemittanceReviewError,
  reviewRemittance,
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
function paystackProcedureError(error: unknown, operation: string) {
  const message = error instanceof Error ? error.message : "";
  const safeMessages = [
    "Order not found.",
    "Payment reference not found.",
    "Payment reference is invalid.",
    "This order is no longer awaiting payment.",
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
            approvalStatus: input.role === "retailer" ? "pending" : "approved",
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
    eligibleRetailers: publicProcedure.query(() => eligibleRetailers()),
    placeOrder: publicProcedure
      .input(
        z
          .object({
            buyerName: z.string().trim().min(2).max(120),
            buyerEmail: emailSchema,
            buyerPhone: z.string().trim().min(7).max(48),
            deliveryLocation: z.string().trim().min(2).max(200),
            mode: z.enum(["direct", "retailer_partner"]),
            retailerId: positiveInt.optional(),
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
            if (v.mode === "retailer_partner" && !v.retailerId)
              c.addIssue({
                code: "custom",
                path: ["retailerId"],
                message: "Choose an approved retailer.",
              });
            if (v.mode === "direct" && v.retailerId)
              c.addIssue({
                code: "custom",
                path: ["retailerId"],
                message: "Retailer ID is only used for partner orders.",
              });
          })
      )
      .mutation(async ({ input }) => {
        if (input.retailerId) {
          const db = await getDb();
          const rows = db
            ? await db
                .select({
                  id: (await import("../drizzle/schema")).portalAccounts.id,
                })
                .from((await import("../drizzle/schema")).portalAccounts)
                .where(
                  and(
                    eq(
                      (await import("../drizzle/schema")).portalAccounts.id,
                      input.retailerId
                    ),
                    eq(
                      (await import("../drizzle/schema")).portalAccounts.role,
                      "retailer"
                    ),
                    eq(
                      (await import("../drizzle/schema")).portalAccounts
                        .approvalStatus,
                      "approved"
                    )
                  )
                )
                .limit(1)
            : [];
          if (!rows.length)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "The selected retailer is not eligible.",
            });
        }
        try {
          return await placeMarketOrder({
            ...input,
            retailerId: input.retailerId ?? null,
          });
        } catch (e) {
          const message = e instanceof Error ? e.message : "";
          const expectedMessages = [
            "The order must contain at least one item.",
            "One or more listings are unavailable.",
            "Retailer-partner orders require NGN listings.",
          ];
          if (
            expectedMessages.includes(message) ||
            message.startsWith("Insufficient available stock for")
          ) {
            throw new TRPCError({ code: "BAD_REQUEST", message });
          }
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Unable to place order right now.",
          });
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
              eq(marketplaceListings.supplierId, ctx.portalAccount.id)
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

    dashboard: adminProcedure.query(() => adminDashboard()),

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

    approveRetailer: adminProcedure
      .input(z.object({ accountId: positiveInt, approved: z.boolean() }))
      .mutation(async ({ input }) => {
        await approveRetailer(input.accountId, input.approved);
        return { success: true } as const;
      }),

    confirmManualPayment: adminProcedure
      .input(z.object({ orderId: positiveInt, confirmed: z.boolean() }))
      .mutation(async ({ input }) => {
        await confirmOrderPayment(input.orderId, input.confirmed);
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
