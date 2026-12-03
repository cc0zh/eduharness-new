import { BookOpen, CircleCheck, ClipboardList, LockKeyhole, ScanLine, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef } from "react";
import Markdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type { ViewProjection } from "./api";
import type { Timeline } from "./timeline";

export const outline =
  "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-line bg-surface px-3 text-[13px] font-semibold text-secondary transition-colors hover:enabled:border-accent hover:enabled:text-accent disabled:opacity-45";
export const primary =
  "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-ink px-4 text-[13px] font-semibold text-white transition-colors hover:enabled:bg-secondary disabled:opacity-40";
export const accent =
  "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-accent px-4 text-[13px] font-semibold text-white transition-colors hover:enabled:bg-accent-hover disabled:opacity-40";

const markdownComponents = {
  a: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
};

export function LessonText({ text }: { text: string }) {
  return (
    <div className="space-y-2 wrap-anywhere [&_blockquote]:border-l-2 [&_blockquote]:border-line [&_blockquote]:pl-3 [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_li]:pl-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-recessed [&_pre]:p-2 [&_table]:block [&_table]:overflow-x-auto [&_td]:border [&_td]:border-line [&_td]:p-2 [&_th]:border [&_th]:border-line [&_th]:p-2 [&_ul]:list-disc [&_ul]:pl-5 [&_.katex-display]:overflow-x-auto [&_.katex-display]:overflow-y-hidden">
      <Markdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        skipHtml
        disallowedElements={["img", "input"]}
        components={markdownComponents}
      >
        {text}
      </Markdown>
    </div>
  );
}

const phases = [
  { key: "probe", label: "诊断" },
  { key: "plan", label: "计划" },
  { key: "teach", label: "讲解" },
  { key: "practice", label: "练习" },
] as const;

