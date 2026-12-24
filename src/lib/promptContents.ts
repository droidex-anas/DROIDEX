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

/** What the prompt is about in words: what was typed, else what it carried. */
export function promptWords(prompt: string): string {
  const { text, pastedTexts, artifacts } = promptContents(prompt);
  return text || pastedTexts[0]?.text || artifacts.map((artifact) => artifact.title).join(', ');
}
