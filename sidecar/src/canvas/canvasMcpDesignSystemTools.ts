// The canvas tools for design systems (kits): reading them, saving one, and
// applying one to a frame.

import { tool, type DroidTool } from '@factory/droid-sdk/node';
import { applyDesignSystem } from './applyDesignSystem.js';
import { writeReport } from './canvasAgentReport.js';
import { canvasError } from './canvasError.js';
import type { CanvasToolContext } from './canvasMcpContext.js';
import { saveKit } from './canvasMcpDesignSystemSave.js';
import {
  designSystemApplySchema,
  designSystemReadSchema,
  designSystemReadShape,
  designSystemSaveSchema,
  designSystemSaveShape,
} from './canvasMcpSchemas.js';
import { listDesignSystems, readDesignSystem } from './designSystems.js';
import { readCatalogEntries } from './kitCatalog.js';

export function canvasMcpDesignSystemTools(context: CanvasToolContext): DroidTool[] {
  return [
    tool(
      'design_system_read',
      'Read design systems (kits). list: every kit with its versions. kit: one whole kit, with its tokens’ values per mode, notes, files and examples. catalog: a kit’s ready-made components as { name, uses, icons, jsx, note, props }, all of them or the entries named; a name also matches the entries filed under it (Button matches Button / outline). When the user names or tags a component, write its jsx as given, import its uses from @droidex/design-system and its icons from lucide-react, and set a prop only to one of its options.',
      designSystemReadShape,
      (raw) =>
        context.run(raw, 'read', async (scope) => {
          const input = designSystemReadSchema.parse(raw);
          if (input.view === 'list') {
            const systems = await listDesignSystems();
            return {
              systems: systems.slice(input.offset, input.offset + input.limit),
              total: systems.length,
              selected: scope.context.designSystem,
            };
          }
          if (input.view === 'kit') return { system: await readDesignSystem(input.ref) };
          const { id, version } = input.ref ?? scope.context.designSystem;
          const { files } = await readDesignSystem({ id, version });
          return { ref: { id, version }, ...readCatalogEntries(files, input.entries) };
        }),
    ),
    tool(
      'design_system_save',
      'Save a design system (kit). A new id starts from blank, a copy, or this chat’s project files and saves as version 1: send the whole kit in that first save. A change to an existing kit becomes a proposal the user reviews: read the kit first and pass the version you read as baseVersion. Changes name tokens by name, notes by label, previews by title and images by name; a new token needs its section and group. The save compiles index.tsx, every example and catalog.json, and refuses with diagnostics naming each file and line, or catalog entry, that does not build.',
      designSystemSaveShape,
      (raw) =>
        context.run(raw, 'mutation', async (scope) =>
          saveKit(designSystemSaveSchema.parse(raw), {
            appSessionId: scope.appSessionId,
            kits: context.kits,
            projectFolder: () => context.projectFolder(scope.appSessionId),
            beforePublish: () => {
              context.turns.requireScope(scope.scopeId);
            },
          }),
        ),
    ),
    tool(
      'design_system_apply',
      'Switch one frame to a design system version and mode, at the frame’s current revision. Refuses when the frame’s source uses tokens that kit does not define. Commits a new revision and returns its build.',
      designSystemApplySchema.shape,
      (raw) =>
        context.run(raw, 'mutation', async (scope) => {
          const { mutationId, designId, expectedRevisionId, ref } =
            designSystemApplySchema.parse(raw);
          const owner = await context.workspace();
          const result = await applyDesignSystem(owner, scope, {
            mutationId,
            designId,
            expectedRevisionId,
            system: ref,
          });
          if (result.status === 'refused') {
            // A refusal has no publication receipt, so it answers only a live turn.
            context.turns.requireScope(scope.scopeId);
            const diagnostic = result.diagnostics[0];
            const code =
              diagnostic.code === 'version_mismatch' ? 'version_mismatch' : 'invalid_source';
            throw canvasError(code, diagnostic.message);
          }
          const applied = { status: 'applied', ref: { id: ref.id, version: ref.version } };
          return { ...applied, ...(await writeReport(owner, scope.canvasId, result.receipt)) };
        }),
    ),
  ];
}
