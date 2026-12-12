// The selected element's text and styles while Edit has one, in a panel
// floating over the board's right edge (ElementColumn.tsx): typed controls
// grouped the way a designer reads them — content, an SVG's paint, layout,
// size, spacing, typography, fill, border, effects — reading the values the
// preview computes, with the kit's tokens one press away. A flex or grid
// container shows its alignment, and an item of one its own. Typing previews
// in the guest; picking a segment, option, token or swatch applies at once;
// Enter commits every style preview as one edit, or the text as its own, and
// Escape takes one back.

import { memo, useCallback, useMemo, type ReactNode, type Ref } from 'react';
import { ChevronRight } from '@droidex/icons';
import type { HistoryStep } from './boardHistory';
import { historyStep, isBoardEditor } from './boardKeys';
import { ColourField } from './ColourField';
import { hasPreviews } from './elementEditDraft';
import { ElementEffects } from './ElementEffects';
import {
  ALIGN,
  ALIGN_COLUMN,
  ALIGN_SELF,
  BORDER_STYLE,
  DIRECTION,
  displayFor,
  JUSTIFY,
  JUSTIFY_COLUMN,
  LAYOUT,
  layoutOf,
  type Layout,
  MORE_DISPLAYS,
  OVERFLOW,
  TEXT_ALIGN,
  TEXT_TRANSFORM,
  vectorPaint,
  WEIGHTS,
  WRAP,
} from './elementPanelChoices';
import { Fields, Labelled, Pair, Section } from './ElementPanelRows';
import { ElementPanelStatus } from './ElementPanelStatus';
import { ElementTextField } from './ElementTextField';
import { ElementVectorPaint } from './ElementVectorPaint';
import { NumberField } from './NumberField';
import { firstFamily, sameFontStack } from './panelValues';
import { isDrawn } from './previewDocument';
import { SegmentedControl, type Segment } from '../../components/ui/SegmentedControl';
import type { EditToken, ElementRef, FrameRect, SourceElement } from '@droidex/protocol';
import { NoneMode, SizeMode } from './SizeModeMenu';
import { bareTokenName } from './systemDocument/documentSections';
import type { ElementSelection } from './useElementEditor';
import { usePickPreview } from './usePickPreview';
import { ValuePickerField, type ValueOption } from './ValuePickerField';

export interface ElementPanelProps {
  ref: Ref<HTMLDivElement>;
  selection: ElementSelection;
  /** The name of the frame the element is in, which leads its breadcrumb. */
  frameName: string;
  /** Why a picked path's points can't move on the board; null when they can, or it is no path. */
  pathNote: string | null;
  /** Why the source could not take the last commit on the element; null otherwise. */
  refusal: string | null;
  /** The selected design's kit tokens by property; null until they load. */
  tokens: Record<string, EditToken[]> | null;
  /** The mode the selected design previews its kit in. */
  mode: 'light' | 'dark';
  /** Each names the element it was drawn for, and edits nothing once that is no longer selected. */
  onPreview: (property: string, value: string, element: ElementRef) => boolean;
  onRevert: (property: string, element: ElementRef) => boolean;
  onCommit: (element: ElementRef) => void;
  onPreviewText: (text: string) => void;
  onRevertText: () => void;
  onCommitText: () => void;
  /** ⌘Z and its kin once nothing typed here is waiting to be saved. */
  onHistory: (step: HistoryStep) => boolean;
  /** Escape on a field with nothing to take back hands the keyboard to the board. */
  onLeave: () => void;
}

const EMPTY_OPTIONS: ValueOption[] = [];

function buildTokenOptionMaps(
  tokens: ElementPanelProps['tokens'],
  mode: ElementPanelProps['mode'],
): { plain: Map<string, ValueOption[]>; colour: Map<string, ValueOption[]> } | null {
  if (tokens === null) return null;
  const plain = new Map<string, ValueOption[]>();
  const colour = new Map<string, ValueOption[]>();
  for (const [property, list] of Object.entries(tokens)) {
    const plainOptions: ValueOption[] = [];
    const colourOptions: ValueOption[] = [];
    for (const token of list) {
      const hint = 'value' in token ? token.value : token[mode];
      const base: ValueOption = { value: token.name, label: bareTokenName(token.name), hint };
      plainOptions.push(base);
      colourOptions.push({ ...base, swatch: hint });
    }
    plain.set(property, plainOptions);
    colour.set(property, colourOptions);
  }
  return { plain, colour };
}

