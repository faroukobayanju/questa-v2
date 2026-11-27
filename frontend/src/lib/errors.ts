/**
 * QUESTA v2 — Unified Error Taxonomy (Stellar + Soroban + Privy + Agents)
 *
 * All errors thrown by chain/auth/verification/agent code must be AppError instances.
 * Never surface raw JS Error messages or stack traces to the UI — use toastMessage(err).
 */

// ── Error codes ───────────────────────────────────────────────────────────────

export type WalletErrorCode =
  | "WALLET_NOT_FOUND"       // Privy embedded Stellar wallet not yet provisioned
  | "USER_REJECTED"          // user cancelled signing prompt
  | "NO_ACCOUNT"             // Stellar account not yet activated on network
  | "WRONG_CHAIN";           // unexpected Stellar network passphrase

export type ChainErrorCode =
  | "TX_FAILED"              // Soroban/Horizon transaction failed
  | "TX_TIMEOUT"             // submitted ok, polling timed out — do NOT re-submit
  | "TX_AMBIGUOUS"           // broadcast returned no hash — state unknown
  | "INSUFFICIENT_FUNDS"     // insufficient XLM balance
  | "SEQUENCE_MISMATCH"      // tx_bad_seq — stale sequence number
  | "CONTRACT_ERROR"         // Soroban VaultError contract abort
  | "SPONSOR_REJECTED"       // Fee-Bump sponsor policy rejected transaction
  | "BROADCAST_FAILED"       // could not reach Stellar RPC / Horizon
  | "QUERY_FAILED";          // read query failed

export type AuthErrorCode =
  | "NOT_AUTHENTICATED"      // Privy session missing
  | "PRIVY_AUTH_FAILED"      // Privy JWT verification failed
  | "UNAUTHORIZED"           // authenticated, but not permitted for this action
  | "SESSION_EXPIRED";       // Privy auth token expired

export type VerificationErrorCode =
  | "CRITERIA_CHECK_FAILED"  // error while checking eligibility criteria
  | "TWITTER_FETCH_FAILED"   // could not fetch tweet via oEmbed / API
  | "REPO_UNREACHABLE"       // GitHub repository could not be fetched
  | "SSRF_BLOCKED"           // submitted URL targets private/loopback/link-local host
  | "INVALID_CHECKIN_CODE"   // IRL check-in code does not match campaign hash
  | "BALANCE_CHECK_FAILED";  // could not verify XLM balance

export type AgentErrorCode =
  | "LLM_MALFORMED_OUTPUT"   // LLM returned invalid JSON after retry
  | "LLM_CALL_FAILED"        // DeepSeek / Vision API unreachable
  | "AGENT_WALLET_MISSING"   // STELLAR_OPERATOR_SECRET / STELLAR_SPONSOR_SECRET missing
  | "AGENT_TX_FAILED"        // agent Soroban tx failed
  | "IDEMPOTENCY_CONFLICT"   // another instance already claimed this action
  | "SYBIL_DETECTED";        // submission flagged as sybil

export type AppErrorCode =
  | WalletErrorCode
  | ChainErrorCode
  | AuthErrorCode
  | VerificationErrorCode
  | AgentErrorCode;

// ── Soroban VaultError mapping (matches contracts/questa_vault/src/types.rs) ─

const VAULT_ERROR_MESSAGES: Record<number, { code: AppErrorCode; message: string }> = {
  1:  { code: "CONTRACT_ERROR",     message: "Vault contract is already initialized." },
  2:  { code: "CONTRACT_ERROR",     message: "Vault contract has not been initialized." },
  3:  { code: "CONTRACT_ERROR",     message: "Invalid amount — must be greater than zero." },
  4:  { code: "CONTRACT_ERROR",     message: "Invalid fee configuration." },
  5:  { code: "CONTRACT_ERROR",     message: "Campaign not found on-chain." },
  6:  { code: "CONTRACT_ERROR",     message: "Campaign is no longer active." },
  7:  { code: "CONTRACT_ERROR",     message: "Rewards for this campaign have already been distributed." },
  8:  { code: "UNAUTHORIZED",       message: "Only the campaign creator or operator can perform this action." },
  9:  { code: "CONTRACT_ERROR",     message: "Duplicate payout recipient detected." },
  10: { code: "INSUFFICIENT_FUNDS", message: "Total payouts exceed the campaign's escrowed XLM pool." },
};

// ── AppError class ────────────────────────────────────────────────────────────

export class AppError extends Error {
  readonly code: AppErrorCode;
  /** Actionable user-facing message — safe to display in UI */
  readonly userMessage: string;
  /** Whether a retry is appropriate */
  readonly retryable: boolean;
  /** Original error that caused this */
  readonly cause?: unknown;
  /** Extra structured context for logging */
  readonly context?: Record<string, unknown>;

