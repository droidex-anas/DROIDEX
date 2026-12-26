import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { classifyGatePrompt, type GateClassification, type GatePrompt } from './gateNet.js';

const context = {
  worktree: '/tmp/wt',
  homeDir: '/home/worker',
  defaultBranch: 'trunk',
  currentBranch: 'task/T1',
};

function check(
  kind: GateClassification['kind'],
  request: GatePrompt,
  currentBranch = context.currentBranch,
) {
  const result = classifyGatePrompt(request, { ...context, currentBranch });
  const label = JSON.stringify({ request, currentBranch });
  assert.equal(result.kind, kind, label);
  if (result.kind === 'none') assert.equal(result.reason, null, label);
  else assert.ok(result.reason.trim(), label);
}

function commands(kind: GateClassification['kind'], commands: string[]) {
  for (const command of commands) check(kind, { command });
}

test('empty details stop for approval, but a path or tool name is readable on its own', () => {
  check('unreadable', {});
  check('unreadable', { command: ' \n', toolName: ' ', filePaths: ['', '\t'], mcpTool: '  ' });
  check('unreadable', { toolKind: 'shell' });
  check('unreadable', { toolKind: 'mcp', mcpServer: 'calendar' });
  check('none', { toolName: 'Read' });
  check('none', { filePaths: [' ', 'README.md'] });
  check('none', { mcpTool: 'change_goal' });
});

test('each command in a chain can stop an otherwise allowed prompt', () => {
  for (const separator of ['&&', '||', ';', '|', '\n']) {
    check('deploy', { command: `git status ${separator} npm publish ${separator} npm test` });
  }
  commands('deploy', [
    'sudo env FOO=1 npx vercel',
    'sudo -u worker env -i -u OLD PATH=/bin:/usr/bin pnpm dlx wrangler publish',
    'FOO="a b" bunx --yes netlify deploy',
    'env -- uvx --from twine twine upload dist/*',
    'sh -c "npm test && vercel --prod"',
    `sudo /bin/bash -lc 'env APP=one zsh -c "git status; flyctl deploy"'`,
    'echo "$(printf "%s" "$(npx vercel)")"',
    'echo `docker push image`',
    '(git status; (firebase deploy))',
    '> build.log npm publish',
    "bash <<'EOF'\nnpm publish\nEOF",
    "cat <<'EOF' | sh\nnpm publish\nEOF",
    "cat > notes.md <<'EOF' && npm test\nDon't publish yet.\nEOF\nnpm publish",
    'npm test > build.log 2>&1 && npm publish &> publish.log',
  ]);
  commands('none', [
    `printf '%s' '$(vercel) && gh pr merge; git push origin main'`,
    'echo "hello | vercel" # && npm publish',
    'echo \\`vercel\\`',
    'bash -c "echo \\"hello; vercel\\""',
    'git status && npm test | cat',
  ]);
});

test('pushes use destination refs, including multiple refs, not the source or a branch name prefix', () => {
  commands('merge-to-main', [
    'gh pr merge',
    'git push --force',
    'git push -f origin feature',
    'git push --force-with-lease',
    'git push --force-with-lease=topic origin topic',
    'git push origin +HEAD:topic',
    'gh pr merge 12 --squash',
    'GH=/opt/homebrew/bin/gh; $GH pr merge 12 --squash',
    'git push origin main',
    'git push -f origin HEAD:master',
    'git -C /tmp/wt push --force origin +task/T1:refs/heads/trunk',
    'git push --set-upstream origin refs/heads/main',
    'git push origin task/T1 HEAD:main',
    'gh api repos/o/r/merges -f head=topic',
    'gh api --method PUT /repos/o/r/pulls/123/merge',
  ]);
  commands('delete', [
    'git reset --hard',
    'git -C . reset --hard HEAD',
    'git branch -D other',
    'git branch --delete --force other',
    'git branch -f topic HEAD',
    'git stash drop',
    'git worktree remove ../other',
    // Git takes the end of another worktree's path for its name.
    'git worktree remove --force other/app',
    'git worktree remove ./"$OTHER"',
    'git worktree list | cut -c1-9 | xargs git worktree remove --force',
    'git update-ref -d refs/heads/other',
  ]);
  commands('none', [
    'git branch --show-current',
    'git branch -d merged',
    'git branch topic',
    'git stash pop',
    'git worktree list',
    'git worktree remove --force ./scratch',
  ]);
  for (const branch of ['main', 'master', 'trunk']) {
    for (const command of [
      'git push',
      'git push origin',
      'git push -u origin',
      'git push --force origin HEAD',
      'git push origin @',
    ]) {
      check('merge-to-main', { command }, branch);
    }
    check('none', { command: 'git push origin main:task/T1' }, branch);
  }
  commands('none', [
    'git push',
    'git push -u origin task/T1',
    'git push origin HEAD',
    'git push origin main-fix',
    'git push origin refs/tags/main',
    'gh pr view',
    'gh pr checks',
    'gh pr create --title "Deploy"',
  ]);
});

