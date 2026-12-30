import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { createTransportMock } = vi.hoisted(() => ({
  createTransportMock: vi.fn(),
}));

vi.mock("nodemailer", () => ({
  default: {
    createTransport: createTransportMock,
  },
}));

import {
  sendPortalPasswordResetEmail,
  verifyEmailConnection,
} from "./email";

const smtpEnvironmentKeys = [
  "BREVO_SMTP_HOST",
  "BREVO_SMTP_PORT",
  "BREVO_SMTP_USER",
  "BREVO_SMTP_KEY",
  "BREVO_SENDER_EMAIL",
  "BREVO_SENDER_NAME",
] as const;

type SmtpEnvironmentKey = (typeof smtpEnvironmentKeys)[number];
const originalEnvironment = new Map<SmtpEnvironmentKey, string | undefined>(
  smtpEnvironmentKeys.map(key => [key, process.env[key]]),
);

function setValidSmtpEnvironment() {
  process.env.BREVO_SMTP_HOST = "smtp-relay.brevo.com";
  process.env.BREVO_SMTP_PORT = "2525";
  process.env.BREVO_SMTP_USER = "smtp-user";
  process.env.BREVO_SMTP_KEY = "smtp-key";
  process.env.BREVO_SENDER_EMAIL = "sender@buyinbales.test";
  process.env.BREVO_SENDER_NAME = "BUY-IN-BALES by Advark";
}

function restoreSmtpEnvironment() {
  for (const key of smtpEnvironmentKeys) {
    const original = originalEnvironment.get(key);
    if (original === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = original;
    }
  }
}

beforeEach(() => {
  setValidSmtpEnvironment();
  createTransportMock.mockReset();
});

afterAll(() => {
  restoreSmtpEnvironment();
  vi.clearAllMocks();
});

describe("verifyEmailConnection", () => {
  it("rejects missing required SMTP environment variables", async () => {
    delete process.env.BREVO_SMTP_HOST;

    await expect(verifyEmailConnection()).rejects.toThrow(
      "Email service is not configured.",
    );
    expect(createTransportMock).not.toHaveBeenCalled();
  });

  it("rejects SMTP ports other than 2525", async () => {
    process.env.BREVO_SMTP_PORT = "587";

    await expect(verifyEmailConnection()).rejects.toThrow(
      "Email service requires SMTP port 2525.",
    );
    expect(createTransportMock).not.toHaveBeenCalled();
  });

  it("configures secure TLS transport and calls verify()", async () => {
    const verify = vi.fn().mockResolvedValue(true);
    createTransportMock.mockReturnValue({ verify, sendMail: vi.fn() });

    await expect(verifyEmailConnection()).resolves.toBeUndefined();

    expect(createTransportMock).toHaveBeenCalledOnce();
    expect(createTransportMock).toHaveBeenCalledWith({
      host: "smtp-relay.brevo.com",
      port: 2525,
      secure: false,
      requireTLS: true,
      auth: {
        user: "smtp-user",
        pass: "smtp-key",
      },
      tls: {
        minVersion: "TLSv1.2",
      },
    });
    expect(verify).toHaveBeenCalledOnce();
  });
});

describe("sendPortalPasswordResetEmail", () => {
  it("rejects missing required SMTP environment variables", async () => {
    delete process.env.BREVO_SENDER_EMAIL;

    await expect(
      sendPortalPasswordResetEmail(
        "customer@example.test",
        "https://buyinbales.test/reset/test-token",
      ),
    ).rejects.toThrow("Email service is not configured.");
    expect(createTransportMock).not.toHaveBeenCalled();
  });

  it("rejects SMTP ports other than 2525", async () => {
    process.env.BREVO_SMTP_PORT = "465";

    await expect(
      sendPortalPasswordResetEmail(
        "customer@example.test",
        "https://buyinbales.test/reset/test-token",
      ),
    ).rejects.toThrow("Email service requires SMTP port 2525.");
    expect(createTransportMock).not.toHaveBeenCalled();
  });

  it("sends the correct recipient, sender, subject, and reset-link content", async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: "test-message" });
    createTransportMock.mockReturnValue({
      verify: vi.fn(),
      sendMail,
    });

    await expect(
      sendPortalPasswordResetEmail(
        "customer@example.test",
        "https://buyinbales.test/reset/test-token",
      ),
    ).resolves.toBeUndefined();

    expect(createTransportMock).toHaveBeenCalledWith({
      host: "smtp-relay.brevo.com",
      port: 2525,
      secure: false,
      requireTLS: true,
      auth: {
        user: "smtp-user",
        pass: "smtp-key",
      },
      tls: {
        minVersion: "TLSv1.2",
      },
    });
    expect(sendMail).toHaveBeenCalledOnce();
    expect(sendMail).toHaveBeenCalledWith({
      from: {
        name: "BUY-IN-BALES by Advark",
        address: "sender@buyinbales.test",
      },
      to: "customer@example.test",
      subject: "Reset your BUY-IN-BALES password",
      text: [
        "We received a request to reset your BUY-IN-BALES portal password.",
        "",
        "Use the link below to choose a new password:",
        "https://buyinbales.test/reset/test-token",
        "",
        "This link expires in 30 minutes and can only be used once.",
        "If you did not request this reset, you can ignore this email.",
      ].join("\n"),
    });
  });

  it("propagates SMTP send failures", async () => {
    const smtpError = new Error("SMTP delivery failed");
    const sendMail = vi.fn().mockRejectedValue(smtpError);
    createTransportMock.mockReturnValue({
      verify: vi.fn(),
      sendMail,
    });

    await expect(
      sendPortalPasswordResetEmail(
        "customer@example.test",
        "https://buyinbales.test/reset/test-token",
      ),
    ).rejects.toBe(smtpError);
  });
});
