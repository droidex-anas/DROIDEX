import { Aurora } from './aurora';
import { stir } from './flakes';
import { greetYear, holdFirework, launchAt } from './fireworks';
import { firCovers } from './fir';
import { clearLedge, Ledges } from './ledges';
import { paintAir } from './paintAir';
import { GroundPainter } from './paintGround';
import { winterPalette, type WinterPalette } from './palette';
import type { WinterSeason } from './season';
import { markSign, type NewYearSign } from './sign';
import { carry, letGo, pickUp } from './snowball';
import { createWorld, isLively, resizeWorld, stepWorld, type World } from './world';
import { mixHex } from '../../../lib/themeTokens';
import { widen } from './drift';

// Falling snow needs no more than this; anything thrown runs at full rate.
const QUIET_FRAME_MS = 1000 / 30;
const LONGEST_STEP = 0.05;
const RECOLOR_SECONDS = 0.8;
// The wind from the pointer keeps full rate this long after it moves.
const STIRRED_SECONDS = 0.5;
const MIDNIGHT_SHOW_SECONDS = 20;
const LATE_SHOW_SECONDS = 7;

// The year is greeted once for as long as the app is open.
let greeted = false;

const NOT_EMPTY =
  'button, a, input, textarea, h1, p, span, img, svg, [role], [contenteditable], [data-snow-ledge]';

export interface WinterLook {
  bg: string;
  fg: string;
  hue: string;
  /** The harness mark as dots, for a firework in its shape. */
  mark: [number, number][];
}

/** Runs the scene in its two canvases and listens for play on the page around it. */
export class WinterStage {
  private readonly world: World;
  private readonly ground: GroundPainter;
  private readonly air: CanvasRenderingContext2D;
  private readonly listening = new AbortController();
  private readonly observer: ResizeObserver;
  private readonly ledges: Ledges;
  private readonly aurora: Aurora;
  private palette: WinterPalette;
  private look: WinterLook;
  private fromHue: string;
  private recolored = 1;
  private running = true;
  private frame = 0;
  private last = 0;
  // Eases to nothing when the window loses focus, so the snow comes to rest.
  private pace = 0;
  private stirred = 0;
  private allLit = false;
  private origin = { left: 0, top: 0 };
  private pointer: { x: number; y: number; at: number } | null = null;

  constructor(
    private readonly page: HTMLElement,
    sky: HTMLCanvasElement,
    ground: HTMLCanvasElement,
    private readonly airCanvas: HTMLCanvasElement,
    season: WinterSeason,
    look: WinterLook,
    private readonly still: boolean,
  ) {
    const air = airCanvas.getContext('2d');
    if (!air) throw new Error('Canvas 2D context is unavailable');
    this.air = air;
    this.aurora = new Aurora(sky);
    this.ground = new GroundPainter(ground);
    this.world = createWorld(season);
    this.world.fireworks.mark = look.mark;
    this.look = look;
    this.fromHue = look.hue;
    this.palette = winterPalette(look, look.hue);
    this.ledges = new Ledges(page, this.placeLedges);
    this.observer = new ResizeObserver(this.fit);
    this.observer.observe(page);
    this.listen();
  }

  setLook(look: WinterLook): void {
    const recolor = look.hue !== this.look.hue && look.bg === this.look.bg && !this.still;
    this.fromHue = recolor ? this.look.hue : look.hue;
    this.recolored = recolor ? 0 : 1;
    this.look = look;
    this.world.fireworks.mark = look.mark;
    if (!recolor) this.repaint();
    this.wake();
  }

  setSign(sign: NewYearSign): void {
    const { world } = this;
    const before = world.sign;
    world.sign = sign;
    if (world.width > 0) {
      if (before) markSign(world, before);
      markSign(world, sign);
      // The clock keeps time while the snow rests.
      if (this.frame === 0) this.paint();
    }
    if (sign.secondsLeft > 0 || !this.running || this.still) return;
    if (before && before.secondsLeft > 0) greetYear(world, MIDNIGHT_SHOW_SECONDS);
    else if (!greeted) greetYear(world, LATE_SHOW_SECONDS);
    greeted = true;
    this.wake();
  }

  setRunning(running: boolean): void {
    this.running = running;
    this.wake();
  }

  stop(): void {
    this.listening.abort();
    this.observer.disconnect();
    this.ledges.stop();
    this.aurora.clear();
    cancelAnimationFrame(this.frame);
  }

  private listen(): void {
    const { signal } = this.listening;
    const passive = { signal, passive: true };
    window.addEventListener('focus', this.wake, passive);
    window.addEventListener('blur', this.wake, passive);
    document.addEventListener('visibilitychange', this.wake, passive);
    this.page.addEventListener('pointerdown', this.press, passive);
    this.page.addEventListener('mousedown', this.keepFocus, { signal });
    this.page.addEventListener('pointerover', this.locate, passive);
    this.page.addEventListener('pointerover', this.brush, passive);
    this.page.addEventListener('input', this.brush, passive);
    // Cards rise into place, and scroll in a short window.
    this.page.addEventListener('animationend', this.placeLedges, passive);
    this.page.addEventListener('scroll', this.placeLedges, { ...passive, capture: true });
    window.addEventListener('pointermove', this.move, passive);
    window.addEventListener('pointerup', this.release, passive);
    window.addEventListener('pointercancel', this.release, passive);
  }

  // A tile keeps its size when it trades places, so its position is read on use.
  private readonly locate = (): DOMRect => {
    const box = this.page.getBoundingClientRect();
    this.origin = { left: box.left, top: box.top };
    return box;
  };