test('deploys include platform releases, infrastructure changes and package publication', () => {
  commands('deploy', [
    'vercel',
    'vercel --prod',
    'vercel deploy .',
    'vercel promote deployment',
    'vercel redeploy deployment',
    'vercel rollback deployment',
    'vercel rolling-release approve',
    'netlify deploy',
    'fly deploy',
    'flyctl deploy',
    'firebase deploy',
    'wrangler deploy',
    'wrangler publish',
    'railway up',
    'heroku releases:rollback v2',
    'heroku releases:retry v2',
    'heroku container:release web',
    'heroku rollback',
    'git push heroku HEAD:main',
    'kubectl -n staging apply -f service.yaml',
    'kubectl create job',
    'kubectl rollout restart deploy/api',
    'kubectl set image deployment/api api=v2',
    'helm install app .',
    'helm upgrade app .',
    'terraform apply',
    'pulumi up',
    'serverless deploy',
    'sam deploy',
    'eas submit',
    'eas update',
    'docker push app',
    'npm publish',
    'pnpm publish',
    'yarn publish',
    'cargo publish',
    'twine upload dist/*',
    'gh release create v1',
    'gh workflow run build',
  ]);
  commands('none', [
    'vercel ls',
    'vercel env ls',
    'vercel inspect',
    'vercel whoami',
    'heroku releases',
    'kubectl set env',
    'npm run publish',
    'terraform plan',
    'gh release view',
  ]);
});

test('only deletions with a target beyond the worktree boundary need a gate', () => {
  commands('delete', [
    'rm -rf build ../data',
    'rm -- "/tmp/wt2/a file"',
    'rmdir sub/../../other',
    'unlink ~/old',
    'shred -u /tmp/data',
    'trash ~',
    'find -L . ../outside -name x -delete',
    'git clean -fdx -- ../sibling',
    'git -C /tmp/wt2 clean -fd',
    'rm -rf "$HOME/Downloads/old"',
    'D=~/Downloads/old; rm -rf "${D}"',
    'if true; then export D=$HOME/x; fi; rm -rf $D',
    'for f in build ~/Downloads/*.dmg; do rm "$f"; done',
    "find ~/Downloads -name '*.dmg' -exec rm {} +",
    "find ~/Downloads -name '*.dmg' -print0 | xargs -0 -n 1 rm",
    'cd ~/Downloads && ls | grep dmg | xargs rm',
    'grep -rl draft ~/notes | xargs rm',
    `bash -c 'rm -rf "$HOME/Downloads/old"'`,
    `eval 'rm -rf ~/Downloads/old'`,
    'clean="rm -rf ~/Downloads/old"; eval "$clean"',
    'rsync -a --delete ./out/ ~/Documents/site/',
    'rsync -a --remove-source-files ~/photos/ ./photos/',
    'src=host:/photos/; rsync -a --remove-source-files "$src" ./photos/',
    'find ~/Downloads | while IFS= read -r f; do rm "$f"; done',
    'rm -rf $(find ~/Downloads -name "*.dmg" 2>/dev/null | head -1)',
    'rm -rf $(ls dist; find . ~/Downloads -name "*.dmg")',
    'for f in $(ls -d "$HOME/Downloads"/*.dmg); do rm "$f"; done',
    'time -p rm -rf ~/x',
    'nohup timeout -k 5 60 nice -n 5 rm -rf ~/x',
    'find ~/Downloads -name "*.dmg" | while read -r f; do rm "$f"; done',
    "find ~/Downloads -type f -exec sh -c 'rm {}' \\;",
    'git -C ~/repo restore .',
    'git -C ~/repo checkout -- .',
    'cd "$HOME/repo" && git switch --discard-changes topic',
  ]);
  commands('none', [
    'rm -rf build',
    'T=$(mktemp -d); rm -rf "$T"',
    'for f in *.tmp; do rm "$f"; done',
    "find . -name '*.tmp' -exec rm {} +",
    'rm -rf $(find . -name dist -type d)',
    'git ls-files -o | xargs rm',
    'git ls-files -o | while read -r f; do rm "$f"; done',
    'rm -rf "$TMPDIR/scratch"',
    `bash -c 'export HOME="$PWD/.home"; rm -f "$HOME/test.log"'`,
    "rg -l -0 -F '/usr/include' build/ | xargs -0 rm -f",
    'rsync -an --delete dist/ ~/preview/',
    "find ~/notes -name '*.md' -exec grep -l tea {} +",
    'rsync -a --delete ~/site/ ./out/',
    'git restore .',
    'git checkout -- src',
    'git -C ~/repo restore --staged .',
    'rm /tmp/wt/folder/../file',
    'rm ../wt/file',
    'rm ..hidden',
    'find . -name "*.tmp" -delete',
    'find /tmp -name x',
    'git clean -fdx',
    'git clean -- build/',
  ]);
  check('delete', { toolKind: 'delete', filePaths: ['a', '/tmp/wt2/a'] });
  check('delete', { toolKind: 'delete', filePaths: ['~/other'] });
  check('none', { toolKind: 'delete', filePaths: ['a', '/tmp/wt/sub/../file'] });
  check('none', { toolKind: 'edit', filePaths: ['../other'] });
  assert.equal(
    classifyGatePrompt({ command: 'rm ~/wt/file' }, { worktree: '/tmp/wt', homeDir: '/tmp' }).kind,
    'none',
  );
});

