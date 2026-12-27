import { useState } from 'react';
import { CircleAlert, RefreshCw, Search, Skill } from '@droidex/icons';

import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/EmptyState';
import { Input } from '../../components/ui/Field';
import { PageHeader } from '../../components/ui/Page';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import {
  isDuplicate,
  searchSkills,
  SHARED_FOLDER,
  skillSections,
  type SkillSection,
} from './skillList';
import { SkillRow } from './SkillRow';
import { useSkills, type SkillRequests } from './useSkills';

/** Every skill the harnesses' chats can load in this folder. */
export function SkillsSettings({ cwd }: { cwd?: string }) {
  return <SkillsPage {...useSkills(cwd)} />;
}

export function SkillsPage(requests: SkillRequests) {
  const { catalog, isLoading, error } = requests;
  return (
    <div>
      <PageHeader
        title="Skills"
        description="The skills your chats can load. Turning one off applies to new DROIDEX chats and leaves each harness’s own settings as they are."
        actions={
          <Button
            variant="ghost"
            icon={RefreshCw}
            loading={isLoading}
            disabled={isLoading}
            onClick={requests.refresh}
            aria-label="Refresh skills"
          />
        }
      />
      {error && (
        <div
          role="alert"
          className="mb-6 flex items-start gap-2 rounded-lg bg-warning-soft px-3 py-2.5 text-body text-primary"
        >
          <CircleAlert className="mt-0.5 size-icon-md shrink-0 text-warning" />
          <span className="text-pretty">{error}</span>
        </div>
      )}
      {!catalog && isLoading && <Loading />}
      {catalog?.skills.length === 0 && (
        <EmptyState
          icon={Skill}
          title="No skills yet"
          description={`A skill is a folder with a SKILL.md. Put one in ${SHARED_FOLDER} to share it between harnesses.`}
        />
      )}
      {catalog && catalog.skills.length > 0 && <SkillList {...requests} catalog={catalog} />}
    </div>
  );
}

function SkillList({
  catalog: { skills, harnesses },
  ...actions
}: SkillRequests & Required<Pick<SkillRequests, 'catalog'>>) {
  const [query, setQuery] = useState('');
  const [show, setShow] = useState<'all' | 'duplicates'>('all');
  const duplicates = skills.filter(isDuplicate);
  const shown = searchSkills(show === 'all' ? skills : duplicates, query);
  const sections = skillSections(shown, harnesses);
  return (
    <>
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <Input
          type="search"
          value={query}
          aria-label="Search skills"
          placeholder="Search skills"
          leading={<Search className="mr-1.5 size-icon-sm" />}
          className="min-w-48 flex-1"
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
        <SegmentedControl
          size="md"
          label="Which skills"
          value={show}
          onChange={setShow}
          options={[
            { value: 'all', label: 'All', trailing: <Count of={skills.length} /> },
            {
              value: 'duplicates',
              label: 'Duplicates',
              trailing: <Count of={duplicates.length} />,
            },
          ]}
        />
      </div>
      <div className="space-y-6">
        {sections.map((section) => (
          <Section key={section.id} section={section} actions={actions} />
        ))}
      </div>
      {sections.length === 0 && (
        <EmptyState
          icon={Search}
          title={query.trim() ? 'No skill matches' : 'No duplicates'}
          description={
            query.trim()
              ? 'Search looks at names and descriptions.'
              : 'Every skill here has one copy.'
          }
        />
      )}
      <p className="mt-6 text-pretty text-caption text-muted">
        Skills from plugins, and those built into a harness, are not listed. A harness can still
        leave out a skill that is on, by its own rules.
      </p>
    </>
  );
}

const Count = ({ of }: { of: number }) => (
  <span className="ml-1.5 text-caption tabular-nums text-muted">{of}</span>
);

// Some people have hundreds of skills, and few of them are what they came for.
const SHOWN_AT_FIRST = 8;

function Section({
  section: { title, description, skills },
  actions,
}: {
  section: SkillSection;
  actions: Omit<SkillRequests, 'catalog'>;
}) {
  const [showsAll, setShowsAll] = useState(false);
  // One more row takes no more room than the button would.
  const shown =
    showsAll || skills.length <= SHOWN_AT_FIRST + 1 ? skills : skills.slice(0, SHOWN_AT_FIRST);
  return (
    <section aria-label={title}>
      <SectionHeader title={title} description={description} />
      <Card>
        {shown.map((skill) => (
          <SkillRow key={skill.name} skill={skill} actions={actions} />
        ))}
        {shown.length < skills.length && (
          <div className="px-2 py-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setShowsAll(true);
              }}
            >
              Show all {skills.length}
            </Button>
          </div>
        )}
      </Card>
    </section>
  );
}

function Loading() {
  return (
    <Card role="status" aria-label="Reading skills">
      {[0, 1, 2, 3].map((row) => (
        <div key={row} aria-hidden="true" className="flex items-center gap-3 px-4 py-3">
          <div className="skeleton-block size-icon-md shrink-0 rounded-md" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="skeleton-block h-3.5 w-32" />
            <div className="skeleton-block h-2.5 w-64" />
          </div>
        </div>
      ))}
    </Card>
  );
}
