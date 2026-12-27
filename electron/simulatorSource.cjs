// Tells which view of a traced app is at a point of its screen, from what the
// tracer wrote about the app's code and what the listener in the app saw. See
// native/simulator-trace/. An answer is exact only when the code settles it.

const path = require('node:path');

/** With content and no style of its own, a button draws its content. A style set around it may draw more. */
const PRESSABLE = new Set(['Button', 'NavigationLink', 'Link', 'Menu', 'ShareLink']);
/** These draw rows, titles and bars of their own, which have no site. */
const DRAWS_ITSELF = new Set(['List', 'Form', 'NavigationStack', 'NavigationSplitView', 'TabView']);
const SCROLLS = new Set(['ScrollView', 'List', 'Form']);
/** What is in these lies side by side. */
const SPREADS = new Set([
  ...['VStack', 'HStack', 'LazyVStack', 'LazyHStack', 'Grid', 'GridRow', 'LazyVGrid', 'LazyHGrid'],
  ...SCROLLS,
]);
/** How much larger than its content a component may be and still be the same thing: a 44 point target. */
const TARGET = 24;
/** How near to a line along an edge a point has to be to mean the line. */
const NEAR = 4;
const HIDDEN_OPACITY = 0.05;
const CONTENT = 1;
const MOST_ENCLOSING = 6;
const MOST_CANDIDATES = 5;
const MOST_COMPARED = 100;

const holds = (box, { x, y }) =>
  x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;
const area = ({ width, height }) => width * height;
const middleOf = ({ x, y, width, height }) => ({ x: x + width / 2, y: y + height / 2 });
const inset = ({ x, y, width, height }, by) => ({
  x: x + by,
  y: y + by,
  width: width - 2 * by,
  height: height - 2 * by,
});
const isWithin = (inner, outer, slack) =>
  inner.x >= outer.x - slack &&
  inner.y >= outer.y - slack &&
  inner.x + inner.width <= outer.x + outer.width + slack &&
  inner.y + inner.height <= outer.y + outer.height + slack;

/** The capsule in a box lies inside every shape with round corners there. */
function isInCapsule({ x, y, width, height }, point) {
  const radius = Math.min(width, height) / 2;
  const dx = Math.max(x + radius - point.x, 0, point.x - (x + width - radius));
  const dy = Math.max(y + radius - point.y, 0, point.y - (y + height - radius));
  return Math.hypot(dx, dy) <= radius;
}

function* above(view) {
  for (let at = view.parent; at; at = at.parent) yield at;
}
function* below(view) {
  for (const child of view.children) {
    yield child;
    yield* below(child);
  }
}
const isIn = (view, outer) => above(view).some((at) => at === outer);
const isHeldBy = (site, holder) => site.scope === `s${holder.id}`;

/**
 * Joins what the app reported into a tree. A record knows its node: its site,
 * inside the node of the site around it. With several views at the node around
 * it, as rows from one `ForEach`, it belongs to the one it lies in.
 */
