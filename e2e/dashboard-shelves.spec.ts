import { test, expect, type Page } from "@playwright/test";
import { build } from "esbuild";
import { previewLibrary } from "../src/lib/preview-data";
const books = Array.from({ length: 34 }, (_, i) => ({
  ...previewLibrary.books[0],
  id: `book-${i}`,
  title: `대기 도서 ${String(i).padStart(2, "0")}`,
  bookshelves: i < 32 ? ["책 대기열"] : ["연구 서재"],
  createdAt: new Date(Date.UTC(2026, 9, 31) - i * 86400000).toISOString(),
}));
let bundle: string;
test.beforeAll(async () => {
  bundle = (
    await build({
      stdin: {
        contents: `import {createRoot} from 'react-dom/client';import {LibraryApp} from './src/components/library-app';createRoot(document.getElementById('root')).render(<LibraryApp initial={window.fixture} today="2026-11-11" preview/>);`,
        resolveDir: process.cwd(),
        loader: "tsx",
      },
      bundle: true,
      write: false,
      format: "iife",
      platform: "browser",
      jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"' },
    })
  ).outputFiles[0].text;
});
async function mount(page: Page, fixture: unknown) {
  await page.route("https://library.test/", (r) =>
    r.fulfill({
      contentType: "text/html",
      body: '<html lang="ko"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div></html>',
    }),
  );
  await page.goto("https://library.test/");
  await page.evaluate((v) => {
    (window as any).fixture = v;
  }, fixture);
  await page.addStyleTag({ path: "src/app/globals.css" });
  await page.addScriptTag({ content: bundle });
}
for (const width of [390, 1280]) {
  test(`home queue pages, opens details, shelf menu reuses catalog and owned card resets all filters (${width}px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await mount(page, {
      books,
      cycles: [],
      notes: [],
      shelves: ["연구 서재", "빈 서재"],
    });
    const queue = page.getByRole("region", { name: "책 대기열", exact: true });
    await expect(queue.locator(".shelf-card")).toHaveCount(30);
    await queue
      .getByRole("navigation", { name: "책 대기열 페이지" })
      .getByRole("button", { name: "다음", exact: true })
      .click();
    await expect(queue.locator(".shelf-card")).toHaveCount(2);
    await queue.locator(".shelf-card").first().click();
    await expect(page.getByRole("dialog")).toContainText("대기 도서 30");
    await page
      .getByRole("button", { name: "닫기", exact: true })
      .last()
      .click();
    await page.getByRole("button", { name: "메뉴 열기", exact: true }).click();
    await page.getByRole("button", { name: "나의 책장", exact: true }).click();
    await expect(page.locator(".my-shelf-preview")).toHaveCount(4);
    await expect(page.locator(".shelf-card")).toHaveCount(0);
    await page
      .getByRole("button", { name: "연구 서재 책장 열기", exact: true })
      .click();
    await expect(page.locator(".shelf-card")).toHaveCount(2);
    await page.locator(".my-shelf-books .shelf-card").first().click();
    await expect(page.getByRole("dialog")).toContainText("대기 도서 32");
    await page
      .getByRole("button", { name: "닫기", exact: true })
      .last()
      .click();
    await expect(page.locator(".my-shelf-books")).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);
    await page.getByRole("button", { name: "책장 목록", exact: true }).click();
    await page
      .getByRole("button", { name: "빈 서재 책장 열기", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "이 책장에 담긴 책이 없습니다" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "메뉴 열기", exact: true }).click();
    await page.getByRole("button", { name: "나의 서재", exact: true }).click();
    await page.getByRole("button", { name: "소장한 책", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("heading", { name: "소장 도서", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("combobox", { name: "책장별 소장 도서" }),
    ).toHaveValue("all");
    await expect(page.locator(".shelf-card")).toHaveCount(30);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);
  });
}

test("my shelves never requests unfiltered books and excludes unassigned books", async ({
  page,
}) => {
  const requested: URL[] = [];
  await page.route("https://library.test/api/books?*", (route) => {
    const url = new URL(route.request().url());
    requested.push(url);
    const members = books.filter((book) =>
      book.bookshelves.includes(url.searchParams.get("shelf") ?? ""),
    );
    return route.fulfill({
      json: {
        items: members.slice(0, Number(url.searchParams.get("limit"))),
        total: members.length,
        nextCursor: null,
      },
    });
  });
  await page.route("https://library.test/api/reading?*", (r) =>
    r.fulfill({ json: { items: [], books: [], total: 0 } }),
  );
  await mount(page, {
    books: [],
    cycles: [],
    notes: [],
    shelves: ["연구 서재"],
    catalog: {
      total: 10000,
      formatCounts: {},
      categoryCounts: {},
      firstPage: { items: [], total: 10000, nextCursor: null },
    },
  });
  await page.getByRole("button", { name: "메뉴 열기", exact: true }).click();
  await page.getByRole("button", { name: "나의 책장", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "연구 서재 책장 열기" }),
  ).toContainText("2권");
  await page.getByRole("button", { name: "연구 서재 책장 열기" }).click();
  await expect(page.locator(".my-shelf-books .shelf-card")).toHaveCount(2);
  expect(
    requested.every(
      (url) =>
        url.searchParams.get("shelf") &&
        url.searchParams.get("shelf") !== "all",
    ),
  ).toBe(true);
  expect(
    requested.some(
      (url) =>
        url.searchParams.get("shelf") === "연구 서재" &&
        url.searchParams.get("limit") === "12",
    ),
  ).toBe(true);
  await expect(page.locator(".catalog-controls")).toHaveCount(0);
});
test("recent completed home books include today and day30, deduplicate rereads, order latest first", async ({
  page,
}) => {
  const cycle = (id: string, bookId: string, date: string | null) => ({
    ...previewLibrary.cycles[0],
    id,
    bookId,
    status: "completed",
    completedOn: date,
  });
  await mount(page, {
    books,
    notes: [],
    shelves: [],
    cycles: [
      cycle("a", "book-0", "2026-11-11"),
      cycle("b", "book-0", "2026-11-01"),
      cycle("c", "book-1", "2026-10-13"),
      cycle("d", "book-2", "2026-10-12"),
      cycle("e", "book-3", "2026-11-12"),
      cycle("f", "book-4", null),
    ],
  });
  const recent = page.getByRole("region", {
    name: "최근 읽은 책",
    exact: true,
  });
  await expect(recent.locator(".shelf-card")).toHaveCount(2);
  await expect(recent.locator(".shelf-card").first()).toContainText(
    "대기 도서 00",
  );
  await expect(recent.locator(".shelf-card").last()).toContainText(
    "대기 도서 01",
  );
  await expect(recent.locator("time")).toHaveText(["2026-11-11", "2026-10-13"]);
  await recent.locator(".shelf-card").last().click();
  await expect(page.getByRole("dialog")).toContainText("대기 도서 01");
});

test("remote home requests bounded queue and recent pages with hydrated detail links", async ({
  page,
}) => {
  const requests: URL[] = [];
  await page.route("https://library.test/api/books?*", (r) => {
    const url = new URL(r.request().url());
    requests.push(url);
    return r.fulfill({
      json: { items: books.slice(0, 2), total: 2, nextCursor: null },
    });
  });
  await page.route("https://library.test/api/reading?*", (r) => {
    const url = new URL(r.request().url());
    requests.push(url);
    return r.fulfill({
      json: {
        items: [
          {
            ...previewLibrary.cycles[0],
            id: "recent",
            bookId: books[33].id,
            status: "completed",
            completedOn: "2026-11-11",
          },
        ],
        books: [books[33]],
        total: 1,
        nextOffset: null,
      },
    });
  });
  await page.route("https://library.test/api/books/" + books[33].id, (r) =>
    r.fulfill({ json: books[33] }),
  );
  await mount(page, {
    books: [],
    notes: [],
    cycles: [],
    shelves: [],
    catalog: {
      total: 10000,
      formatCounts: {},
      categoryCounts: {},
      firstPage: { items: [], total: 10000, nextCursor: null },
    },
  });
  const recent = page.getByRole("region", {
    name: "최근 읽은 책",
    exact: true,
  });
  await expect(recent.locator(".shelf-card")).toHaveCount(1);
  await recent.locator(".shelf-card").click();
  await expect(page.getByRole("dialog")).toContainText("대기 도서 33");
  expect(requests).toHaveLength(2);
  expect(
    requests
      .find((u) => u.pathname === "/api/books")
      ?.searchParams.get("shelf"),
  ).toBe("책 대기열");
  expect(
    requests
      .find((u) => u.pathname === "/api/reading")
      ?.searchParams.get("recentThrough"),
  ).toBe("2026-11-11");
  for (const url of requests) {
    expect(Number(url.searchParams.get("limit"))).toBe(30);
    expect(url.searchParams.get("offset")).toBe("0");
  }
});

for (const width of [390, 1280]) {
  test(`main screens keep primary controls easy to find at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await mount(page, previewLibrary);
    const menu = page.getByRole("button", { name: "메뉴 열기" });
    const navigate = async (name: string) => {
      await menu.click();
      await page
        .getByRole("navigation", { name: "주 메뉴" })
        .getByRole("button", { name, exact: true })
        .click();
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    };

    const card = page.getByRole("button", { name: "소장한 책", exact: true });
    expect((await card.boundingBox())!.height).toBeLessThan(130);
    await card.click();
    await expect(
      page.getByRole("heading", { level: 1, name: "소장 도서" }),
    ).toBeVisible();
    const search = page.getByRole("searchbox", { name: "소장 도서 검색" });
    const fields = page.locator(".catalog-controls");
    expect(
      await fields.locator("input, select").first().getAttribute("type"),
    ).toBe("search");
    expect((await search.boundingBox())!.width).toBeGreaterThan(
      (await page
        .getByRole("combobox", { name: "분야별 소장 도서" })
        .boundingBox())!.width,
    );
    await search.fill("우주를 읽는 문장");
    await expect(page.locator(".shelf-card")).toHaveCount(1);
    await page.locator(".shelf-card").click();
    await expect(page.getByRole("dialog", { name: "상세 정보" })).toBeVisible();
    await page
      .getByRole("button", { name: "닫기", exact: true })
      .last()
      .click();

    await navigate("나의 책장");
    const emptyShelf = page.getByRole("button", {
      name: "책 대기열 책장 열기",
    });
    expect((await emptyShelf.boundingBox())!.height).toBeLessThan(100);
    await emptyShelf.click();
    await expect(
      page.getByRole("heading", { name: "이 책장에 담긴 책이 없습니다" }),
    ).toBeVisible();

    await navigate("독서 달력");
    const calendar = page.locator(".calendar-panel");
    const jump = calendar.getByRole("button", {
      name: "날짜 이동",
      exact: true,
    });
    await expect(
      calendar
        .locator(".month-selector")
        .getByRole("button", { name: "날짜 이동" }),
    ).toBeVisible();
    await jump.click();
    const picker = calendar.getByRole("dialog");
    await expect(picker).toBeVisible();
    const bounds = (await picker.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width + 1);
  });
}

