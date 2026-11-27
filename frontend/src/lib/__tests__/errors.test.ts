import { describe, expect, it } from "vitest";
import { AppError, parseStellarError, toastMessage } from "@/lib/errors";

describe("errors", () => {
  it("preserves specific VaultError messages through toastMessage", () => {
    expect(
      toastMessage(parseStellarError(new Error("HostError: Error(Contract, #5)"))),
    ).toBe("Campaign not found on-chain.");

    expect(
      toastMessage(parseStellarError(new Error("Error(Contract, #7)"))),
    ).toBe("Rewards for this campaign have already been distributed.");

    expect(
      toastMessage(parseStellarError(new Error("Error(Contract, #9)"))),
    ).toBe("Duplicate payout recipient detected.");

    expect(
      toastMessage(parseStellarError(new Error("Error(Contract, #10)"))),
    ).toBe("Total payouts exceed the campaign's escrowed XLM pool.");
  });

  it("falls back to CODE_MESSAGES when AppError.userMessage is empty", () => {
    const err = new AppError({
      code: "CONTRACT_ERROR",
      userMessage: "",
      retryable: false,
    });
    expect(toastMessage(err)).toBe("Vault contract rejected the request.");
  });
});
