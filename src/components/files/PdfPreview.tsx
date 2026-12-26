import { memo, useEffect, useRef, useState } from 'react';
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  PDFWorker,
  RenderTask,
} from 'pdfjs-dist';
import { loadPdfDocumentForPreview } from '../../lib/filePreview';
import { FloatingBar } from '../ui/FloatingBar';
import { PreviewLoading, PreviewProblem } from './PreviewStatus';
import { StagePager, StageZoom } from './stageControls';

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;
// At fit a page is as wide as the pane, up to a comfortable reading width.
const PAGE_MAX_WIDTH = 860;
const PAGE_INSET = 24;
// A page stretches while it is zoomed or resized, and is redrawn sharp after.
const REDRAW_DELAY_MS = 150;
// About 64 MB a page, however far in it is zoomed.
const MAX_PAGE_PIXELS = 16_000_000;

// The legacy build: the modern one calls Map.prototype.getOrInsertComputed,
// which Safari has only since 26.2, and a phone shows PDFs here in its own browser.
async function loadPdfjsImpl() {
  const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const workerModule = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker&inline');
  return { pdfjsLib, PreviewWorker: workerModule.default };
}

let pdfjsModulePromise: ReturnType<typeof loadPdfjsImpl> | null = null;
function loadPdfjs(): ReturnType<typeof loadPdfjsImpl> {
  pdfjsModulePromise ??= loadPdfjsImpl();
  return pdfjsModulePromise;
}

interface PageSize {
  width: number;
  height: number;
}

async function pageSize(document: PDFDocumentProxy, number: number): Promise<PageSize> {
  const { width, height } = (await document.getPage(number)).getViewport({ scale: 1 });
  return { width, height };
}

/** A PDF as one scrolling document. */
export function PdfPreview({ bytes }: { bytes: Uint8Array }) {
  const [opened, setOpened] = useState<{ document: PDFDocumentProxy; firstPage: PageSize } | null>(
    null,
  );
  const [error, setError] = useState('');

  useEffect(() => {
    setOpened(null);
    setError('');
    let cancelled = false;
    let loadingTask: PDFDocumentLoadingTask | null = null;
    let worker: Worker | null = null;
    let pdfWorker: PDFWorker | null = null;
    loadPdfDocumentForPreview(
      async () => {
        const { pdfjsLib, PreviewWorker } = await loadPdfjs();
        return {
          getDocument: (input) => {
            worker = new PreviewWorker();
            pdfWorker = pdfjsLib.PDFWorker.create({ port: worker });
            return pdfjsLib.getDocument({ ...input, worker: pdfWorker });
          },
        };
      },
      bytes,
      () => cancelled,
      (task) => {
        loadingTask = task;
      },
    )
      .then(async (document) => {
        if (!document) return;
        const firstPage = await pageSize(document, 1);
        if (!cancelled) setOpened({ document, firstPage });
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
      const disposeWorker = () => {
        pdfWorker?.destroy();
        worker?.terminate();
      };
      void Promise.resolve()
        .then(() => loadingTask?.destroy())
        .finally(disposeWorker)
        .catch((err: unknown) => {
          console.error('Failed to clean up PDF preview', err);
        });
    };
  }, [bytes]);

  if (error) return <PreviewProblem title="Couldn't open this PDF" detail={error} />;
  if (!opened) return <PreviewLoading label="Opening PDF…" />;
  return <PdfPages {...opened} />;
}

function PdfPages({ document, firstPage }: { document: PDFDocumentProxy; firstPage: PageSize }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [paneWidth, setPaneWidth] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [current, setCurrent] = useState(0);
  const zoomBy = (factor: number) => {
    setZoom((shown) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, shown * factor)));
  };

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const observer = new ResizeObserver(() => {
      setPaneWidth(scroller.clientWidth);
    });
    observer.observe(scroller);
    // Native: React's wheel listener is passive, and a pinch (Ctrl + wheel) must
    // not fall through to Chromium's page zoom.
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      zoomBy(Math.exp(-event.deltaY * 0.01));
    };
    scroller.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      observer.disconnect();
      scroller.removeEventListener('wheel', onWheel);
    };
  }, []);

  const pagedTo = useRef<number | null>(null);

  // The page read stays in place while its size changes under a zoom.
  const width = Math.round(
    Math.min(PAGE_MAX_WIDTH, Math.max(0, paneWidth - PAGE_INSET * 2)) * zoom,
  );
  const lastWidth = useRef(width);
  useEffect(() => {
    const scroller = scrollRef.current;
    if (scroller && lastWidth.current > 0) scroller.scrollTop *= width / lastWidth.current;
    lastWidth.current = width;
  }, [width]);
  const [settledWidth, setSettledWidth] = useState(0);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSettledWidth(width);
    }, REDRAW_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [width]);

  const pages = () =>
    Array.from(scrollRef.current?.querySelectorAll<HTMLElement>('[data-page]') ?? []);
  return (
    <div className="relative h-full">
      <div
        ref={scrollRef}
        tabIndex={0}
        role="document"
        aria-label={`PDF, ${String(document.numPages)} pages`}
        className="h-full overflow-auto focus:outline-none"
        onScroll={({ currentTarget: scroller }) => {
          // The pager has already said which page it went to.
          if (scroller.scrollTop === pagedTo.current) return;
          pagedTo.current = null;
          // The page across the upper third is the one being read, and at the
          // very end it is the last.
          const { scrollTop, clientHeight, scrollHeight } = scroller;
          const line = scrollTop + clientHeight / 3;
          setCurrent(
            scrollTop + clientHeight >= scrollHeight - 1
              ? document.numPages - 1
              : Math.max(
                  0,
                  pages().findLastIndex((page) => page.offsetTop <= line),
                ),
          );
        }}
      >
        <div className="relative mx-auto flex w-fit flex-col gap-4 px-6 pb-20 pt-4">
          {width > 0 &&
            Array.from({ length: document.numPages }, (_, index) => (
              <PdfPage
                key={index}
                document={document}
                number={index + 1}
                width={width}
                drawnWidth={settledWidth || width}
                expected={firstPage}
              />
            ))}
        </div>
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center">
        <div className="pointer-events-auto">
          <FloatingBar label="PDF controls">
            {document.numPages > 1 && (
              <>
                <StagePager
                  noun="page"
                  index={current}
                  count={document.numPages}
                  onShow={(index) => {
                    pages()[index].scrollIntoView({ block: 'start' });
                    pagedTo.current = scrollRef.current?.scrollTop ?? null;
                    setCurrent(index);
                  }}
                />
                <FloatingBar.Divider />
              </>
            )}
            <StageZoom
              percent={Math.round(zoom * 100)}
              canZoomIn={zoom < MAX_ZOOM}
              canZoomOut={zoom > MIN_ZOOM}
              zoomBy={zoomBy}
              reset={() => {
                setZoom(1);
              }}
            />
          </FloatingBar>
        </div>
      </div>
    </div>
  );
}

