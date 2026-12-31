interface Chapter {
  /** The bold phrase that opens the point, or null for one without. */
  title: string | null;
  body: string;
}

interface Section {
  heading: string;
  text: string;
}

interface Story {
  /** What is new, told one thing at a time. */
  chapters: Chapter[];
  /** Everything else the notes say, section by section. */
  sections: Section[];
}

/** Reads a release's notes as a story: its news first, then the smaller print. */
export function tellStory(notes: string): Story {
  const story: Story = { chapters: [], sections: [] };
  for (const part of notes.split(/^## /m)) {
    const lineEnd = part.indexOf('\n');
    const heading = part.slice(0, lineEnd).trim();
    const text = part.slice(lineEnd + 1).trim();
    if (!text) continue;
    const chapters = /^What[’']s new$/.test(heading) ? readChapters(text) : [];
    // The oldest releases list plain points, which read better as one list.
    if (chapters.filter(({ title }) => title !== null).length * 2 > chapters.length)
      story.chapters.push(...chapters);
    else story.sections.push({ heading, text });
  }
  return story;
}

function readChapters(text: string): Chapter[] {
  return text
    .split(/^- /m)
    .slice(1)
    .map((point) => {
      const lead = /^\*\*([^*]+[.?!])\*\*\s*/.exec(point);
      return {
        title: lead ? lead[1].replace(/\.$/, '') : null,
        body: point.slice(lead ? lead[0].length : 0).trim(),
      };
    });
}
