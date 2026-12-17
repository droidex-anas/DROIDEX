import ModelPicker from './ModelPicker';
import useModelPicker from './useModelPicker';

/**
 * The composer's model picker for one chat: the harness while the chat is new,
 * then that harness's models. Effort has its own chip beside the model chip;
 * Mission Control and exact-child editors keep ModelSelectorPopover.
 */
export default function ChatModelPopover({ appSessionId }: { appSessionId: string | null }) {
  const picker = useModelPicker({ appSessionId, singleAgent: true });
  return (
    <ModelPicker
      provider={picker.provider}
      statuses={picker.providerStatuses}
      catalog={picker.catalog}
      selectedModelId={picker.selectedRowId}
      defaultModelId={picker.defaultModelId}
      onSelectModel={picker.updateModel}
      onSelectHarness={picker.showHarness ? picker.selectHarness : undefined}
    />
  );
}
