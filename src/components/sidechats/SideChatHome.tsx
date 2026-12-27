import { shallowEqual, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { MAX_RUNNING_SIDE_CHATS, sideChatPanel, sideChatSettings } from '../../lib/sideChats';
import type { SessionSummary } from '@droidex/protocol';
import { SideChatComposer } from './SideChatComposer';
import { SideChatHarnessPicker } from './SideChatHarnessPicker';
import { useSideChatDraft } from './useSideChatDraft';
import { runningSideChatCount, useAskSideChat } from './useAskSideChat';

/* The composer that starts a session's side chat, with the harness it runs
   on, since a side chat can run on a different harness than the chat it asks
   about. */

export function SideChatHome({ source }: { source: SessionSummary }) {
  const dispatch = useStoreDispatch();
  const sourceAppSessionId = source.appSessionId;
  const draft = useSideChatDraft(`side:${sourceAppSessionId}`);
  const askSideChat = useAskSideChat();
  const state = useStoreSelector(
    (current) => ({
      harness: sideChatPanel(current.sideChats, sourceAppSessionId).harness,
      harnessModels: current.harnessModels,
      models: current.models,
      providerStatuses: current.providerStatuses,
      running: runningSideChatCount(current, sourceAppSessionId),
    }),
    shallowEqual,
  );
  const settings = sideChatSettings(source, state.harness, state);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="scrollbar-gutter-both flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 text-center text-body text-pretty text-muted">
        Ask about this chat without adding to it. The answer stays here.
      </div>
      <SideChatComposer
        draft={draft}
        placeholder="Ask a side question"
        live={false}
        {...(state.running >= MAX_RUNNING_SIDE_CHATS
          ? { blockedReason: `${String(MAX_RUNNING_SIDE_CHATS)} side chats running` }
          : {})}
        leading={
          <SideChatHarnessPicker
            settings={settings}
            onChange={(harness) => {
              dispatch({ type: 'CHOOSE_SIDE_CHAT_HARNESS', sourceAppSessionId, harness });
            }}
          />
        }
        onSend={(text) => askSideChat(sourceAppSessionId, text)}
      />
    </div>
  );
}
