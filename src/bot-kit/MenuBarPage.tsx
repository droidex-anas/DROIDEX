import { useEffect, useMemo, useRef, useState } from 'react';
import type { MenuBarApi, MenuBarBot, MenuBarBotSize } from '../lib/desktopContract';
import { BotMenuBarIcon } from '../menu-bar/BotMenuBarIcon';
import { PANEL_HEIGHT_PX, PANEL_WIDTH_PX, samplePanelUrl } from './samplePanel';
import { Section, Specimen } from './Specimen';

type Scheme = 'light' | 'dark';

export function MenuBarPage({ scheme }: { scheme: Scheme }) {
  return (
    <>
      <Section
        title="Icon"
        description="Its face as a template image, with a blue dot while something is unread."
      >
        <Specimen name="BotMenuBarIcon" from="../menu-bar/BotMenuBarIcon.tsx">
          <Icon />
        </Specimen>
      </Section>
      <Section title="Panel" description="The chat itself, at 380 wide. Each is a page of its own.">
        <Specimen name="MenuBarPanel" from="../menu-bar/MenuBarPanel.tsx, compact" wide>
          <PanelFrame size="compact" view="open" scheme={scheme} />
        </Specimen>
        <Specimen name="MenuBarPanel" from="../menu-bar/MenuBarPanel.tsx, expanded" wide>
          <PanelFrame size="expanded" view="open" scheme={scheme} />
        </Specimen>
        <Specimen name="MenuBarPanel" from="../menu-bar/MenuBarPanel.tsx, a peek" wide>
          <PanelFrame size="compact" view="peek" scheme={scheme} />
        </Specimen>
      </Section>
    </>
  );
}

function Icon() {
  const [bot, setBot] = useState<MenuBarBot | null>(null);
  const panel = useMemo(
    () => ({
      setBot: (next: MenuBarBot) => {
        setBot(next);
        return Promise.resolve();
      },
    }),
    [],
  );
  return (
    <div className="flex flex-col gap-3">
      <BotMenuBarIcon panel={panel satisfies Pick<MenuBarApi['panel'], 'setBot'>} />
      {bot && (
        <>
          {(
            [
              {
                bar: 'light',
                className: 'bg-white/90',
                image: 'light' in bot.icon ? bot.icon.light : bot.icon,
              },
              {
                bar: 'dark',
                className: 'light' in bot.icon ? 'bg-black/80' : 'bg-black/80 [&_img]:invert',
                image: 'dark' in bot.icon ? bot.icon.dark : bot.icon,
              },
            ] as const
          ).map(({ bar, className, image }) => (
            <div
              key={bar}
              className={`flex h-control-sm items-center gap-4 rounded-md px-3 ${className}`}
            >
              <img
                src={image.x1}
                srcSet={`${image.x1} 1x, ${image.x2} 2x`}
                alt={`On a ${bar} menu bar`}
                width={20}
                height={20}
              />
            </div>
          ))}
          <p className="text-caption text-muted">
            {bot.name}, {bot.status}
          </p>
        </>
      )}
    </div>
  );
}

function PanelFrame({
  size,
  view,
  scheme,
}: {
  size: MenuBarBotSize;
  view: 'open' | 'peek';
  scheme: Scheme;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(PANEL_HEIGHT_PX[size]);
  useEffect(() => {
    const onMessage = ({ source, data }: MessageEvent<{ type?: string; height?: number }>) => {
      if (source === frame.current?.contentWindow && data.type === 'resize' && data.height)
        setHeight(data.height);
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
    };
  }, []);
  return (
    <iframe
      ref={frame}
      title={`The panel, ${view === 'peek' ? 'a peek' : size}`}
      src={samplePanelUrl(size, view, scheme)}
      width={PANEL_WIDTH_PX}
      height={height}
      className="rounded-lg shadow-lg"
    />
  );
}
