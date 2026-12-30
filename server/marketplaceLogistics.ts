import { NIGERIAN_STATES } from "../shared/nigerianStates";
import { addMoney, fromMinorUnits } from "./finance/money";

const LOGISTICS_FEES_MINOR = {
  lagosSingleBale: 1_000_000n,
  lagosMultipleBales: 1_500_000n,
  outsideLagosSingleBale: 2_500_000n,
  outsideLagosMultipleBales: 3_000_000n,
} as const;

export function isNigerianState(state: string): boolean {
  return (NIGERIAN_STATES as readonly string[]).includes(state);
}

export function calculateLogisticsFee(
  deliveryState: string,
  totalBales: number,
): string {
  if (!isNigerianState(deliveryState)) {
    throw new Error("Delivery state is invalid.");
  }
  if (!Number.isSafeInteger(totalBales) || totalBales < 1) {
    throw new Error("The order must contain at least one bale.");
  }

  const isLagos = deliveryState === "Lagos";
  const feeMinor =
    isLagos
      ? totalBales === 1
        ? LOGISTICS_FEES_MINOR.lagosSingleBale
        : LOGISTICS_FEES_MINOR.lagosMultipleBales
      : totalBales === 1
        ? LOGISTICS_FEES_MINOR.outsideLagosSingleBale
        : LOGISTICS_FEES_MINOR.outsideLagosMultipleBales;

  return fromMinorUnits(feeMinor, "NGN");
}

export function getOrderPayableAmount(
  investmentAmount: string,
  logisticsFee: string | null | undefined,
): string {
  return addMoney(investmentAmount, logisticsFee ?? "0.00", "NGN");
}
