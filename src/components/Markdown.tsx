import { File as FileIcon } from '@droidex/icons';
import ReactMarkdown, {
  defaultUrlTransform,
  type Components,
  type ExtraProps,
  type UrlTransform,
} from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import {
  Children,
  createContext,
  isValidElement,
  lazy,
  useContext,
  useRef,
  memo,
  type ReactElement,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react';
import { AppBlock } from './AppBlock';
import { appFencesInMarkdown, type MarkdownAppFence } from '../lib/appBlocks';
import { CodeCard, highlightFence } from './MarkdownCode';
import { markdownTableComponents } from './MarkdownTable';
import { LinkBadge } from './transcript/LinkBadge';
import { LinkPreviewCard } from './transcript/LinkPreviewCard';
import { LazyBoundary } from './ui/LazyBoundary';
import { Tooltip } from './ui/Tooltip';
import {
  AppLinkContext,
  ChatGitHubRepoContext,
  interceptLinkClick,
  LinkActionsContext,
} from './linkActions';
import { useLongPress } from '../hooks/useLongPress';
import { parseAppLink } from '../lib/appLinks';
import { describeLink, linkTextIsUrl } from '../lib/linkPresentation';
import { remarkGfmParse } from '../lib/remarkGfmParse';
import { AMONG_WORDS, remarkImageRuns } from '../lib/remarkImageRuns';
import { remarkInlineCodeRuns } from '../lib/remarkInlineCodeRuns';
import { remarkPullRequestRefs } from '../lib/remarkPullRequestRefs';
import { remarkVideoTags } from '../lib/remarkVideoTags';
import { TranscriptImage } from './media/TranscriptImage';
import { ImageStrip, type StripPicture } from './media/ImageStrip';
import { MermaidBlock, SvgCodeBlock } from './MarkdownDiagrams';
import { isVideoPath, localImageFilePath } from '../lib/localImage';
import { pathFileName } from '../lib/pathDisplay';
import { headingSlug } from '../lib/markdownHeadings';
import {
  markdownFileLinkPath,
  markdownImageReference,
  schemelessSiteUrl,
} from '../lib/markdownFileLinks';
import {
  InlineCode,
  ProseWorkspaceOnly,
  useProseFileOpen,
  useProseWorkspaceRoot,
} from './transcript/ProseFileLink';
import { cachedMarkdownOutputTree, type MarkdownOutputVariant } from '../lib/markdownOutputCache';
import { named } from '../lib/lazyNamed';

const TranscriptVideo = lazy(named(() => import('./media/TranscriptVideo'), 'TranscriptVideo'));

function reactText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!isValidElement<{ children?: ReactNode }>(node)) {
    return Children.toArray(node).map(reactText).join('');
  }
  return reactText(node.props.children);
}

function hasLanguage(className: string | undefined, language: string): boolean {
  return (
    className
      ?.split(/\s+/)
      .some((name) => name === `language-${language}` || name === `lang-${language}`) ?? false
  );
}

const isSvgLang = (className?: string) => hasLanguage(className, 'svg');
const isMermaidLang = (className?: string) => hasLanguage(className, 'mermaid');
const isAppLang = (className?: string) => hasLanguage(className, 'app');

