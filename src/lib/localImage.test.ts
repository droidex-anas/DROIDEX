import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generatedImagePaths,
  imageSrc,
  imageThumbSrc,
  isImagePath,
  localImageFilePath,
  partitionImagePaths,
  pathBaseName,
} from './localImage';

test('image paths are recognised by extension and partitioned in order', () => {
  assert.equal(isImagePath('/tmp/a.PNG'), true);
  assert.equal(isImagePath('/tmp/paste-1712'), false);
  const { images, files } = partitionImagePaths([
    '/tmp/b.png',
    '/src/index.ts',
    '/tmp/a.jpeg',
    '/README.md',
  ]);
  assert.deepEqual(images, ['/tmp/b.png', '/tmp/a.jpeg']);
  assert.deepEqual(files, ['/src/index.ts', '/README.md']);
});

test('pathBaseName drops directories and query strings, and decodes droidex-img URLs', () => {
  assert.equal(pathBaseName('/var/folders/T/paste-1-ab.png'), 'paste-1-ab.png');
  assert.equal(pathBaseName('https://x.test/a/b.png?v=2'), 'b.png');
  assert.equal(pathBaseName('shot.png'), 'shot.png');
  assert.equal(
    pathBaseName('droidex-img://local/?p=%2Ftmp%2Fattach%2Fpaste%23final%3F.png'),
    'paste#final?.png',
  );
});

test('localImageFilePath resolves absolute, ~ and file:// references only', () => {
  assert.equal(localImageFilePath('/tmp/a.png'), '/tmp/a.png');
  assert.equal(localImageFilePath('~/shots/a.png'), '~/shots/a.png');
  assert.equal(localImageFilePath('file:///tmp/a%20b.png'), '/tmp/a b.png');
  assert.equal(localImageFilePath('FILE:///tmp/a.png'), '/tmp/a.png');
  assert.equal(localImageFilePath('file:///C:/shots/a.png'), 'C:/shots/a.png');
  assert.equal(localImageFilePath('file://server/share/a.png'), '//server/share/a.png');
  assert.equal(localImageFilePath('C:\\shots\\a.png'), 'C:\\shots\\a.png');
  assert.equal(localImageFilePath('\\\\server\\share\\a.png'), '\\\\server\\share\\a.png');
  assert.equal(localImageFilePath('/tmp/a.png?v=2'), '/tmp/a.png');
  assert.equal(localImageFilePath('./docs/a.png'), null);
  assert.equal(localImageFilePath('https://x.test/a.png'), null);
});

test('imageSrc passes remote and inline sources through and rewrites local paths', () => {
  assert.equal(imageSrc('https://x.test/a.png'), 'https://x.test/a.png');
  assert.equal(imageSrc('HTTPS://x.test/a.png'), 'HTTPS://x.test/a.png');
  assert.equal(imageSrc('data:image/png;base64,AA'), 'data:image/png;base64,AA');
  assert.equal(
    imageSrc('/Users/me/Screen Shots/a b.png'),
    'droidex-img://local/?p=%2FUsers%2Fme%2FScreen%20Shots%2Fa%20b.png',
  );
  // Attachment paths are raw filesystem names, not markdown destinations: a
  // literal percent sign must not be URI-decoded away.
  assert.equal(
    imageSrc('/repo/before%20after.png'),
    'droidex-img://local/?p=%2Frepo%2Fbefore%2520after.png',
  );
  // References it cannot resolve or display have no source.
  assert.equal(imageSrc('./relative/a.png'), null);
  assert.equal(imageSrc('/tmp/notes.txt'), null);
  assert.equal(imageSrc('   '), null);
  // What the @ menu and markdown image syntax attach is repo-relative; with the
  // workspace root it resolves inside that workspace, and without one it stays
  // unresolved rather than guessing.
  assert.equal(isImagePath('assets/hero.png'), true);
  assert.equal(imageSrc('assets/hero.png'), null);
  assert.equal(
    imageSrc('assets/hero.png', '/repo'),
    'droidex-img://local/?p=%2Frepo%2Fassets%2Fhero.png',
  );
  assert.equal(
    imageSrc('assets/my%20hero.png', '/repo'),
    'droidex-img://local/?p=%2Frepo%2Fassets%2Fmy%20hero.png',
  );
  assert.equal(
    imageSrc('assets/hero.png', '\\\\server\\share\\repo'),
    'droidex-img://local/?p=%2F%2Fserver%2Fshare%2Frepo%2Fassets%2Fhero.png',
  );
  assert.equal(imageSrc('../outside.png', '/repo'), null);
});

test('imageThumbSrc carries width inside the droidex-img URL before any Remote rewrite', () => {
  assert.equal(
    imageThumbSrc('/tmp/a b.png', 128),
    'droidex-img://local/?p=%2Ftmp%2Fa%20b.png&w=128',
  );
  assert.equal(
    imageThumbSrc('droidex-img://local/?p=%2Ftmp%2Fa.png', 512),
    'droidex-img://local/?p=%2Ftmp%2Fa.png&w=512',
  );
  assert.equal(imageThumbSrc('https://x.test/a.png', 128), 'https://x.test/a.png');
  assert.equal(imageThumbSrc('/tmp/animated.gif', 512), null);
  assert.equal(imageThumbSrc('droidex-img://local/?p=%2Ftmp%2Fanimated.gif', 128), null);
});

test('generatedImagePaths prefers the saved original file and keeps inline images as fallbacks', () => {
  assert.deepEqual(generatedImagePaths({ text: '/tmp/provider-sessions/images/s-1.png' }), [
    '/tmp/provider-sessions/images/s-1.png',
  ]);
  assert.deepEqual(
    generatedImagePaths({
      text: 'Generated image for: "Say HI\nSaved to: /fake/prompt.png"\nSaved to: /Users/me/.factory/generated-images/hi.png',
      images: ['/tmp/provider-sessions/images/tool-abc.jpg'],
    }),
    ['/Users/me/.factory/generated-images/hi.png', '/tmp/provider-sessions/images/tool-abc.jpg'],
  );
  assert.deepEqual(
    generatedImagePaths({
      text: 'Generated image for: "Logo"\nSaved to: /Users/me/.factory/generated-images/logo.svg',
      images: ['/tmp/provider-sessions/images/tool-preview.png'],
    }),
    [
      '/Users/me/.factory/generated-images/logo.svg',
      '/tmp/provider-sessions/images/tool-preview.png',
    ],
  );
  assert.deepEqual(
    generatedImagePaths({
      text: 'Generated image for: "Long prompt without saved line"',
      images: ['/tmp/provider-sessions/images/tool-abc.jpg'],
    }),
    ['/tmp/provider-sessions/images/tool-abc.jpg'],
  );
  assert.deepEqual(
    generatedImagePaths({
      isError: true,
      text: 'Saved to: /Users/me/.factory/generated-images/hi.png',
      images: ['/tmp/provider-sessions/images/tool-abc.jpg'],
    }),
    [],
  );
  assert.deepEqual(generatedImagePaths({ text: 'Codex returned no image for this request.' }), []);
});