  constructor(opts: {
    code: AppErrorCode;
    userMessage: string;
    retryable: boolean;
    cause?: unknown;
    context?: Record<string, unknown>;
  }) {
    super(opts.userMessage);
    this.name = "AppError";
    this.code = opts.code;
    this.userMessage = opts.userMessage;
    this.retryable = opts.retryable;
    this.cause = opts.cause;
    this.context = opts.context;
  }
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}

// ── Factory helpers ───────────────────────────────────────────────────────────

/** Parse a Stellar / Soroban / Privy error into a structured AppError. */
export function parseStellarError(
  err: unknown,
  context?: Record<string, unknown>,
): AppError {
  if (isAppError(err)) return err;

  const msg = err instanceof Error ? err.message : String(err);
  const lc = msg.toLowerCase();

  // Privy authentication & user-cancelled signing
  if (
    lc.includes("user rejected") ||
    lc.includes("user denied") ||
    lc.includes("user closed") ||
    lc.includes("cancelled")
  ) {
    return new AppError({
      code: "USER_REJECTED",
      userMessage: "Signing cancelled.",
      retryable: false,
      cause: err,
      context,
    });
  }

  if (
    lc.includes("privy") ||
    lc.includes("invalid auth token") ||
    lc.includes("jwt") ||
    lc.includes("token expired")
  ) {
    return new AppError({
      code: "PRIVY_AUTH_FAILED",
      userMessage: "Your session could not be verified. Please sign in again.",
      retryable: false,
      cause: err,
      context,
    });
  }

  // Soroban VaultError(#N) codes
  const contractMatch = msg.match(/Error\(Contract,\s*#(\d+)\)/i);
  if (contractMatch) {
    const errNum = Number(contractMatch[1]);
    const mapped = VAULT_ERROR_MESSAGES[errNum];
    if (mapped) {
      return new AppError({
        code: mapped.code,
        userMessage: mapped.message,
        retryable: false,
        cause: err,
        context: { ...context, vaultErrorCode: errNum },
      });
    }
    return new AppError({
      code: "CONTRACT_ERROR",
      userMessage: `Smart contract rejected the request (error #${errNum}).`,
      retryable: false,
      cause: err,
      context: { ...context, vaultErrorCode: errNum },
    });
  }

  // Stellar account not funded / not found on Horizon or RPC
  if (
    lc.includes("account not found") ||
    lc.includes("tx_no_account") ||
    lc.includes("op_no_destination") ||
    (lc.includes("404") && lc.includes("account"))
  ) {
    return new AppError({
      code: "NO_ACCOUNT",
      userMessage: "Stellar account is not activated yet. Fund it with Testnet XLM first.",
      retryable: true,
      cause: err,
      context,
    });
  }

  // Insufficient XLM balance (Horizon / SAC / Soroban simulation)
  if (
    lc.includes("op_underfunded") ||
    lc.includes("tx_insufficient_balance") ||
    lc.includes("insufficient balance") ||
    lc.includes("insufficient funds") ||
    lc.includes("resulting balance is not within the allowed range")
  ) {
    return new AppError({
      code: "INSUFFICIENT_FUNDS",
      userMessage: "Insufficient XLM balance for this transaction.",
      retryable: false,
      cause: err,
      context,
    });
  }

  // Sequence number mismatch
  if (lc.includes("tx_bad_seq") || lc.includes("bad_seq") || lc.includes("sequence")) {
    return new AppError({
      code: "SEQUENCE_MISMATCH",
      userMessage: "Account sequence out of sync — please try again.",
      retryable: true,
      cause: err,
      context,
    });
  }

  // Timeouts (never auto-rebroadcast blindly)
  if (lc.includes("timeout") || lc.includes("timed out")) {
    return new AppError({
      code: "TX_TIMEOUT",
      userMessage: "Transaction confirmation timed out. Check Stellar Expert for your tx hash.",
      retryable: false,
      cause: err,
      context,
    });
  }

  // Generic tx failure
  if (lc.includes("tx_failed") || lc.includes("transaction failed") || lc.includes("hosterror")) {
    return new AppError({
      code: "TX_FAILED",
      userMessage: "Stellar transaction failed. Check your inputs and try again.",
      retryable: false,
      cause: err,
      context,
    });
  }

  return new AppError({
    code: "BROADCAST_FAILED",
    userMessage: "Could not reach Stellar network. Please try again.",
    retryable: true,
    cause: err,
    context,
  });
}

/** Parse a verification-path error into an AppError (fail-closed) */
export function parseVerificationError(
  err: unknown,
  context?: Record<string, unknown>,
): AppError {
  if (isAppError(err)) return err;
  const msg = err instanceof Error ? err.message : String(err);
  const lc = msg.toLowerCase();

  if (lc.includes("ssrf")) {
    return new AppError({
      code: "SSRF_BLOCKED",
      userMessage: "Submitted URL points to a restricted network address.",
      retryable: false,
      cause: err,
      context,
    });
  }
  if (lc.includes("twitter") || lc.includes("oembed") || lc.includes("tweet")) {
    return new AppError({
      code: "TWITTER_FETCH_FAILED",
      userMessage: "Could not fetch tweet for verification.",
      retryable: true,
      cause: err,
      context,
    });
  }
  if (lc.includes("github") || lc.includes("repo")) {
    return new AppError({
      code: "REPO_UNREACHABLE",
      userMessage: "Could not reach the submitted GitHub repository.",
      retryable: true,
      cause: err,
      context,
    });
  }
  if (lc.includes("checkin") || lc.includes("check-in")) {
    return new AppError({
      code: "INVALID_CHECKIN_CODE",
      userMessage: "Invalid IRL check-in code.",
      retryable: false,
      cause: err,
      context,
    });
  }
  if (lc.includes("balance") || lc.includes("xlm")) {
    return new AppError({
      code: "BALANCE_CHECK_FAILED",
      userMessage: "Could not verify XLM balance.",
      retryable: true,
      cause: err,
      context,
    });
  }
  return new AppError({
    code: "CRITERIA_CHECK_FAILED",
    userMessage: "Verification check failed — please try again.",
    retryable: true,
    cause: err,
    context,
  });
}

/** Parse an agent-path error into an AppError */
export function parseAgentError(
  err: unknown,
  context?: Record<string, unknown>,
): AppError {
  if (isAppError(err)) return err;
  const msg = err instanceof Error ? err.message : String(err);
  const lc = msg.toLowerCase();

  if (lc.includes("malformed") || lc.includes("invalid json") || lc.includes("parse")) {
    return new AppError({
      code: "LLM_MALFORMED_OUTPUT",
      userMessage: "AI agent produced an unexpected response. Retrying…",
      retryable: true,
      cause: err,
      context,
    });
  }
  return new AppError({
    code: "LLM_CALL_FAILED",
    userMessage: "AI agent is temporarily unavailable.",
    retryable: true,
    cause: err,
    context,
  });
}

// ── Code → friendly message map (for toastMessage) ────────────────────────────

const CODE_MESSAGES: Partial<Record<AppErrorCode, string>> = {
  USER_REJECTED:         "Signing cancelled.",
  WALLET_NOT_FOUND:      "Embedded Stellar wallet is still being set up. Please retry in a moment.",
  NO_ACCOUNT:            "Stellar account is not activated yet. Fund it with Testnet XLM in Profile.",
  WRONG_CHAIN:           "Wrong Stellar network configured.",
  INSUFFICIENT_FUNDS:    "Insufficient XLM balance.",
  TX_FAILED:             "Stellar transaction failed on-chain.",
  TX_TIMEOUT:            "Transaction is still pending — check Stellar Expert.",
  TX_AMBIGUOUS:          "Transaction status unknown — check Stellar Expert before retrying.",
  SEQUENCE_MISMATCH:     "Account sequence error. Please try again.",
  CONTRACT_ERROR:        "Vault contract rejected the request.",
  SPONSOR_REJECTED:      "Fee-Bump sponsor rejected this transaction.",
  BROADCAST_FAILED:      "Could not reach the Stellar network. Please try again.",
  QUERY_FAILED:          "Failed to read Stellar chain data.",
  NOT_AUTHENTICATED:     "Please sign in first.",
  PRIVY_AUTH_FAILED:     "Session verification failed. Please sign in again.",
  UNAUTHORIZED:          "You are not authorized to perform this action.",
  SESSION_EXPIRED:       "Your session expired. Please sign in again.",
  CRITERIA_CHECK_FAILED: "Eligibility check failed.",
  TWITTER_FETCH_FAILED:  "Could not verify your tweet.",
  REPO_UNREACHABLE:      "Could not fetch your GitHub repository.",
  SSRF_BLOCKED:          "That URL cannot be accessed for security reasons.",
  INVALID_CHECKIN_CODE:  "Invalid IRL check-in code.",
  BALANCE_CHECK_FAILED:  "Could not verify your XLM balance.",
  LLM_MALFORMED_OUTPUT:  "AI response was malformed.",
  LLM_CALL_FAILED:       "AI agent is unavailable.",
  AGENT_WALLET_MISSING:  "Stellar operator key not configured (server config error).",
  AGENT_TX_FAILED:       "Agent Soroban transaction failed on-chain.",
  IDEMPOTENCY_CONFLICT:  "This action is already being processed.",
  SYBIL_DETECTED:        "This submission was flagged as suspicious.",
};

/**
 * Map an unknown error to a user-friendly message.
 * Call this in catch blocks before passing to toast.error().
 */
export function toastMessage(err: unknown): string {
  if (isAppError(err)) {
    return (
      err.userMessage ||
      CODE_MESSAGES[err.code] ||
      "Something went wrong. Please try again."
    );
  }
  if (err instanceof Error) {
    // Never surface stack traces or SDK internals
    const msg = err.message;
    if (msg.length < 200 && !msg.includes("at ") && !msg.includes("Error:")) {
      return msg;
    }
  }
  return "Something went wrong. Please try again.";
}

/** Short alias — same as toastMessage */
export const toastError = toastMessage;
