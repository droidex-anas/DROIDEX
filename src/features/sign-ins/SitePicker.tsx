import { useState, type Ref } from 'react';
import { Search } from '@droidex/icons';

import { isEmailSite } from './emailSites';
import { SiteIcon } from './SiteIcon';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Field';
import { PickMark } from '../../components/ui/PickedMark';
import { Row } from '../../components/ui/Row';
import type { SignInSite } from '../../lib/desktopContract';

/** Rows drawn at once; search reaches the rest. */
const SHOWN = 80;

/** The sites of a browser profile, to pick the ones to import. */
export function SitePicker({
  sites,
  chosen,
  onChange,
  disabled,
  searchRef,
}: {
  /** Null while they load. */
  sites: SignInSite[] | null;
  chosen: ReadonlySet<string>;
  onChange: (chosen: ReadonlySet<string>) => void;
  disabled: boolean;
  searchRef: Ref<HTMLInputElement>;
}) {
  const [query, setQuery] = useState('');
  // A profile has cookies from hundreds of sites that were only passed through.
  // Those are found by searching for them.
  const search = query.trim().toLowerCase();
  const listed = (sites ?? []).filter((entry) => entry.signedIn || chosen.has(entry.site));
  const matches = search ? (sites ?? []).filter(({ site }) => site.includes(search)) : listed;
  const shown = matches.slice(0, SHOWN);
  const areAllChosen = matches.length > 0 && matches.every(({ site }) => chosen.has(site));

  const pick = (names: string[], isPicked: boolean) => {
    const next = new Set(chosen);
    for (const name of names) {
      if (isPicked) next.add(name);
      else next.delete(name);
    }
    onChange(next);
  };

  return (
    <div className="flex min-h-0 flex-col gap-2">
      <Input
        ref={searchRef}
        aria-label="Search sites"
        placeholder="Search sites"
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="off"
        value={query}
        disabled={disabled}
        onChange={(event) => {
          setQuery(event.target.value);
        }}
        leading={<Search className="mr-2 size-icon-sm text-muted" aria-hidden />}
      />
      <div className="flex items-center justify-between gap-2">
        <p className="text-caption tabular-nums text-muted" aria-live="polite">
          {chosen.size} of {listed.length} selected
          {[...chosen].some(isEmailSite) && ', including your email'}
        </p>
        <Button
          variant="ghost"
          size="sm"
          className="-mr-2.5"
          disabled={disabled || matches.length === 0}
          onClick={() => {
            pick(
              matches.map(({ site }) => site),
              !areAllChosen,
            );
          }}
        >
          {areAllChosen ? 'Clear all' : 'Select all'}
        </Button>
      </div>
      <div role="group" aria-label="Sites" className="-mx-2 h-72 overflow-y-auto" inert={disabled}>
        {shown.map((entry) => {
          const isChosen = chosen.has(entry.site);
          return (
            <Row
              key={entry.site}
              role="checkbox"
              aria-checked={isChosen}
              active={isChosen}
              icon={<SiteIcon site={entry.site} />}
              label={entry.site}
              meta={<SiteNote entry={entry} isChosen={isChosen} />}
              trailing={<PickMark picked={isChosen} />}
              onClick={() => {
                pick([entry.site], !isChosen);
              }}
            />
          );
        })}
        {matches.length > shown.length && (
          <p className="px-3 py-2 text-caption tabular-nums text-muted">
            {matches.length - shown.length} more. Search to find one.
          </p>
        )}
        {sites === null && <LoadingSites />}
        {sites !== null && matches.length === 0 && (
          <p className="px-3 py-2 text-body text-muted">
            {search ? `No site matches “${search}”.` : 'No signed-in sites found.'}
          </p>
        )}
      </div>
    </div>
  );
}

/** What to know before picking a site. */
function SiteNote({ entry, isChosen }: { entry: SignInSite; isChosen: boolean }) {
  if (!entry.signedIn) return 'Probably not signed in';
  if (!isEmailSite(entry.site)) return null;
  if (!isChosen) return 'Email';
  return <span className="text-warning">Agents can read your email</span>;
}

function LoadingSites() {
  return (
    <div role="status" aria-label="Loading sites" className="skeleton-delayed">
      {(['34%', '42%', '28%', '38%'] as const).map((width) => (
        <div key={width} className="flex h-control-md items-center gap-2 px-3">
          <div className="skeleton-block size-icon-md shrink-0 rounded-md" aria-hidden />
          <div className="skeleton-block h-3" style={{ width }} aria-hidden />
        </div>
      ))}
    </div>
  );
}
