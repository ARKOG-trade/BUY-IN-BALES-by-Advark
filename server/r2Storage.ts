import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { Readable } from "node:stream";
import { ENV } from "./_core/env";

function getR2Client() {
  if (
    !ENV.r2AccountId ||
    !ENV.r2Endpoint ||
    !ENV.r2BucketName ||
    !ENV.r2AccessKeyId ||
    !ENV.r2SecretAccessKey
  ) {
    throw new Error("Marketplace image storage is not configured.");
  }

  return {
    client: new S3Client({
      endpoint: ENV.r2Endpoint,
      region: "auto",
      credentials: {
        accessKeyId: ENV.r2AccessKeyId,
        secretAccessKey: ENV.r2SecretAccessKey,
      },
    }),
    bucket: ENV.r2BucketName,
  };
}

function imageExtension(contentType: string) {
  if (contentType === "image/jpeg") return "jpg";
  if (contentType === "image/png") return "png";
  if (contentType === "image/webp") return "webp";
  throw new Error("Unsupported marketplace image content type.");
}

export async function uploadMarketplaceImage(
  supplierId: number,
  body: Buffer,
  contentType: string
): Promise<{ key: string; url: string }> {
  const { client, bucket } = getR2Client();
  const key = `marketplace/suppliers/${supplierId}/${crypto.randomUUID()}.${imageExtension(contentType)}`;
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
    })
  );
  return { key, url: `/marketplace-images/${key}` };
}

export async function getMarketplaceImage(key: string): Promise<{
  body: Readable;
  contentType: string;
}> {
  const { client, bucket } = getR2Client();
  const response = await client.send(
    new GetObjectCommand({ Bucket: bucket, Key: key })
  );
  if (!(response.Body instanceof Readable)) {
    throw new Error("Marketplace image response did not contain a readable body.");
  }
  return {
    body: response.Body,
    contentType: response.ContentType ?? "application/octet-stream",
  };
}

export async function deleteMarketplaceImage(
  supplierId: number,
  key: string
) {
  const expectedKey = new RegExp(
    `^marketplace/suppliers/${supplierId}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\.(?:jpg|png|webp)$`,
    "i"
  );
  if (
    !Number.isSafeInteger(supplierId) ||
    supplierId <= 0 ||
    !expectedKey.test(key)
  ) {
    throw new Error("Cannot delete an invalid marketplace image key.");
  }
  const { client, bucket } = getR2Client();
  await client.send(
    new DeleteObjectCommand({
      Bucket: bucket,
      Key: key,
    })
  );
}
