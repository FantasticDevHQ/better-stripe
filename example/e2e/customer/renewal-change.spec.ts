import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { convexEnvSet, convexRun } from "../../scripts/convex-cli";
import { createSignIn } from "../../scripts/renewal-sign-in";

/**
 * The real app, a real signed-in customer, a real local Convex backend and the
 * real SDK. Only Stripe is a local fake. Run with `pnpm run e2e:renewal`.
 */
const stripeUrl = process.env.E2E_STRIPE_URL;
test.skip(!stripeUrl, "Run through `pnpm run e2e:renewal`");
test.describe.configure({ mode: "default", timeout: 80_000, retries: 1 });
test.use({ video: "on" });

type Subscriber = {
  ids: { subscription: string };
  prices: { target: { id: string; product: string } };
  writes: string[];
};
let signIn: ReturnType<typeof createSignIn>;
test.beforeAll(() => {
  signIn = createSignIn(process.env.VITE_CONVEX_SITE_URL!);
  convexEnvSet("RENEWAL_EXAMPLE_JWKS", signIn.jwks);
});

/** One new customer with their own subscription, on the signed-in page. */
async function open(page: Page, info: TestInfo, slug: string, fault?: string) {
  const name = `${slug}_${Date.now().toString(36)}`;
  const stripe = async (action: string): Promise<Subscriber> => {
    const response = await fetch(`${stripeUrl}/e2e/${action}`, {
      method: "POST",
      body: JSON.stringify({ name, fault }),
    });
    return (await response.json()) as Subscriber;
  };
  const { ids, prices } = await stripe("add");
  const { token, tokenIdentifier } = signIn.customer(name);
  convexRun("renewalChange/mutations:offer", {
    tokenIdentifier,
    subscriptionId: ids.subscription,
    targetPriceId: prices.target.id,
    targetProductId: prices.target.product,
  });
  await page.goto(`/demo/renewal#token=${token}`);
  const status = page.getByRole("main").getByRole("status");
  return {
    stripe,
    click: (button: string) =>
      page.getByRole("button", { name: button }).click(),
    async shows(label: string, timeout = 45_000) {
      await expect(status).toHaveText(label, { timeout });
      await page.screenshot({
        path: info.outputPath(`${slug}-${label.replaceAll(/\W+/g, "-")}.png`),
        fullPage: true,
      });
    },
    writes: async () => (await stripe("get")).writes.length,
  };
}

test("completes a renewal to another product's price", async ({
  page,
}, info) => {
  const change = await open(page, info, "complete");
  await change.shows("Not reviewed");
  await change.click("Review terms");
  await change.shows("Current terms");
  await expect(page.getByLabel("Current price")).toContainText("Starter");
  await expect(page.getByLabel("New price")).toContainText("Pro");
  await change.click("Approve these terms");
  await change.shows("Approved");
  expect(await change.writes()).toBe(0);

  await change.click("Schedule the change");
  await change.shows("Scheduled");
  await expect(page.getByLabel("New price")).toContainText("Starts");
  await expect(page.getByLabel("Current price")).toContainText("$10.00");
  expect(await change.writes()).toBe(2);

  await change.stripe("renew");
  await change.click("Check with Stripe");
  await change.shows("Effective");
  await expect(page.getByLabel("Current price")).toContainText("$25.00");
  expect(await change.writes()).toBe(2);
});

test("refuses terms that changed after approval", async ({ page }, info) => {
  const change = await open(page, info, "refused");
  await change.click("Review terms");
  await change.click("Approve these terms");
  await change.shows("Approved");
  await change.stripe("reprice");
  await change.click("Schedule the change");
  await change.shows("Refused");
  await expect(page.getByText("Nothing was sent to Stripe")).toBeVisible();
  expect(await change.writes()).toBe(0);
});

test("stays attached but incomplete when approval is withdrawn", async ({
  page,
}, info) => {
  const change = await open(page, info, "withdrawn");
  await change.click("Review terms");
  await change.click("Approve these terms");
  await change.shows("Approved");
  await change.stripe("hold");
  await change.click("Schedule the change");
  await expect.poll(change.writes, { timeout: 30_000 }).toBe(1);
  await change.click("Withdraw approval");
  await expect(
    page.getByRole("button", { name: "Withdraw approval" }),
  ).toBeHidden();
  await change.stripe("release");
  await expect(page.getByText("no new price is set")).toBeVisible({
    timeout: 45_000,
  });
  await change.shows("Attached, not complete");
  expect(await change.writes()).toBe(1);
});

test("keeps a lost response unknown and never sends it again", async ({
  page,
}, info) => {
  const change = await open(page, info, "unknown", "lose_attach_response");
  await change.click("Review terms");
  await change.click("Approve these terms");
  await change.click("Schedule the change");
  await change.shows("Unknown");
  await expect(page.getByLabel("New price")).toContainText("Would start");
  await change.click("Check with Stripe");
  await expect(
    page.getByRole("button", { name: "Check with Stripe" }),
  ).toBeEnabled({ timeout: 30_000 });
  await change.shows("Unknown");
  await expect(
    page.getByRole("button", { name: "Schedule the change" }),
  ).toHaveCount(0);
  expect(await change.writes()).toBe(1);
});
