/**
 * Copilot's usage: the server's `checkQuota` answer, read and said.
 *
 * `checkQuota` (no params) is a request the server serves to any client
 * (registered beside `checkStatus` in 1.576.0's `main.js`; its README does
 * not list it). It answers from the signed-in session's entitlement at
 * GitHub, and fails ("Not signed in") while signed out. Its answer:
 *
 * - `chat`, `completions`, `premiumInteractions`: each `{ percentRemaining,
 *   unlimited, overagePermitted }`, and on a plan billed by tokens also
 *   `entitlement`, `quotaRemaining`, `creditsUsed`, `overageCount`;
 * - `resetDate` (empty when there is none), `resetDateUtc` (optional),
 *   `copilotPlan` (`free`, `individual`, …; absent when GitHub gives none).
 *
 * A snapshot without its three fields, or a field of another type, is
 * refused (said by the caller), never guessed at. What the server leaves
 * out is said as not given.
 */
import type { Json } from "@devhub/api";
import { objectOf } from "./status.js";

export interface QuotaSnapshot {
  readonly percentRemaining: number;
  readonly unlimited: boolean;
  readonly overagePermitted: boolean;
  /** A plan billed by tokens: what it is entitled to, and what is left. */
  readonly entitlement?: number;
  readonly quotaRemaining?: number;
}

export interface Quota {
  readonly plan: string | undefined;
  readonly completions: QuotaSnapshot;
  readonly chat: QuotaSnapshot;
  readonly premiumInteractions: QuotaSnapshot;
  /** As the server gives it; `undefined` when it gives none. */
  readonly resetDate: string | undefined;
}

/** The three kinds, in the order they are said, with their names. */
export const KINDS = [
  ["completions", "コード補完"],
  ["chat", "チャット"],
  ["premiumInteractions", "プレミアムリクエスト"],
] as const;

function optionalNumber(
  one: { readonly [key: string]: Json },
  key: string,
  what: string,
): number | undefined {
  const value = one[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error(`${what}'s ${key} is not a number`);
  return value;
}

function snapshot(value: Json | undefined, what: string): QuotaSnapshot {
  const one = objectOf(value);
  if (one === undefined) throw new Error(`checkQuota gave no ${what}`);
  const percent = one["percentRemaining"];
  if (typeof percent !== "number" || !Number.isFinite(percent))
    throw new Error(`checkQuota's ${what} has no percentRemaining`);
  if (typeof one["unlimited"] !== "boolean")
    throw new Error(`checkQuota's ${what} does not say whether it is unlimited`);
  if (typeof one["overagePermitted"] !== "boolean")
    throw new Error(
      `checkQuota's ${what} does not say whether overage is permitted`,
    );
  const entitlement = optionalNumber(one, "entitlement", `checkQuota's ${what}`);
  const quotaRemaining = optionalNumber(
    one,
    "quotaRemaining",
    `checkQuota's ${what}`,
  );
  return {
    percentRemaining: percent,
    unlimited: one["unlimited"],
    overagePermitted: one["overagePermitted"],
    ...(entitlement === undefined ? {} : { entitlement }),
    ...(quotaRemaining === undefined ? {} : { quotaRemaining }),
  };
}

function optionalText(
  one: { readonly [key: string]: Json },
  key: string,
): string | undefined {
  const value = one[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string")
    throw new Error(`checkQuota's ${key} is not text`);
  return value.trim() === "" ? undefined : value;
}

/** `checkQuota`'s answer. */
export function readQuota(answer: Json): Quota {
  const one = objectOf(answer);
  if (one === undefined) throw new Error("checkQuota answered no object");
  return {
    plan: optionalText(one, "copilotPlan"),
    completions: snapshot(one["completions"], "completions"),
    chat: snapshot(one["chat"], "chat"),
    premiumInteractions: snapshot(
      one["premiumInteractions"],
      "premiumInteractions",
    ),
    resetDate: optionalText(one, "resetDate") ?? optionalText(one, "resetDateUtc"),
  };
}

/** The share used, 0 to 1 (`undefined` for an unlimited one). */
export function usedShare(one: QuotaSnapshot): number | undefined {
  if (one.unlimited) return undefined;
  return Math.min(1, Math.max(0, (100 - one.percentRemaining) / 100));
}

/** One kind's usage in words: `12% 使用（残り 880 / 1000）`, `無制限`. */
export function usageText(one: QuotaSnapshot): string {
  const used = usedShare(one);
  if (used === undefined) return "無制限";
  const left =
    one.entitlement !== undefined && one.quotaRemaining !== undefined
      ? `（残り ${String(one.quotaRemaining)} / ${String(one.entitlement)}）`
      : "";
  return `${String(Math.round(used * 100))}% 使用${left}${one.overagePermitted ? "、超過分も使えます" : ""}`;
}

/** The usage as lines: the plan, each kind, the reset date. */
export function quotaLines(quota: Quota): string[] {
  return [
    `プラン: ${planName(quota.plan) ?? "不明"}`,
    ...KINDS.map(([key, name]) => `${name}: ${usageText(quota[key])}`),
    `リセット: ${quota.resetDate ?? "不明"}`,
  ];
}

/** The names GitHub gives its plans, by `copilotPlan`, as VS Code's Copilot says them. */
const PLAN_NAMES: Readonly<Record<string, string>> = {
  free: "Copilot Free",
  individual: "Copilot Pro",
  individual_pro: "Copilot Pro+",
  business: "Copilot Business",
  enterprise: "Copilot Enterprise",
  edu: "Copilot Pro (Education)",
};

/** A plan by its name (`Copilot Free`); one this does not know, as `Copilot <plan>`. */
export function planName(plan: string | undefined): string | undefined {
  if (plan === undefined) return undefined;
  return PLAN_NAMES[plan] ?? `Copilot ${plan}`;
}

/**
 * What is known of the usage: nothing to say (the server not running),
 * signed out (the server has none to give), being asked (with what was last
 * known, which stands meanwhile), known, or the reason it could not be had.
 */
export type Usage =
  | { readonly kind: "none" }
  | { readonly kind: "signedOut" }
  | { readonly kind: "asking"; readonly last?: Quota }
  | { readonly kind: "known"; readonly quota: Quota }
  /** `said`: the server's own words, when it was the server that refused. */
  | { readonly kind: "failed"; readonly said?: string };

/** The usage as last known, while it is asked again too. */
export function knownQuota(usage: Usage): Quota | undefined {
  switch (usage.kind) {
    case "known":
      return usage.quota;
    case "asking":
      return usage.last;
    default:
      return undefined;
  }
}