test("desktop shelf arrows scroll book covers without opening the shelf", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await mount(page, { books, cycles: [], notes: [], shelves: ["연구 서재"] });
  await page.getByRole("button", { name: "메뉴 열기", exact: true }).click();
  await page.getByRole("button", { name: "나의 책장", exact: true }).click();
  const row = page
    .locator(".my-shelf-row")
    .filter({
      has: page.getByRole("button", {
        name: "책 대기열 책장 열기",
        exact: true,
      }),
    });
  const strip = row.locator(".my-shelf-covers");
  const next = row.getByRole("button", { name: "책 대기열 다음 책" });
  const previous = row.getByRole("button", { name: "책 대기열 이전 책" });
  await expect(next).toBeVisible();
  await expect(previous).toHaveCount(0);
  await next.click();
  await expect
    .poll(() => strip.evaluate((el) => el.scrollLeft))
    .toBeGreaterThan(0);
  await expect(previous).toBeVisible();
  await expect(page.getByRole("region", { name: "책장 목록" })).toBeVisible();
  await previous.click();
  await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBe(0);
  await expect(
    page
      .locator(".my-shelf-row")
      .filter({ hasText: "연구 서재" })
      .getByRole("button", { name: "연구 서재 다음 책" }),
  ).toHaveCount(0);
});