test('a deletion through a link counts where the link leads', async (t) => {
  const worktree = await mkdtemp(join(tmpdir(), 'droidex-gate-link-'));
  t.after(() => rm(worktree, { recursive: true, force: true }));
  await symlink('/usr/local', join(worktree, 'out'));
  const kindOf = (command: string) =>
    classifyGatePrompt({ command }, { ...context, worktree }).kind;
  assert.equal(kindOf('rm out/notes.txt'), 'delete');
  assert.equal(kindOf('rm out'), 'none');
});

test('a checkout by path restores files, which only the agent’s own worktree can lose freely', async (t) => {
  const theirs = await mkdtemp(join(tmpdir(), 'droidex-gate-checkout-'));
  t.after(() => rm(theirs, { recursive: true, force: true }));
  await writeFile(join(theirs, 'notes.txt'), '');
  const kindOf = (command: string, worktree = context.worktree) =>
    classifyGatePrompt({ command }, { ...context, worktree }).kind;
  assert.equal(kindOf(`git -C ${theirs} checkout notes.txt`), 'delete');
  assert.equal(kindOf(`git -C ${theirs} checkout feature`), 'none');
  assert.equal(kindOf('git checkout notes.txt', theirs), 'none');
});

test('remote ref, release, repository and SQL deletions are independent of local paths', () => {
  commands('delete', [
    'git push --delete origin topic',
    'git push origin :main',
    'git push origin --delete task/T1',
    'gh repo delete o/r',
    'gh release delete v2',
    'psql -c "dRoP TABLE jobs;"',
    'mysql -e "truncate table jobs"',
    `sqlite3 db 'DROP VIEW v;'`,
  ]);
  commands('none', ['psql -c "SELECT dropdown FROM t"', 'mysql -e "SHOW TABLES"']);
});

test('cloud provisioning and creating Stripe payments require spending approval', () => {
  commands('spend', [
    'aws ec2 run-instances',
    'aws --region us-west-2 s3api create-bucket',
    'aws --no-cli-auto-prompt ec2 run-instances',
    'aws --cli-auto-prompt s3api create-bucket',
    'gcloud compute instances create vm',
    'gcloud run deploy service',
    'az vm create',
    'stripe charges create',
    'stripe payment_intents create',
    'stripe subscriptions create',
  ]);
  commands('none', [
    'aws ec2 describe-instances',
    'gcloud run services list',
    'stripe charges list',
    'stripe customers create',
  ]);
});

