import { describe, it, expect, vi } from "vitest";
import {
  Account,
  Asset,
  BASE_FEE,
  Contract,
  FeeBumpTransaction,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { AppError } from "@/lib/errors";
import {
  MAX_SPONSORED_FEE_STROOPS,
  buildSponsoredFeeBumpTx,
  ensureAccountActivated,
  validateSponsoredInnerTx,
} from "@/lib/stellar-sponsor";

const ALLOWED_CONTRACT_ID =
  "CDUWNR6CI52US5GRPEXCXF7NHNN2LGAIXGLWRUJIUVKPKQD456NFSXXC";
const OTHER_CONTRACT_ID =
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

function expectSponsorRejected(fn: () => unknown) {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(AppError);
  expect((caught as AppError).code).toBe("SPONSOR_REJECTED");
}

describe("validateSponsoredInnerTx & buildSponsoredFeeBumpTx (Review Focus #1)", () => {
  it("rejects inner tx whose source != caller's Privy Stellar address", () => {
    const caller = Keypair.random();
    const attacker = Keypair.random();
    const dest = Keypair.random();

    const tx = new TransactionBuilder(new Account(attacker.publicKey(), "1"), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: dest.publicKey(),
          asset: Asset.native(),
          amount: "5.0000000",
        }),
      )
      .setTimeout(60)
      .build();
    tx.sign(attacker);

    expectSponsorRejected(() =>
      validateSponsoredInnerTx(
        tx.toXDR(),
        caller.publicKey(),
        ALLOWED_CONTRACT_ID,
      ),
    );
  });

  it("rejects inner tx with > 1 operation (e.g. bundled payment + accountMerge)", () => {
    const caller = Keypair.random();
    const dest = Keypair.random();

    const tx = new TransactionBuilder(new Account(caller.publicKey(), "1"), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: dest.publicKey(),
          asset: Asset.native(),
          amount: "1.0000000",
        }),
      )
      .addOperation(
        Operation.accountMerge({
          destination: dest.publicKey(),
        }),
      )
      .setTimeout(60)
      .build();
    tx.sign(caller);

    expectSponsorRejected(() =>
      validateSponsoredInnerTx(
        tx.toXDR(),
        caller.publicKey(),
        ALLOWED_CONTRACT_ID,
      ),
    );
  });

  it("rejects invokeHostFunction targeting an arbitrary contract ID != allowedContractId", () => {
    const caller = Keypair.random();
    const otherContract = new Contract(OTHER_CONTRACT_ID);

    const tx = new TransactionBuilder(new Account(caller.publicKey(), "1"), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(otherContract.call("get_stats"))
      .setTimeout(60)
      .build();
    tx.sign(caller);

    expectSponsorRejected(() =>
      validateSponsoredInnerTx(
        tx.toXDR(),
        caller.publicKey(),
        ALLOWED_CONTRACT_ID,
      ),
    );
  });

  it("rejects payment for a non-native asset", () => {
    const caller = Keypair.random();
    const issuer = Keypair.random();
    const dest = Keypair.random();
    const customAsset = new Asset("USDC", issuer.publicKey());

    const tx = new TransactionBuilder(new Account(caller.publicKey(), "1"), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: dest.publicKey(),
          asset: customAsset,
          amount: "10.0000000",
        }),
      )
      .setTimeout(60)
      .build();
    tx.sign(caller);

    expectSponsorRejected(() =>
      validateSponsoredInnerTx(
        tx.toXDR(),
        caller.publicKey(),
        ALLOWED_CONTRACT_ID,
      ),
    );
  });

  it("rejects payment with a foreign operation source override", () => {
    const caller = Keypair.random();
    const victim = Keypair.random();
    const dest = Keypair.random();

    const tx = new TransactionBuilder(new Account(caller.publicKey(), "1"), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          source: victim.publicKey(),
          destination: dest.publicKey(),
          asset: Asset.native(),
          amount: "5.0000000",
        }),
      )
      .setTimeout(60)
      .build();
    tx.sign(caller);

    expectSponsorRejected(() =>
      validateSponsoredInnerTx(
        tx.toXDR(),
        caller.publicKey(),
        ALLOWED_CONTRACT_ID,
      ),
    );
  });

  it("rejects inner tx with excessive fee (> 10_000_000 stroops / 1 XLM)", () => {
    const caller = Keypair.random();
    const dest = Keypair.random();

    const tx = new TransactionBuilder(new Account(caller.publicKey(), "1"), {
      fee: String(MAX_SPONSORED_FEE_STROOPS + 1),
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: dest.publicKey(),
          asset: Asset.native(),
          amount: "1.0000000",
        }),
      )
      .setTimeout(60)
      .build();
    tx.sign(caller);

    expectSponsorRejected(() =>
      validateSponsoredInnerTx(
        tx.toXDR(),
        caller.publicKey(),
        ALLOWED_CONTRACT_ID,
      ),
    );
  });

  it("rejects unsigned inner tx or inner tx with invalid signature", () => {
    const caller = Keypair.random();
    const impostor = Keypair.random();
    const dest = Keypair.random();

    const unsignedTx = new TransactionBuilder(
      new Account(caller.publicKey(), "1"),
      {
        fee: BASE_FEE,
        networkPassphrase: Networks.TESTNET,
      },
    )
      .addOperation(
        Operation.payment({
          destination: dest.publicKey(),
          asset: Asset.native(),
          amount: "1.0000000",
        }),
      )
      .setTimeout(60)
      .build();

    expectSponsorRejected(() =>
      validateSponsoredInnerTx(
        unsignedTx.toXDR(),
        caller.publicKey(),
        ALLOWED_CONTRACT_ID,
      ),
    );

    unsignedTx.sign(impostor);
    expectSponsorRejected(() =>
      validateSponsoredInnerTx(
        unsignedTx.toXDR(),
        caller.publicKey(),
        ALLOWED_CONTRACT_ID,
      ),
    );
  });

  it("rejects nested FeeBumpTransaction XDR", () => {
    const caller = Keypair.random();
    const sponsor = Keypair.random();
    const dest = Keypair.random();

    const inner = new TransactionBuilder(new Account(caller.publicKey(), "1"), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: dest.publicKey(),
          asset: Asset.native(),
          amount: "1.0000000",
        }),
      )
      .setTimeout(60)
      .build();
    inner.sign(caller);

    const feeBump = TransactionBuilder.buildFeeBumpTransaction(
      sponsor,
      "200000",
      inner,
      Networks.TESTNET,
    );
    feeBump.sign(sponsor);

    expectSponsorRejected(() =>
      validateSponsoredInnerTx(
        feeBump.toXDR(),
        caller.publicKey(),
        ALLOWED_CONTRACT_ID,
      ),
    );
  });

  it("accepts valid single native XLM payment signed by caller and wraps in sponsor FeeBumpTransaction", () => {
    const caller = Keypair.random();
    const sponsor = Keypair.random();
    const dest = Keypair.random();

    const inner = new TransactionBuilder(new Account(caller.publicKey(), "1"), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: dest.publicKey(),
          asset: Asset.native(),
          amount: "12.5000000",
        }),
      )
      .setTimeout(60)
      .build();
    inner.sign(caller);

    const validated = validateSponsoredInnerTx(
      inner.toXDR(),
      caller.publicKey(),
      ALLOWED_CONTRACT_ID,
    );
    expect(validated.kind).toBe("payment");
    expect(validated.innerTx.source).toBe(caller.publicKey());

    const feeBump = buildSponsoredFeeBumpTx(validated.innerTx, sponsor);
    expect(feeBump).toBeInstanceOf(FeeBumpTransaction);
    expect(feeBump.feeSource).toBe(sponsor.publicKey());
    expect(feeBump.signatures).toHaveLength(1);
    expect(
      sponsor.verify(feeBump.hash(), feeBump.signatures[0].signature.value),
    ).toBe(true);
  });

  it("accepts valid single invokeHostFunction targeting allowedContractId and wraps in sponsor FeeBumpTransaction", () => {
    const caller = Keypair.random();
    const sponsor = Keypair.random();
    const vaultContract = new Contract(ALLOWED_CONTRACT_ID);

    const inner = new TransactionBuilder(new Account(caller.publicKey(), "1"), {
      fee: "500000",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(vaultContract.call("get_stats"))
      .setTimeout(60)
      .build();
    inner.sign(caller);

    const validated = validateSponsoredInnerTx(
      inner.toXDR(),
      caller.publicKey(),
      ALLOWED_CONTRACT_ID,
    );
    expect(validated.kind).toBe("soroban");
    expect(validated.innerTx.source).toBe(caller.publicKey());

    const feeBump = buildSponsoredFeeBumpTx(validated.innerTx, sponsor);
    expect(feeBump).toBeInstanceOf(FeeBumpTransaction);
    expect(feeBump.feeSource).toBe(sponsor.publicKey());
    expect(
      sponsor.verify(feeBump.hash(), feeBump.signatures[0].signature.value),
    ).toBe(true);
  });
});

