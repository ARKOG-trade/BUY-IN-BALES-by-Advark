import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { TrpcContext } from "./context";

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
});

export const router = t.router;
export const publicProcedure = t.procedure;

// Authenticated admins can use this procedure to replace their temporary password.
export const adminPasswordChangeProcedure = t.procedure.use(
  t.middleware(({ ctx, next }) => {
    if (!ctx.adminAccount) {
      throw new TRPCError({
        code: "UNAUTHORIZED",
        message: "Administrator sign-in is required.",
      });
    }

    return next({
      ctx: {
        ...ctx,
        adminAccount: ctx.adminAccount,
      },
    });
  }),
);

// Normal admin access is blocked until a temporary password is replaced.
export const adminProcedure = t.procedure.use(
  t.middleware(({ ctx, next }) => {
    if (!ctx.adminAccount) {
      throw new TRPCError({
        code: "UNAUTHORIZED",
        message: "Administrator sign-in is required.",
      });
    }

    if (ctx.adminAccount.mustChangePassword === 1) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "You must change your temporary password before continuing.",
      });
    }

    if (
      ctx.adminAccount.role !== "admin" &&
      ctx.adminAccount.role !== "super_admin"
    ) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Administrator access is required.",
      });
    }

    return next({
      ctx: {
        ...ctx,
        adminAccount: ctx.adminAccount,
      },
    });
  }),
);

// Only Super Admins can manage administrator accounts.

export const superAdminProcedure = adminProcedure.use(
  t.middleware(({ ctx, next }) => {
    const account = ctx.adminAccount;

    if (!account || account.role !== "super_admin") {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Super Admin permission is required.",
      });
    }

    return next({
      ctx: {
        ...ctx,
        adminAccount: account,
      },
    });
  }),
);
