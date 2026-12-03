import type { ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

const components: Components = {
  a: ({ children }) => <span>{children}</span>,
  table: ({ children }) => (
    <section aria-label="表格，可横向滚动" className="overflow-x-auto">
      <table className="w-full border-y border-ink text-left text-sm leading-relaxed [&_td]:border-b [&_td]:border-rule [&_td]:px-3 [&_td]:py-2.5 [&_td]:align-top [&_th]:border-b [&_th]:border-ink [&_th]:bg-recessed/50 [&_th]:px-3 [&_th]:py-2.5 [&_tr:last-child_td]:border-b-0">
        {children}
      </table>
    </section>
  ),
};

// remark-math parses dollar delimiters; accept the LaTeX equivalents too,
// without rewriting Markdown code spans/blocks or doubling escaped backslashes.
const mathDelimiters =
  /(^[\t ]{0,3}(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[\t ]{0,3}(?:`{3,}|~{3,})[\t ]*(?=\r?$)|(?![\s\S])))|(`+)[\s\S]*?\2(?!`)|(\\\\)|\\\(([^\n]*?)\\\)|\\\[([\s\S]*?)\\\]/gm;

export function LessonText({ text }: { text: string }) {
  const markdown = text.replace(
    mathDelimiters,
    (source, _fence, _ticks, _escaped, inline?: string, display?: string) =>
      inline !== undefined
        ? `$${inline}$`
        : display !== undefined
          ? `\n\n$$\n${display.trim()}\n$$\n\n`
          : source,
  );
  return (
    <div className="space-y-3 wrap-anywhere [&_blockquote]:border-l-2 [&_blockquote]:border-line [&_blockquote]:pl-3 [&_h1]:font-serif [&_h1]:font-bold [&_h2]:font-serif [&_h2]:font-bold [&_h3]:font-serif [&_h3]:font-bold [&_li]:pl-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-recessed [&_pre]:p-2 [&_ul]:list-disc [&_ul]:pl-5 [&_.katex-display]:overflow-x-auto [&_.katex-display]:overflow-y-hidden">
      <Markdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        skipHtml
        disallowedElements={["img", "input"]}
        components={components}
      >
        {markdown}
      </Markdown>
    </div>
  );
}

export function SectionLabel({ children }: { children: ReactNode }) {
  return <span className="text-[13px] font-semibold text-accent">{children}</span>;
}
