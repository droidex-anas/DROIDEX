import { createContext, type ComponentType } from 'react';
import type { TranscriptEvent } from '@droidex/protocol';
import type { ProjectToolLabel } from '../../lib/tools';
import type { ProjectNotices } from './chatNoticeText';

export const ProjectTranscript = createContext<{
  labelTool: ProjectToolLabel;
  notices: ProjectNotices;
  Update: ComponentType<{ call: TranscriptEvent; result: TranscriptEvent | undefined }>;
  ReplyOutputs: ComponentType<{ id: string }>;
} | null>(null);
