import { useMemo, useRef, useState } from 'react';
import { Check, ChevronDown } from '@droidex/icons';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';
import { Menu } from '../ui/Menu';
import { createGitWorktree } from '../../lib/git';
import { useBusyAction } from '../../hooks/useBusyAction';
import { toast } from '../../lib/toast';
import type { GitBranchList, GitEnvironment } from '../../types/vcs';

// Branch-backed worktrees are the persistent counterpart to a chat-owned
// temporary worktree: the user names the branch, and the checkout stays until
// they remove it explicitly.
export function BranchWorktreeCreateForm({
  cwd,
  env,
  branches,
  onCancel,
  onCreated,
}: {
  cwd: string;
  env: GitEnvironment | null;
  branches: GitBranchList | null;
  onCancel: () => void;
  onCreated: (path: string, branch: string) => void;
}) {
  const baseRef = useRef<HTMLButtonElement>(null);
  const [name, setName] = useState('');
  const defaultBase = env?.defaultRef ?? env?.branch ?? env?.defaultBranch ?? 'main';
  const [baseChoice, setBaseChoice] = useState<string | null>(null);
  const [pickingBase, setPickingBase] = useState(false);
  const { busy, run } = useBusyAction();
  const base = baseChoice ?? defaultBase;

  const baseOptions = useMemo(() => {
    const remoteFirst = [...(branches?.remote ?? [])].sort((a, b) => {
      if (a.name === env?.defaultRef) return -1;
      if (b.name === env?.defaultRef) return 1;
      return 0;
    });
    return Array.from(
      new Set([
        defaultBase,
        ...(branches?.local ?? []).map((branch) => branch.name),
        ...remoteFirst.map((remote) => remote.name),
      ]),
    );
  }, [branches, defaultBase, env?.defaultRef]);

  const doCreate = () =>
    run(async () => {
      const branch = name.trim();
      if (!branch) return;
      try {
        const res = await createGitWorktree(cwd, { branch, base, newBranch: true });
        if (res.ok && res.path) {
          toast.success(`Created worktree ${branch}`);
          setName('');
          setBaseChoice(null);
          onCreated(res.path, res.branch ?? branch);
        } else if (res.reason === 'exists') {
          toast.error('A worktree already exists at that path');
        } else {
          toast.error(res.message ?? 'Could not create worktree');
        }
      } catch {
        toast.error('Could not create worktree');
      }
    });

  return (
    <div className="space-y-1.5">
      <Input
        variant="compact"
        autoFocus
        value={name}
        onChange={(event) => {
          setName(event.target.value);
        }}
        onKeyDown={(event) => event.key === 'Enter' && !pickingBase && void doCreate()}
        placeholder="new-branch-name"
        aria-label="New branch name"
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="off"
      />
      <button
        ref={baseRef}
        onClick={() => {
          setPickingBase((value) => !value);
        }}
        aria-haspopup="menu"
        aria-expanded={pickingBase}
        className="flex w-full items-center gap-1.5 rounded-md bg-field px-2.5 py-1.5 text-label text-secondary hover:bg-active"
      >
        <span className="text-muted">Base</span>
        <span className="flex-1 truncate text-left text-primary">{base}</span>
        <ChevronDown
          className={`size-icon-sm transition-transform ${pickingBase ? 'rotate-180' : ''}`}
        />
      </button>
      <Menu
        open={pickingBase}
        onClose={() => {
          setPickingBase(false);
        }}
        anchorRef={baseRef}
        label="Base branch"
        placement="bottom-start"
        width={248}
      >
        {baseOptions.map((option) => (
          <Menu.Item
            key={option}
            onSelect={() => {
              setBaseChoice(option);
            }}
          >
            <span className="flex-1 truncate">{option}</span>
            {option === base && <Check aria-hidden="true" className="size-icon-sm text-accent" />}
          </Menu.Item>
        ))}
      </Menu>
      <div className="flex items-center justify-end gap-1.5">
        <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          variant="primary"
          size="sm"
          loading={busy}
          disabled={!name.trim() || busy}
          onClick={() => void doCreate()}
        >
          Create worktree
        </Button>
      </div>
    </div>
  );
}