export const ElementPanel = memo(function ElementPanel({
  ref,
  selection,
  frameName,
  pathNote,
  refusal,
  tokens,
  mode,
  onPreview,
  onRevert,
  onCommit,
  onPreviewText,
  onRevertText,
  onCommitText,
  onHistory,
  onLeave,
}: ElementPanelProps) {
  const { draft, shown } = selection;
  const editable = draft.site.editability === 'literal';
  const readOnly = !editable || draft.pending !== null;
  const note = editable ? pathNote : agentRoute(draft.site.editability);
  const text = draft.text ?? shown.text;
  const { value, previewed, preview, revert, commit, pick, hover } = usePickPreview({
    draft,
    computed: shown.styles,
    readOnly,
    onPreview,
    onRevert,
    onCommit,
  });
  const tokenOptionMaps = useMemo(() => buildTokenOptionMaps(tokens, mode), [tokens, mode]);
  /**
   * The property's kit tokens as picker options, with the mode's value as the
   * hint; undefined until they load.
   */
  const tokenOptions = useCallback(
    (property: string, colour = false): ValueOption[] | undefined => {
      if (tokenOptionMaps === null) return undefined;
      return (
        (colour ? tokenOptionMaps.colour : tokenOptionMaps.plain).get(property) ?? EMPTY_OPTIONS
      );
    },
    [tokenOptionMaps],
  );
  const weightOptions = useMemo(
    () => [...(tokenOptions('fontWeight') ?? []), ...WEIGHTS],
    [tokenOptions],
  );
  /** Why a token-only picker is off once the kit's tokens have loaded without any. */
  const noTokens = (options: ValueOption[], kind: string) =>
    tokens !== null && options.length === 0 && `This kit defines no ${kind}.`;
  const segmentValue = (property: string, options: readonly Segment<string>[]): string =>
    options.some((option) => option.value === value(property)) ? value(property) : '';

  const number = (
    property: string,
    label: string,
    short: string,
    options: {
      unit?: 'px' | null;
      step?: number;
      shiftStep?: number;
      min?: number;
      max?: number;
      trailing?: ReactNode;
    } = {},
  ) => (
    <NumberField
      label={label}
      short={short}
      value={value(property)}
      previewed={previewed(property)}
      disabled={readOnly}
      unit={options.unit === undefined ? 'px' : options.unit}
      step={options.step ?? 1}
      shiftStep={options.shiftStep ?? 10}
      min={options.min}
      max={options.max}
      tokens={tokenOptions(property)}
      trailing={options.trailing}
      onPreview={preview(property)}
      onRevert={revert(property)}
      onCommit={commit}
      onLeave={onLeave}
      onPick={pick(property)}
      onActive={hover(property)}
    />
  );
  const segmented = (property: string, label: string, options: readonly Segment<string>[]) => (
    <Labelled label={label}>
      <SegmentedControl
        fill
        label={label}
        options={options}
        value={segmentValue(property, options)}
        disabled={readOnly}
        onChange={pick(property)}
      />
    </Labelled>
  );
  const colour = (property: string, label: string) => (
    <ColourField
      label={label}
      value={value(property)}
      previewed={previewed(property)}
      disabled={readOnly}
      tokens={tokenOptions(property, true) ?? EMPTY_OPTIONS}
      onPreview={preview(property)}
      onRevert={revert(property)}
      onCommit={commit}
      onLeave={onLeave}
      onPick={pick(property)}
      onActive={hover(property)}
    />
  );

  const widthValue = value('width');
  const heightValue = value('height');
  const maxWidthValue = value('maxWidth');
  const maxHeightValue = value('maxHeight');
  const widthMode = useMemo(
    () => (
      <SizeMode
        label="Width"
        extent={shown.rect.width}
        value={widthValue}
        disabled={readOnly}
        onPick={pick('width')}
      />
    ),
    [shown.rect.width, widthValue, readOnly, pick],
  );
  const heightMode = useMemo(
    () => (
      <SizeMode
        label="Height"
        extent={shown.rect.height}
        value={heightValue}
        disabled={readOnly}
        onPick={pick('height')}
      />
    ),
    [shown.rect.height, heightValue, readOnly, pick],
  );
  const maxWidthMode = useMemo(
    () => (
      <NoneMode
        label="Maximum width"
        value={maxWidthValue}
        disabled={readOnly}
        onPick={pick('maxWidth')}
      />
    ),
    [maxWidthValue, readOnly, pick],
  );
  const maxHeightMode = useMemo(
    () => (
      <NoneMode
        label="Maximum height"
        value={maxHeightValue}
        disabled={readOnly}
        onPick={pick('maxHeight')}
      />
    ),
    [maxHeightValue, readOnly, pick],
  );

  const display = value('display');
  const layout = layoutOf(display);
  const column = value('flexDirection').startsWith('column');
  const parent = layoutOf(shown.parentDisplay);
  const fontTokens = tokenOptions('fontFamily') ?? EMPTY_OPTIONS;
  const fontFamily = value('fontFamily');
  const fontToken = fontTokens.find((option) => sameFontStack(option.hint ?? '', fontFamily));
  const vector = vectorPaint(draft.site.tagName);
  return (
    <div
      ref={ref}
      role="region"
      aria-label={`Styles of the selected ${draft.site.tagName}`}
      className={SIDEBAR}
      onKeyDown={(event) => {
        const step = historyStep(event);
        if (!step) return;
        // Typing not yet saved comes back through the field's own undo first,
        // and a field in a popover, such as a picker's search, keeps its own.
        const inPopover = !(
          event.target instanceof Node && event.currentTarget.contains(event.target)
        );
        if (isBoardEditor(event.target) && (inPopover || hasPreviews(draft))) return;
        event.preventDefault();
        // A step now would move the head out from under the commit still saving.
        if (draft.pending === null) onHistory(step);
      }}
    >
      <header className="shrink-0 px-3 pb-2 pt-3">
        <h2 className="flex min-w-0 items-center gap-1 text-body">
          <span className="min-w-0 truncate text-muted" title={frameName}>
            {frameName}
          </span>
          <ChevronRight aria-hidden className="size-icon-sm shrink-0 text-muted" />
          <span className="shrink-0 text-body-strong text-primary">{draft.site.tagName}</span>
        </h2>
        <p className="mt-0.5 flex min-w-0 items-baseline gap-2 text-caption text-muted">
          <span className="truncate" title={draft.site.file}>
            {fileName(draft.site.file)}
          </span>
          <span className="ml-auto shrink-0 tabular-nums">{sizeText(shown.rect)}</span>
        </p>
        {note && <p className="mt-1.5 text-caption text-secondary">{note}</p>}
      </header>
      <Fields locked={!editable}>
        {text !== null && (
          <Section title="Content">
            <ElementTextField
              value={text}
              previewed={draft.text !== null}
              disabled={readOnly}
              onPreview={onPreviewText}
              onRevert={onRevertText}
              onCommit={onCommitText}
              onLeave={onLeave}
            />
          </Section>
        )}
        {vector && (
          <ElementVectorPaint
            value={value}
            disabled={readOnly}
            onPick={pick}
            colour={colour}
            strokeWidth={number('strokeWidth', 'Stroke width', 'Width', { min: 0, step: 0.5 })}
          />
        )}
        <Section title="Layout">
          <Labelled label="Display">
            <SegmentedControl
              fill
              label="Display"
              options={LAYOUT}
              value={layout ?? ''}
              disabled={readOnly}
              onChange={(next) => {
                pick('display')(displayFor(display, next));
              }}
              more={{
                label: 'More displays',
                options: MORE_DISPLAYS,
                value: display,
                onChange: pick('display'),
              }}
            />
          </Labelled>
          {layout === 'flex' && (
            <>
              {segmented('flexDirection', 'Direction', DIRECTION)}
              {segmented('flexWrap', 'Wrap', WRAP)}
            </>
          )}
          {placesItems(layout) && (
            <>
              {segmented('justifyContent', 'Justify', column ? JUSTIFY_COLUMN : JUSTIFY)}
              {segmented('alignItems', 'Align', column ? ALIGN_COLUMN : ALIGN)}
            </>
          )}
          {layout === 'flex' && number('gap', 'Gap', 'Gap', { min: 0 })}
          {layout === 'grid' && (
            <Pair>
              {number('rowGap', 'Row gap', 'Row', { min: 0 })}
              {number('columnGap', 'Column gap', 'Col', { min: 0 })}
            </Pair>
          )}
          {placesItems(parent) && segmented('alignSelf', 'Align self', ALIGN_SELF)}
          {parent === 'flex' && (
            <Pair>{number('flexGrow', 'Flex grow', 'Grow', { unit: null, min: 0 })}</Pair>
          )}
          <Labelled label="Overflow">
            <ValuePickerField
              label="Overflow"
              options={OVERFLOW}
              value={value('overflow')}
              disabled={readOnly}
              onPick={pick('overflow')}
              onActive={hover('overflow')}
            />
          </Labelled>
        </Section>
        <Section title="Size">
          <Pair>
            {number('width', 'Width', 'W', { min: 0, trailing: widthMode })}
            {number('height', 'Height', 'H', { min: 0, trailing: heightMode })}
            {number('minWidth', 'Minimum width', 'Min W', { min: 0 })}
            {number('maxWidth', 'Maximum width', 'Max W', { min: 0, trailing: maxWidthMode })}
            {number('minHeight', 'Minimum height', 'Min H', { min: 0 })}
            {number('maxHeight', 'Maximum height', 'Max H', { min: 0, trailing: maxHeightMode })}
          </Pair>
        </Section>
        <Section title="Spacing">
          {number('padding', 'Padding', 'Padding', { min: 0 })}
          <Pair>
            {number('paddingTop', 'Padding top', 'T', { min: 0 })}
            {number('paddingRight', 'Padding right', 'R', { min: 0 })}
            {number('paddingBottom', 'Padding bottom', 'B', { min: 0 })}
            {number('paddingLeft', 'Padding left', 'L', { min: 0 })}
          </Pair>
          {number('margin', 'Margin', 'Margin')}
          <Pair>
            {number('marginTop', 'Margin top', 'T')}
            {number('marginRight', 'Margin right', 'R')}
            {number('marginBottom', 'Margin bottom', 'B')}
            {number('marginLeft', 'Margin left', 'L')}
          </Pair>
        </Section>
        <Section title="Typography">
          <Labelled label="Font" note={noTokens(fontTokens, 'fonts')}>
            <ValuePickerField
              label="Font"
              options={fontTokens}
              value={fontToken?.value ?? fontFamily}
              face={firstFamily(fontFamily)}
              disabled={readOnly || fontTokens.length === 0}
              onPick={pick('fontFamily')}
              onActive={hover('fontFamily')}
            />
          </Labelled>
          <Labelled label="Weight">
            <ValuePickerField
              label="Font weight"
              options={weightOptions}
              value={value('fontWeight')}
              disabled={readOnly}
              onPick={pick('fontWeight')}
              onActive={hover('fontWeight')}
            />
          </Labelled>
          <Pair>
            {number('fontSize', 'Font size', 'Size', { min: 1 })}
            {number('lineHeight', 'Line height', 'Line', {
              unit: null,
              step: 0.1,
              shiftStep: 1,
              min: 0,
            })}
            {number('letterSpacing', 'Letter spacing', 'Letter', { step: 0.1, shiftStep: 1 })}
          </Pair>
          {segmented('textAlign', 'Text align', TEXT_ALIGN)}
          <Labelled label="Case">
            <ValuePickerField
              label="Text transform"
              options={TEXT_TRANSFORM}
              value={value('textTransform')}
              disabled={readOnly}
              onPick={pick('textTransform')}
              onActive={hover('textTransform')}
            />
          </Labelled>
          <Labelled label="Colour">{colour('color', 'Text colour')}</Labelled>
        </Section>
        {/* A shape's background paints nothing; its fill is the vector one. */}
        {vector !== 'shape' && (
          <Section title="Fill">
            <Labelled label="Fill">{colour('backgroundColor', 'Fill')}</Labelled>
          </Section>
        )}
        <Section title="Border">
          <Labelled label="Colour">{colour('borderColor', 'Border colour')}</Labelled>
          {segmented('borderStyle', 'Style', BORDER_STYLE)}
          <Pair>
            {number('borderWidth', 'Border width', 'Width', { min: 0 })}
            {number('borderRadius', 'Corner radius', 'Radius', { min: 0 })}
          </Pair>
        </Section>
        <ElementEffects
          value={value}
          tokenOptions={tokenOptions}
          disabled={readOnly}
          onPick={pick}
          onHover={hover}
        >
          <Pair>
            {number('opacity', 'Opacity', 'Opacity', {
              unit: null,
              step: 0.01,
              shiftStep: 0.1,
              min: 0,
              max: 1,
            })}
          </Pair>
        </ElementEffects>
      </Fields>
      <ElementPanelStatus saving={draft.pending !== null} editable={editable} refusal={refusal} />
    </div>
  );
});

