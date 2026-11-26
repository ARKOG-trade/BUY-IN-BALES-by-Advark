import { beforeEach, describe, expect, it, vi } from "vitest";

const { clientConfigMock, sendMock } = vi.hoisted(() => ({
  clientConfigMock: vi.fn(),
  sendMock: vi.fn(),
}));

vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class {
    constructor(config: unknown) {
      clientConfigMock(config);
    }

    send = sendMock;
  },
  PutObjectCommand: class {
    constructor(readonly input: unknown) {}
  },
  GetObjectCommand: class {
    constructor(readonly input: unknown) {}
  },
}));

import { uploadMarketplaceImage } from "./r2Storage";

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
});
