// Platform values are read at use time. See the Webdev service/authentication skills.
export const ENV = {
  get databaseUrl() { return process.env.DATABASE_URL ?? ""; },
  // Preserve the legacy hint when supplied; otherwise roles remain application data.
  get ownerOpenId() { return process.env.OWNER_OPEN_ID ?? ""; },
  get isProduction() { return process.env.NODE_ENV === "production"; },
  get r2AccountId() { return process.env.R2_ACCOUNT_ID ?? ""; },
  get r2Endpoint() { return process.env.R2_ENDPOINT ?? ""; },
  get r2BucketName() { return process.env.R2_BUCKET_NAME ?? ""; },
  get r2AccessKeyId() { return process.env.R2_ACCESS_KEY_ID ?? ""; },
  get r2SecretAccessKey() { return process.env.R2_SECRET_ACCESS_KEY ?? ""; },
};
