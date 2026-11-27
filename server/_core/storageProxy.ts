import type { Express } from "express";
import { getMarketplaceImage } from "../r2Storage";

const MARKETPLACE_IMAGE_CONTENT_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

function isMissingR2Object(error: unknown) {
  if (typeof error !== "object" || error === null) return false;
  if (
    "name" in error &&
    (error.name === "NoSuchKey" || error.name === "NotFound")
  ) {
    return true;
  }
  return (
    "$metadata" in error &&
    typeof error.$metadata === "object" &&
    error.$metadata !== null &&
    "httpStatusCode" in error.$metadata &&
    error.$metadata.httpStatusCode === 404
  );
}

export function registerStorageProxy(app: Express) {
  app.get("/marketplace-images/*", async (req, res) => {
    const key = (req.params as Record<string, string>)[0];
    if (
      !key ||
      !/^marketplace\/suppliers\/[1-9]\d*\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:jpg|png|webp)$/i.test(
        key
      )
    ) {
      res.status(400).send("Invalid marketplace image key.");
      return;
    }

    try {
      const image = await getMarketplaceImage(key);
      if (!MARKETPLACE_IMAGE_CONTENT_TYPES.has(image.contentType)) {
        res.status(415).send("Unsupported marketplace image content type.");
        return;
      }
      res
        .set("Content-Type", image.contentType)
        .set("Cache-Control", "public, max-age=31536000, immutable")
        .set("X-Content-Type-Options", "nosniff");
      image.body.on("error", error => {
        console.error(
          "[StorageProxy] marketplace image stream failed:",
          error instanceof Error ? error.name : "UnknownError"
        );
        if (!res.headersSent) {
          res.status(500).send("Unable to retrieve marketplace image.");
        } else {
          res.destroy(error);
        }
      });
      image.body.pipe(res);
    } catch (error) {
      if (isMissingR2Object(error)) {
        res.status(404).send("Marketplace image not found.");
        return;
      }
      console.error(
        "[StorageProxy] marketplace image retrieval failed:",
        error instanceof Error ? error.name : "UnknownError"
      );
      res.status(500).send("Unable to retrieve marketplace image.");
    }
  });

}
