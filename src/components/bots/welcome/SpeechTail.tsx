/** Points a bubble at whoever says it. */
export function SpeechTail({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 22 9" aria-hidden="true" className={className}>
      <path d="M0 0H22C16.5 0 14.8 2.6 13.2 6.2C12.2 8.5 9.8 8.5 8.8 6.2C7.2 2.6 5.5 0 0 0Z" />
    </svg>
  );
}
