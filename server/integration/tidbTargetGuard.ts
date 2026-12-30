export function assertTidbDevelopmentTarget(): void {
  const allowedHost = "gateway01.eu-central-1.prod.aws.tidbcloud.com";
  const allowedDatabasePath = "/test";
  const allowedUsername = "32V1Ak1yGZzHHSw.bib_test_ci";
  const allowedPort = "4000";
  const confirmationValue = "YES_I_CONFIRM_DEVELOPMENT_TIDB";

  const targetUrl = process.env.BIB_TIDB_DEV_DATABASE_URL;
  const confirmation = process.env.BIB_TIDB_CONFIRM_DEVELOPMENT;

  if (!targetUrl) {
    throw new Error("Set BIB_TIDB_DEV_DATABASE_URL to run this integration test.");
  }

  if (confirmation !== confirmationValue) {
    throw new Error(
      "Set BIB_TIDB_CONFIRM_DEVELOPMENT=YES_I_CONFIRM_DEVELOPMENT_TIDB to explicitly opt in.",
    );
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(targetUrl);
  } catch {
    throw new Error("BIB_TIDB_DEV_DATABASE_URL is not a valid database URL.");
  }

  if (
    parsedUrl.protocol !== "mysql:" ||
    parsedUrl.hostname !== allowedHost
  ) {
    throw new Error(
      "Safety stop: TiDB integration tests permit only the fixed development host.",
    );
  }

  if (parsedUrl.port !== allowedPort) {
    throw new Error(
      "Safety stop: TiDB integration tests permit only port 4000.",
    );
  }

  if (parsedUrl.pathname !== allowedDatabasePath) {
    throw new Error(
      "Safety stop: TiDB integration tests permit only the /test database.",
    );
  }

  if (parsedUrl.username !== allowedUsername) {
    throw new Error(
      "Safety stop: TiDB integration tests permit only the fixed test username.",
    );
  }

  if (!parsedUrl.password) {
    throw new Error(
      "Safety stop: BIB_TIDB_DEV_DATABASE_URL must include a non-empty password.",
    );
  }

  if (parsedUrl.search !== "" || parsedUrl.hash !== "") {
    throw new Error(
      "Safety stop: TiDB integration-test database URLs cannot include query parameters or fragments.",
    );
  }

  process.env.DATABASE_URL = targetUrl;
}

