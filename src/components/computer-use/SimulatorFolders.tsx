import { Folder } from '@droidex/icons';
import { SettingRow } from '../settingsKit';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { SectionHeader } from '../ui/SectionHeader';
import { Spinner } from '../ui/Spinner';

/** The project folders whose iOS apps agents may build and use without asking. */
export function SimulatorFolders({
  folders,
  error,
  onRetry,
  onRemove,
}: {
  /** Each project's real path, or null until the list has come. */
  folders: string[] | null;
  /** Why the list could not be read or changed. */
  error: string | null;
  onRetry: () => void;
  onRemove: (folder: string) => void;
}) {
  return (
    <section className="mt-8">
      <SectionHeader
        title="iOS apps"
        description="Projects whose apps agents may build and use in the simulator without asking. Building runs the project’s own scripts on this Mac."
      />
      <Card aria-busy={!folders && !error}>
        {error && (
          <div role="alert">
            <SettingRow label={error}>
              <Button size="sm" onClick={onRetry}>
                Try again
              </Button>
            </SettingRow>
          </div>
        )}
        {!folders && !error && (
          <SettingRow
            icon={<Spinner className="size-icon-sm" aria-hidden="true" />}
            label={<span role="status">Loading projects…</span>}
          />
        )}
        {folders?.length === 0 && (
          <SettingRow
            label="No projects yet"
            description="A project is listed here once you let agents build its app from a chat."
          />
        )}
        {folders?.map((folder) => (
          <SettingRow
            key={folder}
            icon={<Folder aria-hidden className="size-icon-md shrink-0 text-muted" />}
            label={folder.split('/').findLast(Boolean) ?? folder}
            description={<span className="[overflow-wrap:anywhere]">{folder}</span>}
          >
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Remove ${folder}`}
              onClick={() => {
                onRemove(folder);
              }}
            >
              Remove
            </Button>
          </SettingRow>
        ))}
      </Card>
    </section>
  );
}
