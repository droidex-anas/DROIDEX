import { useRef, useState } from 'react';

import { isGithubAuthCodeCopied } from '../lib/github';

export function useGithubAuthCodeCopy(authCode: string | null) {
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [copyFailedCode, setCopyFailedCode] = useState<string | null>(null);
  const latestAttempt = useRef(0);

  const copyCode = async () => {
    if (!authCode) return;
    const attempt = latestAttempt.current + 1;
    latestAttempt.current = attempt;
    setCopyFailedCode(null);
    try {
      await navigator.clipboard.writeText(authCode);
      if (attempt !== latestAttempt.current) return;
      setCopiedCode(authCode);
      setCopyFailedCode(null);
    } catch {
      if (attempt !== latestAttempt.current) return;
      setCopiedCode(null);
      setCopyFailedCode(authCode);
    }
  };

  return {
    copied: isGithubAuthCodeCopied(authCode, copiedCode),
    copyFailed: isGithubAuthCodeCopied(authCode, copyFailedCode),
    copyCode,
  };
}
