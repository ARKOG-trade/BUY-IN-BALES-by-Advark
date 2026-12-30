import { describe, expect, it } from "vitest";
import {
  calculateLogisticsFee,
  getOrderPayableAmount,
} from "./marketplaceLogistics";

describe("marketplace logistics fees", () => {
  it.each([
    ["Lagos", 1, "10000.00"],
    ["Lagos", 2, "15000.00"],
    ["Ogun", 1, "25000.00"],
    ["Ogun", 2, "30000.00"],
  ])("calculates %s delivery for %i bale(s)", (state, quantity, fee) => {
    expect(calculateLogisticsFee(state, quantity)).toBe(fee);
  });

  it("rejects a state outside the canonical Nigerian state list", () => {
    expect(() => calculateLogisticsFee("Atlantis", 1)).toThrow(
      "Delivery state is invalid.",
    );
  });

  it("keeps historical orders payable at the merchandise amount", () => {
    expect(getOrderPayableAmount("12500.00", undefined)).toBe("12500.00");
  });
});
