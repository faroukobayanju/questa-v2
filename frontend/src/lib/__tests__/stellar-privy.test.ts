import { describe, it, expect } from "vitest";
import {
  Account,
  Asset,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import {
  xlmToStroops,
  stroopsToXlm,
  stellarTxUrl,
  stellarAccountUrl,
} from "@/lib/stellar";
import {
  attachPrivySignature,
  extractStellarWallet,
} from "@/lib/privy-stellar";

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

describe("xlmToStroops / stroopsToXlm", () => {
  it("converts exact XLM amounts to stroops without floating-point drift", () => {
    expect(xlmToStroops("12.5")).toBe(BigInt(125_000_000));
    expect(xlmToStroops(12.5)).toBe(BigInt(125_000_000));
    expect(xlmToStroops("0")).toBe(BigInt(0));
    expect(xlmToStroops("0.0000001")).toBe(BigInt(1));
    expect(xlmToStroops("123456.7890123")).toBe(BigInt("1234567890123"));
  });

  it("converts stroops back to XLM", () => {
    expect(stroopsToXlm(BigInt(125_000_000))).toBe(12.5);
    expect(stroopsToXlm("125000000")).toBe(12.5);
    expect(stroopsToXlm(125_000_000)).toBe(12.5);
    expect(stroopsToXlm(BigInt(0))).toBe(0);
  });

  it("rejects negative, NaN, and non-numeric inputs", () => {
    expect(() => xlmToStroops("-1")).toThrow();
    expect(() => xlmToStroops(-5)).toThrow();
    expect(() => xlmToStroops(Number.NaN)).toThrow();
    expect(() => xlmToStroops(Number.POSITIVE_INFINITY)).toThrow();
    expect(() => xlmToStroops("abc")).toThrow();
    expect(() => xlmToStroops("")).toThrow();
    expect(() => xlmToStroops("1.12345678")).toThrow();

    expect(() => stroopsToXlm(BigInt(-1))).toThrow();
    expect(() => stroopsToXlm(-100)).toThrow();
    expect(() => stroopsToXlm(Number.NaN)).toThrow();
    expect(() => stroopsToXlm("not-a-number")).toThrow();
  });
});

describe("attachPrivySignature (Ed25519 XDR round-trip)", () => {
  function buildTestPaymentTx(sourcePublicKey: string, destPublicKey: string) {
    const account = new Account(sourcePublicKey, "100");
    return new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: destPublicKey,
          asset: Asset.native(),
          amount: "12.5000000",
        }),
      )
      .setTimeout(60)
      .build();
  }

  it.each(["0x-prefixed", "bare"] as const)(
    "attaches a valid Ed25519 DecoratedSignature for %s hex signature",
    (mode) => {
      const kp = Keypair.random();
      const dest = Keypair.random();
      const tx = buildTestPaymentTx(kp.publicKey(), dest.publicKey());

      const rawSig = kp.sign(tx.hash());
      const bareHex = toHex(rawSig);
      const sigHex = mode === "0x-prefixed" ? `0x${bareHex}` : bareHex;

      const signedXdr = attachPrivySignature(tx.toXDR(), kp.publicKey(), sigHex);
      const parsed = TransactionBuilder.fromXDR(signedXdr, Networks.TESTNET);

      expect(parsed.signatures).toHaveLength(1);

      const expectedHint = new Uint8Array(
        StrKey.decodeEd25519PublicKey(kp.publicKey()).subarray(-4),
      );
      expect(new Uint8Array(parsed.signatures[0].hint.value)).toEqual(
        expectedHint,
      );

      expect(
        kp.verify(parsed.hash(), parsed.signatures[0].signature.value),
      ).toBe(true);
    },
  );

  it("rejects malformed signature length or invalid public key", () => {
    const kp = Keypair.random();
    const tx = buildTestPaymentTx(kp.publicKey(), kp.publicKey());

    expect(() =>
      attachPrivySignature(tx.toXDR(), kp.publicKey(), "0xdeadbeef"),
    ).toThrow();
    expect(() =>
      attachPrivySignature(tx.toXDR(), "INVALID_KEY", "0x" + "ab".repeat(64)),
    ).toThrow();
  });
});

describe("extractStellarWallet", () => {
  it("extracts the Stellar embedded wallet and ignores EVM/Solana accounts", () => {
    const stellarKey = Keypair.random().publicKey();
    const linkedAccounts = [
      { type: "email", address: "builder@questa.app" },
      { type: "wallet", chainType: "ethereum", address: "0x1234567890abcdef" },
      {
        type: "wallet",
        chainType: "solana",
        address: "7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV",
      },
      {
        type: "wallet",
        chainType: "stellar",
        address: stellarKey,
        id: "wallet_stellar_01",
      },
    ];

    expect(extractStellarWallet(linkedAccounts)).toEqual({
      address: stellarKey,
      walletId: "wallet_stellar_01",
    });
  });

  it("supports snake_case chain_type from Privy server payloads", () => {
    const stellarKey = Keypair.random().publicKey();
    const linkedAccounts = [
      {
        type: "wallet",
        chain_type: "stellar",
        address: stellarKey,
      },
    ];

    expect(extractStellarWallet(linkedAccounts)).toEqual({
      address: stellarKey,
    });
  });

  it("returns null when no Stellar wallet is linked", () => {
    expect(
      extractStellarWallet([
        { type: "wallet", chainType: "ethereum", address: "0xabc" },
      ]),
    ).toBeNull();
    expect(extractStellarWallet([])).toBeNull();
  });
});

describe("stellarTxUrl / stellarAccountUrl", () => {
  it("builds Stellar Expert Testnet explorer URLs", () => {
    const hash = "a".repeat(64);
    const addr = Keypair.random().publicKey();

    expect(stellarTxUrl(hash)).toBe(
      `https://stellar.expert/explorer/testnet/tx/${hash}`,
    );
    expect(stellarAccountUrl(addr)).toBe(
      `https://stellar.expert/explorer/testnet/account/${addr}`,
    );
  });
});
