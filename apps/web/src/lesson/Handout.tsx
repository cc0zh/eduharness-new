import { BookOpen, ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { outline } from "./DeskPanels";
import { LessonText, SectionLabel } from "./LessonText";
import type { HandoutPage } from "./timeline";

const folio = (index: number) => String(index + 1).padStart(2, "0");

export function Handout({ pages }: { pages: readonly HandoutPage[] }) {
  const [selection, setSelection] = useState<string>();
  const selected = pages.findIndex(({ id }) => id === selection);
  const index = selected === -1 ? pages.length - 1 : selected;
  const page = pages[index];

  function turn(next: number) {
    // When reading the latest page, follow newly published notes. Browsing an
    // earlier page does not jump to the end when a new note arrives.
    setSelection(next === pages.length - 1 ? undefined : pages[next]?.id);
  }

  return (
    <section
      id="whiteboard"
      aria-labelledby="whiteboard-title"
      className="flex min-h-0 min-w-0 scroll-mt-3 flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 pt-5 sm:px-8 sm:pt-6">
        <h2
          id="whiteboard-title"
          className="flex items-center gap-2 font-serif text-xl font-bold tracking-tight sm:text-2xl"
        >
          <BookOpen aria-hidden="true" size={19} className="text-accent" /> 课堂讲义
        </h2>
        <span className="text-[13px] text-muted">老师在白板留下的笔记</span>
      </div>
      <div className="mx-5 mt-4 flex min-h-14 flex-wrap items-center justify-between gap-2 border-y border-line py-2 sm:mx-8">
        <p className="flex items-center gap-2 text-sm font-semibold">
          {page ? (
            <>
              <span className="tabular-nums text-accent">P.{folio(index)}</span>
              <span className="border-l border-line pl-2">{page.topic}</span>
            </>
          ) : (
            <span className="text-muted">等待板书</span>
          )}
        </p>
        {page && (
          <nav
            aria-label="讲义分页"
            className="flex items-center gap-2 text-[13px] text-muted sm:gap-3"
          >
            <button
              type="button"
              className={`${outline} min-h-8 px-1.5`}
              aria-label="上一页"
              disabled={index === 0}
              onClick={() => turn(index - 1)}
            >
              <ChevronLeft aria-hidden="true" size={17} />
            </button>
            <span aria-live="polite" className="tabular-nums">
              第 {index + 1}/{pages.length} 页
            </span>
            <button
              type="button"
              className={`${outline} min-h-8 px-1.5`}
              aria-label="下一页"
              disabled={index === pages.length - 1}
              onClick={() => turn(index + 1)}
            >
              <ChevronRight aria-hidden="true" size={17} />
            </button>
          </nav>
        )}
      </div>
      <div
        key={page?.id}
        className="min-h-32 flex-1 overflow-y-auto px-5 py-5 sm:px-8 sm:py-7 lg:px-9"
      >
        {page ? (
          <ol
            aria-label="板书记录"
            className={`grid gap-x-7 gap-y-8 ${page.notes.length > 1 ? "2xl:grid-cols-2" : ""}`}
          >
            {page.notes.map(({ id, text }, column) => (
              <li key={id} className="min-w-0">
                <div className="mb-4 flex items-center gap-2 border-b border-rule pb-2 text-[13px] text-muted">
                  <span className="font-semibold text-accent">{folio(column)}.</span> 栏{" "}
                  {folio(column)}
                </div>
                <div className="mb-3 flex items-center justify-between gap-2">
                  <SectionLabel>板书笔记</SectionLabel>
                  <span
                    title="板书事件序号"
                    className="rounded-md border border-accent/30 bg-accent-soft/60 px-1.5 py-0.5 text-[13px] font-semibold tabular-nums text-accent"
                  >
                    #{page.seq}
                  </span>
                </div>
                <div className="mx-auto text-[15px] leading-8 text-secondary [&_h1]:text-xl [&_h1]:text-ink [&_h2]:text-xl [&_h2]:text-ink [&_h3]:text-lg [&_h3]:text-ink sm:[&_h3]:text-xl">
                  <LessonText text={text} />
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="border-l-2 border-line pl-4 text-[15px] leading-relaxed text-muted">
            老师写下的概念、方法和例子会留在这里，课后也可以翻阅。
          </p>
        )}
      </div>
    </section>
  );
}
