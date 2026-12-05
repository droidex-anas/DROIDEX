export function JsonRenderRawFallback({ raw }: { raw: string }) {
  return (
    <div className="my-2.5 overflow-hidden rounded-lg bg-elevated/50">
      <div className="px-3 pt-2.5 text-label text-muted">Render spec (unparseable)</div>
      <pre className="overflow-x-auto px-3 pb-2.5 pt-1.5">
        <code className="whitespace-pre font-mono text-code text-secondary">{raw}</code>
      </pre>
    </div>
  );
}