  private readonly fit = (): void => {
    const box = this.locate();
    const width = Math.round(box.width);
    const height = Math.round(box.height);
    if (width === 0 || height === 0) return;
    if (width === this.world.width && height === this.world.height) return;
    resizeWorld(this.world, width, height);
    this.ground.resize(this.world);
    this.airCanvas.width = width * this.scale();
    this.airCanvas.height = height * this.scale();
    this.findCards();
    if (this.still && this.world.season === 'new-year') {
      holdFirework(this.world, width * 0.84, height * 0.2);
    }
    this.repaint();
    this.wake();
  };

  private readonly placeLedges = (): void => {
    if (this.world.width === 0) return;
    this.findCards();
    this.paint();
  };

  private findCards(): void {
    const { world, ledges } = this;
    world.ledges = ledges.measure();
    if (world.cardsEnd === ledges.end) return;
    world.cardsEnd = ledges.end;
    if (world.sign) widen(world.changed, 0, world.width);
  }

  // Typing knocks the snow off the composer, and pointing at a card off that card.
  private readonly brush = (event: Event): void => {
    if (this.still || !this.running) return;
    const typed = event.type === 'input';
    if (!typed && !(event.target instanceof Element && event.target.closest('button'))) return;
    const ledge = this.ledges.under(event.target);
    if (!ledge) return;
    clearLedge(ledge, this.world.pieces);
  };

  private scale(): number {
    return Math.min(2, window.devicePixelRatio);
  }

  private repaint(): void {
    this.palette = winterPalette(this.look, mixHex(this.fromHue, this.look.hue, this.recolored));
    // A scene not laid out yet is painted once it has a size.
    if (this.world.width === 0) return;
    widen(this.world.changed, 0, this.world.width);
    this.paint();
    // The sky covers the page, so it takes a new colour once, not every frame.
    if (this.allLit && this.recolored === 1) this.paintSky();
  }

  private paintSky(): void {
    this.aurora.paint(this.world.width, this.world.height, this.palette.sky);
  }

  // Lighting the last tree by hand brings the sky out.
  private noticeAllLit(): void {
    const { firs, season } = this.world;
    // A scene not laid out yet has no trees, so none is lit.
    if (this.allLit || season !== 'christmas' || firs.length === 0) return;
    if (firs.some((fir) => fir.glow < 1)) return;
    this.allLit = true;
    this.paintSky();
  }

  private paint(): void {
    this.ground.paint(this.world, this.palette);
    paintAir(this.air, this.world, this.palette, this.scale());
  }

  private plays(event: MouseEvent): boolean {
    if (event.button !== 0 || event.ctrlKey || !this.running) return false;
    return event.target instanceof Element && !event.target.closest(NOT_EMPTY);
  }

  // A throw selects no text on its way and leaves the composer ready to type in.
  private readonly keepFocus = (event: MouseEvent): void => {
    if (this.plays(event)) event.preventDefault();
  };

  private readonly press = (event: PointerEvent): void => {
    if (!this.plays(event)) return;
    this.locate();
    const x = event.clientX - this.origin.left;
    const y = event.clientY - this.origin.top;
    if (this.still && this.world.season === 'new-year') {
      holdFirework(this.world, x, y);
      this.repaint();
      return;
    }
    if (this.still) {
      const fir = this.world.firs.findLast((each) => firCovers(each, x, y));
      if (!fir) return;
      fir.lit = true;
      fir.glow = 1;
      this.repaint();
      this.noticeAllLit();
      return;
    }
    if (this.world.season === 'new-year') launchAt(this.world, x, y);
    else pickUp(this.world, x, y);
    this.wake();
  };

  private readonly move = (event: PointerEvent): void => {
    if (this.still || !this.running) return;
    const x = event.clientX - this.origin.left;
    const y = event.clientY - this.origin.top;
    const before = this.pointer;
    this.pointer = { x, y, at: event.timeStamp };
    carry(this.world, x, y);
    const overPage = x > 0 && y > 0 && x < this.world.width && y < this.world.height;
    if (!before || !overPage) return;
    const seconds = Math.max(0.004, (event.timeStamp - before.at) / 1000);
    if (seconds > 0.1) return;
    stir(this.world.flakes, x, y, (x - before.x) / seconds, (y - before.y) / seconds);
    this.stirred = STIRRED_SECONDS;
  };

  private readonly release = (): void => {
    letGo(this.world);
  };

  private wanted(): boolean {
    if (!this.running || this.still || document.hidden) return false;
    return document.hasFocus() || this.world.fireworks.greeting > 0;
  }

  private readonly wake = (): void => {
    if (document.hidden) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      return;
    }
    if (this.frame !== 0 || !(this.wanted() || this.recolored < 1)) return;
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  };

  private readonly tick = (now: number): void => {
    this.frame = 0;
    const wanted = this.wanted();
    const lively = isLively(this.world) || this.stirred > 0 || this.recolored < 1;
    const elapsed = now - this.last;
    if (lively || elapsed > QUIET_FRAME_MS - 4) {
      this.last = now;
      const seconds = Math.min(LONGEST_STEP, elapsed / 1000);
      this.pace += ((wanted ? 1 : 0) - this.pace) * Math.min(1, seconds * 6);
      this.stirred = Math.max(0, this.stirred - seconds);
      stepWorld(this.world, seconds * this.pace);
      if (this.recolored < 1) {
        this.recolored = Math.min(1, this.recolored + seconds / RECOLOR_SECONDS);
        this.repaint();
      } else {
        this.paint();
      }
      this.noticeAllLit();
    }
    if (wanted || this.pace > 0.02 || this.recolored < 1) {
      this.frame = requestAnimationFrame(this.tick);
    }
  };
}
