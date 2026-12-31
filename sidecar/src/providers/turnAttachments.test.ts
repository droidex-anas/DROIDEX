import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ResolvedTurnAttachment } from '../library/LibraryService.js';
import { acpPromptContent } from './acp/acpPrompt.js';
import {
  buildAcpAttachmentBlocks,
  buildClaudeUserMessageContent,
  buildCodexImageInputs,
  buildDroidTurnMedia,
  unquoteFilePaths,
} from './turnAttachments.js';

// Minimal valid 1x1 PNG bytes.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function withFixtureFiles(
  fn: (fixtures: {
    png: ResolvedTurnAttachment;
    svg: ResolvedTurnAttachment;
    doc: ResolvedTurnAttachment;
    pdf: ResolvedTurnAttachment;
  }) => void,
): void {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-turn-attach-'));
  try {
    const pngPath = join(dir, 'diagram.png');
    const svgPath = join(dir, 'vector.svg');
    const docPath = join(dir, 'notes.md');
    const pdfPath = join(dir, 'report.pdf');
    writeFileSync(pngPath, TINY_PNG);
    writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8');
    writeFileSync(docPath, '# Notes\nhello', 'utf8');
    writeFileSync(pdfPath, '%PDF-1.4\n%EOF\n', 'utf8');

    fn({
      png: {
        artifactId: 'art-png',
        version: 2,
        title: 'Architecture diagram',
        filename: 'Architecture diagram.png',
        path: pngPath,
        mimeType: 'image/png',
        kind: 'image',
        sizeBytes: TINY_PNG.length,
        isImage: true,
      },
      svg: {
        artifactId: 'art-svg',
        version: 1,
        title: 'Vector icon',
        filename: 'Vector icon.svg',
        path: svgPath,
        mimeType: 'image/svg+xml',
        kind: 'image',
        sizeBytes: 50,
        isImage: true,
      },
      doc: {
        artifactId: 'art-doc',
        version: 1,
        title: 'Notes',
        filename: 'Notes.md',
        path: docPath,
        mimeType: 'text/markdown',
        kind: 'doc',
        sizeBytes: 13,
        isImage: false,
      },
      pdf: {
        artifactId: 'art-pdf',
        version: 3,
        title: 'Quarterly report',
        filename: 'Quarterly report.pdf',
        path: pdfPath,
        mimeType: 'application/pdf',
        kind: 'file',
        sizeBytes: 15,
        isImage: false,
      },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('buildClaudeUserMessageContent delivers native base64 images and surfaces unsupported image formats', () => {
  withFixtureFiles(({ png, svg, doc }) => {
    const res = buildClaudeUserMessageContent('Check these', '/', [png, svg, doc]);
    assert.ok(Array.isArray(res.content));
    const blocks = res.content as unknown as Array<Record<string, unknown>>;
    const imageBlocks = blocks.filter((b) => b.type === 'image');
    const textBlocks = blocks.filter((b) => b.type === 'text');
    assert.equal(imageBlocks.length, 1);
    assert.equal((imageBlocks[0].source as { media_type: string }).media_type, 'image/png');
    assert.equal((imageBlocks[0].source as { data: string }).data, TINY_PNG.toString('base64'));
    assert.equal(textBlocks.length, 1);
    assert.ok(String(textBlocks[0].text).includes(doc.path));
    assert.equal(res.notices.length, 1);
    assert.ok(res.notices[0].includes('Vector icon'));
    assert.ok(res.notices[0].includes('image/svg+xml'));
  });
});

test('Claude gets attached paths with a space in quotes, typed words as they are, and import undoes it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'droidex files '));
  try {
    const image = join(dir, 'pasted image.png');
    writeFileSync(image, TINY_PNG);
    const sent = `@${image}\n\n@${image} @src/app.ts @pasted image.png`;
    const quoted = `@${image}\n\n@"${image}" @src/app.ts @"pasted image.png"`;
    assert.equal(buildClaudeUserMessageContent(sent, dir).content, quoted);
    assert.equal(unquoteFilePaths(quoted), sent);
    const library = '\n\n<attached-library-files>\n- notes\n</attached-library-files>';
    assert.equal(unquoteFilePaths(quoted + library), sent + library);

    const typed = `Look\n\n@anas please review this @${image} too`;
    assert.equal(buildClaudeUserMessageContent(typed, dir).content, typed);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildDroidTurnMedia delivers native images and PDF documents with notices for unsupported images', () => {
  withFixtureFiles(({ png, svg, pdf, doc }) => {
    const media = buildDroidTurnMedia([png, svg, pdf, doc]);
    assert.equal(media.images.length, 1);
    assert.equal(media.images[0].mediaType, 'image/png');
    assert.equal(media.files.length, 1);
    assert.equal(media.files[0].mediaType, 'application/pdf');
    assert.equal(media.notices.length, 1);
    assert.ok(media.notices[0].includes('Vector icon'));
  });
});

test('buildCodexImageInputs emits localImage for supported images and notices for unsupported ones', () => {
  withFixtureFiles(({ png, svg, doc }) => {
    const out = buildCodexImageInputs([png, svg, doc]);
    assert.deepEqual(out.inputs, [{ type: 'localImage', path: png.path }]);
    assert.equal(out.notices.length, 1);
    assert.ok(out.notices[0].includes('Codex'));
  });
});

test('ACP attachments use native image blocks when supported and surface a clear notice when unsupported', () => {
  withFixtureFiles(({ png, doc }) => {
    const withVision = buildAcpAttachmentBlocks([png, doc], { image: true }, 'OpenCode');
    assert.equal(withVision.notices.length, 0);
    assert.equal(withVision.blocks.filter((b) => b.type === 'image').length, 1);
    assert.equal(withVision.blocks.filter((b) => b.type === 'resource_link').length, 1);

    const noticesOut: string[] = [];
    const blocks = acpPromptContent(
      'Inspect image',
      undefined,
      undefined,
      { image: false },
      [png, doc],
      noticesOut,
      'Devin',
    );
    assert.equal(blocks.filter((b) => b.type === 'image').length, 0);
    assert.equal(blocks.filter((b) => b.type === 'resource_link').length, 2);
    assert.equal(noticesOut.length, 1);
    assert.ok(noticesOut[0].includes('Devin'));
    assert.ok(noticesOut[0].includes('does not advertise native image input'));
  });
});
