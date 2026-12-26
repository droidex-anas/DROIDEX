import type { McpServerGroup, McpServerInfo } from '@droidex/protocol';

import { Card } from '../../components/ui/Card';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { serverSections } from './mcpServers';
import { McpServerRow, type McpServerActions } from './McpServerRow';

export function McpServerList({
  servers,
  groups,
  actions,
}: {
  servers: readonly McpServerInfo[];
  groups: readonly McpServerGroup[];
  actions: McpServerActions;
}) {
  return (
    <div className="space-y-6">
      {serverSections(servers, groups).map((section) => (
        <section key={section.id} aria-label={section.title}>
          <SectionHeader title={section.title} description={section.description} />
          <Card>
            {section.problem && (
              <p className="text-pretty px-4 py-3 text-caption text-warning">{section.problem}</p>
            )}
            {section.isLoading && section.servers.length === 0 && (
              <LoadingRow name={section.title} />
            )}
            {section.servers.map((server) => (
              <McpServerRow
                key={`${server.plugin ?? ''}:${server.name}`}
                server={server}
                servers={servers}
                actions={actions}
              />
            ))}
          </Card>
        </section>
      ))}
    </div>
  );
}

function LoadingRow({ name }: { name: string }) {
  return (
    <div role="status" aria-label={`Asking ${name}`} className="flex items-center gap-3 px-4 py-3">
      <div className="skeleton-block size-icon-md shrink-0 rounded-md" aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="skeleton-block h-3.5 w-32" aria-hidden="true" />
        <div className="skeleton-block h-2.5 w-48" aria-hidden="true" />
      </div>
    </div>
  );
}