test("mobile swipes to reveal additional shelf books and only requests bounded shelf pages", async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const requests: URL[] = [];
  try {
    await page.route("https://library.test/api/books?*", (route) => {
      const url = new URL(route.request().url());
      requests.push(url);
      const members = books.filter((book) =>
        book.bookshelves.includes(url.searchParams.get("shelf") ?? ""),
      );
      const offset = Number(url.searchParams.get("offset") ?? 0);
      return route.fulfill({
        json: {
          items: members.slice(
            offset,
            offset + Number(url.searchParams.get("limit")),
          ),
          total: members.length,
          nextCursor: null,
        },
      });
    });
    await page.route("https://library.test/api/reading?*", (r) =>
      r.fulfill({ json: { items: [], books: [], total: 0 } }),
    );
    await mount(page, {
      books: [],
      cycles: [],
      notes: [],
      shelves: ["연구 서재"],
      catalog: {
        total: 10000,
        formatCounts: {},
        categoryCounts: {},
        firstPage: { items: [], total: 10000, nextCursor: null },
      },
    });
    await page.getByRole("button", { name: "메뉴 열기", exact: true }).click();
    await page.getByRole("button", { name: "나의 책장", exact: true }).click();
    const row = page
      .locator(".my-shelf-row")
      .filter({
        has: page.getByRole("button", {
          name: "책 대기열 책장 열기",
          exact: true,
        }),
      });
    const strip = row.locator(".my-shelf-covers");
    await expect(row).toContainText("32권");
    expect(
      requests
        .filter((url) => url.searchParams.get("shelf") === "책 대기열")
        .every((url) => url.searchParams.get("offset") === "0"),
    ).toBe(true);
    const bounds = (await strip.boundingBox())!;
    const cdp = await context.newCDPSession(page);
    const y = Math.round(bounds.y + bounds.height / 2);
    const start = Math.round(bounds.x + bounds.width - 18);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: start, y }],
    });
    for (let i = 1; i <= 8; i++)
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: start - (i * (bounds.width - 50)) / 8, y }],
      });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await expect
      .poll(() => strip.evaluate((el) => el.scrollLeft))
      .toBeGreaterThan(0);
    await expect(
      row.getByRole("button", { name: "책 대기열 다음 책" }),
    ).not.toBeVisible();
    await expect(page.getByRole("region", { name: "책장 목록" })).toBeVisible();
    for (let i = 0; i < 4; i++) {
      if ((await strip.locator(".book-cover").count()) >= 32) break;
      await strip.evaluate((el) => {
        el.scrollLeft = el.scrollWidth;
      });
      const loaded = await strip.locator(".book-cover").count();
      if (loaded < 32)
        await expect
          .poll(() => strip.locator(".book-cover").count())
          .toBeGreaterThan(loaded);
    }
    await expect(strip.locator(".book-cover")).toHaveCount(32);
    await expect(strip.locator(".book-cover").last()).toContainText(
      "대기 도서 31",
    );
    expect(
      requests
        .filter((url) => url.searchParams.get("shelf") === "책 대기열")
        .some((url) => Number(url.searchParams.get("offset")) > 0),
    ).toBe(true);
    expect(
      requests.every(
        (url) =>
          url.searchParams.get("shelf") &&
          Number(url.searchParams.get("limit")) <= 30,
      ),
    ).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);
    await row
      .getByRole("button", { name: "책 대기열 책장 열기", exact: true })
      .click();
    await expect(
      page.getByRole("region", { name: "선택한 책장" }),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});
