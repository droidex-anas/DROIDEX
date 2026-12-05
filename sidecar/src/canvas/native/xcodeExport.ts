// Xcode project export: one revision's SwiftUI sources become a real,
// buildable Xcode project the user walks away with. The project is the
// design plus a thin app entry — no relay, no injection, none of the
// canvas machinery, because none of it is the user's app.

import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** The app entry binding the design's root view, mirroring the host's contract. */
function appEntry(moduleName: string): string {
  return `import SwiftUI

@main
struct ${moduleName}App: App {
    var body: some Scene {
        WindowGroup {
            DesignRoot()
        }
    }
}
`;
}

function projectSpec(moduleName: string): string {
  return `name: ${moduleName}
options:
  bundleIdPrefix: ai.droidex.exported
targets:
  ${moduleName}:
    type: application
    platform: iOS
    deploymentTarget: "17.0"
    sources:
      - path: Sources
    settings:
      base:
        PRODUCT_BUNDLE_IDENTIFIER: ai.droidex.exported.${moduleName}
        GENERATE_INFOPLIST_FILE: YES
        INFOPLIST_KEY_UILaunchScreen_Generation: YES
        INFOPLIST_KEY_UISupportedInterfaceOrientations: UIInterfaceOrientationPortrait
        SWIFT_VERSION: "6.0"
`;
}

/** Letters, digits and nothing else, so the module name is a valid Swift type prefix. */
function moduleNameOf(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9]/g, '');
  const named = cleaned.length > 0 ? cleaned : 'CanvasDesign';
  return /^[0-9]/.test(named) ? `Design${named}` : named;
}

export interface XcodeExportResult {
  /** The folder holding the project; the .xcodeproj sits inside when xcodegen ran. */
  directory: string;
  /** Whether xcodegen generated the .xcodeproj; without it the project.yml still builds one. */
  projectGenerated: boolean;
}

/**
 * Writes one design revision as a buildable Xcode project. Swift sources land
 * under Sources/ verbatim; when xcodegen is installed the .xcodeproj is
 * generated too, so the folder opens and builds in Xcode as-is.
 */
export async function exportXcodeProject(
  name: string,
  files: Record<string, string>,
  outDir: string,
): Promise<XcodeExportResult> {
  const moduleName = moduleNameOf(name);
  const directory = join(outDir, moduleName);
  const sources = join(directory, 'Sources');
  await mkdir(sources, { recursive: true });
  for (const [path, content] of Object.entries(files)) {
    if (!path.endsWith('.swift')) continue;
    const fileName = path.split('/').pop() ?? path;
    await writeFile(join(sources, fileName), content);
  }
  await writeFile(join(sources, `${moduleName}App.swift`), appEntry(moduleName));
  await writeFile(join(directory, 'project.yml'), projectSpec(moduleName));
  try {
    await execFileAsync('xcodegen', [], { cwd: directory });
    return { directory, projectGenerated: true };
  } catch {
    // xcodegen absent: the project.yml still generates the project with one command.
    return { directory, projectGenerated: false };
  }
}
