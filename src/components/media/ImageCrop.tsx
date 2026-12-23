import { useState, type RefObject } from 'react';
import { Check } from '@droidex/icons';
import { displayedToNaturalRect, isFullImageRect, type CropRect } from '../../lib/images';
import { toast } from '../../lib/toast';
import { ViewerToolbarButton, ViewerToolbarDivider } from './viewerChrome';

/**
 * Cropping inside the full view. The selection is drawn in displayed pixels and
 * handed to `onCrop` in the image's own.
 */
export function useImageCrop(
  imageRef: RefObject<HTMLImageElement | null>,
  onCrop: ((rect: CropRect) => Promise<void>) | undefined,
) {
  const [active, setActive] = useState(false);
  const [rect, setRect] = useState<CropRect | null>(null);
  const [saving, setSaving] = useState(false);

  const end = () => {
    setActive(false);
    setRect(null);
  };

  const apply = async () => {
    const image = imageRef.current;
    if (!onCrop || !rect || !image?.clientWidth || !image.clientHeight) return;
    // Read as it applies, so a window resized meanwhile can't skew the crop.
    const natural = { width: image.naturalWidth, height: image.naturalHeight };
    const naturalRect = displayedToNaturalRect(
      rect,
      { width: image.clientWidth, height: image.clientHeight },
      natural,
    );
    setSaving(true);
    try {
      if (!isFullImageRect(naturalRect, natural)) await onCrop(naturalRect);
      end();
    } catch {
      // Still cropping, so the selection isn't lost.
      toast.error('Could not save the crop');
    } finally {
      setSaving(false);
    }
  };

  return {
    active,
    rect,
    saving,
    setRect,
    start: () => {
      setActive(true);
    },
    end,
    apply,
  };
}

export function CropControls({ crop }: { crop: ReturnType<typeof useImageCrop> }) {
  return (
    <>
      <span className="px-2.5 text-body text-muted">Drag to choose a crop</span>
      <ViewerToolbarDivider />
      <ViewerToolbarButton label="Cancel crop" onClick={crop.end}>
        Cancel
      </ViewerToolbarButton>
      <ViewerToolbarButton
        label="Apply crop"
        primary
        disabled={!crop.rect || crop.saving}
        onClick={() => void crop.apply()}
      >
        <Check className="size-icon-sm" />
        <span className="pr-1">{crop.saving ? 'Saving…' : 'Apply crop'}</span>
      </ViewerToolbarButton>
    </>
  );
}
