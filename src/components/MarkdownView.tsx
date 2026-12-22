import React from 'react';

/** Minimal, safe markdown: paragraphs, headings, bullet/numbered lists, **bold**, *italic* and `code`. */
export const MarkdownView: React.FC<{ content: string; className?: string }> = ({ content, className = '' }) => {
  if (!content) return null;

  const blocks: React.ReactNode[] = [];
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  let list: { ordered: boolean; items: string[] } | null = null;

  const flushList = () => {
    if (!list) return;
    const Tag = list.ordered ? 'ol' : 'ul';
    blocks.push(
      <Tag
        key={`l${blocks.length}`}
        className={`space-y-1 pl-5 ${list.ordered ? 'list-decimal marker:text-zinc-400' : 'list-disc marker:text-zinc-400'}`}
      >
        {list.items.map((item, i) => (
          <li key={i} className="pl-1">
            {inline(item)}
          </li>
        ))}
      </Tag>
    );
    list = null;
  };

  for (const line of lines) {
    const t = line.trim();
    const bullet = t.match(/^[-*•]\s+(.*)$/);
    const numbered = t.match(/^\d+[.)]\s+(.*)$/);

    if (bullet || numbered) {
      const ordered = !!numbered;
      if (list && list.ordered !== ordered) flushList();
      if (!list) list = { ordered, items: [] };
      list.items.push((bullet ?? numbered)![1]);
      continue;
    }
    flushList();
    if (!t) continue;

    const heading = t.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      blocks.push(
        <p key={`h${blocks.length}`} className="pt-1 font-semibold text-zinc-900 dark:text-white">
          {inline(heading[2])}
        </p>
      );
    } else {
      blocks.push(<p key={`p${blocks.length}`}>{inline(t)}</p>);
    }
  }
  flushList();

  return <div className={`space-y-2.5 text-[15px] leading-7 ${className}`}>{blocks}</div>;
};

function inline(text: string): React.ReactNode {
  const parts: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = regex.exec(text)) !== null) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith('**')) {
      parts.push(
        <strong key={m.index} className="font-semibold text-zinc-900 dark:text-white">
          {tok.slice(2, -2)}
        </strong>
      );
    } else if (tok.startsWith('`')) {
      parts.push(
        <code key={m.index} className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-[0.85em] dark:bg-zinc-800">
          {tok.slice(1, -1)}
        </code>
      );
    } else {
      parts.push(<em key={m.index}>{tok.slice(1, -1)}</em>);
    }
    last = regex.lastIndex;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}
