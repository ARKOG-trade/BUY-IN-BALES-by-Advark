import { TRPCError } from "@trpc/server";
import { publicProcedure } from "./trpc";

export const portalMemberProcedure = publicProcedure.use(({ ctx, next }) => {
  if (!ctx.portalAccount)
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Sign in to your BUY IN BALES account to continue.",
    });
  return next({ ctx: { ...ctx, portalAccount: ctx.portalAccount } });
});

export const retailerProcedure = portalMemberProcedure.use(({ ctx, next }) => {
  if (ctx.portalAccount.role !== "retailer")
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "This feature is for retailer accounts.",
    });

  if (ctx.portalAccount.approvalStatus !== "approved")
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Your retailer account is awaiting approval.",
    });

  return next({ ctx: { ...ctx, portalAccount: ctx.portalAccount } });
});

export const supplierProcedure = portalMemberProcedure.use(({ ctx, next }) => {
  if (ctx.portalAccount.role !== "supplier")
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "This feature is for supplier accounts.",
    });

  if (ctx.portalAccount.approvalStatus !== "approved")
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Your supplier account is awaiting approval.",
    });

  return next({ ctx: { ...ctx, portalAccount: ctx.portalAccount } });
});

export const wholesalerProcedure = portalMemberProcedure.use(
  ({ ctx, next }) => {
    if (ctx.portalAccount.role !== "wholesaler")
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "This feature is for wholesaler accounts.",
      });
    return next({ ctx: { ...ctx, portalAccount: ctx.portalAccount } });
  }
);