function joinViews({ siteOf, open }, { nodes, records }) {
  const nodeOf = new Map(
    nodes.map(([id, parent, site]) => [id, { parent, site: siteOf.get(site), stands: [] }]),
  );
  const views = records.map(({ node, x, y, width, height, opacity, order }) => ({
    node,
    site: nodeOf.get(node).site,
    box: { x, y, width, height },
    opacity,
    order,
    children: [],
  }));
  const viewsAt = Map.groupBy(views, ({ node }) => node);

  /** The use of a helper has no frame, and stands once in each view it is in. */
  function placeAt(id, of) {
    const node = nodeOf.get(id);
    const held = holderOf(node.parent, of);
    let place = node.stands.find(({ parent }) => parent === held.parent);
    if (!place) {
      place = {
        site: node.site,
        isPlace: true,
        opacity: 1,
        order: of.order,
        children: [],
        ...held,
      };
      node.stands.push(place);
    }
    return place;
  }

  /** What a view stands in. `isLoose` when more than one could be it. */
  function holderOf(id, view) {
    if (!id) return {};
    const all = viewsAt.get(id) ?? [];
    if (all.length === 1) return { parent: all[0] };
    const around = all.filter(({ box }) => holds(box, middleOf(view.box)));
    if (around.length === 0) return { parent: placeAt(id, view), isLoose: all.length > 0 };
    const distance = ({ order }) => Math.abs(order - view.order);
    const parent = around.reduce((a, b) => (distance(b) < distance(a) ? b : a));
    return { parent, isLoose: around.length > 1 };
  }

  for (const view of views) Object.assign(view, holderOf(nodeOf.get(view.node).parent, view));
  views.push(...[...nodeOf.values()].flatMap(({ stands }) => stands));

  // A helper that is not traced, and has nothing in it, may still draw something.
  const filled = new Set();
  for (const { node } of records)
    for (let id = node; id && !filled.has(id); id = nodeOf.get(id).parent) filled.add(id);
  for (const [id, { parent, site }] of nodeOf) {
    if (filled.has(id) || !site.isHelper) continue;
    if (!open.has(`s${site.id}`) && !open.has(site.enclosingType)) continue;
    let slot = site.slot;
    let owner = parent;
    while (owner && !viewsAt.has(owner) && nodeOf.get(owner).site.isHelper) {
      slot = nodeOf.get(owner).site.slot;
      owner = nodeOf.get(owner).parent;
    }
    for (const view of viewsAt.get(owner) ?? []) {
      view.hasUntraced = true;
      view.hasUntracedOver ||= slot === 'overlay';
    }
  }
  return views;
}

/** Above 0 when `a` is drawn over `b`. Null when the code does not say. */
function compareOrder(a, b) {
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    if (a[index] === b[index]) continue;
    if (a[index] === null || b[index] === null) return null;
    if (a[index] === undefined || b[index] === undefined) return a.length - b.length;
    return a[index] - b[index];
  }
  return null;
}

/** Which of two views is drawn on top, in the terms of `compareOrder`. */
function compareDepth(a, b) {
  const pathA = [...above(a)].reverse().concat(a);
  const pathB = [...above(b)].reverse().concat(b);
  let shared = 0;
  while (pathA[shared] && pathA[shared] === pathB[shared]) shared += 1;
  const restA = pathA.slice(shared);
  const restB = pathB.slice(shared);
  if (restA.length === 0 || restB.length === 0) return restA.length - restB.length;
  if ([...restA, ...restB].some(({ site }) => site.hasZIndex)) return null;
  if ([...pathA, ...pathB].some(({ isLoose }) => isLoose)) return null;
  const [{ site: siteA }] = restA;
  const [{ site: siteB }] = restB;
  if (siteA === siteB) return null;
  if (siteA.scope === siteB.scope) return compareOrder(siteA.order, siteB.order);
  // One stands in the shared view's own closures. The other came from somewhere else, so it is content.
  const holder = pathA[shared - 1]?.site;
  const [rankA, rankB] = [siteA, siteB].map((site) =>
    holder && isHeldBy(site, holder) ? site.order[0] : CONTENT,
  );
  return rankA === null || rankB === null || rankA === rankB ? null : rankA - rankB;
}

const useName = ({ callee, isHelper }) => `${isHelper ? 'helper ' : ''}${callee}`;

/** The view that a style or a modifier is on: the button around `configuration.label`, or what `content` is. */
const styledBy = (style) =>
  (style.site.callee === 'content' ? below(style) : above(style)).find(
    ({ isPlace, site }) =>
      !isPlace &&
      !site.isHelper &&
      !site.isStyle &&
      site.enclosingType !== style.site.enclosingType,
  );

