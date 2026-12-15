import { ProjectUpdate, ReplyOutputs } from './ProjectUpdate';
import { projectToolLabel } from './projectToolLabel';
import { shown, type ProjectNotices } from '../../components/transcript/chatNoticeText';

// Written by the sidecar's lead tools (leadTools.ts) into a worker's chat.
const FORWARDED = /^Forwarded from project chat \(user message [^)\r\n]+\):\n\n/;
const FROM_LEAD = 'From the lead:\n\n';
const BRIEF = /^(?:You are continuing T[1-9][0-9]?\. [^\n]*\n\n)?# T[1-9][0-9]?: [^\n]*\ngoal: /;

const projectNotices: ProjectNotices = (text) => {
  const forwarded = FORWARDED.exec(text);
  if (forwarded)
    return shown([
      { lead: 'Forwarded from project chat', body: text.slice(forwarded[0].length), from: 'user' },
    ]);
  if (text.startsWith(FROM_LEAD))
    return shown([{ lead: 'From the lead', body: text.slice(FROM_LEAD.length), from: 'agent' }]);
  if (BRIEF.test(text)) return [{ lead: 'Brief from the lead', body: text.trim(), from: 'agent' }];
  return undefined;
};

export const projectTranscript = {
  labelTool: projectToolLabel,
  notices: projectNotices,
  Update: ProjectUpdate,
  ReplyOutputs,
};