test('MCP matches tool tokens, not server names or substrings', () => {
  for (const mcpTool of [
    'purchase',
    'make_payment_pay',
    'cart.checkout',
    'placeOrder',
    'subscribe-user',
  ]) {
    check('spend', { mcpTool });
  }
  for (const mcpTool of [
    'send_mail',
    'chat.post',
    'REPLY',
    'publish-post',
    'newMessage',
    'email',
    'tweet',
    'github__create_issue',
    'issue_comment',
    'pr_comment',
  ]) {
    check('send-outside', { toolKind: 'mcp', mcpTool });
  }
  check('send-outside', { toolKind: 'mcp', toolName: 'sendMessage' });
  check('spend', { toolName: 'mcp__store__place_order' });
  for (const mcpTool of ['payload', 'border', 'display', 'posture', 'resend', 'get_subscriber']) {
    check('none', { mcpServer: 'pay', mcpTool });
  }
});

test('HTTP writes check the actual host, not the payload or a loopback prefix', () => {
  commands('send-outside', [
    'curl -X POST https://example.org',
    'curl --request PUT https://example.org',
    'curl -XDELETE https://example.org',
    'curl -d x=1 https://example.org',
    'curl --data-raw=x https://example.org',
    'curl --data-binary @file https://example.org',
    'curl -F file=@x https://example.org',
    'curl --form x=y https://example.org',
    'curl --upload-file file https://example.org',
    'curl --json "{}" https://example.org',
    'curl -d "$(echo x)" https://example.org',
    'curl -d "" https://example.org',
    'wget --method=PATCH https://example.org',
    'http POST example.org key=value',
    'http example.org key=value',
    'xh PUT https://example.org',
    'curl -d x http://localhost.example.org',
    'curl -d x http://localhost@remote.example.org',
    'curl -d x http://localhost http://example.org',
  ]);
  commands('none', [
    'curl https://example.org',
    'curl -X GET https://example.org',
    'curl -X HEAD https://example.org',
    'curl -X POST http://localhost:3000/api',
    'curl --request POST http://127.0.0.1:8080',
    'curl -X POST http://[::1]:4000',
    'curl -X POST ::1',
    'curl -H "Content-Type: application/json" --json "{}" localhost:3000',
    'http POST localhost:3000 key=value',
    'http GET https://example.org?q=test',
    'xh GET example.org',
  ]);
});

test('GitHub writes exclude PR creation but not edits or comments', () => {
  commands('send-outside', [
    'gh issue create',
    'gh issue comment 1',
    'gh pr comment 2',
    'gh pr review 3',
    'gh api -X POST repos/o/r/issues',
    'gh api --method=PATCH repos/o/r/pulls/1',
    'gh api repos/o/r/pulls -X PUT',
    'gh api -XDELETE repos/o/r/issues/2',
    'gh api -f body=test repos/o/r/issues',
    'gh api repos/o/r/issues -F body=@file',
    'gh api --field body=x repos/o/r/issues',
    'gh api --raw-field=body=x repos/o/r/issues',
    'gh api repos/o/r/issues --input file',
  ]);
  commands('none', [
    'gh api --method POST repos/o/r/pulls -f title=test',
    'gh api -f title=x /repos/o/r/pulls',
    'gh api -X GET repos/o/r/issues',
    'gh api repos/o/r/pulls/12',
    'gh api repos/o/r/merges',
    'gh api repos/o/r/pulls/1/merge',
  ]);
});

test('email and outbound transfers gate, but local copies and downloads do not', () => {
  commands('send-outside', [
    'mail team',
    'sendmail team',
    'scp file user@host:path',
    'rsync -a dir/ host:/tmp/',
    'rsync -a dir/ host::module/ --password-file credentials',
  ]);
  commands('none', ['scp host:file .', 'rsync -a dir/ backup/']);
});

test('bulk pushes can update the default branch from a task branch', () => {
  commands('merge-to-main', [
    'git push --all origin',
    'git push --mirror origin',
    'git push --branches origin',
    'git push origin :',
  ]);
});

test('shell bodies survive an option terminator and balanced substitution groups', () => {
  commands('deploy', [
    "bash -ec -- 'npm publish'",
    'echo "$( (git status); npm publish )"',
    'echo "$(printf "%s" ")"; (git status); npm publish)"',
  ]);
});

test('shell control keywords do not hide the command that follows', () => {
  commands('deploy', [
    'if npm publish; then true; fi',
    'if true; then npm publish; fi',
    'if true; then true; elif npm publish; then true; fi',
    'if true; then true; else npm publish; fi',
    'while true; do npm publish; done',
    '{ npm publish; }',
    '! npm publish',
  ]);
});