/** One page, drawn while it is near the screen and at the screen's own sharpness. */
const PdfPage = memo(function PdfPage({
  document,
  number,
  width,
  drawnWidth,
  expected,
}: {
  document: PDFDocumentProxy;
  number: number;
  width: number;
  /** The width it is drawn for, which follows `width` once that has settled. */
  drawnWidth: number;
  /** The first page's size, held until this one's is known. */
  expected: PageSize;
}) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<PDFPageProxy | null>(null);
  const [near, setNear] = useState(false);
  const [size, setSize] = useState(expected);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const sheet = sheetRef.current;
    if (!sheet) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        setNear(entry.isIntersecting);
      },
      { root: sheet.closest('[role="document"]'), rootMargin: '100% 0px' },
    );
    observer.observe(sheet);
    return () => {
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    const sheet = sheetRef.current;
    if (!sheet) return;
    if (!near) {
      sheet.replaceChildren();
      // Frees its decoded pictures, which pdf.js otherwise keeps until it closes.
      pageRef.current?.cleanup();
      return;
    }
    let cancelled = false;
    let task: RenderTask | null = null;
    const draw = async () => {
      const page = await document.getPage(number);
      pageRef.current = page;
      if (cancelled) return;
      const natural = page.getViewport({ scale: 1 });
      setSize({ width: natural.width, height: natural.height });
      const viewport = page.getViewport({
        scale: Math.min(
          (drawnWidth / natural.width) * window.devicePixelRatio,
          Math.sqrt(MAX_PAGE_PIXELS / (natural.width * natural.height)),
        ),
      });
      // Drawn aside and swapped in, so a page being resized never blinks.
      const canvas = window.document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      canvas.className = 'block size-full';
      task = page.render({ canvas, viewport });
      await task.promise;
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- set by the cleanup
      if (cancelled) return;
      sheet.replaceChildren(canvas);
      setFailed(false);
    };
    draw().catch(() => {
      if (!cancelled) setFailed(true);
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [document, drawnWidth, near, number]);

  return (
    <div
      data-page={number}
      role="img"
      aria-label={`Page ${String(number)}${failed ? ', could not be drawn' : ''}`}
      className="relative overflow-hidden rounded-md bg-surface shadow-sm"
      style={{ width, aspectRatio: size.width / size.height }}
    >
      <div ref={sheetRef} className="size-full" />
      {failed && (
        <p className="absolute inset-0 flex items-center justify-center text-body text-muted">
          This page couldn’t be drawn
        </p>
      )}
    </div>
  );
});
