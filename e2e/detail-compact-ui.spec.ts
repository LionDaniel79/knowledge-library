import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { previewLibrary } from "../src/lib/preview-data";
let bundle: string;
const book = {
  ...previewLibrary.books[0],
  title: "상세 화면 확인 도서",
  enrichment: {
    catalogSelection: {
      provider: "yes24",
      sourceUrl: "https://www.yes24.com/product/goods/123",
      description: "확인용 책 소개",
    },
  },
};
const note = {
  ...previewLibrary.notes[0],
  bookId: book.id,
  title: "접힌 기록 제목",
  content: "펼쳤을 때만 보여야 하는 내용",
};
test.beforeAll(async () => {
  bundle = (
    await build({
      stdin: {
        contents: `import {createRoot} from 'react-dom/client';import {LibraryApp} from './src/components/library-app';import {BookRecords} from './src/components/book-records';const v=window.fixture;createRoot(document.getElementById('root')).render(v.records?<BookRecords bookId={v.book.id} revision={0} onNote={id=>window.openedNote=id} onCycle={()=>{}} onDelete={c=>window.deletedCycle=c.id}/>:<LibraryApp initial={v.library} today="2026-11-15" preview={v.preview} initialView="books"/>);`,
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
for (const width of [390, 1280]) {
  test(`detail order, compact headers and collapsed notes at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route("https://compact.test/**", (r) =>
      r.request().url() === "https://compact.test/"
        ? r.fulfill({
            contentType: "text/html",
            body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>',
          })
        : r.fulfill({ json: { items: [], total: 0 } }),
    );
    await page.goto("https://compact.test/");
    await page.evaluate((v) => ((window as any).fixture = v), {
      library: {
        books: [book],
        notes: [note],
        shelves: [],
        cycles: [
          {
            ...previewLibrary.cycles[0],
            bookId: book.id,
            status: "completed",
            startedOn: null,
            completedOn: null,
          },
        ],
      },
      preview: false,
    });
    await page.addStyleTag({ path: "src/app/globals.css" });
    await page.addScriptTag({ content: bundle });
    await page.locator(".shelf-card").click();
    const dialog = page.getByRole("dialog", { name: "상세 정보", exact: true });
    await expect(dialog).toBeVisible();
    const order = await dialog.evaluate((el) =>
      [
        ".detail-actions",
        ".shelf-picker",
        ".unified-book-information",
        ".book-detail-records",
      ].map((sel) =>
        Array.from(el.querySelectorAll("*")).indexOf(el.querySelector(sel)!),
      ),
    );
    expect(
      order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1])),
    ).toBeTruthy();
    await expect(dialog.getByText("출처", { exact: true })).toHaveCount(0);
    await expect(
      dialog.getByText("다른 소장본·판본 연결", { exact: true }),
    ).toHaveCount(0);
    await expect(
      dialog.getByRole("button", { name: "자동 보완 정보 수정" }),
    ).toBeVisible();
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
    await expect(
      dialog.getByRole("heading", { name: "독서이력 1개", exact: true }),
    ).toBeVisible();
    await expect(dialog.getByText(/날짜 미입력 완독/)).toBeVisible();
    await expect(
      dialog.getByRole("heading", { name: "기록 1개", exact: true }),
    ).toBeVisible();
    await expect(dialog.getByText("표시 개수", { exact: true })).toHaveCount(0);
    const header = dialog.locator(".book-records-header").last();
    const positions = await header.evaluate((el) => ({
      h: el.querySelector("h3")!.getBoundingClientRect().right,
      s: el.querySelector("select")!.getBoundingClientRect().left,
    }));
    expect(positions.s).toBeGreaterThan(positions.h);
    const record = dialog.locator(".book-record-details");
    await expect(record.locator("summary")).toHaveText(note.title);
    await expect(
      record.getByText(note.content, { exact: true }),
    ).not.toBeVisible();
    await dialog.screenshot({
      path: test.info().outputPath(`detail-${width}.png`),
    });
    await record.locator("summary").click();
    await expect(record.getByText(note.content, { exact: true })).toBeVisible();
    await record.getByRole("button", { name: note.title, exact: true }).click();
    await expect(
      page.getByRole("textbox", { name: "제목", exact: true }),
    ).toHaveValue(note.title);
  });
}
test("remote records retain page size and note navigation inside expansion", async ({
  page,
}) => {
  const active = {
    ...previewLibrary.cycles[0],
    bookId: book.id,
    status: "reading",
    completedOn: null,
  };
  await page.route("https://compact.test/**", (r) => {
    const url = new URL(r.request().url());
    return url.pathname === "/"
      ? r.fulfill({ contentType: "text/html", body: '<div id="root"></div>' })
      : r.fulfill({
          json: {
            items:
              url.pathname === "/api/notes"
                ? [note]
                : url.pathname === "/api/reading"
                  ? [active]
                  : [],
            total: ["/api/notes", "/api/reading"].includes(url.pathname)
              ? 1
              : 0,
          },
        });
  });
  await page.goto("https://compact.test/");
  await page.evaluate((v) => ((window as any).fixture = v), {
    records: true,
    book,
  });
  await page.addScriptTag({ content: bundle });
  await expect(
    page.getByRole("heading", { name: "기록 1개", exact: true }),
  ).toBeVisible();
  await page
    .getByLabel("책별 기록 표시 개수", { exact: true })
    .selectOption("10");
  const record = page.locator(".book-record-details");
  await expect(
    record.getByText(note.content, { exact: true }),
  ).not.toBeVisible();
  await record.locator("summary").click();
  await record.getByRole("button", { name: "기록 열기" }).click();
  expect(await page.evaluate(() => (window as any).openedNote)).toBe(note.id);
  await page.getByRole("button", { name: "읽는 중인 독서 기록 삭제" }).click();
  expect(await page.evaluate(() => (window as any).deletedCycle)).toBe(
    active.id,
  );
});

test("completion deletion can be cancelled and removes just the confirmed record", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 844 });
  const [completed, reread, active] = previewLibrary.cycles
    .slice(0, 3)
    .map((cycle, index) => ({
      ...cycle,
      bookId: book.id,
      status: index < 2 ? "completed" : "reading",
      completedOn: index === 0 ? null : index === 1 ? "2026-11-10" : null,
    }));
  let library = {
    books: [book],
    notes: [note],
    shelves: [],
    cycles: [completed, reread, active],
  };
  const requests: unknown[] = [];
  await page.route("https://compact.test/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>',
      });
    if (pathname === "/api/library" && route.request().method() === "POST") {
      const command = route.request().postDataJSON();
      requests.push(command);
      if (requests.length === 1)
        return route.fulfill({
          status: 503,
          json: { error: "잠시 후 다시 시도해 주세요." },
        });
      library = {
        ...library,
        cycles: library.cycles.filter((c) => c.id !== command.payload.id),
      };
      return route.fulfill({
        json: { id: command.payload.id, version: completed.version + 1 },
      });
    }
    if (pathname === "/api/library") return route.fulfill({ json: library });
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto("https://compact.test/");
  await page.evaluate((fixture) => ((window as any).fixture = fixture), {
    library,
    preview: false,
  });
  await page.addStyleTag({ path: "src/app/globals.css" });
  await page.addScriptTag({ content: bundle });
  await page.locator(".shelf-card").click();
  const detail = page.getByRole("dialog", { name: "상세 정보" });
  const remove = detail.getByRole("button", { name: "완독 기록 삭제" });
  await expect(remove).toHaveCount(2);
  expect(
    await detail.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  const first = detail
    .locator(".cycle-list > div")
    .filter({ hasText: "날짜 미입력 완독" });
  const confirm = page.getByRole("dialog", { name: "완독 기록 삭제" });
  await first.getByRole("button", { name: "완독 기록 삭제" }).click();
  await expect(confirm.getByText(/이 회차의/)).toHaveCount(0);
  await confirm.getByRole("button", { name: "취소" }).click();
  expect(requests).toHaveLength(0);
  await expect(first).toBeVisible();
  await first.getByRole("button", { name: "완독 기록 삭제" }).click();
  await confirm.getByRole("button", { name: "기록 삭제" }).click();
  await expect(confirm.getByRole("alert")).toHaveText(
    "잠시 후 다시 시도해 주세요.",
  );
  await confirm.getByRole("button", { name: "기록 삭제" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(
    detail.getByRole("heading", { name: "독서이력 2개" }),
  ).toBeVisible();
  await expect(first).toHaveCount(0);
  await expect(
    detail.getByText("2026-11-10 완독", { exact: false }),
  ).toBeVisible();
  await expect(
    detail.locator(".cycle-list").getByText("읽는 중", { exact: false }),
  ).toBeVisible();
  await expect(detail.locator(".book-record-details summary")).toHaveText(
    note.title,
  );
  const activeRemove = detail.getByRole("button", {
    name: "읽는 중인 독서 기록 삭제",
  });
  await expect(activeRemove).toBeVisible();
  await activeRemove.click();
  const cancelReading = page.getByRole("dialog", {
    name: "독서 기록 삭제",
    exact: true,
  });
  await expect(cancelReading.getByText(/이 회차의/)).toHaveCount(0);
  await cancelReading.getByRole("button", { name: "기록 삭제" }).click();
  await expect(cancelReading).toHaveCount(0);
  await expect(
    detail.getByRole("heading", { name: "독서이력 1개" }),
  ).toBeVisible();
  expect(requests).toEqual([
    expect.objectContaining({
      type: "deleteCompletion",
      payload: { id: completed.id, expectedVersion: completed.version },
    }),
    requests[0],
    expect.objectContaining({
      type: "deleteReading",
      payload: { id: active.id, expectedVersion: active.version },
    }),
  ]);
});
