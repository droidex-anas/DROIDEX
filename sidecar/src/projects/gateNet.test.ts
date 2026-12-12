import assert from 'node:assert/strict';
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
    'gh pr merge 12 --squash',
    'git push origin main',
    'git push -f origin HEAD:master',
    'git -C /tmp/wt push --force origin +task/T1:refs/heads/trunk',
    'git push --set-upstream origin refs/heads/main',
    'git push origin task/T1 HEAD:main',
    'gh api repos/o/r/merges',
    'gh api --method PUT /repos/o/r/pulls/123/merge',
  ]);
  for (const branch of ['main', 'master', 'trunk']) {
    for (const command of [
      'git push',
      'git push origin',
      'git push -u origin',
      'git push --force origin HEAD',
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
  ]);
  commands('none', [
    'rm -rf build',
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
  ]);
});

test('email and outbound transfers gate, but local copies and downloads do not', () => {
  commands('send-outside', [
    'mail team',
    'sendmail team',
    'scp file user@host:path',
    'rsync -a dir/ host:/tmp/',
  ]);
  commands('none', ['scp host:file .', 'rsync -a dir/ backup/']);
});
