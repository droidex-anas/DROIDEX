import { execFile } from 'node:child_process';
import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { childEnv } from '../childEnv.js';
import { runPowershell, WINDOWS_POWERSHELL, type PowershellProgram } from './windowsPowershell.js';

const execFileAsync = promisify(execFile);

const FOLDERS = ['/Applications', '/System/Applications', join(homedir(), 'Applications')];

// One process reads every app's bundle ID. Spotlight could too, but it can be
// off and leaves out some of macOS's own apps.
const READ_BUNDLE_IDS = `ObjC.import('Foundation');
function run(paths) {
  return JSON.stringify(
    paths.map((path) => ObjC.unwrap($.NSBundle.bundleWithPath(path).bundleIdentifier) ?? null),
  );
}`;
const bundleIdsSchema = z.array(z.string().nullable());

// The Start menu: shortcuts for desktop apps, and the packages from the Store.
// Every app goes by its program's name, as it does while it runs, so that one
// level covers both. A shortcut with arguments does something other than open the
// app, such as uninstall it; only Squirrel's are how its apps start.
const WINDOWS_APPS = String.raw`$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$apps=[Collections.ArrayList]::new()
function Add($name,$program,$target){
  if($name -and $program -match '([^\\/]+)\.exe$'){[void]$apps.Add(@{name=$name;bundleId=$Matches[1].ToLowerInvariant();target=$target})}
}
$shell=New-Object -ComObject WScript.Shell
foreach($folder in 'CommonPrograms','Programs'){
  Get-ChildItem -LiteralPath ([Environment]::GetFolderPath($folder)) -Filter *.lnk -Recurse -ErrorAction SilentlyContinue|%{
    try{
      $link=$shell.CreateShortcut($_.FullName)
      if(!$link.Arguments){Add $_.BaseName $link.TargetPath $_.FullName}
      elseif($link.Arguments -match '^--processStart[ =]"?([^" ]+\.exe)"?$'){Add $_.BaseName $Matches[1] $_.FullName}
    }catch{}
  }
}
try{
  $programs=@{}
  foreach($package in Get-AppxPackage){
    try{
      $manifest=[xml](Get-Content -Raw -LiteralPath (Join-Path $package.InstallLocation 'AppxManifest.xml'))
      foreach($app in $manifest.Package.Applications.Application){$programs[$package.PackageFamilyName+'!'+$app.Id]=$app.Executable}
    }catch{}
  }
  Get-StartApps|?{$programs[$_.AppID]}|%{Add $_.Name $programs[$_.AppID] ('shell:AppsFolder\'+$_.AppID)}
}catch{}
$bytes=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json @{ok=$true;data=$apps} -Depth 4 -Compress))
[Console]::OpenStandardOutput().Write($bytes,0,$bytes.Length)`;
const windowsAppsSchema = z.array(
  z.object({ name: z.string(), bundleId: z.string(), target: z.string() }),
);
// Windows opens whatever it is given, so only a shortcut or an installed package passes.
const LAUNCH_TARGET = /^(?:[a-z]:\\[^"<>|?*\r\n]+\.lnk|shell:AppsFolder\\[\w.-]+![\w.-]+)$/i;

/** The apps in the Start menu, and what opens each. */
export async function windowsInstalledApps(
  powershell: PowershellProgram = WINDOWS_POWERSHELL,
): Promise<z.infer<typeof windowsAppsSchema>> {
  const apps = windowsAppsSchema.parse(await runPowershell(powershell, WINDOWS_APPS));
  return apps.filter(({ target }) => LAUNCH_TARGET.test(target));
}

/** The apps in the Applications folders, by the names Finder shows there. */
export async function installedApps(): Promise<{ name: string; bundleId: string }[]> {
  if (process.platform === 'win32') return windowsInstalledApps();
  const found = await Promise.all(FOLDERS.map((folder) => appsIn(folder, { subfolders: true })));
  const paths = found.flat();
  if (!paths.length) return [];
  const { stdout } = await execFileAsync(
    '/usr/bin/osascript',
    ['-l', 'JavaScript', '-e', READ_BUNDLE_IDS, ...paths],
    { env: childEnv() },
  );
  const bundleIds = bundleIdsSchema.parse(JSON.parse(stdout));
  return paths.flatMap((path, index) => {
    const bundleId = bundleIds[index];
    return bundleId ? [{ name: basename(path, '.app'), bundleId }] : [];
  });
}

// Some apps sit one folder down, such as those in Utilities.
async function appsIn(folder: string, { subfolders }: { subfolders: boolean }): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch((): Dirent[] => []);
  const apps = await Promise.all(
    entries.map(async (entry) => {
      const path = join(folder, entry.name);
      if (entry.name.endsWith('.app')) return [path];
      return subfolders && entry.isDirectory() ? appsIn(path, { subfolders: false }) : [];
    }),
  );
  return apps.flat();
}