/** What the tracer wrote, ready to be looked up in. */
const readCode = ({ sites, changed, components, several, open }) => ({
  siteOf: new Map(sites.map((site) => [site.id, site])),
  /** The components and helpers used in more than one place. */
  reused: new Set(
    [...Map.groupBy(sites, useName)].flatMap(([name, uses]) => (uses.length > 1 ? name : [])),
  ),
  /** When each traced file was last changed before the build. */
  changed: new Map(Object.entries(changed)),
  components: new Set(components),
  several: new Set(several),
  open: new Set(open),
});

/**
 * Reads one screen of a traced app. A view that is found comes as `{ isExact,
 * view, definition, others }`: for a component that is one thing on the screen,
 * `view` is its use and `definition` the view inside it. `others` are what else
 * it could be, the likeliest first.
 */
function readTracedScreen(code, screen) {
  const all = joinViews(code, screen);
  const isVisible = ({ opacity }) => opacity >= HIDDEN_OPACITY;
  for (const view of all) if (isVisible(view)) view.parent?.children.push(view);

  // Only the sheet or cover that opened last can be seen.
  const layerOf = (view) => [view, ...above(view)].find(({ site }) => site.slot === 'presentation');
  const layers = new Set(all.filter(isVisible).map(layerOf));
  layers.delete(undefined);
  const front = [...layers].toSorted((a, b) => b.order - a.order)[0];
  const hasUnknownLayer = screen.presented > layers.size;
  const views = all.filter((view) => isVisible(view) && layerOf(view) === front);

  const painting = new Map();
  function paints(view) {
    if (!painting.has(view)) painting.set(view, readPaint(view));
    return painting.get(view);
  }
  const paintsBelow = (view) => below(view).some(paints);
  /** Its file is traced, but not what it draws. */
  const isUntracedComponent = ({ site, children }) =>
    code.components.has(site.callee) && children.length === 0;
  function readPaint(view) {
    const { isPlace, site, children } = view;
    if (isPlace || site.isHelper) return false;
    if (site.paints === 'none') return isUntracedComponent(view);
    const drawsContent = site.paints === 'part' && PRESSABLE.has(site.callee) && site.hasContent;
    return (
      !drawsContent || children.length === 0 || children.some((at) => paints(at) || paintsBelow(at))
    );
  }

  /** Something without a site may be drawn in the view. */
  function isOpen(view) {
    const { site, hasUntraced } = view;
    return (
      hasUntraced ||
      code.open.has(`s${site.id}`) ||
      code.open.has(site.callee) ||
      (code.open.has(site.enclosingType) && site.hasContent) ||
      isUntracedComponent(view)
    );
  }
  /** Something without a site may be drawn over the view. */
  const mayBeUnder = (view) =>
    above(view).some(
      (at) =>
        !at.site.isHelper &&
        (at.hasUntracedOver ||
          code.open.has(`over s${at.site.id}`) ||
          (!SPREADS.has(at.site.callee) && (at.hasUntraced || code.open.has(`s${at.site.id}`)))),
    );

  /** A list that ends at the safe area goes on drawing to the edge of the screen. */
  function reaches({ site, box }, point) {
    if (holds(box, point) || !SCROLLS.has(site.callee)) return holds(box, point);
    const [width, height] = screen.screen;
    const [safeX, safeY, safeWidth, safeHeight] = screen.safe;
    const isNear = (a, b) => Math.abs(a - b) <= 0.5;
    const left = isNear(box.x, safeX) ? 0 : box.x;
    const top = isNear(box.y, safeY) ? 0 : box.y;
    const right = isNear(box.x + box.width, safeX + safeWidth) ? width : box.x + box.width;
    const bottom = isNear(box.y + box.height, safeY + safeHeight) ? height : box.y + box.height;
    return holds({ x: left, y: top, width: right - left, height: bottom - top }, point);
  }

  /** Whether a view is cut off before the point: scrolled out of its list, say. Null when it may be. */
  function isCutOff(view, point) {
    let answer = false;
    let child = view;
    for (const at of above(view)) {
      if (!at.isPlace && at.site.clips && !reaches(at, point)) {
        const rank = isHeldBy(child.site, at.site) ? child.site.order[0] : CONTENT;
        if (rank === CONTENT) return true;
        // A toolbar or a bar hangs off its list without scrolling in it.
        if (rank === null || !SCROLLS.has(at.site.callee)) answer = null;
      }
      child = at;
    }
    return answer;
  }

  /** A component that is one thing on the screen is named where it is used. */
  function useOf(found) {
    let used = found;
    for (;;) {
      const type = used.site.enclosingType;
      const holder = above(used).find(
        ({ site }) => !site.isHelper && (site.callee === type || site.enclosingType !== type),
      );
      if (holder?.site.callee !== type || holder.isPlace) return used;
      if (!code.components.has(type) || code.several.has(type)) return used;
      const drawn = [...below(holder)].filter((view) => paints(view) && !paintsBelow(view));
      const isOnly = drawn.length === 1 && (drawn[0] === found || isIn(drawn[0], found));
      if (!isOnly || !isWithin(holder.box, found.box, TARGET)) return used;
      used = holder;
    }
  }

  function findAt(point) {
    const here = [];
    let hasDoubt = false;
    for (const view of views) {
      if (view.isPlace || !holds(view.box, point)) continue;
      const cut = isCutOff(view, point);
      if (cut === null && paints(view)) hasDoubt = true;
      if (cut !== true) here.push(view);
    }
    /** It surely paints this very point, and not only something in its frame. */
    const isSolid = (view) =>
      paints(view) &&
      (view.site.paints === 'whole' ||
        (view.site.paints === 'rounded' && isInCapsule(view.box, point)));
    const painted = here.filter(
      (view) =>
        paints(view) && (view.site.paints !== 'edge' || !holds(inset(view.box, NEAR), point)),
    );
    const bar = screen.bars
      .map(([x, y, width, height]) => ({ x, y, width, height }))
      .find((box) => holds(box, point));

    function found(view, isSettled, others = []) {
      const behind = painted
        .filter((other) => other !== view && !isIn(other, view))
        .toSorted((a, b) => area(a.box) - area(b.box));
      const isClear =
        behind.length > 0 &&
        paints(view) &&
        !isSolid(view) &&
        !here.some((other) => isIn(other, view) && isSolid(other));
      const isExact =
        isSettled &&
        !hasDoubt &&
        !hasUnknownLayer &&
        !isOpen(view) &&
        !mayBeUnder(view) &&
        !isClear &&
        (!bar || isWithin(view.box, bar, 0.5));
      // What a style draws is named by the view that it is on.
      const used = (view.site.isStyle && styledBy(view)) || useOf(view);
      return {
        isExact,
        view: used,
        definition: used === view ? undefined : view,
        others: isExact ? [] : [...new Set([...others, ...(isClear ? behind : [])])],
      };
    }

    const isBehind = ({ site }) => site.slot === 'background';
    const inPaint = new Set(painted);
    const isUnder = (view) =>
      view.children.some((child) => !isBehind(child) && (inPaint.has(child) || isUnder(child)));
    let candidates = painted.filter((view) => !isUnder(view));

    // A background against the view it is behind. Behind a view with nothing else in it, it is that view.
    for (const view of candidates.filter(isBehind)) {
      const owner = above(view).find(({ site }) => !site.isHelper);
      if (!owner || owner.isPlace || !isHeldBy(view.site, owner.site)) continue;
      const hasContentHere = candidates.some(
        (other) => other !== view && !isBehind(other) && isIn(other, owner),
      );
      if (hasContentHere) candidates = candidates.filter((other) => other !== view);
      else if (owner.site.hasContent) candidates = candidates.filter((other) => other !== owner);
      else candidates = [...new Set(candidates.map((other) => (other === view ? owner : other)))];
    }

    if (candidates.length === 0) {
      const views = here.filter(({ site }) => !site.isHelper);
      const least = Math.min(...views.map(({ box }) => area(box)));
      const depth = (view) => [...above(view)].length;
      const smallest = views
        .filter(({ box }) => area(box) === least)
        .map((view) => ({ view, depth: depth(view) }))
        .toSorted((a, b) => b.depth - a.depth)[0]?.view;
      return smallest && found(smallest, !DRAWS_ITSELF.has(smallest.site.callee));
    }
    const top = candidates.find((view) =>
      candidates.every((other) => other === view || compareDepth(view, other) > 0),
    );
    if (top) return found(top, true);
    // Comparing each with all others would hold up the app for seconds on a pile of a thousand.
    const beaten = new Set(
      candidates.length > MOST_COMPARED
        ? []
        : candidates.filter((view) => candidates.some((other) => compareDepth(other, view) > 0)),
    );
    const [likeliest, ...others] = candidates.toSorted(
      (a, b) =>
        beaten.has(a) - beaten.has(b) ||
        area(a.box) - area(b.box) ||
        b.site.hasZIndex - a.site.hasZIndex ||
        b.order - a.order,
    );
    return found(likeliest, false, others);
  }

  /**
   * The view that an accessibility element is, found at its middle. An element
   * can be a group of views, and then it is the view that holds them all.
   */
  function findElement(box) {
    const result = findAt(middleOf(box));
    const isSame = (view) => isWithin(view.box, box, TARGET) && isWithin(box, view.box, TARGET);
    if (!result || isSame(result.view)) return result;
    const view = [result.view, ...above(result.view)].find(
      ({ isPlace, site, box: around }) =>
        !isPlace &&
        !site.isHelper &&
        !site.isStyle &&
        site.slot !== 'background' &&
        isWithin(box, around, NEAR),
    );
    // Something else is at its middle, as a bar over a row.
    if (!view) return undefined;
    if (view === result.view) return { ...result, isExact: false };
    return {
      isExact: result.isExact && isSame(view) && !isOpen(view),
      view,
      definition: undefined,
      others: result.others,
    };
  }

  return { findAt, findElement };
}

