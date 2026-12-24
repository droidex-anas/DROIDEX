import { CircleCheckFilled, Copy } from '@droidex/icons';
import { Button } from '../ui/Button';
import { Tooltip } from '../ui/Tooltip';
import { useCopyImage } from './copyImage';

/** Keyboard-accessible copy action revealed by the image surface that owns it. */
export function CopyImageButton({ src, label }: { src: string; label: string }) {
  const { copied, copy } = useCopyImage(src);
  return (
    <Tooltip label={copied ? 'Copied' : 'Copy image'}>
      <Button
        variant="secondary"
        size="sm"
        icon={copied ? CircleCheckFilled : Copy}
        aria-label={`Copy ${label}`}
        onClick={(event) => {
          event.stopPropagation();
          void copy();
        }}
      />
    </Tooltip>
  );
}
