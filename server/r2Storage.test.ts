import { beforeEach, describe, expect, it, vi } from "vitest";

const { clientConfigMock, sendMock, getSignedUrlMock } = vi.hoisted(() => ({
  clientConfigMock: vi.fn(),
  sendMock: vi.fn(),
  getSignedUrlMock: vi.fn(),
}));

vi.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: getSignedUrlMock,
}));
vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class {
    constructor(config: unknown) {
      clientConfigMock(config);
    }

    send = sendMock;
  },
  DeleteObjectCommand: class {
    constructor(readonly input: unknown) {}
  },
  PutObjectCommand: class {
    constructor(readonly input: unknown) {}
  },
  GetObjectCommand: class {
    constructor(readonly input: unknown) {}
  },
}));

import {
  createBankTransferReceiptDownloadUrl,
  deleteMarketplaceImage,
  uploadBankTransferReceipt,
  uploadMarketplaceImage,
} from "./r2Storage";

function configureR2() {
  vi.stubEnv("R2_ACCOUNT_ID", "account-test");
  vi.stubEnv("R2_ENDPOINT", "https://account-test.r2.example");
  vi.stubEnv("R2_BUCKET_NAME", "images-test");
  vi.stubEnv("R2_ACCESS_KEY_ID", "access-test");
  vi.stubEnv("R2_SECRET_ACCESS_KEY", "secret-test");
}

describe("marketplace R2 storage", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("uses configured S3-compatible settings and creates a private proxy URL", async () => {
    configureR2();
    sendMock.mockResolvedValue({});

    const result = await uploadMarketplaceImage(
      42,
      Buffer.from("image"),
      "image/webp"
    );

    expect(clientConfigMock).toHaveBeenCalledWith({
      endpoint: "https://account-test.r2.example",
      region: "auto",
      credentials: {
        accessKeyId: "access-test",
        secretAccessKey: "secret-test",
      },
    });
    expect(result.key).toMatch(
      /^marketplace\/suppliers\/42\/[0-9a-f-]{36}\.webp$/
    );
    expect(result.url).toBe(`/marketplace-images/${result.key}`);
    expect(result.url).not.toContain("r2.example");
    const command = sendMock.mock.calls[0][0] as {
      input: Record<string, unknown>;
    };
    expect(command.input).toMatchObject({
      Bucket: "images-test",
      Key: result.key,
      Body: Buffer.from("image"),
      ContentType: "image/webp",
    });
  });

  it("fails safely when required R2 configuration is missing", async () => {
    await expect(
      uploadMarketplaceImage(42, Buffer.from("image"), "image/png")
    ).rejects.toThrow("Marketplace image storage is not configured.");
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("deletes only image keys belonging to the requested supplier", async () => {
    configureR2();
    sendMock.mockResolvedValue({});
    const key =
      "marketplace/suppliers/42/123e4567-e89b-42d3-a456-426614174000.jpg";

    await deleteMarketplaceImage(42, key);

    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        input: { Bucket: "images-test", Key: key },
      })
    );
    await expect(deleteMarketplaceImage(41, key)).rejects.toThrow(
      "Cannot delete an invalid marketplace image key."
    );
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it("stores receipt uploads privately with server-generated keys and sanitized names", async () => {
    configureR2();
    sendMock.mockResolvedValue({});
    const receipt = await uploadBankTransferReceipt(
      42,
      Buffer.from("%PDF-test"),
      "application/pdf",
      "../../receipt <script>.pdf",
    );

    expect(receipt.key).toMatch(
      /^marketplace\/bank-transfer-receipts\/42\/[0-9a-f-]{36}\.pdf$/,
    );
    expect(receipt.fileName).not.toContain("/");
    expect(receipt.fileName).not.toContain("<");
    const command = sendMock.mock.calls[0][0] as {
      input: Record<string, unknown>;
    };
    expect(command.input).toMatchObject({
      Bucket: "images-test",
      Key: receipt.key,
      Body: Buffer.from("%PDF-test"),
      ContentType: "application/pdf",
    });
    expect(command.input).not.toHaveProperty("ACL");
  });

  it("creates only short-lived signed receipt links for the private object key", async () => {
    configureR2();
    getSignedUrlMock.mockResolvedValue("https://storage.example/signed");
    const key =
      "marketplace/bank-transfer-receipts/42/123e4567-e89b-42d3-a456-426614174000.pdf";

    await expect(
      createBankTransferReceiptDownloadUrl(key, "receipt.pdf"),
    ).resolves.toBe("https://storage.example/signed");

    expect(getSignedUrlMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        input: expect.objectContaining({
          Bucket: "images-test",
          Key: key,
          ResponseCacheControl: "private, no-store",
        }),
      }),
      { expiresIn: 60 },
    );
    await expect(
      createBankTransferReceiptDownloadUrl(
        "marketplace-images/anything",
        "receipt.pdf",
      ),
    ).rejects.toThrow("Cannot read an invalid bank transfer receipt key.");
  });
});
