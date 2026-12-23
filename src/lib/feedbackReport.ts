import type { FeedbackReportReceipt, FeedbackReportRequest } from './desktopContract';
import { getSessionLog, getCurrentAppState } from './rendererDiagnostics';

export function feedbackDraftFromCommand(text: string): FeedbackReportRequest | null {
  const match = /^\/(bug|feedback)(?:\s+([\s\S]*))?$/.exec(text);
  if (!match) return null;
  return { category: match[1] === 'bug' ? 'bug' : 'other', description: match.at(2)?.trim() ?? '' };
}

export async function submitFeedbackReport(
  report: FeedbackReportRequest,
): Promise<FeedbackReportReceipt> {
  if (typeof window === 'undefined')
    throw new Error('Feedback is available only in the desktop app.');
  const desktop = window.droidex;
  if (!desktop) throw new Error('DROIDEX desktop bridge is unavailable.');

  const enriched: FeedbackReportRequest = { ...report };
  if (report.attachments) {
    const data: Record<string, unknown> = {};
    if (report.attachments.sessionLog) data.sessionLog = getSessionLog();
    if (report.attachments.appState) data.appState = getCurrentAppState();
    if (Object.keys(data).length > 0) enriched.attachmentData = data;
  }

  return desktop.submitFeedbackReport(enriched);
}
