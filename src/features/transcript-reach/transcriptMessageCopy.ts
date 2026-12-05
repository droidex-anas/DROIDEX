import { parseTruncatedTail } from '../../lib/tools';

export function copyTextForMessage(text: string): string {
  return parseTruncatedTail(text).body;
}
