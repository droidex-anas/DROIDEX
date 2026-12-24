import { useStoreSelector } from '../../../hooks/useStore';

/** Whether you took a chat's browser to yourself. Its agent can't use or see it until you give it back. */
export function useHoldsPage(chat: string | undefined): boolean {
  return useStoreSelector(
    (state) =>
      chat !== undefined && chat in state.browsers && state.browsers[chat].userControl === true,
  );
}
