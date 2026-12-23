import type { ComputerUseLevel } from '@droidex/protocol';

/** What a sentence says for good about the apps it names. */
interface AppPermission {
  names: string[];
  level: Extract<ComputerUseLevel, 'full' | 'ask'>;
}

const START = String.raw`^(?:(?:ok|okay|yes|yeah|and|also|so|please),? )*(?:(?:from now on|by default),? )?(?:please )?`;
const LATER = String.raw`(?:,? (?:always|by default|from now on|any ?time|again|any ?more))*`;
const NO_ASKING = String.raw`(?:(?:you |u )?(?:don't|do not)(?: (?:need|have) to)? ask|no need to ask|without asking)(?: me)?(?: for)?(?: (?:my )?permission)?(?: from me)?(?: again| every ?time)?`;
const NAMES = String.raw`(?:the )?(?<names>.{1,80}?)(?: app)?`;

// The permission has to be the whole sentence. One that adds anything to it
// leaves a name that is no app, and nothing changes.
const ALWAYS = [
  `${START}(?:you|u)(?: always)?(?: can| may|(?:'re| are)(?: always)? allowed to)(?: always)? use ${NAMES}${LATER}(?:,?(?: and| so)? ${NO_ASKING})?${LATER}$`,
  `${START}(?:always )?use ${NAMES}${LATER} without asking(?: me)?(?: for permission)?${LATER}$`,
  `${START}always allow ${NAMES}$`,
  `${START}(?:don't|do not|never|stop) ask(?:ing)?(?: me)?(?: again)?(?: for permission)? (?:before using|before you use|when you use) ${NAMES}${LATER}$`,
].map((form) => new RegExp(form));
const ASK = [
  `${START}(?:always )?ask(?: me)?(?: first)?(?: for)?(?: permission)? (?:before using|before you use|when you use|about) ${NAMES}${LATER}$`,
  `${START}(?:don't|do not|never|stop) us(?:e|ing) ${NAMES}${LATER}(?: without asking(?: me)?(?: first)?)?$`,
].map((form) => new RegExp(form));
// Without one of these a sentence is about the task at hand: "you can use Safari
// again" only ends a pause.
const LASTS =
  /\b(?:always|by default|from now on|any ?time|every ?time|ask.* again|any ?more|never|stop)\b|^ask |without asking me first$/;

// What comes with a message, such as an attached file or a pasted page, brings
// a mention, a line break, quotation marks or length. None of it is the user's
// own word.
const HOLDS_MORE = /[@\n"“”«»]|^.{500}/;

/** The lasting permissions a message the user typed gives or takes back. */
export function permissionsIn(message: string): AppPermission[] {
  const text = message
    .trim()
    .toLowerCase()
    .replaceAll('’', "'")
    .replaceAll(/\bdont\b/g, "don't");
  if (HOLDS_MORE.test(text)) return [];
  return text.split(/[.!]+(?:\s+|$)/).flatMap((sentence): AppPermission[] => {
    if (!LASTS.test(sentence)) return [];
    const always = namesIn(sentence, ALWAYS);
    if (always) return [{ names: always, level: 'full' }];
    const ask = namesIn(sentence, ASK);
    return ask ? [{ names: ask, level: 'ask' }] : [];
  });
}

function namesIn(sentence: string, forms: RegExp[]): string[] | undefined {
  for (const form of forms) {
    const names = form.exec(sentence)?.groups?.names;
    if (names) return names.split(/,? and |, /);
  }
  return undefined;
}
