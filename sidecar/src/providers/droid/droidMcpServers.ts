import { readFactoryMcpServers } from '../../FactoryMcpConfig.js';
import { configuredServer } from '../mcpConfig.js';
import {
  EVERY_TRANSPORT,
  homeRelative,
  type HarnessMcp,
  type ListedMcpServer,
} from '../mcpListing.js';

export const droidMcp: HarnessMcp = {
  list: (cwd) => {
    const { servers, problems } = readFactoryMcpServers(cwd);
    return [
      ...servers.map(({ config, path, project }) => {
        const transport =
          'url' in config
            ? {
                type: config.type,
                url: config.url,
                ...(config.headers.length
                  ? {
                      headers: Object.fromEntries(
                        config.headers.map(({ name, value }) => [name, value]),
                      ),
                    }
                  : {}),
              }
            : {
                command: config.command,
                args: config.args,
                ...(Object.keys(config.env).length ? { env: config.env } : {}),
              };
        return {
          ...configuredServer(config.name, transport, homeRelative(path), project),
          shared: true,
        };
      }),
      ...problems.map(
        ({ name, path, message }): ListedMcpServer => ({
          name: name ?? homeRelative(path),
          origin: homeRelative(path),
          shared: true,
          status: 'failed',
          error: message,
          fixed: 'No chat gets it until this is fixed.',
        }),
      ),
    ];
  },
  sentAtStart: ({ name, tools = [] }) => tools.map((tool) => `${name}__${tool.name}\n`).join(''),
  sharedTransports: EVERY_TRANSPORT,
};
