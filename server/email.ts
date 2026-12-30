
import nodemailer from "nodemailer";

function getMailConfig() {
  const host = process.env.BREVO_SMTP_HOST;
  const port = Number(process.env.BREVO_SMTP_PORT || 2525);
  const user = process.env.BREVO_SMTP_USER;
  const pass = process.env.BREVO_SMTP_KEY;
  const fromAddress = process.env.BREVO_SENDER_EMAIL;
  const fromName = process.env.BREVO_SENDER_NAME || "BUY-IN-BALES by Advark";

  if (!host || !user || !pass || !fromAddress) {
    throw new Error("Email service is not configured.");
  }

  if (port !== 2525) {
    throw new Error("Email service requires SMTP port 2525.");
  }

  return {
    host,
    port,
    secure: false,
    requireTLS: true,
    auth: { user, pass },
    tls: { minVersion: "TLSv1.2" as const },
    from: { name: fromName, address: fromAddress },
  };
}

export async function verifyEmailConnection() {
  const config = getMailConfig();

  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    requireTLS: config.requireTLS,
    auth: config.auth,
    tls: config.tls,
  });

  await transporter.verify();
}

export async function sendPortalPasswordResetEmail(
  to: string,
  resetUrl: string,
) {
  const config = getMailConfig();

  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    requireTLS: config.requireTLS,
    auth: config.auth,
    tls: config.tls,
  });

  await transporter.sendMail({
    from: config.from,
    to,
    subject: "Reset your BUY-IN-BALES password",
    text: [
      "We received a request to reset your BUY-IN-BALES portal password.",
      "",
      "Use the link below to choose a new password:",
      resetUrl,
      "",
      "This link expires in 30 minutes and can only be used once.",
      "If you did not request this reset, you can ignore this email.",
    ].join("\n"),
  });
}
