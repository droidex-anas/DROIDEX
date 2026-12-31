/**
 * TypeScript port of the reference effort slider (the user's effort-slider.js,
 * itself a recreation of a screen recording). Springs, label roll, painting,
 * and geometry are the reference's own, split across sibling modules; the
 * integration changes are deliberate and scoped:
 *
 * - Levels are per-instance (`slider.levels = [...]`): every model publishes
 *   its own reasoning efforts, so the six-stop default is only a fallback.
 * - The ultra treatment follows the level value 'ultra' instead of the last
 *   stop, because a model's effort list can end at any level. A host can also
 *   turn it on for every level (`setUltracode`): Claude Code's Ultracode is a
 *   switch beside the slider.
 * - Persistent mode (`setPersistent`) takes the place of a level: the thumb runs
 *   to the end and the slider locks, keeping the level it returns to.
 * - The pointer-feedback halo is dropped: it recreated the recording's cursor
 *   highlight, not a product behavior.
 */

import { cancelValueLabelAnimations, rollValueLabel } from './effortSliderLabel';
import {
  DEFAULT_LEVELS,
  effortIndexFromKey,
  isUltraLevel,
  parseEffortValue,
  type EffortSliderLevel,
} from './effortSliderLevels';
import { paintPersistentField } from './effortSliderPersistentField';
import { clamp, integrate, spring } from './effortSliderSpring';
import { EFFORT_SLIDER_MARKUP, EFFORT_SLIDER_STYLES } from './effortSliderStyles';
import { paintUltraField } from './effortSliderUltraField';

export type { EffortSliderLevel } from './effortSliderLevels';

export interface EffortSliderChangeDetail {
  value: string;
  index: number;
  label: string;
}

/** Structural type of the element, for the React wrapper's ref. */
export interface EffortSliderElement extends HTMLElement {
  readonly value: string;
  setLevels(levels: readonly EffortSliderLevel[]): void;
  setValue(value: string | number, options?: { emit?: boolean; animate?: boolean }): string;
  /** Runs the ultra shimmer at every level; without `animate` it starts settled. */
  setUltracode(on: boolean, options?: { animate?: boolean }): void;
  /** Locks the slider at its end over the level it holds; without `animate` it starts settled. */
  setPersistent(on: boolean, options?: { animate?: boolean }): void;
  focusControl(): void;
  /** The heading's help button, for a host that shows its explanation. */
  readonly helpButton: HTMLElement | null;
}