// "lines 42-46" for a citation that carries `:42-46` or `#L42-L46`.
function fileLinkLines(href: string): string | null {
  const match = /(?::|#L)(\d+)(?:-L?(\d+))?(?::\d+)?$/.exec(href);
  if (!match) return null;
  return match[2] ? `lines ${match[1]}-${match[2]}` : `line ${match[1]}`;
}

interface HastChild {
  type: string;
  tagName?: string;
  value?: string;
  properties?: { href?: unknown };
}

// A tight list item whose first thing is a path in code, or a file citation,
// with an explanation after it.
function leadsWithFile(node: { children?: HastChild[] } | undefined): boolean {
  const children = node?.children ?? [];
  const first = children.at(0);
  if (first?.type !== 'element' || children.length < 2) return false;
  if (first.tagName === 'code') return true;
  // A web link is prose; only a link to a file is a citation.
  const href = typeof first.properties?.href === 'string' ? first.properties.href : '';
  return first.tagName === 'a' && Boolean(href) && !/^[a-z][a-z\d+.-]*:/i.test(href);
}

// The dash or colon that joined the path to its explanation on one line. A
// dash counts only with space after it, so "-5 °C" keeps its sign.
function withoutLeadingSeparator(children: ReactNode): ReactNode {
  if (!Array.isArray(children) || typeof children[1] !== 'string') return children;
  const [first, second, ...rest] = children as ReactNode[];
  return [first, (second as string).replace(/^\s*(?::|[–—-](?=\s))\s*/, ''), ...rest];
}

// The GitHub Markdown parser marks task-list nodes with these classes; reading them off the
// hast element keeps the presentation driven by the parsed markdown.
function hastClassNames(node: { properties?: { className?: unknown } } | undefined): string[] {
  const names = node?.properties?.className;
  if (Array.isArray(names)) return names.map(String);
  return typeof names === 'string' ? [names] : [];
}

/* ── Fenced content that changes while a response streams ──
   Presentation is fixed by `specMode`, which selects one of the two element
   maps built below. Everything else a fence needs changes token by token, so it
   travels through context instead of being captured in a map. */

interface FenceRenderOptions {
  allowGeneratedContent: boolean;
  buildingAppBlocks: boolean;
  cutOffAppBlocks: boolean;
  // The app fences found in the source, each carrying the line it opens on, so
  // a fence recognises itself by position rather than by counting renders.
  // Rendering one twice therefore cannot shift the building state onto its
  // neighbour. The scan is deliberately simpler than a full CommonMark parse,
  // so a fence nested deeper than it follows is absent from this list and falls
  // back to whether the response is still streaming.
  appFences: readonly MarkdownAppFence[];
}

const FenceOptionsContext = createContext<FenceRenderOptions>({
  allowGeneratedContent: true,
  buildingAppBlocks: false,
  cutOffAppBlocks: false,
  appFences: [],
});

// A fence the scan did not report cannot be judged by position, so it counts as
// unfinished for as long as the response is streaming: better a building card
// for one token than auto-playing half an app.
function appFenceIsFinished(
  fences: readonly MarkdownAppFence[],
  startLine: number | undefined,
  streaming: boolean,
): boolean {
  return fences.find((fence) => fence.startLine === startLine)?.complete ?? !streaming;
}

type HastElement = NonNullable<ExtraProps['node']>;

// The pictures of a paragraph that holds two or more and nothing else, which
// read as one strip rather than a column of full-size images.
function paragraphImages(paragraph: HastElement | undefined): StripPicture[] | null {
  const images: StripPicture[] = [];
  for (const child of paragraph?.children ?? []) {
    if (child.type === 'element' && child.tagName === 'img') {
      const { src, alt, title } = child.properties;
      if (typeof src !== 'string' || !src || isVideoPath(src)) return null;
      images.push({
        reference: src,
        ...(typeof alt === 'string' ? { alt } : {}),
        ...(typeof title === 'string' ? { title } : {}),
      });
      continue;
    }
    const blank =
      (child.type === 'element' && child.tagName === 'br') ||
      (child.type === 'text' && !child.value.trim());
    if (!blank) return null;
  }
  return images.length > 1 ? images : null;
}

function hastText(node: HastElement['children'][number]): string {
  if (node.type === 'text') return node.value;
  return 'children' in node ? node.children.map(hastText).join('') : '';
}

// The markdown parser ends every fence body with a newline the author never
// typed; keeping it would add a blank gutter line and a stray newline on copy.
function fenceText(code: HastElement): string {
  return code.children.map(hastText).join('').replace(/\n$/, '');
}

function MarkdownFence({
  className,
  specMode,
  startLine,
  codeText,
}: {
  className?: string;
  specMode: boolean;
  startLine?: number;
  codeText: string;
}) {
  const { allowGeneratedContent, buildingAppBlocks, cutOffAppBlocks, appFences } =
    useContext(FenceOptionsContext);

  if (allowGeneratedContent && isAppLang(className)) {
    const isComplete = appFenceIsFinished(appFences, startLine, buildingAppBlocks);
    return (
      <AppBlock
        source={codeText}
        isBuilding={buildingAppBlocks && !isComplete}
        isCutOff={!isComplete && (cutOffAppBlocks || !buildingAppBlocks)}
      />
    );
  }

  if (allowGeneratedContent && isMermaidLang(className)) {
    return <MermaidBlock code={codeText} />;
  }

  if (allowGeneratedContent && isSvgLang(className)) {
    return <SvgCodeBlock content={codeText} />;
  }

  return (
    <CodeCard
      code={codeText}
      className={className}
      specMode={specMode}
      highlighted={highlightFence(className, codeText)}
    />
  );
}

/* ── react-markdown element overrides ──
   react-markdown uses each entry of `components` as the JSX element type for
   the matching markdown node. A map built during the render gives every node a
   brand-new type on every render, and React answers that by unmounting and
   remounting the whole response: App iframes reload, Mermaid diagrams restart,
   images refetch, and anything the reader is interacting with is thrown away on
   every streamed token. Both maps are built once, at module load. */

// The prose anchor is a real component rather than an inline arrow so its
// hook use (the link actions) is what the linter can see: a component.
function MarkdownAnchor({
  children,
  href: destination,
  node,
}: ComponentPropsWithoutRef<'a'> & Partial<ExtraProps>): ReactNode {
  const href =
    destination === undefined ? undefined : (schemelessSiteUrl(destination) ?? destination);
  const linkActions = useContext(LinkActionsContext);
  const AppLinkTag = useContext(AppLinkContext);
  const onOpenReviewFile = useProseFileOpen();
  const workspaceRoot = useProseWorkspaceRoot();
  const anchorRef = useRef<HTMLAnchorElement>(null);
  // The link menu opens from a right-click and, on touch, from a long press.
  const linkMenuPress = useLongPress((point) => {
    if (href === undefined || !linkActions || !anchorRef.current) return;
    linkActions.openMenu(anchorRef.current, { x: point.clientX, y: point.clientY }, href);
  });
  // Agent file citations are links whose target is a local path or file URL.
  // They are workspace files, not browser pages, so the click uses the same
  // Review opening path as an inline file mention.
  const localFilePath = href === undefined ? null : markdownFileLinkPath(href, workspaceRoot);
  // A linked markdown image would otherwise produce invalid nested
  // interactive HTML (<a><button>), so the image viewer wins and the
  // redundant outer link is omitted. Inspect the parsed markdown node
  // rather than React element identity, which react-markdown wraps.
  const linkedImage = node?.children.some(
    (child) => child.type === 'element' && child.tagName === 'img',
  );
  if (linkedImage) return <>{children}</>;
  const appLink = destination === undefined ? null : parseAppLink(destination);
  if (appLink) return AppLinkTag ? <AppLinkTag link={appLink}>{children}</AppLinkTag> : children;
  if (localFilePath && onOpenReviewFile && href !== undefined) {
    const lines = fileLinkLines(href);
    return (
      <a
        href={href}
        title={localFilePath}
        className="file-chip inline-flex max-w-full items-center gap-1 rounded-xs bg-elevated px-1.5 align-baseline text-body text-primary transition-colors hover:bg-active"
        onClick={(event) => {
          event.preventDefault();
          onOpenReviewFile(localFilePath);
        }}
      >
        <FileIcon aria-hidden className="size-icon-sm shrink-0 text-muted" />
        <span className="truncate">{pathFileName(localFilePath)}</span>
        {lines ? <span className="shrink-0 text-muted">({lines})</span> : null}
      </a>
    );
  }
  // The site's mark leads the link so a list of sources can be scanned by
  // where they point. A bare URL that names its own page (a pull request,
  // an issue) shows that name instead, with its page in the hover card; a
  // link the author titled keeps their title. Links read by colour and
  // underline on hover; a bare URL may break anywhere, so it starts beside
  // its mark instead of leaving the mark alone on the line above.
  const link = href === undefined ? null : describeLink(href);
  const textIsUrl = href !== undefined && linkTextIsUrl(reactText(children), href);
  const named = textIsUrl && link?.label != null;
  const anchor = (
    <a
      ref={anchorRef}
      href={href}
      target="_blank"
      rel="noreferrer"
      // A web link's hover card names its page; a native title would cover it.
      title={link ? undefined : href}
      className="group/link text-link"
      onClick={(event) => {
        if (href !== undefined) interceptLinkClick(event, href, linkActions);
      }}
      {...(href !== undefined && linkActions ? linkMenuPress : {})}
    >
      {link ? <LinkBadge key={link.host} link={link} /> : null}
      <span
        className={`underline decoration-transparent underline-offset-2 transition-colors group-hover/link:decoration-current ${textIsUrl && !named ? 'break-all' : ''}`}
      >
        {/* A path used as a link label stays plain inline code: the link is
            the control, and a button cannot nest inside an anchor. */}
        {named ? link.label : <ProseWorkspaceOnly>{children}</ProseWorkspaceOnly>}
      </span>
    </a>
  );
  if (!link || href === undefined) return anchor;
  return (
    <Tooltip
      variant="card"
      placement="bottom"
      label={<LinkPreviewCard key={href} href={href} link={link} />}
    >
      {anchor}
    </Tooltip>
  );
}

declare module 'react' {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- JSX intrinsic elements only merge as a namespace
  namespace JSX {
    interface IntrinsicElements {
      // Only produced by remarkPullRequestRefs, and always rendered by PullRequestRef.
      'pr-ref': { number?: string; children?: ReactNode };
    }
  }
}

// A `#826` the remark plugin marked: the same link, badge and hover card as a
// pasted pull request URL, still reading `#826`. The repository is read here,
// not at parse time, because settled replies are cached as element trees.
// Without a GitHub remote the author's text renders unchanged.
function PullRequestRef({ number, children }: { number?: string; children?: ReactNode }) {
  const repo = useContext(ChatGitHubRepoContext);
  if (!repo || !number) return <>{children}</>;
  const href = `https://github.com/${repo}/pull/${number}`;
  return <MarkdownAnchor href={href}>{`#${number}`}</MarkdownAnchor>;
}

function createMarkdownComponents(specMode: boolean): Components {
  return {
    'pr-ref': PullRequestRef,
    // Headings read as structure, not as bold text: the type ladder from
    // docs/design-system/rules.md with air above each level.
    h1: ({ children }) => (
      <h1
        id={headingSlug(reactText(children))}
        className={`text-heading text-primary first:mt-0 scroll-mt-8 ${specMode ? 'mt-10 mb-4' : 'mt-6 mb-2'}`}
      >
        {children}
      </h1>
    ),
    h2: ({ children }) => (
      <h2
        id={headingSlug(reactText(children))}
        className={`text-prose font-semibold text-primary first:mt-0 scroll-mt-8 ${specMode ? 'mt-7 mb-2.5' : 'mt-5 mb-1.5'}`}
      >
        {children}
      </h2>
    ),
    h3: ({ children }) => (
      <h3
        id={headingSlug(reactText(children))}
        className={`text-prose font-semibold text-secondary first:mt-0 scroll-mt-8 ${specMode ? 'mt-5 mb-2' : 'mt-4 mb-1'}`}
      >
        {children}
      </h3>
    ),
    h4: ({ children }) => (
      <h4
        className={`text-prose font-medium text-secondary first:mt-0 ${specMode ? 'mt-4 mb-1.5' : 'mt-3.5 mb-1'}`}
      >
        {children}
      </h4>
    ),
    h5: ({ children }) => (
      <h5 className="text-prose font-medium text-secondary mt-3 first:mt-0 mb-1">{children}</h5>
    ),
    h6: ({ children }) => (
      <h6 className="text-prose font-medium text-secondary mt-3 first:mt-0 mb-1">{children}</h6>
    ),
    p: ({ children, node }) => {
      const images = paragraphImages(node);
      return images ? <ImageStrip images={images} /> : <p>{children}</p>;
    },
    ul: ({ children }) => (
      <ul
        className={`marker:text-muted ${specMode ? 'list-disc pl-6 space-y-2' : 'list-disc pl-5 space-y-1'}`}
      >
        {children}
      </ul>
    ),
    ol: ({ children }) => (
      <ol
        className={`marker:text-muted ${specMode ? 'list-decimal pl-6 space-y-2' : 'list-decimal pl-5 space-y-1'}`}
      >
        {children}
      </ol>
    ),
    // A GFM task item carries its own checkbox, so it drops the bullet marker
    // and lets the checkbox lead the line instead.
    li: ({ children, node }) => {
      const taskItem = hastClassNames(node).includes('task-list-item');
      const fileFirst = leadsWithFile(node);
      return taskItem ? (
        <li className="list-none pl-0">{children}</li>
      ) : (
        <li
          className={`${specMode ? 'pl-1' : 'pl-0.5 [&>ol]:mt-1 [&>ul]:mt-1'} ${fileFirst ? 'md-path-first' : ''}`}
        >
          {fileFirst ? withoutLeadingSeparator(children) : children}
        </li>
      );
    },
    input: ({ checked }) => (
      <input
        type="checkbox"
        defaultChecked={checked}
        disabled
        className="mr-1.5 size-3 align-middle accent-accent"
      />
    ),
    strong: ({ children }) => <strong className="font-semibold text-primary">{children}</strong>,
    em: ({ children }) => <em className="italic">{children}</em>,
    del: ({ children }) => (
      <del className="line-through decoration-muted/80 text-secondary">{children}</del>
    ),
    a: MarkdownAnchor,
    blockquote: ({ children }) => (
      <blockquote
        className={`rounded-lg bg-surface text-secondary ${specMode ? 'px-4 py-3 my-4' : 'px-3.5 py-2 my-2.5'}`}
      >
        {children}
      </blockquote>
    ),
    // Without this, react-markdown emits a bare <img src="/abs/path">,
    // which the renderer origin cannot resolve; TranscriptImage routes
    // local paths through the desktop image source and bounds the preview.
    img: ({ src, alt, title, node }) => {
      if (typeof src !== 'string') return null;
      if (isVideoPath(src))
        return (
          <LazyBoundary
            loading={<span className="my-4 block aspect-video w-full rounded-lg bg-surface" />}
            error={
              <span className="text-body text-muted">
                The video player didn’t load. Reload the window to try again.
              </span>
            }
          >
            <TranscriptVideo reference={src} label={alt} />
          </LazyBoundary>
        );
      return (
        <TranscriptImage
          reference={src}
          alt={alt}
          title={title}
          small={node?.properties[AMONG_WORDS] !== undefined}
        />
      );
    },
    hr: () => <hr className={`border-0 h-px bg-divider/25 ${specMode ? 'my-8' : 'my-4'}`} />,
    // A fence is the only markdown that produces <pre>, so <pre> owns block
    // code and <code> is always inline. A fence without a language therefore
    // still gets a code card instead of inline code on every line, and each
    // fenced renderer owns its frame, avoiding invalid <pre><div> nesting.
    pre: ({ children, node }) => {
      const fence = node?.children.at(0);
      if (fence?.type !== 'element' || fence.tagName !== 'code') return <pre>{children}</pre>;
      const classNames = hastClassNames(fence);
      return (
        <MarkdownFence
          className={classNames.length > 0 ? classNames.join(' ') : undefined}
          specMode={specMode}
          startLine={fence.position?.start.line}
          codeText={fenceText(fence)}
        />
      );
    },
    // Inside a transcript, an inline mention that names a file opens it in Review.
    code: ({ children }) => <InlineCode>{children}</InlineCode>,
    ...markdownTableComponents(specMode),
  };
}

// react-markdown strips unknown URL schemes before the anchor component sees
// them. Keep URLs that unambiguously name a local file so transcript citations
// can open in Review, and links to things in DROIDEX; every other URL keeps the
// default safe-scheme filtering.
const urlTransform: UrlTransform = (url, key) => {
  if (key === 'src') return markdownImageReference(url) ?? defaultUrlTransform(url);
  if (key === 'href' && (localImageFilePath(url) || parseAppLink(url))) return url;
  return defaultUrlTransform(url);
};

// Pull request numbers are marked first, so a run of them in inline code keeps
// one link per number instead of joining into one span.
const REMARK_PLUGINS = [remarkGfmParse, remarkPullRequestRefs, remarkInlineCodeRuns];
// For text the user typed line by line (their own messages, the composer
// preview): every Enter they pressed stays a visible break, the way GitHub
// renders issue comments, instead of collapsing into prose paragraphs.
const REMARK_BREAKS_PLUGINS = [
  remarkGfmParse,
  remarkBreaks,
  remarkPullRequestRefs,
  remarkInlineCodeRuns,
];
// Where pictures are left out, a video's tag stays the text its author wrote.
const REMARK_PICTURE_PLUGINS = [remarkVideoTags, remarkImageRuns];
const CHAT_COMPONENTS = createMarkdownComponents(false);
const SPEC_COMPONENTS = createMarkdownComponents(true);

// Chat and spec text both read in `prose`; a spec only gives its blocks more air.
export function markdownShellClass(specMode: boolean): string {
  return `md-shell min-w-0 max-w-full text-prose break-words ${specMode ? 'md-shell-spec' : ''}`;
}

export type MarkdownFenceFlags = Omit<FenceRenderOptions, 'appFences'>;

export function markdownFenceOptions(
  source: string,
  flags: MarkdownFenceFlags,
): FenceRenderOptions {
  return { ...flags, appFences: appFencesInMarkdown(source) };
}

// react-markdown's `Markdown` is documented as a synchronous component: no
// hooks, no state, a pure function from options to the rendered element tree.
// Calling it as a function skips only the fiber React would wrap around it,
// and the tree it returns is immutable — safe to build once and share across
// any number of mounts. Everything per-row (fence building state, file-link
// handlers) reaches components through context at render time, not through
// the tree, so a shared tree never captures one row's behavior.
function renderMarkdownOutput(source: string, variant: MarkdownOutputVariant): ReactElement {
  return ReactMarkdown({
    children: source,
    disallowedElements: variant.allowImages ? undefined : ['img'],
    remarkPlugins: [
      ...(variant.breaks ? REMARK_BREAKS_PLUGINS : REMARK_PLUGINS),
      ...(variant.allowImages ? REMARK_PICTURE_PLUGINS : []),
    ],
    urlTransform,
    components: variant.specMode ? SPEC_COMPONENTS : CHAT_COMPONENTS,
  });
}

export function MarkdownTree({
  children,
  specMode,
  fenceOptions,
  allowImages = true,
  breaks = false,
  cacheOutput = false,
}: {
  children: string;
  specMode: boolean;
  fenceOptions: FenceRenderOptions;
  allowImages?: boolean;
  breaks?: boolean;
  cacheOutput?: boolean;
}) {
  const variant = { specMode, breaks, allowImages };
  const output = cacheOutput
    ? cachedMarkdownOutputTree(children, variant, () => renderMarkdownOutput(children, variant))
    : renderMarkdownOutput(children, variant);
  return <FenceOptionsContext.Provider value={fenceOptions}>{output}</FenceOptionsContext.Provider>;
}

// One renderer for everything markdown in the app. `authored` is the only
// difference between a prompt the user typed and a model's reply: their Enters
// stay visible breaks, and their fences stay code instead of launching
// generated-content runtimes. Both sides then share the same typography,
// spacing, tables and code cards, so a sent message reads like the reply to it.
//
// Every caller of this component renders settled text, so the parsed output
// tree comes from the shared LRU: unmounting and remounting a row — scrolling
// it out and back in, switching sessions — no longer re-parses the source.
function MarkdownImpl({
  children,
  specMode = false,
  authored = false,
  allowImages = true,
  allowGeneratedContent = !authored,
  buildingAppBlocks = false,
  cutOffAppBlocks = false,
}: {
  children: string;
  specMode?: boolean;
  authored?: boolean;
  allowGeneratedContent?: boolean;
  allowImages?: boolean;
  buildingAppBlocks?: boolean;
  cutOffAppBlocks?: boolean;
}) {
  const flags = { allowGeneratedContent, buildingAppBlocks, cutOffAppBlocks };
  const tree = (
    <div className={markdownShellClass(specMode)}>
      <MarkdownTree
        specMode={specMode}
        fenceOptions={markdownFenceOptions(children, flags)}
        allowImages={allowImages}
        breaks={authored}
        cacheOutput
      >
        {children}
      </MarkdownTree>
    </div>
  );
  // Text the user typed names files they already have in front of them, so a
  // prompt bubble stays reading matter: its mentions stay plain inline code.
  return authored ? <ProseWorkspaceOnly>{tree}</ProseWorkspaceOnly> : tree;
}

export const Markdown = memo(MarkdownImpl);
