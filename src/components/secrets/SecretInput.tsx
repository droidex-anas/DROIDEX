import { useEffect, useState, type ComponentProps, type RefObject } from 'react';
import { Eye, EyeOff } from '@droidex/icons';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';

/**
 * The field a secret is typed in. The value lives only in the input element: it
 * never enters React state or the store, and it is emptied when the field goes.
 */
export function SecretInput({
  ref,
  noun = 'value',
  onEnter,
  ...rest
}: Omit<ComponentProps<typeof Input>, 'ref' | 'type' | 'actions' | 'onKeyDown'> & {
  ref: RefObject<HTMLInputElement | null>;
  /** What the eye button shows: "Show password". */
  noun?: string;
  onEnter: () => void;
}) {
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    const input = ref.current;
    return () => {
      if (input) input.value = '';
    };
  }, [ref]);

  return (
    <Input
      {...rest}
      ref={ref}
      type={revealed ? 'text' : 'password'}
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize="off"
      spellCheck={false}
      data-dd-privacy="hidden"
      data-1p-ignore
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        onEnter();
      }}
      actions={
        <Button
          variant="ghost"
          size="sm"
          icon={revealed ? EyeOff : Eye}
          aria-label={`Show ${noun}`}
          aria-pressed={revealed}
          onClick={() => {
            setRevealed((current) => !current);
            ref.current?.focus();
          }}
        />
      }
    />
  );
}
