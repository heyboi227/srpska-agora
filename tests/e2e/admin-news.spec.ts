import { expect, test, type Locator, type Page } from "@playwright/test";

const username = process.env.AGORA_ADMIN_USERNAME ?? "admin";
const password = process.env.AGORA_ADMIN_PASSWORD;

/**
 * The pages for sources and stories. The tests leave every switch as they found
 * it and never press "Proveri kanal". Tests that change something use another
 * publisher in each browser, because both browsers may run at the same time.
 */

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(overflow, "page must not scroll horizontally").toBe(false);
}

function publisherCard(page: Page, name: string): Locator {
  return page
    .getByRole("region", { name: "Izdavači" })
    .locator("> div")
    .filter({ has: page.getByRole("heading", { name, exact: true }) });
}

async function signIn(page: Page): Promise<void> {
  await page.goto("/admin/login");
  await page.getByLabel("Korisničko ime").fill(username);
  await page.getByLabel("Lozinka").fill(password as string);
  await page.getByRole("button", { name: "Prijavi se" }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

for (const path of ["/admin/izvori", "/admin/vesti"]) {
  test(`${path}: anonimni posetilac ide na prijavu`, async ({ page }) => {
    await page.goto(path);
    await expect(page).toHaveURL(/\/admin\/login/);
  });
}

test.describe("pregled vesti", () => {
  test.skip(!password, "AGORA_ADMIN_PASSWORD nije postavljen; preskačem prijavu.");
  test.beforeEach(async ({ page }) => signIn(page));

  test("vest se sakriva i vraća, a bez stvarnih vesti to i piše", async ({
    page,
  }, testInfo) => {
    await page
      .getByRole("navigation", { name: "Administracija" })
      .getByRole("link", { name: "Vesti" })
      .click();
    await expect(page).toHaveURL(/\/admin\/vesti$/);
    await expect(page.getByRole("heading", { name: "Vesti", level: 1 })).toBeVisible();
    for (const name of [
      "Na početnoj strani",
      "Sledeće po redu",
      "Ostale vesti sa temom",
      "Sakrivene",
    ]) {
      await expect(page.getByRole("region", { name })).toBeVisible();
    }
    await expect(
      page.getByText(/^(Uz vesti forum piše kratke AI beleške|Beleške uz vesti i razgovori)/),
    ).toBeVisible();
    await expectNoHorizontalScroll(page);

    const shown = page.getByRole("region", { name: "Na početnoj strani" });
    if ((await shown.getByRole("listitem").count()) === 0) {
      await expect(shown.getByText("trenutno nema stvarnih vesti")).toBeVisible();
      return;
    }
    test.skip(testInfo.project.name === "mobile", "Istu vest menja samo jedan pregledač.");
    const button = shown.getByRole("button", { name: /^Sakrij vest „/ }).first();
    test.skip((await button.count()) === 0, "Sve prikazane vesti već imaju temu.");
    const title = (await button.innerText()).replace(/^Sakrij vest\s*/, "");
    await button.click();
    const restore = page
      .getByRole("region", { name: "Sakrivene" })
      .getByRole("button", { name: `Vrati vest ${title}`, exact: true });
    await expect(restore).toBeVisible();
    await restore.click();
    await expect(shown.getByRole("button", { name: `Sakrij vest ${title}` })).toBeVisible();
  });

  test("vest sa temom se ne sakriva bez obrazloženja na srpskom", async ({ page }) => {
    await page.goto("/admin/vesti");
    const story = page
      .getByRole("listitem")
      .filter({ has: page.getByRole("button", { name: /^Sakrij vest i temu „/ }) })
      .first();
    test.skip((await story.count()) === 0, "Nijedna vest još nema temu.");
    const explanation = story.getByLabel("Obrazloženje skrivanja");
    const refused = "This story should not be on the front page.";
    await explanation.fill(refused);
    await story.getByRole("button", { name: /^Sakrij vest i temu/ }).click();
    await expect(story.getByText("Obrazloženje nije prošlo proveru")).toBeVisible();
    await expect(explanation).toHaveValue(refused);
    await expectNoHorizontalScroll(page);

    await story.getByText("Tema na forumu:").getByRole("link").click();
    await expect(page).toHaveURL(/\/t\/[^/]+$/);
    await expect(page.getByText("Sakrivena tema")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Vest o kojoj je reč" })).toBeVisible();
  });

  test("beleška uz vest se uklanja i vraća", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "mobile", "Istu belešku menja samo jedan pregledač.");
    await page.goto("/admin/vesti");
    const button = page.getByRole("button", { name: /^Ukloni belešku za vest: / }).first();
    test.skip((await button.count()) === 0, "Nijedna vest još nema belešku.");
    const title = (await button.innerText()).replace(/^Ukloni belešku\s*za vest: /, "");
    const story = page.getByRole("listitem").filter({
      has: page.getByRole("link", { name: title, exact: true }),
    });

    await expect(story.getByText("AI beleška")).toBeVisible();
    await button.click();
    await expect(story.getByText("Beleška je uklonjena")).toBeVisible();
    await expect(story.getByText("AI beleška")).toHaveCount(0);
    await story.getByRole("button", { name: /^Vrati belešku/ }).click();
    await expect(story.getByText("AI beleška")).toBeVisible();
  });
});

test.describe("izvori vesti", () => {
  test.skip(!password, "AGORA_ADMIN_PASSWORD nije postavljen; preskačem prijavu.");
  test.beforeEach(async ({ page }) => signIn(page));

  test("stranica nudi prekidač, izdavače i poslednja čitanja", async ({ page }) => {
    await expect(page.getByRole("heading", { name: "Vesti", exact: true })).toBeVisible();
    await page
      .getByRole("navigation", { name: "Administracija" })
      .getByRole("link", { name: "Izvori" })
      .click();
    await expect(page).toHaveURL(/\/admin\/izvori$/);
    await expect(page.getByRole("heading", { name: "Izvori vesti", level: 1 })).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^(Uključi|Isključi) čitanje vesti$/ }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "Poslednja čitanja" })).toBeVisible();
    for (const name of ["021.rs", "Danas", "Republički zavod za statistiku"]) {
      await expect(
        publisherCard(page, name).getByRole("button", { name: /Proveri kanal/ }),
      ).toBeVisible();
    }
    await expectNoHorizontalScroll(page);
  });

  test("izvor se uključuje i isključuje, a kartica ostaje na mestu", async ({
    page,
  }, testInfo) => {
    await page.goto("/admin/izvori");
    const card = publisherCard(page, testInfo.project.name === "mobile" ? "021.rs" : "Danas");
    const toggle = card.getByRole("button", { name: /^(Uključi|Isključi) izvor/ });
    const before = await toggle.innerText();
    const order = () =>
      page.getByRole("region", { name: "Izdavači" }).getByRole("heading").allInnerTexts();
    const initial = await order();

    await toggle.click();
    await expect(toggle).not.toHaveText(before);
    expect(await order()).toEqual(initial);
    await toggle.click();
    await expect(toggle).toHaveText(before);
  });

  test("bez pisane saglasnosti izvor ne može da se uključi", async ({ page }, testInfo) => {
    await page.goto("/admin/izvori");
    const card = publisherCard(page, testInfo.project.name === "mobile" ? "N1" : "RTS");
    const note = card.getByLabel("Pisana saglasnost izdavača");
    test.skip((await note.inputValue()) !== "", "Saglasnost je već zabeležena.");

    await expect(card.getByText("čeka saglasnost")).toBeVisible();
    await expect(card.getByRole("button", { name: /Uključi izvor/ })).toHaveCount(0);
    await expect(card.getByRole("button", { name: /Proveri kanal/ })).toHaveCount(0);

    await note.fill("prekratko");
    await card.getByRole("button", { name: "Sačuvaj saglasnost" }).click();
    await expect(card.getByText(/najmanje 20 znakova/)).toBeVisible();

    await note.fill("Probni zapis iz automatskog testa, nije stvarna saglasnost.");
    await card.getByRole("button", { name: "Sačuvaj saglasnost" }).click();
    await expect(card.getByRole("button", { name: /Uključi izvor/ })).toBeVisible();
    await expect(card.getByText("isključen", { exact: true })).toBeVisible();

    await card.getByRole("button", { name: /Obriši saglasnost/ }).click();
    await expect(card.getByText("čeka saglasnost")).toBeVisible();
    await expect(card.getByRole("button", { name: /Uključi izvor/ })).toHaveCount(0);
  });
});
