import { PassThrough, Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getMarketplaceImageMock } = vi.hoisted(() => ({
  getMarketplaceImageMock: vi.fn(),
}));

vi.mock("../r2Storage", () => ({
  getMarketplaceImage: getMarketplaceImageMock,
}));

import { registerStorageProxy } from "./storageProxy";

beforeEach(() => {
  vi.clearAllMocks();
});

function createProxyHandler() {
  let handler: ((req: unknown, res: unknown) => Promise<void>) | undefined;
  const app = {
    get: (path: string, callback: typeof handler) => {
      if (path === "/marketplace-images/*") handler = callback;
    },
  };
  registerStorageProxy(app as never);
  if (!handler) throw new Error("Marketplace image route was not registered.");
  return handler;
}

function createResponse() {
  const response = new PassThrough() as PassThrough & {
    status: ReturnType<typeof vi.fn>;
    send: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
    headersSent: boolean;
  };
  response.status = vi.fn().mockReturnValue(response);
  response.send = vi.fn().mockReturnValue(response);
  response.set = vi.fn().mockReturnValue(response);
  response.headersSent = false;
  return response;
}

describe("marketplace image proxy", () => {
  it.each(["image/jpeg", "image/png", "image/webp"])(
    "streams an object with allowed content type %s",
    async contentType => {
      getMarketplaceImageMock.mockResolvedValue({
        body: Readable.from([Buffer.from("image-bytes")]),
        contentType,
      });
      const handler = createProxyHandler();
      const response = createResponse();
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(Buffer.from(chunk)));
      const responseEnded = new Promise<void>(resolve =>
        response.on("end", resolve)
      );

      await handler(
        {
          params: {
            0: "marketplace/suppliers/42/123e4567-e89b-42d3-a456-426614174000.png",
          },
        },
        response
      );
      await responseEnded;

      expect(getMarketplaceImageMock).toHaveBeenCalledWith(
        "marketplace/suppliers/42/123e4567-e89b-42d3-a456-426614174000.png"
      );
      expect(response.set).toHaveBeenCalledWith("Content-Type", contentType);
      expect(response.set).toHaveBeenCalledWith(
        "Cache-Control",
        "public, max-age=31536000, immutable"
      );
      expect(Buffer.concat(chunks).toString()).toBe("image-bytes");
    }
  );

  it.each(["text/html", undefined])(
    "rejects unsupported content type %s without piping the object body",
    async contentType => {
      const body = Readable.from([Buffer.from("must-not-be-sent")]);
      const pipeSpy = vi.spyOn(body, "pipe");
      getMarketplaceImageMock.mockResolvedValue({ body, contentType });
      const handler = createProxyHandler();
      const response = createResponse();

      await handler(
        {
          params: {
            0: "marketplace/suppliers/42/123e4567-e89b-42d3-a456-426614174000.png",
          },
        },
        response
      );

      expect(response.status).toHaveBeenCalledWith(415);
      expect(response.send).toHaveBeenCalledWith(
        "Unsupported marketplace image content type."
      );
      expect(pipeSpy).not.toHaveBeenCalled();
      expect(response.set).not.toHaveBeenCalled();
    }
  );

  it("rejects traversal keys before making an R2 request", async () => {
    const handler = createProxyHandler();
    const response = createResponse();

    await handler(
      { params: { 0: "marketplace/suppliers/../secret.png" } },
      response
    );

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.send).toHaveBeenCalledWith(
      "Invalid marketplace image key."
    );
    expect(getMarketplaceImageMock).not.toHaveBeenCalled();
  });

  it("returns 404 for missing R2 objects and safe 500 messages otherwise", async () => {
    const handler = createProxyHandler();
    const missingResponse = createResponse();
    getMarketplaceImageMock.mockRejectedValueOnce({ name: "NoSuchKey" });
    await handler(
      {
        params: {
          0: "marketplace/suppliers/42/123e4567-e89b-42d3-a456-426614174000.jpg",
        },
      },
      missingResponse
    );
    expect(missingResponse.status).toHaveBeenCalledWith(404);
    expect(missingResponse.send).toHaveBeenCalledWith(
      "Marketplace image not found."
    );

    const errorResponse = createResponse();
    getMarketplaceImageMock.mockRejectedValueOnce(
      new Error("sensitive backend details")
    );
    await handler(
      {
        params: {
          0: "marketplace/suppliers/42/123e4567-e89b-42d3-a456-426614174000.jpg",
        },
      },
      errorResponse
    );
    expect(errorResponse.status).toHaveBeenCalledWith(500);
    expect(errorResponse.send).toHaveBeenCalledWith(
      "Unable to retrieve marketplace image."
    );
  });
});
