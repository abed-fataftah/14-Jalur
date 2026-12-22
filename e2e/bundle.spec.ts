import { expect, test } from "@playwright/test";

// Spec 0003, AC-18: the compressed JavaScript first loaded by "/" stays under
// 220 KB. Only meaningful on a production build, so it runs in CI (which uses
// `pnpm start`) or when E2E_PROD=1 is set against a production server.

const BUDGET_BYTES = 220 * 1024;
const PRODUCTION = Boolean(process.env.CI) || process.env.E2E_PROD === "1";

test("the first load of / stays under the script budget", async ({
  page,
}, testInfo) => {
  test.skip(!PRODUCTION, "Needs a production build.");
  test.skip(testInfo.project.name !== "laptop", "Measured at laptop size.");

  const responses: Promise<number>[] = [];
  page.on("response", (response) => {
    if (response.request().resourceType() !== "script") {
      return;
    }
    responses.push(
      response
        .request()
        .sizes()
        .then((sizes) => sizes.responseBodySize),
    );
  });

  await page.goto("/", { waitUntil: "networkidle" });
  const total = (await Promise.all(responses)).reduce(
    (sum, size) => sum + size,
    0,
  );
  console.info(
    `Scripts on the first load of /: ${(total / 1024).toFixed(1)} KB compressed`,
  );
  expect(total).toBeGreaterThan(0);
  expect(total).toBeLessThan(BUDGET_BYTES);
});
