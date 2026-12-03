import {
  ArrowUp,
  BookOpenCheck,
  CircleHelp,
  ClipboardList,
  Eye,
  Lightbulb,
  MessageCircle,
  RotateCw,
  ScanLine,
  ShieldCheck,
  Square,
} from "lucide-react";
import { type FormEvent, useLayoutEffect, useRef, useState } from "react";
import { isHelpRequest } from "../../../../packages/core/src/hint-state.js";
import type { Reveal, Turn } from "./api";
import {
  accent,
  LessonText,
  Modal,
  outline,
  PhaseRail,
  primary,
  Review,
  Whiteboard,
  XRayDrawer,
} from "./DeskPanels";
import { type Action, publicDesk } from "./timeline";
import { useLesson } from "./useLesson";

const labels: Record<Action, string> = {
  retry: "重答",
  request_hint: "求助",
  reveal: "看解析",
  continue: "继续对话",
};
const steps = ["独立思考", "方向提示", "半步提示", "可看解析"] as const;
const auditPreference = "eduharness:audit-open";

function initialAuditOpen() {
  if (new URLSearchParams(window.location.search).get("xray") === "1") return true;
  try {
    return localStorage.getItem(auditPreference) === "1";
  } catch {
    return false;
  }
}

export function LessonDesk() {
  const lesson = useLesson();
  const { view, timeline, connection } = lesson;
  const { board, prompts, questionsByMessage } = publicDesk(view);
  const questionId = view?.pendingQuestion?.toolCallId;
  const level = view?.hintLevel ?? 0;
  const ready = connection === "ready" && !lesson.sending;
  const [draft, setDraft] = useState("");
  const [auditOpen, setAuditOpen] = useState(initialAuditOpen);
  const [askedForHelp, setAskedForHelp] = useState<string>();
  const [dialog, setDialog] = useState<"review" | "confirm" | "solution">();
  const [revealId, setRevealId] = useState<string>();
  const [solution, setSolution] = useState<Reveal>();
  const [confirming, setConfirming] = useState(false);
  const composer = useRef<HTMLTextAreaElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const followFeed = useRef(true);
  const text = draft.trim();
  const needsHelp = !!questionId && (isHelpRequest(text) || askedForHelp === questionId);
  const canReveal = !!questionId && view?.canReveal === true;
  const status =
    connection === "syncing"
      ? "同步课堂中"
      : connection === "offline"
        ? "连接中断"
        : connection === "running"
          ? lesson.stopRequested
            ? "正在停止…"
            : "老师正在准备回复"
          : timeline.run?.status === "run_aborted"
            ? "本轮已停止，可以继续"
            : questionId
              ? "老师已停下，等你作答"
              : timeline.entries.length
                ? "可以继续对话"
                : "等待开始";

  useLayoutEffect(() => {
    if (feed.current && followFeed.current) feed.current.scrollTop = feed.current.scrollHeight;
  });

  function openReveal() {
    if (!ready || !canReveal || !questionId) return;
    if (solution?.toolCallId === questionId) setDialog("solution");
    else {
      setRevealId(questionId);
      setDialog("confirm");
    }
  }

  async function confirmReveal() {
    if (!revealId || confirming) return;
    setConfirming(true);
    const reply = await lesson.reveal(revealId);
    if (reply) setSolution(reply);
    setDialog(reply ? "solution" : undefined);
    setConfirming(false);
  }

  function askHint() {
    if (ready && questionId && level < 3) {
      followFeed.current = true;
      void lesson.submit({ kind: "help", toolCallId: questionId });
    }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || !text) return;
    const help = !!questionId && isHelpRequest(text);
    const turn: Turn =
      questionId && !help
        ? {
            kind: "tool_answer",
            toolCallId: questionId,
            answer: text,
            thinking: "",
            confidence: 0.5,
            submissionId: crypto.randomUUID(),
          }
        : { kind: "message", text };
    followFeed.current = true;
    if (help) setAskedForHelp(questionId);
    if (await lesson.submit(turn)) setDraft((current) => (current.trim() === text ? "" : current));
  }

  function runAction(action: Action) {
    if (action === "request_hint") askHint();
    else if (action === "reveal") openReveal();
    else composer.current?.focus();
  }

  function toggleAudit(open: boolean) {
    setAuditOpen(open);
    try {
      localStorage.setItem(auditPreference, open ? "1" : "0");
    } catch {
      // The drawer still works if the browser disables storage.
    }
  }

  return (
    <div className="mx-auto flex min-h-dvh max-w-[110rem] flex-col gap-3 px-3 pb-3 sm:px-5 sm:pb-5 lg:h-dvh lg:overflow-hidden lg:px-6">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-b border-line py-3.5 sm:py-4">
        <div className="flex items-center gap-3">
          <div
            aria-hidden="true"
            className="grid size-10 place-items-center rounded-xl bg-ink text-surface"
          >
            <BookOpenCheck size={20} />
          </div>
          <div>
            <h1 className="font-serif text-[21px] leading-tight font-bold tracking-tight">
              EduHarness<span className="ml-2 text-accent">课桌</span>
            </h1>
            <p className="text-[13px] text-muted">先思考，再看答案</p>
          </div>
        </div>
        <nav aria-label="课堂进度" className="order-last w-full sm:order-none sm:w-auto">
          <PhaseRail phase={view?.phase ?? "probe"} />
        </nav>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={outline} onClick={() => setDialog("review")}>
            <ClipboardList size={16} aria-hidden="true" /> 本课复盘
          </button>
          <button
            type="button"
            aria-expanded={auditOpen}
            aria-haspopup="dialog"
            aria-controls={auditOpen ? "x-ray" : undefined}
            className={outline}
            onClick={() => toggleAudit(!auditOpen)}
          >
            <ScanLine size={16} aria-hidden="true" /> 审计视图
          </button>
        </div>
      </header>

      <nav
        aria-label="课桌区域"
        className="flex gap-4 px-1 text-[13px] font-semibold text-secondary lg:hidden"
      >
        <a href="#dialogue" className="underline decoration-line underline-offset-4">
          对话
        </a>
        <a href="#whiteboard" className="underline decoration-line underline-offset-4">
          白板
        </a>
      </nav>

      <main className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.14fr)] xl:gap-4">
        <section
          id="dialogue"
          aria-labelledby="dialogue-title"
          className="flex min-h-0 min-w-0 scroll-mt-3 flex-col overflow-hidden rounded-2xl border border-line bg-surface"
        >
          <div className="flex items-start justify-between gap-2 border-b border-rule px-5 py-4">
            <div>
              <h2
                id="dialogue-title"
                className="flex items-center gap-2 font-serif text-lg font-bold"
              >
                <MessageCircle aria-hidden="true" size={17} className="text-accent" /> 对话
              </h2>
              <p role="status" className="mt-1 text-[13px] text-muted">
                {status}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void lesson.stop()}
              disabled={connection !== "running" || lesson.stopRequested}
              className={outline}
            >
              <Square aria-hidden="true" size={13} /> 停止
            </button>
          </div>
          <div
            role="log"
            aria-label="课堂对话记录"
            ref={feed}
            onScroll={(event) => {
              const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
              followFeed.current = scrollHeight - scrollTop - clientHeight < 60;
            }}
            className="min-h-40 max-h-[min(28rem,37dvh)] flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 py-5 lg:max-h-none"
          >
            {timeline.entries.length === 0 && connection === "ready" && (
              <div className="max-w-sm space-y-2 border-l-2 border-accent/55 pl-4">
                <h3 className="font-serif text-lg font-bold">今天想学什么？</h3>
                <p className="text-[15px] leading-relaxed text-muted">
                  告诉老师一个主题或一个卡住的问题。老师会先了解你已经知道什么。
                </p>
              </div>
            )}
            {timeline.entries.map((entry) => {
              if (entry.kind === "message") {
                const text = [entry.text, ...(questionsByMessage.get(entry.id) ?? [])]
                  .filter(Boolean)
                  .join("\n\n");
                return text ? <Message key={entry.seq} speaker={entry.role} text={text} /> : null;
              }
              return (
                <div
                  key={entry.seq}
                  className="space-y-2 rounded-lg border border-accent/25 bg-accent-soft px-3 py-3 text-[13px] text-accent"
                >
                  <p className="flex items-center gap-2 font-bold">
                    <ShieldCheck aria-hidden="true" size={16} /> 老师的候选回复已拦截
                  </p>
                  <p>这段回复没有公开。你仍可选择：</p>
                  <div className="flex flex-wrap gap-1.5">
                    {entry.actions.map((action) => (
                      <button
                        key={action}
                        type="button"
                        className={outline}
                        disabled={
                          !ready ||
                          (action === "continue"
                            ? !!questionId
                            : !questionId || entry.questionId !== questionId) ||
                          (action === "request_hint" && level >= 3) ||
                          (action === "reveal" && !canReveal)
                        }
                        onClick={() => runAction(action)}
                      >
                        {labels[action]}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
            {lesson.snapshot?.text && <Message speaker="assistant" text={lesson.snapshot.text} />}
          </div>

          <div className="space-y-3 border-t border-rule p-4 sm:p-5">
            {lesson.error && (
              <div
                role="alert"
                className="flex flex-wrap items-center gap-2 rounded-lg bg-accent-soft p-2.5 text-[13px] text-accent"
              >
                <p className="grow">{lesson.error}</p>
                {connection === "offline" &&
                  (lesson.missing ? (
                    <button type="button" className={outline} onClick={lesson.resetMissing}>
                      开始新课
                    </button>
                  ) : (
                    <button type="button" className={outline} onClick={lesson.reconnect}>
                      <RotateCw size={14} aria-hidden="true" /> 重新连接
                    </button>
                  ))}
              </div>
            )}
            {questionId && (
              <div
                className={`space-y-2 rounded-xl border p-3 ${needsHelp ? "border-accent/55 bg-accent-soft" : "border-line bg-canvas"}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5 text-[13px]">
                  <strong className="flex items-center gap-1.5 text-secondary">
                    <Lightbulb size={15} aria-hidden="true" className="text-accent" /> 提示 {level}{" "}
                    / 3
                  </strong>
                  <span className="text-muted">{steps[level]}</span>
                </div>
                <ol aria-label="提示台阶" className="grid grid-cols-3 gap-1.5">
                  {[1, 2, 3].map((step) => (
                    <li
                      key={step}
                      aria-label={`第 ${step} 级`}
                      aria-current={step === level ? "step" : undefined}
                      className={`h-1.5 rounded-full ${step <= level ? "bg-accent" : "bg-line"}`}
                    />
                  ))}
                </ol>
                {needsHelp && (
                  <p className="text-[13px] leading-relaxed font-medium text-accent">
                    {canReveal
                      ? "想直接看答案？请在这里主动打开解析，老师不会在对话里代答。"
                      : "想直接看答案？先走提示台阶，到第 3 级可主动打开解析。"}
                  </p>
                )}
                <button
                  type="button"
                  className={canReveal ? `${accent} w-full` : outline}
                  disabled={!ready || (!canReveal && level === 3)}
                  onClick={canReveal ? openReveal : askHint}
                >
                  {canReveal ? (
                    <Eye size={15} aria-hidden="true" />
                  ) : (
                    <Lightbulb size={15} aria-hidden="true" />
                  )}
                  {canReveal ? (view?.revealedAt != null ? "重看解析" : "看解析") : "给点提示"}
                </button>
              </div>
            )}
            <form className="space-y-2" onSubmit={(event) => void send(event)}>
              <label htmlFor="lesson-input" className="text-[13px] font-semibold text-secondary">
                {questionId ? "你的作答" : "给老师留言"}
              </label>
              <div className="flex items-end gap-2 rounded-xl border border-line bg-white/55 p-2 focus-within:border-accent/65">
                <textarea
                  id="lesson-input"
                  ref={composer}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  rows={2}
                  placeholder={
                    questionId
                      ? "写下你的答案，也可以告诉老师你卡在哪。"
                      : "例如：我想学怎么比较不同单位的读数。"
                  }
                  className="max-h-40 min-w-0 flex-1 resize-y rounded-md px-2 py-1.5 text-[15px] leading-relaxed placeholder:text-muted"
                />
                <button
                  type="submit"
                  disabled={!ready || !text}
                  className={`${primary} shrink-0 px-3`}
                >
                  <ArrowUp aria-hidden="true" size={16} />{" "}
                  {questionId && !isHelpRequest(text) ? "提交" : "发送"}
                </button>
              </div>
            </form>
          </div>
        </section>

        <Whiteboard board={board} />
      </main>

      {auditOpen && <XRayDrawer view={view} timeline={timeline} close={() => toggleAudit(false)} />}
      {dialog === "review" && (
        <Modal title="本课复盘" close={() => setDialog(undefined)}>
          <Review
            view={view}
            timeline={timeline}
            prompts={prompts}
            settled={connection === "ready"}
          />
        </Modal>
      )}
      {dialog === "confirm" && (
        <Modal
          title="确定查看解析？"
          close={() => {
            if (!confirming) setDialog(undefined);
          }}
        >
          <p className="flex items-start gap-2">
            <CircleHelp aria-hidden="true" size={19} className="mt-0.5 shrink-0 text-accent" />
            <span>
              确认后会打开这道题的锁定解析。本题会在复盘中标为「已揭示」，并加入重做队列。
            </span>
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className={outline}
              disabled={confirming}
              onClick={() => setDialog(undefined)}
            >
              返回作答
            </button>
            <button
              type="button"
              className={accent}
              disabled={confirming || !ready}
              onClick={() => void confirmReveal()}
            >
              {confirming ? "正在打开…" : "确认查看解析"}
            </button>
          </div>
        </Modal>
      )}
      {dialog === "solution" && solution && (
        <Modal title="锁定解析" close={() => setDialog(undefined)}>
          <section
            aria-label="服务端返回的解析"
            className="rounded-lg border-l-2 border-accent bg-canvas p-4"
          >
            <LessonText text={solution.answer} />
          </section>
          <p className="text-[13px] text-accent">这次是你主动查看的。题目已加入本课重做队列。</p>
          <div className="flex justify-end">
            <button type="button" className={primary} onClick={() => setDialog("review")}>
              <ClipboardList size={15} aria-hidden="true" /> 查看复盘
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Message({ speaker, text }: { speaker: "user" | "assistant"; text: string }) {
  return (
    <article
      className={`max-w-[96%] space-y-1 rounded-xl px-3.5 py-3 leading-relaxed ${speaker === "user" ? "ml-auto bg-recessed" : "border border-rule bg-canvas/55"}`}
    >
      <h3
        className={`text-[13px] font-bold ${speaker === "assistant" ? "text-accent" : "text-secondary"}`}
      >
        {speaker === "assistant" ? "老师" : "你"}
      </h3>
      <div className="text-[15px]">
        {speaker === "assistant" ? (
          <LessonText text={text} />
        ) : (
          <p className="whitespace-pre-wrap wrap-anywhere">{text}</p>
        )}
      </div>
    </article>
  );
}
