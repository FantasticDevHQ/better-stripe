import type { IntentScope } from "./intents.js";

/** Server-priced amount, or a provider price whose economics Stripe supplies. */
export type ServerPaymentEconomics =
  | { amount: number; currency: string; stripePriceId?: never }
  | { stripePriceId: string; amount?: never; currency?: never };

export type PreparePaymentIntentOptions = IntentScope &
  ServerPaymentEconomics & {
    receiptEmail?: string;
    /** Require a server confirmation after any browser authentication. */
    serverOnlyConfirmation?: boolean;
  };

/** Host-authorized selectors of a payment the component created. */
export type PaymentIntentOwnerOptions = {
  userId: string;
  paymentIntentId: string;
  /** When supplied, the V2 buyer account must belong to `userId` and match the payment. */
  customerAccount?: string;
};

type PaymentConfirmationDetails =
  | {
      /** `ctoken_…` from Stripe.js. Reuse the original ID for continuation. */
      confirmationTokenId: string;
      paymentMethodId?: never;
    }
  | {
      /** `pm_…` from Stripe.js Card Element. Only for manual confirmation. */
      paymentMethodId: string;
      confirmationTokenId?: never;
    };

export type ConfirmPaymentIntentOptions = PaymentIntentOwnerOptions &
  PaymentConfirmationDetails & {
    /** Continue a manual intent after Stripe.js has authenticated its attached card. */
    afterAuthentication?: boolean;
    /**
     * Charge a saved card while the customer is absent (`off_session: true` at
     * Stripe). Obtain the customer's consent to off-session use first. Cannot be
     * combined with `afterAuthentication`, which needs the customer present.
     */
    offSession?: boolean;
    /**
     * Host deadline, in Unix milliseconds. Checked before the ownership read and again immediately
     * before the confirmation request. Failing the first check makes no provider
     * request; failing the second sends no confirmation. The deadline is not
     * enforced atomically at Stripe: a request that passed the second check, or
     * one sent earlier, may still reach Stripe afterwards. Recover an uncertain
     * attempt with `getState` and `cancel` on the prepared ID, and release a
     * hold only when `cancel` reports `canceled` or `already_canceled`.
     */
    notAfter?: number;
    returnUrl?: string;
  };
