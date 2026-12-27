import { useState } from 'react';

import { Markdown } from '../../../components/Markdown';
import type { PrCommentBlock } from '../lib/prCommentBody';
import { FoldChevron, Collapse } from '../../../components/ui/Collapse';
import './pullRequest.css';

// Review bots hide their machine-readable prompts behind a disclosure on
// GitHub; the workspace keeps that contract instead of inlining the payload.
function Disclosure({ summary, body }: { summary: string; body: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-2 overflow-hidden rounded-md bg-elevated/40">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOpen((value) => !value);
        }}
        className="group flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-elevated/70"
      >
        <FoldChevron open={open} />
        <span className="truncate text-body text-secondary">{summary}</span>
      </button>
      <Collapse open={open}>
        <div className="px-2.5 py-2">
          <Markdown allowGeneratedContent={false}>{body}</Markdown>
        </div>
      </Collapse>
    </div>
  );
}

// A GitHub body: the pull request description and every comment share this
// renderer, because they are written and generated the same way.
export function PrBody({ blocks }: { blocks: readonly PrCommentBlock[] }) {
  return (
    <div className="pr-body">
      {blocks.map((block, index) =>
        block.kind === 'markdown' ? (
          <div key={index} className="mt-2 first:mt-0">
            <Markdown allowGeneratedContent={false}>{block.text}</Markdown>
          </div>
        ) : (
          <Disclosure key={index} summary={block.summary} body={block.body} />
        ),
      )}
    </div>
  );
}
