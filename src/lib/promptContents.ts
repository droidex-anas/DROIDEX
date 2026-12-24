import {
  extractLibraryArtifactTags,
  type ParsedLibraryArtifactRef,
} from '../features/library/libraryArtifactTags';
import { splitPastedTexts, type PastedText } from './pastedText';

export interface PromptContents {
  /** The words the user typed. */
  text: string;
  /** The pasted and quoted texts, in the order they were added. */
  pastedTexts: PastedText[];
  artifacts: ParsedLibraryArtifactRef[];
}

/**
 * A sent prompt's text taken back apart into the typed words and the pasted
 * texts and Library files it carried in tags. Pasted texts come out first, so
 * tags inside a paste stay part of the paste.
 */
export function promptContents(prompt: string): PromptContents {
  const { text, pastedTexts } = splitPastedTexts(prompt);
  const { cleanText, artifacts } = extractLibraryArtifactTags(text);
  return { text: cleanText, pastedTexts, artifacts };
}

/** The prompt as plain text to copy: its words, then what it carried, without the tags. */
export function promptCopyText({ text, pastedTexts }: PromptContents): string {
  return [text, ...pastedTexts.flatMap((pasted) => [pasted.text, pasted.reply])]
    .filter(Boolean)
    .join('\n\n');
}

/** What the prompt is about in words: what was typed, else what it carried. */
export function promptWords(prompt: string): string {
  const { text, pastedTexts, artifacts } = promptContents(prompt);
  const carried = pastedTexts.at(0);
  return (
    text ||
    (carried?.reply ?? carried?.text ?? artifacts.map((artifact) => artifact.title).join(', '))
  );
}
