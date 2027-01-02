import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { RefreshCw } from '@droidex/icons';
import type { YourPcs } from '@droidex/protocol/wire';
import { Button } from '../../components/ui/Button';
import { cn } from '../../components/ui/cn';
import { CodeCell } from '../../components/ui/CodeField';
import { Tooltip } from '../../components/ui/Tooltip';
import { TRANSITION } from '../../lib/motion';
import { thisComputer } from '../../lib/thisComputer';
import { PC_CODE } from './pcCode';
import { PcPicture } from './PcPicture';
import { PictureDialog, PictureWords } from '../connections/PictureDialog';
import { yourPcsApi } from './yourPcs';
import './pcCode.css';

/** The other end of "Add a PC": shows the code to type there. The code works while this is open. */
export function ConnectPcDialog({
  showing,
  onClose,
}: {
  showing: YourPcs['showing'];
  onClose: () => void;
}) {
  const [linkedWith, setLinkedWith] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  /** From asking for a code until it is there. Not while the engine waits after wrong ones. */
  const [isAskedFor, setIsAskedFor] = useState(true);
  /** It opens here and not on Close, where a stray Enter would end the code. */
  const words = useRef<HTMLDivElement>(null);
  const close = useEffectEvent(onClose);
  useEffect(() => {
    let isOpen = true;
    void yourPcsApi()
      .showCode()
      .then((answer) => {
        if (!isOpen) return;
        if (!answer.ok) setError(answer.error);
        else if (answer.value) setLinkedWith(answer.value.name);
        // A link accepted before this was opened again has just succeeded, and ended the code.
        else close();
      });
    // A reload or a closed window runs no cleanup, and the code would go on working.
    const hide = () => void yourPcsApi().hideCode();
    window.addEventListener('pagehide', hide);
    return () => {
      isOpen = false;
      window.removeEventListener('pagehide', hide);
      hide();
    };
  }, [attempt]);

  const code = showing?.code ?? null;
  const by = showing?.by ?? null;
  // The button that was pressed goes or is busy then, and would drop the focus.
  const focusWords = () => words.current?.focus({ preventScroll: true });
  const renew = () => {
    setError('');
    setAttempt(attempt + 1);
    setIsAskedFor(true);
    focusWords();
  };
  useEffect(() => {
    if (code !== null) setIsAskedFor(false);
  }, [code]);
  useEffect(() => {
    if (by !== null) focusWords();
  }, [by]);
  if (linkedWith !== null)
    return (
      <PictureDialog
        picture={<PcPicture kind="computer" stage="linked" />}
        step="linked"
        onClose={onClose}
      >
        <PictureWords title={`${linkedWith} is linked`}>
          Each can now control the other.
        </PictureWords>
        <Button variant="primary" autoFocus className="mt-6 w-48" onClick={onClose}>
          Done
        </Button>
      </PictureDialog>
    );
  let line: ReactNode = 'On your other computer, choose Add a PC and type this code.';
  if (error) line = <span className="text-danger">{error}</span>;
  else if (by !== null) line = `It asks whether to link ${thisComputer()}.`;
  return (
    <PictureDialog
      picture={<PcPicture kind="computer" stage={by === null ? 'waiting' : 'asking'} />}
      step="code"
      initialFocusRef={words}
      onClose={onClose}
    >
      <div ref={words} tabIndex={-1} aria-live="polite" className="outline-none">
        <PictureWords title={by === null ? 'Connect this PC' : `Now confirm on ${by}`}>
          {line}
        </PictureWords>
      </div>
      <div className="mt-6 flex h-16 w-full items-center justify-center">
        {error ? (
          <Button icon={RefreshCw} className="w-48" onClick={renew}>
            Try again
          </Button>
        ) : (
          <Code code={code} isUsed={by !== null} />
        )}
      </div>
      <div className="mt-3 h-control-sm">
        {/* Gone once the other PC asks, since a new code would cut that off. */}
        {!error && by === null && (
          <Tooltip label="New code" placement="bottom">
            <Button
              variant="ghost"
              size="sm"
              icon={RefreshCw}
              aria-label="New code"
              busy={isAskedFor}
              onClick={renew}
            />
          </Tooltip>
        )}
      </div>
    </PictureDialog>
  );
}

/** In the same boxes it is typed into there. Empty until there is one, and a new one fades in. */
function Code({ code, isUsed }: { code: string | null; isUsed: boolean }) {
  const characters = PC_CODE.clean(code ?? '');
  return (
    <div
      role="img"
      aria-label={code === null ? 'Getting a code' : `Code: ${characters.split('').join(' ')}`}
      className={cn(
        'pc-code flex w-full select-all gap-2 transition-opacity',
        isUsed && 'opacity-40',
      )}
    >
      {Array.from({ length: PC_CODE.length }, (_, index) => (
        <CodeCell
          key={index}
          isSecondHalf={index === PC_CODE.length / 2}
          className={cn(
            'h-16 bg-field',
            code === null && 'animate-pulse motion-reduce:animate-none',
          )}
        >
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={`${characters}${String(index)}`}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={TRANSITION.move}
            >
              {characters[index]}
            </motion.span>
          </AnimatePresence>
        </CodeCell>
      ))}
    </div>
  );
}