test('deletion paths use the current directory of each shell or pipeline branch', () => {
  commands('delete', [
    'cd && rm artifact.tmp',
    'cd ../other && rm artifact.tmp',
    'cd ../other; rm artifact.tmp',
    'cd ../other\nrm artifact.tmp',
    'env -C ../other rm artifact.tmp',
    'env --chdir=../other rm artifact.tmp',
    'git -C ~/other clean -fd',
    'cd ~/other && git clean -fd',
    'env -C ~/other sh -c "rm artifact.tmp"',
    'cd ../other && git -C sub clean -fd',
    'cd ../other; echo x | rm artifact.tmp',
  ]);
  commands('none', [
    'cd | rm artifact.tmp',
    'cd ../other | rm artifact.tmp',
    'echo x | cd ../other; rm artifact.tmp',
    'cd ../other & rm artifact.tmp',
    'echo "$(cd ../other)"; rm artifact.tmp',
    '(cd ../other); rm artifact.tmp',
    'env -C ../other true; rm artifact.tmp',
    'cd ../other && cd ../wt && rm artifact.tmp',
    'cd ~/other; git -C /tmp/wt clean -fd',
  ]);
  assert.equal(
    classifyGatePrompt(
      { command: 'cd; rm artifact.tmp' },
      { worktree: join(homedir(), 'worktree') },
    ).kind,
    'delete',
  );
});

test('curl reads grouped short options and uses the last explicit method', () => {
  commands('send-outside', [
    'curl -sd x=1 https://example.invalid',
    'curl -sF file=@fixture https://example.invalid',
    'curl -X GET -X POST https://example.invalid',
  ]);
  commands('none', [
    'curl -X POST --request=HEAD https://example.invalid',
    'curl -H "Test: -d" https://example.invalid',
  ]);
});

test('curl classifies each transfer with its own method, body and URLs', () => {
  commands('send-outside', [
    'curl -X POST https://example.invalid --next -X GET http://localhost',
    'curl https://example.invalid -: -X POST https://example.org',
  ]);
  commands('none', [
    'curl -d x=1 http://localhost -: https://example.invalid',
    'curl https://example.invalid --next -d x=1 http://localhost',
  ]);
});

test('wrapped deploys and positional Vercel targets require approval', () => {
  commands('deploy', [
    'command npm publish',
    'exec npm publish',
    'npx -y vercel@latest --prod',
    'npm exec -- vercel@latest --prod',
    'pnpm dlx vercel@latest .',
    'bunx vercel@latest .',
    'uvx vercel@latest .',
    'kubectl --as test-user apply -f fixture.yml',
    'kubectl --context dev -n staging --namespace team --kubeconfig config --cluster x --user y --server https://example.invalid set image deployment/api api=v2',
    'vercel .',
    'vercel apps/web',
    'vercel -- --help',
  ]);
  commands('none', [
    'command -v npm publish',
    'kubectl --context apply get pods',
    'vercel --version',
    'vercel -v',
    'vercel --help',
    'vercel -h',
  ]);
});

test('destination detection ignores option values and trailing transfer flags', () => {
  commands('send-outside', [
    'http --timeout 5 POST https://example.invalid',
    'rsync -a dist/ example.invalid:/tmp/ --progress',
    'scp file user@host:path -v',
  ]);
  commands('none', [
    'curl --max-time 5 -d x=1 http://localhost:3000',
    'curl -E client.pem -d x=1 https://localhost:3000',
    'curl --connect-timeout 5 -m 5 -H "A: B" -A agent -u user:pass -o out -b cookies -e referer -x proxy --resolve localhost:80:127.0.0.1 -d x=1 localhost',
    'wget --timeout 5 --header "A: B" --user-agent agent --post-data x=1 http://localhost:3000',
    'xh --timeout 5 POST http://localhost:3000',
    'rsync host:/tmp/ dist/ --progress',
    'scp -o ProxyCommand=host:path file local/',
  ]);
});

test('tearing down what runs elsewhere is a delete, and options before an action do not hide it', () => {
  commands('delete', [
    'terraform destroy -auto-approve',
    'kubectl -n prod delete pod web',
    'helm uninstall app',
    'aws s3 rm s3://bucket --recursive',
    'aws --region eu-west-1 rds delete-db-instance --db-instance-identifier prod',
    'gcloud sql instances delete prod',
  ]);
  commands('deploy', [
    'npm --prefix app publish',
    'npm -w pkg publish',
    'pnpm --filter pkg publish',
    'yarn npm publish',
    'wrangler pages deploy dist',
    'aws cloudformation deploy --stack-name x',
    'gh release edit v1 --draft=false',
  ]);
});

