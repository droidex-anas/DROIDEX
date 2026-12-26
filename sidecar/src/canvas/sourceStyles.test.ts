import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SourceElement, SourceFiles } from '@droidex/protocol';
import { applyElementEdit } from './sourceElementEdits.js';
import { SourceElementError } from './sourceElementError.js';
import { instrumentSource } from './sourceElements.js';

function reference(element: SourceElement) {
  return { designId: 'design', revisionId: 'r1', elementId: element.elementId, instancePath: '0' };
}

function onlyElement(files: SourceFiles) {
  const mapped = instrumentSource(files, 'r1');
  assert.equal(mapped.elements.length, 1);
  const element = mapped.elements[0];
  assert.ok(element);
  return { ...mapped, element };
}

const raw = (value: string) => ({ kind: 'raw', value }) as const;

test('an SVG paint attribute worked out in code is left to the agent, not dropped', () => {
  const cases: { attribute: string; property: string }[] = [
    { attribute: 'fill={active ? "#fff" : "#000"}', property: 'fill' },
    { attribute: 'stroke={paint()}', property: 'stroke' },
    { attribute: 'strokeWidth={width}', property: 'strokeWidth' },
    { attribute: 'stroke-width={width}', property: 'strokeWidth' },
  ];
  for (const { attribute, property } of cases) {
    const files = {
      'main.tsx': `export default ({ active, width }) => <path d="M0 0h4" ${attribute} />;\n`,
    };
    const mapped = onlyElement(files);
    assert.throws(
      () =>
        applyElementEdit(files, mapped.elements, {
          element: reference(mapped.element),
          change: { kind: 'style', styles: [{ property, resolution: raw('2px') }] },
        }),
      (error: unknown) => error instanceof SourceElementError && error.code === 'ambiguous_element',
      attribute,
    );
  }
});