/** The panel over the board's right edge, scrolling its own fields; canvasBoard.css places it. */
const SIDEBAR = 'canvas-element-panel flex w-sidebar flex-col rounded-lg bg-raised shadow-sm';

/** Edit with nothing picked yet: the panel holds its place and says how to start. */
export function EmptyElementPanel() {
  return (
    <div role="region" aria-label="Element styles" className={SIDEBAR}>
      <div className="px-3 pt-3">
        <h2 className="text-body-strong text-primary">Edit</h2>
        <p className="mt-1 text-caption text-secondary">
          Pick an element in a design to edit its styles. Enter picks the first one.
        </p>
      </div>
    </div>
  );
}

/** Flex and grid place their items, so they and their items take alignment. */
function placesItems(layout: Layout | null): boolean {
  return layout === 'flex' || layout === 'grid';
}

/** Shared and computed sites are the agent's: one edit here could change what is not selected. */
function agentRoute(editability: SourceElement['editability']): string {
  return editability === 'shared'
    ? 'This element is written once and used in several places. Ask the agent to change it.'
    : 'This element’s styles are worked out in code. Ask the agent to change it.';
}

function sizeText(rect: FrameRect): string {
  if (!isDrawn(rect)) return 'Hidden';
  return `${String(Math.round(rect.width))} × ${String(Math.round(rect.height))}`;
}

function fileName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}
