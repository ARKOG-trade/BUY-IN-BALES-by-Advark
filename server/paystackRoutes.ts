import express, { type Application, type Request, type Response } from "express";
import {
  getPaystackCallbackUrl,
  verifyPaystackPayment,
  verifyPaystackWebhookSignature,
} from "./paystack";

function checkoutResultUrl(request: Request, reference?: string) {
  const result = new URL(getPaystackCallbackUrl(request));
  result.pathname = "/checkout/result";
  result.search = "";
  if (reference) result.searchParams.set("reference", reference);
  else result.searchParams.set("state", "failed");
  return result.toString();
}

export function registerPaystackRoutes(app: Application) {
  app.post(
    "/api/paystack/webhook",
    express.raw({ type: "application/json", limit: "1mb" }),
    async (request: Request, response: Response) => {
      if (!Buffer.isBuffer(request.body)) {
        response.status(400).send("Invalid webhook body.");
        return;
      }
      let signatureIsValid: boolean;
      try {
        signatureIsValid = verifyPaystackWebhookSignature(
          request.body,
          request.get("Paystack-Signature"),
        );
      } catch {
        response.status(503).send("Webhook verification is unavailable.");
        return;
      }
      if (!signatureIsValid) {
        response.status(401).send("Invalid webhook signature.");
        return;
      }

      let event: {
        event?: unknown;
        data?: { reference?: unknown };
      };
      try {
        event = JSON.parse(request.body.toString("utf8")) as typeof event;
      } catch {
        response.status(400).send("Invalid webhook JSON.");
        return;
      }
      if (event.event !== "charge.success") {
        response.status(200).json({ received: true });
        return;
      }
      const reference = event.data?.reference;
      if (typeof reference !== "string" || !reference) {
        response.status(400).send("Missing payment reference.");
        return;
      }
      try {
        await verifyPaystackPayment(reference);
        response.status(200).json({ received: true });
      } catch {
        response.status(500).send("Payment verification failed.");
      }
    },
  );

  app.get(
    "/api/paystack/callback",
    async (request: Request, response: Response) => {
      const reference =
        typeof request.query.reference === "string"
          ? request.query.reference
          : undefined;
      if (reference) {
        try {
          await verifyPaystackPayment(reference);
        } catch {
          // The result page performs a separate status check; redirects alone are not proof.
        }
      }
      response.redirect(303, checkoutResultUrl(request, reference));
    },
  );
}
