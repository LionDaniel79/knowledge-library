"use client";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { ArrowLeft, ChevronLeft, ChevronRight } from "lucide-react";
import type { Book, Library } from "@/lib/domain";
import { defaultShelves } from "@/lib/catalog";
import { BookCover } from "./book-cover";
import { useBookCatalog } from "./use-book-catalog";
import {
  PageNavigation,
  PageSizeSelect,
  useListPagination,
} from "./list-pagination";

export function MyBookshelves({
  library,
  renderBook,
}: {
  library: Library;
  renderBook: (book: Book) => ReactNode;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const booksByShelf = useMemo(() => {
    const index = new Map<string, Book[]>();
    for (const book of library.books)
      for (const name of new Set(book.bookshelves ?? [])) {
        const books = index.get(name);
        if (books) books.push(book);
        else index.set(name, [book]);
      }
    return index;
  }, [library.books]);
  const shelves = [
    ...new Set([
      ...defaultShelves,
      ...(library.shelves ?? []),
      ...booksByShelf.keys(),
    ]),
  ];
  return selected ? (
    <section className="my-bookshelves" aria-label="선택한 책장">
      <div className="my-shelf-heading">
        <button onClick={() => setSelected(null)}>
          <ArrowLeft size={16} />
          책장 목록
        </button>
        <h2>{selected}</h2>
      </div>
      <ShelfBooks
        key={selected}
        name={selected}
        localBooks={booksByShelf.get(selected) ?? []}
        library={library}
        renderBook={renderBook}
      />
    </section>
  ) : (
    <section className="my-bookshelves" aria-label="책장 목록">
      {shelves.map((name) => (
        <ShelfPreview
          key={name}
          name={name}
          localBooks={booksByShelf.get(name) ?? []}
          library={library}
          onSelect={() => setSelected(name)}
        />
      ))}
    </section>
  );
}

const shelfPreviewPageSize = 12;

function ShelfPreview({
  name,
  library,
  onSelect,
  localBooks,
}: {
  name: string;
  library: Library;
  onSelect: () => void;
  localBooks: Book[];
}) {
  const remote = !!library.catalog;
  const catalog = useBookCatalog({
    enabled: remote,
    query: {
      shelf: name,
      sort: "newest",
      limit: shelfPreviewPageSize,
      offset: 0,
    },
    revision: library,
    keepPreviousData: true,
  });
  const total = remote ? catalog.total : localBooks.length;
  const [pageCount, setPageCount] = useState(1);
  const pageCountWithinTotal = Math.min(
    pageCount,
    Math.max(1, Math.ceil(total / shelfPreviewPageSize)),
  );
  const items = remote
    ? catalog.items
    : localBooks.slice(0, pageCountWithinTotal * shelfPreviewPageSize);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ previous: false, next: false });
  useEffect(() => {
    const scroll = scrollRef.current;
    const strip = stripRef.current;
    if (!scroll || !strip) return;
    const update = () => {
      const previous = scroll.scrollLeft > 1;
      const next =
        scroll.scrollWidth - scroll.clientWidth - scroll.scrollLeft > 1;
      setEdges((old) =>
        old.previous === previous && old.next === next
          ? old
          : { previous, next },
      );
    };
    const observer = new ResizeObserver(update);
    observer.observe(scroll);
    observer.observe(strip);
    scroll.addEventListener("scroll", update, { passive: true });
    update();
    return () => {
      observer.disconnect();
      scroll.removeEventListener("scroll", update);
    };
  }, []);
  const advance = (direction: number) => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    scroll.scrollBy({
      left: direction * Math.max(72, scroll.clientWidth - 72),
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
  };
  return (
    <div className="my-shelf-row">
      <div className="my-shelf-preview">
        <div className="my-shelf-scroll-frame">
          <div className="my-shelf-covers" ref={scrollRef}>
            <div className="my-shelf-cover-strip" ref={stripRef}>
              <ShelfCoverPage
                name={name}
                items={items}
                offset={0}
                onSelect={onSelect}
              />
              {!items.length && (
                <span className="muted my-shelf-empty">
                  {catalog.loading
                    ? "책장을 불러오는 중…"
                    : catalog.error
                      ? "책장 조회 실패"
                      : "아직 담긴 책이 없습니다"}
                </span>
              )}
              {!remote && items.length < total && (
                <ShelfPageEnd
                  root={scrollRef}
                  onReach={() =>
                    setPageCount((count) =>
                      Math.max(count, pageCountWithinTotal + 1),
                    )
                  }
                />
              )}
              {remote &&
                items.length > 0 &&
                !catalog.loading &&
                !catalog.error &&
                pageCountWithinTotal === 1 &&
                total > items.length && (
                  <ShelfPageEnd
                    root={scrollRef}
                    onReach={() => setPageCount((count) => Math.max(count, 2))}
                  />
                )}
              {remote &&
                Array.from({ length: pageCountWithinTotal - 1 }, (_, index) => (
                  <ShelfPreviewPage
                    key={index + 1}
                    name={name}
                    library={library}
                    offset={(index + 1) * shelfPreviewPageSize}
                    onSelect={onSelect}
                    root={scrollRef}
                    last={index + 2 === pageCountWithinTotal}
                    onNext={() =>
                      setPageCount((count) => Math.max(count, index + 3))
                    }
                  />
                ))}
            </div>
          </div>
          {edges.previous && (
            <button
              type="button"
              className="my-shelf-arrow previous"
              aria-label={name + " 이전 책"}
              onClick={() => advance(-1)}
            >
              <ChevronLeft size={22} />
            </button>
          )}
          {edges.next && (
            <button
              type="button"
              className="my-shelf-arrow next"
              aria-label={name + " 다음 책"}
              onClick={() => advance(1)}
            >
              <ChevronRight size={22} />
            </button>
          )}
        </div>
        <button
          type="button"
          className="my-shelf-label"
          onClick={onSelect}
          aria-label={name + " 책장 열기"}
        >
          <strong>{name}</strong>
          <span>
            {catalog.loading ? "…" : catalog.error ? "조회 실패" : total + "권"}
            <ChevronRight size={16} />
          </span>
        </button>
      </div>
      {catalog.error && (
        <p className="error" role="alert">
          {catalog.error} <button onClick={catalog.reload}>다시 조회</button>
        </p>
      )}
    </div>
  );
}

