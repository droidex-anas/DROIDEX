import { useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { Button } from '../../components/ui/Button';
import { browserToImportFrom, useSignInBrowsers } from '../../lib/signIns';
import { ImportSignInsDialog } from './ImportSignInsDialog';

/** The empty Browser pane's way to start out signed in. */
export function ImportSignInsButton() {
  const browsers = useSignInBrowsers();
  const [isOpen, setIsOpen] = useState(false);
  if (!browsers?.length) return null;
  return (
    <>
      <Button
        className="pointer-events-auto"
        onClick={() => {
          setIsOpen(true);
        }}
      >
        Import sign-ins from {browserToImportFrom(browsers)}
      </Button>
      <AnimatePresence>
        {isOpen && (
          <ImportSignInsDialog
            onClose={() => {
              setIsOpen(false);
            }}
          />
        )}
      </AnimatePresence>
    </>
  );
}
