import { v } from "convex/values";

/** `"stale"` means an out-of-order write was skipped and changed nothing. */
export const upsertResultValidator = v.union(v.null(), v.literal("stale"));