/** The place that a view in a reused component, modifier or function was made for. */
function useAround(view, { reused }) {
  const type = view.site.enclosingType;
  let child = view;
  for (const at of above(view)) {
    const { site } = at;
    if (site.isStyle && site.enclosingType === type) return styledBy(at);
    const isMade = site.isHelper ? site.enclosingType === type : site.callee === type;
    if (isMade && !isHeldBy(child.site, site)) return reused.has(useName(site)) ? at : undefined;
    child = at;
  }
  return undefined;
}

/**
 * Says where a found view comes from, with files from the project's `folder`. A
 * line in a file that has changed since the build is likely at best.
 */
function describeSource({ isExact, view, definition, others }, code, { folder, changedFiles }) {
  const place = ({ file, line }) => ({ file: path.relative(folder, file), line });
  const describe = (at, isSure, inside, use = useAround(at, code)) => ({
    confidence: isSure && !changedFiles.has(at.site.file) ? 'exact' : 'likely',
    ...place(at.site),
    text: at.site.text,
    component: at.site.enclosingType,
    ...(inside && { definition: place(inside.site) }),
    ...(use && { use: place(use.site) }),
    enclosing: [...new Set([...above(at)].map(({ site }) => site))]
      .filter(({ isHelper }) => !isHelper)
      .slice(0, MOST_ENCLOSING)
      .map((site) => ({ name: site.callee, ...place(site) })),
  });
  return {
    source: describe(view, isExact, definition),
    candidates: others.slice(0, MOST_CANDIDATES).map((other) => describe(other, false)),
  };
}

module.exports = { describeSource, middleOf, readCode, readTracedScreen };