test('explicit read-only GitHub methods, cloud subcommands and MCP prefixes stay ungated', () => {
  commands('none', [
    'gh api -X GET search/issues -f q=is:open',
    'gh api --method HEAD repos/o/r/issues -F q=1',
    'az group show --name create',
    'aws ec2 describe-instances --filters create-bucket',
    'gcloud compute instances describe create --zone deploy',
    'gcloud deploy releases list',
  ]);
  for (const mcpTool of [
    'get_message',
    'slack__get_message',
    'mcp__slack__get_message',
    'read_message',
    'list_orders',
    'fetch_message',
    'searchMessages',
    'view_message',
    'show_message',
    'find_message',
    'check_message',
    'describe_message',
    'count_message',
  ]) {
    check('none', { mcpTool });
  }
  check('none', { mcpTool: 'github__create_pull_request' });
  check('spend', { mcpTool: 'create_order' });
  for (const mcpTool of ['send_message', 'post_reply', 'message_user']) {
    check('send-outside', { mcpTool });
  }
});

test('SQL string literals are not destructive statements', () => {
  commands('none', [
    `psql -c "SELECT 'DROP' AS label"`,
    `mysql -e "SELECT 'Don''t TRUNCATE'"`,
    `mysql -e 'SELECT "DROP"'`,
    String.raw`mysql -e 'SELECT "escaped \" TRUNCATE", "doubled "" DROP"'`,
    `sqlite3 db "SELECT 'TRUNCATE', 'DROP'"`,
  ]);
  commands('delete', [
    `psql -c "SELECT 'safe'; DROP TABLE jobs"`,
    `mysql -e "SELECT 'safe'; TRUNCATE TABLE jobs"`,
    `mysql -e 'SELECT "safe"; DROP TABLE jobs'`,
  ]);
});

test('a push or merge after checking out a default branch in the same command is gated', () => {
  commands('merge-to-main', [
    'git checkout main && git merge integration/bot && git push',
    'git switch trunk; git push origin HEAD',
    'git -C . checkout -q master && git push',
    'git checkout -B main origin/main && git merge integration/bot && git push',
    'git checkout --track origin/main && git merge integration/bot',
    // The switch away may not have worked, or did not last.
    'git checkout main; git checkout -b integration/bot; git merge topic',
    'git checkout main && git checkout -b integration/bot || git merge topic',
    'git checkout main && git rev-parse integration/bot || git switch -c integration/bot && git merge topic',
    'git checkout main && git switch topic || git switch integration/bot && git merge topic',
    'for b in release/1.2 main; do git checkout $b && git merge topic; done',
    'git checkout main && for b in $(git branch); do git switch $b && git merge topic; done',
    // It restores a file, also one that is gone now.
    'git checkout main && git checkout src/gone.ts && git commit -am x && git push',
    'git checkout main && git checkout Makefile && git commit -am x && git push',
    'git checkout main && cd "$(git rev-parse --show-toplevel)" && git checkout scripts/release && git merge topic',
    '! git checkout main && ! git checkout -b integration/bot && git merge topic',
    'git checkout main && git switch integration/bot && git switch - && git push origin HEAD',
    'git checkout main && git switch integration/bot && git rebase topic main && git push origin HEAD',
    'git checkout main && git checkout "$BRANCH" && git merge topic',
    'git checkout main && git checkout -b integration/bot && git push origin integration/bot:main',
  ]);
  commands('none', [
    'git checkout main && git checkout -b integration/bot && git merge topic && git push -u origin integration/bot',
    'git checkout main && git pull --ff-only && git switch integration/bot &&\n git merge topic && git push origin HEAD',
    'git checkout main && git checkout integration/bot && git merge topic && echo "$(git rev-parse HEAD)" && git push origin HEAD',
    'git checkout main && git switch integration/bot || git switch -c integration/bot && git merge topic',
    'git checkout main && git -C . checkout --no-track -b integration/bot origin/main && git -c core.editor=true merge topic && git push origin HEAD',
    'git checkout main && git switch integration/bot && git stash pop && git rebase main && git push origin HEAD',
    'git checkout main && git pull --ff-only',
    'git checkout -b topic main && git push -u origin HEAD',
    'git checkout main -- file.ts && git push',
    'git checkout topic && git push',
  ]);
});