if (typeof customElements !== 'undefined' && !customElements.get('effort-slider')) {
  const template = document.createElement('template');
  template.innerHTML = `<style>${EFFORT_SLIDER_STYLES}</style>${EFFORT_SLIDER_MARKUP}`;

  class EffortSlider extends HTMLElement implements EffortSliderElement {
    private _levels: readonly EffortSliderLevel[] = DEFAULT_LEVELS;
    private readonly _control: HTMLElement;
    private readonly _rail: HTMLElement;
    private readonly _thumb: HTMLElement;
    private readonly _fill: HTMLElement;
    private readonly _base: HTMLElement;
    private readonly _slot: HTMLElement;
    private readonly _ticks: HTMLElement;
    private readonly _infinity: SVGElement;
    private readonly _canvas: HTMLCanvasElement;
    private readonly _ctx: CanvasRenderingContext2D | null;
    private _index = 1;
    private _ultracode = false;
    private _persistent = false;
    private _persistentStarted = 0;
    private readonly _position = spring(1 / (DEFAULT_LEVELS.length - 1));
    private readonly _press = spring(0);
    private readonly _ultra = spring(0);
    private readonly _persist = spring(0);
    private _width = 0;
    private _height = 0;
    private _travel = 0;
    private _raf = 0;
    private _paceTimer = 0;
    private _lastTime = 0;
    private _lastPaint = -Infinity;
    private _ultraStarted: number | null = null;
    private _pointer: { id: number; start: number; left: number; grab: number } | null = null;
    private _onscreen = true;
    private readonly _motion = matchMedia('(prefers-reduced-motion: reduce)');
    private readonly _frame = (time: number) => {
      this._tick(time);
    };
    private _events: AbortController | undefined;
    private _resizeObserver: ResizeObserver | undefined;
    private _intersection: IntersectionObserver | undefined;

    constructor() {
      super();
      const root = this.attachShadow({ mode: 'open' });
      root.append(template.content.cloneNode(true));
      const $ = (selector: string): HTMLElement => {
        const node = root.querySelector<HTMLElement>(selector);
        if (!node) throw new Error(`effort-slider template is missing ${selector}`);
        return node;
      };
      this._control = $('.control');
      this._rail = $('.rail');
      this._thumb = $('.thumb');
      this._fill = $('.fill');
      this._base = $('.ultra-base');
      this._slot = $('.value-slot');
      this._ticks = $('.ticks');
      const canvas = root.querySelector('canvas');
      if (!(canvas instanceof HTMLCanvasElement)) {
        throw new Error('effort-slider template is missing canvas');
      }
      this._canvas = canvas;
      this._ctx = this._canvas.getContext('2d');
      const infinity = root.querySelector<SVGElement>('.infinity');
      if (!infinity) throw new Error('effort-slider template is missing .infinity');
      this._infinity = infinity;
      this._syncTicks();
      this._renderLabel(false);
    }

    /** The highest reachable index, never below 1 so single-level lists cannot divide by zero. */
    private get _last(): number {
      return Math.max(this._levels.length - 1, 1);
    }

    private get _isUltra(): boolean {
      return !this._persistent && (this._ultracode || isUltraLevel(this._levels[this._index]));
    }

    private get _label(): string {
      return this._persistent ? 'Persistent' : (this._levels[this._index]?.label ?? '');
    }

    /** Where the thumb rests: on its level, or at the end while persistent mode holds it. */
    private get _rest(): number {
      return this._persistent ? 1 : this._index / this._last;
    }

    /** Swap the stops (a model's own effort list); clamps the current value. */
    setLevels(levels: readonly EffortSliderLevel[]): void {
      const usable = levels.length > 0 ? levels : DEFAULT_LEVELS;
      if (
        usable.length === this._levels.length &&
        usable.every((level, i) => level.value === this._levels[i]?.value)
      ) {
        return;
      }
      const currentValue = this._levels[this._index]?.value;
      this._levels = usable;
      this._syncTicks();
      this._control.setAttribute('aria-valuemax', String(this._levels.length - 1));
      const kept = currentValue
        ? this._levels.findIndex((level) => level.value === currentValue)
        : -1;
      const index = kept === -1 ? Math.min(this._index, this._levels.length - 1) : kept;
      // The same place can stand for another level now.
      if (!this._setIndex(index, false)) this._renderLabel(false);
      this._position.target = this._rest;
      this._position.value = this._position.target;
      this._position.velocity = 0;
      this._resize();
    }

    connectedCallback(): void {
      this._events = new AbortController();
      const { signal } = this._events;
      this._control.addEventListener(
        'pointerdown',
        (e) => {
          this._pointerDown(e);
        },
        { signal },
      );
      this._control.addEventListener(
        'pointermove',
        (e) => {
          this._pointerMove(e);
        },
        { signal },
      );
      this._control.addEventListener(
        'pointerup',
        (e) => {
          this._pointerEnd(e, false);
        },
        { signal },
      );
      this._control.addEventListener(
        'pointercancel',
        (e) => {
          this._pointerEnd(e, true);
        },
        { signal },
      );
      this._control.addEventListener(
        'lostpointercapture',
        (e) => {
          this._pointerEnd(e, false);
        },
        { signal },
      );
      this._control.addEventListener(
        'keydown',
        (e) => {
          this._keyDown(e);
        },
        { signal },
      );
      this._control.addEventListener(
        'blur',
        () => {
          this._control.classList.remove('pointer-focus');
        },
        { signal },
      );
      this._motion.addEventListener(
        'change',
        () => {
          this._lastPaint = -Infinity;
          this._wake();
        },
        { signal },
      );
      document.addEventListener(
        'visibilitychange',
        () => {
          if (document.hidden) this._sleep();
          else this._wake();
        },
        { signal },
      );
      this._resizeObserver = new ResizeObserver(() => {
        this._resize();
      });
      this._resizeObserver.observe(this._rail);
      this._intersection = new IntersectionObserver(([entry]) => {
        this._onscreen = entry.isIntersecting;
        if (this._onscreen) this._wake();
        else this._sleep();
      });
      this._intersection.observe(this);
      this._resize();
    }

    disconnectedCallback(): void {
      this._events?.abort();
      this._resizeObserver?.disconnect();
      this._intersection?.disconnect();
      this._sleep();
      cancelValueLabelAnimations(this._slot);
      if (this._pointer) this._pointerEnd({ pointerId: this._pointer.id }, true);
      this._press.value = this._press.target = this._press.velocity = 0;
    }

    get value(): string {
      return this._levels[this._index]?.value ?? '';
    }

    focusControl(): void {
      this._control.focus();
    }

    get helpButton(): HTMLElement | null {
      return this.shadowRoot?.querySelector<HTMLElement>('.help') ?? null;
    }

    /** Set a named level or zero-based index; programmatic changes are silent by default. */
    setValue(value: string | number, { emit = false, animate = true } = {}): string {
      const index = parseEffortValue(this._levels, value);
      if (this._pointer) this._pointerEnd({ pointerId: this._pointer.id }, true);
      const changed = this._setIndex(index, animate);
      this._position.target = this._rest;
      if (!animate) {
        this._position.value = this._position.target;
        this._position.velocity = 0;
        this._settleUltra();
      }
      this._wake();
      if (changed && emit) this._emitChange();
      return this.value;
    }

    setUltracode(on: boolean, { animate = true } = {}): void {
      if (on === this._ultracode) return;
      const wasUltra = this._isUltra;
      this._ultracode = on;
      if (animate) this._ultraChanged(wasUltra);
      else this._settleUltra();
      this._lastPaint = -Infinity;
      this._wake();
    }

    setPersistent(on: boolean, { animate = true } = {}): void {
      if (on === this._persistent) return;
      if (this._pointer) this._pointerEnd({ pointerId: this._pointer.id }, true);
      const wasUltra = this._isUltra;
      this._persistent = on;
      this._control.setAttribute('aria-disabled', String(on));
      this._control.classList.toggle('persistent', on);
      this._renderLabel(animate && !this._motion.matches, on ? 1 : -1);
      this._position.target = this._rest;
      this._persist.target = on ? 1 : 0;
      if (on) this._persistentStarted = animate ? performance.now() : 0;
      if (animate) this._ultraChanged(wasUltra);
      else {
        for (const s of [this._position, this._persist]) {
          s.value = s.target;
          s.velocity = 0;
        }
        this._settleUltra();
      }
      this._lastPaint = -Infinity;
      this._wake();
    }

    // Only going from off to on plays the reveal: moving between levels while
    // it runs must not restart it.
    private _ultraChanged(wasUltra: boolean): void {
      if (this._isUltra && !wasUltra) this._ultraStarted = performance.now();
      if (!this._isUltra) this._ultra.target = 0;
    }

    private _settleUltra(): void {
      this._ultra.value = this._ultra.target = this._isUltra ? 1 : 0;
      this._ultra.velocity = 0;
      this._ultraStarted = this._isUltra ? performance.now() - 8000 : null;
    }

    private _setIndex(index: number, animate: boolean): boolean {
      if (index === this._index) return false;
      const previous = this._index;
      const wasUltra = this._isUltra;
      this._index = index;
      this._control.setAttribute('aria-valuenow', String(index));
      this._renderLabel(animate && !this._motion.matches, index > previous ? 1 : -1);
      this._ultraChanged(wasUltra);
      this._lastPaint = -Infinity;
      return true;
    }

    private _emitChange(): void {
      const level = this._levels[this._index];
      this.dispatchEvent(
        new CustomEvent<EffortSliderChangeDetail>('change', {
          bubbles: true,
          composed: true,
          detail: { value: this.value, index: this._index, label: level.label },
        }),
      );
    }

    private _renderLabel(animate: boolean, direction: 1 | -1 = 1): void {
      this._control.setAttribute('aria-valuetext', this._label);
      rollValueLabel(this._slot, this._label, {
        ultra: this._persistent || isUltraLevel(this._levels[this._index]),
        animate,
        direction,
      });
    }

    private _syncTicks(): void {
      this._ticks.replaceChildren(
        ...this._levels.map(() => {
          const tick = document.createElement('i');
          tick.className = 'tick';
          return tick;
        }),
      );
    }

    private _pointerDown(event: PointerEvent): void {
      if (this._persistent || this._pointer || !event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      this._resize();
      if (!this._travel) return;
      const rect = this._rail.getBoundingClientRect();
      const thumbWidth = this._height * 0.8;
      const center = rect.left + this._position.value * this._travel + thumbWidth / 2;
      const onThumb = Math.abs(event.clientX - center) <= thumbWidth / 2 + 5;
      this._pointer = {
        id: event.pointerId,
        start: this._index,
        left: rect.left,
        grab: onThumb ? event.clientX - center : 0,
      };
      this._control.setPointerCapture(event.pointerId);
      this._control.classList.add('pointer-focus');
      this._control.focus({ preventScroll: true });
      this._press.target = 1;
      this._pointerMove(event);
    }

    private _pointerMove(event: PointerEvent): void {
      if (this._pointer?.id !== event.pointerId) return;
      const raw =
        (event.clientX - this._pointer.left - this._height * 0.4 - this._pointer.grab) /
        this._travel;
      this._position.target = clamp(raw);
      this._setIndex(Math.round(this._position.target * (this._levels.length - 1)), true);
      this._wake();
    }

    private _pointerEnd(event: { pointerId: number }, cancelled: boolean): void {
      if (this._pointer?.id !== event.pointerId) return;
      const { start, id } = this._pointer;
      this._pointer = null;
      if (cancelled) this._setIndex(start, true);
      this._position.target = this._rest;
      this._press.target = 0;
      if (this._control.hasPointerCapture(id)) this._control.releasePointerCapture(id);
      this._wake();
      if (!cancelled && start !== this._index) this._emitChange();
    }

    private _keyDown(event: KeyboardEvent): void {
      this._control.classList.remove('pointer-focus');
      if (this._persistent) return;
      const index = effortIndexFromKey(event.key, this._index, this._levels.length - 1);
      if (index === undefined) return;
      event.preventDefault();
      this.setValue(index, { emit: true });
    }

    private _resize(): void {
      // Layout size: the popover is still scaling in when the slider first measures.
      const { offsetWidth: width, offsetHeight: height } = this._rail;
      if (!width || !height) return;
      this._width = width;
      this._height = height;
      this._travel = width - height * 0.8;
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const w = Math.round(width * dpr);
      const h = Math.round(height * dpr);
      if (this._canvas.width !== w || this._canvas.height !== h) {
        this._canvas.width = w;
        this._canvas.height = h;
        this._ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      this._lastPaint = -Infinity;
      this._render(performance.now());
      this._wake();
    }

    private _wake(): void {
      if (this._raf || !this.isConnected || document.hidden || !this._onscreen) return;
      clearTimeout(this._paceTimer);
      this._paceTimer = 0;
      this._lastTime = performance.now();
      this._raf = requestAnimationFrame(this._frame);
    }

    private _sleep(): void {
      cancelAnimationFrame(this._raf);
      clearTimeout(this._paceTimer);
      this._paceTimer = 0;
      this._raf = 0;
      this._lastTime = 0;
    }

    private _tick(time: number): void {
      this._raf = 0;
      if (!this.isConnected || document.hidden || !this._onscreen) return;
      const dt = Math.min((time - this._lastTime) / 1000, 1 / 30);
      this._lastTime = time;
      const ultraHere = this._isUltra;
      const age = this._ultraStarted === null ? 0 : time - this._ultraStarted;
      const waiting = ultraHere && age < 180;
      this._ultra.target = ultraHere && !waiting ? 1 : 0;
      let moving = false;
      if (this._motion.matches) {
        for (const s of [this._position, this._press, this._ultra, this._persist]) {
          s.value = s.target;
          s.velocity = 0;
        }
        this._ultra.value = ultraHere ? 1 : 0;
      } else {
        moving = integrate(this._position, dt, 650, 42) || moving;
        moving = integrate(this._press, dt, 600, 37) || moving;
        moving = integrate(this._ultra, dt, 85, 19) || moving;
        moving = integrate(this._persist, dt, 120, 22) || moving;
      }
      this._render(time);
      const shimmering = (ultraHere || this._persistent) && !this._motion.matches;
      if (moving || (waiting && !this._motion.matches)) {
        this._raf = requestAnimationFrame(this._frame);
      } else if (shimmering) {
        clearTimeout(this._paceTimer);
        this._paceTimer = window.setTimeout(() => {
          this._paceTimer = 0;
          if (this.isConnected && !document.hidden && this._onscreen && !this._raf)
            this._raf = requestAnimationFrame(this._frame);
        }, 1000 / 30);
      }
    }

    private _render(time: number): void {
      if (!this._width) return;
      const p = clamp(this._position.value);
      const press = clamp(this._press.value);
      const ultra = clamp(this._ultra.value);
      const persist = clamp(this._persist.value);
      const stretch = this._motion.matches
        ? 0
        : Math.min(Math.abs(this._position.velocity) * 0.012, 0.022);
      this._thumb.style.transform = `translate3d(${String(p * this._travel)}px,0,0) scale(${String(1 + press * 0.055 + stretch)},${String(1 + press * 0.08 - stretch * 0.45)})`;
      this._fill.style.transform = `scaleX(${String((p * this._travel + this._height * 0.4) / this._width)})`;
      this._fill.style.opacity = String(1 - ultra);
      this._base.style.opacity = String(ultra);
      this._control.classList.toggle('ultra-on', ultra > 0.5);
      this._infinity.style.opacity = String(persist);
      if (
        this._ctx &&
        (time - this._lastPaint >= 1000 / 30 || ultra === 0 || this._motion.matches)
      ) {
        paintUltraField({
          ctx: this._ctx,
          width: this._width,
          height: this._height,
          time,
          opacity: ultra,
          startedAt: this._ultraStarted,
          reducedMotion: this._motion.matches,
        });
        paintPersistentField({
          ctx: this._ctx,
          width: this._width,
          height: this._height,
          reach: p * this._width,
          time,
          opacity: persist,
          startedAt: this._persistentStarted,
          reducedMotion: this._motion.matches,
        });
        this._lastPaint = time;
      }
    }
  }

  customElements.define('effort-slider', EffortSlider);
}
