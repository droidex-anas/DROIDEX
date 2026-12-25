// Droid's visualize skill writes a chart or a mockup between two tags, for
// Factory's own app. Here that is an App, so an `app` fence goes around the tags,
// in a reply as it streams and in a stored one alike.
import type { NormalizedEvent } from './normalize.js';

// Droid loads the skill on any message that says /visualize, which is DROIDEX's own
// command. Behind a backslash Droid reads it as plain text.
export function escapeVisualize(prompt: string): string {
  return prompt.replace(/(?<!\S)\/(?=visualize(?!\S))/gi, '\\/');
}

/** A stored prompt as it was written. */
export function unescapeVisualize(prompt: string): string {
  return prompt.replace(/(?<!\S)\\\/(?=visualize(?!\S))/gi, '/');
}

const OPENING_TAG = '<droid-visualization>';
const CLOSING_TAG = '</droid-visualization>';
// Longer than a fence that a visual's own script may hold.
const APP_FENCE = '``````';

/** One message, whose text may arrive in pieces that split a tag. */
class DroidVisualText {
  private isInVisual = false;
  private codeFence = '';
  // The line being written, and how much of it was passed on already.
  private line = '';
  private passed = 0;

  push(text: string): string {
    let shown = '';
    for (const piece of text.split(/(?<=\n)/)) {
      this.line += piece;
      shown += this.settle(piece.endsWith('\n'));
    }
    return shown;
  }

  /** The start of a tag that never came. */
  end(): string {
    return this.pass(this.line.length);
  }

  private settle(isWholeLine: boolean): string {
    const tag = this.isInVisual ? CLOSING_TAG : OPENING_TAG;
    const at = this.line.indexOf(tag);
    if (at >= 0 && (this.isInVisual || this.startsVisual(this.line.slice(0, at)))) {
      const written = this.pass(at + tag.length);
      this.line = this.line.slice(at + tag.length);
      this.passed = 0;
      this.isInVisual = !this.isInVisual;
      const shown = this.isInVisual ? `${APP_FENCE}app\n${written}` : `${written}\n${APP_FENCE}\n`;
      return shown + this.settle(isWholeLine);
    }
    if (!isWholeLine) return this.pass(this.line.length - this.heldBack(tag));
    if (!this.isInVisual) this.trackCodeFence();
    const shown = this.pass(this.line.length);
    this.line = '';
    this.passed = 0;
    return shown;
  }

  private pass(end: number): string {
    const text = this.line.slice(this.passed, end);
    this.passed = Math.max(this.passed, end);
    return text;
  }

  // A visual starts a line of its own, outside a code block. Anywhere else the
  // reply is only talking about the tag.
  private startsVisual(before: string): boolean {
    return !this.codeFence && /^ {0,3}$/.test(before);
  }

  // How much of the line's end may still become the tag. An opening tag's indent
  // waits with it, since the fence goes in front of both.
  private heldBack(tag: string): number {
    if (!this.isInVisual) {
      const begun = this.line.replace(/^ {0,3}/, '');
      return !this.codeFence && tag.startsWith(begun) ? this.line.length : 0;
    }
    let length = Math.min(tag.length - 1, this.line.length);
    while (!tag.startsWith(this.line.slice(this.line.length - length))) length -= 1;
    return length;
  }

  private trackCodeFence(): void {
    // Backticks closed on the same line are code within a sentence, not a fence.
    const [, marks = '', info = ''] = /^ {0,3}(`{3,}(?!.*`)|~{3,})(.*)/.exec(this.line) ?? [];
    if (!this.codeFence) this.codeFence = marks;
    else if (marks.startsWith(this.codeFence) && !info.trim()) this.codeFence = '';
  }
}

/** A stored reply as its App. */
export function droidVisualsAsApps(text: string): string {
  if (!text.includes(OPENING_TAG)) return text;
  const message = new DroidVisualText();
  return message.push(text) + message.end();
}

/** One session's live events, with the visuals in its replies as Apps. */
export class DroidVisuals {
  private message = new DroidVisualText();
  private lastText: NormalizedEvent['transcript'];

  translate(event: NormalizedEvent): NormalizedEvent[] {
    const { transcript } = event;
    // Usage and status events also arrive in the middle of a message.
    if (!transcript && !event.done) return [event];
    const messageId = transcript?.kind === 'text' ? transcript.forkPointId : undefined;
    const events = messageId && messageId === this.lastText?.forkPointId ? [] : this.endMessage();
    if (!transcript || !messageId) return [...events, event];
    this.lastText = transcript;
    const text = this.message.push(transcript.text ?? '');
    return text ? [...events, { ...event, transcript: { ...transcript, text } }] : events;
  }

  private endMessage(): NormalizedEvent[] {
    const text = this.message.end();
    const last = this.lastText;
    this.message = new DroidVisualText();
    this.lastText = undefined;
    return last && text ? [{ transcript: { ...last, text } }] : [];
  }
}
