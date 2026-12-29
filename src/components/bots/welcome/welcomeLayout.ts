import { useLayoutEffect, useState, type RefObject } from 'react';
import { useViewportLayout } from '../../../hooks/useViewportLayout';
import { FURTHEST } from './crewSpots';

/** The stage the welcome is drawn for; a larger one enlarges everything alike. */
const DRAWN_FOR = { width: 1280, height: 800 };
const MAX_SCALE = 1.7;
/** From here down it takes its short sizes; the same line as Tailwind's `short:`. */
const SHORT = 720;
/** The bot takes no more of a narrow stage than this. */
const FACE_SHARE = 0.23;
/** What the furthest agent needs beside where it stands. */
const REACH_MARGIN = 78;

const TITLE_BAR = 44;
const TITLE = 52;
const SPEECH = 40;
const SPEECH_TAIL = 9;
/** Ears and hats rise this far above the face's square, as a share of its size. */
const HEADROOM = 0.3;
/** A body ends this far above the bottom of its square. */
const FOOTROOM = 0.075;
const SCENE = 200;
const ACTION = 36;

/** A phone's title, two lines of it with room for the name field, over two lines of what the bot says. */
const PHONE_WORDS = 148;
const PHONE_FACE = { least: 88, most: 128 };
const PHONE_GAP = 12;
/** The least width that holds the bot and the scene side by side on a phone turned over. */
const PHONE_BESIDE = 480;

interface Face {
  size: number;
  /** Down from the window's top edge, in px. */
  top: number;
  /** Where its middle is, as a share of the window's width. */
  across: number;
}

/** The scene fills what the bot leaves, and scrolls, over the button at the bottom. */
export interface PhoneLayout {
  phone: true;
  face: Face;
  sceneTop: number;
  /** The scene stands beside the bot instead of under it. */
  beside: boolean;
}

export interface StageLayout {
  phone: false;
  face: Face;
  /** How much larger than drawn everything but the face is. The rest is in drawn px. */
  scale: number;
  titleTop: number;
  speechTop: number;
  sceneTop: number;
  /** How far above the scene the bot's feet are, for what stands beside it. */
  feet: number;
  /** How far to the sides there is room, as a share of what the agents like. */
  reach: number;
  actionTop: number;
}

export type WelcomeLayout = PhoneLayout | StageLayout;

/**
 * Where everything in the welcome stands on a stage this large. Nothing here
 * depends on the step, so the bot, the words and the button never move between
 * them. The intro film ends with the bot idle, on `--bg`, in `face`.
 */
function stageLayout(width: number, height: number): StageLayout {
  const fit = Math.min(width / DRAWN_FOR.width, height / DRAWN_FOR.height);
  const scale = Math.min(MAX_SCALE, Math.max(1, fit));
  const drawnHeight = height / scale;
  const drawnWidth = width / scale;
  const short = height <= SHORT;
  const gap = short ? { title: 8, scene: 12, action: 14 } : { title: 16, scene: 20, action: 32 };
  const tall = Math.max(124, 124 + (drawnHeight - 600) * 0.54);
  const size = Math.min(248, tall, Math.max(148, drawnWidth * FACE_SHARE));

  const overFace = TITLE + gap.title + SPEECH + SPEECH_TAIL + size * HEADROOM;
  const total = overFace + size + gap.scene + SCENE + gap.action + ACTION;
  const titleTop = Math.round(TITLE_BAR + (drawnHeight - TITLE_BAR - total) / 2);
  const faceTop = titleTop + overFace;
  const sceneTop = Math.round(faceTop + size + gap.scene);
  return {
    phone: false,
    face: { size: Math.round(size * scale), top: Math.round(faceTop * scale), across: 0.5 },
    scale,
    titleTop,
    speechTop: titleTop + TITLE + gap.title,
    sceneTop,
    feet: Math.round(gap.scene + size * FOOTROOM),
    reach: Math.min(1, (drawnWidth / 2 - REACH_MARGIN) / FURTHEST),
    actionTop: sceneTop + SCENE + gap.action,
  };
}

/** As on the larger stage, only the words and the scene change from step to step. */
function phoneLayout(width: number, height: number): PhoneLayout {
  const beside = width >= PHONE_BESIDE && width > height;
  const overHead = TITLE_BAR + PHONE_WORDS + SPEECH_TAIL;
  const room = beside
    ? (height - overHead - PHONE_GAP) / (1 + HEADROOM)
    : PHONE_FACE.least + (height - 600) * 0.3;
  const size = Math.round(Math.min(PHONE_FACE.most, Math.max(PHONE_FACE.least, room)));
  const top = Math.round(overHead + size * HEADROOM);
  return {
    phone: true,
    face: { size, top, across: beside ? 0.25 : 0.5 },
    sceneTop: beside ? TITLE_BAR : top + size + PHONE_GAP,
    beside,
  };
}

/** For the welcome on `stage`, or over the whole window. */
export function useWelcomeLayout(stage?: RefObject<HTMLElement | null>): WelcomeLayout {
  const { phone } = useViewportLayout();
  const [size, setSize] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  useLayoutEffect(() => {
    const element = stage?.current ?? document.documentElement;
    const measure = () => {
      const { clientWidth: width, clientHeight } = element;
      setSize((was) => {
        // A keyboard covers the stage from below; the bot keeps its size and place.
        const height =
          phone && was.width === width ? Math.max(was.height, clientHeight) : clientHeight;
        return was.width === width && was.height === height ? was : { width, height };
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [stage, phone]);
  return (phone ? phoneLayout : stageLayout)(size.width, size.height);
}