export function PhaseRail({ phase }: { phase: ViewProjection["phase"] }) {
  const current = phases.findIndex(({ key }) => key === phase);
  return (
    <ol aria-label="教学阶段" className="flex w-full items-center gap-1.5 sm:w-auto sm:gap-3">
      {phases.map(({ key, label }, index) => (
        <li
          key={key}
          aria-current={phase === key ? "step" : undefined}
          className="flex flex-1 items-center gap-1.5 whitespace-nowrap text-[13px] sm:gap-3"
        >
          {index > 0 && <span aria-hidden="true" className="h-px min-w-2 flex-1 bg-line sm:w-5" />}
          <span
            className={`inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 sm:px-2 ${index === current ? "bg-accent-soft font-bold text-accent" : "text-muted"}`}
          >
            {index < current ? (
              <CircleCheck aria-hidden="true" size={14} className="text-olive" />
            ) : (
              <span className="tabular-nums" aria-hidden="true">
                {index + 1}
              </span>
            )}
            {label}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function Whiteboard({ board }: { board: readonly { id: string; text: string }[] }) {
  return (
    <section
      id="whiteboard"
      aria-labelledby="whiteboard-title"
      className="flex min-h-0 min-w-0 scroll-mt-3 flex-col overflow-hidden rounded-2xl border border-line bg-surface"
    >
      <div className="flex items-center justify-between gap-2 border-b border-rule px-5 py-4">
        <h2 id="whiteboard-title" className="flex items-center gap-2 font-serif text-lg font-bold">
          <BookOpen aria-hidden="true" size={17} className="text-accent" /> 白板
        </h2>
        <span className="text-[13px] text-muted">
          {board.length ? `${board.length} 条板书` : "课堂笔记"}
        </span>
      </div>
      <div className="min-h-32 flex-1 overflow-y-auto px-5 py-6 leading-relaxed sm:px-7 lg:px-8">
        {board.length ? (
          <ol aria-label="板书记录" className="divide-y divide-rule text-[15px]">
            {board.map(({ id, text }) => (
              <li key={id} className="group relative py-5 pl-4 first:pt-0 last:pb-0">
                <span
                  aria-hidden="true"
                  className="absolute inset-y-5 left-0 w-0.5 rounded-full bg-accent/55 group-first:top-0"
                />
                <LessonText text={text} />
              </li>
            ))}
          </ol>
        ) : (
          <p className="border-l-2 border-line pl-4 text-[15px] text-muted">
            老师写下的概念、方法和例子会留在这里，刷新也可以接着看。
          </p>
        )}
      </div>
    </section>
  );
}

export function XRayDrawer({
  view,
  timeline,
  close,
}: {
  view?: ViewProjection;
  timeline: Timeline;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    ref.current?.showModal();
  }, []);
  const { pendingQuestion, hintLevel = 0, lockedSeq, revealedAt } = view ?? {};
  const blocked = timeline.entries.filter((entry) => entry.kind === "blocked");
  const phase = phases.find(({ key }) => key === (view?.phase ?? "probe"));
  return (
    <dialog
      ref={ref}
      id="x-ray"
      aria-labelledby="xray-title"
      onClose={close}
      className="fixed inset-x-0 inset-y-auto bottom-0 m-0 h-[min(76dvh,38rem)] max-h-none w-full max-w-none translate-y-0 flex-col overflow-hidden rounded-t-2xl border border-line bg-drawer p-0 text-ink shadow-xl open:flex backdrop:bg-ink/25 motion-safe:transition-transform motion-safe:duration-200 starting:translate-y-full lg:inset-x-auto lg:inset-y-0 lg:right-0 lg:h-dvh lg:w-[25rem] lg:rounded-none lg:rounded-l-2xl lg:starting:translate-x-full lg:starting:translate-y-0"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-5 py-4">
        <div>
          <h2 id="xray-title" className="flex items-center gap-2 font-serif text-lg font-bold">
            <ScanLine aria-hidden="true" size={18} className="text-accent" /> X-Ray 审计视图
          </h2>
          <p className="mt-1 text-[13px] text-muted">运行时如何守住课堂规则</p>
        </div>
        <form method="dialog">
          <button type="submit" aria-label="关闭审计视图" className={outline}>
            <X size={16} aria-hidden="true" />
          </button>
        </form>
      </div>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5">
        <dl className="divide-y divide-line text-[13px]">
          <Signal name="当前阶段">
            <strong>{phase?.label}</strong>
          </Signal>
          <Signal name="出题挂起">
            <strong className={pendingQuestion ? "text-accent" : undefined}>
              {pendingQuestion ? "等待作答" : "无挂起题目"}
            </strong>
          </Signal>
          <Signal name="提示等级">
            <strong className="tabular-nums">{hintLevel} / 3</strong>
          </Signal>
          <Signal name="揭示状态">
            <strong>{revealedAt != null ? "已主动揭示" : "未揭示"}</strong>
          </Signal>
          <Signal name="泄露拦截">
            <strong className={blocked.length ? "text-accent" : undefined}>
              {blocked.length ? `已拦截 ${blocked.length} 次` : "未触发"}
            </strong>
          </Signal>
        </dl>
        <div className="rounded-xl border border-line bg-surface p-4">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-muted">
            <LockKeyhole aria-hidden="true" size={15} className="text-accent" /> 答案锁定
          </div>
          <p className="mt-2 font-serif text-2xl font-bold tabular-nums">
            {lockedSeq != null ? `第 ${lockedSeq} 步` : "尚未锁定"}
          </p>
          <p className="mt-1 text-[13px] leading-relaxed text-muted">
            {lockedSeq != null
              ? "出题时已封存。这里仅显示锁定序号。"
              : "有题目挂起时，这里会显示锁定序号。"}
          </p>
        </div>
        {pendingQuestion && (
          <div className="space-y-2 border-l-2 border-accent/60 pl-3">
            <h3 className="text-[13px] font-bold text-accent">当前挂起题目</h3>
            <div className="text-[15px] leading-relaxed">
              <LessonText text={pendingQuestion.prompt} />
            </div>
          </div>
        )}
        <p className="border-t border-line pt-3 text-[13px] text-muted">
          已同步至事件 <span className="font-semibold tabular-nums">#{timeline.cursor}</span>
        </p>
      </div>
    </dialog>
  );
}

function Signal({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 py-2.5 first:pt-0">
      <dt className="text-muted">{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function Modal({
  title,
  children,
  close,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={close}
      className="m-auto max-h-[85dvh] w-[min(94vw,36rem)] overflow-y-auto rounded-2xl border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-ink/45"
    >
      <div className="flex items-center justify-between gap-4 border-b border-rule px-5 py-4 sm:px-6">
        <h2 id={titleId} className="font-serif text-xl font-bold">
          {title}
        </h2>
        <button type="button" aria-label="关闭" className={outline} onClick={close}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <div className="space-y-5 p-5 text-[15px] leading-relaxed sm:p-6">{children}</div>
    </dialog>
  );
}

export function Review({
  view,
  timeline,
  prompts,
  settled,
}: {
  view?: ViewProjection;
  timeline: Timeline;
  prompts: Map<string, string>;
  settled: boolean;
}) {
  const queue = view?.retryQueue ?? [];
  const surrendered = new Set(queue.map((item) => item.toolCallId));
  return (
    <>
      <section aria-label="题目结果">
        {timeline.questions.length === 0 && (
          <p className="text-muted">老师还未出题。答题与提示记录会留在本课。</p>
        )}
        <ol className="space-y-2">
          {timeline.questions.map((q, index) => {
            const revealed = surrendered.has(q.id);
            const correct = q.closed || (settled && view != null && view.pendingQuestion === null);
            const status = revealed ? "已揭示" : correct ? "答对" : q.wrong ? "答错" : "未判定";
            const prompt = prompts.get(q.id);
            return (
              <li
                key={q.id}
                className={`space-y-2 rounded-xl border p-3.5 ${revealed ? "border-accent/40 bg-accent-soft" : "border-rule"}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                  <strong>
                    第 {index + 1} 题 · {q.toolName === "ask_check" ? "课堂检查" : "迁移练习"}
                  </strong>
                  <span className="text-muted">
                    <strong
                      className={
                        revealed || status === "答错"
                          ? "text-accent"
                          : correct
                            ? "text-olive"
                            : undefined
                      }
                    >
                      {status}
                    </strong>{" "}
                    · 提示 {q.hintLevel} / 3
                  </span>
                </div>
                {prompt && <LessonText text={prompt} />}
              </li>
            );
          })}
        </ol>
      </section>
      <section aria-labelledby="redo-title" className="border-t border-line pt-4">
        <h3 id="redo-title" className="mb-2 flex items-center gap-2 font-serif text-lg font-bold">
          <ClipboardList aria-hidden="true" size={17} className="text-accent" /> 重做队列
        </h3>
        {queue.length ? (
          <ul className="space-y-2 text-accent">
            {queue.map(({ toolCallId }) => (
              <li key={toolCallId} className="border-l-2 border-accent/60 pl-3">
                <LessonText text={prompts.get(toolCallId) ?? "已主动揭示的题目"} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">没有待重做的题目。</p>
        )}
      </section>
    </>
  );
}
