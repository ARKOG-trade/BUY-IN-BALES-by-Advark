const currencyMetadata = {
  NGN: { minorUnits: 2 },
  GBP: { minorUnits: 2 },
  USD: { minorUnits: 2 },
  JPY: { minorUnits: 0 },
} as const;

type SupportedCurrency = keyof typeof currencyMetadata;

const MAX_INTEGER_DIGITS = 16;

function getCurrencyMetadata(currency: string) {
  if (!Object.prototype.hasOwnProperty.call(currencyMetadata, currency)) {
    throw new RangeError(`Unsupported currency: ${currency}`);
  }
  return currencyMetadata[currency as SupportedCurrency];
}

export function getCurrencyMinorUnits(currency: string): number {
  return getCurrencyMetadata(currency).minorUnits;
}

function getMaximumMinorUnits(minorUnits: number): bigint {
  return 10n ** BigInt(MAX_INTEGER_DIGITS + minorUnits) - 1n;
}

export function toMinorUnits(amount: string, currency: string): bigint {
  const minorUnits = getCurrencyMinorUnits(currency);
  if (typeof amount !== "string") {
    throw new TypeError("Amount must be a decimal string");
  }

  const match = /^(\d+)(?:\.(\d+))?$/.exec(amount);
  if (!match) {
    throw new TypeError(`Invalid decimal amount: ${amount}`);
  }

  const wholePart = match[1];
  if (wholePart === undefined) {
    throw new TypeError(`Invalid decimal amount: ${amount}`);
  }
  const fractionalPart = match[2] ?? "";
  if (fractionalPart.length > minorUnits) {
    throw new RangeError(
      `${currency} amounts support at most ${minorUnits} decimal places`,
    );
  }

  const normalizedWholePart = wholePart.replace(/^0+(?=\d)/, "");
  if (normalizedWholePart.length > MAX_INTEGER_DIGITS) {
    throw new RangeError("Amount exceeds the supported decimal storage range");
  }

  const factor = 10n ** BigInt(minorUnits);
  const fractionalMinorUnits = BigInt(
    fractionalPart.padEnd(minorUnits, "0") || "0",
  );
  const result = BigInt(normalizedWholePart) * factor + fractionalMinorUnits;
  if (result > getMaximumMinorUnits(minorUnits)) {
    throw new RangeError("Amount exceeds the supported decimal storage range");
  }
  return result;
}

export function fromMinorUnits(minorUnits: bigint, currency: string): string {
  const currencyScale = getCurrencyMinorUnits(currency);
  if (typeof minorUnits !== "bigint") {
    throw new TypeError("Minor units must be a bigint");
  }
  if (minorUnits < 0n) {
    throw new RangeError("Amount cannot be negative");
  }
  if (minorUnits > getMaximumMinorUnits(currencyScale)) {
    throw new RangeError("Amount exceeds the supported decimal storage range");
  }

  const factor = 10n ** BigInt(currencyScale);
  const wholePart = minorUnits / factor;
  if (currencyScale === 0) {
    return wholePart.toString();
  }
  const fractionalPart = (minorUnits % factor)
    .toString()
    .padStart(currencyScale, "0");
  return `${wholePart}.${fractionalPart}`;
}

export function addMoney(a: string, b: string, currency: string): string {
  return fromMinorUnits(
    toMinorUnits(a, currency) + toMinorUnits(b, currency),
    currency,
  );
}

export function subtractMoney(
  a: string,
  b: string,
  currency: string,
): string {
  return fromMinorUnits(
    toMinorUnits(a, currency) - toMinorUnits(b, currency),
    currency,
  );
}