describe("ensureAccountActivated (Review Focus #3 — idempotent activation)", () => {
  it("skips Friendbot when Horizon account already exists (200)", async () => {
    const addr = Keypair.random().publicKey();
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      const s = String(url);
      if (s.includes("/accounts/")) {
        return new Response(
          JSON.stringify({
            balances: [{ asset_type: "native", balance: "9999.5000000" }],
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL: ${s}`);
    }) as unknown as typeof fetch;

    const result = await ensureAccountActivated(addr, { fetchImpl: mockFetch });
    expect(result).toEqual({
      activated: true,
      alreadyExisted: true,
      balanceXlm: 9999.5,
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("calls Friendbot on Horizon 404 and returns activated balance", async () => {
    const addr = Keypair.random().publicKey();
    let accountChecks = 0;
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      const s = String(url);
      if (s.includes("/accounts/")) {
        accountChecks += 1;
        if (accountChecks === 1) {
          return new Response("Not Found", { status: 404 });
        }
        return new Response(
          JSON.stringify({
            balances: [{ asset_type: "native", balance: "10000.0000000" }],
          }),
          { status: 200 },
        );
      }
      if (s.includes("friendbot.stellar.org")) {
        return new Response(JSON.stringify({ successful: true }), {
          status: 200,
        });
      }
      throw new Error(`Unexpected URL: ${s}`);
    }) as unknown as typeof fetch;

    const result = await ensureAccountActivated(addr, { fetchImpl: mockFetch });
    expect(result).toEqual({
      activated: true,
      alreadyExisted: false,
      balanceXlm: 10000,
    });
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it("treats Friendbot HTTP 400 createAccountAlreadyExist as idempotent success", async () => {
    const addr = Keypair.random().publicKey();
    let accountChecks = 0;
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      const s = String(url);
      if (s.includes("/accounts/")) {
        accountChecks += 1;
        if (accountChecks === 1) {
          return new Response("Not Found", { status: 404 });
        }
        return new Response(
          JSON.stringify({
            balances: [{ asset_type: "native", balance: "9950.2500000" }],
          }),
          { status: 200 },
        );
      }
      if (s.includes("friendbot.stellar.org")) {
        return new Response(
          JSON.stringify({
            title: "Transaction Failed",
            detail: "createAccountAlreadyExist",
          }),
          { status: 400 },
        );
      }
      throw new Error(`Unexpected URL: ${s}`);
    }) as unknown as typeof fetch;

    const result = await ensureAccountActivated(addr, { fetchImpl: mockFetch });
    expect(result).toEqual({
      activated: true,
      alreadyExisted: true,
      balanceXlm: 9950.25,
    });
  });
});
