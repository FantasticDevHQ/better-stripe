import { useState } from "react";
import { useAction, useMutation } from "convex/react";
import { Loader2 } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { formatAmount } from "@/lib/format-amount";
import { describeRenewal, type RenewalChange } from "@/lib/renewal-change";
import { api } from "../../convex/_generated/api";

type Step = "review" | "approve" | "schedule" | "check";
type Terms = NonNullable<RenewalChange["terms"]>;
const dateOf = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString(undefined, {
    dateStyle: "long",
    timeZone: "UTC",
  });

function Price({
  heading,
  when,
  terms,
  quantity,
}: {
  heading: string;
  when: string;
  terms: Terms["current"];
  quantity: number;
}) {
  const period =
    terms.intervalCount === 1
      ? terms.interval
      : `${terms.intervalCount} ${terms.interval}s`;
  return (
    <section
      aria-label={heading}
      className="border-border space-y-1 rounded-lg border p-4"
    >
      <h3 className="text-muted-foreground text-sm font-medium">{heading}</h3>
      <p className="text-lg font-semibold">{terms.label}</p>
      <p>
        {terms.unitAmount === null
          ? "Custom price"
          : `${formatAmount(terms.unitAmount * quantity, terms.currency)} / ${period}`}
      </p>
      <p className="text-muted-foreground text-sm">{when}</p>
    </section>
  );
}

const badgeVariant = {
  neutral: "outline",
  progress: "secondary",
  success: "default",
  problem: "destructive",
} as const;

export function RenewalChangeCard({ change }: { change: RenewalChange }) {
  const { changeId, terms, approval, attachment } = change;
  const review = useAction(api.renewalChange.actions.review);
  const schedule = useAction(api.renewalChange.actions.schedule);
  const check = useAction(api.renewalChange.actions.check);
  const approve = useMutation(api.renewalChange.mutations.approve);
  const withdraw = useMutation(api.renewalChange.mutations.withdraw);
  const [pending, setPending] = useState<Step | null>(null);
  const [isWithdrawing, setIsWithdrawing] = useState(false);
  const [failed, setFailed] = useState(false);
  const state = describeRenewal(change);
  const isPending = pending !== null;
  const run = async (step: Step, work: () => Promise<unknown>) => {
    setPending(step);
    setFailed(false);
    try {
      await work();
    } catch {
      setFailed(true);
    } finally {
      setPending(null);
    }
  };
  const started = change.schedulingStartedAt !== null;
  const approved = approval !== null && !approval.withdrawn;
  const effective = state.billing === "target";
  // Only a Stripe-confirmed schedule may promise a date.
  const starts = effective
    ? "Started"
    : change.observation?.status === "pending"
      ? "Starts"
      : "Would start";
  const finished = attachment?.outcome && !state.mayReview;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          Subscription change{" "}
          <Badge variant={badgeVariant[state.tone]} role="status">
            {state.label}
          </Badge>
        </CardTitle>
        <CardDescription>{state.detail}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="space-y-4">
          {terms && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Price
                heading={effective ? "Previous price" : "Current price"}
                when={`${effective ? "Ended" : "Paid until"} ${dateOf(terms.periodEnd)}`}
                terms={terms.current}
                quantity={terms.quantity}
              />
              <Price
                heading={effective ? "Current price" : "New price"}
                when={`${starts} ${dateOf(terms.periodEnd)}`}
                terms={terms.target}
                quantity={terms.quantity}
              />
            </div>
          )}
          {failed && (
            <Alert variant="destructive">
              <AlertDescription>
                That step did not finish. The state above is the last one we
                recorded.
              </AlertDescription>
            </Alert>
          )}
          <div
            className="flex flex-wrap items-center gap-2"
            aria-busy={isPending || isWithdrawing}
          >
            {state.mayReview && (
              <Button
                variant={terms ? "outline" : "default"}
                disabled={isPending}
                onClick={() => run("review", () => review({ changeId }))}
              >
                {pending === "review"
                  ? "Loading terms…"
                  : terms
                    ? "Reload terms"
                    : "Review terms"}
              </Button>
            )}
            {terms && !started && !approved && (
              <Button
                disabled={isPending}
                onClick={() =>
                  run("approve", () =>
                    approve({ changeId, reviewedAt: terms.reviewedAt }),
                  )
                }
              >
                {pending === "approve" ? "Approving…" : "Approve these terms"}
              </Button>
            )}
            {approved && !started && (
              <Button
                disabled={isPending}
                onClick={() =>
                  run("schedule", async () => {
                    await schedule({ changeId });
                    await check({ changeId }).catch(() => null);
                  })
                }
              >
                {pending === "schedule" ? "Scheduling…" : "Schedule the change"}
              </Button>
            )}
            {/* Stays available while scheduling: it stops steps not yet started. */}
            {approved && !finished && !change.refusal && (
              <Button
                variant="outline"
                disabled={isWithdrawing}
                onClick={() => {
                  setIsWithdrawing(true);
                  void withdraw({ changeId })
                    .catch(() => setFailed(true))
                    .finally(() => setIsWithdrawing(false));
                }}
              >
                {isWithdrawing ? "Withdrawing…" : "Withdraw approval"}
              </Button>
            )}
            {attachment && !state.mayReview && (
              <Button
                variant="outline"
                disabled={isPending}
                onClick={() => run("check", () => check({ changeId }))}
              >
                {pending === "check" ? "Checking…" : "Check with Stripe"}
              </Button>
            )}
            {(isPending || isWithdrawing) && (
              <Loader2 aria-hidden className="size-4 animate-spin" />
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
