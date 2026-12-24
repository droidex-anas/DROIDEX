import { Markdown } from './Markdown';

/** Quoted words: a step smaller and quieter than the message they go with, headings included. */
export function QuoteProse({ text }: { text: string }) {
  return (
    <div className="text-muted [--font-size-prose:var(--font-size-body)] [--line-height-prose:var(--line-height-body)] [&_:is(h1,h2,h3,h4,h5,h6)]:my-0 [&_:is(h1,h2,h3,h4,h5,h6)]:text-prose [&_:is(h1,h2,h3,h4,h5,h6)]:text-muted">
      <Markdown authored allowImages={false}>
        {text}
      </Markdown>
    </div>
  );
}
