import { expect, test } from "@playwright/test";

test("invalid push payloads are logged and show the default notification", async ({
  page,
}) => {
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { handleWicketPush } =
      await import("/src/push-notification-handler.ts");
    const loggedErrors: string[] = [];
    const shown: Array<{ title: string; body: string }> = [];
    let waited: Promise<unknown> | undefined;
    handleWicketPush(
      {
        data: {
          json() {
            throw new Error("Malformed push JSON");
          },
        },
        waitUntil(promise) {
          waited = promise;
        },
      },
      {
        async showNotification(title, options) {
          shown.push({ title, body: options.body ?? "" });
        },
      },
      {
        error(message) {
          loggedErrors.push(message);
        },
        warn() {},
      },
    );
    await waited;
    return { loggedErrors, shown };
  });

  expect(result).toEqual({
    loggedErrors: ["Invalid wicket push payload"],
    shown: [{ title: "WICKET!", body: "A wicket has fallen." }],
  });
});

test("notification display failures are warned and handled by waitUntil", async ({
  page,
}) => {
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { handleWicketPush } =
      await import("/src/push-notification-handler.ts");
    const warnings: string[] = [];
    let waited: Promise<unknown> | undefined;
    handleWicketPush(
      {
        data: { json: () => ({ title: "WICKET!" }) },
        waitUntil(promise) {
          waited = promise;
        },
      },
      {
        showNotification: async () => {
          throw new Error("Notification permission denied");
        },
      },
      {
        error() {},
        warn(message) {
          warnings.push(message);
        },
      },
    );
    let promiseResolved = false;
    await waited?.then(() => {
      promiseResolved = true;
    });
    return { warnings, promiseResolved };
  });

  expect(result).toEqual({
    warnings: ["Failed to display wicket push notification"],
    promiseResolved: true,
  });
});
