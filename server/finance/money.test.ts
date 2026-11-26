import { describe, expect, it } from "vitest";
import {
  addMoney,
  fromMinorUnits,
  getCurrencyMinorUnits,
  subtractMoney,
  toMinorUnits,
} from "./money";

describe("currency minor units", () => {
  it.each([
    ["NGN", "123.45", 12345n],
    ["GBP", "12.34", 1234n],
    ["USD", "0.09", 9n],
  ] as const)("converts %s amounts with two decimal places", (
    currency,
    amount,
    expected,
  ) => {
    expect(getCurrencyMinorUnits(currency)).toBe(2);
    expect(toMinorUnits(amount, currency)).toBe(expected);
    expect(fromMinorUnits(expected, currency)).toBe(amount);
  });

  it("converts JPY amounts without fractional units", () => {
    expect(getCurrencyMinorUnits("JPY")).toBe(0);
    expect(toMinorUnits("12345", "JPY")).toBe(12345n);
    expect(fromMinorUnits(12345n, "JPY")).toBe("12345");
  });
});

describe("money arithmetic", () => {
  it("adds and subtracts amounts exactly", () => {
    expect(addMoney("9999999999999999.98", "0.01", "USD")).toBe(
      "9999999999999999.99",
    );
    expect(subtractMoney("1000000000000000.03", "0.04", "GBP")).toBe(
      "999999999999999.99",
    );
  });

  it("rejects subtraction that would produce a negative amount", () => {
    expect(() => subtractMoney("1.00", "1.01", "NGN")).toThrow(
      "Amount cannot be negative",
    );
  });
});

describe("money validation", () => {
  it.each(["", "abc", "1.", ".1", "1e2", " 1.00", "-0.00"])(
    "rejects malformed or negative amount %j",
    amount => {
      expect(() => toMinorUnits(amount, "USD")).toThrow();
    },
  );

  it("rejects excess decimal places for the selected currency", () => {
    expect(() => toMinorUnits("1.001", "USD")).toThrow(
      "at most 2 decimal places",
    );
    expect(() => toMinorUnits("1.0", "JPY")).toThrow(
      "at most 0 decimal places",
    );
  });

  it("rejects unsupported currencies", () => {
    expect(() => getCurrencyMinorUnits("CAD")).toThrow("Unsupported currency");
    expect(() => toMinorUnits("1.00", "EUR")).toThrow("Unsupported currency");
    expect(() => fromMinorUnits(100n, "AUD")).toThrow("Unsupported currency");
  });

  it("rejects values outside the supported decimal storage range", () => {
    expect(() => toMinorUnits("10000000000000000.00", "USD")).toThrow(
      "supported decimal storage range",
    );
    expect(() => fromMinorUnits(1000000000000000000n, "USD")).toThrow(
      "supported decimal storage range",
    );
  });

  it("preserves large values without floating-point precision loss", () => {
    const amount = "9007199254740991.23";
    const minorUnits = 900719925474099123n;

    expect(toMinorUnits(amount, "NGN")).toBe(minorUnits);
    expect(fromMinorUnits(minorUnits, "NGN")).toBe(amount);
    expect(addMoney(amount, "0.02", "NGN")).toBe("9007199254740991.25");
  });
});