function ShelfCoverPage({
  name,
  items,
  offset,
  onSelect,
}: {
  name: string;
  items: Book[];
  offset: number;
  onSelect: () => void;
}) {
  if (!items.length) return null;
  return (
    <button
      type="button"
      tabIndex={-1}
      className="my-shelf-cover-page"
      aria-label={
        name +
        " 책장 표지 " +
        (offset + 1) +
        "–" +
        (offset + items.length) +
        " 보기"
      }
      onClick={onSelect}
    >
      {items.map((book) => (
        <BookCover key={book.id} book={book} small />
      ))}
    </button>
  );
}

function ShelfPreviewPage({
  name,
  library,
  offset,
  onSelect,
  root,
  last,
  onNext,
}: {
  name: string;
  library: Library;
  offset: number;
  onSelect: () => void;
  root: RefObject<HTMLDivElement | null>;
  last: boolean;
  onNext: () => void;
}) {
  const catalog = useBookCatalog({
    enabled: true,
    query: { shelf: name, sort: "newest", limit: shelfPreviewPageSize, offset },
    revision: library,
    keepPreviousData: true,
  });
  return (
    <>
      <ShelfCoverPage
        name={name}
        items={catalog.items}
        offset={offset}
        onSelect={onSelect}
      />
      {catalog.loading && !catalog.items.length && (
        <span className="muted my-shelf-page-status" role="status">
          불러오는 중…
        </span>
      )}
      {catalog.error && (
        <button
          type="button"
          className="my-shelf-page-status"
          onClick={catalog.reload}
        >
          다시 조회
        </button>
      )}
      {last &&
        !catalog.loading &&
        !catalog.error &&
        catalog.items.length > 0 &&
        offset + catalog.items.length < catalog.total && (
          <ShelfPageEnd root={root} onReach={onNext} />
        )}
    </>
  );
}

function ShelfPageEnd({
  root,
  onReach,
}: {
  root: RefObject<HTMLDivElement | null>;
  onReach: () => void;
}) {
  const end = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!root.current || !end.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) onReach();
      },
      { root: root.current, rootMargin: "0px 72px 0px 0px" },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [root, onReach]);
  return <span ref={end} className="my-shelf-page-end" aria-hidden="true" />;
}

function ShelfBooks({
  name,
  library,
  renderBook,
  localBooks,
}: {
  name: string;
  library: Library;
  localBooks: Book[];
  renderBook: (book: Book) => ReactNode;
}) {
  const paging = useListPagination("my-bookshelves", name);
  const remote = !!library.catalog;
  const catalog = useBookCatalog({
    enabled: remote && paging.ready,
    query: {
      shelf: name,
      sort: "newest",
      limit: paging.size,
      offset: paging.offset,
    },
    revision: library,
  });
  const local = useMemo(
    () =>
      localBooks
        .slice()
        .sort(
          (a, b) =>
            b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
        ),
    [localBooks],
  );
  const items = remote
    ? catalog.items
    : local.slice(paging.offset, paging.offset + paging.size);
  const total = remote ? catalog.total : local.length;
  return (
    <>
      <div className="my-shelf-toolbar">
        <span>{total}권</span>
        <PageSizeSelect label="책장 도서" paging={paging} />
      </div>
      {catalog.error ? (
        <p className="error" role="alert">
          {catalog.error} <button onClick={catalog.reload}>다시 조회</button>
        </p>
      ) : catalog.loading ? (
        <p role="status">도서를 불러오고 있습니다…</p>
      ) : items.length ? (
        <div className="my-shelf-books">{items.map(renderBook)}</div>
      ) : (
        <div className="panel empty-state">
          <h3>이 책장에 담긴 책이 없습니다</h3>
          <p>도서 상세정보의 ‘책장’에서 책을 담아 보세요.</p>
        </div>
      )}
      <PageNavigation
        label="책장 도서"
        paging={paging}
        total={total}
        busy={catalog.loading || !!catalog.error}
      />
    </>
  );
}
