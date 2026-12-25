import {
  BetterStripe,
  prepareRenewalAttachmentOperation,
  prepareRenewalConfigurationOperation,
  type AttachRenewalScheduleOptions,
  type ConfigureRenewalScheduleOptions,
  type ObserveRenewalPriceReplacementOptions,
  type ReadRenewalWitnessOptions,
  type ReplayRenewalOperationOptions,
} from "@fantastic.dev/better-stripe/node";
import {
  defineSchema,
  defineTable,
  type DataModelFromSchemaDefinition,
  type GenericActionCtx,
} from "convex/server";
import { v } from "convex/values";

// An app with its own tables: its action context must work without a cast.
const schema = defineSchema({
  notes: defineTable({ text: v.string() }),
});
type AppActionCtx = GenericActionCtx<
  DataModelFromSchemaDefinition<typeof schema>
>;

export async function renew(
  stripe: BetterStripe,
  ctx: AppActionCtx,
  terms: Parameters<BetterStripe["readRenewalPriceReplacementContext"]>[1],
  attach: AttachRenewalScheduleOptions,
  configure: ConfigureRenewalScheduleOptions,
  observe: ObserveRenewalPriceReplacementOptions,
  witness: ReadRenewalWitnessOptions,
  replay: ReplayRenewalOperationOptions,
) {
  await stripe.readRenewalPriceReplacementContext(ctx, terms);
  const attached = await stripe.attachRenewalSchedule(ctx, attach);
  const configured = await stripe.configureRenewalSchedule(ctx, configure);
  const observed = await stripe.observeRenewalPriceReplacement(ctx, observe);
  const past = await stripe.readRenewalWitness(ctx, witness);
  const replayed = await stripe.replayRenewalOperation(ctx, replay);
  return [
    attached.status,
    configured.status,
    observed.status,
    past.status,
    replayed.status,
  ];
}
export const helpers = [
  prepareRenewalAttachmentOperation,
  prepareRenewalConfigurationOperation,
];
